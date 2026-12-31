import { composeStory } from '@storybook/react-vite';
import { expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import meta from '@/pages/CoordinatorQuestions.stories.tsx';
import { server } from '@/storybook/runtime.ts';
import { ASKING_ID, askingCoordinator } from '@/storybook/scenes/coordinator-questions.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';

// Questions in a narrow or short desktop window, with the keyboard: the bar above the input adds to a
// bottom that also holds the Router's retry, and all of it has to stay pressable, as do the panel's
// buttons over it, with some of the Thread left to read. Pressability is asked of the page by what is
// hit at the control's own place.

/** Questions waiting and the Router stopped on the last block: the fullest the bottom gets. */
function stoppedWorld() {
  const record = askingCoordinator();
  const { work } = record.demo;
  record.demo.work = {
    ...work,
    router: {
      ...work.router,
      state: 'stopped',
      reason: { code: 'session_failed', entry: 90, error: 'Claude Code process terminated by signal SIGKILL', final: true },
    },
    blocks: work.blocks.map((block) => (block.n === 45 ? { ...block, state: 'processing' as const } : block)),
  };
  return coordinatorWorld({ coordinators: [record] });
}

const Stopped = composeStory({ parameters: { url: paths.coordinator(ASKING_ID), world: stoppedWorld(), rails: ['workers'] } }, meta);

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const LONG = { timeout: 4000 };

function pressable(target: HTMLElement): boolean {
  const { left, right, top, height, width } = target.getBoundingClientRect();
  return (
    width > 0 &&
    [left + 2, left + width / 2, right - 2].every((x) =>
      target.contains(document.elementFromPoint(x, top + height / 2)),
    )
  );
}

test('窄和矮的桌面窗口：重试、「等你回答」、输入框和面板的按钮都点得到，Thread 还看得见；全程能用键盘答', async () => {
  await page.viewport(1440, 900);
  await Stopped.run();
  const canvas = within(document.body);
  const main = await canvas.findByRole('main', { name: 'Thread' }, LONG);
  const bar = await within(main).findByRole('group', { name: '等你回答' }, LONG);
  const sideways = document.querySelector<HTMLElement>('.mn-sheet .overflow-x-auto')!;
  const ground = document.querySelector<HTMLElement>('.mn')!;
  const input = within(main).getByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' });
  const scroll = main.querySelector<HTMLElement>('.scroll')!;

  const wrong: string[] = [];
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
    [1024, 768],
    [768, 800],
    [1024, 560],
  ] as const) {
    await page.viewport(width, height);
    main.scrollLeft = 0;
    sideways.scrollLeft = 0;
    // At the narrowest widths the window scrolls the sidebar away.
    ground.scrollLeft = ground.scrollWidth;
    await frames();
    const at = `${width}×${height}`;
    const rows = within(bar).getAllByRole('button');
    const retry = within(main).getByRole('button', { name: '重试' });
    if (!pressable(retry)) wrong.push(`${at} 重试`);
    if (!pressable(input)) wrong.push(`${at} 输入框`);
    rows.forEach((row, index) => {
      if (!pressable(row)) wrong.push(`${at} 条的第 ${index + 1} 行`);
    });
    if (scroll.clientHeight < 150) wrong.push(`${at} Thread 只剩 ${scroll.clientHeight}`);

    rows[0]!.click();
    const panel = await within(main).findByRole('region', { name: '回答问题' }, LONG);
    await frames();
    const close = within(panel).getByRole('button', { name: '收起' });
    const review = within(panel).getByRole('button', { name: '核对答案' });
    const options = within(within(panel).getByRole('group', { name: '选项' })).getAllByRole('button');
    if (!pressable(close)) wrong.push(`${at} 面板的收起`);
    if (!pressable(review)) wrong.push(`${at} 面板的核对`);
    options[0]!.scrollIntoView({ block: 'nearest' });
    if (!pressable(options[0]!)) wrong.push(`${at} 面板里的第一个选项`);
    rows.forEach((row, index) => {
      if (!pressable(row)) wrong.push(`${at} 面板打开时条的第 ${index + 1} 行`);
    });
    // What the panel leaves uncovered of the Thread.
    const left = panel.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    if (left < 60) wrong.push(`${at} 面板上面的 Thread 只剩 ${Math.round(left)}`);
    if (panel.scrollWidth > panel.clientWidth) wrong.push(`${at} 面板里的内容比面板宽`);
    if (main.scrollWidth > main.clientWidth) wrong.push(`${at} 中栏内容比中栏宽`);
    within(panel).getByRole('button', { name: '最大化' }).click();
    await frames();
    if (!pressable(review)) wrong.push(`${at} 最大化面板的核对`);
    if (!pressable(close)) wrong.push(`${at} 最大化面板的收起`);
    close.click();
    await frames();
    if (main.scrollLeft !== 0 || sideways.scrollLeft !== 0) wrong.push(`${at} 打开面板把页面横着滚走`);
  }
  expect(wrong).toEqual([]);

  // A stopped Router blocks the shortcut as well as the button.
  await page.viewport(1024, 768);
  sideways.scrollLeft = 0;
  within(bar).getAllByRole('button')[0]!.focus();
  await userEvent.keyboard('{Enter}');
  const panel = await within(main).findByRole('region', { name: '回答问题' }, LONG);
  const question = await within(panel).findByRole('region', { name: 'Question Q1' }, LONG);
  await waitFor(() => expect(question).toHaveFocus(), LONG);
  // WebKit can skip buttons during Tab navigation. The same letter shortcut works on both engines.
  await userEvent.keyboard('b');
  expect(within(panel).getByRole('button', { name: '改答 Q1' }).textContent).toContain('B：分词扩展');
  expect(within(panel).getByRole('button', { name: '提交' })).toBeDisabled();
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
  expect(server.coordinatorWrites).toEqual([]);
});
