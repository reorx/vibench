import { composeStory } from '@storybook/react-vite';
import { expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import meta from '@/pages/CoordinatorPages.stories.tsx';
import { server } from '@/storybook/runtime.ts';
import { appStart } from '@/storybook/coordinator/home-demo.ts';
import { coordinatorWorld, LONG_ID, longCoordinator } from '@/storybook/scenes/coordinators.ts';

// The Coordinator work page in a narrow desktop window: a column is as wide as the page gives it,
// whatever one unbroken line inside asks for, so what the user has to press is not under the column
// beside it. Pressability is asked of the page by what is hit at the button's own place, before any
// click: a click from the test would first scroll a clipping column and hide the fault.

/** The long Coordinator with its Router stopped on the last block, the error one long line. */
function stoppedWorld() {
  const record = longCoordinator();
  const { work } = record.demo;
  record.demo.work = {
    ...work,
    router: {
      ...work.router,
      state: 'stopped',
      reason: {
        code: 'session_failed',
        entry: 119,
        error: 'Claude Code process terminated by signal SIGKILL',
        final: true,
      },
    },
    entries: work.entries.slice(0, -1),
    blocks: work.blocks.map((block) => (block.n === 60 ? { ...block, state: 'processing' as const } : block)),
  };
  return coordinatorWorld({ coordinators: [record] });
}

const Stopped = composeStory({ parameters: { url: paths.coordinator(LONG_ID), world: stoppedWorld() } }, meta);

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const LONG = { timeout: 4000 };

const element = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const thread = () => element('main[aria-label="Thread"] .scroll');
const session = () => element('aside[aria-label="Workers"] .session-scroll');

/** At the narrowest widths the window scrolls the sidebar away, and the sheet its columns. */
function scrollSideways(to: 'start' | 'end') {
  const window = element('.mn');
  window.scrollLeft = window.scrollWidth;
  const sheet = element('.mn-sheet .overflow-x-auto');
  sheet.scrollLeft = to === 'end' ? sheet.scrollWidth : 0;
}

/** Both ends and the middle of the element are the element: nothing lies over it, nothing cuts it off. */
function pressable(target: HTMLElement): boolean {
  const { left, right, top, height, width } = target.getBoundingClientRect();
  return (
    width > 0 &&
    [left + 2, left + width / 2, right - 2].every((x) =>
      target.contains(document.elementFromPoint(x, top + height / 2)),
    )
  );
}

test('窄桌面：Router 停下时的重试、输入框和 End 确认都点得到，Workers 展开时和 Thread 各自滚动', async () => {
  await page.viewport(1440, 900);
  await Stopped.run();
  const canvas = within(document.body);
  const main = await canvas.findByRole('main', { name: 'Thread' }, LONG);
  const left = canvas.getByRole('complementary', { name: 'Coordinator 的 component' });
  const workers = canvas.getByRole('complementary', { name: 'Workers' });
  const bar = await within(main).findByRole('status', { name: 'Coordinator 的状态' }, LONG);
  const retry = within(bar).getByRole('button', { name: '重试' });
  const switchRetry = within(bar).getByRole('button', { name: '换一条会话再试' });
  const input = within(main).getByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' });
  await userEvent.fill(input, 'CLI 也要能搜  ');

  const sideways = element('.mn-sheet .overflow-x-auto');
  const wrong: string[] = [];
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
    [1024, 768],
    [768, 800],
  ] as const) {
    await page.viewport(width, height);
    main.scrollLeft = 0;
    scrollSideways('start');
    await frames();
    const at = `${width}×${height}`;
    if (!pressable(retry)) wrong.push(`${at} 重试`);
    if (!pressable(switchRetry)) wrong.push(`${at} 换一条会话再试`);
    if (!pressable(input)) wrong.push(`${at} 输入框`);
    if (main.scrollWidth > main.clientWidth) wrong.push(`${at} 中栏内容比中栏宽`);
    // A rail, and as wide as it was left until that is more than the Thread can spare.
    const wide = { 1440: 440, 1280: 440, 1024: 320, 768: 320 }[width];
    if (left.getBoundingClientRect().width !== 52 || workers.getBoundingClientRect().width !== wide)
      wrong.push(`${at} 两侧栏宽`);

    // Opened from script: how the menu is reached is not what is measured. The confirmation focuses its
    // End button, and a button cut off by the column would have the browser scroll the column to it.
    within(main)
      .getByRole('button', { name: /很长的一条/ })
      .click();
    (await canvas.findByRole('button', { name: 'End' })).click();
    const confirm = await canvas.findByRole('dialog', { name: 'End 这个 Coordinator' });
    await frames();
    if (main.scrollLeft !== 0) wrong.push(`${at} End 确认把中栏滚走`);
    if (!pressable(within(confirm).getByRole('button', { name: 'End' }))) wrong.push(`${at} End 确认`);
    canvas.getByRole('button', { name: '关掉菜单' }).click();
    await waitFor(() => expect(canvas.queryByRole('dialog')).toBeNull());
  }
  expect(wrong).toEqual([]);
  expect((input as HTMLTextAreaElement).value).toBe('CLI 也要能搜  ');

  // At the narrowest desktop width the page keeps the columns' widths and scrolls sideways to the third.
  expect(sideways.scrollWidth).toBeGreaterThan(sideways.clientWidth);
  await userEvent.click(retry);
  await waitFor(() => expect(server.coordinatorWrites).toEqual([{ call: 'retry', id: LONG_ID }]), LONG);
  await waitFor(() => expect(within(main).queryByRole('status', { name: 'Coordinator 的状态' })).toBeNull(), LONG);

  await page.viewport(1024, 768);
  sideways.scrollLeft = 0;
  await userEvent.click(input);
  await userEvent.keyboard('{Enter}');
  await waitFor(
    () => expect(server.coordinatorWrites.at(-1)).toEqual({ call: 'send', id: LONG_ID, text: 'CLI 也要能搜  ' }),
    LONG,
  );
  await userEvent.click(within(workers).getByRole('button', { name: /long/ }));
  await canvas.findByText('第 30 个任务做完了。', undefined, LONG);

  // Near the top the session reads what is older by itself and keeps its place: read all of it first.
  for (let i = 0; i < 50 && !canvas.queryByText('第 1 个任务'); i += 1) {
    session().scrollTop = 0;
    await frames();
  }
  expect(canvas.getByText('第 1 个任务')).toBeTruthy();
  session().scrollTop = session().scrollHeight;

  // Each of the two scrolls by itself.
  for (const [moved, still] of [
    [thread, session],
    [session, thread],
  ] as const) {
    await frames();
    expect(moved().scrollHeight).toBeGreaterThan(moved().clientHeight);
    const kept = still().scrollTop;
    moved().scrollTop = 0;
    await frames();
    expect(moved().scrollTop).toBe(0);
    expect(still().scrollTop).toBe(kept);
  }
});

