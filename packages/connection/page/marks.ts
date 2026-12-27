import {
  type Box,
  type OpenPlace,
  type PageMark,
  type PagePlace,
  type PageSays,
  pageSays,
  PICK_MARGIN,
  readViewerSaid,
  type ViewerSays,
} from '../src/page-marks.ts';
import type { Point } from '../src/strokes.ts';
import { shoot, type Shot } from './capture.ts';
import { type Drawn, LIT_FOR, type Overlay, overlay } from './overlay.ts';
import { around, between, boxAt, boxOf, bring, elementAt, holds, pickable, placeOn, scrollerOf, strokesAt, under, visible } from './place.ts';

// The script in an HTML file shown by the viewer of a Coordinator (src/page-marks.ts). Until the viewer has it draw a mark
// or begin marking it adds nothing to the page, and only tells of an Escape the page had no use for. While marking, the
// page gets no pointer, touch or click: they are taken at the window, before any listener of the document, and what is
// under them is looked up here.
// Built into src/page-marks-script.gen.ts with `pnpm gen:page-marks`.

/** Shorter than this it was a press. */
const DRAG = 6;
/** What a press on nothing marks: about as large as a control. */
const SMALL = { w: 110, h: 48 };
const CORNER = 9;

type Press =
  | { kind: 'aim' | 'draw'; pointer: number; from: Point; points: Point[] }
  | { kind: 'corner'; pointer: number; fixed: Point; to: Point }
  | { kind: 'tag'; pointer: number; id: string };

let aim = { on: false, touch: false };
let marks: readonly PageMark[] = [];
let open: OpenPlace | null = null;
let over: Overlay | null = null;
let press: Press | null = null;
let hover: Element | null = null;
let lit: { id: string; since: number } | null = null;
/** The elements of the places, looked for again whenever the page changes. */
let found = new Map<PagePlace, Element | null>();
const NOTHING = '[null,[]]';
let last = NOTHING;
const fingers = new Map<number, Point>();

const say = (said: PageSays, give: Transferable[] = []) => window.parent.postMessage(pageSays(said), '*', give);
/** While one is written on, marking or not, the page is not to be used. */
const taken = () => aim.on || open !== null;
const elementOf = (place: PagePlace) => {
  if (!found.has(place)) found.set(place, elementAt(place.anchor));
  return found.get(place) ?? null;
};

function draw(): void {
  if (!over) return;
  const all: Drawn[] = [];
  const add = (place: PagePlace, more: Omit<Drawn, 'box' | 'strokes'>) => {
    const el = elementOf(place);
    if (!el) return;
    const box = boxAt(el, place);
    const seen = visible(el, box);
    if (seen.w > 0 && seen.h > 0) all.push({ box, strokes: strokesAt(el, place), ...more });
  };
  if (press?.kind === 'aim' && press.points.length > 1)
    all.push({ box: between(press.from, press.points.at(-1)!), strokes: [], kind: 'aim' });
  else if (hover && !open && aim.on) all.push({ box: boxOf(hover), strokes: [], kind: 'aim' });
  for (const { id, n, sent, place } of marks) {
    if (id === open?.id) continue;
    const since = lit?.id === id ? performance.now() - lit.since : undefined;
    add(place, { kind: 'mark', tag: { id, n }, sent, quiet: !taken(), ...(since !== undefined && { lit: since }) });
  }
  if (open) add(changed(open).place, { kind: 'open', corners: !aim.touch });
  over.draw(all, taken());
}

/** The open place as the press going on changes it. */
function changed(now: OpenPlace): OpenPlace {
  const el = press && press.kind !== 'tag' && press.kind !== 'aim' ? elementOf(now.place) : null;
  if (!el || !press) return now;
  const { place } = now;
  let next: PagePlace;
  if (press.kind === 'corner') next = placeOn(el, between(press.fixed, press.to), place.words, strokesAt(el, place));
  else if (press.kind === 'draw' && press.points.length > 1 && now.tool) {
    const points = now.tool === 'pen' ? press.points : [press.from, press.points.at(-1)!];
    next = placeOn(el, boxAt(el, place), place.words, [...strokesAt(el, place), { tool: now.tool, points }]);
  } else return now;
  // The page did not change: the element is the one it was.
  next = { ...next, anchor: place.anchor, selector: place.selector };
  found.set(next, el);
  return { ...now, place: next };
}

