import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { COMMUNITY_URL } from '@/components/community.tsx';
import { flag, questionGroup, routerCall, worker, working } from '@/storybook/coordinator/build.ts';
import { freshCoordinator } from '@/storybook/coordinator/home-demo.ts';
import { holdFile } from '@/storybook/fake-server/files.ts';
import { guideOf } from '@/storybook/fake-server/setup-guide.ts';
import { tellUpdate } from '@/storybook/fake-server/update.ts';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import { agentDirectory, agentPresets, ago, issue, piEntry, piPreset, project, session, world } from '@/storybook/fixtures.ts';
import { storyRouter } from '@/storybook/route.ts';
import { DECK_COORDINATORS_KEY } from '@/lib/deck-coordinators.ts';
import { DECK_WAITS_KEY } from '@/lib/deck-waits.ts';
import { ideaTemplate, ideaUrl } from '@/lib/feature-request.ts';
import { server } from '@/storybook/runtime.ts';
import { shortcut } from '@/storybook/shortcut.ts';
import { updatesAt } from '@/storybook/updates.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { alerting } from '@/storybook/scenes/quota-alerts.ts';
import { DeckPage } from './DeckPage.tsx';

const selected = 'p-vibench';
const demo = coordinatorWorld();
const projects = [
  ...demo.projects,
  ...['recipe-box', 'dotfiles', 'blog', 'cli'].map((name) =>
    project({ id: name, name, path: '~/Code/' + name, deviceId: 'dev_local' }),
  ),
];
const draft = { session: null, status: 'draft' } as const;
// DeckAIssue orders the five events around the two starts. Keep the search demo's own clock.
const search = demo.coordinators!.find((row) => row.id === 'c-search')!;
const fromSearch = (minutes: number) => new Date(Date.parse(search.createdAt) + minutes * 60000).toISOString();
search.issueIds = ['i236'];
search.demo.now = new Date(fromSearch(155));
const work = search.demo.work;
const askedEntry = work.entries.at(-1)!.seq + 1;
const askedAt = fromSearch(65);
work.entries = [...work.entries, routerCall(askedEntry, askedAt, null, 'ask_user', {}, ['Q2', 'Q3'])];
work.questions = questionGroup(2, { askedEntry, forWorker: 'search-api', createdAt: askedAt }, [
  [
    '中文分词用哪种做法？',
    {
      impact: 'T3 写不了查询，T4、T7 排在后面',
      options: [{ name: 'trigram' }, { name: 'jieba' }],
      recommend: 'trigram',
    },
  ],
  ['两个字以下的搜索词用 LIKE 兜底吗？'],
]);

const baseline = freshCoordinator(
  'c-bench',
  selected,
  'dev_local',
  { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' },
  new Date(fromSearch(35)),
);
baseline.script = 'none';
baseline.demo.now = new Date(search.demo.now);
baseline.issueIds = ['i236'];
baseline.demo.work.title = '搜索的性能基线';
baseline.demo.work.workers = [worker('bench', working(baseline.createdAt))];

const createdAt = fromSearch(-5 * 1440);
const mock = holdFile(
  demo,
  { file: () => 'fil_search', item: () => 'ii_search', version: () => 'iiv_search' },
  { name: 'search-mock.png', mime: 'image/png', size: 2051 },
  { issueId: 'i236', deviceId: null, path: null, at: createdAt, width: 720, height: 480 },
);
const searchIssue = issue({
  id: 'i236',
  number: 236,
  projectId: selected,
  title: 'Issue 全文搜索',
  planned: true,
  description:
    'Issue 多了以后找不到旧的。要能按标题、描述、评论搜，三端（Web、CLI、托管 Web）一样。\n中文要能搜，结果里高亮关键词。',
  createdAt,
  updatedAt: createdAt,
  attachments: [
    {
      id: 'ii_search',
      fileId: mock.id,
      name: mock.name,
      mime: mock.mime,
      size: mock.size,
      width: mock.width,
      height: mock.height,
      createdAt,
    },
  ],
  run: draft,
});

const activity = { issueId: searchIssue.id, attention: null, sessionId: null, sessionItemId: null };
const starts = [search, baseline].map(({ id, createdAt, demo }) => ({
  ...activity,
  id: 'act_' + id,
  kind: 'coordinator_started' as const,
  data: { coordinatorId: id, title: demo.work.title, reopened: false },
  createdAt,
  updatedAt: createdAt,
}));
const populated = coordinatorWorld({
  projects,
  coordinators: [...demo.coordinators!, baseline],
  files: demo.files,
  activities: [
    {
      ...activity,
      id: 'act_created',
      kind: 'created',
      data: { title: searchIssue.title, description: searchIssue.description, extraRequirements: null },
      createdAt,
      updatedAt: createdAt,
    },
    {
      ...activity,
      id: 'act_scope',
      kind: 'comment',
      createdAt: fromSearch(-1440),
      updatedAt: fromSearch(-1440),
      data: { author: { type: 'user' }, text: '先搜标题和描述，评论以后再说。' },
    },
    ...starts,
    {
      ...activity,
      id: 'act_split',
      issueId: 'i220',
      kind: 'issue_created',
      createdAt: ago(8000),
      updatedAt: ago(8000),
      data: {
        issueId: 'i241',
        issueNumber: 241,
        title: 'Issue 列表按标签筛选',
        sessionId: 'ses_220',
        sessionName: '规划',
      },
    },
    {
      ...activity,
      id: 'act_agent',
      issueId: 'i220',
      kind: 'comment',
      createdAt: ago(7000),
      updatedAt: ago(7000),
      data: {
        author: { type: 'agent', issueId: 'i220', issueNumber: 220, sessionId: 'ses_220', sessionName: '规划' },
        text: '筛选拆成了另一个 Issue。',
      },
    },
    {
      ...activity,
      id: 'act_search',
      kind: 'comment',
      createdAt: fromSearch(75),
      updatedAt: fromSearch(75),
      data: {
        author: {
          type: 'coordinator',
          coordinatorId: 'c-search',
          title: 'Issue 全文搜索',
          worker: null,
          sessionId: 'as_router',
        },
        text: '方案定了：SQLite FTS5，Server、Web、CLI 共用一个搜索接口。索引表和迁移已经交了（T2）。\n停在：查询卡在中文分词的做法，在等你回答 Q2。还没做的：关键词高亮、给旧数据补索引。',
      },
    },
  ],
  issues: [
    searchIssue,
    // Run in Signal Box: a session that waits for the user, and an Issue that session created.
    issue({
      id: 'i220',
      number: 220,
      projectId: selected,
      title: '标签的数据结构',
      dependsOn: ['i236'],
      description: '一个 Issue 可以有多个标签。',
      createdAt: ago(9000),
      run: {
        session: session({ id: 'ses_220', issueId: 'i220', status: 'idle' }),
        status: 'needs_attention',
        attention: { reason: 'plan', since: ago(600), note: null, reportId: null },
      },
    }),
    issue({
      id: 'i241',
      number: 241,
      projectId: selected,
      title: 'Issue 列表按标签筛选',
      dependsOn: ['i236'],
      planned: true,
      description: '标签多选，和搜索一起用，筛选条件写进地址。',
      run: draft,
    }),
    issue({
      id: 'i238',
      number: 238,
      projectId: selected,
      title: '托管 Web 断线后自动重连',
      description: '手机锁屏再打开，页面停在「连不上」，要手动刷新。',
      run: draft,
    }),
    issue({
      id: 'i88',
      number: 88,
      projectId: 'p-notes',
      title: '目录跟随阅读进度滚动',
      description: '保持当前小节在目录中可见。',
      run: draft,
    }),
    issue({
      id: 'i233',
      number: 233,
      projectId: selected,
      title: '保存搜索记录',
      description: '只保留最近十条。',
      endedAt: ago(1200),
      createdAt: ago(7200),
      run: { session: null, status: 'done' },
    }),
  ],
});

const meta = {
  title: '页面/工作首页',
  id: 'page-deck',
  component: DeckPage,
  parameters: { url: paths.deck(), world: populated },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof DeckPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const updates = updatesAt(Date.now());
const updateWorld = { ...populated, setupGuide: guideOf({}), update: updates.status({ latest: updates.ready }) };
export const Update: Story = {
  name: '有新版：卡片在设置向导之上，以后再说之后只有更新的版本再出来',
  parameters: { world: updateWorld },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const card = await canvas.findByRole('region', { name: '更新' });
    await within(card).findByText('Vibench 1.4.0 可以更新');
    const setupCard = await canvas.findByRole('region', { name: '设置向导' });
    expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(setupCard.getBoundingClientRect().top);
    await userEvent.click(within(card).getByRole('button', { name: '以后再说' }));
    await waitFor(() => expect(canvas.queryByRole('region', { name: '更新' })).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: '导航与账号' }));
    await userEvent.click(await within(document.body).findByText('可以更新到 1.4.0'));
    const panel = await within(document.body).findByRole('dialog', { name: 'Vibench 1.4.0 可以更新' });
    await userEvent.click(within(panel).getByRole('button', { name: '关闭' }));
    tellUpdate(server, { latest: { ...updates.ready, version: '1.5.0' } });
    await canvas.findByText('Vibench 1.5.0 可以更新');
    tellUpdate(server, { latest: updates.ready });
    await waitFor(() => expect(canvas.queryByRole('region', { name: '更新' })).toBeNull());
  },
};

