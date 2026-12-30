import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { videoPlayerService } from "../services/videoPlayerService";
import type { LiveSubtitleStatus, PlayerEvent, PlayerState } from "../types";
import { errorMessage } from "../utils/errors";

export interface PlayerUiState extends PlayerState {
  /** Non-fatal subtitle problem shown in the controls bar; playback continues. */
  subtitleError: string | null;
  fullscreen: boolean;
  live: LiveSubtitleStatus;
}

export const INITIAL_PLAYER_STATE: PlayerUiState = {
  ready: false,
  mpvVersion: null,
  mpvPath: null,
  movieId: null,
  title: null,
  filePath: null,
  status: "idle",
  positionMs: 0,
  durationMs: null,
  volume: 100,
  speed: 1,
  paused: false,
  subtitleVisible: true,
  subtitleTracks: [],
  audioTracks: [],
  videoReady: false,
  error: null,
  subtitleError: null,
  fullscreen: false,
  live: { state: "off", language: null, quality: null, behind: false, message: null },
};

type Action =
  | { type: "snapshot"; state: PlayerState }
  | { type: "open-start"; movieId: number }
  | { type: "opened"; state: PlayerState }
  | { type: "open-failed"; message: string }
  | { type: "event"; event: PlayerEvent }
  | { type: "set-fullscreen"; fullscreen: boolean }
  | { type: "subtitle-error"; message: string | null }
  | { type: "live"; status: LiveSubtitleStatus }
  | { type: "reset" };

export function applyPlayerEvent(state: PlayerUiState, event: PlayerEvent): PlayerUiState {
  switch (event.type) {
    case "loading":
      return { ...state, status: "loading", error: null, paused: false, positionMs: 0 };
    case "loaded":
      return {
        ...state,
        status: state.paused ? "paused" : "playing",
        durationMs: event.durationMs ?? state.durationMs,
        error: null,
      };
    case "duration":
      return { ...state, durationMs: event.durationMs };
    case "time":
      return { ...state, positionMs: event.positionMs };
    case "paused": {
      if (state.status === "ended" || state.status === "loading" || state.status === "error") {
        return { ...state, paused: event.paused };
      }
      return { ...state, paused: event.paused, status: event.paused ? "paused" : "playing" };
    }
    case "volume":
      return { ...state, volume: event.volume };
    case "speed":
      return { ...state, speed: event.speed };
    case "subtitleVisibility":
      return { ...state, subtitleVisible: event.visible };
    case "subtitleTracks":
      return { ...state, subtitleTracks: event.tracks };
    case "audioTracks":
      return { ...state, audioTracks: event.tracks };
    case "videoReady":
      return { ...state, videoReady: event.ready };
    case "endFile": {
      if (event.reason === "eof") {
        return {
          ...state,
          status: "ended",
          paused: true,
          positionMs: state.durationMs ?? state.positionMs,
        };
      }
      if (event.reason === "stop") {
        return { ...state, status: "idle", paused: false, videoReady: false };
      }
      if (event.reason === "error") {
        return {
          ...state,
          status: "error",
          paused: true,
          error:
            "MPV could not play this file. The file may be damaged or use a format that MPV cannot decode.",
        };
      }
      return state;
    }
    case "mpvExited":
      return {
        ...state,
        ready: false,
        videoReady: false,
        status: "error",
        paused: true,
        error:
          "The MPV process stopped unexpectedly. Open the movie again to restart the player.",
      };
    case "error":
      return { ...state, status: "error", error: event.message };
    default:
      return state;
  }
}

