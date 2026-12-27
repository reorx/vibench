import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { WORKER_HANDBACK } from '@vibench/prompts';
import { paths } from '@/app/paths.ts';
import { VIEW_SETTINGS_KEY } from '@/features/coordinator/ViewSettings.tsx';
import type { AuthMismatchItem } from '@/lib/api/types.ts';
import { AUTH_MISMATCH } from '@/lib/claude-provider.ts';
import { applyRead, emptyThreadCache } from '@/lib/coordinator-thread-cache.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import {
  idle,
  itemsOf,
  question,
  routerCall,
  routerReply,
  systemEvent,
  task,
  userMentions,
  userSays,
  userTalks,
  worker,
  workerReply,
  workerMessage,
  workerWrite,
  working,
} from '@/storybook/coordinator/build.ts';
import { threadPageView } from '@/storybook/coordinator/project.ts';
import { demoEnd, demoRename, demoRetry, demoSend, takeQueued } from '@/storybook/coordinator/work-demo.ts';
import { appStart, recordAdvance } from '@/storybook/coordinator/home-demo.ts';
import { coordinatorOf, notifyRouter, playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { storyRouter } from '@/storybook/route.ts';
import { queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import {
  BASH_ID,
  bashCoordinator,
  coordinatorWorld,
  LONG_ID,
  longCoordinator,
  longWorld,
  QUEUED_ID,
  queuedWorld,
  upgradedWorld,
} from '@/storybook/scenes/coordinators.ts';
import { ISSUES_ID, issuesCoordinator, PROJECT_ISSUES } from '@/storybook/scenes/coordinator-issues.ts';
import { CoordinatorsPage } from './CoordinatorsPage.tsx';

// Coordinator 的两个页面走应用的路由和数据层，连 FakeServer（src/storybook/fake-server/coordinators.ts）：
// 首页、新建、说话、看 Task 和 Worker、改名、重试、End 和 Reopen。Router 和 Worker 接下来做什么由
// 故事放出（advance），照 Server 的做法推给页面。页面组件的演示见「Coordinator/工作页」「Coordinator/首页」。

const meta = {
  title: 'Coordinator/页面',
  id: 'coordinator-pages',
  component: CoordinatorsPage,
  parameters: { url: paths.newCoordinator(), world: coordinatorWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };

/** A line of the system in the Thread by all its words: the Worker names in it are buttons of their own. */
const talkLine = (name: string) => (_: string, element: Element | null) =>
  !!element?.matches('.th-sys > span') && !!element.textContent?.startsWith(`你开始和 ${name} 直接谈`);

const line = (words: string) => (_: string, element: Element | null) =>
  !!element?.matches('.th-row .t, .th-sys > span') && element.textContent === words;

/** The next step of a Coordinator's demo, as the server would push it. */
function advance(id: string): void {
  playCoordinator(server, id, recordAdvance(coordinatorOf(server, id).script));
}

const idInAddress = () => storyRouter.current!.state.location.pathname.split('/').at(-1)!;

async function workPage(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
  return {
    canvas,
    thread,
    left: canvas.getByRole('complementary', { name: 'Coordinator 的 component' }),
    workers: canvas.getByRole('complementary', { name: 'Workers' }),
    input: () => within(thread).getByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' }),
    title: () =>
      within(thread).getByRole('button', { expanded: false, name: /Coordinator|页脚|发布|全文搜索|进程登记/ }),
  };
}

const bashPage = { url: paths.coordinator(BASH_ID), world: coordinatorWorld({ coordinators: [bashCoordinator()] }) };

export const BashProcessing: Story = {
  tags: ['!test'],
  name: '可以读项目 · 第一轮处理中的两次 Bash 调用',
  parameters: bashPage,
  play: async ({ canvasElement }) => {
    const { thread } = await workPage(canvasElement);
    const block = await within(thread).findByRole('article', { name: '第 1 块' });
    await expect(within(block).getByText(/open_flag F1/)).toHaveTextContent(/open_flag F1 · Bash ls .* · Bash cat /);
    await expect(thread.querySelectorAll('.th > .tool')).toHaveLength(0);
  },
};

export const BashReply: Story = {
  name: '可以读项目 · 回复到达后 Bash 调用留在原来的工具行',
  parameters: bashPage,
  play: async ({ canvasElement }) => {
    const { thread } = await workPage(canvasElement);
    const line = await within(thread).findByText(/open_flag F1/);
    const before = line.textContent;
    playCoordinator(server, BASH_ID, () => bashCoordinator(true).demo);
    await within(thread).findByText(/已核对工作区/, undefined, LONG);
    await expect(within(thread).getByText(/open_flag F1/).textContent).toBe(before);
  },
};

function showToolsOnly() {
  localStorage.setItem(VIEW_SETTINGS_KEY, JSON.stringify({ thought: false, tools: true }));
}

export const Journey: Story = {
  beforeEach: showToolsOnly,
  name: '首页 → 新建 → 说话 → Worker → 改名 → End → 回首页 → Reopen',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const list = await canvas.findByRole('complementary', { name: '所有 Coordinator' }, LONG);
    const inbox = canvas.getByRole('main', { name: '等你处理' });
    await expect(await within(list).findByText('Issue 全文搜索', undefined, LONG)).toBeVisible();
    // The stopped Router and its blocking Flag wait.
    await waitFor(() => expect(within(inbox).getByText('2', { selector: '.n' })).toBeVisible(), LONG);

    // A project on an offline device says why and cannot be picked.
    await userEvent.click(within(list).getByRole('button', { name: '新建 Coordinator' }));
    const projects = await canvas.findByRole('menu', { name: '选项目' });
    const offline = await within(projects).findByRole('menuitem', { name: /mobile-app/ });
    await waitFor(() => expect(offline).toBeDisabled(), LONG);
    await expect(offline).toHaveTextContent('Orbit 离线');
    await userEvent.click(within(projects).getByRole('menuitem', { name: /notes-site/ }));

    // The empty work page of the new one.
    const page = await workPage(canvasElement);
    await expect(await within(page.thread).findByText('对 Coordinator 说要做的事', undefined, LONG)).toBeVisible();
    await expect(within(page.thread).getByText('notes-site · Atlas · ~/code/notes-site')).toBeVisible();
    const id = idInAddress();

    // The words go exactly as typed and wait for the Router.
    const words = '给站点的页脚加上最后更新时间  ';
    await userEvent.type(page.input(), `  ${words}{Enter}`);
    await waitFor(() => expect(page.input()).toHaveValue(''), LONG);
    await expect(server.coordinatorWrites.at(-1)).toEqual({ call: 'send', id, text: `  ${words}` });
    await expect(await within(page.thread).findByRole('region', { name: '排着' }, LONG)).toHaveTextContent(
      words.trim(),
    );

    // The Router names it and adds a Task; then opens a Worker.
    advance(id);
    await waitFor(() => expect(page.title()).toHaveTextContent('页脚显示最后更新时间'), LONG);
    await expect(await within(page.left).findByText('页脚显示最后一次提交的日期', undefined, LONG)).toBeVisible();
    advance(id);
    const busy = await within(page.workers).findByRole('region', { name: '工作中' }, LONG);
    await expect(busy).toHaveTextContent('Read templates/footer.html');
    await userEvent.click(within(busy).getByRole('button', { name: /footer-date/ }));
    await expect(
      await within(page.workers).findByText('做 T1：页脚显示最后一次提交的日期', undefined, LONG),
    ).toBeVisible();
    await expect(storyRouter.current!.state.location.search).toBe('?worker=footer-date');

    // The open session goes on as the Worker works; its steps fold.
    await waitFor(() => expect(server.subscribed('as_footer-date')).toBe(true), LONG);
    advance(id);
    await expect(await within(page.workers).findByText(/日期取/, undefined, LONG)).toBeVisible();
    await expect(
      within(page.workers).getByRole('button', { name: /Edit footer\.html, build\.mjs.*4 步/ }),
    ).toBeVisible();
    await userEvent.click(within(page.workers).getByRole('button', { name: 'Workers' }));
    await expect(await within(page.workers).findByRole('region', { name: '空闲' }, LONG)).toHaveTextContent(
      'footer-date',
    );
    advance(id);
    await waitFor(() => expect(page.thread.textContent).toContain('T1 改成 submitted'), LONG);

    // Rename: the user's name sticks, here and on the home page.
    await userEvent.click(page.title());
    await userEvent.click(await canvas.findByRole('button', { name: '改名' }));
    const rename = canvas.getByRole('form', { name: '改名' });
    await userEvent.clear(within(rename).getByRole('textbox', { name: '名字' }));
    await userEvent.type(within(rename).getByRole('textbox', { name: '名字' }), '页脚日期{Enter}');
    await waitFor(() => expect(page.title()).toHaveTextContent('页脚日期'), LONG);

    // The demo script advanced several minutes. Catch the fake Server up before Deck reads recent rows.
    server.now(coordinatorOf(server, id).demo.now.toISOString());
    // End with a draft left unsent. There is no Deck origin, so return to the Coordinator's project.
    await userEvent.type(page.input(), '提交一下');
    await userEvent.click(page.title());
    await userEvent.click(await canvas.findByRole('button', { name: 'End' }));
    await userEvent.click(
      within(await canvas.findByRole('dialog', { name: 'End 这个 Coordinator' })).getByRole('button', { name: 'End' }),
    );
    const home = await canvas.findByRole('region', { name: '进行中的 Coordinator' }, LONG);
    await expect(storyRouter.current!.state.location.pathname).toBe(paths.deck('p-notes'));
    await userEvent.click(await within(home).findByRole('button', { name: '最近结束的 · 1' }, LONG));
    await userEvent.click(within(home).getByRole('link', { name: /页脚日期/ }));
    const again = await workPage(canvasElement);
    await expect(await within(again.thread).findByText('已经 end，只能看', undefined, LONG)).toBeVisible();
    await expect(
      within(again.thread).queryByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' }),
    ).toBeNull();
    await expect(await within(again.thread).findByText('这个 Coordinator end 了', undefined, LONG)).toBeVisible();
    await userEvent.click(await within(again.thread).findByRole('button', { name: 'Reopen' }, LONG));
    await waitFor(() => expect(again.input()).toHaveValue('提交一下'), LONG);
    await userEvent.type(again.input(), '{Enter}');
    await expect(await within(again.thread).findByRole('region', { name: '排着' }, LONG)).toHaveTextContent('提交一下');
  },
};

const longStart = '  Work on #130.\n**原样** `代码` ' + '原文'.repeat(12000) + '结尾  ';

function deckThreadWorld() {
  const record = issuesCoordinator();
  record.notifyRouter = true;
  const at = record.demo.now.toISOString();
  const { id, title, number } = PROJECT_ISSUES[0]!;
  const prefix = 'Work on #123.';
  const first = userSays(1, at, prefix + '\n\n' + longStart, 1);
  first.deckStart = {
    firstSeq: 1,
    issues: [{ id, number, title }],
    prefixEnd: prefix.length,
    userTextStart: prefix.length + 2,
  };
  record.issueIds = [id];
  record.demo.work.entries = [
    first,
    routerReply(2, at, 1, '交给 guide 处理。'),
    workerWrite(3, at, 'guide', 'set_issue_state', { issue: 123, state: 'open' }, '#123 is already open. No change.', [
      '#123',
    ]),
  ];
  return coordinatorWorld({ coordinators: [record], issues: PROJECT_ISSUES });
}

function peerWorld() {
  const record = issuesCoordinator();
  const at = record.demo.now.toISOString();
  record.demo.work.workers = [...record.demo.work.workers, worker('builder', idle(at))];
  record.demo.work.entries = [
    workerMessage(1, at, { who: 'guide', id: 'as_guide', n: 1 }, 1, '接口已经提交，请保留测试。', {
      who: 'builder',
      id: 'as_builder',
      n: 1,
    }),
  ];
  return coordinatorWorld({ coordinators: [record], issues: PROJECT_ISSUES });
}

export const PeerMessage: Story = {
  name: 'Worker 互发消息',
  parameters: { url: paths.coordinator(ISSUES_ID), world: peerWorld() },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const label = await page.findByText('发给', undefined, LONG);
    const row = within(label.closest('.worker-message') as HTMLElement);
    await expect(row.getByRole('button', { name: 'guide' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'builder' })).toBeVisible();
  },
};
export const DeckThread: Story = {
  name: '带 Issue 的首条和全文、改状态工具、回合中的通知',
  parameters: { url: paths.coordinator(ISSUES_ID), world: deckThreadWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const thread = within(page.thread);
    await expect(await thread.findByText('系统附加', undefined, LONG)).toBeVisible();
    await expect(page.thread.querySelector('.th-tags')).toHaveTextContent('#123Issue 全文搜索');
    await expect(page.thread.querySelector('.th-prefix')).toHaveTextContent('Work on #123.');
    const message = () => page.thread.querySelector('.ub')?.textContent;
    await expect(message()?.startsWith('  Work on #130.\n')).toBe(true);
    await waitFor(() => expect(message()).toContain('结尾'), LONG);
    expect(message()).toContain('**原样** `代码`');
    await thread.findByRole('button', { name: '查看 #130' });
    await userEvent.click(thread.getByRole('button', { name: /查看全文/ }));
    const dialog = await within(document.body).findByRole('dialog', { name: '你发的消息' });
    await expect(dialog.querySelector('[data-message-text]')?.textContent).toBe(longStart);
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await expect(await thread.findByRole('button', { name: /guide.*#123.*打开/ }, LONG)).toHaveAttribute(
      'aria-haspopup',
      'dialog',
    );
    await userEvent.click(within(page.thread.querySelector<HTMLElement>('.th-tags')!).getByRole('button'));
    const detail = await within(document.body).findByRole('dialog', { name: 'Issue #123' });
    await userEvent.click(within(detail).getByRole('button', { name: '关闭详情' }));
    await waitFor(() => expect(detail).not.toBeInTheDocument());
    notifyRouter(server, ISSUES_ID, { who: 'guide', n: 1, id: 'as_guide' }, 1, '  还有一处\n等我核实  ');
    const queued = await thread.findByRole('region', { name: '排着' }, LONG);
    await expect(queued).toHaveTextContent('回合中发出，当时仍在工作');
    await expect(queued.querySelector('.full')?.textContent).toBe('  还有一处\n等我核实  ');
    await userEvent.click(within(queued).getByRole('button', { name: 'guide' }));
    await waitFor(() => expect(storyRouter.current!.state.location.search).toBe('?worker=guide&workerSession=1'), LONG);
    await userEvent.click(within(page.left).getByRole('button', { name: 'Home' }));
    await page.canvas.findByRole('region', { name: '等你处理' }, LONG);
    await expect(storyRouter.current!.state.location.pathname).toBe(paths.deck('p-vibench'));
  },
};

export const EndedByUpgrade: Story = {
  name: '系统升级时结束的：Thread 上说清楚，能 Reopen',
  parameters: { url: paths.coordinator('c-search'), world: upgradedWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const said = '系统升级，这个 Coordinator 已结束，可以 Reopen';
    await expect(await within(page.thread).findByText(said, undefined, LONG)).toBeVisible();
    await expect(within(page.thread).getByText('已经 end，只能看')).toBeVisible();
    await userEvent.click(within(page.thread).getByRole('button', { name: 'Reopen' }));
    await expect(await within(page.thread).findByText('Reopen 了，接着做', undefined, LONG)).toBeVisible();
    await waitFor(() => expect(page.input()).toBeVisible(), LONG);
  },
};

export const RetryFromInbox: Story = {
  name: '从「等你处理」进停下的 Router，重试',
  parameters: { url: paths.deck() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const inbox = await canvas.findByRole('region', { name: '等你处理' }, LONG);
    await userEvent.click(await within(inbox).findByRole('link', { name: /Coordinator 停下了/ }, LONG));
    const page = await workPage(canvasElement);
    await expect(storyRouter.current!.state.location.search).toBe('?focus=router');
    const bar = await within(page.thread).findByRole('status', { name: 'Coordinator 的状态' }, LONG);
    await expect(bar).toHaveTextContent('overloaded_error');
    await userEvent.click(within(bar).getByRole('button', { name: '重试' }));
    await waitFor(
      () => expect(within(page.thread).queryByRole('status', { name: 'Coordinator 的状态' })).toBeNull(),
      LONG,
    );
    await expect(within(page.thread).getByText('处理中', { selector: '.th-live span' })).toBeVisible();
    advance('c-proc');
    await waitFor(() => expect(page.thread.textContent).toContain('F2 还挡着'), LONG);
  },
};

function authMismatchWorld() {
  const held = appStart().coordinators.find((record) => record.id === 'c-search')!;
  const at = held.createdAt;
  const record = (sessionId: string): AuthMismatchItem => ({
    id: 100,
    sessionId,
    seq: null,
    turn: 1,
    createdAt: at,
    updatedAt: at,
    kind: 'auth_mismatch',
    provider: 'api',
    authSource: 'oauth',
  });
  const choice = { agent: 'claude' as const, provider: 'api' as const, model: 'claude-sonnet-5-5', effort: null };
  held.defaults = { router: choice, default: choice };
  const { work, sessions } = held.demo;
  const previous = { n: 1, id: 'as_router_previous' };
  const current = { n: 2, id: 'as_router' };
  held.demo = {
    ...held.demo,
    work: {
      ...work,
      router: {
        ...work.router,
        // What it was opened with is the projection's to say (project.ts).
        session: current as typeof work.router.session,
        sessions: [previous, current],
        state: 'stopped',
        reason: { code: 'start_failed', entry: 1, errorCode: 'claude_api_transport_unprotected', final: true },
        authSource: 'oauth',
        authMismatch: true,
      },
      workers: work.workers.map((worker) =>
        worker.name === 'search-api' ? { ...worker, provider: 'api', authSource: 'oauth', authMismatch: true } : worker,
      ),
    },
    sessions: {
      ...sessions,
      [previous.id]: [record(previous.id)],
      'as_search-api': [...(sessions['as_search-api'] ?? []), record('as_search-api')],
    },
  };
  return coordinatorWorld({ coordinators: [held] });
}

export const SubscriptionWarning: Story = {
  tags: ['!test'],
  name: 'Router 选了订阅，实际用的是 API Key',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld(({ router }) => ({
      router: { ...router, authSource: 'ANTHROPIC_API_KEY', authMismatch: true },
    })),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Coordinator 没有用 Claude 订阅', undefined, LONG)).toBeVisible();
    await expect(canvas.getByRole('alert')).toHaveTextContent('可能按 API 计费');
  },
};

export const ClaudeAuthentication: Story = {
  name: 'Router 认证告警可关闭，来源改变再提醒，重试换会话后只看当前状态',
  parameters: { url: paths.coordinator('c-search'), world: authMismatchWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const thread = within(page.thread);
    const title = 'Coordinator 没有用你配置的 API Key';
    await expect(await thread.findByText(title, undefined, LONG)).toBeVisible();
    await expect(thread.getByRole('alert')).toHaveTextContent('实际用的是 Claude OAuth');
    await userEvent.click(thread.getByRole('button', { name: '关闭 Coordinator 认证告警' }));
    await expect(thread.queryByText(title)).toBeNull();

    await storyRouter.current!.navigate(paths.newCoordinator());
    await page.canvas.findByRole('complementary', { name: '所有 Coordinator' }, LONG);
    queryClient.removeQueries({ queryKey: queryKeys.coordinator('c-search'), exact: true });
    await storyRouter.current!.navigate(paths.coordinator('c-search'));
    const reopened = await workPage(canvasElement);
    const current = within(reopened.thread);
    const stopped = await current.findByRole('status', { name: 'Coordinator 的状态' }, LONG);
    await expect(stopped).toHaveTextContent('owner Unix socket');
    await expect(current.queryByText(title)).toBeNull();
    await userEvent.click(reopened.title());
    const menu = await current.findByRole('dialog', { name: 'Coordinator 的菜单' });
    await expect(within(menu).getByRole('region', { name: '当前会话' })).toHaveTextContent('用 Claude API');
    await userEvent.click(current.getByRole('button', { name: '关掉菜单' }));

    playCoordinator(server, 'c-search', (demo) => ({
      ...demo,
      work: { ...demo.work, router: { ...demo.work.router, authSource: 'none' } },
    }));
    await expect(await current.findByText(title, undefined, LONG)).toBeVisible();
    await expect(current.getByRole('alert')).toHaveTextContent('Claude 没有报告用了哪个 API Key');
    await userEvent.click(within(stopped).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(current.queryByText(title)).toBeNull(), LONG);
    await expect(current.queryByLabelText('Coordinator 配置')).toBeNull();

    const workers = within(reopened.workers);
    await userEvent.click(await workers.findByRole('button', { name: /search-api/ }, LONG));
    await userEvent.click(await workers.findByRole('button', { name: 'search-api 的信息' }));
    const config = within(await workers.findByRole('region', { name: 'Worker 配置' }));
    await expect(config.getByText(/^Claude API/)).toBeVisible();
    await expect(config.getByText(AUTH_MISMATCH)).toBeVisible();
    await waitFor(() => expect(workers.getAllByText(AUTH_MISMATCH)).toHaveLength(3), LONG);
    playCoordinator(server, 'c-search', (demo) => ({
      ...demo,
      work: {
        ...demo.work,
        workers: demo.work.workers.map((worker) =>
          worker.name === 'search-api' ? { ...worker, authSource: 'apiKeyHelper', authMismatch: false } : worker,
        ),
      },
    }));
    await waitFor(() => expect(config.queryByText(AUTH_MISMATCH)).toBeNull(), LONG);
    await expect(config.queryByText(/实际认证来源/)).toBeNull();
    await expect(await workers.findByText(AUTH_MISMATCH)).toBeVisible();
  },
};

export const NotThere: Story = {
  name: '读不到的 Coordinator：说明原因，能回列表',
  parameters: { url: paths.coordinator('crd_gone') },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('读不到这个 Coordinator', undefined, LONG)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Home' }));
    await expect(await canvas.findByRole('region', { name: '进行中的 Coordinator' }, LONG)).toBeVisible();
  },
};

export const ListFails: Story = {
  name: '列表读不到：说原因，能再读',
  parameters: {
    world: coordinatorWorld({
      answers: { listCoordinators: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert', undefined, LONG)).toHaveTextContent(
      '读不到Coordinator 列表：服务器出错',
    );
    delete server.world.answers.listCoordinators;
    await userEvent.click(canvas.getByRole('button', { name: '再读一次' }));
    await expect(await canvas.findByText('Issue 全文搜索', { selector: '.t1' }, LONG)).toBeVisible();
  },
};

/** The page back in front: what the catch-up reads on, with no push and no new connection. */
const comeBack = () => document.dispatchEvent(new Event('visibilitychange'));

export const MissedCreation: Story = {
  name: '漏推送：别处新建的那条，回到前台时出现',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const list = await canvas.findByRole('complementary', { name: '所有 Coordinator' }, LONG);
    await within(list).findByText('Issue 全文搜索', undefined, LONG);
    const connections = server.streamUrls.length;
    server.quietly((world) => {
      const [first] = world.coordinators!;
      const made = structuredClone(first!);
      made.id = 'crd_elsewhere';
      made.demo.work.title = '在别处新建的';
      world.coordinators!.push(made);
    });
    await expect(within(list).queryByText('在别处新建的')).toBeNull();
    comeBack();
    await expect(await within(list).findByText('在别处新建的', undefined, LONG)).toBeVisible();
    await expect(server.streamUrls).toHaveLength(connections);
  },
};

export const MissedLastUpdate: Story = {
  name: '漏推送：打开着的 Worker 的最后一次更新，回到前台时原位补上',
  parameters: { url: `${paths.coordinator('c-search')}?worker=search-api` },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await expect(await within(page.workers).findByText('工作中', { selector: '.live span' }, LONG)).toBeVisible();
    await userEvent.click(within(page.workers).getByRole('button', { name: /Write.*Read.*2 步/ }));
    const step = () => within(page.workers).getAllByRole('button', { name: /Edit query\.ts/ });
    await expect(step()).toHaveLength(1);
    await waitFor(() => expect(server.subscribed('as_search-api')).toBe(true), LONG);
    // The same item changes and nothing is pushed.
    playCoordinator(
      server,
      'c-search',
      (demo) => ({
        ...demo,
        sessions: {
          ...demo.sessions,
          'as_search-api': demo.sessions['as_search-api']!.map((item) =>
            item.kind === 'tool_call' && item.state === 'running'
              ? { ...item, state: 'error', updatedAt: '2026-12-03T07:30:00.000Z' }
              : item,
          ),
        },
      }),
      { quiet: true },
    );
    await expect(within(page.workers).queryByText('失败')).toBeNull();
    comeBack();
    await expect(await within(page.workers).findByText('失败', undefined, LONG)).toBeVisible();
    await expect(step()).toHaveLength(1);
  },
};

/** Both sessions number their items from 1. */
export const SameItemIds: Story = {
  // 不预读列表中的思考，让第一个被扣住的请求来自打开的会话。
  beforeEach: showToolsOnly,
  name: '两个 Worker 的 item 数字相同；换人时晚到的回包只写原来那条',
  parameters: {
    url: paths.coordinator('c-search'),
    world: coordinatorWorld({ answers: { listCoordinatorWorkerItems: { holdResponse: true } } }),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const open = async (name: RegExp) =>
      userEvent.click((await within(page.workers).findAllByRole('button', { name }, LONG))[0]!);
    await open(/search-index/);
    await waitFor(() => expect(server.responseHeld('listCoordinatorWorkerItems')).toBe(true), LONG);
    delete server.world.answers.listCoordinatorWorkerItems;
    await userEvent.click(within(page.workers).getByRole('button', { name: 'Workers' }));
    await open(/search-api/);
    // The first session's page lands only now, with the other one on screen.
    server.releaseResponse('listCoordinatorWorkerItems');
    await expect(
      await within(page.workers).findByText('做 T3：搜索接口和排序，等 T2 的表', undefined, LONG),
    ).toBeVisible();
    await expect(within(page.workers).queryByText('做 T2：建 FTS5 索引表和迁移')).toBeNull();
    await userEvent.click(within(page.workers).getByRole('button', { name: 'Workers' }));
    await open(/search-index/);
    await expect(await within(page.workers).findByText('做 T2：建 FTS5 索引表和迁移', undefined, LONG)).toBeVisible();
    await expect(within(page.workers).queryByText('做 T3：搜索接口和排序，等 T2 的表')).toBeNull();
  },
};

/** Switching Workers changes what the open connection pushes: no new connection, nothing else read again. */
export const SwitchWorkers: Story = {
  name: '换 Worker 五次：推送连接始终是同一条，Thread 不重读',
  parameters: { url: paths.coordinator('c-search') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await waitFor(() => expect(stream.state).toBe('open'), LONG);
    await waitFor(() => expect(sync.coordinators.thread('c-search').verified).toBe(12), LONG);
    const connections = server.streamUrls.length;
    const threadReads = server.threadReads.length;
    const workers = [
      ['search-index', 'as_search-index', '做 T2：建 FTS5 索引表和迁移'],
      ['search-api', 'as_search-api', '做 T3：搜索接口和排序，等 T2 的表'],
    ] as const;
    for (let turn = 0; turn < 5; turn++) {
      const [name, sessionId, first] = workers[turn % 2]!;
      if (turn > 0) await userEvent.click(within(page.workers).getByRole('button', { name: 'Workers' }));
      await userEvent.click((await within(page.workers).findAllByRole('button', { name: new RegExp(name) }, LONG))[0]!);
      await expect(await within(page.workers).findByText(first, undefined, LONG)).toBeVisible();
      await waitFor(() => expect(server.subscribed(sessionId)).toBe(true), LONG);
      await expect(server.subscribed(workers[(turn + 1) % 2]![1])).toBe(false);
    }
    await expect(server.streamUrls).toHaveLength(connections);
    await expect(server.threadReads).toHaveLength(threadReads);
    await expect(stream.state).toBe('open');
  },
};

const scroller = (thread: HTMLElement) => thread.querySelector<HTMLElement>('.scroll')!;
/** Where a bubble sits below the top of the Thread's scroller. */
const offsetOf = (thread: HTMLElement, words: string) =>
  within(thread).getByText(words).getBoundingClientRect().top - scroller(thread).getBoundingClientRect().top;

export const OlderKeepsPlace: Story = {
  name: '往前翻：已读的位置不动',
  parameters: { url: `${paths.coordinator(LONG_ID)}?worker=long`, world: longWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await within(page.thread).findByText('第 60 个回答', undefined, LONG);
    await expect(within(page.thread).queryByText('第 1 个问题')).toBeNull();
    scroller(page.thread).scrollTop = 0;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const before = offsetOf(page.thread, '第 36 个问题');
    await userEvent.click(within(page.thread).getByRole('button', { name: '更早的' }));
    await within(page.thread).findByText('第 11 个问题', undefined, LONG);
    await waitFor(() => expect(Math.abs(offsetOf(page.thread, '第 36 个问题') - before)).toBeLessThanOrEqual(2));
  },
};

/** What a tab holds that has only read an early stretch of the Thread. */
function historyOnly(): void {
  const page = threadPageView(longCoordinator(), { after: 0, limit: 30 }, 0);
  queryClient.setQueryData(
    queryKeys.coordinatorThread(LONG_ID),
    applyRead(emptyThreadCache(), { gen: 0, ...page, covers: [1, 30], tail: false }),
  );
}

export const HistoryOnly: Story = {
  name: '只载了历史：新内容只提示，位置不动；点提示读到新增',
  parameters: { url: paths.coordinator(LONG_ID), world: longWorld() },
  beforeEach: historyOnly,
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const newer = await within(page.thread).findByRole('button', { name: '有新内容，读到最新' }, LONG);
    await within(page.thread).findByText('第 15 个回答');
    scroller(page.thread).scrollTop = 200;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const place = scroller(page.thread).scrollTop;
    playCoordinator(server, LONG_ID, (demo) => ({
      ...demo,
      work: {
        ...demo.work,
        entries: [...demo.work.entries, userSays(121, '2026-12-03T08:00:00.000Z', '离线时写的话')],
      },
    }));
    // The new watermark is known; nothing past the history held is read for it.
    const reads = server.threadReads.length;
    await waitFor(() => expect(sync.coordinators.thread(LONG_ID).lastSeq).toBe(121), LONG);
    await expect(server.threadReads).toHaveLength(reads);
    await expect(within(page.thread).queryByText('离线时写的话')).toBeNull();
    await expect(scroller(page.thread).scrollTop).toBe(place);
    await userEvent.click(newer);
    await expect(await within(page.thread).findByText('离线时写的话', undefined, LONG)).toBeVisible();
    await expect(within(page.thread).getByText('第 15 个回答')).toBeInTheDocument();
    await expect(within(page.thread).getByRole('button', { name: '读出来' })).toBeInTheDocument();
    await expect(within(page.thread).queryByRole('button', { name: '有新内容，读到最新' })).toBeNull();
  },
};

