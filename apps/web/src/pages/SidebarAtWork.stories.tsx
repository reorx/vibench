import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { dateName } from '@/lib/coordinator-name.ts';
import { SIDEBAR_KEY } from '@/lib/sidebar-list.ts';
import { questionGroup, routerCall, userSays } from '@/storybook/coordinator/build.ts';
import { appStart, freshCoordinator } from '@/storybook/coordinator/home-demo.ts';
import type { World } from '@/storybook/fake-server.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { shortcut } from '@/storybook/shortcut.ts';
import { openWaits, sidebarParts } from '@/storybook/sidebar-parts.ts';
import { project } from '@/storybook/fixtures.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 侧栏在工作页旁边（kb/docs/web/home-and-projects.md「侧栏」），走应用的路由、数据层和假 Server：换到别的
// Coordinator，点一件等你处理的事，从弹窗开工。两个列表自己的行为在 features/sidebar/Sidebar.stories.tsx。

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
  // Within the last seven days, which is what the list has under 最近结束.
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
  title: 'Coordinator/侧栏',
  id: 'coordinator-sidebar',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator('c-search'), world: listWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const SEARCH = 'Issue 全文搜索';
const address = () => {
  const { pathname, search } = storyRouter.current!.state.location;
  return pathname + search;
};

/** The details of c-proc's Flag, over the page. */
const flagOpen = () => within(document.body).findByRole('dialog', { name: 'Flag F2' }, LONG);

/** The page by its parts. */
function parts(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  return {
    ...sidebarParts(canvasElement),
    canvas,
    thread: () => canvas.findByRole('main', { name: 'Thread' }, LONG),
    panel: () => canvas.findByRole('region', { name: '回答问题' }, LONG),
    left: () => canvasElement.querySelector<HTMLElement>('.col.left')!,
    button: (name: string) => canvas.findByRole('button', { name }, LONG),
  };
}

export const MultiWindow: Story = {
  name: '中键保留原页，标题菜单开窗成功才回首页',
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    const thread = await page.thread();
    const row = await page.row('站点的第 1 件事');
    const original = window.open;
    const calls: string[] = [];
    const names: string[] = [];
    let blocked = false;
    window.open = (url, name) => {
      calls.push(String(url));
      names.push(String(name));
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
      // Each a window of its own, which its name tells it (OwnWindow below).
      await expect(names.every((name) => name.startsWith('coordinator-'))).toBe(true);
      await expect(new Set(names).size).toBe(3);
    } finally {
      window.open = original;
    }
  },
};

export const OwnWindow: Story = {
  name: '在新窗口里：没有侧栏，工作页占满窗口，换到别的 Coordinator 也一样；去了首页就是平常的窗口，侧栏回来',
  beforeEach: () => {
    const { name } = window;
    window.name = 'coordinator-story';
    return () => void (window.name = name);
  },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    const noSidebar = () => expect(page.canvas.queryByRole('complementary', { name: '侧栏' })).toBeNull();
    await page.thread();
    await noSidebar();
    const sheet = canvasElement.querySelector('.mn-sheet')!.getBoundingClientRect();
    await expect([sheet.left, sheet.top, sheet.width]).toEqual([0, 0, document.documentElement.clientWidth]);

    await storyRouter.current!.navigate(paths.coordinator('c-notes-1'));
    await page.canvas.findByRole('button', { name: /站点的第 1 件事/ }, LONG);
    await noSidebar();

    await storyRouter.current!.navigate(paths.deck());
    await page.canvas.findByRole('complementary', { name: '侧栏' }, LONG);
    await storyRouter.current!.navigate(-1);
    await page.thread();
    await expect(page.canvas.getByRole('complementary', { name: '侧栏' })).toBeVisible();
  },
};

