/** Converts "#rgb" / "#rrggbb" to an rgba() string (safe on older WebView2). */
export function hexToRgba(hex: string | null | undefined, alpha: number, fallback = "16, 19, 24"): string {
  const value = (hex ?? "").trim().replace(/^#/, "");
  let rgb = fallback;
  if (value.length === 3 && /^[0-9a-fA-F]{3}$/.test(value)) {
    const r = parseInt(value[0] + value[0], 16);
    const g = parseInt(value[1] + value[1], 16);
    const b = parseInt(value[2] + value[2], 16);
    rgb = `${r}, ${g}, ${b}`;
  } else if (value.length === 6 && /^[0-9a-fA-F]{6}$/.test(value)) {
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    rgb = `${r}, ${g}, ${b}`;
  }
  const safeAlpha = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 1));
  return `rgba(${rgb}, ${safeAlpha})`;
}
