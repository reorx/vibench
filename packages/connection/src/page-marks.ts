import type { Point, Stroke, Tool } from './strokes.ts';

// Marking a place of an HTML file (kb/plans/2026-12-23-viewer-annotation/index.md 功能 2–4). The page runs in a frame at an
// opaque origin, where the viewer cannot reach it: so it is shown with a script of Vibench's in it (page/, put there by
// mark-document.ts), which does nothing until the viewer says so, then picks, outlines and numbers the places, and
// draws the picture of one. The two talk in the messages below. What the user writes never enters the page.
//
// A page an Agent wrote can send whatever it likes: the viewer reads only the messages of the frame it shows, through
// readPageSaid, and takes from them no more than a place, and a picture it decodes before use.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How the element of a place is found again: by its path, and only if it and what is around it still say the same. */
export interface Anchor {
  /** Which child, from <html> down. */
  path: readonly number[];
  words: string;
  near: string;
}

/** A place of a page. The box and what was drawn are in CSS pixels from the element's top left corner. */
export interface PagePlace {
  anchor: Anchor;
  /** What the element says; '' when that would not name the place. */
  words: string;
  selector: string;
  rect: Box;
  strokes: readonly Stroke[];
  pageWidth: number;
}

export interface PageMark {
  id: string;
  /** Its number. */
  n: number;
  sent: boolean;
  place: PagePlace;
}

/** The one being written on. */
export interface OpenPlace {
  /** Of the mark it is; null: a new one. */
  id: string | null;
  place: PagePlace;
  /** What is drawn with; null: the next press picks another place. */
  tool: Tool | null;
}

/** What the viewer tells the page. */
export type ViewerSays =
  /** Marking begins or ends. touch: with fingers, of which two scroll. */
  | { type: 'aim'; on: boolean; touch: boolean }
  /** All there is to draw. */
  | { type: 'marks'; marks: readonly PageMark[]; open: OpenPlace | null }
  /** Scrolls to a mark and lights it up. */
  | { type: 'show'; id: string }
  /** Draws the picture of a place. */
  | { type: 'shoot'; request: string; place: PagePlace };

/** What the page tells the viewer. */
export type PageSays =
  /** The script is there; also the answer to `aim`. */
  | { type: 'ready' }
  /** A new place (`fresh`), or the open one as it was changed. box: where it is in the frame. */
  | { type: 'picked'; fresh: boolean; place: PagePlace; box: Box }
  /** The number of a mark was pressed. box: where the mark is in the frame. */
  | { type: 'opened'; id: string; box: Box }
  /** Where the open place is now, null when it is not on the page, and the marks that are not. */
  | { type: 'moved'; box: Box | null; away: readonly string[] }
  /** Two fingers went on where nothing of the page scrolls any further: by so much, for what the frame stands in. */
  | { type: 'panned'; left: number; top: number }
  /** Escape was pressed in the page: while marking, or when the page had no use for it itself. */
  | { type: 'escaped' }
  /** png null: it could not be drawn. partial: a style or a picture of the page could not be read. */
  | { type: 'shot'; request: string; png: ArrayBuffer | null; width: number; height: number; partial: boolean };

/** How far a box stands off the element it was put around. */
export const PICK_MARGIN = 3;
export const WORDS_LIMIT = 120;
export const SELECTOR_LIMIT = 300;
export const NEAR_LIMIT = 200;
/** As large as an attachment may be (attachments.ts). */
export const SHOT_LIMIT = 16 * 1024 * 1024;
const MARKS = 500;
const DEPTH = 1000;
const STROKES = 200;
const POINTS = 20_000;

export const viewerSays = (said: ViewerSays) => ({ vibenchMarks: said });
export const pageSays = (said: PageSays) => ({ vibenchMark: said });

type Shape = Record<string, unknown>;
const isShape = (value: unknown): value is Shape =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isText = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit;
const isId = (value: unknown): value is string => isText(value, 200) && value !== '';
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
const every = <T>(value: unknown, limit: number, each: (value: unknown) => value is T): value is T[] =>
  Array.isArray(value) && value.length <= limit && value.every(each);

export function isBox(value: unknown): value is Box {
  return isShape(value) && [value.x, value.y, value.w, value.h].every(isNumber) && +value.w! >= 0 && +value.h! >= 0;
}