function reducer(state: PlayerUiState, action: Action): PlayerUiState {
  switch (action.type) {
    case "snapshot":
      return { ...state, ...action.state, fullscreen: state.fullscreen };
    case "open-start":
      return {
        ...state,
        status: "loading",
        error: null,
        movieId: action.movieId,
        title: null,
        filePath: null,
        positionMs: 0,
        durationMs: null,
        paused: false,
        subtitleTracks: [],
        audioTracks: [],
        subtitleError: null,
        videoReady: false,
      };
    case "opened":
      return { ...state, ...action.state, fullscreen: state.fullscreen };
    case "open-failed":
      return { ...state, status: "error", error: action.message, paused: false };
    case "set-fullscreen":
      return { ...state, fullscreen: action.fullscreen };
    case "subtitle-error":
      return { ...state, subtitleError: action.message };
    case "live":
      return { ...state, live: action.status };
    case "reset":
      return { ...INITIAL_PLAYER_STATE, volume: state.volume, speed: state.speed };
    case "event":
      return applyPlayerEvent(state, action.event);
  }
}

export interface PlayerContextValue {
  state: PlayerUiState;
  /** Opens a movie where it was left, or at `startAtMs`. */
  openMovie: (movieId: number, startAtMs?: number | null) => Promise<void>;
  closePlayer: () => Promise<void>;
  togglePause: () => Promise<void>;
  seek: (positionMs: number) => Promise<void>;
  seekBy: (deltaMs: number) => Promise<void>;
  setSpeed: (speed: number) => Promise<void>;
  setVolume: (volume: number) => Promise<void>;
  adjustVolume: (delta: number) => Promise<void>;
  setSubtitleVisibility: (visible: boolean) => Promise<void>;
  toggleSubtitleVisibility: () => Promise<void>;
  /** Selects a subtitle track by id, or turns subtitles off with `null`. */
  selectSubtitleTrack: (trackId: number | null) => Promise<void>;
  /** Live subtitles on or off. On again applies changed options. */
  setLiveSubtitles: (enabled: boolean) => Promise<void>;
  /** Selects an audio track by MPV track id. */
  selectAudioTrack: (trackId: number) => Promise<void>;
  /** Mutes or restores the last audible volume. */
  toggleMute: () => Promise<void>;
  /** Opens the subtitle file picker and loads the chosen file into the player. */
  addSubtitleFile: () => Promise<void>;
  setFullscreen: (enabled: boolean) => Promise<void>;
}

