import type { Box } from '@vibench/connection/page-marks';

// 「电脑宽度」 on a phone (features/files/DeskView.tsx, kb/docs/coordinator/ui/02-work.md「电脑宽度」): a web page laid out
// as on a desktop screen, all of it made small enough to be seen, or as large as there, a piece at a time. Everything in
// CSS pixels; a point is one of the page's screen.

export interface Size {
  w: number;
  h: number;
}
export interface Spot {
  x: number;
  y: number;
}

/** The desktop's screen: as wide as the drawings of one usually are, and never lower than a small laptop's. */
const DESK = { w: 1280, h: 720 };
/** Left around the whole of it. */
const RIM = 8;

/** How large the page is laid out where the phone has `room` for it: as high as fits, so that little scrolls twice. */
export const deskSize = (room: Size): Size => ({ w: DESK.w, h: Math.max(DESK.h, room.h) });

/** How small it is made to be seen whole. */
export function allScale(size: Size, room: Size): number {
  const by = Math.min((room.w - 2 * RIM) / size.w, (room.h - 2 * RIM) / size.h);
  // No room at all while the viewer is being laid out: not a size of its own, but never a negative one.
  return Math.min(1, Math.max(0.01, by));
}

/** The point pressed on the whole of it, `press` from its top left corner. */
export const pointAt = (press: Spot, scale: number): Spot => ({ x: press.x / scale, y: press.y / scale });

const within = (at: number, most: number) => Math.min(Math.max(0, most), Math.max(0, at));

/** The piece in sight as large as it is, with `middle` in the middle as far as the edges let it. Its x and y are scrolled to. */
export function seenAround(middle: Spot, size: Size, room: Size): Box {
  return {
    x: within(middle.x - room.w / 2, size.w - room.w),
    y: within(middle.y - room.h / 2, size.h - room.h),
    w: Math.min(room.w, size.w),
    h: Math.min(room.h, size.h),
  };
}

/** What is in the middle, scrolled so far. */
export const middleAt = (scrolled: Spot, room: Size): Spot => ({
  x: scrolled.x + room.w / 2,
  y: scrolled.y + room.h / 2,
});
