import {
  createContext,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { allScale, deskSize, middleAt, pointAt, type Size, type Spot, seenAround } from '@/lib/desk-view.ts';

// 「电脑宽度」 around the frame of a web page (kb/docs/coordinator/ui/02-work.md「电脑宽度」): laid out as on a desktop
// screen, all of it small or a piece as large as there. Dragging is the browser's own: what the page does not scroll by
// itself goes on to what the frame stands in. Which of these it is, features/coordinator/use-desk.ts holds; the styles
// are in review.css.

/** off: as wide as the phone, as any file. all: the whole screen, made small. full: as large as on the desktop. */
export type DeskLook = 'off' | 'all' | 'full';

export interface DeskNow {
  look: DeskLook;
  /** From the whole of it to a piece. */
  zoom: () => void;
  /** What the piece can do is said. Not yet; now; it was. */
  hint: 'before' | 'now' | 'after';
  /** What scrolls, for the marks (use-marking.ts). */
  scroller: RefObject<HTMLDivElement | null>;
}

/** Given by a viewer that has it; without it a page is shown as ever. */
export const Desk = createContext<DeskNow | undefined>(undefined);

export function DeskView({ children }: { children: ReactNode }) {
  const desk = useContext(Desk);
  return desk ? <Layers desk={desk}>{children}</Layers> : children;
}

/**
 * Always the same three around the same frame, whatever the look: in another parent the page would load anew, and what
 * the user did in it would be gone.
 */
function Layers({ desk: { look, zoom, hint, scroller }, children }: { desk: DeskNow; children: ReactNode }) {
  const on = look !== 'off';
  const [room, setRoom] = useState<Size | null>(null);
  /** The middle of what the user looked at last; null: nothing yet. */
  const middle = useRef<Spot | null>(null);
  /** Where it was scrolled to by us: that is no choice of the user's. */
  const laid = useRef<Spot | null>(null);

  useLayoutEffect(() => {
    if (!on) return;
    const { current: area } = scroller;
    if (!area) return;
    const measure = () =>
      setRoom((was) => {
        const { clientWidth: w, clientHeight: h } = area;
        return was?.w === w && was.h === h ? was : { w, h };
      });
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    measure();
    return () => {
      observer.disconnect();
      setRoom(null);
    };
  }, [on, scroller]);

  const size = on && room ? deskSize(room) : null;
  const scale = size && room && look === 'all' ? allScale(size, room) : 1;

  useLayoutEffect(() => {
    if (look !== 'full' || !room) return;
    const { x, y } = seenAround(middle.current ?? { x: 0, y: 0 }, deskSize(room), room);
    middle.current ??= middleAt({ x, y }, room);
    laid.current = { x, y };
    scroller.current?.scrollTo({ left: x, top: y, behavior: 'instant' });
  }, [look, room, scroller]);

  const scrolled = () => {
    const { current: area } = scroller;
    // As it is turned the browser moves it by itself, before it is measured.
    if (look !== 'full' || !area || !room || area.clientWidth !== room.w || area.clientHeight !== room.h) return;
    const at = { x: area.scrollLeft, y: area.scrollTop };
    if (laid.current && Math.abs(at.x - laid.current.x) <= 1 && Math.abs(at.y - laid.current.y) <= 1) return;
    laid.current = null;
    middle.current = middleAt(at, room);
  };
  const pick = (event: MouseEvent) => {
    // Not with the keyboard, which presses nowhere.
    if (event.detail > 0) {
      const { left, top } = event.currentTarget.getBoundingClientRect();
      middle.current = pointAt({ x: event.clientX - left, y: event.clientY - top }, scale);
    }
    zoom();
  };

  const whole = look === 'all' && size && room;
  const seen = whole && middle.current && seenAround(middle.current, size, room);
  /** Under the whole of it, where there is room for a line. */
  const under = whole ? (room.h + size.h * scale) / 2 + 14 : 0;
  return (
    <div className="rv-desk" data-look={look}>
      <div ref={scroller} className="rv-desk-scroll" onScroll={scrolled}>
        <div className="rv-desk-size" style={size ? laidOut(size, scale) : undefined}>
          {children}
          {whole ? (
            <button type="button" className="rv-desk-pick" aria-label={PICK} onClick={pick}>
              {seen ? (
                <span
                  className="rv-desk-seen"
                  style={{ left: seen.x * scale, top: seen.y * scale, width: seen.w * scale, height: seen.h * scale }}
                />
              ) : null}
            </button>
          ) : null}
        </div>
      </div>
      {whole && under + 24 <= room.h ? (
        <p className="rv-desk-tip" style={{ top: under }} aria-hidden>
          {PICK}
        </p>
      ) : null}
      <p className="rv-desk-hint" role="status" data-on={hint === 'now' && look === 'full' ? '' : undefined}>
        {hint === 'before' ? '' : '拖动看别处，点按照常操作'}
      </p>
    </div>
  );
}

const PICK = '点一处，放大看那里';

const laidOut = ({ w, h }: Size, scale: number) =>
  ({
    width: w * scale,
    height: h * scale,
    '--rv-desk-w': `${w}px`,
    '--rv-desk-h': `${h}px`,
    '--rv-desk-by': scale,
  }) as CSSProperties;
