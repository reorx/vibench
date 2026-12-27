// A marker pen: centre lines with a hand's drift, and the ink around them. The same seed always gives the same line.
import { getStroke } from './vendor/perfect-freehand.mjs';

export function random(seed) {
  let a = 0;
  for (const letter of String(seed)) a = (Math.imul(a, 31) + letter.charCodeAt(0)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fix = (n) => Number(n.toFixed(1));
const between = (rand, a, b) => a + (b - a) * rand();

/** Three slow waves: a hand wanders, it does not shake. */
function drift(rand, size) {
  const waves = [1.3, 2.7, 4.6].map((turns, i) => [turns, rand() * 7, size / (i + 1.4)]);
  return (t) => waves.reduce((sum, [turns, phase, high]) => sum + Math.sin(t * turns * 2 * Math.PI + phase) * high, 0);
}

function spread(line, rand, wander, step = 5) {
  const out = [];
  const dx = drift(rand, wander);
  const dy = drift(rand, wander);
  const long = line.length;
  const count = Math.max(6, Math.round(long / step));
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const [x, y] = line.at(t);
    out.push([x + dx(t), y + dy(t)]);
  }
  return out;
}

/** A loop around a box: once round and a little more, the end missing the start. */
export function loop({ x, y, w, h }, rand) {
  const [rx, ry] = [w / 2, h / 2];
  const [cx, cy] = [x + rx, y + ry];
  // Wide and flat things get a squarer loop, so that it does not have to stand far off to clear the corners.
  const power = 2 + Math.min(1.6, Math.max(w / h, h / w) / 5);
  const from = between(rand, -2.5, -2.2);
  const turn = 2 * Math.PI + between(rand, 0.28, 0.5);
  const tilt = between(rand, -0.012, 0.012);
  const gap = Math.min(7, Math.min(w, h) * 0.12);
  const at = (t) => {
    const a = from + turn * t;
    const grow = 1 + (gap / Math.min(rx, ry)) * (t - 0.5);
    const px = Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** (2 / power) * rx * grow;
    const py = Math.sign(Math.sin(a)) * Math.abs(Math.sin(a)) ** (2 / power) * ry * grow;
    return [cx + px - py * tilt, cy + py + px * tilt];
  };
  return spread({ at, length: Math.PI * (rx + ry) }, rand, 0.9);
}

/** Four sides in one go, with soft corners; the pen runs past the corner where it began. */
export function frame({ x, y, w, h }, rand, radius = 12) {
  const r = Math.min(radius, w / 4, h / 4);
  const n = () => between(rand, -2, 2);
  const corners = [
    [x + n(), y + n()],
    [x + w + n(), y + n()],
    [x + w + n(), y + h + n()],
    [x + n(), y + h + n()],
  ];
  const path = [];
  const line = (a, b, steps) => {
    for (let i = 0; i <= steps; i++) path.push([a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps]);
  };
  const toward = (a, b, d) => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [a[0] + ((b[0] - a[0]) * d) / l, a[1] + ((b[1] - a[1]) * d) / l];
  };
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [corners[i], corners[(i + 1) % 4], corners[(i + 2) % 4]];
    const start = toward(a, b, i ? r : r * 0.4);
    const end = toward(b, a, r);
    line(start, end, Math.ceil(Math.hypot(end[0] - start[0], end[1] - start[1]) / 6));
    const next = toward(b, c, r);
    if (i < 3) for (let k = 1; k < 5; k++) path.push(bend(end, b, next, k / 5));
  }
  const last = path.at(-1);
  line(last, [corners[0][0] - 1, corners[0][1] - 5], 3);
  const dx = drift(rand, 1);
  const dy = drift(rand, 1);
  return path.map(([px, py], i) => [px + dx(i / path.length), py + dy(i / path.length)]);
}

const bend = (a, b, c, t) => [0, 1].map((k) => (1 - t) ** 2 * a[k] + 2 * t * (1 - t) * b[k] + t * t * c[k]);

export function underline({ x, y, w }, rand) {
  const sag = between(rand, 1, 3);
  return spread({ at: (t) => [x + w * t, y - Math.sin(t * Math.PI) * sag + t * -2], length: w }, rand, 0.8);
}

