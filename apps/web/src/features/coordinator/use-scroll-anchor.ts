import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { marksNear, watchNear } from './near-blocks.ts';

// Keeps a reader's place in a scrolled column while what is above it changes: older entries read in
// front, a queued bubble moving into its block, a block's reply arriving higher up. The place is the
// first marked element (`data-anchor`) in view and how far from the top it sits; after the content
// changed, the column scrolls so that element is there again. A reader at the end is left to the
// follower (use-follow-end.ts). Two changes are the reader's own: folding or unfolding every call
// (`folded`) holds what they read besides the calls, and opening one fold holds the line they pressed.
// What moves the place without the content changing holds it too: a narrower window wrapping the lines anew, a
// block the browser skipped drawn again at its height for the new width (coordinator.css), which can happen on
// any scroll, before it paints. Before the place is taken anew, the old one is checked: where it moved by more
// than the column scrolled, the column scrolls by the difference. Only the blocks near the view are measured
// (near-blocks.ts).

interface Place {
  key: string;
  top: number;
  atEnd: boolean;
  /** The column's scrollTop when it was taken. */
  scrolled: number;
  /** The one after it, for when the first is drawn under another key: a run of steps goes by its first step. */
  next: { key: string; top: number } | null;
  /** The first in view that is not a call (`data-call`): it is drawn alike whether the calls are folded. */
  kept: { key: string; top: number } | null;
}

export function useScrollAnchor(
  scroll: RefObject<HTMLElement | null>,
  content: unknown,
  /** Whether the follower keeps the column at its end now, also when the place was taken on its way there. */
  following: () => boolean,
  followPx = 24,
  /** Numeric range covered by visible marks, including entries folded under one mark. */
  onPlace?: (view: { from: number; to: number; atEnd: boolean }) => void,
  folded = false,
): {
  /** The next change of the content leaves this element where it is. */
  pin: (element: HTMLElement) => void;
  /**
   * The page itself has just taken the column elsewhere: the reader's place is there now. The browser tells
   * the scroll a frame later, and what is drawn in between would put them back where they were.
   */
  moved: () => void;
} {
  const place = useRef<Place | null>(null);
  const pinned = useRef<{ element: HTMLElement; top: number } | null>(null);
  const wasFolded = useRef(folded);
  const follows = useRef(following);
  follows.current = following;
  /**
   * Takes the place anew; `steady`: first holds the old one where nothing but a scroll should have moved it;
   * `jumped`: the page has just scrolled the column far.
   */
  const capture = useRef((_steady?: boolean, _jumped?: boolean) => {});
  capture.current = (steady = false, jumped = false) => {
    const element = scroll.current;
    if (!element) return;
    const before = place.current;
    if (steady && before && !before.atEnd && !follows.current())
      hold(element, before, element.scrollTop - before.scrolled);
    const view = element.getBoundingClientRect();
    const { top, bottom } = view;
    const marks = marksNear(element, view, jumped);
    const at = marks.findIndex((marked) => marked.getBoundingClientRect().bottom > top);
    const spot = (marked: HTMLElement) => ({
      key: marked.dataset.anchor!,
      top: marked.getBoundingClientRect().top - top,
    });
    const kept = at < 0 ? undefined : marks.slice(at).find((marked) => marked.dataset.call === undefined);
    // Past the last of them (cards at the end), what grows above it still moves what is read.
    const first = at < 0 ? (marks.at(-1) ?? lastMark(element)) : marks[at];
    const next = at < 0 ? undefined : marks[at + 1];
    place.current = first
      ? {
          ...spot(first),
          atEnd: element.scrollHeight - element.scrollTop - element.clientHeight <= followPx,
          scrolled: element.scrollTop,
          next: next ? spot(next) : null,
          kept: kept && kept.getBoundingClientRect().top < bottom ? spot(kept) : null,
        }
      : null;
    if (onPlace && first) {
      let from = Infinity;
      let to = 0;
      for (let i = at < 0 ? marks.length - 1 : at; i >= 0 && i < marks.length; i++) {
        const mark = marks[i]!;
        if (mark.getBoundingClientRect().top >= bottom) break;
        for (const seq of [mark.dataset.anchor, ...(mark.dataset.holds?.split(' ') ?? [])]) {
          const n = Number(seq);
          if (n > 0) {
            from = Math.min(from, n);
            to = Math.max(to, n);
          }
        }
      }
      if (to) onPlace({ from, to, atEnd: place.current!.atEnd || follows.current() });
    }
  };

  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    // A block that changed size by itself, or a narrower or shorter window that wrapped the lines anew, moves
    // things without a scroll: the reader stays where they were, then the place is taken there.
    return watchNear(
      element,
      () => capture.current(true),
      () => capture.current(true),
    );
  }, [scroll]);
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const keep = () => capture.current(true);
    element.addEventListener('scroll', keep, { passive: true });
    return () => element.removeEventListener('scroll', keep);
  }, [scroll]);

  useLayoutEffect(() => {
    const element = scroll.current;
    const pin = pinned.current;
    pinned.current = null;
    const regrouped = wasFolded.current !== folded;
    wasFolded.current = folded;
    const held = regrouped && place.current?.kept ? { ...place.current, ...place.current.kept } : place.current;
    if (element && pin?.element.isConnected) {
      const moved = pin.element.getBoundingClientRect().top - element.getBoundingClientRect().top - pin.top;
      if (Math.abs(moved) >= 1) element.scrollTop += moved;
    } else if (element && held && !held.atEnd && !following()) hold(element, held);
    capture.current();
  }, [content, folded, scroll]);

  const moved = useCallback(() => capture.current(false, true), []);
  return {
    moved,
    pin: (element) => {
      const column = scroll.current;
      if (!column) return;
      pinned.current = { element, top: element.getBoundingClientRect().top - column.getBoundingClientRect().top };
    },
  };
}

/** Scrolls the column so that the place taken is where it was, less what the column scrolled since (`scrolled`). */
function hold(element: HTMLElement, held: Place, scrolled = 0) {
  // What is drawn from several entries lists them (`data-holds`) and goes by its first: once it has grown at
  // its front, the one the reader was at is found among them.
  for (const spot of [held, held.next]) {
    const marked = spot && markOf(element, spot.key);
    if (!marked) continue;
    const moved = marked.getBoundingClientRect().top - element.getBoundingClientRect().top - spot.top + scrolled;
    if (Math.abs(moved) >= 1) element.scrollTop += moved;
    break;
  }
}

/** The last marked element: found without measuring any. */
function lastMark(root: HTMLElement): HTMLElement | undefined {
  const marks = root.querySelectorAll<HTMLElement>('[data-anchor]');
  return marks[marks.length - 1];
}

function markOf(root: HTMLElement, key: string): HTMLElement | null {
  const escaped = CSS.escape(key);
  return (
    root.querySelector<HTMLElement>(`[data-anchor="${escaped}"]`) ??
    root.querySelector<HTMLElement>(`[data-holds~="${escaped}"]`)
  );
}