export const Switching: Story = {
  name: '连换两个：侧栏还是那一个，滚动和收起的组不动，只有一处亮，后退也跟着',
  parameters: { world: listWorld({ answers: { getCoordinator: { holdResponse: true } } }) },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    // The lists are there, and usable, before the Coordinator beside them is read.
    await page.row('站点的第 12 件事');
    await waitFor(() => expect(server.responseHeld('getCoordinator')).toBe(true), LONG);
    delete server.world.answers.getCoordinator;
    while (server.responseHeld('getCoordinator')) server.releaseResponse('getCoordinator');
    await page.thread();
    await expect(page.lit()).toEqual([await page.row(SEARCH)]);

    const root = page.root();
    const list = page.list();
    await userEvent.click(page.fold(/^最近结束/));
    list.scrollTop = 120;
    for (const n of [11, 12]) {
      const row = await page.row(`站点的第 ${n} 件事`);
      row.scrollIntoView({ block: 'nearest' });
      const { scrollTop } = list;
      await userEvent.click(row);
      await waitFor(() => expect(address()).toBe(paths.coordinator(`c-notes-${n}`)));
      await page.thread();
      await waitFor(() => expect(page.lit()).toEqual([row]));
      await expect(row).toHaveFocus();
      await expect(page.root()).toBe(root);
      await expect(list.scrollTop).toBe(scrollTop);
      await expect(page.fold(/^最近结束/)).toHaveAttribute('aria-expanded', 'true');
    }
    // The open one leads nowhere.
    const { key } = storyRouter.current!.state.location;
    await userEvent.click(await page.row('站点的第 12 件事'));
    await expect(storyRouter.current!.state.location.key).toBe(key);

    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-notes-11')));
    await waitFor(async () => expect(page.lit()).toEqual([await page.row('站点的第 11 件事')]));
    await userEvent.click(page.canvas.getByRole('link', { name: '首页' }));
    await page.canvas.findByRole('heading', { name: '首页' }, LONG);
    await expect(address()).toBe(paths.deck());
    await expect(page.root()).toBe(root);
    await expect(page.lit()).toEqual([]);
  },
};

export const InSight: Story = {
  name: '列表变矮（底下多出一行提示）时正在看的那行还在眼前，自己滚开了就不拉回来；切到 Coordinators 从最上面看起，看不见它才往下滚，标签的字不变宽',
  parameters: {
    url: paths.coordinator('c-notes-6'),
    world: { ...listWorld(), deckLayout: { projects: [], pinned: ['c-search'] } },
  },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    const row = await page.row('站点的第 6 件事');
    const list = page.list();
    const foot = page.root().querySelector<HTMLElement>('.sb-foot')!;
    const hidden = () => row.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
    // So much less room that it would be just out of sight.
    const room = list.clientHeight;
    const less = 40 - hidden();
    await expect(less).toBeGreaterThan(40);
    foot.style.paddingTop = `${less}px`;
    await waitFor(() => expect(list.clientHeight).toBeLessThan(room));
    await waitFor(() => expect(hidden()).toBeLessThanOrEqual(-20));

    list.scrollTop = 0;
    await expect(hidden()).toBeGreaterThan(0);
    foot.style.paddingTop = `${less + 30}px`;
    await waitFor(() => expect(list.clientHeight).toBeLessThan(room - less));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    await expect(list.scrollTop).toBe(0);

    const tabs = ['coordinators', 'waits'] as const;
    const widths = () =>
      tabs.map((name) => {
        const words = document.createRange();
        words.selectNodeContents(page.tab(name).firstChild!);
        return words.getBoundingClientRect().width;
      });
    const wide = widths();
    const comeBack = async () => {
      await userEvent.click(page.tab('waits'));
      await page.wait('node 连不上');
      await expect(widths()).toEqual(wide);
      await userEvent.click(page.tab('coordinators'));
      await page.row(SEARCH);
      await expect(widths()).toEqual(wide);
    };
    // The open one is below what the top shows: down until it is there, and no further.
    await comeBack();
    const [lit] = page.lit();
    const { bottom } = list.getBoundingClientRect();
    await expect(Math.round(bottom - lit!.getBoundingClientRect().bottom)).toBe(20);

    // The open one is up in 固定, the list left far down: from the top again, where the group's name is.
    await storyRouter.current!.navigate(paths.coordinator('c-search'));
    await waitFor(async () => expect(page.lit()).toEqual([await page.row(SEARCH)]));
    list.scrollTop = list.scrollHeight;
    await expect(list.scrollTop).toBeGreaterThan(40);
    await comeBack();
    await expect(list.scrollTop).toBe(0);
  },
};

