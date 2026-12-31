import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import './grip.css';

/** An arrow key's step. */
const STEP = 8;

/**
 * The line at a column's edge, to pull it wider or narrower; pressed twice, the usual width. `change` follows the
 * pointer; `keep` comes once, with the width it was left at, and not for a press that moved nothing.
 */
export function Grip({
  name,
  className = '',
  width,
  least,
  most,
  usual,
  edge = 'right',
  change,
  keep,
}: {
  /** What a screen reader calls it: 「侧栏的宽度」. */
  name: string;
  className?: string;
  /** As the column is seen. */
  width: number;
  least: number;
  most: number;
  usual: number;
  /** The edge of the column it stands at. */
  edge?: 'left' | 'right';
  change: (width: number) => void;
  keep: (width: number) => void;
}) {
  const wider = edge === 'right' ? 1 : -1;
  const within = (next: number) => Math.max(least, Math.min(most, Math.round(next)));
  const drag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const grip = event.currentTarget;
    grip.setPointerCapture(event.pointerId);
    grip.dataset.on = '';
    const from = event.clientX;
    const to = (x: number) => within(width + (x - from) * wider);
    const move = (moved: PointerEvent) => change(to(moved.clientX));
    const stop = (last: PointerEvent) => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', stop);
      grip.removeEventListener('pointercancel', stop);
      delete grip.dataset.on;
      if (last.type !== 'pointerup') change(width);
      else if (to(last.clientX) !== width) keep(to(last.clientX));
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', stop);
    grip.addEventListener('pointercancel', stop);
  };
  const step = (event: KeyboardEvent) => {
    const by = { ArrowLeft: -STEP, ArrowRight: STEP }[event.key];
    if (!by) return;
    event.preventDefault();
    keep(within(width + by * wider));
  };
  return (
    <div
      className={`grip ${className}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={name}
      aria-valuenow={width}
      aria-valuemin={least}
      aria-valuemax={most}
      tabIndex={0}
      onPointerDown={drag}
      onDoubleClick={() => keep(usual)}
      onKeyDown={step}
    />
  );
}
