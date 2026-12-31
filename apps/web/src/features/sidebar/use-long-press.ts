import { type MouseEvent, type PointerEvent, useContext, useEffect, useRef } from 'react';
import { SidebarTimer } from './timers.ts';

const HELD_MS = 450;
/** A finger that rests still moves a little. */
const SLACK = 8;

/**
 * For a row that a tap opens: held for a moment it does something else, and letting go does nothing more. Scrolling
 * calls it off, which the browser says with a pointercancel. The right button asks for the same.
 */
export function useLongPress(run: () => void) {
  const schedule = useContext(SidebarTimer);
  const waiting = useRef<(() => void) | null>(null);
  const from = useRef({ x: 0, y: 0 });
  const stop = () => {
    waiting.current?.();
    waiting.current = null;
  };
  useEffect(() => () => waiting.current?.(), []);
  return {
    onPointerDown: ({ button, isPrimary, clientX: x, clientY: y }: PointerEvent) => {
      stop();
      if (button !== 0 || !isPrimary) return;
      from.current = { x, y };
      waiting.current = schedule(() => {
        waiting.current = null;
        swallowClick();
        run();
      }, HELD_MS);
    },
    onPointerMove: ({ clientX, clientY }: PointerEvent) => {
      if (Math.hypot(clientX - from.current.x, clientY - from.current.y) > SLACK) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onPointerLeave: stop,
    // The browser's own menu of a link, which some open on a long press too.
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault();
      if (!waiting.current) run();
    },
  };
}

/** The click of letting go, on the row or on what has come under the finger. */
function swallowClick(): void {
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const done = () => {
    document.removeEventListener('click', swallow, true);
    document.removeEventListener('pointerdown', done, true);
  };
  document.addEventListener('click', swallow, true);
  document.addEventListener('pointerdown', done, true);
}