export const Waiting: Story = {
  name: '待处理：点一件就到它那里，处理完亮下一件；同一件关掉后再点又打开',
  beforeEach: openWaits,
  parameters: { url: paths.coordinator('c-notes-1') },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    for (let time = 0; time < 2; time += 1) {
      const row = await page.wait('node 连不上');
      await userEvent.click(row);
      await waitFor(() => expect(address()).toBe(paths.coordinator('c-proc', { target: { kind: 'flag', n: 2 } })));
      await expect(await flagOpen()).toHaveTextContent('node 连不上');
      await waitFor(() => expect(page.lit()).toEqual([row]));
      await userEvent.keyboard('{Escape}');
      await closed();
      await expect(address()).toBe(paths.coordinator('c-proc'));
    }
    // That it stopped waits as well: with the Flag done, it is the one lit.
    const { work } = server.world.coordinators!.find((each) => each.id === 'c-proc')!.demo;
    await userEvent.click(await page.wait('node 连不上'));
    await flagOpen();
    await userEvent.keyboard('{Escape}');
    work.flags = work.flags.filter(({ n }) => n !== 2);
    server.push({ type: 'deck.changed', projectId: 'p-vibench', coordinatorId: 'c-proc' });
    // While the mouse is on the list nothing leaves it.
    await userEvent.unhover(page.list());
    await waitFor(() => expect(page.asks().some((ask) => ask.includes('node 连不上'))).toBe(false), LONG);
    await expect(page.lit()).toHaveLength(1);

    // Another Coordinator's question: the panel opens there.
    await userEvent.click(await page.wait('中文分词'));
    await expect(await page.panel()).toBeVisible();
    await waitFor(async () => expect(page.lit()).toEqual([await page.wait('中文分词')]));
  },
};

export const WaitsFromTop: Story = {
  name: '待处理：每次点标签都从最上面看起；正在看的那件在下面、换了或处理掉了，列表都不自己滚',
  beforeEach: openWaits,
  parameters: { url: paths.coordinator('c-proc', { target: { kind: 'flag', n: 2 } }) },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await flagOpen();
    await userEvent.keyboard('{Escape}');
    await closed();
    await page.wait('node 连不上');
    const list = page.list();
    const still = async (top: number) => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      await expect(list.scrollTop).toBe(top);
    };
    // Room for two rows or so: the rest is below.
    const foot = page.root().querySelector<HTMLElement>('.sb-foot')!;
    foot.style.paddingTop = `${list.clientHeight - 90}px`;
    await waitFor(() => expect(list.scrollHeight).toBeGreaterThan(list.clientHeight + 60));
    await still(0);

    // What the right side shows goes to the last one there, out of sight, then to one above with the list at its end.
    const links = () => [...list.querySelectorAll<HTMLElement>('.sb-hit')];
    links().at(-1)!.click();
    await waitFor(() => expect(page.lit()).toEqual([links().at(-1)]));
    await still(0);
    list.scrollTop = list.scrollHeight;
    const end = list.scrollTop;
    links()[1]!.click();
    await waitFor(() => expect(page.lit()).toEqual([links()[1]]));
    await still(end);

    // Pressed while it is open, and on the way back from the other list.
    await userEvent.click(page.tab('waits'));
    await still(0);
    links().at(-1)!.click();
    await waitFor(() => expect(page.lit()).toEqual([links().at(-1)]));
    list.scrollTop = list.scrollHeight;
    await userEvent.click(page.tab('coordinators'));
    await page.row(SEARCH);
    await userEvent.click(page.tab('waits'));
    const flag = await page.wait('node 连不上');
    await still(0);

    // Done with, the one lit is gone and another is.
    await userEvent.click(flag);
    await flagOpen();
    await userEvent.keyboard('{Escape}');
    await closed();
    const { work } = server.world.coordinators!.find((each) => each.id === 'c-proc')!.demo;
    work.flags = work.flags.filter(({ n }) => n !== 2);
    server.push({ type: 'deck.changed', projectId: 'p-vibench', coordinatorId: 'c-proc' });
    await userEvent.unhover(list);
    await waitFor(() => expect(page.asks().some((ask) => ask.includes('node 连不上'))).toBe(false), LONG);
    await still(0);
  },
};

