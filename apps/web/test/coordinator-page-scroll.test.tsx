import { composeStory } from '@storybook/react-vite';
import { expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { forgetRedraws, redraws } from '@/lib/redraws.ts';
import meta, { OlderKeepsPlace, RouterRotation } from '@/pages/CoordinatorPages.stories.tsx';
import messageMeta, { Folded } from '@/pages/CoordinatorMessages.stories.tsx';
import { routerCall, routerReply, userSays, workerTaskOp } from '@/storybook/coordinator/build.ts';
import { sync } from '@/storybook/runtime.ts';
import { coordinatorWorld, LONG_ID, longCoordinator } from '@/storybook/scenes/coordinators.ts';

// The Coordinator work page's two columns after the window changes size (R10): the Thread keeps a
// reader's place when older entries are then read in front, and the Worker's session, at its end,
// stays there. coordinator-thread-follow.test.tsx covers the Thread's follower itself.

// The long page of that story, without its steps.
const Long = composeStory({ ...OlderKeepsPlace, play: async () => {} }, meta);
const Messages = composeStory(Folded, messageMeta);

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const LONG = { timeout: 4000 };

const element = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const thread = () => element('main[aria-label="Thread"] .scroll');
const session = () => element('aside[aria-label="Workers"] .session-scroll');
const below = (scroll: HTMLElement) => scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;

async function opened() {
  await page.viewport(1440, 900);
  await Long.run();
  const canvas = within(document.body);
  await canvas.findByText('第 60 个回答', undefined, LONG);
  await canvas.findByText('第 30 个任务做完了。', undefined, LONG);
  return canvas;
}

test('标题菜单复制完整 ID，浏览器拒绝时在原处选中 ID', async () => {
  await page.viewport(1440, 900);
  await composeStory(RouterRotation, meta).run();
  const menu = within(within(document.body).getByRole('dialog', { name: 'Coordinator 的菜单' }));
  const copy = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error());
  try {
    const button = menu.getByRole('button', { name: '复制 Coordinator ID' });
    await userEvent.click(button);
    expect(copy).toHaveBeenCalledWith('c-search');
    await menu.findByText('已复制');
    await userEvent.click(button);
    const field = await menu.findByRole<HTMLInputElement>('textbox', { name: '请手动复制 ID' });
    expect(field).toHaveValue('c-search');
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
  } finally {
    copy.mockRestore();
  }
});

test('全文独立滚动，复制保留原文，关闭后两栏原位，贴底的一栏仍然跟随', async () => {
  await page.viewport(1440, 900);
  await Messages.run();
  await waitFor(() => expect(below(session())).toBeLessThanOrEqual(2));
  thread().scrollTop -= 140;
  await frames();
  const top = thread().scrollTop;
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  try {
    for (const column of [thread(), session()]) {
      const trigger = within(column).getByRole('button', { name: /查看全文/ });
      await userEvent.click(trigger);
      const dialog = await within(document.body).findByRole('dialog');
      const content = dialog.querySelector<HTMLElement>('[data-message-text]')!;
      const scroller = content.parentElement!;
      scroller.scrollTop = scroller.scrollHeight;
      await frames();
      expect(scroller.scrollTop).toBeGreaterThan(0);
      await userEvent.click(within(dialog).getByRole('button', { name: '复制全文' }));
      expect(copy).toHaveBeenLastCalledWith(content.textContent);
      expect(thread().scrollTop).toBe(top);
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(thread().scrollTop).toBe(top);
      expect(below(session())).toBeLessThanOrEqual(2);
    }
  } finally {
    copy.mockRestore();
  }
  await userEvent.click(within(thread()).getByRole('button', { name: /查看全文/ }));
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.viewport(width, height);
    await frames();
    const dialog = within(document.body).getByRole('dialog');
    expect(dialog.getBoundingClientRect().width).toBe(Math.min(width, 760));
  }
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(below(session())).toBeLessThanOrEqual(2));
  expect(below(thread())).toBeGreaterThan(24);
});

test('右栏贴底时窗口缩窄、变矮再还原：一直看得到最后一条', async () => {
  await opened();
  await waitFor(() => expect(below(session())).toBeLessThanOrEqual(2));
  for (const [width, height] of [
    [1100, 900],
    [1440, 600],
    [1440, 900],
  ] as const) {
    await page.viewport(width, height);
    await frames();
    await waitFor(() => expect(below(session()), `${width}×${height}`).toBeLessThanOrEqual(2));
  }
});

