import { type Box, type PagePlace, SHOT_LIMIT } from '../src/page-marks.ts';
import { INK, type Stroke, strokePath } from '../src/strokes.ts';
import { boxAt, strokesAt } from './place.ts';

// The page draws the picture of a place by itself: nothing outside can read it, and no permission is asked. The document
// is copied with its styles written in, drawn as an SVG foreignObject, and the place cut out of it
// (kb/plans/2026-12-23-viewer-annotation/index.md「网页自己画自己」).

const XHTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';
/** Around the place. */
const MARGIN = 40;
/** A box stands off its element by a little. */
const EDGE = 5;
/** A canvas takes no more on an iPhone, and a model no longer side. */
const AREA_LIMIT = 16_000_000;
const SIDE_LIMIT = 8000;
const CLEAR = 'rgba(0, 0, 0, 0)';

export interface Shot {
  png: ArrayBuffer;
  width: number;
  height: number;
  partial: boolean;
}

/** What `:root` gives down: in the copy <html> is not the root any more. */
const GIVEN = [
  'color',
  'color-scheme',
  'direction',
  'font-family',
  'font-feature-settings',
  'font-size',
  'font-style',
  'font-variant',
  'font-weight',
  'letter-spacing',
  'line-height',
  'padding',
  'text-align',
  'text-transform',
  'word-spacing',
];
/** What moves stands still, where it ends. */
const STILL =
  '*,*::before,*::after{animation-delay:-99999s!important;animation-play-state:paused!important;transition:none!important;caret-color:transparent!important}';

const important = (el: Element, styles: Record<string, string>) => {
  for (const [name, value] of Object.entries(styles)) (el as HTMLElement).style.setProperty(name, value, 'important');
};

/** `over`: what the marks are drawn in, which is no part of the page. */
export async function shoot(el: Element, place: PagePlace, over: Element | null, inner: Inner): Promise<Shot | null> {
  const box = boxAt(el, place);
  const strokes = strokesAt(el, place);
  return drawnPart(cutAround(box, strokes), { box, strokes }, over, inner);
}

/** What a frame shows now: its own script draws it. Null: it has none. */
export type Inner = (frame: HTMLIFrameElement) => Promise<{ png: ArrayBuffer; partial: boolean } | null>;

export const whole = (over: Element | null, inner: Inner) =>
  drawnPart({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }, null, over, inner);

async function drawnPart(
  area: Box,
  marked: { box: Box; strokes: Stroke[] } | null,
  over: Element | null,
  inner: Inner,
): Promise<Shot | null> {
  const lost = { some: false };
  // Copy the page before waiting for its children. Ask all of them at once, even if one doesn't answer.
  const pending: Promise<void>[] = [];
  const { copy, css } = copied(over, lost, (frame, img) => {
    const r = frame.getBoundingClientRect();
    if (
      !r.width ||
      !r.height ||
      r.right <= area.x ||
      r.bottom <= area.y ||
      r.left >= area.x + area.w ||
      r.top >= area.y + area.h ||
      getComputedStyle(frame).visibility === 'hidden'
    )
      return;
    pending.push(fillPicture(frame, img, inner, lost));
  });
  const [w, h] = [window.innerWidth, window.innerHeight];
  // Read once: the page may be scrolled on while it is being drawn.
  const [sx, sy] = [window.scrollX, window.scrollY];
  if (!w || !h) return null;
  await Promise.all(pending);
  const scale = Math.min(2, SIDE_LIMIT / Math.max(area.w, area.h), Math.sqrt(AREA_LIMIT / (area.w * area.h)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(area.w * scale));
  canvas.height = Math.max(1, Math.floor(area.h * scale));
  const pen = canvas.getContext('2d')!;
  pen.scale(scale, scale);
  pen.translate(-area.x, -area.y);
  // A window's height at a time: another height would lay the page out anew.
  for (let top = Math.floor(area.y / h) * h; top < area.y + area.h; top += h) {
    const image = await drawn(copy, css, { x: sx, y: sy + top, w, h });
    await settled(image, () => pen.drawImage(image, 0, top, w, h));
  }
  pen.lineCap = 'round';
  pen.lineJoin = 'round';
  const drawnOn: [Stroke, number][] = [];
  if (marked) {
    const { x, y, w, h } = marked.box;
    drawnOn.push([
      {
        tool: 'box',
        points: [
          [x, y],
          [x + w, y + h],
        ],
      },
      0.7,
    ]);
    for (const each of marked.strokes) drawnOn.push([each, 1]);
  }
  for (const [stroke, thin] of drawnOn)
    for (const { color, width } of INK) {
      pen.strokeStyle = color;
      pen.lineWidth = width * thin;
      pen.stroke(new Path2D(strokePath(stroke)));
    }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob || blob.size > SHOT_LIMIT) return null;
  return { png: await blob.arrayBuffer(), width: canvas.width, height: canvas.height, partial: lost.some };
}

