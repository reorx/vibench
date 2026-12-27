// From what to mark on a picture to the HTML and CSS of the figure. Nothing here runs in the reader's browser.
import * as pen from './pen.mjs';

export const INKS = { pen: '#c3246f', worker: '#6d43c9', coordinator: '#0b7a75' };
const num = (n) => Number(n.toFixed(2));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const share = (part, whole) => `${num((part / whole) * 100)}%`;

let ids = 0;

/** Something the pen draws, given as points or as an outline of its own: the ink, and the mask along which it appears. */
function stroke(points, color, size) {
  const { d, line, length } = Array.isArray(points) ? pen.ink(points, size) : points;
  const id = `m${++ids}`;
  const ms = Math.round(Math.min(700, Math.max(130, length / 1.4)));
  return (
    `<mask id="${id}" maskUnits="userSpaceOnUse" x="-200" y="-200" width="2000" height="2400"><path class="draw" data-ms="${ms}" data-long="${length}" d="${line}" ` +
    `fill="none" stroke="#fff" stroke-width="${num(size * 2.4)}" stroke-linecap="round" stroke-linejoin="round" ` +
    `stroke-dasharray="${length + 4} ${length + 40}"/></mask><path mask="url(#${id})" d="${d}" fill="${color}"/>`
  );
}

const widthOf = (text, size) =>
  [...text].reduce((sum, c) => sum + (/[\u2e80-\uffef]/.test(c) ? 1 : c === ' ' ? 0.3 : /[A-Z]/.test(c) ? 0.68 : 0.54), 0) * size;

/** A line of writing, uncovered by a scribble that runs along it. */
function writing(text, x, y, size, color, rand, halo = '#fff') {
  const long = widthOf(text, size) + size * 0.3;
  const turns = Math.ceil(long / (size * 0.42));
  const [top, bottom] = [y - size * 0.85, y + size * 0.22];
  let line = `M${num(x - size * 0.2)},${num(bottom)}`;
  let length = 0;
  for (let i = 1; i <= turns; i++) {
    line += `L${num(x - size * 0.2 + (long * i) / turns)},${num(i % 2 ? top : bottom)}`;
    length += Math.hypot(long / turns, bottom - top);
  }
  length = Math.round(length);
  const id = `m${++ids}`;
  const lean = halo === 'none' ? 0 : num((rand() - 0.5) * 1.6 - 0.6);
  return (
    `<mask id="${id}" maskUnits="userSpaceOnUse" x="-200" y="-200" width="2000" height="2400"><path class="draw" data-ms="${Math.round([...text].length * 40)}" ` +
    `data-long="${length}" data-even d="${line}" fill="none" stroke="#fff" stroke-width="${num(size * 0.9)}" stroke-linejoin="round" ` +
    `stroke-dasharray="${length + 4} ${length + 40}"/></mask>` +
    `<g mask="url(#${id})"><text transform="rotate(${lean} ${num(x)} ${num(y)})" x="${num(x)}" y="${num(y)}" font-size="${size}" fill="${color}" ` +
    `stroke="${halo}" stroke-width="${num(size * 0.28)}" stroke-linejoin="round" paint-order="stroke">${esc(text)}</text></g>`
  );
}

const grow = ([x, y, w, h], by) => {
  const [a, b] = Array.isArray(by) ? by : [by, by];
  return { x: x - a, y: y - b, w: w + 2 * a, h: h + 2 * b };
};

function noteBox(note, size) {
  const lines = note.text.split('\n');
  const w = Math.max(...lines.map((line) => widthOf(line, size)));
  return { x: note.at[0] - 6, y: note.at[1] - size, w: w + 12, h: lines.length * size * 1.36 + 4 };
}

