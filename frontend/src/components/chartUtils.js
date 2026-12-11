// Shared by the 3D chart (three.js chunk) and its flat HTML fallback.
export const DEFAULT_COLORS = ['#38bdf8', '#8f9cff', '#34c77b', '#f2a93b'];

/** Round tick values from 0 to max (exclusive of 0), about `target` of them. */
export function niceTicks(max, target = 4) {
  if (!(max > 0)) return [];
  const raw = max / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const ticks = [];
  for (let v = step; v <= max + step * 1e-6; v += step) ticks.push(Number(v.toFixed(6)));
  return ticks;
}

/** Pixel ratio for chart canvases: sharp enough, but never the 3x of high-DPI phones. */
export function chartPixelRatio() {
  if (typeof window === 'undefined') return 1;
  const lite = document.documentElement.classList.contains('perf-lite');
  return Math.min(window.devicePixelRatio || 1, lite ? 1 : 1.5);
}