/** The place, what was drawn on it and a margin, on the page; of one longer than that, about what is in the window. */
function cutAround(box: Box, strokes: readonly Stroke[]): Box {
  const points = [[box.x, box.y], [box.x + box.w, box.y + box.h], ...strokes.flatMap(({ points }) => points)];
  const { scrollHeight, clientWidth } = document.scrollingElement ?? document.documentElement;
  const [room, scrolled] = [window.innerHeight, window.scrollY];
  const xs = points.map(([x]) => x!);
  const ys = points.map(([, y]) => y!);
  const [left, right] = [Math.max(0, Math.min(...xs) - MARGIN), Math.min(clientWidth, Math.max(...xs) + MARGIN)];
  // The margin stays in the window when the place does: what is past its edge the user did not see.
  const [first, end] = [Math.min(...ys), Math.max(...ys)];
  let top = Math.max(first > -EDGE ? 0 : -scrolled, first - MARGIN);
  let bottom = Math.min(end < room + EDGE ? room : Math.max(scrollHeight, room) - scrolled, end + MARGIN);
  if (bottom - top > 3 * room) {
    const seen = [Math.max(top, -room), Math.min(bottom, 2 * room)] as const;
    [top, bottom] = seen[1] - seen[0] >= room ? seen : [top, top + 3 * room];
  }
  const [x, y] = [Math.floor(left), Math.floor(top)];
  return { x, y, w: Math.max(1, Math.ceil(right) - x), h: Math.max(1, Math.ceil(bottom) - y) };
}

