import { type Anchor, type Box, NEAR_LIMIT, type PagePlace, SELECTOR_LIMIT, WORDS_LIMIT } from '../src/page-marks.ts';
import type { Stroke } from '../src/strokes.ts';

// Which element a place is on, how it is told, and how it is found again.

const first = (text: string, limit: number) => Array.from(text).slice(0, limit).join('').slice(0, limit);
const lines = (el: Element) =>
  ((el as HTMLElement).innerText ?? el.textContent ?? '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** What an element says, in a line. */
export function wordsOf(el: Element): string {
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const own =
    el.getAttribute('aria-label') ||
    el.getAttribute('alt') ||
    (field && el.type !== 'password' && (el.value || el.placeholder)) ||
    lines(el)[0] ||
    '';
  return first(own.replace(/\s+/g, ' ').trim(), WORDS_LIMIT);
}

/** The words around it: the same button of another tab is another place. */
const nearOf = (el: Element) => (el.parentElement ? first(lines(el.parentElement).join(' '), NEAR_LIMIT) : '');

export function anchorOf(el: Element): Anchor {
  const path: number[] = [];
  for (let at = el; at.parentElement; at = at.parentElement) path.unshift([...at.parentElement.children].indexOf(at));
  return { path, words: wordsOf(el), near: nearOf(el) };
}

/** Never a guess: null unless all three agree and it is on the page now. */
export function elementAt({ path, words, near }: Anchor): Element | null {
  let at: Element | undefined = document.documentElement;
  for (const n of path) at = at?.children[n];
  return at && at.getClientRects().length > 0 && wordsOf(at) === words && nearOf(at) === near ? at : null;
}

/** What whoever changes the page finds it by in its source. */
export function selectorOf(el: Element): string {
  const parts: string[] = [];
  for (let at: Element | null = el; at && at !== document.documentElement && parts.length < 3; at = at.parentElement) {
    const tag = at.localName;
    if (at.id) {
      parts.unshift(`${tag}#${CSS.escape(at.id)}`);
      break;
    }
    const same = at.parentElement ? [...at.parentElement.children].filter((each) => each.localName === tag) : [];
    const nth = same.length > 1 ? `:nth-of-type(${same.indexOf(at) + 1})` : '';
    parts.unshift(`${tag}${at.classList[0] ? `.${CSS.escape(at.classList[0])}` : ''}${nth}`);
  }
  return first(parts.join(' > '), SELECTOR_LIMIT);
}

export const toBox = ({ left, top, width, height }: DOMRect): Box => ({ x: left, y: top, w: width, h: height });

/** In the window. Words alone are as wide as they are written, not as their row. */
export function boxOf(el: Element): Box {
  if (el.children.length > 0 || !el.textContent?.trim() || el.matches('button, a, [role], input, textarea, select, svg *'))
    return toBox(el.getBoundingClientRect());
  const range = document.createRange();
  range.selectNodeContents(el);
  return toBox(range.getBoundingClientRect());
}

const { max, min, abs } = Math;
export const overlap = (a: Box, b: Box): Box => {
  const [x, y] = [max(a.x, b.x), max(a.y, b.y)];
  return { x, y, w: max(0, min(a.x + a.w, b.x + b.w) - x), h: max(0, min(a.y + a.h, b.y + b.h) - y) };
};
export const between = ([ax, ay]: readonly number[], [bx, by]: readonly number[]): Box => ({
  x: min(ax!, bx!),
  y: min(ay!, by!),
  w: abs(ax! - bx!),
  h: abs(ay! - by!),
});
export const holds = (box: Box, x: number, y: number, by = 0) =>
  x >= box.x - by && y >= box.y - by && x <= box.x + box.w + by && y <= box.y + box.h + by;

/** What of this box is not cut off by an element that scrolls or hides what is outside it. */
export function visible(el: Element, box: Box): Box {
  let seen = box;
  for (let at = el.parentElement; at && at !== document.documentElement && at !== document.body; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    if (overflowX === 'visible' && overflowY === 'visible') continue;
    seen = overlap(seen, toBox(at.getBoundingClientRect()));
  }
  return seen;
}

/** The element under a point of the window, whatever is drawn over it. Null: nothing but the page itself. */
export function under(x: number, y: number, over: Element | null): Element | null {
  const el = document.elementsFromPoint(x, y).find((each) => each !== over);
  if (!el || el === document.documentElement || el === document.body) return null;
  // A drawing is one thing, but for the words in it.
  return el.closest('svg text') ?? el.closest('svg') ?? el;
}

/** The one a press there is about. Null: none, or one so large that it is only what the others stand on. */
export function pickable(x: number, y: number, over: Element | null): Element | null {
  const el = under(x, y, over);
  if (!el) return null;
  const { w, h } = boxOf(el);
  const [wide, high] = [window.innerWidth, window.innerHeight];
  return h > high || w * h > (wide * high) / 2 ? null : el;
}

/** What a box drawn by hand is about: the largest element with words in it, else the smallest that holds it. */
export function around(box: Box, over: Element | null): { el: Element; words: string } {
  const size = ({ w, h }: Box) => w * h;
  const slack = 4;
  const inside: { el: Element; box: Box }[] = [];
  let holder: Element = document.body;
  let least = Number.POSITIVE_INFINITY;
  for (const el of document.body.querySelectorAll('*')) {
    if (el === over || (el instanceof SVGElement && !el.matches('svg, svg text'))) continue;
    const at = boxOf(el);
    if (!at.w || !at.h) continue;
    if (holds(box, at.x, at.y) && holds(box, at.x + at.w, at.y + at.h)) inside.push({ el, box: at });
    else if (holds(at, box.x, box.y, slack) && holds(at, box.x + box.w, box.y + box.h, slack) && size(at) <= least) {
      holder = el;
      least = size(at);
    }
  }
  const found = inside
    .sort((a, b) => size(b.box) - size(a.box))
    .find(({ el, box }) => size(visible(el, box)) > 0 && wordsOf(el));
  if (found) return { el: found.el, words: wordsOf(found.el) };
  // The first words of something larger may be far from here.
  return { el: holder, words: lines(holder).length === 1 ? wordsOf(holder) : '' };
}

export function placeOn(el: Element, box: Box, words = wordsOf(el), strokes: readonly Stroke[] = []): PagePlace {
  const o = boxOf(el);
  return {
    anchor: anchorOf(el),
    words,
    selector: selectorOf(el),
    rect: { ...box, x: box.x - o.x, y: box.y - o.y },
    strokes: strokes.map(({ tool, points }) => ({ tool, points: points.map(([x, y]) => [x - o.x, y - o.y] as const) })),
    pageWidth: window.innerWidth,
  };
}

/** Where it is in the window now. */
export function boxAt(el: Element, { rect }: PagePlace): Box {
  const o = boxOf(el);
  return { ...rect, x: o.x + rect.x, y: o.y + rect.y };
}

export function strokesAt(el: Element, { strokes }: PagePlace): Stroke[] {
  const o = boxOf(el);
  return strokes.map(({ tool, points }) => ({ tool, points: points.map(([x, y]) => [o.x + x, o.y + y] as const) }));
}

/** The nearest that can go this way; the page itself in the end. */
export function scrollerOf(el: Element | null, dx: number, dy: number): Element {
  const root = document.scrollingElement ?? document.documentElement;
  for (let at = el; at && at !== root && at !== document.body; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    const goes = (by: number, now: number, room: number, how: string) =>
      by !== 0 && /auto|scroll/.test(how) && (by < 0 ? now > 0 : now < room - 1);
    if (goes(dy, at.scrollTop, at.scrollHeight - at.clientHeight, overflowY)) return at;
    if (goes(dx, at.scrollLeft, at.scrollWidth - at.clientWidth, overflowX)) return at;
  }
  // A page whose body scrolls by itself.
  const { body } = document;
  return body !== root && body.scrollHeight > body.clientHeight && /auto|scroll/.test(getComputedStyle(body).overflowY)
    ? body
    : root;
}

/** Scrolls so that the place is in sight, a little under the top; nothing when it is already. */
export function bring(el: Element, place: PagePlace, behavior: ScrollBehavior): void {
  for (let at = el.parentElement; at && at !== document.documentElement; at = at.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(at);
    if (!/auto|scroll|hidden/.test(overflowX + overflowY) || at === document.scrollingElement) continue;
    move(at, toBox(at.getBoundingClientRect()), boxAt(el, place), 'instant');
  }
  const window_ = { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  move(document.scrollingElement ?? document.documentElement, window_, boxAt(el, place), behavior);
}

function move(scroller: Element, seen: Box, box: Box, behavior: ScrollBehavior): void {
  const by = (from: number, room: number, at: number, size: number) => {
    if (at >= from && at + size <= from + room) return 0;
    return at - from - max(16, min(120, (room - size) / 2));
  };
  const [left, top] = [by(seen.x, seen.w, box.x, box.w), by(seen.y, seen.h, box.y, box.h)];
  if (left || top) scroller.scrollBy({ left, top, behavior });
}
