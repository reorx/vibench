import { insertMarks } from '../src/insert-marks.ts';
import {
  type Box,
  type PagePlace,
  type PageSays,
  SELECTOR_LIMIT,
  type ViewerSays,
  viewerSays,
} from '../src/page-marks.ts';
import { anchorOf, elementAt, overlap, selectorOf, toBox, visible } from './place.ts';
import type { Shot } from './capture.ts';

// A srcdoc inherits the sandbox, not its parent's origin. Its copy of this script owns all the marks inside it.
const script = document.currentScript!;
const own = script.outerHTML;
script.remove();

interface State {
  away: readonly string[];
  box: Box | null;
}
export const reported = new WeakMap<HTMLIFrameElement, State>();
const eligible = (frame: HTMLIFrameElement) =>
  frame.hasAttribute('srcdoc') && (!frame.hasAttribute('sandbox') || frame.sandbox.contains('allow-scripts'));

function fill(frame: HTMLIFrameElement): void {
  reported.delete(frame);
  if (!eligible(frame)) return;
  const next = insertMarks(frame.srcdoc, own);
  if (next !== frame.srcdoc) frame.srcdoc = next;
}

/** Before the browser loads a new srcdoc, whether written in markup or by the page. */
export function fillFrames(): void {
  new MutationObserver((records) => {
    for (const { type, target, addedNodes } of records) {
      if (type === 'attributes' && target instanceof HTMLIFrameElement) fill(target);
      for (const node of addedNodes) {
        if (node instanceof HTMLIFrameElement) fill(node);
        else if (node instanceof Element) for (const child of node.querySelectorAll('iframe')) fill(child);
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['srcdoc'] });
}

export const frameOf = (source: MessageEventSource | null) =>
  source && [...document.querySelectorAll('iframe')].find((frame) => frame.contentWindow === source && eligible(frame));

export const frames = () => [...document.querySelectorAll('iframe')].filter((frame) => reported.has(frame));

export function frameAt(place: PagePlace): HTMLIFrameElement | null {
  const first = place.anchor.frames?.[0];
  const el = first && elementAt(first);
  return el instanceof HTMLIFrameElement && reported.has(el) ? el : null;
}

export function deeper(place: PagePlace): PagePlace {
  const { frames, ...anchor } = place.anchor;
  const rest = frames!.slice(1);
  return { ...place, anchor: rest.length ? { ...anchor, frames: rest } : anchor };
}

export function outside(frame: HTMLIFrameElement, place: PagePlace, fresh: boolean): PagePlace {
  const anchor = { ...place.anchor, frames: [anchorOf(frame), ...(place.anchor.frames ?? [])] };
  // Editing a mark keeps the selector the viewer sent. Keep the innermost selectors when space runs out.
  const full = `${selectorOf(frame)} >>> ${place.selector}`;
  return { ...place, anchor, selector: fresh && full.length <= SELECTOR_LIMIT ? full : place.selector };
}

/** Where the page in it begins, in this window, and how much larger it is shown than it is. */
export function insideOf(frame: HTMLIFrameElement): Box & { scale: number; vertical: number } {
  const r = frame.getBoundingClientRect();
  const s = getComputedStyle(frame);
  const scale = frame.offsetWidth ? r.width / frame.offsetWidth : 1;
  const vertical = frame.offsetHeight ? r.height / frame.offsetHeight : 1;
  const px = (name: string) => Number.parseFloat(s.getPropertyValue(name)) || 0;
  const [l, t] = [px('border-left-width') + px('padding-left'), px('border-top-width') + px('padding-top')];
  const [ri, b] = [px('border-right-width') + px('padding-right'), px('border-bottom-width') + px('padding-bottom')];
  return {
    x: r.left + l * scale,
    y: r.top + t * vertical,
    w: r.width - (l + ri) * scale,
    h: r.height - (t + b) * vertical,
    vertical,
    scale,
  };
}

export const outward = (frame: HTMLIFrameElement, box: Box): Box => {
  const { x, y, scale, vertical } = insideOf(frame);
  return { x: x + box.x * scale, y: y + box.y * vertical, w: box.w * scale, h: box.h * vertical };
};

/** Keep the cover over a dialog in front of a frame. Overlapping holes would also cancel each other in an even-odd path. */
function without(box: Box, cut: Box): Box[] {
  const { x, y, w, h } = overlap(box, cut);
  if (!w || !h) return [box];
  return [
    { ...box, h: y - box.y },
    { ...box, y: y + h, h: box.y + box.h - y - h },
    { x: box.x, y, w: x - box.x, h },
    { x: x + w, y, w: box.x + box.w - x - w, h },
  ].filter((piece) => piece.w > 0 && piece.h > 0);
}

export function holes(): Box[] {
  const all = frames();
  if (!all.length) return [];
  const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"], [popover]:popover-open')];
  const result: Box[] = [];
  for (const frame of all) {
    const { visibility, pointerEvents } = getComputedStyle(frame);
    const box = visible(frame, insideOf(frame));
    if (visibility !== 'visible' || pointerEvents === 'none' || !box.w || !box.h) continue;
    let pieces = [box];
    for (const dialog of dialogs) {
      if (dialog.contains(frame) || dialog.localName === 'vibench-marks') continue;
      const cut = toBox(dialog.getBoundingClientRect());
      const { x, y, w, h } = overlap(box, cut);
      if (!w || !h) continue;
      const stack = document.elementsFromPoint(x + w / 2, y + h / 2);
      if (stack.find((el) => el === frame || dialog.contains(el)) === frame) continue;
      pieces = pieces.flatMap((piece) => without(piece, cut));
    }
    for (const cut of result) pieces = pieces.flatMap((piece) => without(piece, cut));
    result.push(...pieces);
  }
  return result;
}

export const tellIn = (frame: HTMLIFrameElement, said: ViewerSays) =>
  frame.contentWindow?.postMessage(viewerSays(said), '*');

let asked = 0;
type Reply = Extract<PageSays, { type: 'shot' }>;
const waiting = new Map<string, { frame: HTMLIFrameElement; done: (shot: Shot | null) => void }>();

export function answer(frame: HTMLIFrameElement, reply: Reply): void {
  const pending = waiting.get(reply.request);
  if (pending?.frame === frame) pending.done(reply.png ? { ...reply, png: reply.png } : null);
}

/** One deadline per request, including frames that have navigated away. Late answers are ignored. */
export function askIn(frame: HTMLIFrameElement, place?: PagePlace, timeout = 3000): Promise<Shot | null> {
  if (!reported.has(frame)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = `in-${++asked}`;
    const done = (shot: Shot | null) => {
      clearTimeout(timer);
      waiting.delete(request);
      resolve(shot);
    };
    const timer = setTimeout(() => done(null), timeout);
    waiting.set(request, { frame, done });
    tellIn(frame, place ? { type: 'shoot', request, place: deeper(place) } : { type: 'whole', request });
  });
}