export const QueuedGap: Story = {
  name: '排着的话跨着缺页：缺口有入口，点了读到中段',
  parameters: { url: paths.coordinator(QUEUED_ID), world: queuedWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const queued = await within(page.thread).findByRole('region', { name: '排着' }, LONG);
    // The latest page, then the stopped block's: two stretches with 51–70 between them.
    await within(queued).findByText('排着的第 50 条', undefined, LONG);
    await within(queued).findByText('排着的第 71 条', undefined, LONG);
    await expect(within(queued).queryByText('排着的第 60 条')).toBeNull();
    await userEvent.click(within(queued).getByRole('button', { name: '读出来' }));
    await expect(await within(queued).findByText('排着的第 60 条', undefined, LONG)).toBeVisible();
    await expect(within(queued).getByText('排着的第 70 条')).toBeInTheDocument();
    await expect(within(page.thread).queryByRole('button', { name: '读出来' })).toBeNull();
    await expect(queued.querySelectorAll('.ub')).toHaveLength(119);
  },
};

export const EndFromDeck: Story = {
  name: '从全部项目进入，收到 End 成功回执才回全部项目',
  parameters: {
    url: paths.deck(),
    world: coordinatorWorld({ answers: { endCoordinator: { holdResponse: true } } }),
  },
  play: async ({ canvasElement }) => {
    const home = await within(canvasElement).findByRole('region', { name: '进行中的 Coordinator' }, LONG);
    await userEvent.click(await within(home).findByRole('link', { name: /Issue 全文搜索/ }, LONG));
    const page = await workPage(canvasElement);
    await userEvent.click(page.title());
    await userEvent.click(await page.canvas.findByRole('button', { name: 'End' }));
    const dialog = await page.canvas.findByRole('dialog', { name: 'End 这个 Coordinator' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'End' }));
    await waitFor(() => expect(server.responseHeld('endCoordinator')).toBe(true), LONG);
    await within(page.thread).findByText('已经 end，只能看', undefined, LONG);
    await expect(storyRouter.current!.state.location.pathname).toBe(paths.coordinator('c-search'));
    server.releaseResponse('endCoordinator');
    await page.canvas.findByRole('region', { name: '进行中的 Coordinator' }, LONG);
    await expect(storyRouter.current!.state.location.pathname).toBe(paths.deck());
  },
};

