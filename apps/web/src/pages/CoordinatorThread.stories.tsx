import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import type { CoordinatorPreference } from '@/lib/api/types.ts';
import {
  idle,
  routerCall,
  routerReply,
  systemEvent,
  worker,
  workerMessage,
  workerReply,
  workerTaskOp,
  workerWrite,
} from '@/storybook/coordinator/build.ts';
import { ISSUES_ID, issuesWorld } from '@/storybook/scenes/coordinator-issues.ts';
import { CoordinatorsPage } from './CoordinatorsPage.tsx';

const backend = 'backend-wiring-exec';
const reviewer = 'coordinator-config-integration-merge-verify';
const branch = 'coordinator-config-integration';

function threadWorld() {
  const world = issuesWorld();
  const { work, now } = world.coordinators![0]!.demo;
  const at = now.toISOString();
  const session = { id: 'as_' + reviewer, n: 1, who: reviewer };
  const git = { branch, head: '32afa1ecab', headChanged: true, dirty: 1 };
  const task = { task: 'T3', inBatch: 1 };
  const message = workerMessage(5, at, session, 1, '正在复核合并结果。');
  work.workers = [worker(backend, idle(at)), worker(reviewer, idle(at))];
  work.entries = [
    workerReply(1, at, backend, '已接入配置', { ...task, git }),
    workerReply(2, at, backend, '已合并', { ...task, git: { ...git, branch: 'master', dirty: 0 } }),
    workerReply(3, at, backend, '已更新测试', { ...task, git: { ...git, headChanged: false } }),
    workerReply(4, at, backend, '检查通过', task),
    { ...message, placement: { ...message.placement, inBatch: 1 } },
    { ...workerTaskOp(6, at, reviewer, 'create_task', ['T4']), session, turn: 1 },
    {
      ...workerWrite(7, at, reviewer, 'comment_issue', { issue: 123, text: '已复核' }, 'ok', ['#123']),
      session,
      turn: 1,
    },
    { ...workerReply(8, at, reviewer, '复核完成', { task: 'T4', inBatch: 1, git }), session, turn: 1 },
    routerReply(9, at, 1, '合并结果已复核。'),
  ];
  return world;
}

/** One restart: three Workers back (one lost background tasks), one not; a Worker that failed by itself later. */
function restartWorld() {
  const world = issuesWorld();
  const { work, now } = world.coordinators![0]!.demo;
  const at = (second: number) => new Date(now.getTime() - 600_000 + second * 1000).toISOString();
  const gone = (seq: number, second: number, name: string, reason: 'lost' | 'failed') =>
    systemEvent(
      seq,
      at(second),
      {
        event: 'ended',
        reason,
        error: null,
        failed: [],
        handed: [],
        resendHanded: false,
        returnsOnMessage: reason === 'failed',
        workerSession: `as_${name}`,
      },
      1,
      [name],
    );
  const back = (seq: number, second: number, name: string, lostTasks: number) =>
    systemEvent(seq, at(second), { event: 'recovered', lostTasks, workerSession: `as_${name}` }, 1, [name]);
  work.workers = [backend, reviewer, 'guide', 'search-web'].map((name) => worker(name, idle(at(0))));
  work.entries = [
    gone(1, 0, backend, 'lost'),
    gone(2, 0, 'guide', 'lost'),
    back(3, 11, backend, 0),
    back(4, 12, reviewer, 2),
    back(5, 13, 'search-web', 0),
    gone(6, 300, 'search-web', 'failed'),
    routerReply(7, at(310), 1, '三个已经恢复，guide 还没回来。'),
  ];
  return world;
}

/** The Router opens guide, leaving model and effort to the role; its reply names guide and an archived Worker as code. */
function namesWorld() {
  const world = issuesWorld();
  const { work, now } = world.coordinators![0]!.demo;
  const at = now.toISOString();
  const contextUsage = { usedTokens: 184_000, windowTokens: 1_000_000, percent: 18.4, at };
  work.workers = [
    worker('guide', idle(at), { role: 'ui-develop', contextUsage }),
    worker('old-search', null, { status: 'archived', agent: 'codex', model: 'gpt-6.3-astra', effort: 'medium' }),
  ];
  work.entries = [
    workerReply(1, at, 'old-search', '搜索做完了', { inBatch: 1 }),
    routerCall(2, at, 1, 'open_worker', { name: 'guide', role: 'ui-develop', message: '改 Thread' }, ['guide']),
    routerReply(3, at, 1, '`guide` 接着 `old-search` 做，先跑 `pnpm test`。'),
  ];
  return world;
}