export const ArrivingAtFlag: Story = {
  name: '从通知带着 Flag 进来：打开它的弹窗，两边仍是窄条；关掉后光标在输入框里，刷新不再打开',
  parameters: { url: paths.coordinator('c-proc', { target: { kind: 'flag', n: 2 } }) },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await flagOpen();
    await userEvent.keyboard('{Escape}');
    await closed();
    await expect(await page.button('展开左栏')).toBeVisible();
    const input = within(await page.thread()).getByRole('textbox');
    await waitFor(() => expect(input).toHaveFocus());
    // Not in the address any more, which a reload goes to again.
    await expect(address()).toBe(paths.coordinator('c-proc'));
  },
};

export const Rails: Story = {
  name: '两边的窄条：悬停看内容，点一下展开到那一节；放不下时收起另一边，换 Coordinator 后照旧',
  parameters: { url: paths.coordinator('c-search') },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    const tasks = await page.canvas.findByRole('button', { name: /^Tasks \d+$/ }, LONG);
    await userEvent.hover(tasks);
    const card = await page.canvas.findByRole('group', { name: 'Tasks' });
    await expect(card.querySelector('[data-task]')).toBeVisible();
    await userEvent.unhover(tasks);
    await waitFor(() => expect(card).not.toBeInTheDocument());

    await userEvent.click(tasks);
    await expect(await page.button('收起左栏')).toBeVisible();
    await expect(page.left().querySelector('[data-task]')).toBeVisible();
    await userEvent.click(await page.button('展开 Workers'));
    // At this width there is room for one.
    await expect(await page.button('收起 Workers')).toBeVisible();
    await expect(await page.button('展开左栏')).toBeVisible();

    await userEvent.click(await page.row('Dispatcher 进程登记重构'));
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-proc')));
    await page.thread();
    await expect(await page.button('收起 Workers')).toBeVisible();
    await userEvent.click(await page.button('收起 Workers'));
    await expect(await page.button('展开 Workers')).toHaveFocus();
    await expect(await page.button('展开左栏')).toBeVisible();
  },
};

export const QuestionAgain: Story = {
  name: '当前 Coordinator 的问题：关掉答题面板后再点同一条，面板又打开',
  beforeEach: openWaits,
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    for (let time = 0; time < 3; time += 1) {
      await userEvent.click(await page.wait('中文分词'));
      const panel = await page.panel();
      await userEvent.click(within(panel).getByRole('button', { name: /收起/ }));
      await waitFor(() => expect(panel).not.toBeInTheDocument());
    }
  },
};

/** Sixteen projects, the latest spoken in first; `Code` was added after that and has nothing yet, `scratch` long before. */
const USED = ['paper-notes', 'tiny-shop', 'ledger', 'weather', 'photo-box', 'edge-cache', 'digest', 'playlist', 'clipboard'];
const OLDER = ['voice-mac', 'hn-reader', 'agent-logbook'];
function manyWorld(): World {
  const world = listWorld();
  const added = (name: string, createdAt: string) =>
    project({ id: `p-${name}`, name, deviceId: 'dev_local', path: `/Users/me/Code/${name}`, createdAt });
  const names = [...USED, ...OLDER];
  const day = (n: number) => new Date(Date.parse(AT) - n * 86_400_000);
  return {
    ...world,
    projects: [
      ...world.projects!.filter(({ id }) => id !== 'p-mobile'),
      ...names.map((name) => added(name, day(60).toISOString())),
      added('Code', new Date(Date.parse(AT) + 60_000).toISOString()),
      added('scratch', day(61).toISOString()),
    ],
    coordinators: [
      ...world.coordinators!,
      ...names.map((name, at) => {
        const where = { project: name, device: 'Atlas', cwd: `~/Code/${name}` };
        return freshCoordinator(`c-${name}`, `p-${name}`, 'dev_local', where, day(at + 1));
      }),
    ],
  };
}

const NEW = '新开一个 Coordinator';
/** ⌘↵ */
const BEGIN = '{Meta>}{Enter}{/Meta}';
async function openDialog(page: ReturnType<typeof parts>, name = NEW) {
  await userEvent.click(within(page.root()).getByRole('button', { name }));
  return dialogOpen();
}
async function dialogOpen() {
  const dialog = within(await within(document.body).findByRole('dialog', { name: NEW }, LONG));
  const input = dialog.getByRole('textbox', { name: '写一句话开工' });
  const named = dialog.getByRole<HTMLInputElement>('textbox', { name: '名称' });
  await waitFor(() => expect(named).toHaveValue(dateName()));
  await waitFor(() => expect(named).toHaveFocus());
  const project = (name: string) => dialog.findByRole('button', { name }, LONG);
  return { dialog, named, input, project };
}
const closed = () => waitFor(() => expect(within(document.body).queryByRole('dialog')).toBeNull());

