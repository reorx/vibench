import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { laid, sameScale, slidBy, stepTo } from '../src/lib/large-picture.ts';

describe('换到哪一张', () => {
  it('到头就接着从头来', () => {
    expect([stepTo(0, 1, 4), stepTo(3, 1, 4), stepTo(0, -1, 4)]).toEqual([1, 0, 3]);
    expect([stepTo(0, 1, 2), stepTo(0, -1, 2), stepTo(0, 1, 1)]).toEqual([1, 1, 0]);
  });

  it('任意张数、任意步数都落在范围里，走满一圈回到原处，走过去再走回来也是（property，固定 seed）', () => {
    const scene = fc
      .integer({ min: 1, max: 20 })
      .chain((count) => fc.record({ count: fc.constant(count), at: fc.nat({ max: count - 1 }), by: fc.integer() }));
    fc.assert(
      fc.property(scene, ({ count, at, by }) => {
        const to = stepTo(at, by, count);
        expect(Number.isInteger(to) && to >= 0 && to < count).toBe(true);
        expect(stepTo(to, -by, count)).toBe(at);
        expect(stepTo(at, count * Math.sign(by), count)).toBe(at);
      }),
    );
  });
});

const size = (width: number, height: number) => ({ width, height });

describe('两张图显示得一样大', () => {
  it('宽度相同，或正好是两倍、三倍，差在 1% 以内', () => {
    expect(sameScale([size(1156, 270), size(1156, 230)])).toBe(true);
    expect(sameScale([size(780, 1600), size(390, 700)])).toBe(true);
    expect(sameScale([size(390, 700), size(1170, 2500)])).toBe(true);
    expect(sameScale([size(1440, 900), size(1436, 900)])).toBe(true);
  });

  it('别的都不是：宽度对不上、倍数更大、只有一张、有一张还没读到', () => {
    expect(sameScale([size(1156, 270), size(1000, 270)])).toBe(false);
    expect(sameScale([size(390, 700), size(1560, 700)])).toBe(false);
    expect(sameScale([size(1156, 270)])).toBe(false);
    expect(sameScale([size(1156, 270), undefined])).toBe(false);
  });
});

describe('图放在哪里', () => {
  it('放得下就是原来的大小，居中；放不下就缩到放得下', () => {
    expect(laid([size(400, 200)], size(1000, 600), false)).toEqual([{ left: 300, top: 200, width: 400, height: 200 }]);
    expect(laid([size(2000, 600)], size(1000, 600), false)).toEqual([{ left: 0, top: 150, width: 1000, height: 300 }]);
    expect(laid([size(1000, 2400)], size(1000, 600), false)).toEqual([{ left: 375, top: 0, width: 250, height: 600 }]);
  });

  it('一对：一样宽、顶边对齐，高的那张居中；倍率不同的照宽的那张', () => {
    expect(laid([size(800, 400), size(800, 200)], size(1000, 600), false)).toEqual([
      { left: 100, top: 100, width: 800, height: 400 },
      { left: 100, top: 100, width: 800, height: 200 },
    ]);
    // The second was taken at half the scale.
    expect(laid([size(800, 400), size(400, 300)], size(1000, 300), false)).toEqual([
      { left: 300, top: 0, width: 400, height: 200 },
      { left: 300, top: 0, width: 400, height: 300 },
    ]);
  });

  it('按原来的大小：不缩，超出的往右往下伸，不会伸到左边和上面去', () => {
    expect(laid([size(2000, 900), size(1000, 300)], size(1000, 600), true)).toEqual([
      { left: 0, top: 0, width: 2000, height: 900 },
      { left: 0, top: 0, width: 2000, height: 600 },
    ]);
    expect(laid([size(400, 900)], size(1000, 600), true)).toEqual([{ left: 300, top: 0, width: 400, height: 900 }]);
  });
});

describe('手指滑了一下', () => {
  it('横着超过 40 像素才算，往左是下一张；太短的、偏竖的都不算', () => {
    expect(slidBy({ x: 300, y: 200 }, { x: 200, y: 220 })).toBe(1);
    expect(slidBy({ x: 100, y: 200 }, { x: 180, y: 200 })).toBe(-1);
    expect(slidBy({ x: 300, y: 200 }, { x: 265, y: 200 })).toBe(0);
    expect(slidBy({ x: 300, y: 200 }, { x: 240, y: 250 })).toBe(0);
    expect(slidBy({ x: 300, y: 200 }, { x: 300, y: 400 })).toBe(0);
  });
});
