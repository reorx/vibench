import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { cutAround, pickedIn, resized, writingPlace } from '../src/lib/mark-places.ts';

// Where the user marks on a picture, what is cut out of it, and where they write
// (kb/plans/2026-12-23-viewer-annotation/index.md 功能 2 and 3).

const SHOWN = { width: 800, height: 400 };
const px = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }, { width, height } = SHOWN) =>
  [x * width, y * height, w * width, h * height].map((side) => Math.round(side));

describe('在图上选一处', () => {
  it('点一下是一个小框，围着点的地方，不出图；图比它还小就是整张', () => {
    expect(px(pickedIn([0.5, 0.5], [0.5, 0.5], SHOWN))).toEqual([345, 176, 110, 48]);
    expect(px(pickedIn([0, 1], [0, 1], SHOWN))).toEqual([0, 352, 110, 48]);
    const small = { width: 60, height: 30 };
    expect(px(pickedIn([0.5, 0.5], [0.5, 0.5], small), small)).toEqual([0, 0, 60, 30]);
  });

  it('手抖几个像素算点；拖开就是拖出来的框，往哪边拖都行，拖到图外算到边上', () => {
    expect(px(pickedIn([0.5, 0.5], [0.505, 0.505], SHOWN))).toEqual([345, 176, 110, 48]);
    expect(px(pickedIn([0.75, 0.75], [0.25, 0.5], SHOWN))).toEqual([200, 200, 400, 100]);
    expect(px(pickedIn([0.5, 0.5], [1.4, -2], SHOWN))).toEqual([400, 0, 400, 200]);
  });

  it('拖一个角，对面的角不动；拖过头就翻过去', () => {
    const rect = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
    expect(px(resized(rect, 'se', [0.5, 0.5]))).toEqual([200, 100, 200, 100]);
    expect(px(resized(rect, 'nw', [0, 0]))).toEqual([0, 0, 600, 300]);
    expect(px(resized(rect, 'ne', [0.125, 1]))).toEqual([100, 300, 100, 100]);
  });

  it('任意起止都在图里（property，固定 seed）', () => {
    const at = fc.tuple(fc.double({ min: -2, max: 3, noNaN: true }), fc.double({ min: -2, max: 3, noNaN: true }));
    const size = fc.record({ width: fc.integer({ min: 1, max: 3000 }), height: fc.integer({ min: 1, max: 3000 }) });
    fc.assert(
      fc.property(at, at, size, fc.constantFrom('nw', 'ne', 'sw', 'se'), at, (from, to, shown, corner, drag) => {
        const picked = pickedIn(from, to, shown);
        for (const { x, y, w, h } of [picked, resized(picked, corner, drag)]) {
          expect(Math.min(x, y, w, h)).toBeGreaterThanOrEqual(0);
          expect(Math.max(x + w, y + h)).toBeLessThanOrEqual(1 + 1e-9);
        }
      }),
    );
  });
});

describe('从图上裁哪一块', () => {
  const natural = { width: 1600, height: 800 };
  it('框外再留一圈，不出图；画到框外的线也在里面', () => {
    const rect = { x: 0.5, y: 0.5, w: 0.25, h: 0.25 };
    expect(cutAround(rect, [], natural, SHOWN)).toEqual({ x: 720, y: 320, w: 560, h: 360 });
    const arrow = { tool: 'arrow' as const, points: [[0.125, 0.5], [0.5, 0.5]] as const }; // prettier-ignore
    expect(cutAround(rect, [arrow], natural, SHOWN)).toEqual({ x: 120, y: 320, w: 1160, h: 360 });
    expect(cutAround({ x: 0, y: 0, w: 1, h: 1 }, [], natural, SHOWN)).toEqual({ x: 0, y: 0, w: 1600, h: 800 });
  });
});

describe('小框放在哪里', () => {
  const area = { width: 1000, height: 700 };
  const box = { width: 348, height: 170 };
  it('在选中的下面；下面放不下就在上面；都放不下就在旁边；再不行贴着底', () => {
    expect(writingPlace({ x: 200, y: 100, w: 80, h: 40 }, area, box)).toEqual({ left: 200, top: 152 });
    expect(writingPlace({ x: 900, y: 600, w: 80, h: 40 }, area, box)).toEqual({ left: 642, top: 418 });
    expect(writingPlace({ x: 20, y: 60, w: 300, h: 600 }, area, box)).toEqual({ left: 332, top: 60 });
    expect(writingPlace({ x: 500, y: 60, w: 490, h: 600 }, area, box)).toEqual({ left: 140, top: 60 });
    expect(writingPlace({ x: 20, y: 20, w: 960, h: 660 }, area, box)).toEqual({ left: 20, top: 520 });
  });

  it('滚出去的也留在看得见的地方；放得下就总在里面，有地方就不盖住选中的（property，固定 seed）', () => {
    const side = fc.integer({ min: -2000, max: 2000 });
    const long = fc.integer({ min: 0, max: 1500 });
    fc.assert(
      fc.property(fc.record({ x: side, y: side, w: long, h: long }), (at) => {
        const { left, top } = writingPlace(at, area, box);
        expect(Math.min(left, top)).toBeGreaterThanOrEqual(10);
        expect(left + box.width).toBeLessThanOrEqual(area.width - 10);
        expect(top + box.height).toBeLessThanOrEqual(area.height - 10);
        const [need, inside] = [box.height + 22, at.y >= 0 && at.y + at.h <= area.height];
        if (inside && Math.max(at.y, area.height - at.y - at.h) >= need)
          expect(top >= at.y + at.h || top + box.height <= at.y).toBe(true);
      }),
    );
  });
});
