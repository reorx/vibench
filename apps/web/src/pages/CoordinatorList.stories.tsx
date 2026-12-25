import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { COORDINATOR_LIST_KEY } from '@/lib/coordinator-list.ts';
import { questionGroup, routerCall } from '@/storybook/coordinator/build.ts';
import { appStart, freshCoordinator } from '@/storybook/coordinator/home-demo.ts';
import type { World } from '@/storybook/fake-server.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { shortcut } from '@/storybook/shortcut.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 工作页左栏切成 Coordinator 列表（kb/docs/coordinator/ui/02-work.md「所有 Coordinator」），走应用的路由、
// 数据层和假 Server。列表跨 Coordinator 留着，所以每条都从一个工作页开始，再换到别的。

const AT = '2026-12-03T06:00:00.000Z';

/** A question on c-search, a Flag and a stopped Router on c-proc, and notes-site's own, enough to scroll. */
function listWorld(parts: Partial<World> = {}): World {
  const { coordinators } = appStart();
  const { work } = coordinators.find((each) => each.id === 'c-search')!.demo;
  const askedEntry = work.entries.at(-1)!.seq + 1;
  const askedAt = '2026-12-03T07:20:00.000Z';
  work.entries = [...work.entries, routerCall(askedEntry, askedAt, null, 'ask_user', {}, ['Q2', 'Q3'])];
  work.questions = questionGroup(2, { askedEntry, forWorker: 'search-api', createdAt: askedAt }, [
    ['中文分词用 FTS5 自带的 trigram，还是接 jieba？这会决定 T3 的查询怎么写，也决定索引要不要重建'],
    ['两个字以下的搜索词用 LIKE 兜底吗？'],
  ]);
  // Within the last seven days, which is what the list folds away.
  const release = coordinators.find((each) => each.id === 'c-release')!.demo.work;
  release.life = { ...release.life, endedAt: new Date(Date.now() - 3_600_000).toISOString() };
  const notes = Array.from({ length: 12 }, (_, at) => {
    const id = `c-notes-${at + 1}`;
    const where = { project: 'notes-site', device: 'Atlas', cwd: '~/code/notes-site' };
    const record = freshCoordinator(id, 'p-notes', 'dev_local', where, new Date(AT));
    record.demo.work.title = `站点的第 ${at + 1} 件事`;
    return record;
  });
  return coordinatorWorld({ coordinators: [...coordinators, ...notes], ...parts });
}

const meta = {
  title: 'Coordinator/左栏列表',
  id: 'coordinator-list',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator('c-search'), world: listWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const openAlready = () => localStorage.setItem(COORDINATOR_LIST_KEY, 'true');
const address = () => {
  const { pathname, search } = storyRouter.current!.state.location;
  return pathname + search;
};

/** The details of c-proc's Flag, over the page. */
const flagOpen = () => within(document.body).findByRole('dialog', { name: 'Flag F2' }, LONG);

/** The page by its parts. Both layers of the left column have a head, so each is asked for its own. */
function parts(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const layer = (selector: string) => canvasElement.querySelector<HTMLElement>(selector);
  return {
    canvas,
    left: () => layer('.left')!,
    list: () => layer('.clist'),
    inList: () => within(layer('.clist')!),
    body: () => layer('.clist-body')!,
    toggle: () => canvas.getByRole('button', { name: /显示所有 Coordinator|回到这个 Coordinator 的信息/ }),
    thread: () => canvas.findByRole('main', { name: 'Thread' }, LONG),
    panel: () => canvas.findByRole('region', { name: '回答问题' }, LONG),
    row: async (name: string | RegExp) => {
      const list = await canvas.findByRole('complementary', { name: '所有 Coordinator' }, LONG);
      return within(list).findByRole('link', { name: typeof name === 'string' ? new RegExp(name) : name }, LONG);
    },
  };
}

const at = (element: Element) => {
  const { x, y } = element.getBoundingClientRect();
  return [x, y];
};

export const MultiWindow: Story = {
  name: '中键保留原页，标题菜单开窗成功才回首页',
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    const thread = await page.thread();
    await userEvent.click(page.toggle());
    const row = await page.row('站点的第 1 件事');
    const original = window.open;
    const calls: string[] = [];
    let blocked = false;
    window.open = (url) => {
      calls.push(String(url));
      return blocked ? null : ({ opener: window } as Window);
    };
    try {
      row.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
      await expect(calls).toEqual([row.getAttribute('href')]);
      await expect(address()).toBe(paths.coordinator('c-search'));
      await userEvent.click(within(thread).getByRole('button', { expanded: false, name: /全文搜索/ }));
      const open = page.canvas.getByRole('button', { name: '在新窗口打开' });
      blocked = true;
      await userEvent.click(open);
      await expect(address()).toBe(paths.coordinator('c-search'));
      blocked = false;
      await userEvent.click(open);
      await waitFor(() => expect(address()).toBe('/'));
      await expect(calls.slice(1)).toEqual(Array(2).fill(paths.coordinator('c-search')));
    } finally {
      window.open = original;
    }
  },
};