test('往上读时改过窗口大小，再读更早的：看着的那一条还在原处', async () => {
  const canvas = await opened();
  thread().scrollTop = 600;
  await frames();
  await page.viewport(1100, 700);
  await frames();
  const top = () => thread().getBoundingClientRect().top;
  const first = [...thread().querySelectorAll<HTMLElement>('[data-anchor]')].find(
    (marked) => marked.getBoundingClientRect().bottom > top(),
  )!;
  const key = first.dataset.anchor!;
  const offset = () => element(`main[aria-label="Thread"] [data-anchor="${key}"]`).getBoundingClientRect().top - top();
  const before = offset();
  // The button is out of view above: clicking it from script leaves the scroll where the reader has it.
  const older = canvas.getByRole('button', { name: '更早的', hidden: true });
  await userEvent.click(canvas.getByRole('complementary', { name: 'Workers' }));
  older.click();
  await canvas.findByText('第 11 个问题', undefined, LONG);
  await waitFor(() => expect(Math.abs(offset() - before)).toBeLessThanOrEqual(2));
});

test('贴底的读者看着的是末尾：长补读先读这一段', async () => {
  const viewport = vi.spyOn(sync.coordinators, 'viewport');
  await opened();
  await waitFor(() => expect(below(thread())).toBeLessThanOrEqual(2));
  // Of 120 entries, the first one in view at the end is near it.
  await waitFor(() => {
    const view = viewport.mock.lastCall?.[1];
    expect(view?.from).toBeGreaterThan(80);
    expect(view?.to).toBeGreaterThanOrEqual(view!.from);
    expect(view?.atEnd).toBe(true);
  });
  viewport.mockRestore();
});

/**
 * 68 entries, so that the latest page (50) starts at #19, inside block 2's four plain tool calls
 * #17–#20, which read as one line; as block 5 of a real Thread did.
 */
function toolGroupWorld() {
  const record = longCoordinator();
  const when = '2026-12-03T07:00:00.000Z';
  const turns = Array.from({ length: 23 }, (_, index) => ({ n: index + 3, seq: 22 + 2 * index }));
  record.demo.work = {
    ...record.demo.work,
    entries: [
      ...Array.from({ length: 14 }, (_, index) => userSays(index + 1, when, `开头的第 ${index + 1} 条`, 1)),
      routerReply(15, when, 1, '收到了'),
      userSays(16, when, '看一下各处', 2),
      ...[17, 18, 19, 20].map((seq) => routerCall(seq, when, 2, 'read', {})),
      routerReply(21, when, 2, '都看过了'),
      ...turns.flatMap(({ n, seq }) => [
        userSays(seq, when, `后面的第 ${n} 问`, n),
        routerReply(seq + 1, when, n, `后面的第 ${n} 答`),
      ]),
      workerTaskOp(68, when, 'long', 'create_task', ['T1']),
    ],
    blocks: Array.from({ length: 25 }, (_, index) => ({ n: index + 1, state: 'done' })),
  };
  return coordinatorWorld({ coordinators: [record] });
}

const Grouped = composeStory({ parameters: { url: paths.coordinator(LONG_ID), world: toolGroupWorld() } }, meta);

test('更早的调用并进正看着的工具行：那一行还在原处', async () => {
  await page.viewport(1440, 900);
  await Grouped.run();
  const canvas = within(document.body);
  await canvas.findByText('后面的第 25 答', undefined, LONG);
  await waitFor(() => expect(below(thread())).toBeLessThanOrEqual(2));
  const row = () => element('main[aria-label="Thread"] [data-block="2"] .th-row.tool');
  /** The row's words, without the time it shows on hover. */
  const words = () => row().querySelector('.bd')!.textContent;
  const offset = () => row().getBoundingClientRect().top - thread().getBoundingClientRect().top;
  // The latest page starts inside the group: two of its four calls, and the first thing in view.
  thread().scrollTop = 30;
  await frames();
  expect(words()).toBe('read · read');
  const before = offset();
  expect(before).toBeGreaterThan(0);
  // From script, so that the click does not scroll the reader up to the button.
  forgetRedraws();
  canvas.getByRole('button', { name: '更早的', hidden: true }).click();
  await waitFor(() => expect(words()).toBe('read · read · read · read'), LONG);
  await frames();
  await waitFor(() => expect(Math.abs(offset() - before)).toBeLessThanOrEqual(2));
  // Block 1 arrived, block 2 was completed, and the other 23 blocks just moved down the array.
  expect(redraws('ThreadPiece').filter((key) => key.startsWith('b'))).toEqual(['b1', 'b2']);
});
