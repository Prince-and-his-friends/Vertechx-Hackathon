import { useEffect } from 'react';

/** Sets the browser tab title for the current page, e.g. "Console · GHOST PAPER". */
export function usePageTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} · GHOST PAPER` : 'GHOST PAPER';
  }, [title]);
}
