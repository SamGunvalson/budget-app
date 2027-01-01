import { useEffect, useState } from 'react';

/**
 * True while a sticky element is held away from its place in the page.
 *
 * @param {React.RefObject<HTMLElement>} markerRef  empty element directly before the sticky one
 * @param {boolean} enabled  false when the sticky element is not rendered
 */
export default function useStuck(markerRef, enabled) {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    const update = () => {
      const marker = markerRef.current;
      const bar = marker?.nextElementSibling;
      if (!bar) return;
      setStuck(bar.getBoundingClientRect().top - marker.getBoundingClientRect().bottom > 1);
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    // Content above can collapse without a scroll event (no scroll anchoring).
    const observer = new ResizeObserver(update);
    observer.observe(document.body);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer.disconnect();
    };
  }, [markerRef, enabled]);
  return enabled && stuck;
}
