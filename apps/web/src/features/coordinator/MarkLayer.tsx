import type { Box } from '@vibench/connection/page-marks';
import type { Point, Stroke } from '@vibench/connection/strokes';
import {
  type PointerEvent,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Markable } from '@/features/files/markable.ts';
import type { MarkedOn } from '@/lib/coordinator-marks.ts';
import { marksOn, type NumberedMark } from '@/lib/coordinator-marks.ts';
import { type Corner, CORNERS, pickedIn, resized } from '@/lib/mark-places.ts';
import { extended, started, strokePath, worthKeeping } from '@/lib/picture-drawing.ts';
import { type Marking, MarkingNow } from './use-marking.ts';
import './marks.css';

// The marks of a picture on our own page (use-marking.ts): the file itself, one of a page's items, or one in
// a Markdown file. It stands beside the picture in the positioned element that holds it, and lies over it. Only the
// numbers are there to be pressed until the user marks; then it takes the pointer, and two fingers scroll. No text of its
// own: the passages of a Markdown file are counted in the text around it.

interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}

type Press =
  | { kind: 'aim'; from: Point; to: Point }
  | { kind: 'corner'; corner: Corner; to: Point }
  | { kind: 'draw'; stroke: Stroke };

const share = (at: number) => `${at * 100}%`;
const styleOf = ({ x, y, w, h }: Box) => ({ left: share(x), top: share(y), width: share(w), height: share(h) });

/** Around the files shown: they can be marked, and their pictures get this over them. */
export function MarkingFiles({ marking, children }: { marking: Marking | null; children: ReactNode }) {
  const page = marking?.page;
  const markable = useMemo(() => page && { ...page, over: (on: MarkedOn) => <MarkLayer on={on} /> }, [page]);
  return (
    <MarkingNow.Provider value={marking}>
      <Markable.Provider value={markable}>{children}</Markable.Provider>
    </MarkingNow.Provider>
  );
}

