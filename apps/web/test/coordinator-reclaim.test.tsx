import { sync } from '@/storybook/runtime.ts';
import { LONG_THREAD_ID as id } from '@/storybook/scenes/coordinator-long-thread.ts';
import { expect, test } from 'vitest';
import { waitFor, within } from 'storybook/test';
import { cache, frame, grow, open } from './fixtures/growing-thread.ts';

test('跟随末尾，分批超过 1000 条仍在末尾，还能读回更早的', async () => {
  const pane = await open(1440);
  const initial = cache().lastSeq!;
  for (const n of [60, 100, 140, 180, 220, 252]) {
    await grow(n);
    expect(cache().entries.size).toBeLessThanOrEqual(200);
    expect(pane.scrollHeight - pane.clientHeight - pane.scrollTop).toBeLessThanOrEqual(2);
  }
  expect(cache().lastSeq! - initial).toBeGreaterThan(1000);
  const before = cache().segments[0]!.from;
  within(pane)
    .getByRole('button', { name: /更早的/ })
    .click();
  await waitFor(() => expect(cache().segments[0]?.from).toBe(before - 50));
});

test('翻出 300 条，停在最上面，又来 400 条，翻过的每条都还在原处', async () => {
  const pane = await open(1440, 100);
  pane.scrollTop = 0;
  pane.dispatchEvent(new Event('scroll'));
  await frame();
  for (let page = 0; page < 6; page++) await sync.coordinators.loadOlder(id);
  await waitFor(() => expect(cache().entries.size).toBe(350));
  await frame();
  pane.scrollTop = 0;
  pane.dispatchEvent(new Event('scroll'));
  await frame();
  const line = pane.querySelector<HTMLElement>('[data-anchor]')!;
  const top = line.getBoundingClientRect().top;
  const before = cache();
  for (const n of [135, 170, 205]) {
    await grow(n);
    expect(line.getBoundingClientRect().top).toBe(top);
    expect([...before.entries.keys()].every((seq) => cache().entries.has(seq))).toBe(true);
  }
  expect(cache().lastSeq! - before.lastSeq!).toBeGreaterThan(400);
});