export const EndRefused: Story = {
  name: 'End 没成功：说清原因，页面照旧可用',
  parameters: {
    url: paths.coordinator('c-search'),
    world: coordinatorWorld({
      answers: { endCoordinator: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    }),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await within(page.thread).findByRole('button', { name: /Issue 全文搜索/ }, LONG));
    await userEvent.click(await page.canvas.findByRole('button', { name: 'End' }));
    await userEvent.click(
      within(await page.canvas.findByRole('dialog', { name: 'End 这个 Coordinator' })).getByRole('button', {
        name: 'End',
      }),
    );
    await expect(await within(page.thread).findByRole('alert', undefined, LONG)).toHaveTextContent(
      'End 没成功：服务器出错',
    );
    await expect(page.input()).toBeVisible();
  },
};

/** Nothing is on its way once the page has checked up to the end: only a push can bring what follows. */
export const PushOnly: Story = {
  name: '只靠推送：别处做的改动，页面自己读到',
  parameters: { url: paths.coordinator('c-search') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await waitFor(() => expect(stream.state).toBe('open'), LONG);
    await waitFor(() => expect(sync.coordinators.thread('c-search').verified).toBe(12), LONG);
    const connections = server.streamUrls.length;
    const reads = server.threadReads.length;
    playCoordinator(server, 'c-search', (demo) => demoSend(demoRename(demo, '别处改的名字'), '别处说的话'));
    await waitFor(() => expect(page.thread).toHaveTextContent('别处改的名字'), LONG);
    await expect(await within(page.thread).findByRole('region', { name: '排着' }, LONG)).toHaveTextContent(
      '别处说的话',
    );
    // No new connection came in between: the push alone had it read again.
    await expect(server.streamUrls).toHaveLength(connections);
    await expect(server.threadReads.length).toBeGreaterThan(reads);
  },
};

const NOT_LOCAL = '当前 Coordinator 只支持 Server 所在的设备';
const refusedCreation = () =>
  coordinatorWorld({
    answers: {
      createCoordinator: { fail: { status: 422, code: 'coordinator_device_not_local', message: NOT_LOCAL } },
    },
  });

/** 「新建 Coordinator」, then the project; what comes back is the menu, still where the pick was made. */
async function pickProject(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const list = await canvas.findByRole('complementary', { name: '所有 Coordinator' }, LONG);
  const trigger = within(list).getByRole('button', { name: '新建 Coordinator' });
  await userEvent.click(trigger);
  const menu = await canvas.findByRole('menu', { name: '选项目' });
  const notes = await within(menu).findByRole('menuitem', { name: /notes-site/ }, LONG);
  await userEvent.click(notes);
  return { canvas, list, trigger, menu, notes };
}

export const CreateRefused: Story = {
  name: '新建被拒：在选的那个项目下说清原因，Esc 退回，原因留在首页',
  parameters: { world: refusedCreation() },
  play: async ({ canvasElement }) => {
    const { canvas, list, trigger, menu, notes } = await pickProject(canvasElement);
    const why = await within(menu).findByRole('alert', undefined, LONG);
    await expect(why).toHaveTextContent(`没有建成：${NOT_LOCAL}`);
    await expect(why.previousElementSibling).toBe(notes);
    await expect(notes).toHaveAccessibleDescription(`没有建成：${NOT_LOCAL}`);
    await expect(canvas.getAllByRole('alert')).toHaveLength(1);
    await expect(notes).toHaveFocus();
    await expect(notes).not.toHaveAttribute('aria-disabled', 'true');
    // What the page knows on its own still reads where it did.
    await expect(within(menu).getByRole('menuitem', { name: /mobile-app/ })).toHaveTextContent('Orbit 离线');
    await userEvent.keyboard('{Escape}');
    await expect(canvas.queryByRole('menu', { name: '选项目' })).toBeNull();
    await expect(trigger).toHaveFocus();
    await expect(within(list).getByRole('alert')).toHaveTextContent(`没有建成：${NOT_LOCAL}`);
  },
};

export const CreateProviderRefused: Story = {
  tags: ['!test'],
  name: '新建被拒：指出需要 Claude API Key 的 Worker 角色',
  parameters: {
    world: coordinatorWorld({
      answers: {
        createCoordinator: {
          fail: {
            status: 409,
            code: 'claude_api_key_missing',
            message: 'review、verify 的默认 Agent 是 Claude。请先配置 Claude API Key',
          },
        },
      },
    }),
  },
  play: async ({ canvasElement }) => {
    const { menu } = await pickProject(canvasElement);
    const why = await within(menu).findByRole('alert', undefined, LONG);
    await expect(why).toHaveTextContent('review、verify 的默认 Agent 是 Claude。');
    await expect(why).toHaveTextContent('请到 Signal Box 的 Agents 页配置');
  },
};

export const CreateAfterRefusal: Story = {
  name: '新建被拒后纠正再点：直接进空工作页',
  parameters: { world: refusedCreation() },
  play: async ({ canvasElement }) => {
    const { menu, notes } = await pickProject(canvasElement);
    await within(menu).findByRole('alert', undefined, LONG);
    delete server.world.answers.createCoordinator;
    await userEvent.click(notes);
    const page = await workPage(canvasElement);
    await expect(await within(page.thread).findByText('对 Coordinator 说要做的事', undefined, LONG)).toBeVisible();
    await expect(within(page.thread).getByText('notes-site · Atlas · ~/code/notes-site')).toBeVisible();
  },
};

export const CreateInFlight: Story = {
  name: '新建在途：不能再点，焦点留在选项上，Esc 能退回',
  parameters: { world: coordinatorWorld({ answers: { createCoordinator: { holdResponse: true } } }) },
  play: async ({ canvasElement }) => {
    const { canvas, trigger, menu, notes } = await pickProject(canvasElement);
    await waitFor(() => expect(server.responseHeld('createCoordinator')).toBe(true), LONG);
    await expect(notes).toHaveTextContent('正在新建');
    await expect(notes).toHaveAttribute('aria-disabled', 'true');
    await expect(notes).toHaveFocus();
    await userEvent.click(notes);
    await userEvent.click(within(menu).getByRole('menuitem', { name: /vibench/ }));
    await expect(server.coordinatorWrites).toEqual([{ call: 'create', id: 'p-notes' }]);
    await userEvent.keyboard('{Escape}');
    await expect(canvas.queryByRole('menu', { name: '选项目' })).toBeNull();
    await expect(trigger).toHaveFocus();
    await expect(trigger).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(trigger);
    await expect(canvas.queryByRole('menu', { name: '选项目' })).toBeNull();
    delete server.world.answers.createCoordinator;
    server.releaseResponse('createCoordinator');
    const page = await workPage(canvasElement);
    await expect(await within(page.thread).findByText('对 Coordinator 说要做的事', undefined, LONG)).toBeVisible();
  },
};

// 10a（kb/plans/coordinator/web.md「10a 这一批的界面」）：Router 不再自动重试、等额度要人来管、Worker
// 连着失败到线、advisor 换会话、标题菜单里的读项目和换 Router 会话。

/** c-search changed by `change`, the only Coordinator on the server besides the other two of appStart. */
function searchWorld(
  change: (work: ReturnType<typeof appStart>['coordinators'][number]['demo']['work']) => object,
  held: Pick<ReturnType<typeof appStart>['coordinators'][number], 'defaults'> = {},
) {
  const coordinators = appStart().coordinators.map((record) =>
    record.id === 'c-search'
      ? {
          ...record,
          ...held,
          script: 'none' as const,
          demo: { ...record.demo, work: { ...record.demo.work, ...change(record.demo.work) } },
        }
      : record,
  );
  return coordinatorWorld({ coordinators });
}

/** c-proc's Router gave up on its batch: the bar says so and offers both ways on. */
async function gaveUpBar(canvasElement: HTMLElement) {
  const page = await workPage(canvasElement);
  const bar = await within(page.thread).findByRole('status', { name: 'Coordinator 的状态' }, LONG);
  await expect(bar).toHaveTextContent('Coordinator 停下了，要你处理');
  await expect(bar).toHaveTextContent('程序不再自动重试。');
  await expect(within(bar).getByRole('button', { name: '重试' })).toBeVisible();
  await expect(within(bar).getByRole('button', { name: '换一条会话再试' })).toBeVisible();
  return { page, bar };
}

export const RouterGaveUp: Story = {
  tags: ['!test'],
  name: 'Router 不再自动重试：红色「要你处理」，重试或换一条会话再试',
  parameters: { url: paths.coordinator('c-proc') },
  play: async ({ canvasElement }) => {
    await gaveUpBar(canvasElement);
  },
};

export const RouterGaveUpSwitch: Story = {
  name: 'Router 不再自动重试时换一条会话再试：当场换，接着处理',
  parameters: { url: paths.coordinator('c-proc') },
  play: async ({ canvasElement }) => {
    const { page, bar } = await gaveUpBar(canvasElement);
    await userEvent.click(within(bar).getByRole('button', { name: '换一条会话再试' }));
    await waitFor(
      () => expect(within(page.thread).queryByRole('status', { name: 'Coordinator 的状态' })).toBeNull(),
      LONG,
    );
    await expect(server.coordinatorWrites.at(-1)).toMatchObject({ call: 'switch-router', id: 'c-proc' });
  },
};

/** c-proc, where a new Router session cannot be opened (the isolated directory cannot be made). */
function heldSwitchWorld() {
  const coordinators = appStart().coordinators.map((record) =>
    record.id === 'c-proc' ? { ...record, routerStartFails: '隔离目录给不出来' } : record,
  );
  return coordinatorWorld({ coordinators });
}

export const RouterSwitchHeld: Story = {
  name: 'Router 换会话没开出来：不说换好了，说要求还留着和为什么',
  parameters: { url: paths.coordinator('c-proc'), world: heldSwitchWorld() },
  play: async ({ canvasElement }) => {
    const { page, bar } = await gaveUpBar(canvasElement);
    await userEvent.click(within(bar).getByRole('button', { name: '换一条会话再试' }));
    const held =
      '没换成：新会话没有开出来（Coordinator 没有启动起来：隔离目录给不出来）。换会话的要求还留着，下一次开出新会话时换过去。';
    await expect(await within(page.thread).findByText(held, undefined, LONG)).toBeVisible();
    await userEvent.click(page.title());
    const menu = await page.canvas.findByRole('dialog', { name: 'Coordinator 的菜单' });
    await expect(within(menu).getByText('当前会话，下一批话会送进新的一条')).toBeVisible();
    await expect(within(menu).queryByRole('button', { name: '换一条会话' })).toBeNull();
    await expect(page.canvas.queryByText('已换到新会话，正在接着处理。')).toBeNull();
  },
};

export const RouterSwitchHeldFromMenu: Story = {
  name: '标题菜单换会话没开出来：菜单里如实说，还可以再换',
  parameters: { url: paths.coordinator('c-proc'), world: heldSwitchWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(page.title());
    const menu = await page.canvas.findByRole('dialog', { name: 'Coordinator 的菜单' });
    await userEvent.click(within(menu).getByRole('button', { name: '换一条会话' }));
    await expect(await within(menu).findByText(/^没换成：新会话没有开出来/, undefined, LONG)).toBeVisible();
    await expect(within(menu).queryByText('已换到新会话，正在接着处理。')).toBeNull();
    await expect(within(menu).getByRole('button', { name: '换一条会话' })).toBeEnabled();
    // An automatic retry later opens a new session: the request is gone, and so are the words about it.
    playCoordinator(server, 'c-proc', (demo) => demoRetry(demo));
    await waitFor(() => expect(within(menu).queryByText(/^没换成/)).toBeNull(), LONG);
    await expect(within(menu).getByRole('button', { name: '换一条会话' })).toBeEnabled();
    // Another tab or device asks again, the menu still open: that request is not the one that failed (KI-159).
    playCoordinator(server, 'c-proc', (demo) => ({
      ...demo,
      work: { ...demo.work, router: { ...demo.work.router, switchRequested: true } },
    }));
    await expect(await within(menu).findByText('当前会话，下一批话会送进新的一条', undefined, LONG)).toBeVisible();
    await expect(within(menu).queryByText(/^没换成/)).toBeNull();
    await expect(within(menu).queryByRole('alert')).toBeNull();
  },
};

export const RouterSwitchRefusedInMenu: Story = {
  name: '标题菜单换会话被拒：错误提示一直留着',
  parameters: {
    url: paths.coordinator('c-search'),
    world: coordinatorWorld({
      answers: {
        switchCoordinatorRouter: { fail: { status: 409, code: 'coordinator_ended', message: 'Coordinator 已结束' } },
      },
    }),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(page.title());
    const menu = await page.canvas.findByRole('dialog', { name: 'Coordinator 的菜单' });
    await userEvent.click(within(menu).getByRole('button', { name: '换一条会话' }));
    const alert = await within(menu).findByRole('alert', undefined, LONG);
    // A push after it (the Router's state moves on) leaves the error where it is.
    playCoordinator(server, 'c-search', (demo) => ({
      ...demo,
      work: { ...demo.work, router: { ...demo.work.router, switchRequested: false } },
    }));
    await expect(alert).toBeVisible();
  },
};

export const UsageNeedsYou: Story = {
  tags: ['!test'],
  name: 'Router 等额度要你处理：首页标红，进去说读不出时间',
  parameters: {
    world: searchWorld((work) => ({
      router: {
        ...work.router,
        state: 'waiting',
        reason: { code: 'usage_limit', entry: 9, manual: true, manualReason: 'reset_unknown', resetsAt: null },
      },
    })),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const list = await canvas.findByRole('complementary', { name: '所有 Coordinator' }, LONG);
    await expect(
      await within(list).findByRole('button', { name: /全文搜索.*Coordinator 在等额度/ }, LONG),
    ).toBeVisible();
    const inbox = canvas.getByRole('main', { name: '等你处理' });
    await userEvent.click(
      await within(inbox).findByRole('button', { name: /Coordinator 在等额度.*读不出额度什么时候恢复/ }, LONG),
    );
    const page = await workPage(canvasElement);
    const bar = await within(page.thread).findByRole('status', { name: 'Coordinator 的状态' }, LONG);
    await expect(bar).toHaveTextContent('Coordinator 在等额度，要你处理');
    await expect(bar).toHaveTextContent('读不出额度什么时候恢复。恢复之后点重试。');
    await expect(within(bar).getByRole('button', { name: '重试' })).toBeVisible();
    await expect(within(bar).queryByRole('button', { name: '换一条会话再试' })).toBeNull();
  },
};

export const FailingWorker: Story = {
  tags: ['!test'],
  name: 'Worker 连着失败到线：列表和会话里说停止自动拉起，要求过的换会话也不说生效',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld((work) => ({
      workers: work.workers.map((held) =>
        held.name === 'search-api'
          ? {
              ...held,
              state: {
                state: 'error',
                since: held.state!.since,
                reason: {
                  kind: 'process_failed',
                  error: { message: '进程启动后立即退出（code 1）' },
                  returnsOnMessage: false,
                },
              },
              failing: true,
              failStreak: 3,
              activity: null,
              // An advisor that was asked to switch before it hit the cap: its next input is refused all the same.
              role: 'advisor',
              fullContext: true,
              switchRequested: true,
            }
          : held,
      ),
    })),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const failed = await workers.findByRole('region', { name: '出错' }, LONG);
    await expect(failed).toHaveTextContent('连着失败 3 次，已停止自动拉起');
    await userEvent.click(within(failed).getByRole('button', { name: /search-api/ }));
    await expect(await workers.findByRole('alert')).toHaveTextContent(
      '这个 Worker 连着失败了 3 次（最近一次：进程启动后立即退出（code 1）），程序不会再拉它起来。',
    );
    await expect(workers.queryByRole('button', { name: '换一条会话' })).toBeNull();
    await expect(page.workers).not.toHaveTextContent('已要求换会话');
  },
};

const HELPER_AT = new Date(Date.now() - 4 * 60_000).toISOString();

