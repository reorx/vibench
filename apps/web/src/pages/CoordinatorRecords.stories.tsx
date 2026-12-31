import { server } from '@/storybook/runtime.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import {
  artifact,
  flag,
  idle,
  question,
  routerReply,
  systemEvent,
  task,
  userSays,
  worker,
  workerReply,
  workerSubmit,
} from '@/storybook/coordinator/build.ts';
import { storyRouter } from '@/storybook/route.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { alerting, QUOTA_RULE } from '@/storybook/scenes/quota-alerts.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

const LOADED = Date.now();

function recordsWorld() {
  const world = coordinatorWorld();
  const { work } = world.coordinators!.find((row) => row.id === 'c-search')!.demo;
  const at = '2026-12-03T07:16:00.000Z';
  work.tasks = work.tasks.map((task) =>
    task.n === 3
      ? {
          ...task,
          dependsOn: [2],
          content:
            '按相关度排序，分数相同的结果按最近更新时间排序。\n\n**完成标准**\n- `GET /api/search` 返回排好序的结果\n- 空关键词返回空列表',
        }
      : task,
  );
  work.flags = [
    {
      ...work.flags[0]!,
      state:
        '等待确认编译选项，**先不要升级 node**。你在终端里运行：\n\n1. `node -p process.versions.sqlite`，看 SQLite 的版本\n2. 把输出原样发回来\n\n已经核对过：\n1）Server 用的是 Bun 自带的 SQLite\n2）测试机上的版本是 3.46',
      links: ['T3'],
      blocking: true,
    },
    flag(2, '测试库缺少样本', { status: 'closed', state: '已补齐样本' }),
  ];
  work.questions = [
    question(1, '是否沿用 SQLite？', { status: 'answered', answer: { option: '是', text: '避免额外部署服务。' } }),
    question(2, '是否需要独立搜索服务？', { status: 'skipped' }),
  ];
  work.decisions = [{ ...work.decisions[0]!, links: ['Q1', 'Q2'] }];
  work.entries = [
    ...work.entries,
    userSays(13, at, 'F1 会影响搜索吗？', 3),
    routerReply(14, at, 3, '按 D1 选用的分词器需要 SQLite 支持。F1 还在核对，T3 暂时受阻。F2 已解决。'),
  ];
  work.blocks = [...work.blocks, { n: 3, state: 'done' }];
  return world;
}

const meta = {
  title: 'Coordinator/记录详情',
  id: 'coordinator-records',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator('c-search'), world: recordsWorld(), rails: ['components'] },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const page = () => within(document.body);
const dialog = (name: string) => page().findByRole('dialog', { name });
const dismissed = () => waitFor(() => expect(page().queryByRole('dialog')).toBeNull());

export const Browse: Story = { tags: ['!test'], name: '查看三类记录和关联问题' };

function approvalWorld() {
  const world = coordinatorWorld();
  const { work } = world.coordinators!.find((row) => row.id === 'c-search')!.demo;
  const at = '2026-12-03T07:16:00.000Z';
  const proof = artifact(1, '搜索结果核对记录', {
    name: 'search.md',
    mime: 'text/markdown',
    worker: 'check',
    entry: 2,
    turnEndEntry: 3,
  });
  world.coordinatorTexts = { [proof.fileId]: '# 搜索结果核对记录\n核对了 30 个查询，排序与预期一致。' };
  work.status = { goal: '让搜索结果按相关度排序', summary: null, next: null, updatedAt: at };
  work.flags = [];
  work.questions = [];
  work.decisions = [];
  work.workers = [
    worker('search-api', idle(at)),
    worker('check', idle(at), { role: 'verify', independentCheck: true }),
  ];
  work.artifacts = [proof];
  work.tasks = [
    task(1, '按相关度排列结果', {
      status: 'done',
      workers: ['search-api', 'check'],
      approvalEntry: 3,
      approval: { kind: 'independent', by: 'check', staleSince: 4 },
      evidence: ['A1-1'],
    }),
    task(2, '分数相同时按时间排序', {
      status: 'done',
      approvalEntry: 4,
      approval: { kind: 'self', by: 'search-api', staleSince: null },
    }),
    task(3, '确定搜索范围', {
      status: 'done',
      approvalEntry: 1,
      approval: { kind: 'user', by: null, staleSince: null },
    }),
  ];
  const checked = workerReply(3, at, 'check', '核对了 30 个查询，排序与预期一致。', { inBatch: 1 });
  work.entries = [
    userSays(1, at, '搜索范围就按这版来。', 1),
    workerSubmit(2, at, 'check', ['A1-1']),
    {
      ...checked,
      content: { ...checked.content, artifacts: [{ id: 'A1-1', title: proof.title, path: proof.path }] },
    } as typeof checked,
    workerReply(4, at, 'search-api', '补了相同分数时的排序，测试通过。', { inBatch: 1 }),
    routerReply(5, at, 1, '搜索排序已经更新。'),
  ];
  work.blocks = [{ n: 1, state: 'done' }];
  return world;
}