export const Toggle: Story = {
  name: '开关列表：头部不移位，焦点跟着，左栏的滚动和折叠都还在',
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    await expect(await page.canvas.findByRole('button', { name: /其他的有 2 件事等你处理/ }, LONG)).toBeVisible();
    const left = within(page.left());
    await userEvent.click(left.getByRole('button', { name: /^Flags/ }));
    const scroll = page.left().querySelector('.lbody')!;
    scroll.scrollTop = 60;
    const places = () => [
      ...[...canvasElement.querySelectorAll('.crumbs .ic')].map(at),
      ...[...canvasElement.querySelectorAll('.list-toggle .ic')].map(at),
    ];
    const before = places();
    page.toggle().focus();
    await userEvent.keyboard('{Enter}');

    await expect(await page.canvas.findByRole('heading', { name: '所有 Coordinator' })).toBeVisible();
    await expect(page.toggle()).toHaveAccessibleName('回到这个 Coordinator 的信息');
    await expect(page.toggle()).toHaveAttribute('aria-pressed', 'true');
    await expect(page.toggle()).toHaveFocus();
    await expect(page.toggle()).toHaveTextContent('');
    await expect(page.left()).not.toBeVisible();
    // The two layers' heads are one over the other.
    for (const set of [places().slice(0, 2), places().slice(2, 4)]) await expect(set).toEqual(before.slice(0, 2));
    await expect(places().slice(4)).toEqual([before[2], before[2]]);
    await expect(await page.row('站点的第 1 件事')).toBeVisible();
    await expect(await page.row(/Issue 全文搜索.*vibench/)).toHaveAttribute('aria-current', 'true');
    await expect(localStorage.getItem(COORDINATOR_LIST_KEY)).toBe('true');

    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(page.list()).toBeNull());
    await expect(page.toggle()).toHaveFocus();
    await expect(page.toggle()).toHaveTextContent('2');
    await expect(page.left().querySelector('.lbody')).toBe(scroll);
    await expect(scroll.scrollTop).toBe(60);
    await expect(left.getByRole('button', { name: /^Flags/ })).toHaveAttribute('aria-expanded', 'false');
    await expect(localStorage.getItem(COORDINATOR_LIST_KEY)).toBe('false');
  },
};

export const Switching: Story = {
  name: '从「全部」进来，开着列表连换两个：列表还是那一个、滚动不动，Home 回「全部」',
  beforeEach: openAlready,
  parameters: {
    url: { pathname: paths.coordinator('c-search'), state: { deck: { projectId: null } } },
    world: listWorld({ answers: { getCoordinator: { holdResponse: true } } }),
  },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    // The list is there, and usable, before the Coordinator beside it is read.
    await page.row('站点的第 12 件事');
    const reading = page.canvas.getByRole('main', { name: 'Issue 全文搜索' });
    await expect(reading.getBoundingClientRect().left).toBeGreaterThanOrEqual(281);
    await waitFor(() => expect(server.responseHeld('getCoordinator')).toBe(true), LONG);
    delete server.world.answers.getCoordinator;
    while (server.responseHeld('getCoordinator')) server.releaseResponse('getCoordinator');
    await page.thread();

    const list = page.list();
    const body = page.body();
    await userEvent.click(page.inList().getByRole('button', { name: /最近结束的/ }));
    body.scrollTop = 120;
    for (const n of [11, 12]) {
      const row = await page.row(`站点的第 ${n} 件事`);
      await userEvent.click(row);
      await waitFor(() => expect(address()).toBe(paths.coordinator(`c-notes-${n}`)));
      await page.thread();
      await waitFor(() => expect(row).toHaveAttribute('aria-current', 'true'));
      await expect(row).toHaveFocus();
      await expect(page.list()).toBe(list);
      await expect(page.body()).toBe(body);
      await expect(body.scrollTop).toBe(120);
      await expect(page.inList().getByRole('button', { name: /最近结束的/ })).toHaveAttribute('aria-expanded', 'true');
    }
    // The open one leads nowhere.
    const { key } = storyRouter.current!.state.location;
    await userEvent.click(await page.row('站点的第 12 件事'));
    await expect(storyRouter.current!.state.location.key).toBe(key);

    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-notes-11')));
    await expect(page.list()).toBe(list);
    await userEvent.click(page.inList().getByRole('button', { name: 'Home' }));
    await page.canvas.findByRole('region', { name: '进行中的 Coordinator' }, LONG);
    await expect(address()).toBe(paths.deck());
  },
};