const meta = {
  title: 'Coordinator/Thread',
  id: 'coordinator-thread',
  component: CoordinatorsPage,
  parameters: { url: paths.coordinator(ISSUES_ID), world: threadWorld() },
} satisfies Meta<typeof CoordinatorsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const checkRows: Story['play'] = async ({ canvasElement }) => {
  const thread = await within(canvasElement).findByRole('main', { name: 'Thread' }, { timeout: 4000 });
  await within(thread).findByRole('button', { name: /#123 留了评论/ }, { timeout: 4000 });
  const rows = thread.querySelectorAll('.th-row');
  expect(rows).toHaveLength(8);
  for (const row of rows) {
    const who = row.querySelector('.who')!;
    const name = who.getBoundingClientRect();
    const git = row.querySelector('.git')?.getBoundingClientRect();
    if (git) {
      expect(name.right <= git.left || name.bottom <= git.top).toBe(true);
      if (row.clientWidth < 550) expect(git.left).toBe(name.left);
      if (row.clientWidth > 600) expect(git.top).toBe(name.top);
    }
    for (const part of row.querySelectorAll('.who, .tid, .t, .git, .git > *, .end, .tm')) {
      expect(part.getBoundingClientRect().right).toBeLessThanOrEqual(row.getBoundingClientRect().right);
    }
    for (const part of row.querySelectorAll('.commit, .dirty')) {
      expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth);
    }
    if (who.textContent === backend) expect(who.scrollWidth).toBeLessThanOrEqual(who.clientWidth);
  }
  expect(thread.querySelectorAll('.commit')).toHaveLength(3);
  expect([...thread.querySelectorAll('.branch')].filter((each) => each.textContent === branch)).toHaveLength(2);
  expect(thread.querySelectorAll('.dirty')).toHaveLength(3);
  const hint = within(thread).getByText('回合中发出，当时仍在工作');
  expect(hint.clientHeight).toBeLessThanOrEqual(parseFloat(getComputedStyle(hint).lineHeight));
};

export const Phone: Story = {
  name: '手机交回行',
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: checkRows,
};

export const Desktop: Story = {
  name: '桌面交回行',
  globals: { viewport: { value: 'wide', isRotated: false } },
  play: checkRows,
};

const checkRestart: Story['play'] = async ({ canvasElement }) => {
  const thread = await within(canvasElement).findByRole('main', { name: 'Thread' }, { timeout: 4000 });
  await within(thread).findByText(/3 个 Worker 的进程停过/, {}, { timeout: 4000 });
  const lines = [...thread.querySelectorAll<HTMLElement>('.th-row .t')];
  expect(lines.map((each) => each.textContent)).toEqual([
    `3 个 Worker 的进程停过，已恢复：${backend}、${reviewer}（丢了 2 个后台任务）、search-web；guide 的进程停了`,
    'search-web 的进程停了',
  ]);
  const line = lines[0]!;
  expect(line.closest('[data-holds]')).toHaveAttribute('data-holds', '1 2 3 4 5');
  // Every name is there to read: the line wraps and stays in its column.
  expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth);
  expect(line.getBoundingClientRect().right).toBeLessThanOrEqual(thread.getBoundingClientRect().right);
};

export const RestartDesktop: Story = {
  name: '桌面重启合成一条',
  globals: { viewport: { value: 'wide', isRotated: false } },
  parameters: { world: restartWorld() },
  play: checkRestart,
};

/** Under the element, their left edges in line, its words in view. */
const under = (tip: HTMLElement, element: HTMLElement) => {
  const [box, from] = [tip.getBoundingClientRect(), element.getBoundingClientRect()];
  expect(tip.clientWidth).toBeGreaterThan(80);
  expect(tip.scrollHeight).toBeLessThanOrEqual(tip.clientHeight);
  expect(box.top).toBeGreaterThanOrEqual(from.bottom);
  expect(Math.abs(box.left - from.left)).toBeLessThanOrEqual(1);
};