export const WorkerDisplay: Story = {
  name: '桌面列表置顶，信息卡改色、恢复默认和取消置顶',
  parameters: { url: paths.coordinator('c-search'), world: coordinatorWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const row = await workers.findByRole('button', { name: /search-api/ }, LONG);
    await userEvent.hover(row);
    await userEvent.click(within(row.parentElement!).getByRole('button', { name: '置顶' }));
    const pinned = await workers.findByRole('region', { name: '置顶' }, LONG);
    await userEvent.click(within(pinned).getByRole('button', { name: /search-api/ }));
    const name = await workers.findByRole('button', { name: 'search-api 的信息' });
    await userEvent.click(name);
    const palette = workers.getByRole('button', { name: /更改名字颜色/ });
    const pageBody = within(document.body);
    await userEvent.click(palette);
    await userEvent.click(await pageBody.findByRole('radio', { name: '青' }));
    await waitFor(() => expect(name.querySelector('[data-wc]')).toHaveAttribute('data-wc', 'teal'));
    await waitFor(() => expect(palette).toHaveAttribute('aria-expanded', 'false'));
    await userEvent.click(palette);
    await userEvent.click(await pageBody.findByRole('radio', { name: '默认' }));
    await waitFor(() => expect(name.querySelector('[data-wc]')).toBeNull());
    await userEvent.click(workers.getByRole('button', { name: '取消置顶' }));
    await workers.findByRole('button', { name: '置顶' });
    await userEvent.keyboard('{Escape}');
    await userEvent.click(workers.getByRole('button', { name: 'Workers' }));
    expect(workers.queryByRole('region', { name: '置顶' })).toBeNull();
  },
};

export const AdvisorSwitch: Story = {
  name: 'advisor 换会话，当前会话下方提示下一条消息进新会话，下拉写换掉的原因',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld((work) => ({
      workers: [
        ...work.workers,
        worker('helper', idle(HELPER_AT), {
          role: 'advisor',
          fullContext: true,
          model: 'claude-fable-5-2',
          effort: null,
          observedEffort: 'xhigh',
          lastActivityAt: HELPER_AT,
          contextUsage: { usedTokens: 410_000, windowTokens: 1_000_000, percent: 41, at: HELPER_AT },
          nextInputSwitch: 'tokens',
          currentSession: { n: 2, id: 'as_helper_2' },
          sessions: [
            { n: 1, id: 'as_helper_1', startedAt: HELPER_AT, endedAt: HELPER_AT, endedReason: 'tokens' },
            { n: 2, id: 'as_helper_2', startedAt: HELPER_AT, endedAt: null, endedReason: null },
          ],
        }),
      ],
    })),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    playCoordinator(server, 'c-search', (demo) => ({
      ...demo,
      reminders: [{ id: 'R1', dueAt: minutesOn(10), text: '核对索引构建进度', createdAt: HELPER_AT }],
    }));
    await userEvent.click(await workers.findByRole('button', { name: /helper/ }, LONG));
    await userEvent.click(
      await workers.findByRole('button', { name: '查看 Worker 信息，fable-5-2，Effort xhigh，上下文 41%' }),
    );
    const picker = await workers.findByRole('combobox', { name: 'Worker 会话' });
    await expect(within(picker).getByRole('option', { name: '会话 1 · 已换（上下文用得多了）' })).toBeInTheDocument();
    await expect(within(picker).getByRole('option', { name: '会话 2（当前）' })).toBeInTheDocument();
    await expect(workers.getByText('上下文已用 410,000 token')).toBeVisible();
    const config = within(workers.getByRole('region', { name: '当前会话' }));
    await expect(config.getByText('xhigh')).toBeVisible();
    await expect(config.getByText('400K')).toBeVisible();
    await expect(config.queryByRole('slider')).toBeNull();
    await expect(config.getByText('Last')).toBeVisible();
    await expect(config.getByRole('status')).toHaveTextContent('下次派活或 @ 时换会话，直聊继续用当前会话。');
    await userEvent.click(config.getByRole('button', { name: '换一条会话' }));
    await waitFor(
      () => expect(config.getByRole('status')).toHaveTextContent('已要求换会话。下一条消息会带着简报进入新会话。'),
      LONG,
    );
    await expect(config.getByRole('button', { name: '换一条会话' })).toBeDisabled();
    await expect(server.coordinatorWrites.filter((w) => w.call === 'switch-worker')).toMatchObject([
      { name: 'helper' },
    ]);
  },
};

export const RouterRotation: Story = {
  tags: ['!test'],
  name: '自动换会话显示换前用量，菜单说明下一次自动换会话的条件',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld((work) => ({
      router: { ...work.router, session: { ...work.router.session, n: 2 } },
      entries: [
        ...work.entries,
        {
          ...systemEvent(work.entries.at(-1)!.seq + 1, work.router.since, {
            event: 'session_switched',
            who: 'router',
            from: 1,
            to: 2,
            reason: 'tokens',
            usedTokens: 306432,
          }),
          to: null,
          expects: null,
        },
      ],
    })),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await expect(
      await within(page.thread).findByText(/第 1 条会话已用 306,432 token，自动换到第 2 条会话/, undefined, LONG),
    ).toBeVisible();
    await userEvent.click(page.title());
    const menu = await page.canvas.findByRole('dialog', { name: 'Coordinator 的菜单' });
    await expect(within(menu).getByText('上下文已用 50,000 token')).toBeVisible();
    await expect(within(menu).getByText('300K')).toBeVisible();
    await expect(within(menu).getByRole('button', { name: '复制 Coordinator ID' })).toBeEnabled();
  },
};

export const RouterThreshold: Story = {
  name: '标题菜单：阈值松键才保存，精调可取消或恢复',
  parameters: { url: paths.coordinator('c-search') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(page.title());
    const menu = within(await page.canvas.findByRole('dialog', { name: 'Coordinator 的菜单' }));
    const slider = menu.getByRole('slider', { name: '自动换会话阈值' });
    const writes = () => server.coordinatorWrites.filter((w) => w.call === 'switch-threshold');
    slider.focus();
    await fireEvent.keyDown(slider, { key: 'ArrowRight' });
    await fireEvent.keyDown(slider, { key: 'ArrowRight', repeat: true });
    await expect(slider).toHaveAttribute('aria-valuenow', '302000');
    await expect(writes()).toHaveLength(0);
    await fireEvent.keyUp(slider, { key: 'ArrowRight' });
    await menu.findByText(/已保存 302K/, undefined, LONG);
    await userEvent.click(menu.getByText('302K'));
    const input = menu.getByRole('textbox', { name: '自动换会话阈值（K）' });
    await userEvent.clear(input);
    await userEvent.type(input, '40{Escape}');
    await expect(writes()).toHaveLength(1);
    await userEvent.click(menu.getByText('恢复默认'));
    await menu.findByText(/已恢复默认/, undefined, LONG);
    await expect(writes()).toHaveLength(2);
  },
};

export const RouterThresholdReceipt: Story = {
  name: '标题菜单：保存中关掉再打开，回执丢失后补读，失败保留生效值',
  parameters: {
    url: paths.coordinator('c-search'),
    world: coordinatorWorld({ answers: { setCoordinatorRouterThreshold: { holdResponse: true } } }),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const open = async () => {
      await userEvent.click(page.title());
      return within(await page.canvas.findByRole('dialog', { name: 'Coordinator 的菜单' }));
    };
    const menu = await open();
    menu.getByRole('slider').focus();
    await userEvent.keyboard('{Home}');
    await waitFor(() => expect(server.responseHeld('setCoordinatorRouterThreshold')).toBe(true), LONG);
    await userEvent.keyboard('{Escape}');
    const again = await open();
    await expect(again.getByText(/正在保存 1K/)).toBeInTheDocument();
    server.releaseResponse('setCoordinatorRouterThreshold', { status: 0, code: 'network_error', message: '断线' });
    await again.findByText(/未收到保存回执，已重新读取。当前生效的是 1K/, undefined, LONG);
    await expect(server.coordinatorWrites.filter((w) => w.call === 'switch-threshold')).toHaveLength(1);
    server.world.answers.setCoordinatorRouterThreshold = {
      fail: { status: 400, code: 'invalid_request', message: '提交的阈值无效' },
    };
    await userEvent.click(again.getByText('恢复默认'));
    await expect(await again.findByRole('alert', undefined, LONG)).toHaveTextContent(
      '保存失败，提交的阈值无效。当前生效的是 1K',
    );
  },
};

export const RouterModeAndSwitch: Story = {
  name: '标题菜单：有配置文件之前开的，换一条会话',
  parameters: { url: paths.coordinator('c-search') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(page.title());
    const menu = await page.canvas.findByRole('dialog', { name: 'Coordinator 的菜单' });
    await expect(within(menu).getByText('这是有配置文件之前开的，用的是当时的设置')).toBeVisible();
    await expect(within(menu).getByRole('button', { name: '改用配置文件' })).toBeEnabled();
    await expect(within(menu).queryByText('Guidelines')).toBeNull();
    await userEvent.click(within(menu).getByRole('button', { name: '换一条会话' }));
    await expect(await within(menu).findByText('当前会话，下一批话会送进新的一条', undefined, LONG)).toBeVisible();
    await expect(within(menu).queryByRole('button', { name: '换一条会话' })).toBeNull();
    // The menu closed, the request stays in view: the Thread's last row, said as the menu says it (A2).
    await userEvent.click(within(page.thread).getByRole('button', { expanded: true }));
    await expect(page.canvas.queryByRole('dialog', { name: 'Coordinator 的菜单' })).toBeNull();
    const request = await within(page.thread).findByText(
      '你要求给 Coordinator 换一条会话 · 下一批话生效',
      undefined,
      LONG,
    );
    await expect(request).toBeVisible();
    const rows = page.thread.querySelectorAll('[data-anchor]');
    await expect(rows[rows.length - 1]).toContainElement(request);
  },
};

// 10b: the clocks. A Worker's stall and the reminders count from now, as the page does: the world is made
// when the stories load, minutes before they run at most.
const LOADED = Date.now();
const minutesAgo = (minutes: number) => new Date(LOADED - minutes * 60_000).toISOString();
const minutesOn = (minutes: number) => new Date(LOADED + minutes * 60_000).toISOString();

export const LongRunningWorker: Story = {
  tags: ['!test'],
  beforeEach: showToolsOnly,
  name: '长回合仍有动静，列表不标停滞，会话头部显示时长',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld((work) => ({
      workers: work.workers.map((held) =>
        held.name === 'search-api'
          ? worker('search-api', working(minutesAgo(72)), {
              role: 'execute',
              longTurnSince: minutesAgo(72),
              activity: { text: 'commandExecution pnpm typecheck', since: minutesAgo(2) },
            })
          : held,
      ),
    })),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const busy = await workers.findByRole('region', { name: '工作中' }, LONG);
    const row = within(busy).getByRole('button', { name: /search-api/ });
    await expect(row).not.toHaveTextContent('停滞');
    await expect(row).toHaveTextContent('pnpm typecheck');
    await expect(row.querySelector('.tm')).not.toHaveClass('amber');
    await userEvent.click(row);
    await expect(await workers.findByText(/^这一轮已经跑了 \d+ 分钟$/, undefined, LONG)).not.toHaveClass('amber');
  },
};

export const StalledWorker: Story = {
  tags: ['!test'],
  beforeEach: showToolsOnly,
  name: '停滞的 Worker：列表第二行开头写停滞、时间琥珀色，会话头部写多久没有输出，Thread 上一句',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld((work) => ({
      workers: work.workers.map((held) =>
        held.name === 'search-api'
          ? worker('search-api', working(minutesAgo(40)), {
              role: 'execute',
              activity: { text: 'Bash ssh node.ts sqlite3 --version', since: minutesAgo(15) },
              stalled: { line: 'silent', since: minutesAgo(15) },
            })
          : held,
      ),
      entries: [
        ...work.entries,
        systemEvent(
          13,
          minutesAgo(3),
          {
            event: 'worker_stalled',
            worker: 'search-api',
            session: 1,
            line: 'silent',
            since: minutesAgo(15),
            count: 1,
            lastOutputAt: minutesAgo(15),
            activity: 'Bash ssh node.ts sqlite3 --version',
            usedTokens: null,
            tasks: ['T3'],
            backgroundOnly: false,
          },
          3,
          ['search-api', 'T3'],
        ),
        routerReply(14, minutesAgo(2), 3, 'search-api 卡在 ssh 上，先等它这条命令。'),
      ],
      blocks: [...work.blocks, { n: 3, state: 'done' }],
    })),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const busy = await workers.findByRole('region', { name: '工作中' }, LONG);
    const row = within(busy).getByRole('button', { name: /search-api/ });
    await expect(row).toHaveTextContent(/停滞Bash/);
    await expect(row.querySelector('.tm')).toHaveClass('amber');
    await expect(
      await within(page.thread).findByText(
        line('search-api 停滞：12 分钟没有输出，在做 Bash ssh node.ts sqlite3 --version'),
        undefined,
        LONG,
      ),
    ).toBeVisible();
    await userEvent.click(row);
    await expect(await workers.findByText(/^停滞 · \d+ 分钟没有输出$/, undefined, LONG)).toBeVisible();
  },
};

/** T61, T243: both Workers wait for background tasks; the oldest of one has run past the first check, the other's not. */
export const BackgroundWait: Story = {
  beforeEach: showToolsOnly,
  name: '只剩后台任务的 Worker：列表和会话头部写等后台任务，最老的任务过了检查时间就变琥珀色，Thread 写第几次检查，任务结束后消失',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld((work) => ({
      workers: [
        ...work.workers.filter((held) => held.name !== 'search-api'),
        worker('search-api', working(minutesAgo(40)), {
          role: 'execute',
          backgroundTasks: 1,
          lastTurnEndedAt: minutesAgo(15),
        }),
        worker('perf-run', working(minutesAgo(90)), {
          role: 'verify',
          backgroundTasks: 2,
          lastTurnEndedAt: minutesAgo(3),
          stalled: { line: 'turn', since: minutesAgo(75) },
        }),
      ],
      entries: [
        ...work.entries,
        systemEvent(
          13,
          minutesAgo(4),
          {
            event: 'worker_wait_check',
            worker: 'perf-run',
            session: 1,
            count: 2,
            oldestSince: minutesAgo(75),
            tasks: ['T3'],
            backgroundTaskDetails: [
              { description: 'Run the full suite', startedAt: minutesAgo(75), timedOut: false },
            ],
          },
          3,
          ['perf-run', 'T3'],
        ),
        routerReply(14, minutesAgo(2), 3, 'perf-run 的全量测试比平时久，已让它查原因。'),
      ],
      blocks: [...work.blocks, { n: 3, state: 'done' }],
    })),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const busy = await workers.findByRole('region', { name: '工作中' }, LONG);
    const short = within(busy).getByRole('button', { name: /search-api/ });
    const long = within(busy).getByRole('button', { name: /perf-run/ });
    await expect(short).toHaveTextContent(/等后台任务 · \d+ 分钟/);
    await expect(short.querySelector('.amber')).toBeNull();
    await expect(long).toHaveTextContent(/等后台任务 · 1 小时 \d+ 分/);
    await expect(long.querySelector('.amber')).toHaveTextContent(/^1 小时 \d+ 分$/);
    await expect(page.workers).not.toHaveTextContent('停滞');
    await expect(
      await within(page.thread).findByText(
        line('已让 perf-run 检查后台任务（第 2 次，最老的已运行 1 小时 11 分）'),
        undefined,
        LONG,
      ),
    ).toBeVisible();
    await userEvent.click(long);
    const head = page.workers.querySelector('.wd-state')!;
    await expect(head).toHaveTextContent(/等后台任务 · 1 小时 \d+ 分/);
    await expect(head).not.toHaveTextContent('停滞');
    await expect(head.querySelector('.amber')).toHaveTextContent(/^1 小时 \d+ 分$/);
    // The tasks are done and it goes on with a new turn: nothing is left of the wait.
    playCoordinator(server, 'c-search', (demo) => ({
      ...demo,
      work: {
        ...demo.work,
        workers: demo.work.workers.map((held) =>
          held.name === 'perf-run' ? { ...held, backgroundTasks: 0, stalled: null, interruptible: true } : held,
        ),
      },
    }));
    await waitFor(() => expect(page.workers.querySelector('.wd-state')).not.toHaveTextContent('等后台任务'));
  },
};

