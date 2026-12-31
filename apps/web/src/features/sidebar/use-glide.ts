import { type RefObject, useLayoutEffect, useRef } from 'react';

/** Rows that change places glide there. `order` says who stands where; the rest of what is drawn moves nothing. */
export function useGlide(list: RefObject<HTMLElement | null>, order: string) {
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const was = places.current;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const origin = element.getBoundingClientRect().top - element.scrollTop;
    places.current = new Map();
    for (const node of element.querySelectorAll<HTMLElement>('[data-key]')) {
      const key = node.dataset.key!;
      const top = node.getBoundingClientRect().top - origin;
      places.current.set(key, top);
      const from = was.get(key);
      if (still || from === undefined || Math.abs(from - top) < 1) continue;
      node.animate([{ transform: `translateY(${from - top}px)` }, { transform: 'none' }], {
        duration: 220,
        easing: 'cubic-bezier(.2,.7,.2,1)',
      });
    }
  }, [list, order]);
}
