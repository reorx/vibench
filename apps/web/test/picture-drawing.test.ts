import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  drawnName,
  drawnSize,
  extended,
  type Point,
  started,
  strokePath,
  type Tool,
  worthKeeping,
} from '../src/lib/picture-drawing.ts';

// What is drawn on a picture of a comment (kb/plans/2026-12-23-viewer-annotation/index.md 功能 1): the points are shares
// of the picture, so the same stroke is drawn over it on the page and into the picture that is sent.

const SHOWN = { width: 200, height: 100 };
const stroke = (tool: Tool, ...points: Point[]) => points.slice(1).reduce(extended, started(tool, points[0]!));

describe('在图上画', () => {
  it('框、箭头、随手画的线，按图显示的大小画', () => {
    expect(strokePath(stroke('box', [0.1, 0.2], [0.5, 0.6]), SHOWN)).toBe('M20 20H100V60H20Z');
    expect(strokePath(stroke('pen', [0, 0], [0.1, 0.1], [0.2, 0]), SHOWN)).toBe('M0 0L20 10L40 0');
    const arrow = strokePath(stroke('arrow', [0, 0.5], [0.5, 0.5]), SHOWN);
    expect(arrow.startsWith('M0 50L100 50M')).toBe(true);
    // Its two wings meet at the point.
    expect(arrow.match(/L100 50/g)).toHaveLength(2);
  });

  it('框和箭头只记两头，随手画的每一点都记；只点了一下的不算', () => {
    expect(stroke('box', [0, 0], [0.3, 0.3], [0.5, 0.6]).points).toEqual([
      [0, 0],
      [0.5, 0.6],
    ]);
    expect(stroke('pen', [0, 0], [0.3, 0.3], [0.5, 0.6]).points).toHaveLength(3);
    expect(worthKeeping(started('arrow', [0.5, 0.5]), SHOWN)).toBe(false);
    expect(worthKeeping(stroke('box', [0.5, 0.5], [0.505, 0.505]), SHOWN)).toBe(false);
    expect(worthKeeping(stroke('box', [0.5, 0.5], [0.6, 0.6]), SHOWN)).toBe(true);
    // Back where it began, but a line was drawn on the way.
    expect(worthKeeping(stroke('pen', [0.5, 0.5], [0.9, 0.5], [0.5, 0.5]), SHOWN)).toBe(true);
  });

  it('画到图外面的停在边上', () => {
    expect(stroke('arrow', [0.5, 0.5], [1.4, -2]).points.at(-1)).toEqual([1, 0]);
  });

  it('太大的图缩到画得下，不放大，长宽比不变', () => {
    expect(drawnSize({ width: 1600, height: 1000 })).toEqual({ width: 1600, height: 1000 });
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 30_000 }), fc.integer({ min: 1, max: 30_000 }), (width, height) => {
        const size = drawnSize({ width, height });
        expect(size.width * size.height).toBeLessThanOrEqual(16_000_000);
        expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(8000);
        expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(1);
        expect(size.width).toBeLessThanOrEqual(width);
        // To a pixel or two.
        const scale = width > height ? size.width / width : size.height / height;
        expect(Math.abs(size.width - width * scale)).toBeLessThanOrEqual(2);
        expect(Math.abs(size.height - height * scale)).toBeLessThanOrEqual(2);
      }),
    );
  });

  it('画过的图换成它现在的类型的名字', () => {
    expect(drawnName('截图.webp', 'image/png')).toBe('截图.png');
    expect(drawnName('IMG_1.JPEG', 'image/jpeg')).toBe('IMG_1.JPEG');
    expect(drawnName('photo.png', 'image/jpeg')).toBe('photo.jpg');
    expect(drawnName('没有后缀', 'image/png')).toBe('没有后缀.png');
  });
});