const ON_CODEX = { agent: 'codex', model: 'gpt-6.1-sol', effort: null } as const;

/** The Router and a Worker on Codex, neither gets an answer from the model; the Worker long enough to be stalled. */
export const CodexRetrying: Story = {
  beforeEach: showToolsOnly,
  name: 'Codex 连不上网络：Thread、Worker 列表和会话末尾写正在重连和多久，模型满载另有说法，换成 Pi 不提 ChatGPT，恢复后写回原样',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld((work) => ({
      router: {
        ...work.router,
        state: 'processing',
        since: minutesAgo(4),
        currentBlock: 3,
        retrying: { cause: 'unreachable', since: minutesAgo(3) },
      },
      workers: work.workers.map((held) =>
        held.name === 'search-api'
          ? worker('search-api', working(minutesAgo(20)), {
              role: 'execute',
              agent: 'codex',
              model: 'gpt-6.1-sol',
              interruptible: true,
              activity: { text: 'commandExecution pnpm test', since: minutesAgo(15) },
              stalled: { line: 'silent', since: minutesAgo(15) },
              retrying: { cause: 'unreachable', since: minutesAgo(14) },
            })
          : held,
      ),
      entries: [...work.entries, userSays(13, minutesAgo(4), '现在到哪一步了？', 3)],
      blocks: [...work.blocks, { n: 3, state: 'processing' }],
    }), { defaults: { router: ON_CODEX, default: ON_CODEX } }),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    // The words of the last line, without its button.
    const live = () => page.thread.querySelector('.th-live > span:not(.dots)');
    await waitFor(() => expect(live()).toHaveTextContent(/^连不上 ChatGPT，正在重连 · \d+ 分钟$/), LONG);
    await expect(within(page.thread).getByRole('button', { name: '打断' })).toBeVisible();
    await expect(live()!.querySelector('.amber')).toHaveTextContent(/^连不上 ChatGPT，正在重连$/);
    const busy = await workers.findByRole('region', { name: '工作中' }, LONG);
    const row = within(busy).getByRole('button', { name: /search-api/ });
    await expect(row).toHaveTextContent(/连不上 ChatGPT，正在重连 · \d+ 分钟/);
    await expect(row).not.toHaveTextContent(/停滞|pnpm test/);
    await expect(row.querySelector('.tm')).toHaveClass('amber');
    await userEvent.click(row);
    const end = () => page.workers.querySelector('.live');
    await waitFor(() => expect(end()).toHaveTextContent(/^连不上 ChatGPT，正在重连 · \d+ 分钟$/), LONG);
    // Whole in the column, however long it takes.
    await expect(end()!.scrollWidth).toBeLessThanOrEqual(end()!.clientWidth);

    const retry = (retrying: { cause: string; since: string } | null, agent: 'codex' | 'pi' = 'codex') =>
      playCoordinator(server, 'c-search', (demo) => ({
        ...demo,
        work: {
          ...demo.work,
          router: { ...demo.work.router, retrying },
          workers: demo.work.workers.map((held) =>
            held.name === 'search-api' ? { ...held, retrying, agent } : held,
          ),
        },
      }));
    retry({ cause: 'overloaded', since: minutesAgo(72) });
    await waitFor(() => expect(live()).toHaveTextContent(/^模型满载，正在重试 · 1 小时 \d+ 分$/), LONG);
    await waitFor(() => expect(end()).toHaveTextContent(/^模型满载，正在重试 · 1 小时 \d+ 分$/), LONG);
    // The Worker on Pi: whose service it is, is not known. The Router is on Codex still.
    retry({ cause: 'unreachable', since: minutesAgo(5) }, 'pi');
    await waitFor(() => expect(end()).toHaveTextContent(/^连不上模型服务，正在重连 · \d+ 分钟$/), LONG);
    await expect(live()).toHaveTextContent(/^连不上 ChatGPT，正在重连 · \d+ 分钟$/);
    // The model answered: nothing is left of it.
    retry(null);
    await waitFor(() => expect(live()).toHaveTextContent(/^处理中$/), LONG);
    await waitFor(() => expect(end()).toHaveTextContent(/^工作中$/), LONG);
  },
};

/** c-search with reminders the Router left, as the Server gives them: soonest due first. */
function remindersWorld(reminders: { id: string; dueAt: string; text: string }[]) {
  const coordinators = appStart().coordinators.map((record) =>
    record.id === 'c-search'
      ? {
          ...record,
          script: 'none' as const,
          demo: { ...record.demo, reminders: reminders.map((each) => ({ ...each, createdAt: minutesAgo(5) })) },
        }
      : record,
  );
  return coordinatorWorld({ coordinators });
}

/** c-search ended with a reminder still pending, after one of two lines came due and the Router took it. */
function endedRemindersWorld() {
  const coordinators = appStart().coordinators.map((record) => {
    if (record.id !== 'c-search') return record;
    const work = record.demo.work;
    const due = { id: 'R1', dueAt: minutesAgo(3), text: '看 CI 跑完没有\n跑完了就告诉我结果，先别合并' };
    const demo = {
      ...record.demo,
      reminders: [{ id: 'R2', dueAt: minutesOn(10), text: '发布前核对 CI\n只检查，不发布', createdAt: minutesAgo(5) }],
      work: {
        ...work,
        entries: [
          ...work.entries,
          systemEvent(13, minutesAgo(3), { event: 'reminder_due', reminders: [due] }, 3),
          routerReply(14, minutesAgo(2), 3, 'CI 过了，没有合并。'),
        ],
        blocks: [...work.blocks, { n: 3, state: 'done' }],
      },
    };
    return { ...record, script: 'none' as const, demo: demoEnd(demo) };
  });
  return coordinatorWorld({ coordinators });
}

export const EndedWithReminders: Story = {
  name: 'end 时还有没到点的提醒：条还在，说明先不触发、Reopen 后会叫醒 Router；两行的提醒收起时接成一行、展开看全文，到点的记录下面写全文',
  parameters: {
    url: paths.coordinator('c-search'),
    world: endedRemindersWorld(),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await expect(await within(page.thread).findByText('已经 end，只能看', undefined, LONG)).toBeVisible();
    // The one that came due: its words whole under the record, the second line too.
    const block = within(page.thread).getByRole('article', { name: '第 3 块' });
    await expect(within(block).getByText(/^看 CI 跑完没有\s+跑完了就告诉我结果，先别合并$/)).toBeVisible();
    const bar = await within(page.thread).findByRole('group', { name: 'Coordinator 留的提醒' }, LONG);
    await expect(bar).toHaveTextContent('已经 end，这些提醒先不触发；Reopen 之后，到点的会叫醒 Coordinator');
    await expect(bar).toHaveTextContent('发布前核对 CI / 只检查，不发布');
    await userEvent.click(within(bar).getByRole('button', { name: '展开' }));
    await expect(within(bar).getByText(/^发布前核对 CI\s+只检查，不发布$/)).toBeVisible();
    await expect(bar).not.toHaveTextContent(' / ');
    await userEvent.click(within(bar).getByRole('button', { name: '收起' }));
    // Reopened: the reminders go on as before, the note goes.
    await userEvent.click(within(page.thread).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(bar).not.toHaveTextContent('已经 end'), LONG);
    await expect(bar).toHaveTextContent('发布前核对 CI / 只检查，不发布');
  },
};

export const PendingReminders: Story = {
  tags: ['!test'],
  name: '三个没到点的提醒：头部下面写最近的一个和「还有 2 个」，点开列出全部、再点收起；到点的从条上消失',
  parameters: {
    url: paths.coordinator('c-search'),
    world: remindersWorld([
      { id: 'R1', dueAt: minutesOn(30), text: '看 CI 跑完没有' },
      { id: 'R3', dueAt: minutesOn(120), text: '问一下 review 有没有结论' },
      { id: 'R2', dueAt: minutesOn(60 * 26), text: '看夜里的构建' },
    ]),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const bar = await within(page.thread).findByRole('group', { name: 'Coordinator 留的提醒' }, LONG);
    await expect(bar).toHaveTextContent('看 CI 跑完没有');
    await expect(bar).not.toHaveTextContent('看夜里的构建');
    await userEvent.click(within(bar).getByRole('button', { name: '还有 2 个' }));
    await expect(bar).toHaveTextContent('问一下 review 有没有结论');
    await expect(bar).toHaveTextContent('看夜里的构建');
    await userEvent.click(within(bar).getByRole('button', { name: '收起' }));
    await expect(bar).not.toHaveTextContent('看夜里的构建');
    // The first one comes due: the Server leaves it out, the next soonest takes its place.
    playCoordinator(server, 'c-search', (demo) => ({ ...demo, reminders: demo.reminders?.slice(1) }));
    await waitFor(() => expect(bar).not.toHaveTextContent('看 CI 跑完没有'), LONG);
    await expect(within(bar).getByRole('button', { name: '还有 1 个' })).toBeVisible();
  },
};

// 直通和打断这一批（G7）：看得到。Thread 上直接谈画成一行、交回打断重新启用和取消问题各一行、@名字 的气泡；
// Workers 栏的「等你」、会话头部、会话里两种说明、带 note 的 Task 小条。

const TALK_AT = (minute: number) => new Date(Date.UTC(2026, 11, 3, 7, minute)).toISOString();

/** A turn of a Worker's that only the user's words in its session caused: for no one but the user. */
const hiddenReply = (seq: number, minute: number, name: string, reply: string) => ({
  ...workerReply(seq, TALK_AT(minute), name, reply),
  expects: null,
});

/** c-search after the user interrupted search-api, wrote it with @name, talked with search-index and handed it back. */
function directTalkWorld() {
  return searchWorld((work) => ({
    workers: [
      ...work.workers,
      worker('fts-probe', idle(TALK_AT(40)), {
        role: 'advisor',
        fullContext: true,
        takeover: { since: TALK_AT(30), talked: true },
      }),
    ],
    entries: [
      ...work.entries,
      systemEvent(13, TALK_AT(21), { event: 'interrupt_requested', worker: 'search-api' }, 3, ['search-api']),
      userMentions(14, TALK_AT(21), 'search-api', '@search-api 先停一下，等 T2 的迁移在 node 上验过再接着写', 3),
      routerReply(15, TALK_AT(22), 3, '好，search-api 先停着，等你在 node 上验完迁移。'),
      userTalks(16, TALK_AT(24), 'search-index', 'T2 的迁移在 node 上跑一下看看', true),
      hiddenReply(17, 27, 'search-index', '在 node 上跑过了，SQLite 3.45 带 FTS5，迁移没问题。'),
      userTalks(18, TALK_AT(28), 'search-index', '好，那就这样'),
      hiddenReply(19, 29, 'search-index', '好的。'),
      systemEvent(20, TALK_AT(30), { event: 'handed_back', worker: 'search-index' }, 4, ['search-index']),
      workerReply(21, TALK_AT(31), 'search-index', '和用户在 node 上验过 T2 的迁移：SQLite 3.45 带 FTS5，没问题。', {
        inBatch: 4,
        task: 'T2',
        role: 'execute',
      }),
      routerReply(22, TALK_AT(32), 4, 'T2 的迁移在 node 上也验过了，search-api 可以接着写 T3。'),
      {
        ...systemEvent(23, TALK_AT(40), { event: 'worker_reactivated', worker: 'fts-probe' }),
        expects: 'info' as const,
      },
      {
        ...systemEvent(24, TALK_AT(40), { event: 'questions_cancelled', worker: 'fts-probe', questions: ['Q2'] }),
        expects: 'info' as const,
      },
      userTalks(25, TALK_AT(40), 'fts-probe', 'comments_fts 有多大？', true),
      systemEvent(26, TALK_AT(71), { event: 'conversation_idle', worker: 'fts-probe', since: TALK_AT(40), tasks: [] }),
    ],
    blocks: [...work.blocks, { n: 3, state: 'done' }, { n: 4, state: 'done' }],
  }));
}

export const DirectTalkOnThread: Story = {
  name: '直通这一批（看得到）：Thread 上直接谈一行、交回打断重新启用和取消问题、@名字 的气泡',
  parameters: { url: paths.coordinator('c-search'), world: directTalkWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const thread = within(page.thread);
    await expect(await thread.findByText(talkLine('search-index'), undefined, LONG)).toBeVisible();
    await expect(thread.getByText(line('你交回了 search-index，请它写总结'))).toBeVisible();
    await expect(thread.getByText(line('fts-probe 等你继续说话或交回，已空闲 31 分钟'))).toBeVisible();
    await expect(thread.getByText(line('你请求打断 search-api'))).toBeVisible();
    await expect(thread.getByText(line('你重新启用了 fts-probe'))).toBeVisible();
    await expect(thread.getByText(line('你直接对 fts-probe 说了话，替它问的 Q2 已取消'))).toBeVisible();
    // What was said in the session and the turns only it caused are not drawn one by one.
    await expect(page.thread).not.toHaveTextContent('好，那就这样');
    await expect(page.thread).not.toHaveTextContent('worker.turn_end');
    // The bubble draws the name as a link: the words are read off the bubble as a whole.
    const mention = thread.getByText('直接发给了', { exact: false }).closest('.ub-wrap')!;
    await expect(mention).toHaveTextContent('先停一下，等 T2 的迁移在 node 上验过再接着写');
    await expect(mention).toHaveTextContent('直接发给了 search-api');
    await userEvent.click(thread.getAllByRole('button', { name: '看这段对话' })[0]!);
    await expect(
      await within(page.workers).findByRole('navigation', { name: 'Workers 的位置' }, LONG),
    ).toHaveTextContent('search-index');
  },
};

/** c-search while the user talks with search-index in its session, after a hand-back; helper has a Question waiting. */
function talkingWorld() {
  const items = itemsOf('as_search-index', 7, 1);
  const direct = (minute: number, text: string) => {
    const input = items.input(TALK_AT(minute), text);
    delete input.origin;
    return input;
  };
  const handBack = { ...items.input(TALK_AT(30), WORKER_HANDBACK), origin: 'coordinator_handback' as const };
  const world = searchWorld((work) => ({
    workers: [
      ...work.workers.map((held) =>
        held.name === 'search-index'
          ? { ...held, state: idle(TALK_AT(36)), takeover: { since: TALK_AT(30), talked: true } }
          : held,
      ),
      worker('helper', idle(TALK_AT(20)), { role: 'advisor', fullContext: true }),
    ],
    tasks: work.tasks.map((held) =>
      held.n === 2
        ? {
            ...held,
            notes: [
              ...held.notes,
              { by: 'search-index', at: TALK_AT(31), text: '迁移在 node 上也验过了\nSQLite 3.45 带 FTS5' },
            ],
          }
        : held,
    ),
    questions: [
      question(1, '结果页要不要高亮命中的词？', { forWorker: 'helper', askedEntry: 12, createdAt: TALK_AT(20) }),
    ],
  }));
  const record = world.coordinators!.find((held) => held.id === 'c-search')!;
  const sessions = record.demo.sessions;
  sessions['as_search-index'] = [
    ...sessions['as_search-index']!,
    direct(24, 'T2 的迁移在 node 上跑一下看看'),
    items.step(TALK_AT(25), 'Bash', 'ssh node.ts sqlite3 --version'),
    items.text(TALK_AT(27), '在 node 上跑过了，SQLite 3.45 带 FTS5，迁移没问题。'),
    items.end(TALK_AT(27)),
    handBack,
    items.text(TALK_AT(31), '给 Router 的总结：和用户在 node 上验过 T2 的迁移，SQLite 3.45 带 FTS5，没问题。'),
    items.end(TALK_AT(31)),
    direct(35, '再看一下 comments_fts 有多大'),
    items.text(TALK_AT(36), 'comments_fts 现在 12 MB。'),
    items.end(TALK_AT(36)),
  ];
  return world;
}

