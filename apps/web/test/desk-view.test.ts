import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { allScale, deskSize, middleAt, pointAt, seenAround } from '../src/lib/desk-view.ts';

// 手机上的「电脑宽度」（kb/plans/2026-12-26-phone-desktop-preview/index.md）。

const UPRIGHT = { w: 402, h: 716 };
const ASIDE = { w: 750, h: 340 };

describe('电脑宽度', () => {
  it('按 1280 宽排，高度是放得下的高度，最少 720', () => {
    expect(deskSize({ w: 402, h: 800 })).toEqual({ w: 1280, h: 800 });
    expect(deskSize(ASIDE)).toEqual({ w: 1280, h: 720 });
  });

  it('看全时四周各留 8，取宽和高里小的那个比例；比屏幕小的不放大', () => {
    expect(allScale(deskSize(UPRIGHT), UPRIGHT)).toBeCloseTo(386 / 1280);
    expect(allScale(deskSize(ASIDE), ASIDE)).toBeCloseTo(324 / 720);
    expect(allScale({ w: 1280, h: 720 }, { w: 2000, h: 1000 })).toBe(1);
  });

  it('点的那一处放到屏幕中间，靠边时停在边上', () => {
    const size = { w: 1280, h: 720 };
    expect(seenAround({ x: 640, y: 360 }, size, UPRIGHT)).toEqual({ x: 439, y: 2, w: 402, h: 716 });
    expect(seenAround({ x: 0, y: 0 }, size, UPRIGHT)).toMatchObject({ x: 0, y: 0 });
    expect(seenAround({ x: 1280, y: 720 }, size, UPRIGHT)).toMatchObject({ x: 878, y: 4 });
  });

  it('横过来再竖回去，看的还是原来那一块', () => {
    const middle = middleAt({ x: 300, y: 4 }, UPRIGHT);
    const across = seenAround(middle, deskSize(ASIDE), ASIDE);
    expect(across.x + across.w / 2).toBe(middle.x);
    expect(seenAround(middle, deskSize(UPRIGHT), UPRIGHT)).toMatchObject({ x: 300, y: 4 });
  });

  it('看全时点任意一处，放大以后那一处都在屏幕里，也不会滚出边（property，固定 seed）', () => {
    const side = fc.integer({ min: 100, max: 2000 });
    const share = fc.double({ min: 0, max: 1, noNaN: true });
    fc.assert(
      fc.property(side, side, share, share, (w, h, across, down) => {
        const room = { w, h };
        const size = deskSize(room);
        const scale = allScale(size, room);
        expect(size.w * scale).toBeLessThanOrEqual(w);
        expect(size.h * scale).toBeLessThanOrEqual(h);
        const point = pointAt({ x: across * size.w * scale, y: down * size.h * scale }, scale);
        const seen = seenAround(point, size, room);
        const slack = 1e-6;
        expect(point.x).toBeGreaterThanOrEqual(seen.x - slack);
        expect(point.x).toBeLessThanOrEqual(seen.x + seen.w + slack);
        expect(point.y).toBeGreaterThanOrEqual(seen.y - slack);
        expect(point.y).toBeLessThanOrEqual(seen.y + seen.h + slack);
        expect(Math.min(seen.x, seen.y)).toBeGreaterThanOrEqual(0);
        expect(seen.x + seen.w).toBeLessThanOrEqual(size.w);
        expect(seen.y + seen.h).toBeLessThanOrEqual(size.h);
      }),
    );
  });
});
