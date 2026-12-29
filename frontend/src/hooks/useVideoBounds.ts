import { useEffect, useRef } from "react";
import { videoPlayerService } from "../services/videoPlayerService";
import type { SurfaceLayout, VideoCutout } from "../types";

const CUTOUT_SELECTOR = "[data-video-cutout]";

/**
 * Reports the rectangle of the element (in physical pixels) to the Rust side,
 * which places the native MPV surface over it. Uses ResizeObserver +
 * requestAnimationFrame instead of polling.
 *
 * The surface covers HTML, so controls that float over the picture carry
 * `data-video-cutout="top"` or `"bottom"`; while `cutoutsVisible` is true their
 * rectangles are left out of the surface. `layoutKey` must change when such
 * elements are added or removed.
 */
export function useVideoBounds<T extends HTMLElement>(
  active: boolean,
  cutoutsVisible = false,
  layoutKey: unknown = null,
) {
  const ref = useRef<T | null>(null);
  const lastReport = useRef("");

  useEffect(() => {
    const element = ref.current;
    if (!element || !active) {
      return;
    }
    let frame = 0;
    const cutoutElements = cutoutsVisible
      ? [...document.querySelectorAll<HTMLElement>(CUTOUT_SELECTOR)]
      : [];

    const report = () => {
      const ratio = window.devicePixelRatio || 1;
      // Rounding the edges (not the size) avoids one-pixel gaps.
      const toPixels = (item: HTMLElement) => {
        const rect = item.getBoundingClientRect();
        const x = Math.round(rect.left * ratio);
        const y = Math.round(rect.top * ratio);
        return {
          x,
          y,
          width: Math.round(rect.right * ratio) - x,
          height: Math.round(rect.bottom * ratio) - y,
        };
      };
      const surface = toPixels(element);
      if (surface.width < 2 || surface.height < 2) {
        return;
      }
      let bottomInset = 0;
      const cutouts: VideoCutout[] = [];
      for (const item of cutoutElements) {
        const rect = toPixels(item);
        if (rect.width < 2 || rect.height < 2) continue;
        const y = rect.y - surface.y;
        cutouts.push({
          ...rect,
          x: rect.x - surface.x,
          y,
          radius: Math.round((parseFloat(getComputedStyle(item).borderTopLeftRadius) || 0) * ratio),
        });
        if (item.dataset.videoCutout === "bottom") {
          bottomInset = Math.max(bottomInset, surface.height - y);
        }
      }
      const layout: SurfaceLayout = { ...surface, cutouts, bottomInset };
      const key = JSON.stringify(layout);
      if (key === lastReport.current) return;
      lastReport.current = key;
      void videoPlayerService.setSurfaceLayout(layout).catch(() => {
        lastReport.current = "";
      });
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(report);
    };

    report();
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    cutoutElements.forEach((item) => observer.observe(item));
    window.addEventListener("resize", schedule);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [active, cutoutsVisible, layoutKey]);

  return ref;
}
