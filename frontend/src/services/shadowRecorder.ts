// Records the learner during "your turn" and plays it back. Recordings stay in
// memory only: nothing is written to disk or sent anywhere.

export type RecorderStatus = "off" | "ready" | "recording" | "playing";

export interface RecorderState {
  status: RecorderStatus;
  /** Sentence ids that have a recording. */
  takes: ReadonlySet<string>;
  /** The last recording had no sound. */
  silent: boolean;
  error: string | null;
}

/** Older recordings are dropped so memory stays small. */
export const MAX_TAKES = 30;
const SILENCE_PEAK = 0.01;

const CONSTRAINTS: MediaStreamConstraints = {
  // The movie is paused while recording, so no echo has to be removed.
  audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true },
};

export function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return peak;
}

export function microphoneError(caught: unknown): string {
  const name = caught instanceof Error || caught instanceof DOMException ? caught.name : "";
  if (name === "NotFoundError") return "No microphone was found.";
  if (name === "NotReadableError") return "The microphone is being used by another program.";
  return "The app may not use the microphone. Allow it in Windows Settings → Privacy & security → Microphone.";
}

export class ShadowRecorder {
  private state: RecorderState = { status: "off", takes: new Set(), silent: false, error: null };
  private takes = new Map<string, AudioBuffer>();
  private stream: MediaStream | null = null;
  private opening: Promise<void> | null = null;
  private context: AudioContext | null = null;
  private recorder: MediaRecorder | null = null;
  private source: AudioBufferSourceNode | null = null;
  private wanted = false;

  /** `onLevel` receives the microphone level (0 to 1) while recording. */
  constructor(
    private readonly onChange: (state: RecorderState) => void,
    private readonly onLevel: (level: number) => void,
  ) {}

  private update(patch: Partial<RecorderState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  /** Asks for the microphone once. Rejects when it is not available. */
  static async requestPermission(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia(CONSTRAINTS);
    stream.getTracks().forEach((track) => track.stop());
  }

  /** Keeps the microphone ready during practice, so no first word is lost. */
  open(): Promise<void> {
    this.wanted = true;
    if (this.stream) return Promise.resolve();
    this.opening ??= navigator.mediaDevices
      .getUserMedia(CONSTRAINTS)
      .then((stream) => {
        if (!this.wanted) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        this.stream = stream;
        this.update({ status: "ready", error: null });
      })
      .catch((caught) => this.update({ status: "off", error: microphoneError(caught) }))
      .finally(() => {
        this.opening = null;
      });
    return this.opening;
  }

  /** Releases the microphone. Recordings are kept. */
  close(): void {
    this.wanted = false;
    this.stop();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    if (this.state.status !== "playing" && this.state.status !== "off") {
      this.update({ status: "off" });
    }
  }

  clear(): void {
    this.stopPlayback();
    this.takes.clear();
    this.update({ takes: new Set(), silent: false, error: null });
  }

  private audio(): AudioContext {
    this.context ??= new AudioContext();
    void this.context.resume();
    return this.context;
  }

  start(sentenceId: string): void {
    this.stopPlayback();
    if (!this.stream || this.recorder) return;
    const recorder = new MediaRecorder(this.stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    recorder.onstop = () => void this.keep(sentenceId, new Blob(chunks));
    recorder.start();
    this.recorder = recorder;
    this.update({ status: "recording", silent: false });

    const analyser = this.audio().createAnalyser();
    const microphone = this.audio().createMediaStreamSource(this.stream);
    microphone.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const measure = () => {
      if (this.recorder !== recorder) {
        microphone.disconnect();
        this.onLevel(0);
        return;
      }
      analyser.getFloatTimeDomainData(samples);
      this.onLevel(Math.min(1, peakOf(samples) * 2));
      requestAnimationFrame(measure);
    };
    measure();
  }

  stop(): void {
    const recorder = this.recorder;
    if (!recorder) return;
    this.recorder = null;
    recorder.stop();
    this.update({ status: this.stream ? "ready" : "off" });
  }

  private async keep(sentenceId: string, recording: Blob): Promise<void> {
    try {
      const buffer = await this.audio().decodeAudioData(await recording.arrayBuffer());
      if (peakOf(buffer.getChannelData(0)) < SILENCE_PEAK) {
        this.update({ silent: true });
        return;
      }
      this.takes.delete(sentenceId);
      this.takes.set(sentenceId, buffer);
      const oldest = this.takes.keys().next().value;
      if (this.takes.size > MAX_TAKES && oldest != null) this.takes.delete(oldest);
      this.update({ takes: new Set(this.takes.keys()), silent: false });
    } catch {
      // A turn that was cut off immediately has nothing to decode.
    }
  }

  play(sentenceId: string): void {
    this.stopPlayback();
    const buffer = this.takes.get(sentenceId);
    if (!buffer) return;
    const source = this.audio().createBufferSource();
    source.buffer = buffer;
    source.connect(this.audio().destination);
    source.onended = () => {
      if (this.source === source) this.stopPlayback();
    };
    this.source = source;
    this.update({ status: "playing" });
    source.start();
  }

  stopPlayback(): void {
    const source = this.source;
    if (!source) return;
    this.source = null;
    source.stop();
    this.update({ status: this.stream ? "ready" : "off" });
  }

  dispose(): void {
    this.close();
    this.stopPlayback();
    void this.context?.close();
    this.context = null;
  }
}