async function finishedTasks() {
  const tasks = within(await page().findByRole('region', { name: 'Tasks' }));
  await userEvent.click(tasks.getByRole('button', { name: /已完成 3/ }));
  return tasks;
}

export const Approval: Story = {
  name: '已完成的 Task 展示认可来源、证据和后续改动',
  parameters: { world: approvalWorld() },
  play: async () => {
    const tasks = await finishedTasks();
    await userEvent.click(tasks.getByRole('button', { name: /你认可的/ }));
    expect(await dialog('Task T3')).not.toHaveTextContent('没有留证据');
    await userEvent.keyboard('{Escape}');
    await dismissed();
    expect(tasks.getByRole('button', { name: /实现者自己验的/ })).toHaveTextContent('search-api');
    await userEvent.click(tasks.getByRole('button', { name: /独立验证/ }));
    const detail = await dialog('Task T1');
    expect(detail).toHaveTextContent('独立验证 · check');
    await userEvent.click(within(detail).getByRole('button', { name: /认可之后又有改动/ }));
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-anchor', '4'));
    await userEvent.click(tasks.getByRole('button', { name: /独立验证/ }));
    await userEvent.click(within(await dialog('Task T1')).getByRole('button', { name: /A1-1/ }));
    const viewer = await page().findByRole('dialog', { description: '正在看 A1-1，搜索结果核对记录' });
    await userEvent.click(within(viewer).getByRole('button', { name: 'check' }));
    await dismissed();
  },
};

export const PhoneApproval: Story = {
  name: '手机从 Task 打开证据，返回详情，再定位到认可后的回合',
  globals: { viewport: { value: 'phone', isRotated: false } },
  parameters: { world: approvalWorld() },
  play: async () => {
    await userEvent.click(await page().findByRole('button', { name: '查看全局' }));
    const tasks = await finishedTasks();
    await userEvent.click(tasks.getByRole('button', { name: /独立验证/ }));
    const detail = within(await dialog('Task T1'));
    await userEvent.click(detail.getByRole('button', { name: /A1-1/ }));
    await waitFor(() => expect(document.querySelector('[data-viewer-head]')).toHaveTextContent('搜索结果核对记录'));
    await storyRouter.current!.navigate(-1);
    await userEvent.click(within(await dialog('Task T1')).getByRole('button', { name: /认可之后又有改动/ }));
    await page().findByRole('button', { name: '查看全局' });
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-anchor', '4'));
  },
};

/** Both longer than the dialog, one more than the other. Q3 waits for the user. */
function statusWorld() {
  const world = recordsWorld();
  const { work } = world.coordinators!.find((row) => row.id === 'c-search')!.demo;
  const lines = (count: number, words: string) => Array.from({ length: count }, (_, i) => `- ${words}，第 ${i + 1} 项`);
  work.questions = [...work.questions, question(3, '搜索要不要包括评论？')];
  work.status = {
    ...work.status,
    summary: [work.status.summary, ...lines(40, '查询和排序都核对过')].join('\n'),
    next: [work.status.next, ...lines(60, '以后再看的小事'), '- 等 T3 交了，由 search-api 接着做；先回答 Q3'].join('\n'),
  };
  return world;
}

const TOP = '目标和进展，看全文';
const BOTTOM = '下一步，看全文';
const statusBlock = async (name: string) =>
  within(await page().findByRole('region', { name: 'Status' })).getByRole('button', { name });
const tab = (name: string) => within(page().getByRole('dialog', { name: 'Status' })).getByRole('tab', { name });
const panel = () => within(page().getByRole('dialog', { name: 'Status' })).getByRole('tabpanel');

