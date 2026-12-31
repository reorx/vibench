import type { Box } from '../src/page-marks.ts';
import { INK, type Stroke, strokePath } from '../src/strokes.ts';

// What is drawn over the page while there are marks: in a closed shadow root over everything else, so that neither the
// page's styles nor its scripts reach it.

/** Something to draw, in the window. */
export interface Drawn {
  box: Box;
  strokes: readonly Stroke[];
  /** aim: what a press would pick. mark: one that is there. open: the one being written on. */
  kind: 'aim' | 'mark' | 'open';
  /** Its number, on a tag at its corner. */
  tag?: { id: string; n: number };
  sent?: boolean;
  /** Only the number. */
  quiet?: boolean;
  /** Lit up so many milliseconds ago. */
  lit?: number;
  corners?: boolean;
}

const LIT = 1700;
const STYLE = `
.cover { position: fixed; inset: 0; pointer-events: none }
.cover.on { pointer-events: auto; cursor: crosshair; touch-action: none }
.all { position: absolute; top: 0; left: 0; overflow: hidden; pointer-events: none }
.at { position: absolute; border-radius: 4px }
.aim { background: rgb(42 107 209 / 12%); box-shadow: 0 0 0 1.5px #2a6bd1 }
.mark, .open { box-shadow: 0 0 0 2px #e03131 }
.sent { box-shadow: 0 0 0 2px #86a9e3 }
.quiet { box-shadow: none }
.lit { animation: lit ${LIT}ms ease-out both }
@keyframes lit { 0%, 40% { box-shadow: 0 0 0 2px #e03131, 0 0 0 8px rgb(224 49 49 / 28%) } 100% { box-shadow: 0 0 0 2px rgb(224 49 49 / 0%) } }
.tag { position: absolute; display: grid; place-items: center; box-sizing: border-box; min-width: 21px; height: 21px; padding: 0 5px; border: 1.5px solid #fff; border-radius: 6px; background: #ffd75e; color: #5c3f00; font: 700 12px/1 -apple-system, BlinkMacSystemFont, sans-serif; box-shadow: 0 1px 4px rgb(0 0 0 / 30%); pointer-events: auto; cursor: pointer }
.tag.sent { background: #cfe0fb; color: #22437d }
.corner { position: absolute; box-sizing: border-box; width: 11px; height: 11px; margin: -5.5px; border: 2px solid #e03131; border-radius: 3px; background: #fff; pointer-events: auto; cursor: nwse-resize }
.corner.ne, .corner.sw { cursor: nesw-resize }
svg { position: absolute; top: 0; left: 0; overflow: visible; pointer-events: none }
path { fill: none; stroke-linecap: round; stroke-linejoin: round }
`;

export interface Overlay {
  host: HTMLElement;
  draw(all: readonly Drawn[], aiming: boolean, holes?: readonly Box[]): void;
  /** As large as the page is now, and over what was opened since. */
  fit(): void;
  /** The number at a point of the window. */
  tagAt(x: number, y: number): string | null;
  remove(): void;
}

/** Where the number goes: outside the top left corner, or in sight of it. */
const tagSpot = ({ x, y }: Box) => ({ x: Math.max(2, x - 20), y: Math.max(2, y - 11) });

export function overlay(): Overlay {
  const host = document.createElement('vibench-marks');
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = STYLE;
  const cover = Object.assign(document.createElement('div'), { className: 'cover' });
  const all = Object.assign(document.createElement('div'), { className: 'all' });
  root.append(style, cover, all);
  // Nothing of the page's applies to it, nor what the browser gives a popover.
  host.setAttribute(
    'style',
    ['all: initial', 'position: absolute', 'inset: 0 auto auto 0', 'display: block', 'width: 0', 'height: 0', 'overflow: visible', 'margin: 0', 'padding: 0', 'border: 0', 'z-index: 2147483647']
      .map((each) => `${each} !important`)
      .join(';'),
  );
  host.setAttribute('popover', 'manual');
  document.documentElement.append(host);
  let tags: { id: string; x: number; y: number }[] = [];

  const fit = () => {
    // Over a dialog opened since.
    if ('showPopover' in host) {
      if (host.matches(':popover-open')) host.hidePopover();
      host.showPopover();
    }
    // Measured without it: it must not be what makes the page so large.
    all.style.width = all.style.height = '0';
    const { scrollWidth, scrollHeight } = document.scrollingElement ?? document.documentElement;
    all.style.width = `${scrollWidth}px`;
    all.style.height = `${scrollHeight}px`;
  };
  const div = (className: string, { x, y, w, h }: Partial<Box> & { x: number; y: number }) => {
    const at = Object.assign(document.createElement('div'), { className });
    Object.assign(at.style, { left: `${x}px`, top: `${y}px`, width: w === undefined ? '' : `${w}px`, height: h === undefined ? '' : `${h}px` });
    return at;
  };
  const drawing = (strokes: readonly Stroke[], x: number, y: number) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.style.transform = `translate(${x}px, ${y}px)`;
    for (const { color, width } of INK)
      for (const stroke of strokes) {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', strokePath(stroke));
        path.style.stroke = color;
        path.style.strokeWidth = `${width}`;
        svg.append(path);
      }
    return svg;
  };
  return {
    host,
    fit,
    draw: (these, aiming, holes = []) => {
      cover.classList.toggle('on', aiming);
      const hole = ({ x, y, w, h }: Box) => `M${x} ${y}h${w}v${h}h${-w}z`;
      cover.style.clipPath = holes.length
        ? `path(evenodd, "${hole({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight })}${holes.map(hole).join('')}")`
        : '';
      const o = all.getBoundingClientRect();
      const inPage = ({ x, y, ...size }: Box) => ({ x: x - o.x, y: y - o.y, ...size });
      const parts: Element[] = [];
      tags = [];
      for (const { box, strokes, kind, tag, sent, quiet, lit, corners } of these) {
        const at = inPage(box);
        const names = ['at', kind, sent && 'sent', quiet && 'quiet', lit !== undefined && 'lit'];
        const edge = div(names.filter(Boolean).join(' '), at);
        if (lit !== undefined) edge.style.animationDelay = `${-lit}ms`;
        parts.push(edge);
        if (strokes.length > 0 && (!quiet || lit !== undefined)) parts.push(drawing(strokes, -o.x, -o.y));
        if (tag) {
          const spot = tagSpot(at);
          const number = div(sent ? 'tag sent' : 'tag', spot);
          number.textContent = `${tag.n}`;
          parts.push(number);
          tags.push({ id: tag.id, x: spot.x + o.x, y: spot.y + o.y });
        }
        if (corners)
          for (const [name, x, y] of [['nw', 0, 0], ['ne', 1, 0], ['sw', 0, 1], ['se', 1, 1]] as const)
            parts.push(div(`corner ${name}`, { x: at.x + x * at.w!, y: at.y + y * at.h! }));
      }
      all.replaceChildren(...parts);
    },
    tagAt: (x, y) => tags.findLast((tag) => x >= tag.x && x <= tag.x + 24 && y >= tag.y && y <= tag.y + 22)?.id ?? null,
    remove: () => host.remove(),
  };
}

export const LIT_FOR = LIT;
