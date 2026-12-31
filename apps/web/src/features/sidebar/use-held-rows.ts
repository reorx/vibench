import { type PointerEvent, type RefObject, useContext, useEffect, useRef, useState } from 'react';
import { useStable } from '@/features/coordinator/stable.ts';
import type { Section } from '@/lib/sidebar-list.ts';
import { SidebarTimer } from './timers.ts';

const HOLD_MS = 3000;
/** A list still moving scrolls again sooner than this. */
const SCROLL_MS = 250;

/**
 * While the mouse moves over a list or the keyboard is at work in it, its groups stay as they stood: a row that comes
 * in above would change what the user is about to press. Let go when the mouse leaves or has rested for three seconds.
 * A finger does not hover: on the phone (`scroller`) they stay while the list scrolls, and while a row says so.
 */
export function useHeldRows<Row, S extends Section<Row>>(
  now: readonly S[] | undefined,
  key: (row: Row) => string,
  /** How the list is grouped and ordered: changed, it shows at once. */
  mode: string,
  scroller?: RefObject<HTMLElement | null>,
) {
  const [held, setHeld] = useState<readonly S[] | null>(null);
  const [lastMode, setLastMode] = useState(mode);
  if (lastMode !== mode) {
    setLastMode(mode);
    setHeld(null);
  }
  const schedule = useContext(SidebarTimer);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);

  const busy = useRef(false);

  function release() {
    cancel.current?.();
    cancel.current = null;
    setHeld(null);
  }
  function hold(ms: number) {
    if (!now) return;
    cancel.current?.();
    setHeld((sections) => sections ?? now);
    cancel.current = schedule(() => !busy.current && release(), ms);
  }
  const scrolled = useStable(() => hold(SCROLL_MS));
  useEffect(() => {
    const element = scroller?.current;
    element?.addEventListener('scroll', scrolled, { passive: true });
    return () => element?.removeEventListener('scroll', scrolled);
  }, [scroller, scrolled]);
  const mouse = (run: () => void) => (event: PointerEvent) => {
    if (event.pointerType === 'mouse') run();
  };
  return {
    held,
    /** For what the user changes themselves: it shows at once. */
    release,
    /** Something of a row is open: its sheet goes with it when it changes its place. */
    keep: useStable((on: boolean) => {
      busy.current = on;
      if (on) hold(SCROLL_MS);
      else release();
    }),
    /** Gone by the user's own hand: the snapshot is not to bring it back. */
    forget: (gone: string) =>
      setHeld(
        (sections) =>
          sections &&
          sections
            .map((section) => ({ ...section, rows: section.rows.filter((row) => key(row) !== gone) }))
            .filter((section) => section.rows.length > 0),
      ),
    list: scroller
      ? undefined
      : {
          onPointerMove: mouse(() => hold(HOLD_MS)),
          onPointerLeave: mouse(release),
          onKeyDownCapture: () => hold(HOLD_MS),
        },
  };
}