export const All: Story = {
  name: '全部',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const cells = within(await canvas.findByRole('navigation', { name: 'Project' }));
    await expect(await cells.findByRole('link', { name: /^全部/ })).toHaveAttribute('aria-current', 'page');
    const waits = await canvas.findByRole('region', { name: '等你处理' });
    await expect(waits).toBeVisible();
    // The Issue that waits belongs to Signal Box, and is counted only at its entrance.
    const count = Number(cells.getByRole('link', { name: /^全部/ }).querySelector('[title^="等你处理"]')?.textContent);
    await waitFor(() => expect(within(waits).getAllByRole('link')).toHaveLength(count));
    await expect(within(waits).queryByText('标签的数据结构')).toBeNull();
    await expect(await canvas.findByTitle('选中 vibench')).toHaveAttribute('href', paths.deck(selected));
  },
};

/** Another project's Coordinator, with what has waited longest and what came last. */
const reading = freshCoordinator(
  'c-toc',
  'p-notes',
  'dev_local',
  { project: 'notes-site', device: 'Atlas', cwd: '~/code/notes-site' },
  new Date(fromSearch(-1440)),
);
reading.demo.work.title = '目录跟随阅读进度';
reading.demo.work.flags = [
  flag(1, '线上的旧文章没有小节标题', { blocking: true, createdAt: fromSearch(-1440) }),
  flag(2, '字体的授权快到期了，要你续', { blocking: true, createdAt: fromSearch(100) }),
];
const waitsWorld = { ...populated, coordinators: [...populated.coordinators!, reading] };

/** A list of the middle column: its rows by their label or title, and its groups by all their names say. */
function listParts(section: HTMLElement, by: '按 Coordinator 分组' | '按 Project 分组') {
  const list = within(section);
  const text = (selector: string, within: Element = section) =>
    [...within.querySelectorAll(selector)].map((each) => each.textContent);
  return {
    rows: () => text('.row .t1'),
    groups: () => text('.dk-group-name > :is(.nm, .n, .pj)'),
    group: () => list.getByRole('button', { name: by }),
    order: () => list.getByRole('button', { name: /^换成/ }),
    fold: (name: RegExp) => list.getByRole('button', { name }),
  };
}

const waitParts = (section: HTMLElement) => listParts(section, '按 Coordinator 分组');

export const Waits: Story = {
  name: '等你处理：按 Coordinator 分组、换先后，去工作页再后退都还在',
  parameters: { world: waitsWorld },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const find = async () => waitParts(await canvas.findByRole('region', { name: '等你处理' }));
    const waits = await find();
    await waitFor(() => expect(waits.rows().at(-1)).toMatch(/^F2字体/));
    const longest = waits.rows();
    await expect(longest[0]).toMatch(/^F1线上/);
    await expect(waits.group()).toHaveAttribute('aria-pressed', 'false');

    // The hint is above, off the list, and goes once the button is pressed.
    await userEvent.hover(waits.order());
    const hint = await waitFor(() => {
      const shown = document.querySelector('.crd.tip');
      expect(shown).toHaveTextContent('换成从新到旧');
      return shown!;
    });
    await expect(hint.getBoundingClientRect().bottom).toBeLessThanOrEqual(waits.order().getBoundingClientRect().top);
    await userEvent.click(waits.order());
    await waitFor(() => expect(document.querySelector('.crd.tip')).toBeNull());
    await expect(waits.rows()).toEqual(longest.toReversed());
    await expect(waits.order()).toHaveAccessibleName('换成从旧到新');
    await expect(waits.order()).toHaveFocus();

    // The project of what came last is not first for it: they stand by name.
    await userEvent.click(waits.group());
    await expect(waits.group()).toHaveAttribute('aria-pressed', 'true');
    const newest = ['目录跟随阅读进度', 'notes-site', 'Issue 全文搜索', 'vibench', 'Dispatcher 进程登记重构', 'vibench'];
    await expect(waits.groups()).toEqual(newest);
    await expect(waits.rows().slice(0, 2)).toEqual([longest.at(-1), longest[0]]);
    await userEvent.click(waits.order());
    await expect(waits.groups()).toEqual([...newest.slice(0, 2), ...newest.slice(4), ...newest.slice(2, 4)]);
    await expect(waits.rows().slice(0, 2)).toEqual([longest[0], longest.at(-1)]);
    await expect(JSON.parse(localStorage.getItem(DECK_WAITS_KEY)!)).toEqual({ group: true, order: 'old' });

    // A group's name has no hint, not even the browser's.
    await expect(waits.fold(/^目录跟随/)).not.toHaveAttribute('title');
    await userEvent.click(waits.fold(/^目录跟随/));
    await expect(waits.groups().slice(0, 3)).toEqual(['目录跟随阅读进度', '· 2', 'notes-site']);
    await expect(waits.rows()).toHaveLength(longest.length - 2);

    await userEvent.click(within(canvasElement).getByRole('link', { name: /Q2–Q3/ }));
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toBe(paths.coordinator('c-search')));
    await storyRouter.current!.navigate(-1);
    const back = await find();
    await waitFor(() => expect(back.groups().slice(0, 3)).toEqual(['目录跟随阅读进度', '· 2', 'notes-site']));
  },
};

