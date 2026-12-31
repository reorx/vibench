import { expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { visiblePart } from '../src/lib/visible-part.ts';

// What Safari told on the iPhone 17 simulator (iOS 26.5, 2026-12-30), kept to compare with a later iOS:
// kb/plans/2026-12-30-keyboard-inset/index.md「Safari 推页面时报的数」.
it.each([
  ['弹窗刚打开', { top: 0, height: 714 }, { height: 377, offsetTop: 0 }, 337],
  ['从名称点回消息，页面被推了 75', { top: -75, height: 714 }, { height: 377, offsetTop: 74.7 }, 262],
  ['收起后再点，第一帧还没推', { top: 0, height: 714 }, { height: 377, offsetTop: 0 }, 337],
  ['推了，offsetTop 还没更新', { top: -337, height: 714 }, { height: 377, offsetTop: 0 }, 0],
  ['offsetTop 也更新了', { top: -337, height: 714 }, { height: 377, offsetTop: 337 }, 0],
  ['主屏幕 App，从名称点回消息', { top: -57, height: 812 }, { height: 409, offsetTop: 56.7 }, 346],
  ['长页面，网址栏已收小', { top: -377, height: 754 }, { height: 377, offsetTop: 377 }, 0],
  ['Chromium，开着键盘', { top: 0, height: 844 }, { height: 500, offsetTop: 0 }, 344],
  ['Chromium，放大后平移', { top: 0, height: 844 }, { height: 422, offsetTop: 100 }, 322],
])('%s：贴底的东西该抬多少', (_name, layer, viewport, below) => {
  expect(visiblePart(layer, viewport).below).toBeCloseTo(below, 5);
});

it('页面推了多少、哪个数先更新都一样：抬高以后的底边就是可见区域的底边', () => {
  const pushed = fc.integer({ min: 100, max: 1200 }).chain((height) =>
    fc.integer({ min: 50, max: height }).chain((seen) =>
      fc.record({
        height: fc.constant(height),
        seen: fc.constant(seen),
        push: fc.integer({ min: 0, max: height - seen }),
        told: fc.constantFrom('both', 'layer first', 'offset only'),
      }),
    ),
  );
  fc.assert(
    fc.property(pushed, ({ height, seen, push, told }) => {
      const layer = { top: told === 'offset only' ? 0 : -push, height };
      const { top, bottom, below } = visiblePart(layer, { height: seen, offsetTop: told === 'layer first' ? 0 : push });
      // Safari moves the page under a still window; Chromium moves the window over a still page.
      const start = told === 'offset only' ? push : 0;
      expect([top, bottom]).toEqual([start, start + seen]);
      expect(layer.top + layer.height - below).toBe(bottom);
    }),
  );
});
