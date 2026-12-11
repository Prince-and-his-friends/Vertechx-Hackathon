import { useCallback, useEffect, useRef, useState } from 'react';
import { wallpaperUrl, warmWallpaper } from '../lib/wallpaper.js';
import '../styles/intro.css';

const KEY = 'sv_intro';

/** Called by the sign-in page right before it navigates into the console. */
export function queueIntro() {
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // storage blocked: the console simply opens without the intro
  }
}

function introQueued() {
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

const SPARKS = Array.from({ length: 26 }, (_, i) => {
  const angle = (i / 26) * 360 + ((i * 47) % 13);
  const dist = 34 + ((i * 29) % 30);
  return { angle, dist, delay: (i % 5) * 18, size: 2 + (i % 3) };
});

/**
 * Post-sign-in splash: a violet point grows, bursts into the wallpaper, the SealVault name
 * appears, and the console fades in underneath. Plays once per sign-in; click or any key skips.
 */
export function SplashIntro() {
  const [active, setActive] = useState(introQueued);
  const [phase, setPhase] = useState('grow');
  const timers = useRef([]);
  const done = useRef(false);

  const finish = useCallback(() => {
    if (done.current) return;
    done.current = true;
    timers.current.forEach(clearTimeout);
    timers.current = [];
    const root = document.documentElement;
    setPhase('reveal');
    root.classList.remove('intro-hold');
    root.classList.add('intro-reveal');
    timers.current.push(
      setTimeout(() => {
        root.classList.remove('intro-reveal');
        setActive(false);
      }, 850),
    );
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      // ignore
    }
    const root = document.documentElement;
    root.classList.add('intro-hold');
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const at = (ms, fn) => timers.current.push(setTimeout(fn, ms));

    if (reduce) {
      setPhase('title');
      at(900, finish);
    } else {
      // The burst waits for the wallpaper (usually already decoded on the sign-in page), max 1.6 s.
      const grownAt = performance.now() + 1050;
      let burstStarted = false;
      const startBurst = () => {
        if (burstStarted || done.current) return;
        burstStarted = true;
        setPhase('burst');
        at(360, () => setPhase('title'));
        at(1800, finish);
      };
      Promise.race([warmWallpaper() || Promise.resolve(), new Promise((r) => setTimeout(r, 1600))]).then(() => {
        const wait = Math.max(0, grownAt - performance.now());
        at(wait, startBurst);
      });
      at(1700, startBurst);
    }

    const skip = (e) => {
      if (e.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
      finish();
    };
    window.addEventListener('keydown', skip);
    return () => {
      window.removeEventListener('keydown', skip);
      timers.current.forEach(clearTimeout);
      timers.current = [];
      root.classList.remove('intro-hold', 'intro-reveal');
    };
  }, [active, finish]);

  if (!active) return null;

  return (
    <div className={`intro is-${phase}`} onClick={finish} role="presentation">
      <div className="intro-nebula" aria-hidden="true">
        <div className="intro-nebula-img" style={{ backgroundImage: `url(${wallpaperUrl()})` }} />
      </div>
      <div className="intro-full" aria-hidden="true" style={{ backgroundImage: `url(${wallpaperUrl()})` }} />
      <div className="intro-flash" aria-hidden="true" />
      <div className="intro-ring" aria-hidden="true" />
      <div className="intro-ring intro-ring-2" aria-hidden="true" />
      <div className="intro-sparks" aria-hidden="true">
        {SPARKS.map((s, i) => (
          <i
            key={i}
            style={{
              '--a': `${s.angle}deg`,
              '--d': `${s.dist}vmax`,
              '--s': `${s.size}px`,
              animationDelay: `${s.delay}ms`,
            }}
          />
        ))}
      </div>
      <div className="intro-core" aria-hidden="true" />
      <div className="intro-title">
        <span className="intro-word">SealVault</span>
        <span className="intro-tag">Secure exam paper release</span>
      </div>
    </div>
  );
}
