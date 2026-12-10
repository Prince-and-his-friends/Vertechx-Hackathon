import { Component, Suspense, lazy, useCallback, useEffect, useState } from 'react';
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
 * Cursor-reactive highlight for buttons and glass cards. Writes --mx / --my
 * CSS variables directly (rAF-throttled) so React never re-renders on pointer moves.
 */
function usePointerGlow(enabled) {
  useEffect(() => {
    if (!enabled) return undefined;
    let raf = 0;
    let evt = null;
    const apply = () => {
      raf = 0;
      if (!evt) return;
      const t = evt.target instanceof Element ? evt.target : null;
      if (!t) return;
      const targets = [t.closest('.btn'), t.closest('.glass-card')];
      for (const el of targets) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${evt.clientX - r.left}px`);
        el.style.setProperty('--my', `${evt.clientY - r.top}px`);
      }
    };
    const onMove = (e) => {
      if (e.pointerType === 'touch') return;
      evt = e;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    document.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      document.removeEventListener('pointermove', onMove);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [enabled]);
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

  usePointerGlow(finePointer && !reducedMotion);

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

  if (mode !== 'webgl') return null;

  return (
    <div className={`space-canvas-host ${ready ? 'ready' : ''}`.trim()} aria-hidden="true">
      <CanvasBoundary onFail={handleFail}>
        <Suspense fallback={null}>
          <SpaceCanvas onReady={handleReady} onFail={handleFail} probe={override !== 'force'} />
        </Suspense>
      </CanvasBoundary>
    </div>
  );
}