export const PlayerContext = createContext<PlayerContextValue | null>(null);

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, INITIAL_PLAYER_STATE);
  const stateRef = useRef(state);
  const lastAudibleVolume = useRef(80);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    const unsubscribe = videoPlayerService.subscribe((event) => {
      dispatch({ type: "event", event });
    });
    let cancelled = false;
    videoPlayerService
      .init()
      .then((snapshot) => {
        if (!cancelled) dispatch({ type: "snapshot", state: snapshot });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(
    () => videoPlayerService.watchLiveSubtitles((status) => dispatch({ type: "live", status })),
    [],
  );

  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (caught) {
      dispatch({ type: "event", event: { type: "error", message: errorMessage(caught) } });
    }
  }, []);

  const openMovie = useCallback(async (movieId: number, startAtMs: number | null = null) => {
    dispatch({ type: "open-start", movieId });
    try {
      const snapshot = await videoPlayerService.openMovie(movieId, startAtMs);
      dispatch({ type: "opened", state: snapshot });
    } catch (caught) {
      dispatch({ type: "open-failed", message: errorMessage(caught) });
    }
  }, []);

  const closePlayer = useCallback(async () => {
    await videoPlayerService.setFullscreen(false).catch(() => undefined);
    await videoPlayerService.stop().catch(() => undefined);
    dispatch({ type: "reset" });
  }, []);

  const togglePause = useCallback(async () => {
    await run(() => videoPlayerService.togglePause());
  }, [run]);

  const seek = useCallback(
    async (positionMs: number) => {
      await run(() => videoPlayerService.seek(positionMs));
    },
    [run],
  );

  const seekBy = useCallback(
    async (deltaMs: number) => {
      const current = stateRef.current;
      const duration = current.durationMs;
      const next = Math.max(0, Math.min(current.positionMs + deltaMs, duration ?? Number.MAX_SAFE_INTEGER));
      await run(() => videoPlayerService.seek(next));
    },
    [run],
  );

  const setSpeed = useCallback(
    async (speed: number) => {
      await run(() => videoPlayerService.setSpeed(speed));
    },
    [run],
  );

  const setVolume = useCallback(
    async (volume: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(volume)));
      await run(() => videoPlayerService.setVolume(clamped));
    },
    [run],
  );

  useEffect(() => {
    if (state.volume > 0) {
      lastAudibleVolume.current = state.volume;
    }
  }, [state.volume]);

  const adjustVolume = useCallback(
    async (delta: number) => {
      await setVolume(stateRef.current.volume + delta);
    },
    [setVolume],
  );

  const toggleMute = useCallback(async () => {
    const current = stateRef.current.volume;
    if (current > 0) {
      lastAudibleVolume.current = current;
      await setVolume(0);
    } else {
      await setVolume(lastAudibleVolume.current || 80);
    }
  }, [setVolume]);

  const setSubtitleVisibility = useCallback(
    async (visible: boolean) => {
      await run(() => videoPlayerService.setSubtitleVisibility(visible));
    },
    [run],
  );

  const toggleSubtitleVisibility = useCallback(async () => {
    await setSubtitleVisibility(!stateRef.current.subtitleVisible);
  }, [setSubtitleVisibility]);

  // Subtitle problems are not fatal: they are shown in the controls bar and
  // playback keeps running.
  const selectSubtitleTrack = useCallback(async (trackId: number | null) => {
    try {
      await videoPlayerService.selectSubtitle(trackId);
      dispatch({ type: "subtitle-error", message: null });
    } catch (caught) {
      dispatch({ type: "subtitle-error", message: errorMessage(caught) });
    }
  }, []);

  const setLiveSubtitles = useCallback(async (enabled: boolean) => {
    try {
      await videoPlayerService.setLiveSubtitles(enabled);
      dispatch({ type: "subtitle-error", message: null });
    } catch (caught) {
      dispatch({ type: "subtitle-error", message: errorMessage(caught) });
    }
  }, []);

  const selectAudioTrack = useCallback(async (trackId: number) => {
    try {
      await videoPlayerService.selectAudio(trackId);
    } catch (caught) {
      dispatch({ type: "event", event: { type: "error", message: errorMessage(caught) } });
    }
  }, []);

  const addSubtitleFile = useCallback(async () => {
    try {
      const path = await videoPlayerService.pickSubtitleFile();
      if (!path) {
        return;
      }
      await videoPlayerService.addSubtitleFile(path);
      dispatch({ type: "subtitle-error", message: null });
    } catch (caught) {
      dispatch({ type: "subtitle-error", message: errorMessage(caught) });
    }
  }, []);

  const setFullscreen = useCallback(async (enabled: boolean) => {
    await run(async () => {
      const fullscreen = await videoPlayerService.setFullscreen(enabled);
      dispatch({ type: "set-fullscreen", fullscreen });
    });
  }, [run]);

  const value = useMemo<PlayerContextValue>(
    () => ({
      state,
      openMovie,
      closePlayer,
      togglePause,
      seek,
      seekBy,
      setSpeed,
      setVolume,
      adjustVolume,
      setSubtitleVisibility,
      toggleSubtitleVisibility,
      selectSubtitleTrack,
      setLiveSubtitles,
      selectAudioTrack,
      toggleMute,
      addSubtitleFile,
      setFullscreen,
    }),
    [
      state,
      openMovie,
      closePlayer,
      togglePause,
      seek,
      seekBy,
      setSpeed,
      setVolume,
      adjustVolume,
      setSubtitleVisibility,
      toggleSubtitleVisibility,
      selectSubtitleTrack,
      setLiveSubtitles,
      selectAudioTrack,
      toggleMute,
      addSubtitleFile,
      setFullscreen,
    ],
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}