export const Slow: Story = {
  name: '换过去要等很久：先换成它的标题和灰色占位，列表还在，满 2 秒说一句',
  beforeEach: openAlready,
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    const row = await page.row('站点的第 3 件事');
    server.world.answers.getCoordinator = { delayMs: 60_000 };
    await userEvent.click(row);
    const reading = await page.canvas.findByRole('main', { name: '站点的第 3 件事' }, LONG);
    await expect(within(reading).getByRole('heading', { name: '站点的第 3 件事 notes-site' })).toBeVisible();
    await expect(row).toHaveAttribute('aria-current', 'true');
    await expect(await within(reading).findByText('还在读「站点的第 3 件事」的内容…', undefined, LONG)).toBeVisible();
    await expect(page.list()).toBeVisible();
  },
};

export const Unreadable: Story = {
  name: '换过去读不到：标题和列表都在，说原因，能再读一次',
  beforeEach: openAlready,
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    server.world.answers.getCoordinator = {
      fail: { status: 500, code: 'internal_error', message: '服务器出错' },
    };
    await userEvent.click(await page.row('站点的第 3 件事'));
    const reading = await page.canvas.findByRole('main', { name: '站点的第 3 件事' }, LONG);
    await expect(await within(reading).findByText('读不到「站点的第 3 件事」', undefined, LONG)).toBeVisible();
    await expect(within(reading).getByRole('alert')).toHaveTextContent('服务器出错');
    await expect(within(reading).getByRole('button', { name: '再读一次' })).toBeVisible();
    await expect(page.list()).toBeVisible();
  },
};

export const Locating: Story = {
  name: '点 Flag：打开它的弹窗，列表让开，折着的 Flags 展开；关掉后能再点一次；再打开列表后开 Worker，列表不关',
  beforeEach: openAlready,
  parameters: { url: paths.coordinator('c-proc') },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    await userEvent.click(page.toggle());
    await userEvent.click(within(page.left()).getByRole('button', { name: /^Flags/ }));
    for (let time = 0; time < 2; time += 1) {
      await userEvent.click(page.toggle());
      await expect(address()).toBe(paths.coordinator('c-proc'));
      await userEvent.click(await page.row(/F2.*node 连不上/));
      await waitFor(() => expect(page.list()).toBeNull());
      await expect(address()).toBe(paths.coordinator('c-proc', { target: { kind: 'flag', n: 2 } }));
      await expect(await flagOpen()).toHaveTextContent('node 连不上');
      await expect(page.left().querySelector('[data-flag=F2]')).toHaveClass('fresh');
      await expect(page.left().querySelector('[data-flag=F2]')).toBeVisible();
      await userEvent.keyboard('{Escape}');
      await closed();
      await waitFor(() => expect(page.toggle()).toHaveFocus());
      await expect(address()).toBe(paths.coordinator('c-proc'));
    }
    await userEvent.click(page.toggle());
    const workers = page.canvas.getByRole('complementary', { name: 'Workers' });
    await userEvent.click(within(workers).getByRole('button', { name: /proc-registry/ }));
    await waitFor(() => expect(address()).toContain('worker=proc-registry'));
    await expect(page.list()).toBeVisible();

    // The Worker's Task is on the left: shown there. The Worker stays open.
    await userEvent.click(await within(workers).findByRole('button', { name: /T1.*进程登记按会话包认/ }, LONG));
    await waitFor(() => expect(page.list()).toBeNull());
    await expect(page.left().querySelector('[data-task=T1]')).toBeVisible();
    await userEvent.click(page.toggle());
    await expect(await page.row(/^Coordinator 停下了/)).toBeVisible();
    await userEvent.click(page.inList().getByRole('link', { name: /^Coordinator 停下了/ }));
    await waitFor(() => expect(address()).toContain('focus=router'));
    await expect(address()).toContain('worker=proc-registry');
    await expect(page.list()).toBeVisible();

    // Another Coordinator's question: the list stays, the panel opens there.
    await userEvent.click(await page.row(/Q2–Q3/));
    await expect(await page.panel()).toBeVisible();
    await expect(page.list()).toBeVisible();
  },
};