export const TalkingWorker: Story = {
  name: '直通这一批（看得到）：Workers 栏的「等你」、会话头部、你直接说的和交回时程序发的、带 note 的 Task 小条',
  parameters: { url: paths.coordinator('c-search'), world: talkingWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const waiting = await workers.findByRole('region', { name: '等你' }, LONG);
    await expect(within(waiting).getByRole('button', { name: /search-index/ })).toHaveTextContent(
      '你已接管，等你接着说',
    );
    await expect(within(waiting).getByRole('button', { name: /helper/ })).toHaveTextContent(
      'Q1 结果页要不要高亮命中的词？',
    );
    await userEvent.click(within(waiting).getByRole('button', { name: /search-index/ }));
    await expect(await workers.findByText('等你接着说，或者交回 Coordinator', { exact: false }, LONG)).toBeVisible();
    await expect(await workers.findAllByText('你直接说的', undefined, LONG)).toHaveLength(2);
    await expect(workers.getByText('交回时程序发的')).toBeVisible();
    const chip = workers.getByRole('button', { name: /T2.*建索引和迁移/ });
    await expect(chip).toHaveTextContent(/search-index · .+ · 迁移在 node 上也验过了$/);
    await userEvent.click(chip);
    await waitFor(() => expect(storyRouter.current!.state.location.search).toContain('task=2'));
    await expect(page.left.querySelector('[data-task="T2"]')).toHaveClass('fresh');
  },
};

// 直通和打断这一批（G8）：做得了。在 Worker 的会话里说话、交回、重新启用、打断，Router 输入框的 @名字。

/** The Worker answers the words it was last given in its session: its reply ends the turn, it is idle again. */
function answerInSession(name: string, reply: string) {
  playCoordinator(server, 'c-search', (demo) => {
    const iso = new Date().toISOString();
    const held = demo.work.workers.find((each) => each.name === name)!;
    const sessionId = held.currentSession?.id ?? held.sessions.at(-1)!.id;
    const items = demo.sessions[sessionId] ?? [];
    const make = itemsOf(sessionId, Math.max(0, ...items.map((item) => item.id)), (items.at(-1)?.turn ?? 1) - 1);
    return {
      ...demo,
      sessions: { ...demo.sessions, [sessionId]: [...items, make.text(iso, reply), make.end(iso)] },
      work: {
        ...demo.work,
        workers: demo.work.workers.map((each) =>
          each.name === name ? { ...each, state: idle(iso), interruptible: false } : each,
        ),
      },
    };
  });
}

/** Opens a Worker's session from the list, a group folded away opened first. */
async function openWorker(workers: HTMLElement, name: string, group?: string) {
  const column = within(workers);
  if (group) {
    const section = await column.findByRole('region', { name: group }, LONG);
    await userEvent.click(within(section).getByRole('button', { expanded: false }));
  }
  await userEvent.click(await column.findByRole('button', { name: new RegExp(name) }, LONG));
  return column.findByRole('textbox', { name: `对 ${name} 说` }, LONG);
}

export const DirectHandBack: Story = {
  name: '没说话立即交回，接管后发过消息可以取消或直接交回',
  parameters: { url: paths.coordinator('c-search') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const input = await openWorker(page.workers, 'search-index');
    const click = async (name: string) => {
      const button = await workers.findByRole('button', { name });
      await waitFor(() => expect(button).toBeEnabled());
      await userEvent.click(button);
    };
    await click('接管');
    await click('交回');
    await within(page.thread).findByText(line('你交回了 search-index，没有写总结'));
    await click('接管');
    await workers.findByRole('button', { name: '交回' });
    await userEvent.type(input, '只在这里说{Enter}');
    await workers.findByText('只在这里说');
    await click('交回');
    await click('取消');
    await click('交回');
    await click('直接交回');
    await workers.findByRole('button', { name: '接管' });
    expect(workers.queryByText(/正在给 Coordinator 写总结/)).toBeNull();
    expect(within(page.thread).queryByText('只在这里说')).toBeNull();
  },
};

export const TalkAndHandBack: Story = {
  name: '首句进 Thread，接管后再说一句，写总结再交回',
  parameters: { url: paths.coordinator('c-search') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const input = await openWorker(page.workers, 'search-index');
    // In the session itself: words on their way are drawn first by a row of their own (PendingSaid.tsx), taken away
    // when the timeline has them. Found again on each try, never held across that change.
    const landed = (text: string) =>
      waitFor(() => {
        const said = workers.getByText(text);
        expect(said.closest('[data-send]')).toBeNull();
        expect(said).toBeVisible();
      }, LONG);
    await expect(input).toHaveAttribute('placeholder', '对 search-index 说');
    await expect(workers.queryByText('你已接管，Coordinator 看不到这段对话')).toBeNull();
    await userEvent.type(input, '索引表再加一列 updated_at  {Enter}');
    await waitFor(
      () =>
        expect(server.coordinatorWrites.at(-1)).toEqual({
          call: 'send',
          id: 'c-search',
          text: '索引表再加一列 updated_at  ',
          name: 'search-index',
          via: 'session',
        }),
      LONG,
    );
    await workers.findByText('要由你接管 search-index 吗？');
    expect(input).toHaveFocus();
    await within(page.thread).findByText('索引表再加一列 updated_at');
    await userEvent.click(workers.getByRole('button', { name: '接管' }));
    await within(page.thread).findByText(line('你接管了 search-index'));
    await landed('索引表再加一列 updated_at');
    await expect(await workers.findByText('你已接管，Coordinator 看不到这段对话', undefined, LONG)).toBeVisible();
    await expect(input).toHaveValue('');
    answerInSession('search-index', '加好了，迁移 0043。');
    await expect(await workers.findByText('加好了，迁移 0043。', undefined, LONG)).toBeVisible();
    await userEvent.type(input, '好，就这样{Enter}');
    await landed('好，就这样');
    answerInSession('search-index', '好的。');
    await expect(await workers.findByText('好的。', undefined, LONG)).toBeVisible();
    const handBack = workers.getByRole('button', { name: '交回' });
    // Not while the words are on their way.
    await waitFor(() => expect(handBack).toBeEnabled(), LONG);
    await userEvent.click(handBack);
    await userEvent.click(workers.getByRole('button', { name: '写总结再交回' }));
    await expect(await workers.findByText('已交回，正在给 Coordinator 写总结', undefined, LONG)).toBeVisible();
    await expect(workers.queryByRole('button', { name: '交回' })).toBeNull();
    await expect(server.coordinatorWrites.at(-1)).toEqual({ call: 'hand-back', id: 'c-search', name: 'search-index' });
    await expect(
      await within(page.thread).findByText(line('你交回了 search-index，请它写总结'), undefined, LONG),
    ).toBeVisible();
    answerInSession('search-index', '给 Router 的总结：索引表加了 updated_at，迁移 0043。');
    await waitFor(() => expect(workers.queryByText('已交回，正在给 Coordinator 写总结')).toBeNull(), LONG);
    await expect(workers.queryByText('你已接管，Coordinator 看不到这段对话')).toBeNull();
  },
};

/** c-search with fts-old archived after it did its Task. */
function archivedWorld() {
  const world = searchWorld((work) => ({
    workers: [
      ...work.workers,
      worker('fts-old', null, {
        role: 'advisor',
        fullContext: true,
        status: 'archived',
        currentSession: null,
        sessions: [{ n: 1, id: 'as_fts-old', startedAt: TALK_AT(5), endedAt: null, endedReason: null }],
      }),
    ],
  }));
  const items = itemsOf('as_fts-old');
  world.coordinators!.find((held) => held.id === 'c-search')!.demo.sessions['as_fts-old'] = [
    items.input(TALK_AT(5), '看看 FTS5 的 trigram 在中文上效果如何'),
    items.text(TALK_AT(8), '两个字以上能搜到，一个字的不行。'),
    items.end(TALK_AT(8)),
  ];
  return world;
}

/** Three archived Workers whose names run the other way from when they were archived. */
function archivedInTurnsWorld() {
  const archived = (name: string, at: number) =>
    worker(name, null, {
      status: 'archived',
      archivedAt: TALK_AT(at),
      currentSession: null,
      sessions: [{ n: 1, id: `as_${name}`, startedAt: TALK_AT(1), endedAt: TALK_AT(at), endedReason: null }],
    });
  return searchWorld((work) => ({
    workers: [...work.workers, archived('alpha-probe', 2), archived('beta-probe', 6), archived('gamma-probe', 4)],
  }));
}

/** Rows of one line to three, with one Task to three. */
function taskLinesWorld() {
  const held = (name: string, ...given: [number, string][]) =>
    given.map(([n, title]) => task(n, title, { status: 'doing', workers: [name] }));
  return searchWorld(() => ({
    workers: [
      worker('search-api', working(minutesAgo(24)), {
        role: 'execute',
        activity: { text: 'Bash pnpm test test/search.test.ts', since: minutesAgo(1) },
      }),
      worker('search-web', working(minutesAgo(9)), {
        role: 'execute',
        activity: { text: 'Edit src/pages/SearchPage.tsx', since: minutesAgo(1) },
      }),
      worker('review', working(minutesAgo(2)), { role: 'verify' }),
      worker('search-index', idle(minutesAgo(31)), {
        role: 'execute',
        lastMessage: {
          text: '索引表和迁移都已提交，旧数据回填在一万条 Issue 上跑了 4 秒，中文两个字以下的词走 LIKE，等接口那边合入后再一起量一次。',
          at: minutesAgo(31),
          seq: 12,
        },
      }),
    ],
    tasks: [
      ...held('search-api', [3, 'Server：搜索接口和排序'], [5, 'Server：搜索结果的高亮片段']),
      ...held('search-web', [4, 'Web：搜索框和结果页']),
      ...held('review', [6, '核对搜索接口的权限']),
      ...held('search-index', [2, 'Server：建索引和迁移'], [7, '旧 Issue 回填索引'], [8, '量一万条 Issue 的搜索耗时']),
    ],
  }));
}

export const TaskLines: Story = {
  tags: ['!test'],
  beforeEach: () => localStorage.setItem(VIEW_SETTINGS_KEY, JSON.stringify({ thought: true, tools: true })),
  name: 'Worker 下的 Task：线从图标下方接着往下，分到每个 Task；内容一到三行，Task 一到三个',
  parameters: { url: paths.coordinator('c-search'), world: taskLinesWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await within(page.workers).findByText('量一万条 Issue 的搜索耗时', undefined, LONG);
    const given = [...page.workers.querySelectorAll('.kids')].map((kids) => kids.children.length);
    await expect(given).toEqual([2, 1, 1, 3]);
  },
};

/** Parents with words under the title and without, one child and several, and a child that has its own. */
function taskTreeWorld() {
  const at = { createdAt: minutesAgo(40) };
  return searchWorld(() => ({
    tasks: [
      task(2, 'Server：搜索', {
        ...at,
        status: 'doing',
        note: '索引已经建好，接口写了一半，等分词的结论',
        workers: ['search-api'],
      }),
      task(5, '建索引和迁移', { ...at, parent: 2, status: 'submitted' }),
      task(6, '搜索接口和排序', {
        ...at,
        parent: 2,
        status: 'doing',
        note: '标题匹配优先，高亮片段还没写',
        workers: ['search-api'],
      }),
      task(7, '权限检查', { ...at, parent: 2 }),
      task(3, 'Web：搜索框和结果页', { ...at }),
      task(8, '结果页的分页', { ...at, parent: 3 }),
      task(4, '发布', { ...at, note: '等 T2、T3 都合入' }),
      task(9, '写更新记录', { ...at, parent: 4, status: 'doing', note: '先写中文，再翻成英文' }),
      task(10, '截图', { ...at, parent: 9 }),
      task(11, '合入后在正式环境走一遍', { ...at, parent: 4 }),
    ],
  }));
}

export const TaskTree: Story = {
  tags: ['!test'],
  name: '左栏的子 Task：线从父 Task 的图标下方接着往下，分到每个子 Task；父 Task 有没有说明文字都一样',
  parameters: { url: paths.coordinator('c-search'), world: taskTreeWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await within(page.left).findByText('合入后在正式环境走一遍', undefined, LONG);
    await expect(page.left.querySelectorAll('.row.child')).toHaveLength(7);
  },
};

export const ArchivedWorkersByTime: Story = {
  tags: ['!test'],
  name: '展开已归档：最近归档的在最上面，不按名字',
  parameters: { url: paths.coordinator('c-search'), world: archivedInTurnsWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const section = await within(page.workers).findByRole('region', { name: '已归档' }, LONG);
    await userEvent.click(within(section).getByRole('button', { expanded: false }));
    const names = () => [...section.querySelectorAll('.row.w .nm')].map((el) => el.textContent);
    await waitFor(() => expect(names()).toEqual(['beta-probe', 'gamma-probe', 'alpha-probe']), LONG);
  },
};

export const ReactivateWorker: Story = {
  name: '直通这一批（做得了）：归档的 Worker 说话前先确认，取消不发、原稿留着；确认后重新启用并发送',
  parameters: { url: paths.coordinator('c-search'), world: archivedWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const input = await openWorker(page.workers, 'fts-old', '已归档');
    await expect(input).toHaveAttribute('placeholder', 'fts-old 已归档。在这里说话会重新启用它');
    await userEvent.type(input, '一个字的搜索有办法吗？{Enter}');
    const confirm = await workers.findByRole('group', { name: '重新启用' });
    await expect(confirm).toHaveTextContent(
      '重新启用 fts-old 并发送这句话？Coordinator 看得到这句话。原来交给它的 Task 不会自动回来。',
    );
    await expect(server.coordinatorWrites).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: '取消' }));
    await expect(workers.queryByRole('group', { name: '重新启用' })).toBeNull();
    await expect(input).toHaveValue('一个字的搜索有办法吗？');
    await userEvent.type(input, '{Enter}');
    await userEvent.click(
      within(await workers.findByRole('group', { name: '重新启用' })).getByRole('button', { name: '重新启用它并发送' }),
    );
    await waitFor(
      () =>
        expect(server.coordinatorWrites).toEqual([
          {
            call: 'send',
            id: 'c-search',
            text: '一个字的搜索有办法吗？',
            name: 'fts-old',
            via: 'session',
            reactivate: true,
          },
        ]),
      LONG,
    );
    await workers.findByText('要由你接管 fts-old 吗？');
    await expect(await within(page.thread).findByText(line('你重新启用了 fts-old'), undefined, LONG)).toBeVisible();
    await waitFor(() => expect(input).toHaveAttribute('placeholder', '对 fts-old 说'), LONG);
    await expect(input).toHaveValue('');
  },
};

export const InterruptWorker: Story = {
  name: '直通这一批（做得了）：在工作的 Worker 输入框右下有「打断」，点了 Thread 上一行，它停下后按钮消失；空闲的没有',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld((work) => ({
      workers: work.workers.map((held) => (held.name === 'search-api' ? { ...held, interruptible: true } : held)),
    })),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    await openWorker(page.workers, 'search-api');
    const stop = workers.getByRole('button', { name: '打断' });
    await expect(stop).toHaveAttribute(
      'aria-description',
      '让它停下正在进行的这一轮。Coordinator 下一批会知道，不会因此被叫醒。',
    );
    await userEvent.click(stop);
    await expect(await within(page.thread).findByText(line('你请求打断 search-api'), undefined, LONG)).toBeVisible();
    await expect(server.coordinatorWrites).toEqual([{ call: 'interrupt', id: 'c-search', name: 'search-api' }]);
    await expect(await workers.findByText('这一轮被打断了', undefined, LONG)).toBeVisible();
    await waitFor(() => expect(workers.queryByRole('button', { name: '打断' })).toBeNull(), LONG);
    await userEvent.click(workers.getByRole('button', { name: 'Workers' }));
    await openWorker(page.workers, 'search-index');
    await expect(workers.queryByRole('button', { name: '打断' })).toBeNull();
  },
};

