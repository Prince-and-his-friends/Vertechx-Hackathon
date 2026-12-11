/**
 * Marks low-power devices with `html.perf-lite` before the first render: glass panels become
 * solid (no live backdrop blur) and chart canvases render at 1x. `?lite=1` / `?lite=0`
 * forces it on or off for the tab (useful on a weak projector laptop).
 */
function detectLite() {
  try {
    const q = new URLSearchParams(window.location.search).get('lite');
    if (q === '1') sessionStorage.setItem('sv_lite', '1');
    if (q === '0') sessionStorage.setItem('sv_lite', '0');
    const saved = sessionStorage.getItem('sv_lite');
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {
    // storage blocked: fall through to the heuristic
  }
  if (window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches) return true;
  const mem = navigator.deviceMemory; // Chromium only; Safari and Firefox keep full glass
  const cores = navigator.hardwareConcurrency || 8;
  return mem !== undefined && (mem <= 2 || (mem <= 4 && cores <= 4));
}

if (typeof window !== 'undefined' && detectLite()) {
  document.documentElement.classList.add('perf-lite');
}
