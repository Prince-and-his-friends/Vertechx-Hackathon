import { memo, useCallback, useEffect, useRef } from 'react';

const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#$%&@<>/\\[]{}=+*';

/**
 * Hover "scramble → decode" text effect. Writes textContent directly from a rAF loop,
 * so React never re-renders per frame. An invisible copy of the real text reserves the
 * width (no layout shift). Screen readers get the real text. Off under reduced motion.
 */
export const ScrambleText = memo(function ScrambleText({
  text,
  as: Tag = 'span',
  className = '',
  duration = 900,
  onMount = true,
  hover = true,
  ...rest
}) {
  const liveRef = useRef(null);
  const rafRef = useRef(0);

  const run = useCallback(() => {
    const el = liveRef.current;
    if (!el) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      el.textContent = text;
      return;
    }
    cancelAnimationFrame(rafRef.current);
    const chars = [...text];
    const start = performance.now();
    const step = duration / Math.max(chars.length, 1);
    let lastSwap = 0;
    let shown = chars.map(() => '');
    const tick = (now) => {
      const t = now - start;
      if (now - lastSwap > 45) {
        lastSwap = now;
        shown = chars.map((c, i) => {
          if (c === ' ') return ' ';
          if (t >= (i + 1) * step) return c;
          return GLYPHS[(Math.random() * GLYPHS.length) | 0];
        });
        el.textContent = shown.join('');
      }
      if (t < duration + step) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        el.textContent = text;
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [text, duration]);

  useEffect(() => {
    if (onMount) run();
    return () => cancelAnimationFrame(rafRef.current);
  }, [onMount, run]);

  return (
    <Tag
      className={`scramble ${className}`.trim()}
      aria-label={text}
      onMouseEnter={hover ? run : undefined}
      onFocus={hover ? run : undefined}
      {...rest}
    >
      <span className="scramble-ghost" aria-hidden="true">
        {text}
      </span>
      <span className="scramble-live" aria-hidden="true" ref={liveRef}>
        {text}
      </span>
    </Tag>
  );
});