export const StatusList: Story = {
  name: '左栏的 Status 分两块、三段标题，长了截短；点哪一块，弹窗停在哪个 Tab',
  play: async () => {
    const status = await page().findByRole('region', { name: 'Status' });
    expect([...status.querySelectorAll('.lbl')].map((each) => each.textContent)).toEqual(['目标', '进展', '下一步']);
    const [summary, next] = status.querySelectorAll<HTMLElement>('.st-md');
    expect(within(summary!).getAllByRole('listitem').length).toBeGreaterThan(3);
    for (const cut of [summary!, next!]) {
      expect(cut.scrollHeight).toBeGreaterThan(cut.clientHeight);
      expect(cut.clientHeight).toBeLessThan(5 * parseFloat(getComputedStyle(cut).lineHeight));
    }
    // A number is still its own, under the mouse; the keyboard goes from block to block, past those cut off.
    const ref = within(summary!).getByRole('button', { name: '查看 D1' });
    expect(getComputedStyle(ref).textDecorationLine).toBe('none');
    expect(within(status).getAllByRole('button').filter((each) => each.tabIndex === 0)).toHaveLength(3);
    const thread = within(page().getByRole('main', { name: 'Thread' }));
    expect(getComputedStyle(thread.getByRole('button', { name: '查看 F2' })).textDecorationLine).toBe('underline');
    await userEvent.hover(ref);
    expect(await page().findByRole('tooltip')).toHaveTextContent('D1');
    await userEvent.click(ref);
    expect(within(await dialog('Decision D1')).queryByRole('button', { name: /Status/ })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await dismissed();

    await userEvent.click(await statusBlock(TOP));
    const shown = await dialog('Status');
    expect(shown).toHaveTextContent('更新');
    expect(tab('进展')).toHaveAttribute('aria-selected', 'true');
    expect(within(panel()).getByText(/索引和迁移已交/)).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await dismissed();
    await waitFor(async () => expect(await statusBlock(TOP)).toHaveFocus());

    await userEvent.keyboard('{Tab}{Enter}');
    await dialog('Status');
    expect(tab('下一步')).toHaveAttribute('aria-selected', 'true');
    expect(within(panel()).getByText(/命令行接上搜索接口/)).toBeVisible();
    await userEvent.click(page().getByRole('button', { name: '关闭详情' }));
    await dismissed();
    await waitFor(async () => expect(await statusBlock(BOTTOM)).toHaveFocus());
  },
};

export const StatusTabs: Story = {
  name: 'Status 弹窗换 Tab 时大小不变，各自记得滚到哪里；点开 T3 能退回原处',
  parameters: { world: statusWorld() },
  play: async () => {
    await userEvent.click(await statusBlock(BOTTOM));
    const box = (element: Element) => JSON.stringify(element.getBoundingClientRect());
    const before = [box(await dialog('Status')), box(tab('进展')), box(tab('下一步'))];
    panel().scrollTop = 300;
    await userEvent.click(tab('进展'));
    expect(panel().scrollTop).toBe(0);
    expect([box(await dialog('Status')), box(tab('进展')), box(tab('下一步'))]).toEqual(before);
    panel().scrollTop = 120;
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(tab('下一步')).toHaveAttribute('aria-selected', 'true'));
    expect(panel().scrollTop).toBe(300);

    panel().scrollTop = panel().scrollHeight;
    const end = panel().scrollTop;
    await userEvent.click(within(panel()).getAllByRole('button', { name: '查看 T3' }).at(-1)!);
    await userEvent.click(within(await dialog('Task T3')).getByRole('button', { name: /^T2 / }));
    await userEvent.click(within(await dialog('Task T2')).getByRole('button', { name: '返回 Status' }));
    await dialog('Status');
    expect(tab('下一步')).toHaveAttribute('aria-selected', 'true');
    expect(panel().scrollTop).toBe(end);
    await userEvent.click(tab('进展'));
    expect(panel().scrollTop).toBe(120);
    await userEvent.keyboard('{Escape}');
    await dismissed();
    await waitFor(async () => expect(await statusBlock(BOTTOM)).toHaveFocus());

    await userEvent.click(await statusBlock(BOTTOM));
    await userEvent.click(within(panel()).getAllByRole('button', { name: /search-api/ })[0]!);
    await dismissed();
    await waitFor(() => expect(storyRouter.current!.state.location.search).toContain('worker=search-api'));
    // One that waits for an answer is answered, not read. The column stands beside the Workers.
    await userEvent.click(await statusBlock(BOTTOM));
    await userEvent.click(within(panel()).getByRole('button', { name: '查看 Q3' }));
    await dismissed();
    await page().findByRole('region', { name: /Q3/ });
  },
};