export const WaitsOfProject: Story = {
  name: '等你处理：选了一个 Project，组名右边不写 Project',
  parameters: { url: paths.deck(selected), world: waitsWorld },
  beforeEach: () => localStorage.setItem(DECK_WAITS_KEY, '{"group":true,"order":"old"}'),
  play: async ({ canvasElement }) => {
    const waits = waitParts(await within(canvasElement).findByRole('region', { name: '等你处理' }));
    await waitFor(() => expect(waits.groups()).toEqual(['Dispatcher 进程登记重构', 'Issue 全文搜索']));
  },
};

export const Coordinators: Story = {
  name: '进行中的 Coordinator：按 Project 分组、换先后，「等你处理」不跟着变；「全部」里收起的 Project 单独看时是打开的，在那里收起不影响「全部」',
  parameters: { world: waitsWorld },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const find = async () =>
      listParts(await canvas.findByRole('region', { name: '进行中的 Coordinator' }), '按 Project 分组');
    let list = await find();
    const waits = waitParts(await canvas.findByRole('region', { name: '等你处理' }));
    await waitFor(() => expect(list.rows()).toHaveLength(4));
    await waitFor(() => expect(waits.rows()).not.toHaveLength(0));
    const newest = list.rows();
    const waiting = waits.rows();
    const projects = () => [...canvasElement.querySelectorAll('[aria-label="进行中的 Coordinator"] .tm > span')];
    await expect(newest.at(-1)).toBe('目录跟随阅读进度');
    await expect(projects()).toHaveLength(4);

    await userEvent.hover(list.order());
    const hint = await waitFor(() => {
      const shown = document.querySelector('.crd.tip');
      expect(shown).toHaveTextContent('换成最久没动的在上');
      return shown!;
    });
    await expect(hint.getBoundingClientRect().bottom).toBeLessThanOrEqual(list.order().getBoundingClientRect().top);
    await userEvent.click(list.order());
    await expect(list.rows()).toEqual(newest.toReversed());
    await expect(list.order()).toHaveAccessibleName('换成最近活动的在上');
    await expect(list.order()).toHaveFocus();

    // The projects go with their Coordinators: they do not stand by name.
    await userEvent.click(list.group());
    await expect(list.group()).toHaveAttribute('aria-pressed', 'true');
    await expect(list.groups()).toEqual(['notes-site', 'vibench']);
    await userEvent.click(list.order());
    await expect(list.groups()).toEqual(['vibench', 'notes-site']);
    await expect(list.rows()).toEqual(newest);
    await expect(projects()).toHaveLength(0);
    await userEvent.click(list.fold(/^vibench/));
    await expect(list.groups()).toEqual(['vibench', '· 3', 'notes-site']);
    await expect(list.rows()).toEqual(['目录跟随阅读进度']);
    await expect(waits.rows()).toEqual(waiting);
    await expect(waits.group()).toHaveAttribute('aria-pressed', 'false');
    await expect(waits.order()).toHaveAccessibleName('换成从新到旧');

    const choose = async (name: RegExp, groups: string[]) => {
      await userEvent.click(within(canvas.getByRole('navigation', { name: 'Project' })).getByRole('link', { name }));
      await waitFor(async () => {
        list = await find();
        expect(list.groups()).toEqual(groups);
      });
    };
    await choose(/^vibench/, ['vibench']);
    await waitFor(() => expect(list.rows()).toEqual(newest.slice(0, 3)));
    await choose(/^notes-site/, ['notes-site']);
    await userEvent.click(list.fold(/^notes-site/));
    await expect(list.groups()).toEqual(['notes-site', '· 1']);
    await choose(/^全部/, ['vibench', '· 3', 'notes-site']);
    await expect(list.rows()).toEqual(['目录跟随阅读进度']);
    await choose(/^notes-site/, ['notes-site']);
    await expect(JSON.parse(localStorage.getItem(DECK_COORDINATORS_KEY)!)).toEqual({
      group: true,
      order: 'new',
      folded: [selected],
    });
  },
};

export const Project: Story = {
  name: '选中项目，带两个 Issue 开工',
  parameters: { url: paths.deck(selected) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const number of [236, 241]) {
      const tag = await canvas.findByRole('button', { name: '开工 #' + number });
      tag.focus();
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(canvas.getByRole('textbox', { name: '写一句话开工，或者记成 Issue' })).toHaveFocus());
    }
    const box = within(canvas.getByRole('region', { name: '开工与记事' }));
    await userEvent.click(box.getByRole('button', { name: '选项' }));
    await expect(box.getByRole('button', { name: '拿掉 #236' })).toBeVisible();
    await expect(box.getByRole('button', { name: '拿掉 #241' })).toBeVisible();
  },
};

const sonnet = {
  text: 'sonnet',
  choice: { agent: 'claude', model: 'claude-sonnet-5-5', effort: null },
  problem: null,
} as const;
const opus = {
  text: 'opus:high',
  choice: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' },
  problem: null,
} as const;
const role = { instructions: '', readOnly: false, canWriteTasks: false, independentCheck: false, fullContext: false };
/** The settings of an account that wrote its own config file, and its presets. */
const configured = {
  ...populated,
  agentPresets: [
    ...agentPresets().map((preset) => ({
      ...preset,
      provider: preset.agent === 'claude' ? ('subscription' as const) : null,
    })),
    { ...agentPresets()[0]!, id: 'pre_api', provider: 'api' as const },
  ],
  coordinatorFile: {
    router: { models: [sonnet], readProject: false, notify: true, workerMessages: true, contextLimit: null },
    worker: { models: [sonnet] },
    roles: [
      { ...role, name: 'plan', description: '讨论并写技术方案', models: [opus] },
      {
        ...role,
        name: 'develop',
        description: '写代码，改完自己跑相关的测试',
        models: [
          { text: 'neon:high', choice: null, problem: 'unknown_model' as const },
          {
            text: 'sol:high',
            choice: { agent: 'codex' as const, model: 'gpt-6.1-sol', effort: 'high' },
            problem: null,
          },
          opus,
        ],
      },
      { ...role, name: 'chore', description: '杂活，如发布、清理磁盘', models: [] },
    ],
    guidelines:
      '只有 Worker 没有给出证据时才另派一个去验证，平时由写代码的自己验证。\n要停掉正在运行的服务、改正式环境的数据之前先问我。',
  },
};
/** The composer with 选项 open. */
async function openOptions(canvasElement: HTMLElement) {
  const box = within(await within(canvasElement).findByRole('region', { name: '开工与记事' }));
  await userEvent.click(await box.findByRole('button', { name: /^选项/ }));
  return box;
}

