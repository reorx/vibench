import { type Anchor, PICK_MARGIN, type PagePlace } from '@vibench/connection/page-marks';
import type { Stroke } from '@vibench/connection/strokes';
import { itemName, type PageItem, sidesOf } from './acceptance-page.ts';
import type { CoordinatorAttachment, CoordinatorSpot } from './api/types.ts';
import type { DraftPicture } from './comment-pictures.ts';
import type { AnnotationDraft, DraftMark, SentGroup } from './coordinator-annotations.ts';

// The places marked on a version, as the viewer shows them (kb/plans/2026-12-23-viewer-annotation/index.md 功能 2–6): which
// number each has, which are on what is shown, and what each is called. Keeping and sending them is
// coordinator-annotations.ts, what happens in a web page packages/connection src/page-marks.ts.

export type Spot = Omit<CoordinatorSpot, 'shot'>;

/** What a mark is on: of a version's files one that came along, or a picture of a page's item; neither: the main file. */
export type MarkedOn = Pick<Spot, 'file' | 'picture'>;

/** A mark of the version, sent or not. */
export interface NumberedMark {
  n: number;
  id: string;
  sent: boolean;
  text: string;
  spot: Spot;
  /** Where on the web page; without it this device cannot find it there. */
  anchor?: Anchor;
  strokes: readonly Stroke[];
  partial?: boolean;
  shot: DraftPicture | CoordinatorAttachment | null;
  /** Of one that was sent: the message. */
  entry?: number;
}

/** What is kept of a place picked on a web page. */
export const spotOf = ({ anchor, words, selector, rect, strokes, pageWidth }: PagePlace): Required<
  Pick<DraftMark, 'anchor' | 'strokes'>
> & { spot: Spot } => ({ spot: { element: { words, selector }, rect, pageWidth }, anchor, strokes });

/** The place again, to be drawn on the page; null for one that is not known to be on it. */
export function pagePlace({ spot, anchor, strokes }: Pick<NumberedMark, 'spot' | 'anchor' | 'strokes'>): PagePlace | null {
  if (!anchor || !spot.element || spot.pageWidth === undefined) return null;
  const { element, rect, pageWidth } = spot;
  return { anchor, words: element.words, selector: element.selector, rect, strokes, pageWidth };
}

/** Those sent first, by message, then those that are not: sending one leaves its number as it is. */
export function numbered({ marks, marked }: AnnotationDraft, groups: readonly SentGroup[]): NumberedMark[] {
  const sent = groups
    .toSorted((a, b) => a.entry - b.entry)
    .flatMap(({ entry, marks: went }) =>
      went.map(({ id, text, spot: { shot, ...spot } }, n) => {
        const known = marked[entry]?.[n];
        return { id, sent: true, text, spot, strokes: [], ...known, shot, entry };
      }),
    );
  const drafts = marks.map(({ pictures: _, ...mark }) => ({ ...mark, sent: false }));
  return [...sent, ...drafts].map((mark, at) => ({ ...mark, n: at + 1 }));
}

/** Those on one thing: a web page's only as this device knows where on it they are. */
export function marksOn(marks: readonly NumberedMark[], { file, picture }: MarkedOn): NumberedMark[] {
  return marks.filter(({ spot, anchor }) => {
    if (spot.element && !anchor) return false;
    return spot.file === file && spot.picture?.item === picture?.item && spot.picture?.side === picture?.side;
  });
}

/** As many characters of what an element says as a line of the panel has room for. */
const LABEL = 14;

/** 「「保存」附近」: what was marked, in words the user can find it by. `item`: of the page it is on, as it is now. */
export function spotLabel({ element, picture, file, rect }: Spot, item?: PageItem): string {
  if (element) {
    const words = element.words.length > LABEL ? `${element.words.slice(0, LABEL)}…` : element.words;
    if (!words) return '页面上的一块';
    return rect.x === -PICK_MARGIN && rect.y === -PICK_MARGIN ? `「${words}」` : `「${words}」附近`;
  }
  if (picture) {
    const sides = item ? sidesOf(item) : [];
    const name = sides.length > 1 ? sides.find(({ side }) => side === picture.side)?.name : undefined;
    return name ? `${name}的图里的一块` : '图里的一块';
  }
  return file ? `图 ${file} 里的一块` : '图里的一块';
}

/** The same with what it is on, for a list: the item, or the file that came along. */
export const markPlace = (spot: Spot, item?: PageItem): string =>
  [item && itemName(item), spot.element && spot.file, spotLabel(spot, item)].filter(Boolean).join('：');