export const StatusUpdated: Story = {
  name: 'Status 弹窗开着时跟着更新，Tab 和滚动位置不动；缺的一段写明还没写',
  parameters: { world: statusWorld() },
  play: async () => {
    const write = (change: object) =>
      playCoordinator(server, 'c-search', (demo) => ({
        ...demo,
        work: { ...demo.work, status: { ...demo.work.status, ...change } },
      }));
    await userEvent.click(await statusBlock(BOTTOM));
    const shown = await dialog('Status');
    panel().scrollTop = 200;
    const { next } = server.world.coordinators!.find((row) => row.id === 'c-search')!.demo.work.status;
    write({ goal: '搜索先上线', next: `${next}\n- 发布到测试机`, updatedAt: '2026-12-03T09:41:00.000Z' });
    await waitFor(() => expect(panel()).toHaveTextContent('发布到测试机'));
    expect(shown).toHaveTextContent('搜索先上线');
    expect(shown).toHaveTextContent(/:41 更新/);
    expect(tab('下一步')).toHaveAttribute('aria-selected', 'true');
    expect(panel().scrollTop).toBe(200);
    write({ summary: null, next: null });
    await waitFor(() => expect(panel()).toHaveTextContent('Coordinator 还没写下一步'));
    await userEvent.click(tab('进展'));
    expect(panel()).toHaveTextContent('Coordinator 还没写进展');
    await userEvent.keyboard('{Escape}');
    await dismissed();
    const status = within(page().getByRole('region', { name: 'Status' }));
    expect(status.getByRole('button', { name: '目标，看全文' })).toBeVisible();
    expect(status.queryByText('进展')).toBeNull();
    expect(status.queryByRole('button', { name: BOTTOM })).toBeNull();
  },
};

export const PhoneGlobalStatus: Story = {
  name: '手机从「全局」点开 Status，看一条再退回，后退回到「全局」',
  globals: { viewport: { value: 'phone', isRotated: false } },
  parameters: { world: statusWorld() },
  play: async () => {
    await userEvent.click(await page().findByRole('button', { name: '查看全局' }));
    await userEvent.click(await statusBlock(BOTTOM));
    await dialog('Status');
    expect(tab('下一步')).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(within(panel()).getAllByRole('button', { name: '查看 T3' })[0]!);
    await userEvent.click(within(await dialog('Task T3')).getByRole('button', { name: '返回 Status' }));
    await dialog('Status');
    expect(tab('下一步')).toHaveAttribute('aria-selected', 'true');
    await storyRouter.current!.navigate(-1);
    await dismissed();
    expect(page().getByRole('button', { name: '关闭全局' })).toBeVisible();
    expect(await statusBlock(TOP)).toBeVisible();
  },
};

/** The arrow stands beside the first row only. `below`: there are words under that row, as wide as the block. */
function arrowBeside(first: Element, arrow: HTMLElement, below: boolean) {
  const block = arrow.closest('.mob-progress')!;
  const words = block.querySelector('.st-md')!.getBoundingClientRect();
  const { left } = arrow.getBoundingClientRect();
  expect(first.getBoundingClientRect().right).toBeLessThanOrEqual(left);
  if (!below) return;
  const { paddingLeft, paddingRight } = getComputedStyle(block);
  expect(words.width).toBeCloseTo(block.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight), 0);
}

export const PhoneStatus: Story = {
  name: '手机顶上的下一步是列表，先显示两行，用满宽度，编号能点开',
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async () => {
    const progress = within(await page().findByRole('region', { name: '进展' }));
    const more = await progress.findByRole('button', { name: '展开全文' });
    arrowBeside(more, progress.getByRole('button', { name: '收起进展' }), true);
    await userEvent.click(more);
    arrowBeside(more, progress.getByRole('button', { name: '收起进展' }), true);
    expect(progress.getAllByRole('listitem')).toHaveLength(3);
    const ref = progress.getByRole('button', { name: '查看 T4' });
    expect(getComputedStyle(ref).textDecorationLine).toBe('none');
    await userEvent.click(ref);
    await dialog('Task T4');
    await storyRouter.current!.navigate(-1);
    await dismissed();
    await userEvent.click(progress.getByRole('button', { name: '显示摘要' }));
    await progress.findByRole('button', { name: '展开全文' });
    await userEvent.click(progress.getByRole('button', { name: '收起进展' }));
    const unfold = await progress.findByRole('button', { name: '展开进展' });
    arrowBeside(document.querySelector('.mob-progress .st-md')!, unfold, false);
    await userEvent.click(unfold);
    await progress.findByRole('button', { name: '展开全文' });
  },
};