export const Options: Story = {
  name: '开工选项：写明来自哪份配置文件，改一项变蓝并提示，恢复后提示消失',
  parameters: { url: paths.deck(selected), world: configured },
  play: async ({ canvasElement }) => {
    const box = await openOptions(canvasElement);
    await expect(await box.findByText('以下来自全局配置文件')).toBeVisible();
    await expect(box.getByText('~/.agents/coordinator.yaml')).toBeVisible();
    await expect(box.queryByText(/这次改了/)).toBeNull();
    await userEvent.click(box.getByRole('button', { name: '配置文件的说明' }));
    await expect(box.getByText('这个项目没有自己的配置文件，所以用全局的。')).toBeVisible();
    await userEvent.click(box.getByRole('button', { name: '展开 3 个' }));
    await expect(box.getByText(/备选 Opus 5.5 high。跳过了 neon:high，这台设备上没有/)).toBeVisible();

    const read = within(box.getByRole('radiogroup', { name: '读项目' }));
    await expect(read.getByRole('radio', { name: '不读' })).toBeChecked();
    await userEvent.click(read.getByRole('radio', { name: '可以读' }));
    await userEvent.click(box.getByRole('radio', { name: '不接收' }));
    await expect(box.getByText('这次改了 2 项').parentElement).toHaveTextContent('读项目、Worker 中途通知');
    await expect(box.getByRole('button', { name: /^选项/ })).toHaveTextContent('改了 2 项');
    await expect(box.getByText(/原来是「不读」/)).toBeVisible();
    // Choosing what the file says again is taking the change back.
    await userEvent.click(read.getByRole('radio', { name: '不读' }));
    await expect(box.getByText('这次改了 1 项')).toBeVisible();
  },
};

export const OptionsModel: Story = {
  name: '开工选项：选模型的弹层里打开「细选」，取消和选定后弹层都还在',
  parameters: { url: paths.deck(selected), world: configured },
  play: async ({ canvasElement }) => {
    const box = await openOptions(canvasElement);
    const pick = await box.findByRole('button', { name: /^Coordinator 的模型： ?Sonnet 5.5/ });
    await userEvent.click(pick);
    const body = within(document.body);
    const popover = within(await body.findByRole('dialog', { name: '选 Coordinator 的模型' }));
    await expect(popover.getByRole('radio', { name: '跟随配置文件' })).toBeChecked();
    // The popover fades in from nothing.
    await waitFor(() => expect(popover.getByText(/^当前：Sonnet 5.5/)).toBeVisible());
    // Only enabled Agents' presets are offered, excluding the duplicate authenticated by API key.
    await userEvent.click(await popover.findByRole('button', { name: /^全部/ }));
    const enabled = agentDirectory().filter((entry) => entry.canRunCoordinator);
    const presets = agentPresets().filter((preset) => enabled.some((entry) => entry.agent === preset.agent));
    await expect(popover.getAllByRole('button', { name: /^移除 preset/ })).toHaveLength(presets.length);
    await expect(!!popover.queryByRole('radio', { name: /gpt-6\.1-sol · high/ })).toBe(
      enabled.some((entry) => entry.agent === 'codex'),
    );
    await userEvent.click(await popover.findByRole('radio', { name: /claude-opus-5-5 · high/ }));
    await expect(await box.findByText(/原来是 Sonnet 5.5 · 默认 effort/)).toBeVisible();
    const card = popover.getByRole('radio', { name: /claude-opus-5-5 · high/ });
    await expect(card).toBeChecked();

    for (const leave of ['取消', '只用于这一行']) {
      await userEvent.click(popover.getAllByRole('button', { name: '细选' })[0]!);
      const sheet = await body.findByRole('dialog', { name: '细选：Coordinator 的模型' });
      await expect(within(sheet).queryByRole('combobox', { name: 'Provider' })).toBeNull();
      if (leave !== '取消')
        await userEvent.selectOptions(within(sheet).getByRole('combobox', { name: 'Effort' }), 'low');
      // With the list open the popover reaches down behind the dialog: none of it may lie over it. A
      // layer under a modal one takes no pointer, and elementFromPoint looks through such a layer
      // wherever it is drawn, so it takes the pointer again while this looks.
      const under = document.querySelector<HTMLElement>('.model-pop')!;
      const pointer = under.style.pointerEvents;
      under.style.pointerEvents = 'auto';
      await waitFor(() => {
        const { left, right, top, bottom } = sheet.getBoundingClientRect();
        expect(under.getBoundingClientRect().bottom).toBeGreaterThan(top + 100);
        for (const x of [0.1, 0.5, 0.9])
          for (const y of [0.1, 0.3, 0.5, 0.7, 0.9])
            expect(sheet).toContainElement(
              document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y) as HTMLElement,
            );
      });
      under.style.pointerEvents = pointer;
      await userEvent.click(within(sheet).getByRole('button', { name: leave }));
      await waitFor(() => expect(body.queryByRole('dialog', { name: '细选：Coordinator 的模型' })).toBeNull());
      await expect(popover.getAllByRole('button', { name: '细选' })[0]).toBeVisible();
    }
    await expect(await box.findByRole('button', { name: /^Coordinator 的模型： ?Opus 5.5 ?low/ })).toBeVisible();
    await expect(document.body.querySelector('.model-pop')).not.toHaveTextContent(/Provider|订阅|Router/);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog', { name: '选 Coordinator 的模型' })).toBeNull());
    await userEvent.click(box.getByRole('button', { name: '全部恢复' }));
    await expect(box.queryByText(/这次改了/)).toBeNull();
  },
};

const withPi = {
  ...configured,
  agents: [...agentDirectory().filter(({ agent }) => agent !== 'pi'), piEntry()],
  agentPresets: [...configured.agentPresets, piPreset()],
};

