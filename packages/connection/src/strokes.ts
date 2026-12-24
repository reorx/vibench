// What the user draws over a file or a picture (kb/plans/2026-12-23-viewer-annotation/index.md 功能 1–3), as the path it
// is drawn with: over the page in the browser, in the picture that is sent, and by the marking script in a page an Agent
// wrote (page/). No dependencies: it runs there too.

export type Tool = 'box' | 'arrow' | 'pen';
/** Across and down. */
export type Point = readonly [x: number, y: number];

export interface Stroke {
  tool: Tool;
  /** The two ends; of the pen, every point. */
  points: readonly Point[];
}

const HEAD = 14;

const px = (value: number) => Number(value.toFixed(2));
export const placed = (points: readonly Point[], { width, height }: { width: number; height: number }) =>
  points.map(([x, y]): Point => [px(x * width), px(y * height)]);

/** As the `d` of an SVG path. The points are shares of what is `shown` so large; without it, they are pixels. */
export function strokePath({ tool, points }: Stroke, shown = { width: 1, height: 1 }): string {
  const at = placed(points, shown);
  const [from, to] = [at[0]!, at.at(-1)!];
  if (tool === 'box') return `M${from.join(' ')}H${to[0]}V${to[1]}H${from[0]}Z`;
  if (tool === 'pen') return `M${at.map((each) => each.join(' ')).join('L')}`;
  const [along, down] = [to[0] - from[0], to[1] - from[1]];
  const turn = Math.atan2(down, along);
  const size = Math.min(HEAD, Math.hypot(along, down) / 2);
  const wing = (by: number) => `${px(to[0] - size * Math.cos(turn + by))} ${px(to[1] - size * Math.sin(turn + by))}`;
  return `M${from.join(' ')}L${to.join(' ')}M${wing(0.5)}L${to.join(' ')}L${wing(-0.5)}`;
}

/** The ink over a file and in the pictures of it: the light under the line, then the line. */
export const INK = [
  { color: 'rgb(255 255 255 / 75%)', width: 6 },
  { color: '#e03131', width: 3 },
] as const;
