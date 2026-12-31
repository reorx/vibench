import { expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { edgeScroll, nearestPlace } from '../src/lib/project-drag.ts';

const THREE = [
  { id: 'a', top: 100, bottom: 200 },
  { id: 'b', top: 208, bottom: 308 },
  { id: 'c', top: 316, bottom: 416 },
];

it('puts it before or after the project under the finger, by the half it is on', () => {
  expect(nearestPlace(THREE, 120, 'c')).toEqual({ id: 'a', after: false });
  expect(nearestPlace(THREE, 180, 'c')).toEqual({ id: 'a', after: true });
  expect(nearestPlace(THREE, 380, 'c')).toBeNull();
});

it('takes the nearest project where the finger is on none', () => {
  expect(nearestPlace(THREE, 20, 'c')).toEqual({ id: 'a', after: false });
  expect(nearestPlace(THREE, 800, 'a')).toEqual({ id: 'c', after: true });
  expect(nearestPlace(THREE, 202, 'c')).toEqual({ id: 'a', after: true });
  expect(nearestPlace(THREE, 206, 'c')).toEqual({ id: 'b', after: false });
  expect(nearestPlace([], 206, 'c')).toBeNull();
});

const groups = fc
  .array(fc.record({ gap: fc.integer({ min: 0, max: 40 }), height: fc.integer({ min: 20, max: 500 }) }), {
    minLength: 1,
    maxLength: 9,
  })
  .chain((sizes) => {
    let at = -300;
    const placed = sizes.map(({ gap, height }, i) => {
      const top = at + gap;
      at = top + height;
      return { id: String(i), top, bottom: at };
    });
    return fc.record({ placed: fc.constant(placed), dragged: fc.constantFrom(...placed).map(({ id }) => id) });
  });

it('holds for any groups: never beside itself, the ends beyond the ends, the group the finger is in', () => {
  fc.assert(
    fc.property(groups, fc.integer({ min: -600, max: 5000 }), ({ placed, dragged }, y) => {
      const to = nearestPlace(placed, y, dragged);
      expect(to?.id).not.toBe(dragged);
      const first = placed[0]!;
      const last = placed.at(-1)!;
      if (y < first.top) expect(to).toEqual(first.id === dragged ? null : { id: first.id, after: false });
      if (y > last.bottom) expect(to).toEqual(last.id === dragged ? null : { id: last.id, after: true });
      const within = placed.find(({ top, bottom }) => y > top && y < bottom);
      if (within) expect(to?.id ?? dragged).toBe(within.id);
    }),
    { seed: 20261230 },
  );
});

const LIST = { top: 60, bottom: 700 };

it('scrolls near the edges only, at full speed past them', () => {
  expect(edgeScroll(380, LIST, 16)).toBe(0);
  expect(edgeScroll(60, LIST, 100)).toBe(-60);
  expect(edgeScroll(760, LIST, 100)).toBe(60);
  expect(edgeScroll(672, LIST, 100)).toBe(30);
  // A long time since the last one is no reason to leap.
  expect(edgeScroll(760, LIST, 5000)).toBe(60);
});

it('holds anywhere on the screen: the right way, never slower nearer the edge, never above the limit', () => {
  const y = fc.integer({ min: -100, max: 900 });
  fc.assert(
    fc.property(y, y, fc.integer({ min: 0, max: 1000 }), (one, other, ms) => {
      const [upper, lower] = one < other ? [one, other] : [other, one];
      expect(edgeScroll(upper, LIST, ms)).toBeLessThanOrEqual(edgeScroll(lower, LIST, ms));
      const by = edgeScroll(one, LIST, ms);
      expect(Math.abs(by)).toBeLessThanOrEqual(60);
      if (one < LIST.top + 56) expect(by).toBeLessThanOrEqual(0);
      else if (one > LIST.bottom - 56) expect(by).toBeGreaterThanOrEqual(0);
      else expect(by).toBe(0);
    }),
    { seed: 20261230 },
  );
});
