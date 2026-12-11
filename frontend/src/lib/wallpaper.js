import wall960 from '../assets/app/sealvault-wallpaper-960.webp';
import wall1600 from '../assets/app/sealvault-wallpaper-1600.webp';
import wall2560 from '../assets/app/sealvault-wallpaper-2560.webp';

let chosen = null;

/** One wallpaper size per device (same URL everywhere, so the browser cache is shared). */
export function wallpaperUrl() {
  if (chosen) return chosen;
  if (typeof window === 'undefined') return wall1600;
  const px = Math.max(window.screen?.width || 0, window.innerWidth || 0) * Math.min(window.devicePixelRatio || 1, 2);
  chosen = px > 2000 ? wall2560 : px > 1100 ? wall1600 : wall960;
  return chosen;
}

let warmed = null;

/** Download and decode the wallpaper ahead of time (called from the sign-in page). */
export function warmWallpaper() {
  if (warmed || typeof Image === 'undefined') return warmed;
  const img = new Image();
  img.decoding = 'async';
  img.src = wallpaperUrl();
  warmed = (img.decode ? img.decode() : Promise.resolve()).catch(() => undefined);
  return warmed;
}
