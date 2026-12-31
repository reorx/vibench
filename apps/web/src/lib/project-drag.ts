// A project dragged by a finger (features/sidebar/CoordinatorTab.tsx): the list is longer than the screen, and the
// finger easily lets go over what is around it.

interface Span {
  top: number;
  bottom: number;
}

/** The project nearest to `y`, and which side of it. Null when that is the one being dragged. */
export function nearestPlace(
  groups: readonly (Span & { id: string })[],
  y: number,
  dragged: string,
): { id: string; after: boolean } | null {
  const away = ({ top, bottom }: Span) => Math.max(top - y, y - bottom, 0);
  const [first, ...rest] = groups;
  if (!first) return null;
  const near = rest.reduce((best, each) => (away(each) < away(best) ? each : best), first);
  return near.id === dragged ? null : { id: near.id, after: y > (near.top + near.bottom) / 2 };
}

const EDGE = 56;
const FASTEST = 600;
const LONGEST_MS = 100;

/** How far the list is to scroll with the finger at `y`, `ms` after the last time: 0 away from its edges. */
export function edgeScroll(y: number, { top, bottom }: Span, ms: number): number {
  const into = (depth: number) => Math.min(Math.max(depth / EDGE, 0), 1);
  const speed = into(y - (bottom - EDGE)) - into(top + EDGE - y);
  return (speed * FASTEST * Math.min(ms, LONGEST_MS)) / 1000;
}