/** c-search while the user talks with search-api as it works: both the hand-back and the interrupt are offered. */
function talkingWorld() {
  const coordinators = appStart().coordinators.map((record) => {
    if (record.id !== 'c-search') return record;
    const work = record.demo.work;
    const workers = work.workers.map((held) =>
      held.name === 'search-api'
        ? { ...held, takeover: { since: held.sessions[0]!.startedAt, talked: true }, interruptible: true }
        : held,
    );
    return { ...record, script: 'none' as const, demo: { ...record.demo, work: { ...work, workers } } };
  });
  return coordinatorWorld({ coordinators });
}

const Talking = composeStory(
  { parameters: { url: `${paths.coordinator('c-search')}?worker=search-api`, world: talkingWorld() } },
  meta,
);

test('窄桌面：Worker 会话里的「交回」「打断」「添加附件」和输入框都点得到', async () => {
  await page.viewport(1440, 900);
  await Talking.run();
  const workers = await within(document.body).findByRole('complementary', { name: 'Workers' }, LONG);
  const column = within(workers);
  const handBack = await column.findByRole('button', { name: '交回' }, LONG);
  const stop = column.getByRole('button', { name: '打断' });
  const attach = column.getByRole('button', { name: '添加附件' });
  const input = column.getByRole('textbox', { name: '对 search-api 说' });
  const wrong: string[] = [];
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
    [1024, 768],
    [768, 800],
  ] as const) {
    await page.viewport(width, height);
    // The Workers column is the third: at the narrowest width the page is scrolled sideways to it.
    scrollSideways('end');
    await frames();
    const at = `${width}×${height}`;
    if (!pressable(handBack)) wrong.push(`${at} 交回`);
    if (!pressable(stop)) wrong.push(`${at} 打断`);
    if (!pressable(attach)) wrong.push(`${at} 添加附件`);
    if (!pressable(input)) wrong.push(`${at} 输入框`);
  }
  expect(wrong).toEqual([]);
  await userEvent.click(stop);
  await waitFor(
    () => expect(server.coordinatorWrites).toEqual([{ call: 'interrupt', id: 'c-search', name: 'search-api' }]),
    LONG,
  );
});

test('窄桌面：「搜索消息」点得开，列表整个在窗口里', async () => {
  await page.viewport(1024, 700);
  await Stopped.run();
  const button = await within(document.body).findByRole('button', { name: '搜索消息' }, LONG);
  await userEvent.click(button);
  await within(document.body).findByRole('searchbox', { name: '搜索消息' }, LONG);
  await frames();
  const { left, right, top, bottom } = element('.find-pop').getBoundingClientRect();
  expect(left).toBeGreaterThanOrEqual(0);
  expect(right).toBeLessThanOrEqual(1024);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(bottom).toBeLessThanOrEqual(700);
});