/** From a to b through a bow to one side, and the two strokes of the head. */
export function arrow(a, b, rand, bow = 0.18, head = 13) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const mid = [(a[0] + b[0]) / 2 - dy * bow * 2, (a[1] + b[1]) / 2 + dx * bow * 2];
  const at = (t) => bend(a, mid, b, t);
  const shaft = spread({ at, length: Math.hypot(dx, dy) }, rand, 0.7);
  shaft[shaft.length - 1] = b;
  const back = Math.atan2(b[1] - mid[1], b[0] - mid[0]) + Math.PI;
  const wing = (turn, long) => {
    const end = [b[0] + Math.cos(back + turn) * long, b[1] + Math.sin(back + turn) * long];
    return [0, 0.25, 0.5, 0.75, 1].map((t) => bend(end, [(end[0] + b[0]) / 2 + 0.8, (end[1] + b[1]) / 2 - 0.8], b, t));
  };
  return [shaft, [...wing(0.5, head), ...wing(-0.46, head * 0.94).reverse()]];
}

/** A curly brace from one point to another, its tip standing out by depth. */
export function brace([x1, y1], [x2, y2], depth, rand) {
  const long = Math.hypot(x2 - x1, y2 - y1);
  const [ux, uy] = [(x2 - x1) / long, (y2 - y1) / long];
  const r = Math.min(long / 4, Math.abs(depth) * 1.7);
  const half = depth / 2;
  // Along the side, and out from it.
  const path = [];
  const curve = (a, b, c) => { for (let i = 0; i <= 10; i++) path.push(bend(a, b, c, i / 10)); };
  const straight = (from, to) => { for (let d = from + 7; d < to - 4; d += 7) path.push([d, half + Math.sin((d / long) * 9) * 0.6]); };
  curve([0, 0], [r * 0.25, half], [r, half]);
  straight(r, long / 2 - r);
  curve([long / 2 - r, half], [long / 2 - r * 0.2, half], [long / 2, depth]);
  curve([long / 2, depth], [long / 2 + r * 0.2, half], [long / 2 + r, half]);
  straight(long / 2 + r, long - r);
  curve([long - r, half], [long - r * 0.25, half], [long, 0]);
  const dx = drift(rand, 0.5);
  return path.map(([d, out], i) => [x1 + ux * d - uy * out + dx(i / path.length), y1 + uy * d + ux * out]);
}

/** One broad pass of the marker, to write on: blunt at both ends. */
export function swipe({ x, y, w, h }, rand) {
  const [up, down] = [drift(rand, 1.1), drift(rand, 1.1)];
  const n = (a) => between(rand, -a, a);
  const top = [];
  const bottom = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    top.push([x + w * t, y + up(t) + (0.5 - t) * 2.4]);
    bottom.push([x + w * t, y + h + down(t) + (0.5 - t) * 2.4]);
  }
  const end = [0.2, 0.45, 0.7].map((t) => [x + w + 3 + n(2.5), y + h * t]);
  const start = [0.75, 0.5, 0.22].map((t) => [x - 3 + n(2.5), y + h * t]);
  const edge = [...top, ...end, ...bottom.reverse(), ...start];
  return {
    d: 'M' + edge.map((p) => p.map(fix).join(',')).join('L') + 'Z',
    line: `M${fix(x - 8)},${fix(y + h / 2)}L${fix(x + w + 10)},${fix(y + h / 2)}`,
    length: Math.round(w + 18),
  };
}

/** The ink around a centre line. The line itself, drawn wide, is the mask that lets the ink appear. */
export function ink(points, size = 4, thinning = 0.35) {
  const outline = getStroke(points, {
    size,
    thinning,
    smoothing: 0.6,
    streamline: 0.35,
    simulatePressure: true,
    last: true,
    start: { taper: size * 1.5, cap: true },
    end: { taper: size * 4, cap: true },
  });
  let d = `M${outline[0].map(fix)}Q`;
  outline.forEach(([x, y], i) => {
    const [nx, ny] = outline[(i + 1) % outline.length];
    d += `${fix(x)},${fix(y)} ${fix((x + nx) / 2)},${fix((y + ny) / 2)} `;
  });
  const line = 'M' + points.map((p) => p.map(fix).join(',')).join('L');
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return { d: d.trim() + 'Z', line, length: Math.round(length) };
}