export const OptionsPi: Story = {
  name: '开工选项：装了 Pi 的设备能选 Pi 的模型，「细选」里按供应商分组，和 Claude Code 的 Opus 分得清',
  parameters: { url: paths.deck(selected), world: withPi },
  play: async ({ canvasElement }) => {
    const box = await openOptions(canvasElement);
    await userEvent.click(await box.findByRole('button', { name: /^Coordinator 的模型： ?Sonnet 5.5/ }));
    const body = within(document.body);
    const popover = within(await body.findByRole('dialog', { name: '选 Coordinator 的模型' }));
    await userEvent.click(await popover.findByRole('button', { name: /^全部/ }));
    const group = within(popover.getByRole('group', { name: 'Pi' }));
    // The popover fades in from nothing.
    await waitFor(() => expect(group.getByText('anthropic/claude-opus-5-6')).toBeVisible());
    await expect(group.getByRole('button', { name: '移除 preset Pi · Claude Opus 5.6 · high' })).toBeVisible();

    await userEvent.click(popover.getAllByRole('button', { name: '细选' })[0]!);
    const sheet = within(await body.findByRole('dialog', { name: '细选：Coordinator 的模型' }));
    await userEvent.selectOptions(sheet.getByRole('combobox', { name: 'Agent' }), 'pi');
    const models = sheet.getByRole('combobox', { name: 'Model' });
    await expect(within(models).getAllByRole('group').map((each) => (each as HTMLOptGroupElement).label)).toEqual([
      'anthropic',
      'openai',
    ]);
    await userEvent.selectOptions(models, 'openai/gpt-6.1-sol');
    await userEvent.selectOptions(sheet.getByRole('combobox', { name: 'Effort' }), 'high');
    await userEvent.click(sheet.getByRole('button', { name: '只用于这一行' }));
    const pick = await box.findByRole('button', { name: /^Coordinator 的模型： ?GPT-6.1 Sol ?high/ });
    await expect(pick.querySelector('[data-provider-logo="pi"]')).toBeVisible();
  },
};

export const OptionsBroken: Story = {
  name: '开工选项：项目的配置文件写错了，全局文件里的模型这台设备上没有',
  parameters: {
    url: paths.deck(selected),
    world: {
      ...configured,
      coordinatorProjectErrorLine: 2,
      coordinatorFile: {
        ...configured.coordinatorFile,
        router: {
          models: [{ text: 'opus-9:high', choice: null, problem: 'unknown_model' }],
          readProject: true,
          notify: true,
          workerMessages: true,
          contextLimit: null,
        },
        roles: [],
        guidelines: '',
      },
    },
  },
  play: async ({ canvasElement }) => {
    const box = await openOptions(canvasElement);
    await expect(await box.findByText(/^项目配置文件写错了，这次没有用它。第 2 行/)).toBeVisible();
    await expect(box.getByRole('button', { name: /opus-9:high · 这台设备上没有/ })).toBeVisible();
    await expect(box.getByText('选一个能用的才能开工')).toBeVisible();
    await expect(box.getByText('没有设分工')).toBeVisible();
  },
};

const directoryDown = { fail: { status: 503, code: 'unavailable', message: '项目列表暂时不可用' } };