export const Records: Story = {
  name: '左栏和 Thread 打开同一条记录，查看问题、阻塞和 Worker',
  play: async () => {
    const side = within(await page().findByRole('complementary', { name: 'Coordinator 的 component' }));
    await userEvent.click(within(side.getByRole('region', { name: 'Decisions' })).getByRole('button', { name: /D1/ }));
    const decision = await dialog('Decision D1');
    expect(decision).toHaveTextContent('是否沿用 SQLite？');
    expect(decision).toHaveTextContent('避免额外部署服务。');
    expect(decision).toHaveTextContent('是否需要独立搜索服务？');
    expect(decision).toHaveTextContent('没回答');
    await userEvent.keyboard('{Escape}');
    await dismissed();
    await userEvent.click(side.getByRole('button', { name: /node 的 SQLite 版本不明/ }));
    const flagDetail = await dialog('Flag F1');
    expect(flagDetail).toHaveTextContent('等待确认编译选项');
    expect(within(flagDetail).getAllByRole('listitem')).toHaveLength(2);
    expect(within(flagDetail).getByText('先不要升级 node').tagName).toBe('STRONG');
    await userEvent.click(page().getByRole('button', { name: '关闭详情' }));
    await dismissed();
    await userEvent.click(side.getByRole('button', { name: /Server：搜索接口和排序/ }));
    const task = await dialog('Task T3');
    expect(task).toHaveTextContent('接口草案出来了');
    expect(task).toHaveTextContent('T2');
    expect(task).toHaveTextContent('F1');
    await userEvent.keyboard('{Escape}');
    await dismissed();
    const thread = within(page().getByRole('main', { name: 'Thread' }));
    const ref = thread.getByRole('button', { name: '查看 F2' });
    await userEvent.hover(ref);
    expect(await page().findByRole('tooltip')).toHaveTextContent('测试库缺少样本');
    await userEvent.click(ref);
    expect(await dialog('Flag F2')).toHaveTextContent('已补齐样本');
    await userEvent.keyboard('{Escape}');
    await dismissed();
    await userEvent.click(thread.getAllByRole('button', { name: '查看 T3' }).at(-1)!);
    await userEvent.click(within(await dialog('Task T3')).getByRole('button', { name: /search-api/ }));
    await dismissed();
    await waitFor(() => expect(storyRouter.current!.state.location.search).toContain('worker=search-api'));
  },
};

/** An alert read with a Worker's reply, that quota reset later, and the switch pressed twice. */
function quotaAlertsWorld() {
  const world = coordinatorWorld();
  const index = world.coordinators!.findIndex((row) => row.id === 'c-search');
  const record = alerting(world.coordinators![index]!);
  world.coordinators![index] = record;
  const { work } = record.demo;
  const at = (time: string) => `2026-12-${time}:00.000Z`;
  const quota = { agent: 'claude', window: 'seven_day', below: 5 };
  const alert = { event: 'quota_alert' as const, ...quota, left: 4, resetsAt: at('25T01:00'), instructions: QUOTA_RULE.instructions };
  const recovered = { event: 'quota_recovered' as const, ...quota, alertSeq: 13 };
  const switched = (on: boolean) => ({ event: 'quota_alerts_switched' as const, on, by: 'usr_1', inForce: [] });
  const shown = (entry: ReturnType<typeof systemEvent>) => ({ ...entry, to: null, expects: null });
  work.entries = [
    ...work.entries,
    { ...systemEvent(13, at('23T07:16'), alert, 3), to: null, expects: 'info' },
    workerReply(14, at('23T07:20'), 'search-api', '搜索接口写好了，测试通过。', { inBatch: 3 }),
    routerReply(15, at('23T07:21'), 3, 'T3 完成。额度快用完了，之后新开的 Worker 改用 Sonnet，改动记在 Status 里。'),
    shown(systemEvent(16, at('23T08:00'), switched(false))),
    shown(systemEvent(17, at('23T08:02'), switched(true))),
    { ...systemEvent(18, at('25T01:00'), recovered, 4), to: null, expects: 'info' },
    userSays(19, at('25T01:30'), '接着做', 4),
    routerReply(20, at('25T01:31'), 4, '额度已重置，各 role 的模型列表改回原来的了。'),
  ];
  work.blocks = [...work.blocks, { n: 3, state: 'done' }, { n: 4, state: 'done' }];
  return world;
}