/** Tells where the open place is, and which marks the page does not have now. */
function tell(): void {
  const el = open && elementOf(open.place);
  const box = el && open ? boxAt(el, open.place) : null;
  const away = marks.flatMap(({ id, place }) => (elementOf(place) ? [] : [id]));
  const said = JSON.stringify([box, away]);
  if (said === last) return;
  last = said;
  say({ type: 'moved', box, away });
}

let due = 0;
/** At most once a frame. */
function soon(): void {
  due ||= requestAnimationFrame(() => {
    due = 0;
    draw();
    tell();
  });
}

let looking: ReturnType<typeof setTimeout> | undefined;
/** The page changed: the places are looked for anew, a few times a second at the most. */
function changedPage(): void {
  looking ??= setTimeout(() => {
    looking = undefined;
    found = new Map();
    if (hover && !hover.isConnected) hover = null;
    over?.fit();
    soon();
  }, 120);
}
const watch = new MutationObserver((records) => {
  if (records.some(({ target }) => target !== over?.host)) changedPage();
});

/** What the page does with a pointer, a touch or a click. */
const EVENTS = [
  'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerover', 'pointerout',
  'mousedown', 'mousemove', 'mouseup', 'mouseover', 'mouseout', 'click', 'dblclick', 'auxclick', 'contextmenu',
  'touchstart', 'touchmove', 'touchend', 'touchcancel', 'dragstart', 'selectstart', 'wheel', 'keydown', 'keyup',
] as const;
let holding = false;

/** Listens only while there is something to show. */
function settle(): void {
  const needed = taken() || marks.length > 0;
  if (needed && !over) {
    over = overlay();
    over.fit();
    watch.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    window.addEventListener('scroll', soon, { capture: true, passive: true });
    window.addEventListener('resize', changedPage);
    document.addEventListener('transitionend', changedPage, true);
    document.addEventListener('load', changedPage, true);
    window.addEventListener('click', pressedTag, true);
  } else if (!needed && over) {
    over.remove();
    over = null;
    watch.disconnect();
    window.removeEventListener('scroll', soon, { capture: true });
    window.removeEventListener('resize', changedPage);
    document.removeEventListener('transitionend', changedPage, true);
    document.removeEventListener('load', changedPage, true);
    window.removeEventListener('click', pressedTag, true);
  }
  if (taken() === holding) return;
  holding = taken();
  // A dialog may have been opened since.
  if (holding) over?.fit();
  else {
    press = null;
    hover = null;
    fingers.clear();
  }
  for (const name of EVENTS)
    if (holding) window.addEventListener(name, hold, { capture: true, passive: false });
    else window.removeEventListener(name, hold, { capture: true });
}

/** A number pressed while the page is used as ever. */
function pressedTag(event: MouseEvent): void {
  const id = holding ? null : over?.tagAt(event.clientX, event.clientY);
  if (!id) return;
  event.stopImmediatePropagation();
  event.preventDefault();
  opened(id);
}

function opened(id: string): void {
  const place = marks.find((mark) => mark.id === id)?.place;
  const el = place && elementOf(place);
  if (el) say({ type: 'opened', id, box: boxAt(el, place) });
}

function hold(event: Event): void {
  if (event instanceof KeyboardEvent) return key(event);
  event.stopImmediatePropagation();
  if (event.cancelable) event.preventDefault();
  if (event instanceof WheelEvent) return wheel(event);
  if (!(event instanceof PointerEvent)) return;
  const at: Point = [event.clientX, event.clientY];
  if (event.type === 'pointerdown') down(event, at);
  else if (event.type === 'pointermove') moved(event, at);
  else if (event.type === 'pointerup') up(event);
  else if (event.type === 'pointercancel') cancelled(event);
  else if (event.type === 'pointerout' && !event.relatedTarget && hover) {
    hover = null;
    soon();
  }
}

