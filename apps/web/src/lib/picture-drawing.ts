// What the user draws on a picture of a comment (kb/plans/2026-12-23-viewer-annotation/index.md 功能 1), before it becomes
// part of it. The points are shares of the picture, so one path serves twice: over the picture on the page, and in the
// picture that is sent (features/coordinator/picture-canvas.ts).

import { type Point, placed, type Stroke, type Tool } from '@vibench/connection/strokes';

export { type Point, type Stroke, strokePath, type Tool } from '@vibench/connection/strokes';


interface Size {
  width: number;
  height: number;
}

/** Shorter than this it was a tap. */
const TAP = 4;
/** A canvas takes no more on an iPhone, and a model no longer side. */
const AREA_LIMIT = 16_000_000;
const SIDE_LIMIT = 8000;

const inside = (at: number) => Math.min(1, Math.max(0, at));

export const started = (tool: Tool, [x, y]: Point): Stroke => ({ tool, points: [[inside(x), inside(y)]] });

export function extended({ tool, points }: Stroke, [x, y]: Point): Stroke {
  const at: Point = [inside(x), inside(y)];
  return { tool, points: tool === 'pen' ? [...points, at] : [points[0]!, at] };
}


/** False for a tap, which draws nothing. */
export function worthKeeping({ points }: Stroke, shown: Size): boolean {
  const [[x, y], ...rest] = placed(points, shown) as [Point, ...Point[]];
  return rest.some((at) => Math.hypot(at[0] - x, at[1] - y) >= TAP);
}


/** The size a picture is drawn anew in: its own, unless that is too large. */
export function drawnSize({ width, height }: Size): Size {
  const scale = Math.min(1, SIDE_LIMIT / Math.max(width, height), Math.sqrt(AREA_LIMIT / (width * height)));
  const fit = (side: number) => Math.max(1, Math.floor(side * scale));
  return { width: fit(width), height: fit(height) };
}

const EXTENSIONS: Record<string, { ours: string; also: RegExp }> = {
  'image/png': { ours: 'png', also: /\.png$/i },
  'image/jpeg': { ours: 'jpg', also: /\.jpe?g$/i },
};

/** Its name once it is of another type. */
export function drawnName(name: string, mime: string): string {
  const type = EXTENSIONS[mime];
  if (!type || type.also.test(name)) return name;
  return `${name.replace(/\.[^.]{1,5}$/, '')}.${type.ours}`;
}
