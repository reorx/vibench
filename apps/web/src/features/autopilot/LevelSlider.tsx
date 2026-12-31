import { type CSSProperties, type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';
import type { AutopilotLevel } from '@/lib/api/types.ts';
import { LEVELS, levelAt } from '@/lib/autopilot.ts';
import './autopilot.css';

const LAST = LEVELS.length - 1;
const STEPS: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };

/**
 * The four levels on a line: dragged by mouse or finger, or moved with the arrow keys. While it is dragged only the
 * words beside it follow (`onPreview`, null once it is let go); a level is picked when it is let go.
 */
export function LevelSlider({
  level,
  label,
  small = false,
  disabled = false,
  onPreview,
  onPick,
}: {
  level: AutopilotLevel;
  label: string;
  /** Without the names under it: a row says the level beside it. */
  small?: boolean;
  disabled?: boolean;
  onPreview?: (level: AutopilotLevel | null) => void;
  onPick: (level: AutopilotLevel) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  // Where the finger is, from 0 to 3; null: not dragged.
  const [held, setHeld] = useState<number | null>(null);
  const at = levelAt(level);
  const near = held === null ? at : Math.round(held);
  const pick = (index: number) => index !== at && onPick(LEVELS[index]!.key);
  const under = (event: PointerEvent) => {
    const box = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(LAST, ((event.clientX - box.left) / box.width) * LAST));
  };
  const follow = (event: PointerEvent) => {
    const x = under(event);
    setHeld(x);
    onPreview?.(LEVELS[Math.round(x)]!.key);
  };
  const letGo = () => {
    setHeld(null);
    onPreview?.(null);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const to = event.key === 'Home' ? 0 : event.key === 'End' ? LAST : at + (STEPS[event.key] ?? Number.NaN);
    if (Number.isNaN(to) || disabled) return;
    event.preventDefault();
    pick(Math.max(0, Math.min(LAST, to)));
  };
  return (
    <div
      className={`au-slider${small ? ' small' : ''}${held === null ? '' : ' drag'}`}
      style={{ '--x': `${((held ?? at) / LAST) * 100}%` } as CSSProperties}
      data-level={LEVELS[near]!.key}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={LAST}
      aria-valuenow={near}
      aria-valuetext={LEVELS[near]!.name}
      aria-disabled={disabled || undefined}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        follow(event);
      }}
      onPointerMove={(event) => held !== null && follow(event)}
      onPointerUp={(event) => {
        if (held === null) return;
        const to = Math.round(under(event));
        letGo();
        pick(to);
      }}
      onPointerCancel={letGo}
    >
      <div className="au-track" ref={track}>
        <i className="au-fill" />
        {LEVELS.map(({ key }, index) => (
          <i key={key} className="au-stop" style={{ left: `${(index / LAST) * 100}%` }} />
        ))}
        <i className="au-thumb" />
      </div>
      {small ? null : (
        <div className="au-names" aria-hidden="true">
          {LEVELS.map(({ key, name }, index) => (
            <span key={key} className={index === near ? 'on' : undefined} style={{ left: `${(index / LAST) * 100}%` }}>
              {name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