export const DirectoryDown: Story = {
  name: '读不到项目列表，仍能在当前项目记事',
  parameters: {
    url: paths.deck(selected),
    world: { ...populated, answers: { getDeckProjects: directoryDown } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(/读不到项目列表/);
    await canvas.findByRole('button', { name: /^打开 #236 / });
    const box = within(await canvas.findByRole('region', { name: '开工与记事' }));
    await waitFor(() => expect(box.getByRole('button', { name: '开工' })).toBeEnabled());
    const title = '整理搜索结果';
    await userEvent.type(box.getByRole('textbox'), title);
    await userEvent.click(box.getByRole('button', { name: '记成 Issue' }));
    await waitFor(() => expect(server.world.issues.find((i) => i.title === title)?.projectId).toBe(selected));
    await waitFor(() => expect(box.getByRole('textbox')).toHaveValue(''));
  },
};

export const StaleDirectory: Story = {
  name: '项目列表上次为空，直达新项目仍能开工',
  parameters: { world: world({ projects: [] }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: '先添加一个 Project' });
    // Another window added the project. Only the scoped reads can see it so far.
    server.world.projects.push(project({ id: selected, name: 'vibench' }));
    server.world.answers.getDeckProjects = directoryDown;
    await storyRouter.current!.navigate(paths.deck(selected));
    await canvas.findByText(/读不到项目列表/);
    await canvas.findByRole('heading', { name: 'vibench' });
    await expect(canvas.queryByText('还没有 Project')).toBeNull();
    await expect(canvas.getByRole('link', { name: 'vibench 的设置' })).toHaveAttribute(
      'href',
      paths.projectSettings(selected),
    );
    await userEvent.type(canvas.getByRole('textbox', { name: '写一句话开工，或者记成 Issue' }), '整理索引{Enter}');
    await waitFor(() => expect(server.deckStarts).toMatchObject([{ projectId: selected, text: '整理索引' }]));
    await waitFor(() => expect(storyRouter.current?.state.location.pathname).toMatch(/^\/coordinators\/[^/]+$/));
  },
};

export const MissingScope: Story = {
  name: '项目统计返回 404，只提示回到全部',
  parameters: {
    url: paths.deck(selected),
    world: {
      ...populated,
      answers: { getDeckStats: { fail: { status: 404, code: 'not_found', message: '找不到项目' } } },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: '找不到这个 Project' });
    await expect(canvas.getByRole('link', { name: '回到全部' })).toHaveAttribute('href', paths.deck());
    const grid = within(canvas.getByRole('navigation', { name: 'Project' }));
    await expect(await grid.findByRole('link', { name: /^vibench/ })).not.toHaveAttribute('aria-current');
    await expect(canvas.queryByRole('region', { name: '开工与记事' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: /^打开 #236 / })).toBeNull();
  },
};

export const Drawer: Story = {
  name: '在项目里打开 #236',
  parameters: { url: paths.deck(selected) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /^打开 #236 / }));
    const drawer = within(await canvas.findByRole('dialog', { name: 'Issue 详情' }));
    await expect(await drawer.findByRole('button', { name: '开工' })).toBeVisible();
    await expect(drawer.queryByText(/Signal Box/)).toBeNull();
  },
};

export const DrawerDependencies: Story = {
  name: '编辑正文时按编号添加依赖，取消正文后仍可撤销依赖',
  parameters: { url: paths.deck(selected) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /^打开 #241 / }));
    const drawer = within(await canvas.findByRole('dialog', { name: 'Issue 详情' }));
    await userEvent.click(await drawer.findByRole('button', { name: '编辑描述' }));
    await userEvent.keyboard('草稿');
    await userEvent.click(drawer.getByRole('button', { name: '添加依赖' }));
    await userEvent.type(await drawer.findByRole('combobox'), '#233');
    await drawer.findByRole('option', { name: /#233/ });
    await userEvent.keyboard('{Enter}');
    await drawer.findByRole('button', { name: '撤销' });
    await userEvent.click(drawer.getByRole('button', { name: '取消' }));
    const added = drawer.getByRole('button', { name: /^#233 / });
    expect(added).toBeVisible();
    await userEvent.click(drawer.getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(added).not.toBeInTheDocument());
  },
};

export const DrawerExecution: Story = {
  name: '执行过的 Issue：只说在 Signal Box 里看，依赖和新建的 Issue 在抽屉里打开',
  parameters: { url: paths.deck(selected) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const drawer = async () => within(await canvas.findByRole('dialog', { name: 'Issue 详情' }));
    await userEvent.click(await canvas.findByRole('button', { name: /^打开 #220 / }));
    await expect(await (await drawer()).findByText('会话和排队在 Signal Box 里看')).toBeVisible();
    await expect((await drawer()).getByText('#220 的会话「规划」').closest('a')).toBeNull();
    await userEvent.click((await drawer()).getByRole('button', { name: '关掉 Issue' }));
    await expect((await drawer()).getByRole('group', { name: '关掉 Issue' })).toBeVisible();
    await expect(canvasElement.querySelectorAll('a[href^="/v1"]')).toHaveLength(0);
    await userEvent.click((await drawer()).getByRole('button', { name: '#241 Issue 列表按标签筛选' }));
    await (await drawer()).findByRole('button', { name: '编辑标题' });
    await expect((await drawer()).getByRole('button', { name: '编辑标题' })).toHaveTextContent('Issue 列表按标签筛选');
    await userEvent.click((await drawer()).getByRole('button', { name: /^#236 Issue 全文搜索/ }));
    await waitFor(async () =>
      expect((await drawer()).getByRole('button', { name: '编辑标题' })).toHaveTextContent('Issue 全文搜索'),
    );
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(canvas.getByRole('button', { name: /^打开 #236 / })).toHaveFocus());
  },
};

export const Filter: Story = {
  name: '左栏筛选：按标题和编号找，清空后恢复折叠，各范围各自保留，记新 Issue 就清空',
  parameters: { url: paths.deck(selected) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = () => canvas.findByRole('textbox', { name: '筛选 Issue' });
    const row = (number: number) => canvas.queryByRole('button', { name: new RegExp('^打开 #' + number + ' ') });
    const fold = (name: string | RegExp) => canvas.findByRole('button', { name });
    await userEvent.click(await fold('正在进行'));
    expect(row(236)).toBeNull();

    await userEvent.type(await box(), ' 搜索');
    await waitFor(() => expect(row(238)).toBeNull());
    expect(row(236)).toBeVisible();
    await expect(await fold('已关掉的 · 1')).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(row(233)).toBeVisible());
    expect(canvas.queryByRole('button', { name: /^全部已关掉的/ })).toBeNull();

    await userEvent.clear(await box());
    await userEvent.type(await box(), '#241');
    await waitFor(() => expect(row(236)).toBeNull());
    expect(row(241)).toBeVisible();
    await userEvent.type(await box(), '9');
    await canvas.findByText('没有匹配「#2419」的 Issue');

    await userEvent.keyboard('{Escape}');
    await expect(await box()).toHaveValue('');
    await waitFor(() => expect(row(238)).toBeVisible());
    await expect(await fold('正在进行')).toHaveAttribute('aria-expanded', 'false');
    await expect(await fold(/^全部已关掉的/)).toHaveAttribute('aria-expanded', 'false');

    await userEvent.type(await box(), '重连');
    await waitFor(() => expect(row(241)).toBeNull());
    await userEvent.click(await canvas.findByRole('link', { name: /^全部/ }));
    await waitFor(async () => expect(await box()).toHaveValue(''));
    await waitFor(() => expect(row(88)).toBeVisible());
    await storyRouter.current!.navigate(-1);
    await waitFor(async () => expect(await box()).toHaveValue('重连'));
    await waitFor(() => expect(row(238)).toBeVisible());
    expect(row(241)).toBeNull();

    await userEvent.type(canvas.getByRole('textbox', { name: '写一句话开工，或者记成 Issue' }), '整理索引');
    await userEvent.click(canvas.getByRole('button', { name: /^记成 Issue/ }));
    await canvas.findByRole('button', { name: /^打开 #\d+ 整理索引/ });
    await expect(await box()).toHaveValue('');
  },
};

export const Menu: Story = {
  name: '键盘打开总菜单',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = await canvas.findByRole('button', { name: '导航与账号' });
    trigger.focus();
    await userEvent.keyboard('{ArrowDown}');
    await canvas.findByRole('menuitem', { name: /Signal Box 旧版 · 1 件等你/ });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await expect(await canvas.findByRole('menuitem', { name: '退出登录' })).toBeVisible();
    const items = canvas.getAllByRole('menuitem');
    const community = canvas.getByRole('menuitem', { name: /^Discord 社区/ });
    await expect(community).toHaveAttribute('href', COMMUNITY_URL);
    await expect(community).toHaveAttribute('target', '_blank');
    const entry = canvas.getByRole('menuitem', { name: '反馈与建议' });
    await expect(items.indexOf(community)).toBe(items.indexOf(entry) - 1);

    await userEvent.click(entry);
    const page = within(document.body);
    await userEvent.click(await page.findByRole('button', { name: /^提功能建议/ }));
    const idea = within(await page.findByRole('dialog', { name: '提功能建议' }));
    await expect(idea.getByRole('link', { name: '去 GitHub 填写' })).toHaveAttribute('href', ideaUrl);
    await expect(idea.getByLabelText('复制范围').textContent).toBe(ideaTemplate);
    await userEvent.click(idea.getByRole('button', { name: '‹ 返回' }));
    await userEvent.click(await page.findByRole('button', { name: /^反馈问题或提问/ }));
    const problem = within(await page.findByRole('dialog', { name: '反馈问题' }));
    await expect(problem.getByRole('button', { name: 'GitHub 公开反馈' })).toHaveAttribute('aria-pressed', 'true');
    await expect(problem.getByRole('button', { name: '邮件私下排查' })).toBeVisible();
  },
};

export const CmdBar: Story = {
  name: '⌘K：换 tab 时一个都不动，排序、分组和类型记着，退格回到「全部」，Esc 回到写了一半的字，Enter 去答题；⌘P 去 Project，⌘O 到输入框',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    const input = await canvas.findByRole('textbox', { name: '写一句话开工，或者记成 Issue' });
    await userEvent.type(input, '写到一半');
    const bar = (name: string) => page.findByRole('dialog', { name });
    const rows = () => page.getAllByRole('option').map((row) => row.querySelector('.nm')!.textContent);

    await expect(await shortcut('k')).toBe(true);
    const waits = within(await bar('等你处理'));
    await expect(waits.getByRole('combobox')).toHaveFocus();
    const tabs = () => waits.getAllByRole('tab');
    await expect(tabs().map((tab) => tab.textContent)).toEqual(['全部3', 'Questions1', 'Flags1', 'Artifacts0']);
    const places = () => tabs().map((tab) => [tab.getBoundingClientRect().x, tab.getBoundingClientRect().width]);
    const before = places();
    const chosen = () => tabs().findIndex((tab) => tab.ariaSelected === 'true');
    for (const at of [1, 2, 3, 0]) {
      await userEvent.keyboard('{Tab}');
      await expect(chosen()).toBe(at);
      await expect(places()).toEqual(before);
    }
    const newest = rows();
    await expect(await shortcut('.')).toBe(true);
    await expect(rows()).toEqual([...newest].reverse());
    await expect(await shortcut('g')).toBe(true);
    await expect(waits.getByRole('group', { name: 'Issue 全文搜索' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await expect(input).toHaveFocus();
    await expect(input).toHaveValue('写到一半');

    await shortcut('k');
    const again = within(await bar('等你处理'));
    await expect(again.getByRole('button', { name: '从旧到新' })).toBeVisible();
    await expect(again.getByRole('button', { name: '按 Coordinator 分组' })).toHaveAttribute('aria-pressed', 'true');

    // Left on Flags, it opens on them, and says so where the words go; Backspace is the way back to all.
    await userEvent.keyboard('{Tab}{Tab}{Escape}');
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await shortcut('k');
    const flags = within(await bar('等你处理'));
    await expect(flags.getByRole('tab', { selected: true })).toHaveTextContent('Flags');
    await expect(flags.getByRole('combobox', { name: '在 Flags 里找等你处理的事' })).toHaveFocus();
    await userEvent.keyboard('{Backspace}');
    await expect(flags.getByRole('tab', { selected: true })).toHaveTextContent('全部');
    await expect(flags.getByRole('combobox', { name: '找等你处理的事' })).toHaveFocus();

    // Another key of the bar takes its place.
    await shortcut('p');
    await bar('Project');
    await userEvent.keyboard('notes{Enter}');
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toBe(paths.deck('p-notes')));
    await expect(page.queryByRole('dialog')).toBeNull();
    await expect(await shortcut('o')).toBe(true);
    await waitFor(() => expect(canvas.getByRole('textbox', { name: '写一句话开工，或者记成 Issue' })).toHaveFocus());
    // Not here: the browser's own find.
    await expect(await shortcut('f')).toBe(false);

    await shortcut('k');
    await bar('等你处理');
    await userEvent.keyboard('分词{Enter}');
    await expect(await canvas.findByRole('region', { name: '回答问题' }, { timeout: 4000 })).toBeVisible();
  },
};

/** One nobody works on, and one that only looks so: it waits for a reminder. */
const quiet = (id: string, title: string, minutes: number, projectId = selected) => {
  const row = freshCoordinator(
    id,
    projectId,
    'dev_local',
    { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' },
    new Date(fromSearch(minutes)),
  );
  row.script = 'none';
  row.demo.work.title = title;
  // Ended now: 最近结束的 lists the last seven days.
  row.demo.now = new Date();
  return row;
};
const reminded = quiet('c-ci', '等 CI 修好再合并', -200);
reminded.demo.reminders = [
  { id: 'R1', dueAt: '2026-12-23T01:30:00.000Z', text: '看 CI 修好没有', createdAt: reminded.createdAt },
];

export const EndRow: Story = {
  name: '在列表里结束：没在做事的直接结束，留在原处能重新打开；会打断事情的先确认',
  parameters: {
    url: paths.deck(),
    world: { ...populated, coordinators: [...populated.coordinators!, quiet('c-docs', '整理 API 文档', -100), reminded] },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const list = within(await canvas.findByRole('region', { name: '进行中的 Coordinator' }));
    const more = (title: string) => list.findByRole('button', { name: `「${title}」的操作` });
    const titles = () => list.getAllByRole('link').map((row) => row.getAttribute('title'));
    const ends = () => server.coordinatorWrites.filter(({ call }) => call === 'end').map(({ id }) => id);
    const chooseEnd = async (title: string) => {
      (await more(title)).focus();
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(canvas.getByRole('menuitem', { name: '静音通知' })).toHaveFocus());
      await userEvent.keyboard('{End}');
      await waitFor(() => expect(canvas.getByRole('menuitem', { name: '结束' })).toHaveFocus());
      await userEvent.keyboard('{Enter}');
    };

    // By the keyboard alone: the focus goes from ⋯ to 重新打开 in the same place, and back.
    await more('整理 API 文档');
    const before = titles();
    const row = list.getByRole('link', { name: /整理 API 文档/ });
    await chooseEnd('整理 API 文档');
    const again = await list.findByRole('button', { name: '重新打开' });
    await waitFor(() => expect(again).toHaveFocus());
    await expect(row).toHaveTextContent('刚刚结束');
    await expect(titles()).toEqual(before);
    await expect(ends()).toEqual(['c-docs']);
    await userEvent.keyboard('{Enter}');
    await waitFor(async () => expect(await more('整理 API 文档')).toHaveFocus());
    await expect(row).not.toHaveTextContent('刚刚结束');
    await expect(titles()).toEqual(before);

    await chooseEnd('搜索的性能基线');
    const asked = await canvas.findByRole('dialog', { name: '结束「搜索的性能基线」？' });
    await expect(asked).toHaveTextContent('还有 1 个 Worker 在工作，会被停下：bench。');
    await waitFor(() => expect(within(asked).getByRole('button', { name: '结束' })).toHaveFocus());
    await userEvent.tab({ shift: true });
    await expect(within(asked).getByRole('button', { name: '取消' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(async () => expect(await more('搜索的性能基线')).toHaveFocus());
    await expect(canvas.queryByRole('dialog')).toBeNull();

    // What it is doing cannot be read: it is not ended, and says why.
    server.world.answers.getCoordinator = { fail: { status: 500, code: 'internal_error', message: '服务器出错' } };
    await chooseEnd('等 CI 修好再合并');
    await expect(await list.findByRole('alert')).toHaveTextContent('结束没成功：服务器出错');
    delete server.world.answers.getCoordinator;
    await chooseEnd('等 CI 修好再合并');
    await expect(await canvas.findByRole('dialog')).toHaveTextContent(/的提醒不会响：「看 CI 修好没有」/);
    await expect(list.queryByRole('alert')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(canvas.queryByRole('dialog')).toBeNull());
    await expect(titles()).toEqual(before);
    await expect(ends()).toEqual(['c-docs']);
  },
};

export const EndGrouped: Story = {
  name: '按 Project 分组时结束一个：它是这组里唯一的，组和别的行都留在原处',
  parameters: {
    url: paths.deck(),
    // Between two of vibench's, so that its group is not the last.
    world: {
      ...populated,
      coordinators: [...populated.coordinators!, quiet('c-font', '换正文字体', 200, 'p-notes'), quiet('c-old', '更新依赖', -900, 'blog')],
    },
  },
  beforeEach: () => localStorage.setItem(DECK_COORDINATORS_KEY, '{"group":true,"order":"new","folded":[]}'),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const section = await canvas.findByRole('region', { name: '进行中的 Coordinator' });
    const list = listParts(section, '按 Project 分组');
    await waitFor(() => expect(list.groups()).toEqual(['notes-site', 'vibench', 'blog']));
    const before = list.rows();
    (await within(section).findByRole('button', { name: '「换正文字体」的操作' })).focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(canvas.getByRole('menuitem', { name: '静音通知' })).toHaveFocus());
    await userEvent.keyboard('{End}');
    await waitFor(() => expect(canvas.getByRole('menuitem', { name: '结束' })).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(within(section).getByRole('button', { name: '重新打开' })).toHaveFocus());
    await expect(within(section).getByRole('group', { name: 'notes-site' })).toHaveTextContent('刚刚结束');
    await expect(list.groups()).toEqual(['notes-site', 'vibench', 'blog']);
    await expect(list.rows()).toEqual(before);
  },
};

export const QuotaAlerts: Story = {
  name: '在列表里关掉、打开额度提醒；配置里没有规则的没有这一项',
  parameters: {
    url: paths.deck(),
    world: {
      ...populated,
      coordinators: [
        ...populated.coordinators!,
        alerting(quiet('c-docs', '整理 API 文档', -100)),
        quiet('c-plain', '更新依赖', -120),
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const list = within(await canvas.findByRole('region', { name: '进行中的 Coordinator' }));
    const items = async (title: string) => {
      const more = await list.findByRole('button', { name: `「${title}」的操作` });
      more.focus();
      await userEvent.keyboard('{Enter}');
      return (await canvas.findAllByRole('menuitem')).map((item) => item.textContent);
    };
    const closed = () => waitFor(() => expect(canvas.queryByRole('menu')).toBeNull());
    const choose = async (name: string) => {
      await userEvent.click(canvas.getByRole('menuitem', { name }));
      await closed();
    };
    const sent = () => server.coordinatorWrites.map(({ call, id, quotaAlerts }) => ({ call, id, quotaAlerts }));

    await expect(await items('更新依赖')).toEqual(['静音通知', '结束']);
    await userEvent.keyboard('{Escape}');
    await closed();

    await expect(await items('整理 API 文档')).toEqual(['静音通知', '关闭额度提醒', '结束']);
    await choose('关闭额度提醒');
    await waitFor(() => expect(sent()).toEqual([{ call: 'update', id: 'c-docs', quotaAlerts: false }]));
    await waitFor(async () => {
      const shown = await items('整理 API 文档');
      if (shown[1] !== '打开额度提醒') await userEvent.keyboard('{Escape}');
      expect(shown).toEqual(['静音通知', '打开额度提醒', '结束']);
    });

    server.world.answers.updateCoordinator = { fail: { status: 500, code: 'internal_error', message: '服务器出错' } };
    await choose('打开额度提醒');
    await expect(await list.findByRole('alert')).toHaveTextContent('打开额度提醒没成功：服务器出错');
    delete server.world.answers.updateCoordinator;
    await expect(await items('整理 API 文档')).toEqual(['静音通知', '打开额度提醒', '结束']);
  },
};

export const Mute: Story = {
  name: '在列表里静音通知：键盘进二级菜单选时长，名字后面出现标记；换时长、取消；存不上时说为什么',
  parameters: { url: paths.deck(), world: atNoon(populated) },
  beforeEach: noonClock,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const list = within(await canvas.findByRole('region', { name: '进行中的 Coordinator' }));
    const more = await list.findByRole('button', { name: '「搜索的性能基线」的操作' });
    const row = list.getByRole('link', { name: /搜索的性能基线/ });
    const mark = () => within(row).queryByRole('img', { name: /^通知已静音/ });
    const closed = () => waitFor(() => expect(canvas.queryByRole('menu')).toBeNull());
    const choices = () => canvas.getAllByRole('menuitemradio');
    const height = row.getBoundingClientRect().height;

    // By the keyboard alone, in and out of the second menu.
    more.focus();
    await userEvent.keyboard('{Enter}');
    const item = await canvas.findByRole('menuitem', { name: '静音通知' });
    await waitFor(() => expect(item).toHaveFocus());
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(choices()[0]).toHaveFocus());
    await userEvent.keyboard('{ArrowLeft}');
    await waitFor(() => expect(item).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(choices()[0]).toHaveFocus());
    await expect(choices().map((each) => each.textContent!.replace(/\d\d:\d\d$/, '…'))).toEqual([
      '30 分钟到 …',
      '1 小时到 …',
      '4 小时到 …',
      '到早上 8 点明天 …',
      '一直静音直到取消',
    ]);
    await expect(choices().every((each) => each.ariaChecked === 'false')).toBe(true);
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await closed();
    await waitFor(() => expect(mark()).toHaveAccessibleName(/^通知已静音，到今天 13:\d\d$/));
    const until = mark()!.ariaLabel!.slice(-5);
    await expect(row).toHaveTextContent(`静音到 ${until}`);
    await expect(row.getBoundingClientRect().height).toBe(height);
    await waitFor(() => expect(more).toHaveFocus());

    // By the mouse or a finger: a press opens it too.
    await userEvent.click(more);
    await userEvent.click(await canvas.findByRole('menuitem', { name: `已静音 到 ${until}` }));
    await waitFor(() => expect(choices().map((each) => each.ariaChecked)).toEqual(['false', 'true', 'false', 'false', 'false']));
    server.world.answers.updateCoordinator = { fail: { status: 500, code: 'internal_error', message: '服务器出错' } };
    await userEvent.click(choices()[4]!);
    await expect(await list.findByRole('alert')).toHaveTextContent('没有静音：服务器出错');
    await expect(row).toHaveTextContent(`静音到 ${until}`);
    delete server.world.answers.updateCoordinator;
    await userEvent.click(more);
    await userEvent.click(await canvas.findByRole('menuitem', { name: `已静音 到 ${until}` }));
    await userEvent.click(await canvas.findByRole('menuitemradio', { name: /^一直静音/ }));
    await waitFor(() => expect(row).toHaveTextContent('一直静音'));
    await expect(list.queryByRole('alert')).toBeNull();

    await closed();
    await userEvent.click(more);
    await userEvent.click(await canvas.findByRole('menuitem', { name: '已静音 直到取消' }));
    await userEvent.click(await canvas.findByRole('menuitem', { name: '取消静音' }));
    await waitFor(() => expect(mark()).toBeNull());
    await expect(row).not.toHaveTextContent('静音');
    await expect(server.coordinatorWrites.map(({ id, noticeMute }) => [id, noticeMute])).toEqual([
      ['c-bench', { until: expect.any(String) }],
      ['c-bench', { until: null }],
      ['c-bench', { until: null }],
      ['c-bench', null],
    ]);
  },
};

export const Empty: Story = {
  name: '空的 Project',
  parameters: { url: paths.deck('recipe-box') },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('没有在等你的事')).toBeVisible();
    await expect(await canvas.findByText(/^没有 open 的 Issue/)).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: '筛选 Issue' })).toBeVisible();
    await expect(canvas.getByRole('region', { name: '开工与记事' })).toBeVisible();
  },
};

export const None: Story = {
  name: '还没有 Project',
  parameters: { world: world({ projects: [] }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: '先添加一个 Project' });
    await expect(canvas.getAllByRole('button', { name: '添加 Project' })).toHaveLength(2);
    await expect(canvas.queryByRole('region', { name: '开工与记事' })).toBeNull();
  },
};