export const QuotaAlerts: Story = {
  name: '额度提醒、恢复和开关在 Thread 上各一条，提醒下面是配置里写的要求；配置里能看到规则',
  parameters: { world: quotaAlertsWorld() },
  play: async () => {
    const thread = within(await page().findByRole('main', { name: 'Thread' }));
    const alert = (await thread.findByText(/^额度提醒：Claude 的 7 天额度还剩 4%（低于 5%），12 月 25 日/)).closest('.th-row');
    expect(alert).toHaveTextContent('已把配置里的要求告诉 Coordinator');
    expect(alert!.querySelector('.full')!.textContent).toBe(QUOTA_RULE.instructions);
    expect(thread.getByText('Claude 的 7 天额度已重置，已告诉 Coordinator 可以恢复原来的模型')).toBeVisible();
    expect(thread.getByText('你关闭了额度提醒')).toBeVisible();
    expect(thread.getByText('你打开了额度提醒')).toBeVisible();

    await userEvent.click(thread.getByRole('button', { name: /^Issue 全文搜索/ }));
    const settings = within(await page().findByRole('region', { name: '配置' }));
    const row = settings.getByText('额度提醒').closest('.pf-row')!;
    expect(row).toHaveTextContent('Claude 的 7 天额度低于 5%');
    await userEvent.click(within(row as HTMLElement).getByRole('button', { name: '展开' }));
    expect(settings.getByText(/^不再用 Opus 和 Fable 开新的 Worker/)).toBeVisible();
  },
};

const EXPORT_PLACE = {
  name: 'export-page',
  path: '/Users/me/.vibench/worktrees/vibench/export-page',
  branch: 'vibench/export-page',
  target: 'master',
};

/** What the system said of worktrees: one recycled, one it left to the Coordinator, one that could not come back. */
function worktreesWorld() {
  const world = coordinatorWorld();
  const index = world.coordinators!.findIndex((row) => row.id === 'c-search');
  const record = alerting(world.coordinators![index]!, []);
  record.preference!.worktrees = { recycleAfterMs: 3 * 24 * 3_600_000 };
  world.coordinators![index] = record;
  const { work } = record.demo;
  const at = (minute: number) => new Date(LOADED - (30 - minute) * 60_000).toISOString();
  const since = new Date(LOADED - 3 * 24 * 3_600_000 - 1_800_000).toISOString();
  work.entries = [
    ...work.entries,
    systemEvent(13, at(0), {
      event: 'worktree_recycled',
      name: 'search-index',
      path: '/Users/me/.vibench/worktrees/vibench/search-index',
      branch: 'vibench/search-index',
      target: 'master',
      branchDeleted: true,
      preservedPath: '/Users/me/.vibench/preserved/vibench/search-index',
      since,
    }),
    systemEvent(14, at(1), {
      event: 'worktree_idle',
      madeBy: { id: 'original', title: '导出改版' },
      ...EXPORT_PLACE,
      seen: { exists: true, branchExists: true, ahead: 3, dirty: 2, integrated: false },
      since,
    }),
    systemEvent(15, at(20), {
      event: 'worktree_restore_failed',
      name: EXPORT_PLACE.name,
      path: EXPORT_PLACE.path,
      workers: ['search-index', 'search-api'],
      problem: '分支 vibench/export-page 已经不在了',
    }),
  ];
  return world;
}

export const Worktrees: Story = {
  name: 'worktree 回收了、没回收、没接回来在 Thread 上各一条；配置里能看到多久回收',
  parameters: { world: worktreesWorld() },
  play: async () => {
    const thread = within(await page().findByRole('main', { name: 'Thread' }));
    const line = async (words: RegExp) => (await thread.findByText(words)).closest<HTMLElement>('.th-row')!;
    // A worktree is often called what the Worker who made it is: its name is no link to that Worker.
    const recycled = await line(/已合入 master，系统回收了它/);
    expect(recycled).toHaveTextContent(
      /worktree search-index 有 3 天没人用，.*里面的 tmp\/ 存到了 ~\/\.vibench\/preserved/,
    );
    expect(within(recycled).queryByRole('button', { name: /search-index/ })).toBeNull();
    expect(await line(/3 个提交还没合入 master、2 个文件没提交/)).toHaveTextContent(
      /「导出改版」建的.*已让 Coordinator 处理/,
    );
    const lost = await line(/没能在原处/);
    expect(within(lost).getByRole('button', { name: /search-index/ })).toBeVisible();
    expect(lost).toHaveTextContent(/search-api 的会话开不了/);
    await userEvent.click(thread.getByRole('button', { name: /^Issue 全文搜索/ }));
    const settings = within(await page().findByRole('region', { name: '配置' }));
    expect(settings.getByText('worktree 回收').closest('.pf-row')).toHaveTextContent(
      '通常 1 小时，未用过或被占用时等 3 天',
    );
  },
};

