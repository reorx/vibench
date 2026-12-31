import { join } from 'node:path';
import { chromium } from 'playwright';
import { expect, it, onTestFinished, vi } from 'vitest';
import { profileScript } from '../src/ui-bench/profile.ts';

it('计数和 React 组件自己记下的一致，跳过 memo 挡住的 900 行，原因只显示字段名', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const browser = await chromium.launch();
  onTestFinished(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(await profileScript());
  await page.goto('about:blank');
  await page.addScriptTag({ content: await profileScript(join(import.meta.dirname, 'support/render-page.jsx')) });
  const result = await page.evaluate(() => {
    const { advance, actual, renders } = window as unknown as Window & {
      actual: Record<string, number>;
      advance(): void;
    };
    // Discard the first commit after attachment. Vary the length of a series with a fixed seed.
    advance();
    let seed = 20261229;
    return Array.from({ length: 6 }, () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      const before = { ...actual };
      renders.reset();
      for (let i = 0; i < 1 + (seed % 5); i++) advance();
      return {
        ran: Object.fromEntries(Object.keys(actual).map((key) => [key, actual[key]! - before[key]!])),
        rows: renders.take(),
      };
    });
  });
  expect(JSON.stringify(result)).not.toContain('private-');
  for (const { rows, ran } of result) {
    expect(ran.Stable).toBe(0);
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.count).toBe(ran[row.name]);
      expect(row.selfMs).toBeGreaterThanOrEqual(0);
      expect(row.reason).toBe(
        new Map([
          ['Reader', 'context'],
          ['List', '自己的状态'],
          ['Changing', 'props: title'],
          ['Plain', '只因为父组件重画'],
        ]).get(row.name),
      );
    }
  }
});