async function pick(dialog: ReturnType<typeof within>, from: string, to: string) {
  await userEvent.click(await dialog.findByRole('button', { name: from }, LONG));
  const menu = await dialog.findByRole('listbox', undefined, LONG);
  await userEvent.click(within(menu).getByRole('option', { name: new RegExp(to) }));
  await waitFor(() => expect(menu).not.toBeInTheDocument());
}

export const StartProject: Story = {
  name: '新开的弹窗默认选当前 Coordinator 的项目，从组名旁边点就是那个项目：空框不留换过的，写了内容就留着当时的',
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
    await expect(within(page.root()).getByRole('button', { name: NEW })).toHaveFocus();

    const again = await openDialog(page);
    await expect(await again.project('vibench')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await closed();

    await userEvent.click(await page.row('站点的第 1 件事'));
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-notes-1')));
    const beside = await openDialog(page, `在 vibench ${NEW}`);
    await expect(await beside.project('vibench')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await closed();
    const other = await openDialog(page);
    await expect(await other.project('notes-site')).toBeVisible();
    await userEvent.type(other.input, '给页脚加上更新时间');
    await userEvent.keyboard('{Escape}');
    await closed();

    // Written for notes-site: it stays so, here and in the home page's composer.
    await userEvent.click(await page.row(SEARCH));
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
  name: '从弹窗开工：项目菜单上 Esc 先关菜单，没建成稿子和光标都还在，在日历按钮上按 ⌘↵ 也开工，建成就进到新的',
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
    const menu = await dialog.findByRole('listbox', undefined, LONG);
    // Out of the dialog, nothing cutting it: its last row is what is hit there.
    const last = within(menu).getAllByRole('option').at(-1)!;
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
    await userEvent.keyboard('{Enter}');
    await expect(await dialog.findByRole('alert', undefined, LONG)).toHaveTextContent('设备不在线');
    await expect(input).toHaveValue('给搜索定一个基线');
    await waitFor(() => expect(input).toHaveFocus());
    delete server.world.answers.startDeck;
    dialog.getByRole('button', { name: '要不要自动填日期' }).focus();
    await userEvent.keyboard(BEGIN);
    await expect(dialog.queryByRole('menu')).toBeNull();
    await closed();
    await waitFor(() => expect(address()).not.toBe(paths.coordinator('c-search')));
    await expect(server.deckStarts.at(-1)).toMatchObject({ projectId: 'p-vibench', text: '给搜索定一个基线' });
    await waitFor(async () => expect((await page.thread()).textContent).toContain('给搜索定一个基线'), LONG);
    await waitFor(() => expect(page.lit()).toHaveLength(1));
    await expect(storyRouter.current!.state.location.state).toMatchObject({ deck: { projectId: 'p-vibench' } });
  },
};

export const StartKeys: Story = {
  name: '弹窗全程用键盘：光标在日期后面，Tab 依次到正文和项目，回车搜项目再回车选定，⌘↵ 选定就开工；Esc 关掉，没写过的稿子仍是空的',
  parameters: { world: manyWorld() },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    await openDialog(page);
    await userEvent.keyboard('{Escape}');
    await closed();
    await expect(within(page.root()).getByRole('button', { name: NEW })).toHaveFocus();

    const { dialog, named, input, project } = await openDialog(page);
    await expect(named.selectionStart).toBe(dateName().length);
    await userEvent.keyboard(' 弹窗');
    await expect(named).toHaveValue(dateName() + ' 弹窗');
    await userEvent.tab();
    await expect(input).toHaveFocus();
    await userEvent.tab({ shift: true });
    await expect(named).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard('改键盘操作');
    await userEvent.tab();
    await expect(await project('vibench')).toHaveFocus();

    await userEvent.keyboard('{Enter}');
    const search = await dialog.findByRole('combobox', { name: '搜索项目的名称或路径' });
    await waitFor(() => expect(search).toHaveFocus());
    const names = () => dialog.getAllByRole('option').map((row) => row.querySelector('span')!.textContent);
    // The chosen one, then the one just added, then by use. The rest is said to be there.
    await expect(names()).toHaveLength(10);
    await expect(names().slice(0, 4)).toEqual(['vibench', 'Code', 'notes-site', 'paper-notes']);
    await expect(dialog.getByText('最近用过的 10 个，共 16 个')).toBeVisible();
    await userEvent.keyboard('agent');
    await expect(names()).toEqual(['agent-logbook']);
    await userEvent.keyboard('{Enter}');
    await waitFor(async () => expect(await project('agent-logbook')).toHaveFocus());
    await expect(dialog.queryByRole('listbox')).toBeNull();

    // ⌘↵ in the list begins in the row it is at; without a row, not in the project chosen before.
    await userEvent.keyboard('{Enter}');
    const again = await dialog.findByRole('combobox');
    await waitFor(() => expect(again).toHaveFocus());
    await userEvent.keyboard('nowhere' + BEGIN);
    await expect(dialog.getByText('没有名称或路径里有「nowhere」的项目')).toBeVisible();
    await expect(server.deckStarts).toHaveLength(0);
    await userEvent.clear(again);
    await userEvent.keyboard('tiny' + BEGIN);
    await waitFor(() =>
      expect(server.deckStarts.at(-1)).toMatchObject({
        projectId: 'p-tiny-shop',
        title: dateName() + ' 弹窗',
        text: '改键盘操作',
      }),
    );
  },
};