function key(event: KeyboardEvent): void {
  // What moves the page still does.
  if (event.key === 'Escape') {
    if (event.type === 'keydown' && !event.repeat) say({ type: 'escaped' });
  } else if (event.key !== 'Enter' && event.key !== ' ') return;
  event.stopImmediatePropagation();
  event.preventDefault();
}

/**
 * Escape while the page is used as ever. It closes the viewer, unless the page has a use for it: few pages that close a
 * dialog of their own on it say so (preventDefault), but the page is then not what it was. In a field it only leaves the
 * field, as in the viewer itself.
 */
function escaping(event: KeyboardEvent): void {
  if (holding || event.key !== 'Escape' || !event.isTrusted || event.repeat) return;
  if (event.isComposing || event.keyCode === 229) return;
  const field = document.activeElement;
  const page = document.documentElement;
  const before = page.outerHTML;
  // Once every listener of the page had it.
  setTimeout(() => {
    if (event.defaultPrevented || page.outerHTML !== before) return;
    if (field instanceof HTMLElement && (field.matches('input, textarea') || field.isContentEditable)) field.blur();
    else say({ type: 'escaped' });
  });
}

function wheel({ deltaX, deltaY, deltaMode, clientX, clientY, ctrlKey }: WheelEvent): void {
  if (ctrlKey) return;
  const by = deltaMode === 1 ? 16 : deltaMode === 2 ? window.innerHeight : 1;
  scroll([clientX, clientY], deltaX * by, deltaY * by);
}

/** The page would scroll by itself but for what is laid over it. What is left of it. */
function scroll([x, y]: Point, left: number, top: number): Point {
  const scroller = scrollerOf(under(x, y, over?.host ?? null), left, top);
  const { scrollLeft, scrollTop } = scroller;
  scroller.scrollBy({ left, top, behavior: 'instant' });
  return [left - (scroller.scrollLeft - scrollLeft), top - (scroller.scrollTop - scrollTop)];
}

/** With two fingers. On a phone the frame may be larger than the screen: then it is what is left that moves it. */
function pan(at: Point, by: Point): void {
  const [left, top] = scroll(at, ...by);
  if (left || top) say({ type: 'panned', left, top });
}

function down(event: PointerEvent, at: Point): void {
  const touch = event.pointerType === 'touch';
  if (touch) fingers.set(event.pointerId, onScreen(event));
  if (fingers.size > 1) {
    press = null;
    return soon();
  }
  if (event.button !== 0 || press) return;
  try {
    over?.host.setPointerCapture(event.pointerId);
  } catch {
    // It ended already, or a dialog of the page keeps it from what is over it.
  }
  const pointer = event.pointerId;
  const id = over?.tagAt(...at);
  if (id) return void (press = { kind: 'tag', pointer, id });
  const el = open && elementOf(open.place);
  if (open && el && !aim.touch) {
    const { x, y, w, h } = boxAt(el, open.place);
    for (const [cx, cy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]] as const)
      if (holds({ x: cx, y: cy, w: 0, h: 0 }, ...at, CORNER))
        return void (press = { kind: 'corner', pointer, fixed: [2 * x + w - cx, 2 * y + h - cy], to: at });
  }
  press = { kind: open?.tool && el ? 'draw' : 'aim', pointer, from: at, points: [at] };
}

/** Not in the window, which moves under the finger where the frame does. */
const onScreen = ({ screenX, screenY }: PointerEvent): Point => [screenX, screenY];

