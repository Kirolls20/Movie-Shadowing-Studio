import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { subtitleService } from "../services/subtitleService";
import {
  DEFAULT_SHADOW_OPTIONS,
  INITIAL_SUBTITLE_PLAYBACK_STATE,
  lastStartedIndex,
  SubtitlePlaybackController,
} from "../services/subtitlePlaybackController";
import { videoPlayerService } from "../services/videoPlayerService";
import type {
  SubtitleDownloadResponse,
  SubtitleFileDetail,
  SubtitleFileSummary,
  SubtitlePlaybackState,
  SubtitleSegment,
} from "../types";
import { usePlayer } from "./usePlayer";
import { isLiveOn } from "../utils/liveSubtitles";
import { hasSpokenText, languageCode } from "../utils/subtitles";
import { useSettings } from "./useSettings";

export interface SubtitleStudyApi {
  embeddedSelected: boolean;
  files: SubtitleFileSummary[];
  selectedFileId: number | null;
  selectedFile: SubtitleFileSummary | null;
  detail: SubtitleFileDetail | null;
  /** Sentences with spoken text; sound descriptions are left out. */
  segments: SubtitleSegment[];
  /** Selected or playing sentence, or the last one spoken. */
  currentSegment: SubtitleSegment | null;
  currentIndex: number;
  /** Subtitles are being copied out of the movie. */
  extracting: boolean;
  playbackState: SubtitlePlaybackState;
  loading: boolean;
  error: string | null;
  clearError: () => void;
  selectFile: (fileId: number) => Promise<void>;
  /** Loads a freshly downloaded subtitle into MPV, then marks it selected. */
  loadDownloadedFile: (detail: SubtitleFileDetail, payload?: SubtitleDownloadResponse) => Promise<void>;
  redownload: (fileId: number) => Promise<SubtitleDownloadResponse>;
  importFile: () => Promise<void>;
  /** Prepares the selected subtitle track inside the movie for study. */
  studyEmbedded: () => Promise<void>;
  reload: () => Promise<void>;
  remove: (fileId?: number) => Promise<void>;
  adjustOffset: (deltaMs: number) => Promise<void>;
  selectSegment: (segmentId: string) => void;
  replay: () => void;
  togglePlayPause: () => void;
  previous: () => void;
  next: () => void;
  setMode: (mode: SubtitlePlaybackState["playbackMode"]) => void;
  setRepeatCount: (count: number) => void;
  toggleRepeat: () => void;
  exit: () => void;
  startShadowing: () => void;
  /** Plays the current sentence once, then calls `done`. */
  playOnce: (done: () => void) => void;
}

/** Subtitles often cut the first and last sound of a sentence. */
const PADDING = { leadMs: 150, tailMs: 250 };

/** Stable reference, so effects do not re-run on every render without a study file. */
const NO_SEGMENTS: SubtitleSegment[] = [];

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

