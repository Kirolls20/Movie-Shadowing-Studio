import { useCallback, useEffect, useRef, useState } from "react";
import { microphoneError, ShadowRecorder, type RecorderState } from "../services/shadowRecorder";
import { videoPlayerService } from "../services/videoPlayerService";
import { useSettings } from "./useSettings";
import type { SubtitleStudyApi } from "./useSubtitleStudy";

export interface ShadowPracticeApi {
  /** Shadow mode is running. */
  running: boolean;
  recorder: RecorderState;
  /** The current sentence has a recording. */
  hasTake: boolean;
  /** Element whose width shows the microphone level. */
  levelRef: React.RefObject<HTMLDivElement | null>;
  textHidden: boolean;
  toggleRunning: () => void;
  toggleRecording: () => void;
  toggleText: () => void;
  playTake: () => void;
  /** Plays the movie's sentence, then the learner's recording. */
  compare: () => void;
}

/** Shadowing: recording during "your turn", comparing, and listening without text. */
export function useShadowPractice(study: SubtitleStudyApi, movieId: number): ShadowPracticeApi {
  const { settings, updateSettings } = useSettings();
  const { playbackState: state, currentSegment } = study;
  const [recorderState, setRecorderState] = useState<RecorderState>({
    status: "off",
    takes: new Set(),
    silent: false,
    error: null,
  });
  const levelRef = useRef<HTMLDivElement | null>(null);
  const recorderRef = useRef<ShadowRecorder | null>(null);
  recorderRef.current ??= new ShadowRecorder(setRecorderState, (level) => {
    if (levelRef.current) levelRef.current.style.width = `${Math.round(level * 100)}%`;
  });
  const recorder = recorderRef.current;
  const [textHidden, setTextHidden] = useState(false);

  const practising = state.isSessionActive || state.isPausedAtSegmentEnd;
  const shadowing = state.playbackMode === "shadow" && practising;
  const running = state.playbackMode === "shadow" && state.isSessionActive;
  const recordEnabled = settings?.shadowRecord ?? false;

  useEffect(() => () => recorder.dispose(), [recorder]);
  useEffect(() => recorder.clear(), [recorder, movieId]);

  // The microphone is open only while shadowing with recording on.
  const microphoneWanted = shadowing && recordEnabled;
  useEffect(() => {
    if (!microphoneWanted) return;
    void recorder.open();
    return () => recorder.close();
  }, [microphoneWanted, recorder]);

  const myTurn = state.turnMs != null;
  const sentenceId = currentSegment?.id ?? null;
  useEffect(() => {
    if (!myTurn || !recordEnabled || sentenceId == null) return;
    recorder.start(sentenceId);
    return () => recorder.stop();
  }, [myTurn, recordEnabled, sentenceId, recorder]);

  // The movie and a recording never sound together.
  const movieSounds = !state.isPlayerPaused;
  useEffect(() => {
    if (movieSounds) recorder.stopPlayback();
  }, [movieSounds, recorder]);

  // Listening without text hides the subtitle in the picture as well.
  useEffect(() => {
    if (!textHidden) return;
    void videoPlayerService.setSubtitleVisibility(false).catch(() => undefined);
    return () => void videoPlayerService.setSubtitleVisibility(true).catch(() => undefined);
  }, [textHidden]);

  const { exit, startShadowing, playOnce, togglePlayPause } = study;
  const toggleRunning = useCallback(
    () => (running ? exit() : startShadowing()),
    [exit, running, startShadowing],
  );

  const toggleRecording = useCallback(async () => {
    if (recordEnabled) {
      await updateSettings({ shadowRecord: false });
      return;
    }
    // Windows shows the question inside the page, where the picture covers it.
    await videoPlayerService.setSurfaceVisible(false).catch(() => undefined);
    try {
      await ShadowRecorder.requestPermission();
      setRecorderState((current) => ({ ...current, error: null }));
      await updateSettings({ shadowRecord: true });
    } catch (caught) {
      setRecorderState((current) => ({ ...current, error: microphoneError(caught) }));
    } finally {
      await videoPlayerService.setSurfaceVisible(true).catch(() => undefined);
    }
  }, [recordEnabled, updateSettings]);

  const hasTake = sentenceId != null && recorderState.takes.has(sentenceId);
  const playTake = useCallback(() => {
    if (sentenceId == null) return;
    if (movieSounds || myTurn) togglePlayPause();
    recorder.play(sentenceId);
  }, [movieSounds, myTurn, recorder, sentenceId, togglePlayPause]);
  const compare = useCallback(() => {
    if (sentenceId == null || !hasTake) return;
    playOnce(() => recorder.play(sentenceId));
  }, [hasTake, playOnce, recorder, sentenceId]);

  return {
    running,
    recorder: recorderState,
    hasTake,
    levelRef,
    textHidden,
    toggleRunning,
    toggleRecording: () => void toggleRecording(),
    toggleText: useCallback(() => setTextHidden((hidden) => !hidden), []),
    playTake,
    compare,
  };
}
