import { composeStory } from '@storybook/react-vite';
import { waitFor, within } from 'storybook/test';
import { afterEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import meta, { EndedWithReminders } from '@/pages/CoordinatorPages.stories.tsx';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import type { World } from '@/storybook/fake-server/world.ts';
import { server } from '@/storybook/runtime.ts';

// A reminder's words in a desktop window of any width (review B4). The bar of the pending ones: they
// either read whole on its folded line, or the line has 「展开」 and open they read whole. The Thread's
// record of one that came due: its line wraps. What fits is measured on the page, not guessed from how
// many characters the words have: the words a narrow column cuts off (「不发布」) can turn the meaning
// around.

const LONG = { timeout: 4000 };
const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const bar = () => within(document.body).getByRole('group', { name: 'Coordinator 留的提醒' });

/** Every character of the label lies inside its own box: none cut off, none behind an ellipsis. */
function readsWhole(label: HTMLElement): boolean {
  const box = label.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(label);
  return [...range.getClientRects()].every((rect) => rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5);
}

function remind(text: string) {
  playCoordinator(server, 'c-search', (demo) => ({
    ...demo,
    reminders: demo.reminders!.slice(0, 1).map((reminder) => ({ ...reminder, text })),
  }));
}

/**
 * At this width: the words read whole folded and there is no 「展开」, or 「展开」 shows them whole.
 * `seen`: which of the two this width should give, so both are seen to happen.
 */
async function check(width: number, text: string, seen: 'whole' | 'opens') {
  await page.viewport(width, 768);
  await frames();
  const label = await within(bar()).findByText(text, undefined, LONG);
  await frames();
  const toggle = within(bar()).queryByRole('button', { name: '展开' });
  const measured = JSON.stringify({ width, text, available: label.clientWidth, needed: label.scrollWidth, toggle: !!toggle });
  expect(readsWhole(label) ? 'whole' : 'opens', measured).toBe(seen);
  if (readsWhole(label)) {
    expect(toggle, `fits, no 展开 needed: ${measured}`).toBeNull();
    return;
  }
  expect(toggle, `cut off, needs 展开: ${measured}`).not.toBeNull();
  await userEvent.click(toggle!);
  const open = await within(bar()).findByText(text, undefined, LONG);
  await waitFor(() => expect(readsWhole(open), `open reads whole: ${measured}`).toBe(true), LONG);
  await expect.element(open).toBeVisible();
  await userEvent.click(within(bar()).getByRole('button', { name: '收起' }));
}

afterEach(async () => {
  await page.viewport(1280, 800);
});

test('一条三十来字的提醒，桌面宽窄不同：看得全就没有「展开」，被截就能展开看全文', async () => {
  await page.viewport(1024, 768);
  await composeStory(EndedWithReminders, meta).run();
  const text = '核对发布清单里的全部检查项目并把每一项的结果都写进记录，只检查，不发布';
  remind(text);
  await check(1024, text, 'opens');
  await check(1920, text, 'whole');
  // Narrowed after it was drawn: the line is measured again.
  await check(1024, text, 'opens');
});

test('超过 40 字的一行在宽窗口里放得下就不出「展开」', async () => {
  await page.viewport(1920, 900);
  await composeStory(EndedWithReminders, meta).run();
  const text = '发布之前先核对一遍清单，把每一项检查的结果都写进记录，然后告诉我结论，这次只检查不发布';
  expect([...text].length).toBeGreaterThan(40);
  remind(text);
  await check(1920, text, 'whole');
  await check(1024, text, 'opens');
});

test('到点的一条 30 字提醒在 Thread 上折行写全，窄桌面也不截', async () => {
  const text = '核对发布清单里的全部检查项目并把结果写进记录，只检查，不发布';
  const world = EndedWithReminders.parameters!.world as World;
  const coordinators = world.coordinators!.map((record) =>
    record.id !== 'c-search'
      ? record
      : {
          ...record,
          demo: {
            ...record.demo,
            work: {
              ...record.demo.work,
              entries: record.demo.work.entries.map((entry) =>
                entry.kind === 'system.event' && entry.content.event === 'reminder_due'
                  ? { ...entry, content: { ...entry.content, reminders: [{ ...entry.content.reminders[0]!, text }] } }
                  : entry,
              ),
            },
          },
        },
  );
  await page.viewport(1024, 768);
  await composeStory(
    { ...EndedWithReminders, play: undefined, parameters: { ...EndedWithReminders.parameters, world: { ...world, coordinators } } },
    meta,
  ).run();
  const block = await within(document.body).findByRole('article', { name: '第 3 块' }, LONG);
  const line = await within(block).findByText(`提醒到点：${text}`, undefined, LONG);
  await frames();
  expect(readsWhole(line), JSON.stringify({ available: line.clientWidth, needed: line.scrollWidth })).toBe(true);
  await expect.element(line).toBeVisible();
});