function moved(event: PointerEvent, at: Point): void {
  const was = fingers.get(event.pointerId);
  if (was) {
    const now = onScreen(event);
    fingers.set(event.pointerId, now);
    // Each finger moves the page by its share.
    if (fingers.size > 1) return pan(at, [(was[0] - now[0]) / fingers.size, (was[1] - now[1]) / fingers.size]);
  }
  if (!press) {
    if (event.pointerType === 'touch' || open || !aim.on) return;
    const next = over?.tagAt(...at) ? null : pickable(...at, over?.host ?? null);
    if (next === hover) return;
    hover = next;
    return soon();
  }
  if (press.pointer !== event.pointerId || press.kind === 'tag') return;
  if (press.kind === 'corner') press.to = at;
  else if (press.points.length > 1 || Math.hypot(at[0] - press.from[0], at[1] - press.from[1]) >= DRAG)
    press.points.push(at);
  soon();
}

function cancelled(event: PointerEvent): void {
  fingers.delete(event.pointerId);
  press = null;
  soon();
}

function up(event: PointerEvent): void {
  fingers.delete(event.pointerId);
  if (!press || press.pointer !== event.pointerId) return;
  if (press.kind === 'tag') opened(press.id);
  else if (press.kind === 'aim') pick(press.from, press.points.length > 1 ? between(press.from, press.points.at(-1)!) : null);
  else if (open) {
    const next = changed(open);
    if (next !== open) picked(next.place, false);
  }
  press = null;
  soon();
}

function pick([x, y]: Point, drawn: Box | null): void {
  if (drawn && (drawn.w > 7 || drawn.h > 7)) return pickAround(drawn);
  const el = pickable(x, y, over?.host ?? null);
  if (!el) return pickAround({ x: Math.max(0, x - SMALL.w / 2), y: Math.max(0, y - SMALL.h / 2), ...SMALL });
  const box = boxOf(el);
  const by = PICK_MARGIN;
  picked(placeOn(el, { x: box.x - by, y: box.y - by, w: box.w + 2 * by, h: box.h + 2 * by }), true);
}

function pickAround(box: Box): void {
  const { el, words } = around(box, over?.host ?? null);
  picked(placeOn(el, box, words), true);
}

function picked(place: PagePlace, fresh: boolean): void {
  const el = elementOf(place);
  if (!el) return;
  hover = null;
  // Drawn at once: the viewer's answer brings it again.
  if (!fresh && open) open = { ...open, place };
  say({ type: 'picked', fresh, place, box: boxAt(el, place) });
}

function show(id: string): void {
  const mark = marks.find((each) => each.id === id);
  const el = mark && elementOf(mark.place);
  if (!el) return;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  bring(el, mark.place, still ? 'instant' : 'smooth');
  lit = { id, since: performance.now() };
  setTimeout(() => {
    if (lit?.id === id && performance.now() - lit.since >= LIT_FOR) lit = null;
    soon();
  }, LIT_FOR + 20);
  soon();
}

async function taking({ request, place }: Extract<ViewerSays, { type: 'shoot' }>): Promise<void> {
  const el = elementAt(place.anchor);
  let shot: Shot | null = null;
  if (el) {
    const box = boxAt(el, place);
    const seen = visible(el, box);
    // Scrolled out of sight in a part of the page.
    if (seen.w * seen.h === 0) bring(el, place, 'instant');
    shot = await shoot(el, place, over?.host ?? null).catch((error: unknown) => {
      console.warn('Vibench could not draw this page', error);
      return null;
    });
  }
  const { png = null, width = 0, height = 0, partial = false } = shot ?? {};
  say({ type: 'shot', request, png, width, height, partial }, png ? [png] : []);
}

window.addEventListener('message', (event) => {
  const said = event.source === window.parent ? readViewerSaid(event.data) : undefined;
  if (!said) return;
  if (said.type === 'shoot') return void taking(said);
  if (said.type === 'show') return show(said.id);
  if (said.type === 'aim') {
    aim = { on: said.on, touch: said.touch };
    last = NOTHING;
    say({ type: 'ready' });
  } else {
    marks = said.marks;
    // What is being drawn or resized goes on from where it is.
    if (!press || press.kind === 'aim' || press.kind === 'tag') open = said.open;
    else press = said.open ? press : null;
    found = new Map();
  }
  settle();
  soon();
});
window.addEventListener('keydown', escaping, true);
if (window.parent !== window) say({ type: 'ready' });
