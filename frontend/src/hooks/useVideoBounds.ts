import { useEffect, useRef } from "react";
import { videoPlayerService } from "../services/videoPlayerService";

/**
 * Reports the rectangle of the element (in physical pixels) to the Rust side,
 * which positions the native MPV surface behind the transparent video hole.
 * Uses ResizeObserver + requestAnimationFrame instead of polling.
 */
export function useVideoBounds<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || !active) {
      return;
    }
    let frame = 0;

    const report = () => {
      const rect = element.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      const width = Math.round(rect.width * ratio);
      const height = Math.round(rect.height * ratio);
      if (width < 2 || height < 2) {
        return;
      }
      void videoPlayerService
        .setVideoBounds({
          x: Math.round(rect.left * ratio),
          y: Math.round(rect.top * ratio),
          width,
          height,
        })
        .catch(() => undefined);
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(report);
    };

    report();
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    window.addEventListener("resize", schedule);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [active]);

  return ref;
}