/** One thing said about the picture: a shape around the place, a line to the words, the words. */
function saying(mark, view, seed) {
  const rand = pen.random(seed);
  const color = INKS[mark.ink ?? 'pen'];
  const size = view.pen ?? 4.4;
  const type = mark.note?.size ?? view.type ?? 23;
  const pane = view.panes[mark.pane ?? 0];
  const place = mark.box && toStage(mark.box, pane);
  const parts = [];
  if (mark.tag) {
    const [x, y] = mark.tag.at;
    const big = mark.tag.size;
    const w = widthOf(mark.tag.text, big);
    parts.push(stroke(pen.swipe({ x: x - 11, y: y - big * 0.99, w: w + 24, h: big * 1.4 }, rand), color, big));
    parts.push(writing(mark.tag.text, x, y, big, '#fff', rand, 'none'));
  }
  const put = (points, thick = size) => parts.push(stroke(points, color, thick));
  if (mark.shape === 'loop') put(pen.loop(grow(place, mark.pad ?? [11, 8]), rand));
  if (mark.shape === 'frame') put(pen.frame(grow(place, mark.pad ?? 9), rand), size * (mark.thick ?? 1.15));
  if (mark.shape === 'line') put(pen.underline({ x: place[0], y: place[1] + place[3] + 5, w: place[2] }, rand));
  if (mark.shape === 'brace') {
    const { x, y, w, h } = grow(place, mark.pad ?? [8, 0]);
    put(pen.brace([x + w, y + h], [x + w, y], 15, rand).reverse(), size * 0.9);
  }
  if (mark.lead) put(pen.arrow(...mark.lead, rand, mark.bow ?? 0.12)[0], size * 0.8);
  if (mark.arrow) for (const each of pen.arrow(...mark.arrow, rand, mark.bow ?? 0.16, mark.head ?? 13)) put(each, size * (mark.thick ?? 0.95));
  if (mark.note)
    mark.note.text.split('\n').forEach((line, i) => parts.push(writing(line, mark.note.at[0], mark.note.at[1] + i * type * 1.36, type, color, rand)));

  // Pointing at the place or the words leaves only the two of them clear.
  const clear = [];
  if (place) clear.push(grow(place, 12));
  if (mark.tag) clear.push(noteBox(mark.tag, mark.tag.size));
  if (mark.note) clear.push(noteBox(mark.note, type));
  const hole = ({ x, y, w, h }) => `M${num(x)},${num(y)}h${num(w)}v${num(h)}h${num(-w)}z`;
  const veil = place && !mark.quiet ? `<path class="veil" fill-rule="evenodd" d="M0,0h${view.w}v${view.h}h${-view.w}z${hole(clear[0])}"/>` : '';
  const hit = mark.quiet ? '' : clear.map((c) => `<rect class="hit" x="${num(c.x)}" y="${num(c.y)}" width="${num(c.w)}" height="${num(c.h)}"/>`).join('');
  const watch = clear.at(-1) ?? { x: mark.arrow[0][0], y: mark.arrow[0][1], w: 10, h: 10 };
  const extra = mark.fly ? ` data-fly='${JSON.stringify(fly(mark.fly, view))}'` : '';
  return (
    `<g class="say"${extra}>${veil}${parts.join('')}` +
    `<rect class="watch" x="${num(watch.x)}" y="${num(watch.y)}" width="${num(watch.w)}" height="${num(watch.h)}"/>${hit}</g>`
  );
}

const toStage = ([x, y, w, h], { at, scale = 1, crop = [0, 0] }) => [at[0] + (x - crop[0]) * scale, at[1] + (y - crop[1]) * scale, w * scale, h * scale];

/** A piece of one picture that travels to its place in another. */
function fly({ from, to }, view) {
  const [a, b] = [view.panes[from.pane], view.panes[to.pane]];
  const [start, end] = [toStage(from.box, a), toStage(to.box, b)];
  const image = [a.img.w * a.scale, a.img.h * a.scale];
  return {
    pane: from.pane,
    target: to.pane,
    start: start.map((n, i) => share(n, i % 2 ? view.h : view.w)),
    image: [share(image[0], start[2]), share(-from.box[0] * a.scale, start[2]), share(-from.box[1] * a.scale, start[3])],
    move: [num(((end[0] - start[0]) / start[2]) * 100), num(((end[1] - start[1]) / start[3]) * 100), num(end[2] / start[2])],
  };
}

function render(view, name, video) {
  const css = [`.${name}{max-width:${view.w}px;aspect-ratio:${view.w}/${view.h}}`];
  const panes = view.panes.map((pane, i) => {
    const { img, at, scale = 1 } = pane;
    const [x, y, w, h] = (pane.crop ??= [0, 0, img.w, img.h]);
    css.push(
      `.${name} .p${i}{left:${share(at[0], view.w)};top:${share(at[1], view.h)};width:${share(w * scale, view.w)};height:${share(h * scale, view.h)}}`,
      `.${name} .p${i} img{width:${share(img.w, w)};left:${share(-x, w)};top:${share(-y, h)}}`,
    );
    const cut = pane.kind?.includes('bare') ? '' : [y > 0 && 'cut-top', y + h < img.h - 1 && 'cut-bottom', x + w < img.w - 1 && 'cut-right'].filter(Boolean).join(' ');
    return `<span class="pane p${i} ${pane.kind ?? ''} ${cut}"><img src="${img.src}" alt="${i ? '' : '{{alt}}'}" width="${img.w}" height="${img.h}" loading="lazy"></span>`;
  });
  const says = view.says.map((mark, i) => saying(mark, view, `${name}${i}${mark.seed ?? ''}`)).join('');
  return {
    css: css.join('\n'),
    html: `<span class="view ${name}">${panes.join('')}${video ? `<span class="play">${esc(video)}</span>` : ''}<svg class="marks" viewBox="0 0 ${view.w} ${view.h}" aria-hidden="true">${says}</svg></span>`,
  };
}

/** The words of the marks, for who does not see them. */
const spoken = (view) =>
  view.says
    .flatMap((mark) => [mark.tag?.text, mark.note?.text.replace(/([，。])?\n/g, '，')])
    .filter(Boolean)
    .join('；');

/** One figure: as it is on a wide page, and the close-ups that stand for it on a phone. */
export function figure({ id, wide, phone, href, video, words }) {
  const big = render(wide, `f-${id}`, video);
  const small = phone.map((view, i) => render(view, `s-${id}-${i}`, video));
  return {
    css: [big, ...small].map((each) => each.css).join('\n'),
    html:
      `<figure class="marked" id="fig-${id}"><a class="shot${video ? ' film' : ''}" href="${href}"><span class="on-wide">${big.html}</span>` +
      `<span class="on-phone">${small.map((each) => each.html).join('')}</span></a><figcaption>${esc(words ?? spoken(wide))}</figcaption></figure>`,
  };
}