export const Phone: Story = {
  name: '手机点编号直达详情，后退回到全局或 Thread',
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async () => {
    await userEvent.click(await page().findByRole('button', { name: '查看全局' }));
    const side = within(page().getByRole('region', { name: 'Decisions' }));
    await userEvent.click(side.getByRole('button', { name: /D1/ }));
    expect(await dialog('Decision D1')).toHaveTextContent('是否沿用 SQLite？');
    await storyRouter.current!.navigate(-1);
    await dismissed();
    await userEvent.click(page().getByRole('button', { name: '关闭全局' }));
    await page().findByRole('button', { name: '查看全局' });
    const thread = within(page().getByRole('main', { name: 'Thread' }));
    await userEvent.click(thread.getAllByRole('button', { name: '查看 F1' })[0]!);
    expect(await dialog('Flag F1')).toHaveTextContent('等待确认编译选项');
    // A normal close must never flash the fallback for a restored history entry.
    const inserted: Node[] = [];
    const observer = new MutationObserver((changes) => {
      for (const change of changes) inserted.push(...change.addedNodes);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      await userEvent.click(page().getByRole('button', { name: '关闭详情' }));
      await dismissed();
      await waitFor(() => expect(storyRouter.current!.state.location.state?.layers).toBeUndefined());
    } finally {
      observer.disconnect();
    }
    expect(inserted.some((node) => node.textContent?.includes('详情已关闭'))).toBe(false);
    await userEvent.click(thread.getAllByRole('button', { name: '查看 T3' }).at(-1)!);
    await userEvent.click(within(await dialog('Task T3')).getByRole('button', { name: /search-api/ }));
    await waitFor(() => expect(storyRouter.current!.state.location.search).toContain('worker=search-api'));
    await storyRouter.current!.navigate(-1);
    await page().findByRole('button', { name: '查看全局' });
    expect(page().queryByRole('dialog')).toBeNull();
  },
};

/** T2 and T4 were told to the Coordinator, which muted T2 and F1; the mute of F2 has run out. */
function checkedWorld() {
  const world = recordsWorld();
  const { work } = world.coordinators!.find((row) => row.id === 'c-search')!.demo;
  const at = '2026-12-03T07:20:00.000Z';
  const until = (minutes: number) => new Date(LOADED + minutes * 60_000).toISOString();
  const told = (id: string, since: string) => ({ id, since, status: 'doing', count: 1, workers: [], assigned: true, dependsOn: [] });
  work.tasks = work.tasks.map((task) =>
    task.n === 2 ? { ...task, checkMute: { until: until(30 * 24 * 60), reason: '等上游发新版再接着做' } } : task,
  );
  work.flags = work.flags.map((held) => ({
    ...held,
    checkMute: held.n === 1 ? { until: until(30 * 24 * 60), reason: '要等一个月后的维护窗口' } : { until: until(-1), reason: '已经过了' },
  }));
  work.entries = [
    ...work.entries,
    systemEvent(
      15,
      at,
      { event: 'task_check', tasks: [told('T2', '2026-12-03T06:00:00.000Z'), told('T4', '2026-12-03T06:58:00.000Z')] },
      4,
      ['T2', 'T4'],
    ),
    routerReply(16, at, 4, 'T2 要等上游发新版，已静音到那时。T4 接着做。'),
  ];
  work.blocks = [...work.blocks, { n: 4, state: 'done' }];
  return world;
}

export const TaskCheck: Story = {
  name: 'Thread 写 Task 检查，详情写静音到什么时候和原因，过期的不写',
  parameters: { world: checkedWorld() },
  play: async () => {
    const main = await page().findByRole('main', { name: 'Thread' });
    const thread = within(main);
    await waitFor(() =>
      expect(main).toHaveTextContent('Task 检查：T2、T4 超过 22 分钟没人在做，已让 Coordinator 看一下'),
    );
    const side = within(page().getByRole('complementary', { name: 'Coordinator 的 component' }));
    await userEvent.click(side.getByRole('button', { name: /Server：建索引和迁移/ }));
    const task = within(await dialog('Task T2'));
    await expect(task.getByText(/检查已静音到 .+：等上游发新版再接着做$/)).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await dismissed();
    await userEvent.click(side.getByRole('button', { name: /node 的 SQLite 版本不明/ }));
    const flagDetail = within(await dialog('Flag F1'));
    await expect(flagDetail.getByText(/检查已静音到 .+：要等一个月后的维护窗口$/)).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await dismissed();
    await userEvent.click(thread.getByRole('button', { name: '查看 F2' }));
    expect(await dialog('Flag F2')).not.toHaveTextContent('静音');
  },
};

/** Told a while after the Tasks: F1 went without an update, and the only Task of F2 is done. */
function flagsWorld() {
  const world = checkedWorld();
  const { work } = world.coordinators!.find((row) => row.id === 'c-search')!.demo;
  const at = '2026-12-03T07:25:00.000Z';
  const flag = { openedAt: '2026-12-03T02:10:00.000Z', updatedAt: '2026-12-03T02:10:00.000Z' };
  const flags = [
    { ...flag, id: 'F1', stale: true, finished: [] },
    { ...flag, id: 'F2', updatedAt: '2026-12-03T07:02:00.000Z', stale: false, finished: [{ id: 'T1', status: 'done' }] },
  ];
  work.entries = [
    ...work.entries,
    systemEvent(17, at, { event: 'flag_check', everyMs: 3 * 3_600_000, flags }, 5, ['F1', 'F2']),
    routerReply(18, at, 5, 'F1 还要等维护窗口，已静音到那天。F2 已经不成立，关掉了。'),
  ];
  work.blocks = [...work.blocks, { n: 5, state: 'done' }];
  return world;
}

export const FlagCheck: Story = {
  name: 'Thread 写 Flag 检查，没更新的和 Task 都结束了的分开说',
  parameters: { world: flagsWorld() },
  play: async () => {
    const main = await page().findByRole('main', { name: 'Thread' });
    await waitFor(() =>
      expect(main).toHaveTextContent(
        'Flag 检查：F1 在工作时段里有 3 小时没更新，F2 关联的 Task 都结束了，已让 Coordinator 看一下',
      ),
    );
    await expect(within(main).getAllByRole('button', { name: '查看 F1' }).at(-1)!).toBeVisible();
  },
};

async function openTask() {
  const side = within(await page().findByRole('complementary', { name: 'Coordinator 的 component' }));
  await userEvent.click(side.getByRole('button', { name: /Server：搜索接口和排序/ }));
  return within(await dialog('Task T3'));
}

export const LoadingTask: Story = {
  name: '读取正文时已有依赖和最新备注',
  play: async () => {
    server.world.answers.getCoordinatorTask = { holdResponse: true };
    const task = await openTask();
    await waitFor(() => expect(server.responseHeld('getCoordinatorTask')).toBe(true));
    expect(task.getByText('正在读取正文')).toBeVisible();
    expect(task.getByText(/接口草案出来了/)).toBeVisible();
    expect(task.getByText(/T2/)).toBeVisible();
    delete server.world.answers.getCoordinatorTask;
    server.releaseResponse('getCoordinatorTask');
    expect(await task.findByText(/按相关度排序/)).toBeVisible();
  },
};

export const TaskError: Story = {
  name: '正文读取失败后重试',
  play: async () => {
    server.world.answers.getCoordinatorTask = {
      fail: { status: 500, code: 'internal_error', message: '读取失败，请稍后再试' },
    };
    const task = await openTask();
    expect(await task.findByText(/读取失败，请稍后再试/)).toBeVisible();
    delete server.world.answers.getCoordinatorTask;
    await userEvent.click(task.getByRole('button', { name: '重试' }));
    expect(await task.findByText(/按相关度排序/)).toBeVisible();
  },
};

export const TaskUpdated: Story = {
  name: '详情开着时追加备注，保留已读正文',
  play: async () => {
    const task = await openTask();
    expect(await task.findByText(/按相关度排序/)).toBeVisible();
    server.world.answers.getCoordinatorTask = { holdResponse: true };
    playCoordinator(server, 'c-search', (demo) => ({
      ...demo,
      work: {
        ...demo.work,
        tasks: demo.work.tasks.map((row) =>
          row.n === 3
            ? {
                ...row,
                notes: [...row.notes, { by: 'builder', at: '2026-12-03T07:19:00.000Z', text: '排序测试已通过' }],
              }
            : row,
        ),
      },
    }));
    await waitFor(() => expect(server.responseHeld('getCoordinatorTask')).toBe(true));
    expect(task.getByText(/按相关度排序/)).toBeVisible();
    expect(task.queryByText('正在读取正文')).toBeNull();
    delete server.world.answers.getCoordinatorTask;
    server.releaseResponse('getCoordinatorTask');
    expect(await task.findByText(/排序测试已通过/)).toBeVisible();
    expect(task.getByText(/接口草案出来了/)).toBeVisible();
  },
};