export function useSubtitleStudy(movieId: number | null): SubtitleStudyApi {
  const player = usePlayer();
  const { settings } = useSettings();

  const [files, setFiles] = useState<SubtitleFileSummary[]>([]);
  const [selectedFileId, setSelectedFileId] = useState<number | null>(null);
  const [detail, setDetail] = useState<SubtitleFileDetail | null>(null);
  const [playbackState, setPlaybackState] = useState<SubtitlePlaybackState>(() => ({
    ...INITIAL_SUBTITLE_PLAYBACK_STATE,
  }));
  const [loading, setLoading] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Movie id for which the file list has finished loading once. */
  const [loadedMovieId, setLoadedMovieId] = useState<number | null>(null);

  const filesRef = useRef(files);
  const selectedFileIdRef = useRef(selectedFileId);
  const detailRef = useRef(detail);
  const movieIdRef = useRef(movieId);
  const importedTrackKeyRef = useRef<string | null>(null);
  const lastTrackListRef = useRef<unknown>(null);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
  useEffect(() => {
    selectedFileIdRef.current = selectedFileId;
  }, [selectedFileId]);
  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);
  useEffect(() => {
    movieIdRef.current = movieId;
  }, [movieId]);

  const controllerRef = useRef<SubtitlePlaybackController | null>(null);
  const port = useMemo(
    () => ({
      pause: () => videoPlayerService.pause(),
      play: () => videoPlayerService.play(),
      seek: (ms: number) => videoPlayerService.seek(ms),
      setPauseAt: (ms: number | null) => videoPlayerService.setPauseAt(ms),
    }),
    [],
  );

  if (!controllerRef.current) {
    controllerRef.current = new SubtitlePlaybackController(port, PADDING);
    controllerRef.current.subscribe(setPlaybackState);
  }
  const controller = controllerRef.current;

  const segments = useMemo(
    () => detail?.segments.filter((segment) => hasSpokenText(segment.text)) ?? NO_SEGMENTS,
    [detail],
  );
  const currentIndex = useMemo(() => {
    const index = segments.findIndex((segment) => segment.id === playbackState.focusSegmentId);
    // Before the first position report, for example right after loading a file.
    return index >= 0 || segments.length === 0
      ? index
      : Math.max(0, lastStartedIndex(segments, player.state.positionMs));
    // The position matters only until the controller reports a sentence.
  }, [segments, playbackState.focusSegmentId, player.state.positionMs]);
  const selectedTrack = player.state.subtitleTracks.find((t) => t.selected) ?? null;
  const embeddedSelected = !!selectedTrack && !selectedTrack.external;

  // Keep controller segments in sync.
  useEffect(() => {
    controller.setSegments(segments);
  }, [controller, segments]);

  // Apply default repetition behavior from settings.
  useEffect(() => {
    if (!settings) return;
    controller.setMode(settings.defaultSubtitlePlaybackMode ?? "single");
    controller.setRepeatCount(settings.defaultRepeatCount ?? 3);
    // Only the default values and the movie key matter here; changing other
    // settings must not reset the repetition mode chosen during practice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, settings?.defaultSubtitlePlaybackMode, settings?.defaultRepeatCount, movieId]);

  useEffect(() => {
    controller.setShadowOptions({
      pausePercent: settings?.shadowPausePercent ?? DEFAULT_SHADOW_OPTIONS.pausePercent,
      autoNext: settings?.shadowAutoNext ?? DEFAULT_SHADOW_OPTIONS.autoNext,
    });
  }, [controller, settings?.shadowPausePercent, settings?.shadowAutoNext]);

  // Load file list when movie changes. The selected subtitle is restored from
  // SQLite so it persists across app restarts.
  useEffect(() => {
    controller.reset();
    importedTrackKeyRef.current = null;
    lastTrackListRef.current = null;
    setFiles([]);
    setSelectedFileId(null);
    setDetail(null);
    setError(null);
    setLoadedMovieId(null);
    if (movieId == null) return;
    let cancelled = false;
    setLoading(true);
    subtitleService
      .listFiles(movieId)
      .then(async (list) => {
        if (cancelled) return;
        setFiles(list);
        // Only a subtitle explicitly marked as selected is restored. An old
        // imported file without the selected flag must not override the
        // subtitle track chosen by the player.
        const chosen = list.find((f) => f.selected) ?? null;
        if (chosen) {
          try {
            const d = await subtitleService.getFile(chosen.id);
            if (cancelled) return;
            setSelectedFileId(d.id);
            setDetail(d);
          } catch (caught) {
            if (!cancelled) setError(errorText(caught));
          }
        }
        if (!cancelled) setLoadedMovieId(movieId);
      })
      .catch((caught) => {
        if (!cancelled) {
          setError(errorText(caught));
          setLoadedMovieId(movieId);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [movieId, controller]);

  // Subscribe to player events.
  useEffect(() => {
    const unsub = videoPlayerService.subscribe((event) => {
      controller.onPlayerEvent(event);
    });
    return () => unsub();
  }, [controller]);

  // Reset on movie change of player state (loading).
  useEffect(() => {
    if (player.state.status === "loading") {
      controller.reset();
    }
  }, [player.state.status, controller]);

  // Switches the study file in the interface and MPV. The previous file stays
  // selected until the new one is loaded and confirmed.
  const selectFile = useCallback(
    async (fileId: number) => {
      const activeMovieId = movieIdRef.current;
      if (activeMovieId == null) return;
      setLoading(true);
      setError(null);
      try {
        const d = await subtitleService.getFile(fileId);
        if (!d.fileExists) {
          throw new Error(
            "This subtitle file is missing from disk. Use Find Subtitles to download it again, or remove the entry.",
          );
        }
        await controller.cancelSession();
        // Reuse an external track that is already loaded for this file
        // (selected or not) so switching back never adds a duplicate track.
        const existingTrack = player.state.subtitleTracks.find(
          (t) =>
            t.external &&
            !!t.externalFilename &&
            t.externalFilename.toLowerCase() === d.filePath.toLowerCase(),
        );
        if (existingTrack) {
          if (!existingTrack.selected) {
            await videoPlayerService.selectSubtitle(existingTrack.id);
          }
        } else {
          await videoPlayerService.addSubtitleFile(d.filePath);
        }
        await videoPlayerService.setSubtitleDelay(d.offsetMs / 1000);
        const selected = await subtitleService.selectFile(activeMovieId, d.id);
        if (movieIdRef.current !== activeMovieId) return;
        setFiles((prev) => {
          const exists = prev.some((f) => f.id === selected.id);
          const updated = exists
            ? prev.map((f) => (f.id === selected.id ? { ...f, ...selected } : { ...f, selected: false }))
            : [{ ...selected }, ...prev.map((f) => ({ ...f, selected: false }))];
          return updated;
        });
        setSelectedFileId(selected.id);
        setDetail(selected);
      } catch (caught) {
        setError(errorText(caught));
        throw caught;
      } finally {
        setLoading(false);
      }
    },
    [controller, player.state.subtitleTracks],
  );

  // Marks a file as selected in the backend without touching MPV. Used when
  // MPV itself already switched to the track (user picked it in the player).
  const markSelectedFromPlayer = useCallback(async (fileId: number) => {
    const activeMovieId = movieIdRef.current;
    if (activeMovieId == null) return;
    try {
      const d = await subtitleService.getFile(fileId);
      const selected = await subtitleService.selectFile(activeMovieId, d.id);
      if (movieIdRef.current !== activeMovieId) return;
      setFiles((prev) =>
        prev.map((f) => (f.id === selected.id ? { ...f, ...selected } : { ...f, selected: false })),
      );
      setSelectedFileId(selected.id);
      setDetail(selected);
      await videoPlayerService.setSubtitleDelay(selected.offsetMs / 1000);
    } catch (caught) {
      setError(errorText(caught));
    }
  }, []);

  // Live subtitles replace the file's track for a while. That is not the user
  // choosing "Off", so the study file stays. After live subtitles, MPV needs a
  // moment to report the restored track.
  const liveOn = isLiveOn(player.state.live);
  const [liveSettled, setLiveSettled] = useState(true);
  useEffect(() => {
    if (liveOn) {
      setLiveSettled(false);
      return;
    }
    const timer = window.setTimeout(() => setLiveSettled(true), 500);
    return () => window.clearTimeout(timer);
  }, [liveOn]);

  // When the user selects an external subtitle track in MPV, parse it into
  // study sentences too (import into the backend if not already present).
  // The guard is keyed on movie + track identity so MPV track-list refreshes
  // do not re-import the same file, but a real selection change does.
  useEffect(() => {
    if (movieId == null || loadedMovieId !== movieId) return;
    if (liveOn || !liveSettled) return;
    if (lastTrackListRef.current === player.state.subtitleTracks) return;
    lastTrackListRef.current = player.state.subtitleTracks;
    const selected = player.state.subtitleTracks.find((t) => t.selected) ?? null;
    if (!selected || !selected.external || !selected.externalFilename) {
      importedTrackKeyRef.current = null;
      // An embedded track or "Off" is active: clear any stale external
      // selection so MPV does not restore the old file on the next open.
      // Skip while the movie is still opening so the pending selected file
      // restored by Rust is not cleared by the initial MPV track list.
      if (
        player.state.status !== "loading" &&
        (selectedFileIdRef.current != null || filesRef.current.some((f) => f.selected))
      ) {
        setFiles((prev) => prev.map((f) => (f.selected ? { ...f, selected: false } : f)));
        setSelectedFileId(null);
        setDetail(null);
        void subtitleService.clearSelection(movieId).catch(() => undefined);
      }
      return;
    }
    const path = selected.externalFilename;
    const trackKey = `${movieId}:${selected.id}:${path}`;
    if (importedTrackKeyRef.current === trackKey) return;
    importedTrackKeyRef.current = trackKey;
    let cancelled = false;
    (async () => {
      const existing = filesRef.current.find(
        (f) => f.filePath.toLowerCase() === path.toLowerCase(),
      );
      if (existing) {
        if (selectedFileIdRef.current !== existing.id) {
          await markSelectedFromPlayer(existing.id);
        }
        return;
      }
      try {
        const imported = await subtitleService.importFile(movieId, path, selected.lang);
        if (cancelled || movieIdRef.current !== movieId) return;
        const selectedDetail = await subtitleService.selectFile(movieId, imported.id).catch(() => imported);
        if (cancelled || movieIdRef.current !== movieId) return;
        setFiles((prev) => {
          const rest = prev.filter((f) => f.id !== selectedDetail.id);
          return [{ ...selectedDetail }, ...rest.map((f) => ({ ...f, selected: false }))];
        });
        setSelectedFileId(selectedDetail.id);
        setDetail(selectedDetail);
        await videoPlayerService.setSubtitleDelay(selectedDetail.offsetMs / 1000);
      } catch {
        // Not an SRT or parse failed: leave study files as they are.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    movieId,
    player.state.subtitleTracks,
    loadedMovieId,
    markSelectedFromPlayer,
    player.state.status,
    liveOn,
    liveSettled,
  ]);

  // Loads a downloaded subtitle into MPV first; only then marks it selected.
  // If MPV rejects the file, the previous selection stays untouched.
  const loadDownloadedFile = useCallback(
    async (downloaded: SubtitleFileDetail, payload?: SubtitleDownloadResponse) => {
      const activeMovieId = movieIdRef.current;
      if (activeMovieId == null) return;
      setError(null);
      if (!downloaded.fileExists) {
        throw new Error("The downloaded subtitle file was not found on disk.");
      }
      await controller.cancelSession();
      await videoPlayerService.addSubtitleFile(downloaded.filePath);
      await videoPlayerService.setSubtitleDelay(downloaded.offsetMs / 1000);
      let selected = downloaded;
      try {
        selected = await subtitleService.selectFile(activeMovieId, downloaded.id);
      } catch {
        selected = downloaded;
      }
      if (movieIdRef.current !== activeMovieId) return;
      setFiles((prev) => {
        const rest = prev.filter((f) => f.id !== selected.id);
        return [{ ...selected }, ...rest.map((f) => ({ ...f, selected: false }))];
      });
      setSelectedFileId(selected.id);
      setDetail(selected);
      void payload;
    },
    [controller],
  );

  const redownload = useCallback(
    async (fileId: number): Promise<SubtitleDownloadResponse> => {
      const activeMovieId = movieIdRef.current;
      if (activeMovieId == null) throw new Error("No movie is open.");
      setLoading(true);
      setError(null);
      try {
        const response = await subtitleService.redownloadSubtitle(activeMovieId, fileId);
        const d = response.file;
        if (selectedFileIdRef.current === fileId) {
          await controller.cancelSession();
          await videoPlayerService.addSubtitleFile(d.filePath);
          await videoPlayerService.setSubtitleDelay(d.offsetMs / 1000);
          setDetail(d);
        }
        setFiles((prev) => prev.map((f) => (f.id === d.id ? { ...f, ...d } : f)));
        return response;
      } catch (caught) {
        setError(errorText(caught));
        throw caught;
      } finally {
        setLoading(false);
      }
    },
    [controller],
  );

  const importPath = useCallback(async (getPath: () => Promise<string | null>, language?: string | null) => {
    if (movieId == null) return;
    try {
      const path = await getPath();
      if (!path || movieIdRef.current !== movieId) return;
      setLoading(true);
      const d = await subtitleService.importFile(movieId, path, language);
      await controller.cancelSession();
      try {
        await videoPlayerService.addSubtitleFile(d.filePath);
      } catch {
        // The file is still imported for study; loading into MPV is best-effort.
      }
      await videoPlayerService.setSubtitleDelay(d.offsetMs / 1000);
      const selected = await subtitleService.selectFile(movieId, d.id).catch(() => d);
      setFiles((prev) => [{ ...selected }, ...prev.filter((f) => f.id !== selected.id).map((f) => ({ ...f, selected: false }))]);
      setSelectedFileId(selected.id);
      setDetail(selected);
      setError(null);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setLoading(false);
    }
  }, [movieId, controller]);

  const importFile = useCallback(
    () => importPath(() => videoPlayerService.pickSubtitleFile()),
    [importPath],
  );

  const studyEmbedded = useCallback(async () => {
    if (!selectedTrack || selectedTrack.external) return;
    setLoading(true);
    setExtracting(true);
    try {
      await importPath(
        () => videoPlayerService.extractEmbeddedSubtitle(selectedTrack.id),
        // "eng" and "en" must count as the same language.
        languageCode(selectedTrack.lang),
      );
    } finally {
      setExtracting(false);
      setLoading(false);
    }
  }, [importPath, selectedTrack]);

  const reload = useCallback(async () => {
    const fileId = selectedFileIdRef.current;
    if (fileId == null) return;
    try {
      await controller.cancelSession();
      const d = await subtitleService.reloadFile(fileId);
      setDetail(d);
      setFiles((prev) => prev.map((f) => (f.id === d.id ? { ...f, ...d } : f)));
      await videoPlayerService.setSubtitleDelay(d.offsetMs / 1000);
      try {
        await videoPlayerService.reloadSubtitle();
      } catch {
        // Best-effort: MPV keeps the old rendering if reload fails.
      }
    } catch (caught) {
      setError(errorText(caught));
    }
  }, [controller]);

  const remove = useCallback(
    async (fileId?: number) => {
      const activeMovieId = movieIdRef.current;
      const targetId = fileId ?? selectedFileIdRef.current;
      if (activeMovieId == null || targetId == null) return;
      try {
        await controller.cancelSession();
        await subtitleService.removeFile(targetId);
        const list = await subtitleService.listFiles(activeMovieId);
        if (movieIdRef.current !== activeMovieId) return;
        setFiles(list);
        const next = list.find((f) => f.selected) ?? list[0] ?? null;
        if (next) {
          const d = await subtitleService.getFile(next.id);
          setSelectedFileId(d.id);
          setDetail(d);
          if (d.fileExists) {
            try {
              await videoPlayerService.addSubtitleFile(d.filePath);
              await videoPlayerService.setSubtitleDelay(d.offsetMs / 1000);
            } catch {
              // The file record is valid even if MPV cannot load it now.
            }
          }
        } else {
          setSelectedFileId(null);
          setDetail(null);
        }
        setError(null);
      } catch (caught) {
        setError(errorText(caught));
      }
    },
    [controller],
  );

  const adjustOffset = useCallback(
    async (deltaMs: number) => {
      const fileId = selectedFileIdRef.current;
      if (fileId == null) return;
      try {
        await controller.cancelSession();
        const d = await subtitleService.adjustOffset(fileId, deltaMs);
        setDetail(d);
        setFiles((prev) => prev.map((f) => (f.id === d.id ? { ...f, ...d } : f)));
        await videoPlayerService.setSubtitleDelay(d.offsetMs / 1000);
      } catch (caught) {
        setError(errorText(caught));
      }
    },
    [controller],
  );

  const selectSegment = useCallback((id: string) => void controller.selectSegment(id), [controller]);
  const replay = useCallback(() => void controller.replay(), [controller]);
  const togglePlayPause = useCallback(() => void controller.togglePlayPause(), [controller]);
  const previous = useCallback(() => void controller.previous(), [controller]);
  const next = useCallback(() => void controller.next(), [controller]);
  const setMode = useCallback(
    (m: SubtitlePlaybackState["playbackMode"]) => controller.setMode(m),
    [controller],
  );
  const setRepeatCount = useCallback((c: number) => controller.setRepeatCount(c), [controller]);
  const toggleRepeat = useCallback(() => controller.toggleRepeat(), [controller]);
  const exit = useCallback(() => void controller.exit(), [controller]);
  const currentId = segments[currentIndex]?.id;
  const startShadowing = useCallback(() => {
    controller.setMode("shadow");
    if (currentId) void controller.selectSegment(currentId);
  }, [controller, currentId]);
  const playOnce = useCallback((done: () => void) => void controller.playOnce(done), [controller]);
  const clearError = useCallback(() => setError(null), []);

  const selectedFile = useMemo(
    () => files.find((f) => f.id === selectedFileId) ?? null,
    [files, selectedFileId],
  );

  return {
    embeddedSelected,
    files,
    selectedFileId,
    selectedFile,
    detail,
    segments,
    currentSegment: segments[currentIndex] ?? null,
    currentIndex,
    extracting,
    playbackState,
    loading,
    error,
    clearError,
    selectFile,
    loadDownloadedFile,
    redownload,
    importFile,
    studyEmbedded,
    reload,
    remove,
    adjustOffset,
    selectSegment,
    replay,
    togglePlayPause,
    previous,
    next,
    setMode,
    setRepeatCount,
    toggleRepeat,
    exit,
    startShadowing,
    playOnce,
  };
}