export const Grouped: Story = {
  name: '等你处理按 Coordinator 分组：换一个 Coordinator，选择和收起的组都还在；点组里的 Flag 照样打开弹窗',
  beforeEach: openAlready,
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    await expect(await page.row(/Q2–Q3/)).toHaveTextContent('Issue 全文搜索');
    await userEvent.click(page.inList().getByRole('button', { name: '按 Coordinator 分组' }));
    const row = await page.row(/Q2–Q3/);
    await expect(row).not.toHaveTextContent('Issue 全文搜索');
    // The time is on the first line, the title beside it.
    const [title, time] = ['.id', '.tm'].map((part) => row.querySelector(part)!.getBoundingClientRect());
    await expect(Math.abs(title!.top - time!.top)).toBeLessThan(6);

    await userEvent.click(page.inList().getByRole('button', { name: /^Issue 全文搜索/ }));
    await expect(page.inList().queryByRole('link', { name: /Q2–Q3/ })).toBeNull();
    await userEvent.click(await page.row('站点的第 1 件事'));
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-notes-1')));
    await page.thread();
    const fold = page.inList().getByRole('button', { name: /^Issue 全文搜索/ });
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toHaveTextContent('· 1');

    await userEvent.click(await page.row(/F2.*node 连不上/));
    await waitFor(() => expect(page.list()).toBeNull());
    await expect(address()).toBe(paths.coordinator('c-proc', { target: { kind: 'flag', n: 2 } }));
    await flagOpen();
    await expect(page.left().querySelector('[data-flag=F2]')).toBeVisible();
  },
};

export const Projects: Story = {
  name: '进行中的 Coordinator 按 Project 分组：行里不写 Project，行高不变；换一个 Coordinator，收起的 Project 还收着',
  beforeEach: openAlready,
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    const name = /^(?!Q2).*Issue 全文搜索/;
    const { height } = (await page.row(name)).getBoundingClientRect();
    await expect(await page.row(name)).toHaveTextContent('vibench');
    await userEvent.click(page.inList().getByRole('button', { name: '按 Project 分组' }));
    const row = await page.row(name);
    await expect(row).not.toHaveTextContent('vibench');
    await expect(row).toHaveAttribute('title', expect.stringContaining('vibench'));
    await expect(row.getBoundingClientRect().height).toBe(height);

    await userEvent.click(page.inList().getByRole('button', { name: /^notes-site/ }));
    await expect(page.inList().queryByRole('link', { name: /站点的第/ })).toBeNull();
    await userEvent.click(await page.row(/^(?!F2|Coordinator).*Dispatcher 进程登记重构/));
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-proc')));
    await page.thread();
    const fold = page.inList().getByRole('button', { name: /^notes-site/ });
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toHaveTextContent('· 12');
  },
};

export const ArrivingAtFlag: Story = {
  name: '列表开着，从首页或通知带着 Flag 进来：打开它的弹窗，关掉后光标在输入框里，刷新不再打开',
  beforeEach: openAlready,
  parameters: { url: paths.coordinator('c-proc', { target: { kind: 'flag', n: 2 } }) },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await flagOpen();
    await expect(page.list()).toBeNull();
    await expect(page.left().querySelector('[data-flag=F2]')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await closed();
    const input = within(await page.thread()).getByRole('textbox');
    await waitFor(() => expect(input).toHaveFocus());
    // Not in the address any more, which a reload goes to again.
    await expect(address()).toBe(paths.coordinator('c-proc'));
  },
};