const isTool = (value: unknown): value is Tool => value === 'box' || value === 'arrow' || value === 'pen';
const isPoint = (value: unknown): value is Point =>
  Array.isArray(value) && value.length === 2 && isNumber(value[0]) && isNumber(value[1]);
export const isStroke = (value: unknown): value is Stroke =>
  isShape(value) && isTool(value.tool) && every(value.points, POINTS, isPoint) && value.points.length > 0;
const isStep = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

export const isAnchor = (value: unknown): value is Anchor =>
  isShape(value) &&
  every(value.path, DEPTH, isStep) &&
  isText(value.words, WORDS_LIMIT) &&
  isText(value.near, NEAR_LIMIT);

export function isPagePlace(value: unknown): value is PagePlace {
  if (!isShape(value)) return false;
  const { anchor, words, selector, rect, strokes, pageWidth } = value;
  return (
    isAnchor(anchor) &&
    isText(words, WORDS_LIMIT) &&
    isText(selector, SELECTOR_LIMIT) &&
    isBox(rect) &&
    every(strokes, STROKES, isStroke) &&
    isNumber(pageWidth) &&
    pageWidth > 0
  );
}

/** Only what is known of it, so that nothing else goes along. */
const placeOf = ({ anchor, words, selector, rect, strokes, pageWidth }: PagePlace): PagePlace => ({
  anchor: { path: [...anchor.path], words: anchor.words, near: anchor.near },
  words,
  selector,
  rect: boxOf(rect),
  strokes: strokes.map(({ tool, points }) => ({ tool, points })),
  pageWidth,
});
const boxOf = ({ x, y, w, h }: Box): Box => ({ x, y, w, h });

const isMark = (value: unknown): value is PageMark =>
  isShape(value) && isId(value.id) && isNumber(value.n) && isFlag(value.sent) && isPagePlace(value.place);
const isOpen = (value: unknown): value is OpenPlace =>
  isShape(value) &&
  (value.id === null || isId(value.id)) &&
  isPagePlace(value.place) &&
  (value.tool === null || isTool(value.tool));

/** What the viewer said, on the page's side; undefined for anything else. */
export function readViewerSaid(data: unknown): ViewerSays | undefined {
  const said = isShape(data) ? data.vibenchMarks : undefined;
  if (!isShape(said)) return undefined;
  const { type, on, touch, marks, open, id, request, place } = said;
  if (type === 'aim' && isFlag(on) && isFlag(touch)) return { type, on, touch };
  if (type === 'marks' && every(marks, MARKS, isMark) && (open === null || isOpen(open)))
    return {
      type,
      marks: marks.map(({ id, n, sent, place }) => ({ id, n, sent, place: placeOf(place) })),
      open: open && { id: open.id, place: placeOf(open.place), tool: open.tool },
    };
  if (type === 'show' && isId(id)) return { type, id };
  if (type === 'shoot' && isId(request) && isPagePlace(place)) return { type, request, place: placeOf(place) };
  return undefined;
}

/** What the page said, on the viewer's side; undefined for anything else. */
export function readPageSaid(data: unknown): PageSays | undefined {
  const said = isShape(data) ? data.vibenchMark : undefined;
  if (!isShape(said)) return undefined;
  const { type, fresh, place, box, id, away, left, top, request, png, width, height, partial } = said;
  if (type === 'ready' || type === 'escaped') return { type };
  if (type === 'panned' && isNumber(left) && isNumber(top)) return { type, left, top };
  if (type === 'picked' && isFlag(fresh) && isPagePlace(place) && isBox(box))
    return { type, fresh, place: placeOf(place), box: boxOf(box) };
  if (type === 'opened' && isId(id) && isBox(box)) return { type, id, box: boxOf(box) };
  if (type === 'moved' && (box === null || isBox(box)) && every(away, MARKS, isId))
    return { type, box: box && boxOf(box), away: [...away] };
  if (type === 'shot' && isId(request) && isFlag(partial) && isPng(png) && isSide(width) && isSide(height))
    return { type, request, png, width, height, partial };
  return undefined;
}

const isSide = (value: unknown): value is number => isStep(value) && value <= 20_000;
const isPng = (value: unknown): value is ArrayBuffer | null =>
  value === null || (value instanceof ArrayBuffer && value.byteLength > 0 && value.byteLength <= SHOT_LIMIT);