export const StartWalk: Story = {
  tags: ['!test'],
  name: '自己走一遍 · 16 个项目，按 ⌘O 新开一个 Coordinator，全程用键盘',
  parameters: { world: manyWorld() },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    await page.row(SEARCH);
    await userEvent.click(within(page.root()).getByRole('button', { name: NEW }));
  },
};

export const Shortcuts: Story = {
  name: '⌘L 加回车去你最近说话的另一个，直接打字，选当前这个也一样，连按两次交还浏览器，选过项目就只在它里面去；⌘O 开着弹窗时也能换走；⌘F 开关搜索消息',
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

    // Over that dialog: going away from the bar leaves the dialog too.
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
  name: '在侧栏里结束打开着的这个：确认框不被侧栏裁掉，留在这一页变成只读，行留在原处',
  beforeEach: () => {
    const { now } = Date;
    return () => {
      Date.now = now;
    };
  },
  parameters: { world: endingWorld() },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    const thread = await page.thread();
    const row = await page.row(SEARCH);
    const before = page.rows();
    const { key } = storyRouter.current!.state.location;

    await page.choose(SEARCH, '结束');
    const asked = await page.canvas.findByRole('dialog', { name: `结束「${SEARCH}」？` });
    // Wider than the sidebar: all of it is in front of the Thread.
    const box = asked.getBoundingClientRect();
    await expect(box.right).toBeGreaterThan(page.root().getBoundingClientRect().right);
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
    await expect(await page.button('重新打开')).toBeVisible();
    // Ended by the mouse, nothing in the list has the keyboard's focus: that would keep the row there for good.
    await expect(page.list().querySelector(':focus-visible')).toBeNull();
    await expect(row).toHaveTextContent('刚刚结束');
    await expect(page.lit()).toEqual([row]);
    await expect(page.rows()).toEqual(before);
    await expect(storyRouter.current!.state.location.key).toBe(key);
    await expect(address()).toBe(paths.coordinator('c-search'));
  },
};

export const ReadFails: Story = {
  name: '等你处理的事读不到，Coordinators 照常；重试后就有',
  parameters: {
    world: listWorld({
      answers: { getDeckAttention: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    }),
  },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await expect(await page.row('站点的第 1 件事')).toBeVisible();
    await userEvent.click(page.tab('waits'));
    await expect(await page.canvas.findByText(/读不到等你处理的事/, undefined, LONG)).toBeVisible();
    delete server.world.answers.getDeckAttention;
    await userEvent.click(within(page.list()).getByRole('button', { name: '重试' }));
    await expect(await page.wait('中文分词')).toBeVisible();
  },
};

export const Dark: Story = {
  tags: ['!test'],
  name: '深色',
  globals: { theme: 'dark' },
  play: async ({ canvasElement }) => {
    const page = parts(canvasElement);
    await page.thread();
    await page.row('站点的第 1 件事');
  },
};