export const QuestionAgain: Story = {
  name: '当前 Coordinator 的问题：关掉答题面板后再点同一条，面板又打开',
  beforeEach: openAlready,
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    for (let time = 0; time < 3; time += 1) {
      await userEvent.click(await page.row(/Q2–Q3/));
      const panel = await page.panel();
      await userEvent.click(within(panel).getByRole('button', { name: /收起/ }));
      await waitFor(() => expect(panel).not.toBeInTheDocument());
    }
    await expect(page.list()).toBeVisible();
  },
};

async function openDialog(page: ReturnType<typeof parts>) {
  await userEvent.click(page.inList().getByRole('button', { name: '新建 Coordinator' }));
  return dialogOpen();
}
async function dialogOpen() {
  const dialog = within(await within(document.body).findByRole('dialog', { name: '新建 Coordinator' }, LONG));
  const input = dialog.getByRole('textbox', { name: '写一句话开工' });
  await waitFor(() => expect(input).toHaveFocus());
  const project = (name: string) => dialog.findByRole('button', { name }, LONG);
  return { dialog, input, project };
}
const closed = () => waitFor(() => expect(within(document.body).queryByRole('dialog')).toBeNull());

async function pick(dialog: ReturnType<typeof within>, from: string, to: string) {
  await userEvent.click(await dialog.findByRole('button', { name: from }, LONG));
  const menu = await dialog.findByRole('menu', undefined, LONG);
  await userEvent.click(within(menu).getByRole('menuitem', { name: new RegExp(to) }));
  await waitFor(() => expect(menu).not.toBeInTheDocument());
}

export const StartProject: Story = {
  name: '新建的弹窗默认选当前 Coordinator 的项目：空框不留换过的，写了内容就留着当时的',
  beforeEach: openAlready,
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    const first = await openDialog(page);
    await expect(await first.project('vibench')).toBeVisible();
    await expect(first.dialog.queryByRole('button', { name: /记成 Issue/ })).toBeNull();
    await pick(first.dialog, 'vibench', 'notes-site');
    // The user's choice stands while the dialog is open, words or not.
    await userEvent.type(first.input, '字');
    await userEvent.clear(first.input);
    await expect(await first.project('notes-site')).toBeVisible();
    await userEvent.click(first.dialog.getByRole('button', { name: '关闭' }));
    await closed();
    await expect(page.inList().getByRole('button', { name: '新建 Coordinator' })).toHaveFocus();

    const again = await openDialog(page);
    await expect(await again.project('vibench')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await closed();

    await userEvent.click(await page.row('站点的第 1 件事'));
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-notes-1')));
    const other = await openDialog(page);
    await expect(await other.project('notes-site')).toBeVisible();
    await userEvent.type(other.input, '给页脚加上更新时间');
    await userEvent.keyboard('{Escape}');
    await closed();

    // Written for notes-site: it stays so, here and in the home page's composer.
    await userEvent.click(page.inList().getByRole('link', { name: /Issue 全文搜索.*vibench/ }));
    await page.thread();
    const kept = await openDialog(page);
    await expect(kept.input).toHaveValue('给页脚加上更新时间');
    await expect(await kept.project('notes-site')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await closed();
    await storyRouter.current!.navigate(paths.deck());
    await expect(await page.canvas.findByRole('textbox', { name: '写一句话开工，或者记成 Issue' }, LONG)).toHaveValue(
      '给页脚加上更新时间',
    );
  },
};

export const StartOne: Story = {
  name: '从弹窗开工：项目菜单上 Esc 先关菜单，⌘↵ 不记 Issue，没建成稿子还在，建成就进到新的',
  beforeEach: openAlready,
  parameters: {
    world: listWorld({
      answers: { startDeck: { fail: { status: 409, code: 'device_offline', message: '设备不在线' } } },
    }),
  },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    const { dialog, input, project } = await openDialog(page);
    const box = document.querySelector('.start-dialog')!;
    const top = input.getBoundingClientRect().top;

    await userEvent.click(await project('vibench'));
    const menu = await dialog.findByRole('menu', undefined, LONG);
    // Out of the dialog, nothing cutting it: its last row is what is hit there.
    const last = within(menu).getAllByRole('menuitem').at(-1)!;
    const edge = last.getBoundingClientRect();
    await expect(edge.bottom).toBeGreaterThan(box.getBoundingClientRect().bottom);
    await expect(last.contains(document.elementFromPoint(edge.x + 20, edge.bottom - 4))).toBe(true);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(menu).not.toBeInTheDocument());
    await expect(box).toBeVisible();

    await userEvent.click(dialog.getByRole('button', { name: /^选项/ }));
    await dialog.findByText(/Guidelines/, undefined, LONG);
    await expect(input.getBoundingClientRect().top).toBe(top);

    await userEvent.type(input, '给搜索定一个基线');
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await expect(input).toHaveValue('给搜索定一个基线');
    await userEvent.keyboard('{Enter}');
    await expect(await dialog.findByRole('alert', undefined, LONG)).toHaveTextContent('设备不在线');
    await expect(input).toHaveValue('给搜索定一个基线');
    delete server.world.answers.startDeck;
    await userEvent.type(input, '{Enter}');
    await closed();
    await waitFor(() => expect(address()).not.toBe(paths.coordinator('c-search')));
    await expect(server.deckStarts.at(-1)).toMatchObject({ projectId: 'p-vibench', text: '给搜索定一个基线' });
    await waitFor(async () => expect((await page.thread()).textContent).toContain('给搜索定一个基线'), LONG);
    await expect(page.list()).toBeVisible();
    await expect(storyRouter.current!.state.location.state).toMatchObject({ deck: { projectId: 'p-vibench' } });
  },
};