export const MentionWorker: Story = {
  name: '直通这一批（做得了）：Router 输入框开头打 @ 出候选，上下键选、回车填进去不发送；发出后提示直接发给了谁，再打字就去掉',
  parameters: { url: paths.coordinator('c-search') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    // The list is a popover: it hangs on the document's body, outside the story's canvas.
    const body = within(document.body);
    const input = await within(page.thread).findByRole(
      'textbox',
      { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' },
      LONG,
    );
    // Only the start counts: an @ in the middle offers nothing.
    await userEvent.type(input, '看看 @se');
    await expect(body.queryByRole('listbox')).toBeNull();
    await userEvent.clear(input);
    await userEvent.type(input, '@se');
    const list = await body.findByRole('listbox', { name: '直接发给哪个 Worker' }, LONG);
    const names = within(list)
      .getAllByRole('option')
      .map((option) => option.textContent);
    await expect(names).toEqual(['search-indexexecute', 'search-apiexecute']);
    await expect(within(list).getByRole('option', { name: /search-index/ })).toHaveAttribute('aria-selected', 'true');
    await expect(input).toHaveFocus();
    // Esc closes it until the words change.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('listbox')).toBeNull());
    await userEvent.type(input, 'a');
    await userEvent.keyboard('{Backspace}');
    await body.findByRole('listbox', undefined, LONG);
    await userEvent.keyboard('{ArrowDown}');
    await expect(body.getByRole('option', { name: /search-api/ })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{Enter}');
    await expect(input).toHaveValue('@search-api ');
    // With @search-api in it the field still says both ways and names no addressee (KI-171).
    await expect(input).toHaveAccessibleName('对 Coordinator 说，或用 @名字 对某个 Worker 说');
    await expect(input).not.toHaveAccessibleName(/search-api/);
    await waitFor(() => expect(body.queryByRole('listbox')).toBeNull());
    await expect(server.coordinatorWrites).toEqual([]);
    await userEvent.type(input, '先停一下{Enter}');
    await waitFor(
      () => expect(server.coordinatorWrites).toEqual([{ call: 'send', id: 'c-search', text: '@search-api 先停一下' }]),
      LONG,
    );
    const note = await within(page.thread).findByText(
      '直接发给了 search-api。Coordinator 下一批会看到这句话',
      undefined,
      LONG,
    );
    await expect(note).toBeVisible();
    await userEvent.type(input, '还');
    await expect(within(page.thread).queryByText('直接发给了 search-api。Coordinator 下一批会看到这句话')).toBeNull();
  },
};

export const TalkRefused: Story = {
  name: '直通这一批（做得了）：在会话里说话被拒（上一轮的记录还没到齐），消息留在会话末尾、写明原因；替它问的问题会被取消的提示',
  parameters: {
    url: paths.coordinator('c-search'),
    world: (() => {
      const world = searchWorld((work) => ({
        questions: [
          question(1, '索引要不要包括评论？', { forWorker: 'search-index', askedEntry: 12, createdAt: TALK_AT(20) }),
        ],
        entries: work.entries,
      }));
      world.answers = {
        sendCoordinatorMessage: {
          fail: { status: 409, code: 'coordinator_worker_settling', message: 'Worker search-index is settling' },
        },
      };
      return world;
    })(),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const input = await openWorker(page.workers, 'search-index');
    expect(workers.queryByText(/在这里说话会取消/)).toBeNull();
    await userEvent.click(workers.getByRole('button', { name: '接管' }));
    await expect(
      await workers.findByText('在这里说话会取消替它问的 1 个问题（Q1）。要回答就点上面的问题。'),
    ).toBeVisible();
    await userEvent.type(input, '先别管评论{Enter}');
    await expect(await workers.findByRole('alert', undefined, LONG)).toHaveTextContent(
      '没发出去：它上一轮的记录还没到齐，过几秒再发',
    );
    await expect(workers.getByText('先别管评论', { selector: '.ub *' })).toBeVisible();
    await expect(input).toHaveValue('');
    // Nothing is on its way any more: the talk can be handed back.
    await expect(workers.getByRole('button', { name: '交回' })).toBeEnabled();
    // The Router's draft is another one.
    await expect(page.input()).toHaveValue('');
  },
};

// 审阅 B 的修正（crd-direct-fix-b）：以前的会话只读、「看这段对话」回到那句话所在的会话、程序取消的问题用中文说原因、
// 发话回执晚于再次编辑时不再写「直接发给了」。

/** c-search with helper talked with in its first session, then switched (tokens): the talk goes on in the second. */
function pastSessionWorld() {
  const first = itemsOf('as_helper_1');
  const said = first.input(TALK_AT(12), '先看看 FTS5 的分词');
  delete said.origin;
  const second = itemsOf('as_helper_2');
  const now = second.input(TALK_AT(32), '再看看 trigram');
  delete now.origin;
  const world = searchWorld((work) => ({
    workers: [
      ...work.workers,
      worker('helper', working(TALK_AT(32)), {
        role: 'advisor',
        fullContext: true,
        takeover: { since: TALK_AT(30), talked: true },
        interruptible: true,
        currentSession: { n: 2, id: 'as_helper_2' },
        sessions: [
          { n: 1, id: 'as_helper_1', startedAt: TALK_AT(10), endedAt: TALK_AT(30), endedReason: 'tokens' },
          { n: 2, id: 'as_helper_2', startedAt: TALK_AT(30), endedAt: null, endedReason: null },
        ],
      }),
    ],
    entries: [
      ...work.entries,
      userTalks(
        Math.max(...work.entries.map((entry) => entry.seq)) + 1,
        TALK_AT(12),
        'helper',
        '先看看 FTS5 的分词',
        true,
        {
          n: 1,
          id: 'as_helper_1',
        },
      ),
    ],
  }));
  const sessions = world.coordinators!.find((held) => held.id === 'c-search')!.demo.sessions;
  sessions['as_helper_1'] = [
    said,
    first.text(TALK_AT(14), 'unicode61 按空白切，中文要 trigram。'),
    first.end(TALK_AT(14)),
  ];
  sessions['as_helper_2'] = [now, second.step(TALK_AT(33), 'Bash', 'sqlite3 :memory: "select 1"', 'running')];
  return world;
}

export const PastWorkerSession: Story = {
  name: '审阅 B：「看这段对话」打开那句话所在的旧会话；旧会话只读，说话、交回和打断都去当前会话',
  parameters: { url: paths.coordinator('c-search'), world: pastSessionWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    await userEvent.click(await within(page.thread).findByRole('button', { name: '看这段对话' }, LONG));
    await expect(await workers.findByText('先看看 FTS5 的分词', undefined, LONG)).toBeVisible();
    expect(workers.getByRole('navigation')).toHaveTextContent('会话 1');
    await userEvent.click(workers.getByRole('button', { name: 'helper 的信息' }));
    const picker = workers.getByRole('combobox', { name: 'Worker 会话' });
    await expect(picker).toHaveValue('1');
    await userEvent.keyboard('{Escape}');
    await expect(workers.getByText('这是以前的会话。说话、交回和打断都在当前会话里')).toBeVisible();
    await expect(workers.queryByRole('textbox', { name: '对 helper 说' })).toBeNull();
    await expect(workers.queryByRole('button', { name: '交回' })).toBeNull();
    await expect(workers.queryByRole('button', { name: '打断' })).toBeNull();
    await userEvent.click(workers.getByRole('button', { name: '去当前会话' }));
    await expect(await workers.findByRole('textbox', { name: '对 helper 说' }, LONG)).toBeVisible();
    await expect(await workers.findByText('再看看 trigram', undefined, LONG)).toBeVisible();
    await userEvent.click(workers.getByRole('button', { name: 'helper 的信息' }));
    await expect(workers.getByRole('combobox', { name: 'Worker 会话' })).toHaveValue('2');
    await expect(workers.getByRole('button', { name: '交回' })).toBeVisible();
    await expect(workers.getByRole('button', { name: '打断' })).toBeVisible();
    // Picked from the menu as well: the earlier one is read only.
    await userEvent.selectOptions(workers.getByRole('combobox', { name: 'Worker 会话' }), '1');
    await waitFor(() => expect(workers.queryByRole('textbox', { name: '对 helper 说' })).toBeNull(), LONG);
    await expect(workers.getByRole('button', { name: '去当前会话' })).toBeVisible();
    await expect(server.coordinatorWrites).toEqual([]);
  },
};

export const TalkCancelsQuestion: Story = {
  name: '审阅 B：在会话里说话取消了替它问的问题，卡上用中文说是程序取消的、为什么',
  parameters: {
    url: paths.coordinator('c-search'),
    world: searchWorld(() => ({
      questions: [
        question(1, '先索引哪些内容？', {
          forWorker: 'search-index',
          askedEntry: 10,
          createdAt: TALK_AT(18),
          status: 'answered',
          answer: { text: '先做标题和正文' },
          answeredBy: 'demo',
        }),
        question(2, '索引要不要包括评论？', { forWorker: 'search-index', askedEntry: 12, createdAt: TALK_AT(20) }),
      ],
    })),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const input = await openWorker(page.workers, 'search-index');
    await userEvent.click(await workers.findByRole('button', { name: '已处理 1 个问题', expanded: false }, LONG));
    await expect(workers.getByRole('region', { name: '问题组 Q2' })).toHaveTextContent('去回答');
    await userEvent.click(workers.getByRole('button', { name: '接管' }));
    await workers.findByRole('button', { name: '交回' });
    await userEvent.type(input, '先别管评论{Enter}');
    const history = await workers.findByRole('button', { name: '已处理 2 个问题', expanded: false }, LONG);
    await expect(workers.queryByRole('button', { name: '去回答' })).toBeNull();
    await userEvent.click(history);
    await expect(workers.getByRole('region', { name: '问题组 Q1' })).toHaveTextContent('你回答：先做标题和正文');
    await expect(
      await workers.findByText('你直接对 search-index 说了话，程序取消了这个问题', undefined, LONG),
    ).toBeVisible();
    await expect(page.workers).not.toHaveTextContent('The user began talking');
    await userEvent.click(history);
  },
};

export const MentionReceiptAfterEdit: Story = {
  name: '审阅 B：@名字 的话还没回执就开始写下一句，回执到了也不写「直接发给了」',
  parameters: {
    url: paths.coordinator('c-search'),
    world: (() => {
      const world = searchWorld(() => ({}));
      world.answers = { sendCoordinatorMessage: { holdResponse: true } };
      return world;
    })(),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const thread = within(page.thread);
    const input = await thread.findByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' }, LONG);
    await userEvent.type(input, '@search-api 第一句');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(server.responseHeld('sendCoordinatorMessage')).toBe(true), LONG);
    await userEvent.clear(input);
    await userEvent.type(input, '第二句');
    delete server.world.answers.sendCoordinatorMessage;
    server.releaseResponse('sendCoordinatorMessage');
    // The receipt landed: its bubble is on the Thread, the words being written stay.
    await waitFor(() => expect(thread.queryByRole('region', { name: '还没送到的消息' })).toBeNull(), LONG);
    const bubble = await thread.findByText('第一句', { exact: false }, LONG);
    await expect(bubble.closest('.ub-wrap')).toHaveTextContent('直接发给了 search-api');
    await expect(input).toHaveValue('第二句');
    await expect(thread.queryByText('直接发给了 search-api。Coordinator 下一批会看到这句话')).toBeNull();
  },
};

// 给 Worker 的话带附件（API 101，tasks/crd-att-web.md）：会话里的输入框和 Router 输入框的 @名字 都能带，
// 控件沿用 Router 输入框的；还在送、在等前一句、没送出的话在 Thread 和 Worker 会话里都看得到。

const textFile = (name: string, body = 'x') => new File([body], name, { type: 'text/plain' });

/**
 * The words a Worker got, in its session: the bubble holding the file `name`, which shows its name, its
 * path on the device only on hover (KI-162). Before that the page's own bubble has the name alone.
 */
async function sentWords(column: HTMLElement, name: string) {
  const file = await within(column).findByText(name, { selector: '.ub code[aria-description]' }, LONG);
  await expect(file.getAttribute('aria-description')).toMatch(new RegExp(`^/.+/${name.replace('.', '\\.')}$`));
  return file.closest('.ub') as HTMLElement;
}

/** Adds a file to the input of `column` with its 「添加附件」, and waits for its upload. */
async function addFile(column: HTMLElement, file: File) {
  const scope = within(column);
  await userEvent.upload(scope.getByLabelText('选择附件'), file);
  await expect(await scope.findByRole('region', { name: '附件' }, LONG)).toHaveTextContent(file.name);
  await waitFor(() => expect(scope.queryByText('附件上传中，传完才能发')).toBeNull(), LONG);
}

export const TalkWithFiles: Story = {
  name: '附件：在 Worker 的会话里带附件说话，也能只用发送按钮发附件；发出后原稿和附件都清掉，会话里按文件名显示',
  parameters: { url: paths.coordinator('c-search') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const input = await openWorker(page.workers, 'search-index');
    await userEvent.type(input, '照这份笔记改：');
    await addFile(page.workers, textFile('notes.txt'));
    await expect(input).toHaveValue('照这份笔记改：![[notes.txt]]');
    await userEvent.type(input, '{Enter}');
    await waitFor(
      () =>
        expect(server.coordinatorWrites.at(-1)).toEqual({
          call: 'send',
          id: 'c-search',
          text: '照这份笔记改：![[notes.txt]]',
          name: 'search-index',
          via: 'session',
          files: ['notes.txt'],
        }),
      LONG,
    );
    // The session's push brings the input as the Worker got it: the file by its name, not its path on the device.
    await expect(await sentWords(page.workers, 'notes.txt')).toHaveTextContent(/^照这份笔记改：notes\.txt$/);
    await expect(input).toHaveValue('');
    await expect(workers.queryByRole('region', { name: '附件' })).toBeNull();
    // Words alone have no button: Enter sends them.
    await expect(workers.queryByRole('button', { name: '发送给 search-index' })).toBeNull();
    // A file alone: the words taken out, the file stays and goes with the button the input now has.
    await addFile(page.workers, textFile('only.txt'));
    await userEvent.clear(input);
    await expect(workers.getByRole('region', { name: '附件' })).toHaveTextContent('only.txt');
    await userEvent.click(workers.getByRole('button', { name: '发送给 search-index' }));
    await waitFor(
      () =>
        expect(server.coordinatorWrites.at(-1)).toEqual({
          call: 'send',
          id: 'c-search',
          text: '',
          name: 'search-index',
          via: 'session',
          files: ['only.txt'],
        }),
      LONG,
    );
    // The server's line before the files the words do not mention is left out: only the name.
    await expect(await sentWords(page.workers, 'only.txt')).toHaveTextContent(/^only\.txt$/);
    await waitFor(() => expect(workers.queryByRole('region', { name: '附件' })).toBeNull(), LONG);
    await expect(workers.queryByRole('button', { name: '发送给 search-index' })).toBeNull();
    // The Router's draft is another one.
    await expect(page.input()).toHaveValue('');
  },
};

export const ReactivateWithFiles: Story = {
  name: '附件：归档的 Worker 带附件说话，点发送也先确认；取消后原稿和附件都留着；被拒后点重试，重新启用、带着附件发出',
  parameters: {
    url: paths.coordinator('c-search'),
    world: (() => {
      const world = archivedWorld();
      world.answers = {
        sendCoordinatorMessage: {
          fail: { status: 409, code: 'coordinator_worker_settling', message: 'Worker fts-old is settling' },
        },
      };
      return world;
    })(),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    const input = await openWorker(page.workers, 'fts-old', '已归档');
    await userEvent.type(input, '看看这份结果：');
    await addFile(page.workers, textFile('trigram.txt'));
    await userEvent.click(workers.getByRole('button', { name: '发送给 fts-old' }));
    const confirm = await workers.findByRole('group', { name: '重新启用' });
    await userEvent.click(within(confirm).getByRole('button', { name: '取消' }));
    await expect(input).toHaveValue('看看这份结果：![[trigram.txt]]');
    await expect(workers.getByRole('region', { name: '附件' })).toHaveTextContent('trigram.txt');
    await expect(server.coordinatorWrites).toEqual([]);
    // Refused: the words and the file stand at the end, with why; asked for again, no second question.
    await userEvent.type(input, '{Enter}');
    await userEvent.click(
      within(await workers.findByRole('group', { name: '重新启用' })).getByRole('button', { name: '重新启用它并发送' }),
    );
    await expect(await workers.findByRole('alert', undefined, LONG)).toHaveTextContent(
      '没发出去：它上一轮的记录还没到齐，过几秒再发',
    );
    await expect(input).toHaveValue('');
    await expect(workers.getByRole('list', { name: '附件' })).toHaveTextContent('trigram.txt');
    delete server.world.answers.sendCoordinatorMessage;
    await userEvent.click(workers.getByRole('button', { name: '重试' }));
    await waitFor(
      () =>
        expect(server.coordinatorWrites.at(-1)).toEqual({
          call: 'send',
          id: 'c-search',
          text: '看看这份结果：![[trigram.txt]]',
          name: 'fts-old',
          via: 'session',
          reactivate: true,
          files: ['trigram.txt'],
        }),
      LONG,
    );
    // The same upload both times: the refusal took nothing.
    await expect(server.receivedUploads.filter((upload) => upload.name === 'trigram.txt')).toHaveLength(1);
    await expect(await within(page.thread).findByText(line('你重新启用了 fts-old'), undefined, LONG)).toBeVisible();
    await expect(await sentWords(page.workers, 'trigram.txt')).toHaveTextContent(/^看看这份结果：trigram\.txt$/);
    await expect(input).toHaveValue('');
    await expect(workers.queryByRole('region', { name: '附件' })).toBeNull();
  },
};

export const MentionWithFiles: Story = {
  name: '附件：Router 输入框 @名字 开头带附件也能用发送按钮发，直接发给那个 Worker；气泡下面有附件和发给了谁',
  parameters: { url: paths.coordinator('c-search') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const thread = within(page.thread);
    const input = page.input();
    await userEvent.type(input, '@search-api 照这份日志查 ');
    await waitFor(() => expect(within(document.body).queryByRole('listbox')).toBeNull());
    await addFile(page.thread, textFile('err.log'));
    // The button does not name an addressee: the server picks it, here the worker named first.
    await expect(thread.queryByRole('button', { name: /^发送给/ })).toBeNull();
    await userEvent.click(thread.getByRole('button', { name: '发送消息' }));
    await waitFor(
      () =>
        expect(server.coordinatorWrites).toEqual([
          { call: 'send', id: 'c-search', text: '@search-api 照这份日志查 ![[err.log]]', files: ['err.log'] },
        ]),
      LONG,
    );
    await expect(
      await thread.findByText('直接发给了 search-api。Coordinator 下一批会看到这句话', undefined, LONG),
    ).toBeVisible();
    await expect(thread.queryByRole('alert')).toBeNull();
    const bubble = (await thread.findByText('照这份日志查', { exact: false }, LONG)).closest('.ub-wrap')!;
    await expect(bubble).toHaveTextContent('直接发给了 search-api');
    await expect(within(bubble as HTMLElement).getByRole('list', { name: '附件' })).toHaveTextContent('err.log');
    await expect(input).toHaveValue('');
    // In its session the words came in, the file at its path on the device.
    await openWorker(page.workers, 'search-api');
    await expect(await sentWords(page.workers, 'err.log')).toHaveTextContent(/^@search-api 照这份日志查 err\.log$/);
  },
};

/** A file of the user's words, still to be put on the device. */
const sentFile = (fileId: string, name: string) => ({
  fileId,
  name,
  mime: 'text/plain',
  size: 2048,
  width: null,
  height: null,
  delivered: false,
});

/** `said` with its files, held as `held` says (API 101). */
function heldWith(
  said: ReturnType<typeof userTalks>,
  held: 'attachments' | 'worker' | 'dropped',
  heldDetail: ReturnType<typeof userTalks>['placement']['heldDetail'],
  files: ReturnType<typeof sentFile>[] = [],
): ReturnType<typeof userTalks> {
  return {
    ...said,
    ...(files.length > 0 && {
      attachments: files,
      content: { ...said.content, attachments: files.map((file) => file.fileId) },
    }),
    placement: { ...said.placement, held, heldDetail },
  } as ReturnType<typeof userTalks>;
}

/**
 * c-search with words not in their sessions yet: the user began talking with helper, a file still on its way
 * (tried twice, the device offline) and words after it waiting; words to search-api with @name never went (its
 * file could not be put on the device).
 */
function unsentWorld() {
  const helper = itemsOf('as_helper');
  const world = searchWorld((work) => {
    const next = Math.max(...work.entries.map((entry) => entry.seq)) + 1;
    return {
      workers: [
        ...work.workers,
        worker('helper', idle(TALK_AT(30)), {
          role: 'advisor',
          fullContext: true,
          currentSession: { n: 1, id: 'as_helper' },
          sessions: [{ n: 1, id: 'as_helper', startedAt: TALK_AT(10), endedAt: null, endedReason: null }],
        }),
      ],
      entries: [
        ...work.entries,
        heldWith(
          userTalks(next, TALK_AT(40), 'helper', '看看这份 explain 的结果 ![[plan.txt]]', true),
          'attachments',
          { kind: 'retrying', code: 'unreachable', at: TALK_AT(41), tries: 2, file: 'plan.txt' },
          [sentFile('cfl_plan', 'plan.txt')],
        ),
        heldWith(userTalks(next + 1, TALK_AT(42), 'helper', '索引是不是没用上？'), 'worker', null),
        heldWith(
          userMentions(next + 2, TALK_AT(43), 'search-api', '@search-api 照这份日志查 ![[err.log]]'),
          'dropped',
          {
            kind: 'attachments_failed',
            code: 'file_too_large',
            at: TALK_AT(44),
            file: 'err.log',
            message: 'too large',
          },
          [sentFile('cfl_err', 'err.log')],
        ),
      ],
    };
  });
  const sessions = world.coordinators!.find((held) => held.id === 'c-search')!.demo.sessions;
  sessions['as_helper'] = [
    helper.input(TALK_AT(10), '看看 FTS5 在中文上怎么分词'),
    helper.text(TALK_AT(12), 'unicode61 按空白切，中文要 trigram。'),
    helper.end(TALK_AT(12)),
  ];
  return world;
}

export const UnsentTalk: Story = {
  name: '附件：还在送、在等前一句、没送出的话，Thread 上和 Worker 会话底部都看得到',
  parameters: { url: paths.coordinator('c-search'), world: unsentWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const thread = within(page.thread);
    const workers = within(page.workers);
    const talk = (await thread.findByText(talkLine('helper'), undefined, LONG)).closest('p')!;
    await expect(talk).toHaveTextContent('附件还在送。plan.txt 第 2 次没送到，因为设备离线');
    const dropped = (await thread.findByText('照这份日志查', { exact: false }, LONG)).closest('.ub-wrap')!;
    await expect(dropped).toHaveTextContent('直接发给了 search-api');
    await expect(dropped).toHaveTextContent('没送出：err.log 没能放到设备上');
    await userEvent.click(within(talk as HTMLElement).getByRole('button', { name: '看这段对话' }));
    await expect(await workers.findByText('unicode61 按空白切，中文要 trigram。', undefined, LONG)).toBeVisible();
    const waiting = workers.getByText('索引是不是没用上？').closest('.ub-wrap')!;
    await expect(waiting).toHaveTextContent('正在等待送入 Worker 会话');
    const first = workers.getByText('看看这份 explain 的结果', { exact: false }).closest('.ub-wrap')!;
    await expect(within(first as HTMLElement).getByRole('list', { name: '附件' })).toHaveTextContent('plan.txt');
    await expect(first).toHaveTextContent('附件还在送。plan.txt 第 2 次没送到，因为设备离线');
    // Words that never went wait at the foot of search-api's session, said as on the Thread.
    await userEvent.click(workers.getByRole('button', { name: 'Workers' }));
    await openWorker(page.workers, 'search-api');
    const never = (await workers.findByText('照这份日志查', { exact: false }, LONG)).closest('.ub-wrap')!;
    await expect(never).toHaveTextContent('没送出：err.log 没能放到设备上');
  },
};

/** c-search with its Router at work and three things the user said since, the last one twice by mistake. */
function resentWorld() {
  return searchWorld((work) => {
    const next = Math.max(...work.entries.map((entry) => entry.seq)) + 1;
    return {
      router: { ...work.router, state: 'processing', since: TALK_AT(39) },
      blocks: [...work.blocks, { n: 90, state: 'processing', createdAt: TALK_AT(39) }],
      entries: [
        ...work.entries,
        userSays(next, TALK_AT(38), '先把索引的耗时量一下', 90),
        userSays(next + 1, TALK_AT(40), '中文分词用 trigram'),
        userSays(next + 2, TALK_AT(41), '结果写进 Issue 的评论'),
        userSays(next + 3, TALK_AT(42), '结果写进 Issue 的评论'),
      ],
    };
  });
}

const cancelButtons = (root: HTMLElement) => within(root).queryAllByRole('button', { name: '取消发送' });

export const CancelQueued: Story = {
  name: '取消发送：排着的每条下面都有按钮，取消后收成一行，点开看原文，不算排着的条数',
  parameters: { url: paths.coordinator('c-search'), world: resentWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const queue = await within(page.thread).findByRole('region', { name: '排着' }, LONG);
    await expect(await within(page.thread).findByText('处理中 · 还排着 3 条', undefined, LONG)).toBeVisible();
    // Only what nobody was given: the words the Router is on have none.
    await expect(cancelButtons(page.thread)).toHaveLength(3);
    await userEvent.type(page.input(), '草稿不动');
    server.world.answers.cancelCoordinatorMessage = { holdResponse: true };
    await userEvent.click(cancelButtons(queue)[2]!);
    await expect(await within(queue).findByRole('button', { name: '正在取消' })).toBeDisabled();
    await waitFor(() => expect(server.responseHeld('cancelCoordinatorMessage')).toBe(true));
    delete server.world.answers.cancelCoordinatorMessage;
    server.releaseResponse('cancelCoordinatorMessage');
    const line = await within(queue).findByRole('button', { name: '已取消 1 条消息' }, LONG);
    await expect(await within(page.thread).findByText('处理中 · 还排着 2 条', undefined, LONG)).toBeVisible();
    await expect(within(queue).getAllByText('结果写进 Issue 的评论')).toHaveLength(1);
    await userEvent.click(line);
    await expect(within(queue).getAllByText('结果写进 Issue 的评论')).toHaveLength(2);
    await userEvent.click(line);
    await expect(within(queue).getAllByText('结果写进 Issue 的评论')).toHaveLength(1);
    // Next to each other: one line.
    await userEvent.click(cancelButtons(queue)[1]!);
    await userEvent.click(await within(queue).findByRole('button', { name: '已取消 2 条消息' }, LONG));
    await expect(await within(page.thread).findByText('处理中 · 还排着 1 条', undefined, LONG)).toBeVisible();
    await expect(page.input()).toHaveValue('草稿不动');
  },
};

/** c-search with its Router at work on words sent by mistake, which it already passed on; then what `since` adds. */
function mistakenWorld(since: (seq: number) => ReturnType<typeof userSays>[] = () => []) {
  return searchWorld((work) => {
    const next = Math.max(...work.entries.map((entry) => entry.seq)) + 1;
    return {
      router: { ...work.router, state: 'processing', since: TALK_AT(39) },
      blocks: [...work.blocks, { n: 90, state: 'processing', createdAt: TALK_AT(39) }],
      entries: [
        ...work.entries,
        userSays(next, TALK_AT(38), '每次发布都把搜索索引重建一遍', 90),
        routerCall(next + 1, TALK_AT(40), 90, 'message_worker', {
          name: 'search-api',
          message: '发布脚本里加一步：每次发布都重建搜索索引。先看要多久。',
        }),
        ...since(next + 2),
      ],
    };
  });
}

const STOPPED = '你打断了这一轮。已经发给 search-api 的话不会收回';

export const SendNow: Story = {
  name: '立刻发送：手上的一轮停下，排着的话马上开始处理，已经发给 Worker 的写明不会收回',
  parameters: {
    url: paths.coordinator('c-search'),
    world: mistakenWorld((seq) => [userSays(seq, TALK_AT(41), '说错了，只在表结构变了才重建，平时发布不动它')]),
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const thread = within(page.thread);
    const queue = await thread.findByRole('region', { name: '排着' }, LONG);
    await userEvent.type(page.input(), '草稿不动');
    await userEvent.click(within(queue).getByRole('button', { name: '立刻发送' }));
    await expect(await thread.findByText('正在停下', { selector: '.th-live span' })).toBeVisible();
    await expect(thread.queryByRole('button', { name: '打断' })).toBeNull();
    await expect(thread.queryByRole('button', { name: '立刻发送' })).toBeNull();
    await expect(await thread.findByText(line(STOPPED), undefined, LONG)).toBeVisible();
    await waitFor(() => expect(thread.queryByRole('region', { name: '排着' })).toBeNull());
    // The next turn is on, and can be stopped as well.
    const now = within(await thread.findByRole('article', { name: '第 91 块' }));
    await expect(now.getByText('说错了，只在表结构变了才重建，平时发布不动它')).toBeVisible();
    await expect(now.getByRole('button', { name: '打断' })).toBeVisible();
    await expect(server.coordinatorWrites).toEqual([{ call: 'interrupt-router', id: 'c-search', batch: 90 }]);
    await expect(page.input()).toHaveValue('草稿不动');
    await userEvent.click(within(thread.getByText(line(STOPPED))).getByRole('button', { name: 'search-api' }));
    await expect(await within(page.workers).findByRole('button', { name: 'Workers' })).toBeVisible();
  },
};

export const InterruptAndWait: Story = {
  name: '打断：没成功说明原因、按钮还在；停下后 Worker 的回复先排着，说了话一起送',
  parameters: { url: paths.coordinator('c-search'), world: mistakenWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const thread = within(page.thread);
    const stop = await thread.findByRole('button', { name: '打断' }, LONG);
    server.world.answers.interruptCoordinatorRouter = {
      fail: { status: 500, code: 'internal_error', message: '服务器出错' },
    };
    await userEvent.click(stop);
    await expect(await thread.findByRole('alert', undefined, LONG)).toHaveTextContent('打断没成功：服务器出错');
    delete server.world.answers.interruptCoordinatorRouter;
    await userEvent.click(await thread.findByRole('button', { name: '打断' }));
    await expect(await thread.findByText(line(STOPPED), undefined, LONG)).toBeVisible();
    await expect(thread.queryByRole('alert')).toBeNull();
    await expect(thread.queryByRole('button', { name: '打断' })).toBeNull();
    playCoordinator(server, 'c-search', (demo) => {
      const seq = Math.max(...demo.work.entries.map((entry) => entry.seq)) + 1;
      const reply = workerReply(seq, demo.now.toISOString(), 'search-index', '迁移在空库和旧库上都跑过了，单测全过。');
      return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, reply] } };
    });
    await expect(
      await thread.findByText('排着，等你说话后一起送给 Coordinator，最多等 5 分钟', undefined, LONG),
    ).toBeVisible();
  },
};