export const Names: Story = {
  name: '悬停在 Worker 名字上看 model、effort 和 Context，创建行也写',
  globals: { viewport: { value: 'wide', isRotated: false } },
  parameters: { world: namesWorld() },
  play: async ({ canvasElement }) => {
    const body = within(document.body);
    const thread = await within(canvasElement).findByRole('main', { name: 'Thread' }, { timeout: 4000 });
    const made = await within(thread).findByRole('button', { name: /^创建/ }, { timeout: 4000 });
    expect(made).toHaveTextContent('创建 guideui-develop· opus-5-5 · high');
    const tip = async (element: HTMLElement, words: string) => {
      const card = await body.findByRole('dialog', { name: / 的 Worker 信息$/ });
      expect(card).toHaveTextContent(words);
      await waitFor(() => under(card, element));
      expect(card).toHaveAttribute('data-state', 'open');
    };
    const gone = () => waitFor(() => expect(body.queryByRole('dialog', { name: / 的 Worker 信息$/ })).toBeNull());

    // Written as code, they are names all the same; other code stays code.
    const reply = within(thread.querySelector<HTMLElement>('.reply')!);
    expect(reply.getByText('pnpm test').tagName).toBe('CODE');
    const guide = reply.getByRole('button', { name: /guide/ });
    await userEvent.hover(guide);
    await tip(guide, 'guide ui-developopus-5-5 · highContext 18% (1M)');
    await userEvent.unhover(guide);
    await userEvent.keyboard('{Escape}');
    await gone();

    // Not measured: not said.
    const old = reply.getByRole('button', { name: /old-search/ });
    await userEvent.hover(old);
    await tip(old, 'old-searchgpt-6.3-astra · medium');
    expect(body.getByRole('dialog', { name: 'old-search 的 Worker 信息' })).not.toHaveTextContent('Context');
    expect(body.getByRole('button', { name: /已归档，不能直接发/ })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.unhover(old);
    await userEvent.keyboard('{Escape}');
    await gone();

    // The keyboard stops at the row: its name's facts show under the name.
    thread.querySelector<HTMLElement>('.turn-end')!.focus();
    expect(body.queryByRole('dialog', { name: / 的 Worker 信息$/ })).toBeNull();
    // Then the ↩ at its end.
    await userEvent.tab();
    expect(body.getByRole('button', { name: '回复 old-search 的这条消息' })).toHaveFocus();
    await userEvent.tab();
    expect(made).toHaveFocus();
    await tip(made.querySelector<HTMLElement>('.wn')!, 'Context 18% (1M)');
    await userEvent.tab();
    expect(body.getByRole('button', { name: '在输入框中 @guide' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await gone();
    const input = within(thread).getByRole('textbox', { name: /对 Coordinator 说/ });
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveValue('@guide ');

    await userEvent.click(guide);
    await body.findByLabelText('guide 的 session', undefined, { timeout: 4000 });
  },
};

const report = [
  'T125 复核 4f245c1，前批修正在正文已见，请再转作者下列具体项。',
  ...Array.from(
    { length: 8 },
    (_, index) =>
      `${index + 1}. work-page L${120 + index} 只有消息开头的 @ 或 /，选名字只是补入，发送后才直达，候选仅活跃 Worker（lib/coordinator-mention.ts:18–42、ThreadColumn.tsx:1668）。`,
  ),
  '最后一行：glossary.md:46 只定义了提问，建议补一句。',
].join('\n');

/** A Worker's long report mid-turn, then a short one: only the long one is folded. */
function longMessageWorld() {
  const world = issuesWorld();
  const { work, now } = world.coordinators![0]!.demo;
  const at = now.toISOString();
  const session = { id: 'as_' + reviewer, n: 1, who: reviewer };
  const long = workerMessage(1, at, session, 1, report);
  const short = workerMessage(2, at, session, 1, '正在复核合并结果。');
  const medium = workerMessage(3, at, session, 1, '合并结果已复核，'.repeat(15));
  work.workers = [worker(reviewer, idle(at))];
  work.entries = [
    { ...long, placement: { ...long.placement, inBatch: 1 } },
    { ...short, placement: { ...short.placement, inBatch: 1 } },
    { ...medium, placement: { ...medium.placement, inBatch: 1 } },
    routerReply(4, at, 1, '收到。'),
  ];
  return world;
}

const checkLongMessage: Story['play'] = async ({ canvasElement }) => {
  const thread = await within(canvasElement).findByRole('main', { name: 'Thread' }, { timeout: 4000 });
  await within(thread).findByText(/^T125 复核/, {}, { timeout: 4000 });
  const [long, short, medium] = [...thread.querySelectorAll<HTMLElement>('.worker-message')];
  const words = long!.querySelector<HTMLElement>('.full')!;
  const line = parseFloat(getComputedStyle(words).lineHeight);
  // Folded: six lines of it, whatever the width, and the way to the rest under them.
  await waitFor(() => expect(Math.round(words.clientHeight / line)).toBe(6));
  expect(words.scrollHeight).toBeGreaterThan(words.clientHeight);
  const more = within(long!).getByRole('button', { name: '展开全文' });
  expect(more).toHaveAttribute('aria-expanded', 'false');
  // A short one is shown whole, with nothing to press.
  expect(within(short!).queryByRole('button', { name: /展开全文|收起/ })).toBeNull();

  await userEvent.click(more);
  await waitFor(() => expect(words.clientHeight).toBe(words.scrollHeight));
  expect(words.clientHeight / line).toBeGreaterThan(6);
  expect(words).toHaveTextContent('最后一行：glossary.md:46 只定义了提问，建议补一句。');
  const less = within(long!).getByRole('button', { name: '收起' });
  expect(less).toHaveAttribute('aria-expanded', 'true');

  await userEvent.click(less);
  await waitFor(() => expect(Math.round(words.clientHeight / line)).toBe(6));
  expect(within(long!).getByRole('button', { name: '展开全文' })).toBeInTheDocument();

  // Whether it is cut follows the width: narrowed, the same words get the link; widened again, they lose it.
  const box = medium!.querySelector<HTMLElement>('.full')!;
  const link = () => within(medium!).queryByRole('button', { name: '展开全文' });
  box.style.width = '600px';
  await waitFor(() => expect(link()).toBeNull());
  box.style.width = '120px';
  await waitFor(() => expect(link()).not.toBeNull());
  box.style.width = '600px';
  await waitFor(() => expect(link()).toBeNull());
};

export const LongMessageDesktop: Story = {
  name: '桌面上 Worker 的长消息收成六行，点开看全文',
  globals: { viewport: { value: 'wide', isRotated: false } },
  parameters: { world: longMessageWorld() },
  play: checkLongMessage,
};

/** The device lists new models: in a batch with an entry that went out of use, then on its own between blocks. */
function modelsChangedWorld() {
  const world = issuesWorld();
  const { work, now } = world.coordinators![0]!.demo;
  const at = now.toISOString();
  const usable = (text: string, model: string, effort: string | null) => ({
    text,
    choice: { agent: 'claude' as const, model, effort },
    problem: null,
  });
  const gone = { text: 'opus/xhigh', choice: null, problem: 'unsupported_effort' as const };
  const preference = {
    router: { models: [] },
    worker: { models: [usable('sonnet', 'claude-sonnet-5-6', null)] },
    roles: [{ name: 'reviewer', models: [gone, usable('sonnet/high', 'claude-sonnet-5-6', 'high')] }],
  } as unknown as CoordinatorPreference;
  const sonnet = { alias: 'sonnet', from: 'claude-sonnet-5-5', to: 'claude-sonnet-5-6' };
  const opus = { alias: 'opus', from: 'claude-opus-5-5', to: 'claude-opus-5-6' };
  const skipped = [{ text: gone.text, problem: gone.problem, model: 'claude-opus-5-6', usedBy: ['reviewer'] }];
  work.workers = [worker(backend, idle(at))];
  work.entries = [
    workerReply(1, at, backend, '已接入配置', { task: 'T3', inBatch: 1 }),
    {
      ...systemEvent(2, at, { event: 'models_changed', moved: [opus, sonnet], skipped, preference }, 1),
      expects: 'info',
    },
    routerReply(3, at, 1, '收到。reviewer 之后改用 `sonnet/high`。'),
    { ...systemEvent(4, at, { event: 'models_changed', moved: [opus], skipped: [], preference }), expects: 'info' },
  ];
  return world;
}

export const ModelsChanged: Story = {
  name: '模型目录变了：每个别名一行，顺延的写清换成哪一项',
  parameters: { world: modelsChangedWorld() },
  play: async ({ canvasElement }) => {
    const thread = within(await within(canvasElement).findByRole('main', { name: 'Thread' }, { timeout: 4000 }));
    const lines = await thread.findAllByText(
      (_, element) => element?.className === 'line' && /^opus 的指向从/.test(element.textContent ?? ''),
      {},
      { timeout: 4000 },
    );
    await expect(lines).toHaveLength(2);
    await expect(lines[0]).toHaveTextContent('opus 的指向从 claude-opus-5-5 更新到了 claude-opus-5-6');
    await expect(lines[0]!.parentElement!.lastElementChild).toHaveTextContent(
      'reviewer 用的 opus/xhigh 用不了了：claude-opus-5-6 不支持 xhigh。现在用下一项 sonnet/high（claude-sonnet-5-6 · high）',
    );
    for (const link of thread.getAllByRole('link', { name: '模型页面' })) {
      await expect(link).toHaveAttribute('href', paths.models());
    }
  },
};