export const StartEscape: Story = {
  name: '弹窗开着不动：Esc 关掉，焦点回到「新建 Coordinator」，稿子仍是空的',
  beforeEach: openAlready,
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    await openDialog(page);
    await userEvent.keyboard('{Escape}');
    await closed();
    await expect(page.inList().getByRole('button', { name: '新建 Coordinator' })).toHaveFocus();
    await storyRouter.current!.navigate(paths.deck());
    await expect(await page.canvas.findByRole('button', { name: '选 Project' }, LONG)).toBeVisible();
  },
};

export const Shortcuts: Story = {
  name: '⌘L 加回车去最近活动的另一个，直接打字，选当前这个也一样，连按两次交还浏览器，选过 Project 就只在它里面去；⌘O 开着弹窗时也能换走；⌘F 开关搜索消息',
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    const body = within(document.body);
    const bar = () => body.findByRole('dialog', { name: 'Coordinator' });
    await page.thread();

    await expect(await shortcut('l')).toBe(true);
    const list = within(await bar());
    const current = await list.findByRole('option', { name: /Issue 全文搜索.*当前/ }, LONG);
    await expect(current).toHaveAttribute('aria-selected', 'false');
    // The current project's tab is the first after 「全部」.
    await expect(list.getAllByRole('tab')[1]).toHaveTextContent('vibench');
    const next = list.getAllByRole('option').find((row) => row !== current)!;
    await expect(next).toHaveAttribute('aria-selected', 'true');
    await expect(await shortcut('l')).toBe(false);
    await closed();

    // Over 新建 Coordinator: going away from the bar leaves the dialog too.
    await expect(await shortcut('o')).toBe(true);
    const { project } = await dialogOpen();
    await expect(await project('vibench')).toBeVisible();
    await shortcut('l');
    const href = next.getAttribute('href')!;
    await within(await bar()).findByRole('option', { selected: true });
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(address()).toBe(href));
    await closed();
    await expect(storyRouter.current!.state.location.state).toMatchObject({ deck: { projectId: 'p-vibench' } });

    // The address is there a moment before the page: the one before has a Thread and an input as well.
    await waitFor(
      () => expect(canvasElement.querySelector('.center .title-name')).not.toHaveTextContent('Issue 全文搜索'),
      LONG,
    );
    const thread = await page.thread();
    const input = await within(thread).findByRole('textbox', undefined, LONG);
    await waitFor(() => expect(input).toHaveFocus());
    await userEvent.keyboard('接着做');
    await expect(input).toHaveValue('接着做');
    input.blur();
    await shortcut('l');
    await userEvent.click(await within(await bar()).findByRole('option', { name: /当前/ }));
    await closed();
    await expect(input).toHaveFocus();
    await expect(await shortcut('f')).toBe(true);
    const search = within(await body.findByRole('dialog', { name: '搜索消息' }));
    await waitFor(() => expect(search.getByRole('searchbox')).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await closed();
    await waitFor(() => expect(input).toHaveFocus());
    await shortcut('f');
    await body.findByRole('dialog', { name: '搜索消息' });
    await expect(await shortcut('f')).toBe(false);
    await closed();
    await waitFor(() => expect(input).toHaveFocus());

    // Left on another project, it is of that one alone the next time.
    await shortcut('l');
    await userEvent.click(within(await bar()).getByRole('tab', { name: /notes-site/ }));
    await userEvent.keyboard('{Escape}');
    await closed();
    await shortcut('l');
    const sites = within(await bar());
    await expect(sites.getByRole('combobox', { name: /^在 notes-site 里/ })).toHaveFocus();
    await expect(sites.getByRole('option', { selected: true })).toHaveTextContent('站点的第');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(address()).toContain('c-notes-'));
    await closed();
    await waitFor(async () => expect(within(await page.thread()).getByRole('textbox')).toHaveFocus(), LONG);
  },
};

