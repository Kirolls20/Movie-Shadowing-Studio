import { useEffect, useState, useSyncExternalStore } from "react";
import { VideoDisplayController } from "../services/videoDisplayController";
import { videoPlayerService } from "../services/videoPlayerService";
import type { CinemaDisplayMode } from "../types";

/** Connects the display controller to the open movie and the saved settings. */
export function useVideoDisplay({
  movieId,
  mode,
  autoCrop,
  videoReady,
}: {
  movieId: number;
  mode: CinemaDisplayMode | null;
  autoCrop: boolean;
  videoReady: boolean;
}) {
  const [controller] = useState(() => new VideoDisplayController(videoPlayerService));
  const state = useSyncExternalStore(controller.subscribe, controller.getState);

  useEffect(() => {
    void controller.setMovie(movieId);
  }, [controller, movieId]);

  useEffect(() => {
    if (mode) controller.setDisplayMode(mode);
  }, [controller, mode]);

  useEffect(() => {
    if (autoCrop && videoReady && controller.needsAutomaticDetection()) {
      void controller.detectBlackBars("auto");
    }
  }, [autoCrop, controller, state, videoReady]);

  return { controller, ...state };
}
