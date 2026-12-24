import type { Box } from '@vibench/connection/page-marks';
import type { Point, Stroke } from '@vibench/connection/strokes';

// The places marked on a picture (features/coordinator/MarkLayer.tsx), in shares of it, and where the user writes on a
// place of any file. What happens in a web page is packages/connection's (page/).

interface Size {
  width: number;
  height: number;
}

export type Corner = 'nw' | 'ne' | 'sw' | 'se';
export const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];

/** Shorter than this it was a press. The same as on a web page, and so is what a press marks. */
const DRAG = 6;
const SMALL = { width: 110, height: 48 };
/** Of the picture around the place, in pixels as it is shown. */
const MARGIN = 40;

const within = (at: number, most = 1) => Math.min(most, Math.max(0, at));

function between([x1, y1]: Point, [x2, y2]: Point): Box {
  const [left, right] = [within(Math.min(x1, x2)), within(Math.max(x1, x2))];
  const [top, bottom] = [within(Math.min(y1, y2)), within(Math.max(y1, y2))];
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** Pressed at one point and let go at another: the box between them, or a small one around a press. */
export function pickedIn(from: Point, to: Point, shown: Size): Box {
  const [across, down] = [(to[0] - from[0]) * shown.width, (to[1] - from[1]) * shown.height];
  if (Math.hypot(across, down) >= DRAG) return between(from, to);
  const [w, h] = [Math.min(1, SMALL.width / shown.width), Math.min(1, SMALL.height / shown.height)];
  return { x: within(from[0] - w / 2, 1 - w), y: within(from[1] - h / 2, 1 - h), w, h };
}

/** One corner is dragged; the one across from it stays. */
export function resized({ x, y, w, h }: Box, corner: Corner, to: Point): Box {
  return between([corner.includes('w') ? x + w : x, corner.includes('n') ? y + h : y], to);
}

/** What is cut out of the picture for a place, in the picture's own pixels: with what was drawn, and some around it. */
export function cutAround({ x, y, w, h }: Box, strokes: readonly Stroke[], natural: Size, shown: Size): Box {
  const points: Point[] = [[x, y], [x + w, y + h], ...strokes.flatMap((stroke) => stroke.points)];
  const cut = (at: number, side: 'width' | 'height') => {
    const ends = points.map((point) => point[at]!);
    const margin = MARGIN / shown[side];
    const from = Math.floor(within(Math.min(...ends) - margin) * natural[side]);
    return [from, Math.ceil(within(Math.max(...ends) + margin) * natural[side]) - from] as const;
  };
  const [[left, width], [top, height]] = [cut(0, 'width'), cut(1, 'height')];
  return { x: left, y: top, w: width, h: height };
}

/** Between the place and the box, and between the box and the edge. */
const [GAP, EDGE] = [12, 10];

/**
 * Where the box to write in stands, for a place in the area the file is shown in: under it, over it, or beside it. In
 * sight always, also of a place scrolled away.
 */
export function writingPlace({ x, y, w, h }: Box, area: Size, box: Size): { left: number; top: number } {
  const fit = (at: number, side: 'width' | 'height') => Math.max(EDGE, Math.min(at, area[side] - box[side] - EDGE));
  const fits = (at: number, side: 'width' | 'height') => fit(at, side) === at;
  const under = [x, y + h + GAP] as const;
  const over = [x, y - GAP - box.height] as const;
  const [left, top] = [under, over].find(([, at]) => fits(at, 'height')) ??
    [[x + w + GAP, y] as const, [x - GAP - box.width, y] as const].find(([at]) => fits(at, 'width')) ?? [x, area.height];
  return { left: fit(left, 'width'), top: fit(top, 'height') };
}
