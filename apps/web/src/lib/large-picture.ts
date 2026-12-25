// The pictures shown large, one at a time (features/coordinator/PagePicture.tsx): which comes next, and where each stands.

export interface Size {
  width: number;
  height: number;
}

export interface Place extends Size {
  left: number;
  top: number;
}

interface Point {
  x: number;
  y: number;
}

/** After the last comes the first again. */
export const stepTo = (at: number, by: number, count: number): number => (((at + by) % count) + count) % count;

/** Screenshots are taken at one, two or three pixels to the point. */
const SCALES = [1, 2, 3];

/** Whether two pictures are of the same width, or were but for the scale they were taken at. */
export function sameScale(sizes: readonly (Size | undefined)[]): boolean {
  const widths = sizes.flatMap((size) => (size ? [size.width] : []));
  if (sizes.length !== 2 || widths.length !== 2) return false;
  const ratio = Math.max(...widths) / Math.min(...widths);
  return SCALES.some((scale) => Math.abs(ratio - scale) <= scale / 100);
}

/**
 * Where pictures that take turns in the same place stand in an area of this size: equally wide, their tops in line, the
 * tallest in the middle, so that nothing jumps from one to the next. Made smaller until they fit, or, `full`, at the
 * size of the widest: then they reach out of the area to the right and down, where it scrolls.
 */
export function laid(sizes: readonly Size[], area: Size, full: boolean): Place[] {
  const width = Math.max(...sizes.map((size) => size.width));
  const heights = sizes.map((size) => (size.height * width) / size.width);
  const tallest = Math.max(...heights);
  const scale = full ? 1 : Math.min(1, area.width / width, area.height / tallest);
  const left = Math.max(0, (area.width - width * scale) / 2);
  const top = Math.max(0, (area.height - tallest * scale) / 2);
  return heights.map((height) => ({ left, top, width: width * scale, height: height * scale }));
}

/** Shorter than this a finger did not mean to slide, in pixels. */
const SLIDE = 40;

/** What a finger that went from one point to another asks for: the next (1), the one before (-1), or nothing (0). */
export function slidBy(from: Point, to: Point): -1 | 0 | 1 {
  const [across, down] = [to.x - from.x, to.y - from.y];
  if (Math.abs(across) <= SLIDE || Math.abs(across) < Math.abs(down) * 1.5) return 0;
  return across < 0 ? 1 : -1;
}