export function MarkLayer({ on }: { on: MarkedOn }) {
  const marking = useContext(MarkingNow)!;
  const { file, picture } = on;
  const layer = useRef<HTMLSpanElement>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [press, setPress] = useState<Press | null>(null);
  const fingers = useRef(new Map<number, Point>());
  const { aiming, open: written, tool, lit, marks } = marking;

  const say = marking.picture;
  useLayoutEffect(() => {
    const holder = layer.current!.parentElement!;
    const observer = new ResizeObserver(() => measure());
    const measure = () => {
      const image = holder.querySelector('img');
      if (image) observer.observe(image);
      const there = image && image.naturalWidth > 0 && image.offsetWidth > 0 ? image : null;
      say(on, there);
      setPlace((held) => {
        if (!there) return null;
        const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = there;
        const same = held?.left === left && held.top === top && held.width === width && held.height === height;
        return same ? held : { left, top, width, height };
      });
    };
    observer.observe(holder);
    // Of a picture, which does not bubble.
    holder.addEventListener('load', measure, true);
    measure();
    return () => {
      observer.disconnect();
      holder.removeEventListener('load', measure, true);
      say(on, null);
    };
  }, [say, file, picture?.item, picture?.side]);

  const here = marksOn(marks, on);
  const isHere = (spot: MarkedOn) =>
    spot.file === file && spot.picture?.item === picture?.item && spot.picture?.side === picture?.side;
  const open = written && isHere(written.spot) ? written : null;
  const rect =
    open && (press?.kind === 'corner' ? resized(open.spot.rect, press.corner, press.to) : open.spot.rect);

  /** Of a place of the picture, in the window. */
  const inWindow = ({ x, y, w, h }: Box): Box => {
    const { left, top, width, height } = layer.current!.getBoundingClientRect();
    return { x: left + x * width, y: top + y * height, w: w * width, h: h * height };
  };
  const { moved } = marking;
  const openKey = open?.key;
  const at = JSON.stringify([rect, place]);
  useLayoutEffect(() => {
    if (openKey === undefined || !rect || !place) return;
    const follow = () => moved(inWindow(rect));
    follow();
    window.addEventListener('scroll', follow, { capture: true, passive: true });
    window.addEventListener('resize', follow);
    return () => {
      window.removeEventListener('scroll', follow, { capture: true });
      window.removeEventListener('resize', follow);
    };
  }, [openKey, at]);

  const litHere = lit && isHere(lit.spot) ? lit : null;
  const drawn = place !== null;
  useEffect(() => {
    if (litHere && drawn)
      layer.current?.querySelector('.mk-spot.lit')?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [litHere, drawn]);

  const pointOf = (event: PointerEvent): Point => {
    const box = layer.current!.getBoundingClientRect();
    return [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height];
  };
  const down = (event: PointerEvent, corner?: Corner) => {
    if (event.pointerType === 'touch') fingers.current.set(event.pointerId, [event.clientX, event.clientY]);
    if (fingers.current.size > 1) return setPress(null);
    if (event.button !== 0 || press) return;
    event.stopPropagation();
    layer.current!.setPointerCapture(event.pointerId);
    const from = pointOf(event);
    if (corner) setPress({ kind: 'corner', corner, to: from });
    else if (open && !open.sent && tool) setPress({ kind: 'draw', stroke: started(tool, from) });
    else setPress({ kind: 'aim', from, to: from });
  };
  const move = (event: PointerEvent) => {
    const was = fingers.current.get(event.pointerId);
    if (was) {
      fingers.current.set(event.pointerId, [event.clientX, event.clientY]);
      const count = fingers.current.size;
      // Each finger moves the page by its share.
      if (count > 1)
        return scrollBy(layer.current!, (was[0] - event.clientX) / count, (was[1] - event.clientY) / count);
    }
    if (!press) return;
    const to = pointOf(event);
    setPress((held) => {
      if (!held) return held;
      return held.kind === 'draw' ? { ...held, stroke: extended(held.stroke, to) } : { ...held, to };
    });
  };
  const over = (event: PointerEvent) => {
    fingers.current.delete(event.pointerId);
    setPress(null);
  };
  const up = (event: PointerEvent) => {
    over(event);
    if (!press || !place) return;
    if (press.kind === 'aim') {
      const picked = pickedIn(press.from, press.to, place);
      return marking.pick(on, picked, inWindow(picked));
    }
    if (!open) return;
    if (press.kind === 'corner') return marking.reshape({ rect: resized(open.spot.rect, press.corner, press.to) });
    if (worthKeeping(press.stroke, place)) marking.reshape({ strokes: [...open.strokes, press.stroke] });
  };
  /** While one is written on, a press elsewhere on the picture puts it away. */
  const taken = aiming || open !== null;
  const strokes = open ? [...open.strokes, ...(press?.kind === 'draw' ? [press.stroke] : [])] : [];
  return (
    <span
      ref={layer}
      data-annotation-ui
      className={`mk-layer not-annotatable${taken ? ' taken' : ''}`}
      style={place ?? { display: 'none' }}
      onPointerDown={taken ? down : undefined}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={over}
      onMouseDown={(event) => taken && event.preventDefault()}
    >
      {place
        ? here.map((mark) =>
            mark.id === open?.id ? null : (
              <Mark
                key={mark.id}
                mark={mark}
                place={place}
                quiet={!taken}
                lit={mark.id === litHere?.id}
                onPress={() => marking.press(mark.id, inWindow(mark.spot.rect))}
              />
            ),
          )
        : null}
      {place && press?.kind === 'aim' ? (
        <span className="mk-aim" style={styleOf(pickedIn(press.from, press.to, place))} />
      ) : null}
      {place && open && rect ? (
        <>
          <Ink strokes={strokes} place={place} />
          <span className={`mk-spot${open.sent ? ' sent' : ''}`} style={styleOf(rect)}>
            {open.sent
              ? null
              : CORNERS.map((corner) => (
                  <i key={corner} className={`mk-corner ${corner}`} onPointerDown={(event) => down(event, corner)} />
                ))}
          </span>
        </>
      ) : null}
    </span>
  );
}

function Mark({
  mark: { n, sent, text, spot, strokes },
  place,
  quiet,
  lit,
  onPress,
}: {
  mark: NumberedMark;
  place: Place;
  quiet: boolean;
  lit: boolean;
  onPress: () => void;
}) {
  const shows = !quiet || lit;
  return (
    <>
      {shows ? <Ink strokes={strokes} place={place} /> : null}
      <span className={`mk-spot${sent ? ' sent' : ''}${shows ? '' : ' quiet'}${lit ? ' lit' : ''}`} style={styleOf(spot.rect)}>
        <button
          type="button"
          className="mk-pin"
          data-n={n}
          aria-label={`第 ${n} 条标注：${text}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onPress}
        />
      </span>
    </>
  );
}

function Ink({ strokes, place }: { strokes: readonly Stroke[]; place: Place }) {
  if (strokes.length === 0) return null;
  return (
    <svg className="mk-ink" aria-hidden>
      {strokes.map((stroke, at) => {
        const d = strokePath(stroke, place);
        return (
          <g key={at}>
            <path className="halo" d={d} />
            <path d={d} />
          </g>
        );
      })}
    </svg>
  );
}

/** By what the picture stands in: each way the nearest that can go on. */
function scrollBy(from: Element, left: number, top: number): void {
  const nearest = (can: (at: Element, style: CSSStyleDeclaration) => boolean) => {
    for (let at = from.parentElement; at; at = at.parentElement) if (can(at, getComputedStyle(at))) return at;
    return null;
  };
  const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll';
  nearest((at, { overflowX }) => scrolls(overflowX) && at.scrollWidth > at.clientWidth)?.scrollBy({ left });
  nearest((at, { overflowY }) => scrolls(overflowY) && at.scrollHeight > at.clientHeight)?.scrollBy({ top });
}
