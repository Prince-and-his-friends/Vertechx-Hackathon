import { useEffect, useState } from 'react';

/**
 * True once the element has come within `margin` of the viewport, and stays true.
 * Lets heavy WebGL scenes start only when someone scrolls toward them.
 */
export function useNearViewport(ref, margin = '320px 0px') {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near) return undefined;
    const el = ref.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin: margin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, margin, near]);
  return near;
}