export const CancelTooLate: Story = {
  name: '取消发送晚了一步：说 Router 已经收到，Thread 换成最新的样子',
  parameters: { url: paths.coordinator('c-search'), world: resentWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const queue = await within(page.thread).findByRole('region', { name: '排着' }, LONG);
    // The batch is taken and the page has not heard of it.
    const record = coordinatorOf(server, 'c-search');
    const { work } = record.demo;
    const blocks = work.blocks.map((block) => ({ ...block, state: 'done' }));
    record.demo = { ...record.demo, work: takeQueued({ ...work, blocks }, 91, TALK_AT(43)) };
    await userEvent.click(cancelButtons(queue)[2]!);
    await expect(await within(page.thread).findByRole('alert', undefined, LONG)).toHaveTextContent(
      'Coordinator 已经收到，取消不了',
    );
    await waitFor(() => expect(within(page.thread).queryByRole('region', { name: '排着' })).toBeNull());
    await expect(cancelButtons(page.thread)).toHaveLength(0);
    await expect(within(page.thread).getAllByText('结果写进 Issue 的评论')).toHaveLength(2);
  },
};

export const CancelInSession: Story = {
  name: '在 Worker 会话里取消发送：附件还在送和在等前一句的都能取消，晚了就说它已经收到',
  parameters: { url: paths.coordinator('c-search') + '?worker=helper', world: unsentWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const workers = within(page.workers);
    await workers.findByText('索引是不是没用上？', undefined, LONG);
    await expect(cancelButtons(page.workers)).toHaveLength(2);
    // The talk's first words are the row in the Thread: cancelled there as well.
    await expect(cancelButtons(page.thread)).toHaveLength(1);
    await userEvent.click(cancelButtons(page.workers)[0]!);
    const line = await workers.findByRole('button', { name: '已取消 1 条消息' }, LONG);
    await userEvent.click(line);
    await expect(workers.getByRole('list', { name: '附件' })).toHaveTextContent('plan.txt');
    await expect(await within(page.thread).findByRole('button', { name: '已取消 1 条消息' }, LONG)).toBeVisible();
    await expect(await within(page.thread).findByText(talkLine('helper'), undefined, LONG)).toHaveTextContent(
      '正在等待送入 Worker 会话',
    );
    const record = coordinatorOf(server, 'c-search');
    const { work } = record.demo;
    const entries = work.entries.map((entry) =>
      entry.placement.held === 'worker' ? { ...entry, placement: { ...entry.placement, held: null } } : entry,
    );
    record.demo = { ...record.demo, work: { ...work, entries } };
    await userEvent.click(cancelButtons(page.workers)[0]!);
    await expect(await workers.findByText('helper 已经收到，取消不了', undefined, LONG)).toBeVisible();
    await waitFor(() => expect(cancelButtons(page.workers)).toHaveLength(0));
  },
};
