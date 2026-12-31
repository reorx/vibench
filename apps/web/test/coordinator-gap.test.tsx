import { server } from '@/storybook/runtime.ts';
import { expect, test } from 'vitest';
import { waitFor, within } from 'storybook/test';
import { cache, frame, grow, open } from './fixtures/growing-thread.ts';

for (const width of [1440, 390])
  test('停在上面，缺口两边接着读，回到最新不用读 · ' + width, async () => {
    const pane = await open(width);
    pane.scrollTop = 240;
    pane.dispatchEvent(new Event('scroll'));
    await frame();
    const line = [...pane.querySelectorAll<HTMLElement>('[data-anchor]')].find(
      (el) => el.getBoundingClientRect().bottom > pane.getBoundingClientRect().top,
    )!;
    const top = () => line.getBoundingClientRect().top;
    const start = top();
    const initial = cache().lastSeq!;
    const batches = width === 390 ? [60, 100, 140, 180, 220, 252] : [60, 95];
    for (const n of batches) {
      await grow(n);
      expect(top()).toBe(start);
    }
    expect(cache().lastSeq! - initial).toBeGreaterThan(width === 390 ? 1000 : 300);
    const missing = () => cache().segments[1]!.from - cache().segments[0]!.to - 1;
    const count = missing();
    expect(count).toBeGreaterThan(100);
    const buttons = within(pane);
    for (const name of ['接着上面读', '接着下面读']) {
      const before = missing();
      expect(buttons.getByText('中间 ' + before + ' 条没有显示')).toBeTruthy();
      buttons.getByRole('button', { name }).click();
      await waitFor(() => expect(missing()).toBe(before - 50));
      await frame();
      expect(top()).toBe(start);
    }
    if (width === 1440) {
      while (missing() > 50) {
        const before = missing();
        buttons.getByRole('button', { name: '接着上面读' }).click();
        await waitFor(() => expect(missing()).toBe(before - 50));
      }
      expect(buttons.getByText('中间 ' + missing() + ' 条没有显示')).toBeTruthy();
      buttons.getByRole('button', { name: '读出来' }).click();
      await waitFor(() => expect(cache().segments).toHaveLength(1));
      await frame();
      expect(top()).toBe(start);
    }
    const reads = server.threadReads.length;
    within(document.body).getByRole('button', { name: '有新内容，读到最新' }).click();
    await waitFor(() => expect(cache().entries.size).toBe(50));
    await frame();
    expect(pane.scrollHeight - pane.clientHeight - pane.scrollTop).toBeLessThanOrEqual(2);
    expect(server.threadReads.length).toBe(reads);
  });
