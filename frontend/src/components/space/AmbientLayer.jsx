import { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { chooseAmbientMode, detectWebGL2, readAmbientOverride } from './ambientMode.js';

// Separate lazy chunk: three.js never ships in the /trustee or /center bundles.
const SpaceCanvas = lazy(() => import('./SpaceCanvas.jsx'));

class CanvasBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { broken: false };
  }

  static getDerivedStateFromError() {
    return { broken: true };
  }

  componentDidCatch() {
    // Chunk failed to load (e.g. offline) or WebGL threw — fall back to the CSS stage silently.
    this.props.onFail?.('boundary');
  }

  render() {
    return this.state.broken ? null : this.props.children;
  }
}

function useMedia(query, fallback = false) {
  const get = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : fallback);
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/**
 * One global, rAF-throttled pointer handler (no React re-renders) drives:
 *  - cursor-tracking glow on buttons and glass cards (--mx / --my)
 *  - magnetic pull on regular/large buttons (--tx / --ty)
 *  - page cursor spotlight + revealed dot grid (transform-only layers)
 *  - proximity reveal on KPI tiles, pipeline steps and .prox elements (--prox 0..1)
 * plus a click ripple on every button (works on touch too).
 */
function usePointerFx(enabled, spotRef, dotsRef) {
  useEffect(() => {
    let raf = 0;
    let evt = null;
    let magnet = null;
    let proxEls = [];
    let proxAt = 0;
    const resetMagnet = () => {
      if (magnet) {
        magnet.style.setProperty('--tx', '0px');
        magnet.style.setProperty('--ty', '0px');
        magnet = null;
      }
    };
    const apply = () => {
      raf = 0;
      if (!evt) return;
      const { clientX: x, clientY: y } = evt;
      const t = evt.target instanceof Element ? evt.target : null;

      if (spotRef.current) spotRef.current.style.transform = `translate3d(${x - 360}px, ${y - 360}px, 0)`;
      if (dotsRef.current) {
        dotsRef.current.style.transform = `translate3d(${x - 200}px, ${y - 200}px, 0)`;
        dotsRef.current.style.backgroundPosition = `${-(x - 200)}px ${-(y - 200)}px`;
      }
      if (!t) return;

      for (const el of [t.closest('.btn'), t.closest('.glass-card')]) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${x - r.left}px`);
        el.style.setProperty('--my', `${y - r.top}px`);
      }

      const btn = t.closest('.btn, .magnetic');
      const canPull = btn && !btn.disabled && !btn.classList.contains('btn-sm');
      if (btn !== magnet) resetMagnet();
      if (canPull) {
        magnet = btn;
        const r = btn.getBoundingClientRect();
        const dx = Math.max(-1, Math.min(1, (x - (r.left + r.width / 2)) / (r.width / 2)));
        const dy = Math.max(-1, Math.min(1, (y - (r.top + r.height / 2)) / (r.height / 2)));
        const k = r.width > 200 ? 7 : 5;
        btn.style.setProperty('--tx', `${(dx * k).toFixed(1)}px`);
        btn.style.setProperty('--ty', `${(dy * k * 0.6).toFixed(1)}px`);
      }

      const now = performance.now();
      if (now - proxAt > 400) {
        proxAt = now;
        proxEls = Array.from(document.querySelectorAll('.prox, .kpi-box, .pipeline-step, .feature-orb')).slice(0, 40);
      }
      for (const el of proxEls) {
        const r = el.getBoundingClientRect();
        const cx = Math.max(r.left, Math.min(x, r.right));
        const cy = Math.max(r.top, Math.min(y, r.bottom));
        const d = Math.hypot(x - cx, y - cy);
        const p = d >= 220 ? 0 : 1 - d / 220;
        el.style.setProperty('--prox', p.toFixed(2));
      }
    };
    const onMove = (e) => {
      if (e.pointerType === 'touch') return;
      evt = e;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onLeave = () => {
      resetMagnet();
      if (spotRef.current) spotRef.current.style.transform = 'translate3d(-9999px, 0, 0)';
      if (dotsRef.current) dotsRef.current.style.transform = 'translate3d(-9999px, 0, 0)';
    };
    // Click ripple: a span scaled with transform/opacity, removed when done.
    const onDown = (e) => {
      const b = e.target instanceof Element ? e.target.closest('.btn') : null;
      if (!b || b.disabled) return;
      const r = b.getBoundingClientRect();
      const s = Math.max(r.width, r.height) * 2.2;
      const span = document.createElement('span');
      span.className = 'btn-ripple';
      span.style.width = `${s}px`;
      span.style.height = `${s}px`;
      span.style.left = `${e.clientX - r.left - s / 2}px`;
      span.style.top = `${e.clientY - r.top - s / 2}px`;
      b.appendChild(span);
      setTimeout(() => span.remove(), 650);
    };
    document.addEventListener('pointerdown', onDown, { passive: true });
    if (enabled) {
      document.addEventListener('pointermove', onMove, { passive: true });
      document.documentElement.addEventListener('pointerleave', onLeave);
    }
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      if (raf) cancelAnimationFrame(raf);
      resetMagnet();
    };
  }, [enabled, spotRef, dotsRef]);
}

/**
 * Global ambient layer: WebGL space backdrop where allowed, otherwise nothing
 * (NavShell's CSS starfield stage is always underneath as the fallback).
 */
export function AmbientLayer() {
  const { pathname } = useLocation();
  const reducedMotion = useMedia('(prefers-reduced-motion: reduce)');
  const wide = useMedia('(min-width: 769px)');
  const finePointer = useMedia('(hover: hover)', true);
  const [override] = useState(() => (typeof window !== 'undefined' ? readAmbientOverride() : null));
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);

  const spotRef = useRef(null);
  const dotsRef = useRef(null);
  const fx = finePointer && !reducedMotion;
  usePointerFx(fx, spotRef, dotsRef);

  const mode = chooseAmbientMode({
    pathname,
    width: wide ? 1024 : 375,
    reducedMotion,
    hasWebGL2: wide && !reducedMotion ? detectWebGL2(override !== 'force') : false,
    failed,
    override,
  });

  // CSS stage fades out only once the canvas has painted its first frame.
  useEffect(() => {
    document.documentElement.dataset.ambient = mode === 'webgl' && ready ? 'webgl' : 'css';
  }, [mode, ready]);

  useEffect(() => {
    if (mode !== 'webgl') setReady(false);
  }, [mode]);

  const handleReady = useCallback(() => setReady(true), []);
  const handleFail = useCallback(() => {
    setReady(false);
    setFailed(true);
  }, []);

  return (
    <>
      {mode === 'webgl' && (
        <div className={`space-canvas-host ${ready ? 'ready' : ''}`.trim()} aria-hidden="true">
          <CanvasBoundary onFail={handleFail}>
            <Suspense fallback={null}>
              <SpaceCanvas onReady={handleReady} onFail={handleFail} probe={override !== 'force'} />
            </Suspense>
          </CanvasBoundary>
        </div>
      )}
      {fx && (
        <>
          <div ref={spotRef} className="cursor-spotlight" aria-hidden="true" />
          <div ref={dotsRef} className="cursor-dots" aria-hidden="true" />
        </>
      )}
    </>
  );
}