/** Draws it once it is all there: WebKit draws the pictures inside an SVG only from the second or third time on. */
async function settled(image: HTMLImageElement, draw: () => void): Promise<void> {
  const again = /^((?!chrom).)*(safari|applewebkit)/i.test(navigator.userAgent) ? 3 : 1;
  for (let n = 1; n <= again; n++) {
    draw();
    if (n < again) await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/** What of the page a window there shows. */
async function drawn(copy: Element, css: string, { x, y, w, h }: Box): Promise<HTMLImageElement> {
  const root = document.documentElement;
  const doc = document.implementation.createDocument(SVG, 'svg');
  const svg = doc.documentElement;
  // What the page's styles call :root is this element here.
  for (const { name, value } of root.attributes) if (isName(name)) svg.setAttribute(name, value);
  svg.setAttribute('width', `${w}`);
  svg.setAttribute('height', `${h}`);
  svg.setAttribute('style', `${root.getAttribute('style') ?? ''};font-size:${getComputedStyle(root).fontSize}!important`);
  const box = doc.createElementNS(SVG, 'foreignObject');
  box.setAttribute('width', '100%');
  box.setAttribute('height', '100%');
  const holder = (style: string) => {
    const div = doc.createElementNS(XHTML, 'div');
    div.setAttribute('style', style);
    return div;
  };
  const ground = [root, document.body].map((each) => getComputedStyle(each).backgroundColor).find((c) => c !== CLEAR);
  const size = `display:block;position:relative;width:${w}px;height:${h}px`;
  const frame = holder(`all:initial;${size};overflow:hidden;background:${ground ?? '#fff'}`);
  const moved = holder(`all:unset;${size};transform:translate(${-x}px,${-y}px)`);
  const style = doc.createElementNS(XHTML, 'style');
  style.textContent = css;
  moved.append(doc.importNode(copy, true));
  frame.append(style, moved);
  box.append(frame);
  svg.append(box);
  const text = new XMLSerializer().serializeToString(doc).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const image = new Image();
  // Not a blob: a canvas something like this was drawn on from one cannot be read any more.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
  await image.decode();
  return image;
}

const isName = (name: string) => /^(?!xmlns)[a-z_][\w.-]*$/i.test(name);

interface Lost {
  /** Something could not be read: the picture may look different. */
  some: boolean;
}

function styles(sheets: Iterable<CSSStyleSheet>, lost: Lost): string {
  return Array.from(sheets, (sheet) => {
    const rules = tried(() => sheet.cssRules);
    if (!rules) {
      lost.some = true;
      return '';
    }
    return Array.from(rules, (rule) => {
      if (rule instanceof CSSImportRule) return rule.styleSheet ? styles([rule.styleSheet], lost) : '';
      // Nothing from outside is loaded into an SVG.
      if (/url\((?!\s*["']?(?:data:|#))/i.test(rule.cssText)) lost.some = true;
      return rule.cssText;
    }).join('\n');
  }).join('\n');
}

/** WebKit takes an SVG to be on a light screen: what the page asks about it is answered beforehand. */
const scheme = (value: string) =>
  value.replace(
    /\b(?:light\s+dark|dark\s+light)\b/gi,
    matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  );

function schemed(css: string): string {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  return css
    .replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi, (_, asked: string) =>
      (asked.toLowerCase() === 'dark') === dark ? '(min-width: 0px)' : '(max-width: 0px)',
    )
    .replace(/\bcolor-scheme\s*:\s*(?:light\s+dark|dark\s+light)\b/gi, scheme);
}

/** The document as it is now: what was typed, scrolled, opened and drawn is not in its markup. */
function copied(
  over: Element | null,
  lost: Lost,
  framePicture: (frame: HTMLIFrameElement, img: HTMLImageElement) => void,
): { copy: Element; css: string } {
  const root = document.documentElement;
  const css = schemed(`${styles([...document.styleSheets, ...document.adoptedStyleSheets], lost)}\n${STILL}`);
  const copy = root.cloneNode(true) as Element;
  const from = [root, ...root.querySelectorAll('*')];
  const to = [copy, ...copy.querySelectorAll('*')];
  const copyOf = new Map(from.map((el, n) => [el, to[n]!]));
  const [sx, sy] = [window.scrollX, window.scrollY];
  const stuck = stuckBy(from);
  for (const [el, at] of copyOf) {
    typed(el, at);
    if (el.shadowRoot) lost.some = true;
    if (el !== document.scrollingElement && el !== root && (el.scrollTop || el.scrollLeft))
      for (const child of el.children)
        important(copyOf.get(child)!, { translate: `${-el.scrollLeft}px ${-el.scrollTop}px` });
    const by = stuck.get(el);
    if (by) important(at, { position: 'relative', inset: 'auto', left: `${by.x}px`, top: `${by.y}px` });
    // The document is moved up by what it is scrolled: what is fixed to the window is moved back.
    else if ((sx || sy) && getComputedStyle(el).position === 'fixed') important(at, { translate: `${sx}px ${sy}px` });
    raised(el, at);
  }
  const real = getComputedStyle(root);
  important(copy, {
    ...Object.fromEntries(
      GIVEN.map((name) => [
        name,
        name === 'color-scheme' ? scheme(real.getPropertyValue(name)) : real.getPropertyValue(name),
      ]),
    ),
    display: 'block',
    'box-sizing': 'border-box',
    width: `${root.clientWidth}px`,
    height: `${root.getBoundingClientRect().height}px`,
  });
  // Whatever a picture is made of becomes one written into the document; last, as it takes elements out.
  for (const [el, at] of copyOf) {
    if (el instanceof HTMLIFrameElement) framePicture(el, framed(el, at));
    else pictured(el, at, lost);
  }
  if (over) copyOf.get(over)?.remove();
  for (const gone of copy.querySelectorAll('script, link, style, noscript, base, meta, title, template')) gone.remove();
  for (const at of [copy, ...copy.querySelectorAll('*')]) spelled(at);
  return { copy, css };
}

async function fillPicture(frame: HTMLIFrameElement, img: HTMLImageElement, inner: Inner, lost: Lost): Promise<void> {
  const got = await inner(frame);
  if (!got || got.partial) lost.some = true;
  if (!got) {
    const svg = `<svg xmlns="${SVG}" width="${frame.clientWidth}" height="${frame.clientHeight}">
      <pattern id="lines" width="14" height="14" patternUnits="userSpaceOnUse">
        <rect width="14" height="14" fill="#e4e6ea"/><path d="M0 14 14 0" stroke="#c2c7ce"/>
      </pattern><rect width="100%" height="100%" fill="url(#lines)"/>
      <text x="50%" y="50%" text-anchor="middle" fill="#404857" font-size="14">这里的网页截不到</text></svg>`;
    img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    return;
  }
  img.src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([got.png], { type: 'image/png' }));
  });
}

/** An SVG draws no frame at all: a picture takes its place, with everything of how the frame is laid out. */
function framed(el: Element, at: Element): HTMLImageElement {
  const img = at.ownerDocument.createElement('img');
  const now = getComputedStyle(el);
  important(img, Object.fromEntries(Array.from(now, (name) => [name, now.getPropertyValue(name)])));
  important(img, { 'object-fit': 'fill' });
  const own = (at as HTMLElement).style;
  for (const name of ['translate', 'position', 'left', 'top'])
    if (own.getPropertyPriority(name)) important(img, { [name]: own.getPropertyValue(name) });
  at.replaceWith(img);
  return img;
}

function typed(el: Element, at: Element): void {
  if (el instanceof HTMLInputElement) {
    if (el.type !== 'file') at.setAttribute('value', el.type === 'password' ? '•'.repeat(el.value.length) : el.value);
    at.toggleAttribute('checked', el.checked);
  }
  if (el instanceof HTMLTextAreaElement) at.textContent = el.value;
  if (el instanceof HTMLOptionElement) at.toggleAttribute('selected', el.selected);
}

/** How far each sticky element is from where it stands when nothing is scrolled, less what it is carried along by. */
function stuckBy(all: readonly Element[]): Map<Element, { x: number; y: number }> {
  const sticky = all.filter((el): el is HTMLElement => getComputedStyle(el).position === 'sticky');
  const corner = (el: Element) => el.getBoundingClientRect();
  const now = sticky.map(corner);
  const was = sticky.map((el) => el.getAttribute('style'));
  for (const el of sticky) important(el, { position: 'relative', inset: 'auto' });
  const flat = sticky.map(corner);
  for (const [n, el] of sticky.entries())
    if (was[n] === null) el.removeAttribute('style');
    else el.setAttribute('style', was[n]!);
  const far = new Map(sticky.map((el, n) => [el as Element, { x: now[n]!.left - flat[n]!.left, y: now[n]!.top - flat[n]!.top }]));
  return new Map(
    Array.from(far, ([el, by]) => {
      let outer = el.parentElement;
      while (outer && !far.has(outer)) outer = outer.parentElement;
      const carried = outer ? far.get(outer)! : { x: 0, y: 0 };
      return [el, { x: by.x - carried.x, y: by.y - carried.y }];
    }),
  );
}

/** A dialog or popover over everything is drawn where it is, with what is behind it dimmed. */
function raised(el: Element, at: Element): void {
  const modal = el.matches(':modal');
  if (!modal && !tried(() => el.matches(':popover-open'))) {
    if (el.hasAttribute('popover')) important(at, { display: 'none' });
    return;
  }
  at.removeAttribute('popover');
  const { left, top, width, height } = el.getBoundingClientRect();
  const [x, y] = [left + window.scrollX, top + window.scrollY];
  const box = { position: 'fixed', inset: 'auto', margin: '0', 'box-sizing': 'border-box', 'z-index': '2147483647' };
  important(at, { ...box, left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
  if (!modal) return;
  const veil = at.ownerDocument.createElement('div');
  const size = { width: `${window.innerWidth}px`, height: `${window.innerHeight}px` };
  const ground = getComputedStyle(el, '::backdrop').backgroundColor;
  important(veil, { ...box, ...size, left: `${window.scrollX}px`, top: `${window.scrollY}px`, background: ground });
  at.before(veil);
}

/** Pictures, drawings and films, as what they show now. */
function pictured(el: Element, at: Element, lost: Lost): void {
  if (el instanceof HTMLImageElement) {
    at.removeAttribute('srcset');
    at.removeAttribute('loading');
    for (const source of at.parentElement?.querySelectorAll(':scope > source') ?? []) source.remove();
    const src = el.currentSrc || el.src;
    if (src.startsWith('data:')) return at.setAttribute('src', src);
    if (!src || !el.naturalWidth) return;
    const read = readOff(el, el.naturalWidth, el.naturalHeight);
    if (read) at.setAttribute('src', read);
    else lost.some = true;
    return;
  }
  const film = el instanceof HTMLVideoElement;
  if (!film && !(el instanceof HTMLCanvasElement)) return;
  const [w, h] = film ? [el.videoWidth, el.videoHeight] : [el.width, el.height];
  const img = at.ownerDocument.createElement('img');
  for (const { name, value } of at.attributes) if (/^(class|id|style)$/.test(name)) img.setAttribute(name, value);
  const read = w && h ? readOff(el, w, h) : null;
  if (read) img.setAttribute('src', read);
  else if (w && h) lost.some = true;
  const { width, height, display } = getComputedStyle(el);
  important(img, { width, height, display });
  at.replaceWith(img);
}

/** Null: it is another site's, which this page may show but not read. */
function readOff(source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement, w: number, h: number): string | null {
  const scale = Math.min(1, 4000 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  return (
    tried(() => {
      canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL();
    }) ?? null
  );
}

/** Names HTML takes and XML does not: `@click`, `:class`, `<o:p>`. */
function spelled(at: Element): void {
  for (const { name, namespaceURI } of [...at.attributes])
    if (!namespaceURI && !isName(name)) at.removeAttribute(name);
  if (at.namespaceURI !== XHTML || /^[a-z][\w.-]*$/i.test(at.localName) || !at.parentNode) return;
  const plain = at.ownerDocument.createElement('span');
  for (const { name, value } of at.attributes) plain.setAttribute(name, value);
  plain.append(...at.childNodes);
  at.replaceWith(plain);
}

function tried<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}
