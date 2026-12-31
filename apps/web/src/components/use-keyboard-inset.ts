import { useEffect, useState } from 'react';
import type { VisiblePart } from '@/lib/visible-part.ts';
import { visibleArea } from './visible-area.ts';

/** Safari tells a new height up to 40 ms before it pushes the page up for it: placed at once, things would jump. */
const SETTLE_MS = 50;

const same = (a: VisiblePart, b: VisiblePart) => a.top === b.top && a.bottom === b.bottom && a.below === b.below;

/** visibleArea() as the keyboard comes and goes; undefined until first measured, and without a visualViewport. */
export function useVisibleArea(): VisiblePart | undefined {
  const [area, setArea] = useState<VisiblePart>();
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let later: ReturnType<typeof setTimeout> | undefined;
    const follow = () => {
      clearTimeout(later);
      const now = visibleArea();
      setArea((last) => (last && same(last, now) ? last : now));
    };
    const settle = () => {
      clearTimeout(later);
      later = setTimeout(follow, SETTLE_MS);
    };
    follow();
    viewport.addEventListener('resize', settle);
    viewport.addEventListener('scroll', follow);
    // The push itself; the viewport's own scroll comes up to 0.4 s after it.
    window.addEventListener('scroll', follow);
    return () => {
      clearTimeout(later);
      viewport.removeEventListener('resize', settle);
      viewport.removeEventListener('scroll', follow);
      window.removeEventListener('scroll', follow);
    };
  }, []);
  return area;
}

/**
 * How much of the bottom of the layout viewport the on-screen keyboard covers, in pixels. Safari
 * on iOS does not shrink the layout viewport when the keyboard opens, so something fixed to the
 * bottom would sit behind it; lifting it by this much keeps it in view. 0 without a keyboard, and
 * wherever the browser has no visualViewport.
 */
export function useKeyboardInset(): number {
  return useVisibleArea()?.below ?? 0;
}