/** c-search on today's clock: ended there, it is within the last seven days, which the list still has. */
function endingWorld(): World {
  const made = listWorld();
  made.coordinators!.find((each) => each.id === 'c-search')!.demo.now = new Date();
  return made;
}

export const EndCurrent: Story = {
  name: '在列表里结束打开着的这个：确认不被左栏裁掉，留在这一页变成只读，行留在原处',
  beforeEach: () => {
    openAlready();
    const { now } = Date;
    return () => {
      Date.now = now;
    };
  },
  parameters: { world: endingWorld() },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    const thread = await page.thread();
    const row = await page.row(/Issue 全文搜索.*vibench/);
    const list = within(page.inList().getByRole('region', { name: '进行中的 Coordinator' }));
    const titles = () => list.getAllByRole('link').map((each) => each.getAttribute('title'));
    const before = titles();
    const { key } = storyRouter.current!.state.location;

    await userEvent.click(list.getByRole('button', { name: '「Issue 全文搜索」的操作' }));
    await userEvent.click(await page.inList().findByRole('menuitem', { name: '结束' }));
    const asked = await page.inList().findByRole('dialog', { name: '结束「Issue 全文搜索」？' });
    // Wider than the column: all of it is in front of the Thread.
    const box = asked.getBoundingClientRect();
    await expect(box.right).toBeGreaterThan(page.list()!.getBoundingClientRect().right);
    for (const [x, y] of [
      [box.left + 4, box.top + 14],
      [box.right - 4, box.top + 14],
      [box.right - 4, box.bottom - 14],
    ] as const)
      await expect(asked.contains(document.elementFromPoint(x, y))).toBe(true);
    // A click here does not bring the real pointer over the list, which gives the row up after three seconds.
    const pressed = Date.now();
    Date.now = () => pressed;
    await userEvent.click(within(asked).getByRole('button', { name: '结束' }));

    await expect(await within(thread).findByText('已经 end，只能看', undefined, LONG)).toBeVisible();
    await expect(await list.findByRole('button', { name: '重新打开' })).toBeVisible();
    // Ended by the mouse, nothing in the list has the keyboard's focus: that would keep the row there for good.
    await expect(page.list()!.querySelector(':focus-visible')).toBeNull();
    await expect(row).toHaveTextContent('刚刚结束');
    await expect(row).toHaveAttribute('aria-current', 'true');
    await expect(titles()).toEqual(before);
    await expect(storyRouter.current!.state.location.key).toBe(key);
    await expect(address()).toBe(paths.coordinator('c-search'));
  },
};

export const ReadFails: Story = {
  name: '一个部分读不到，另一个照常；重试后都有',
  beforeEach: openAlready,
  parameters: {
    world: listWorld({
      answers: { getDeckAttention: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    }),
  },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await expect(await page.row('站点的第 1 件事')).toBeVisible();
    const waits = within(page.inList().getByRole('region', { name: '等你处理' }));
    await expect(await waits.findByText(/读不到等你处理的事/, undefined, LONG)).toBeVisible();
    delete server.world.answers.getDeckAttention;
    await userEvent.click(waits.getByRole('button', { name: '重试' }));
    await expect(await page.row(/Q2–Q3/)).toBeVisible();
  },
};

export const Dark: Story = {
  name: '深色',
  beforeEach: openAlready,
  globals: { theme: 'dark' },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    await expect(await page.row('站点的第 1 件事')).toBeVisible();
  },
};
