/**
 * Decides whether the WebGL backdrop may run. Pure function so it is unit-tested.
 * WebGL only on desktop-class screens, on analyst/admin routes, never on phones,
 * /trustee or /center/*, never under prefers-reduced-motion, and only with WebGL2.
 */
export const WEBGL_ROUTES = ['/hq', '/forensics', '/audit'];
export const MIN_WEBGL_WIDTH = 769;

export function chooseAmbientMode({ pathname = '', width = 0, reducedMotion = false, hasWebGL2 = false, failed = false, override = null } = {}) {
  if (override === 'off') return 'css';
  if (failed) return 'css';
  if (reducedMotion) return 'css';
  if (width < MIN_WEBGL_WIDTH) return 'css';
  if (!WEBGL_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`))) return 'css';
  if (!hasWebGL2) return 'css';
  return 'webgl';
}

/**
 * Manual override for the demo laptop: `?ambient=off|force` (remembered for the tab).
 * off   → always the CSS stage (e.g. weak projector laptop)
 * force → WebGL even on software GPUs, and skip the slow-GPU fallback probe
 */
const OVERRIDE_KEY = 'ghost_ambient';
export function readAmbientOverride() {
  try {
    const q = new URLSearchParams(window.location.search).get('ambient');
    if (q === 'off' || q === 'force' || q === 'auto') {
      if (q === 'auto') sessionStorage.removeItem(OVERRIDE_KEY);
      else sessionStorage.setItem(OVERRIDE_KEY, q);
    }
    const v = sessionStorage.getItem(OVERRIDE_KEY);
    return v === 'off' || v === 'force' ? v : null;
  } catch {
    return null;
  }
}

const webgl2Cache = {};
export function detectWebGL2(strict = true) {
  const key = strict ? 'strict' : 'loose';
  if (key in webgl2Cache) return webgl2Cache[key];
  let ok = false;
  try {
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2', strict ? { failIfMajorPerformanceCaveat: true } : undefined);
      ok = Boolean(gl);
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    ok = false;
  }
  webgl2Cache[key] = ok;
  return ok;
}
