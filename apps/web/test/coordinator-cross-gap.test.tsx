import { page } from 'vitest/browser';
import { expect, test } from 'vitest';
import { waitFor, within } from 'storybook/test';
import { cache, frame, grow, open } from './fixtures/growing-thread.ts';

test('滚过缺口后，下一次回收才放掉上面一段，逐帧核对当前行，顶部能接着读', async () => {
  const pane = await open(390);
  pane.scrollTop = 240;
  pane.dispatchEvent(new Event('scroll'));
  await frame();
  for (const n of [45, 70, 95]) await grow(n);
  const gap = pane.querySelector<HTMLElement>('.th-gap')!;
  for (const height of [740, 844, 680, 740]) {
    await page.viewport(390, height);
    gap.scrollIntoView({ block: 'center' });
    await frame();
    expect(gap.scrollWidth).toBeLessThanOrEqual(pane.clientWidth);
  }
  const upper = cache().segments[0]!;
  const lower = cache().segments[1]!;
  const bounds = pane.getBoundingClientRect();
  const visible = [...pane.querySelectorAll<HTMLElement>('[data-anchor]')]
    .filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.bottom > bounds.top && rect.top < bounds.bottom && Number(el.dataset.anchor) > 0;
    })
    .map((el) => ({ el, y: el.getBoundingClientRect().top }));
  expect(visible.some(({ el }) => Number(el.dataset.anchor) <= upper.to)).toBe(true);
  expect(visible.some(({ el }) => Number(el.dataset.anchor) >= lower.from)).toBe(true);
  const wording = gap.textContent;
  const gapTop = gap.getBoundingClientRect().top;
  for (const n of [130, 165]) {
    await grow(n);
    for (const { el, y } of visible) {
      expect(el.isConnected).toBe(true);
      expect(el.getBoundingClientRect().top).toBe(y);
    }
    expect(gap.isConnected).toBe(true);
    expect(gap.textContent).toBe(wording);
    expect(gap.getBoundingClientRect().top).toBe(gapTop);
  }
  expect(cache().lastSeq! - lower.to).toBeGreaterThan(300);
  expect(cache().segments).toHaveLength(3);
  const across = cache().lastSeq!;
  const line = [...pane.querySelectorAll<HTMLElement>('[data-anchor]')].find(
    (el) => Number(el.dataset.anchor) >= lower.from + 4,
  )!;
  line.scrollIntoView({ block: 'start' });
  await frame();
  const top = line.getBoundingClientRect().top;
  expect(upper.to).toBeLessThan(lower.from - 1);
  expect(cache().entries.has(upper.from)).toBe(true);
  await grow(170);
  expect(cache().entries.has(upper.from)).toBe(true);
  // Removing whole blocks changes the fractional part of the layout coordinate.
  // Check the same device pixel AND the exact nearest scroll position on every frame.
  const pixel = (y: number) => Math.round(y * devicePixelRatio);
  const positions: number[] = [];
  const scrollErrors: number[] = [];
  let raf = 0;
  const check = () => {
    const y = line.getBoundingClientRect().top;
    positions.push(pixel(y));
    scrollErrors.push(pixel(pane.scrollTop + y - top) - pixel(pane.scrollTop));
    raf = requestAnimationFrame(check);
  };
  check();
  try {
    await grow(205);
    await grow(240);
  } finally {
    cancelAnimationFrame(raf);
  }
  expect(cache().lastSeq! - across).toBeGreaterThan(300);
  expect(cache().segments).toHaveLength(2);
  expect(cache().segments[0]?.from).toBe(lower.from);
  expect(new Set(positions)).toEqual(new Set([pixel(top)]));
  expect(new Set(scrollErrors)).toEqual(new Set([0]));
  within(pane)
    .getByRole('button', { name: /更早的/ })
    .click();
  await waitFor(() => expect(cache().segments[0]?.from).toBe(lower.from - 50));
});
