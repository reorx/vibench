import { pageSays } from '@vibench/connection/page-marks';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { SWITCHER_NAME } from '@/lib/coordinator-switcher.ts';
import { keepVisits, noteVisit, RECENT_KEY, readVisits, type Visit } from '@/lib/recent-coordinators.ts';
import { questionGroup, routerCall } from '@/storybook/coordinator/build.ts';
import { appStart, freshCoordinator } from '@/storybook/coordinator/home-demo.ts';
import type { World } from '@/storybook/fake-server.ts';
import { project } from '@/storybook/fixtures.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server, sync } from '@/storybook/runtime.ts';
import { ARTIFACTS_ID, artifactsWorld } from '@/storybook/scenes/coordinator-artifacts.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { shortcut } from '@/storybook/shortcut.ts';
import { sidebarParts } from '@/storybook/sidebar-parts.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 切换到最近看过的 Coordinator（kb/docs/web/home-and-projects.md「快捷键和 cmd bar」），走应用的路由、数据层和假 Server。
// 按键是脚本按的：浏览器标签页留不留给自己、网页文件里按的，这里验不出来（test/build/page-marks-*.test.ts）。

const AT = '2026-12-03T06:00:00.000Z';
const LONG_NAME = '把托管 Web 的离线外壳换成按版本保存，并在 Mac 升级以后提示用户刷新页面';
const LOG = 'cfl_switch_log';

function switcherWorld(): World {
  const files = artifactsWorld();
  const [withFiles] = files.coordinators!;
  withFiles!.demo.work.title = '首页的两版设计';
  const member = { path: 'note.txt', name: 'note.txt', mime: 'text/plain', size: 8, fileId: 'cfl_switch_note' };
  withFiles!.demo.work.artifacts.find((item) => item.n === 7)!.files = [member];
  const { coordinators } = appStart();
  const search = coordinators.find((each) => each.id === 'c-search')!.demo.work;
  const said = search.entries.findIndex((entry) => entry.kind === 'user.message');
  const file = { fileId: LOG, name: '记录.txt', mime: 'text/plain', size: 12, width: null, height: null, delivered: true };
  search.entries = search.entries.map((entry, at) => (at === said ? { ...entry, attachments: [file] } : entry) as never);
  const made = (id: string, title: string, projectId: string, name: string) => {
    const where = { project: name, device: 'Atlas', cwd: `~/code/${name}` };
    const record = freshCoordinator(id, projectId, 'dev_local', where, new Date(AT));
    record.demo.work.title = title;
    return record;
  };
  const world = coordinatorWorld({
    coordinators: [
      withFiles!,
      ...coordinators,
      made('c-shell', LONG_NAME, 'p-long', 'vibench-hosted-relay-and-web'),
      made('c-notes', '站点的搜索', 'p-notes', 'notes-site'),
      made('c-rss', 'RSS 输出全文', 'p-notes', 'notes-site'),
    ],
    coordinatorTexts: { ...files.coordinatorTexts, [LOG]: 'frame 1', [member.fileId]: 'note one' },
  });
  const long = project({
    id: 'p-long',
    name: 'vibench-hosted-relay-and-web',
    deviceId: 'dev_local',
    path: '~/code/vibench-hosted',
  });
  return { ...world, projects: [...world.projects!, long] };
}

/** Only the wait before the list runs on this clock. */
function listClock() {
  let waiting: (() => void) | null = null;
  return {
    start: (run: () => void) => {
      waiting = run;
      return () => void (waiting = null);
    },
    pass: () => {
      waiting?.();
      waiting = null;
    },
  };
}
const clock = listClock();

const seen = (...ids: string[]) => localStorage.setItem(RECENT_KEY, JSON.stringify(ids.map((id): Visit => ({ id, search: '' }))));

const meta = {
  title: 'Coordinator/切换到最近看过的',
  id: 'coordinator-switcher',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator('c-search'), world: switcherWorld(), rails: ['components'], switcherTimer: clock.start },
  globals: { viewport: { value: 'wide', isRotated: false } },
  beforeEach: () => {
    clock.pass();
    seen('c-proc', 'c-shell', 'c-release', ARTIFACTS_ID, 'c-notes', 'c-rss');
  },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const body = within(document.body);
const address = () => {
  const { pathname, search } = storyRouter.current!.state.location;
  return pathname + search;
};
const list = () => body.queryByRole('listbox', { name: SWITCHER_NAME, hidden: true });
const rows = () => within(list()!).getAllByRole('option', { hidden: true });
const names = () => rows().map((row) => row.querySelector('.nm')!.textContent);
const on = () =>
  rows()
    .find((row) => row.ariaSelected === 'true')!
    .querySelector('.nm')!.textContent;
/** The input of the page that is there, once it is the page of `title`. */
const input = async (canvasElement: HTMLElement, title: string) => {
  await waitFor(
    () => expect(canvasElement.querySelector('.center .title-name:not([data-kept-hidden] *)')).toHaveTextContent(title),
    LONG,
  );
  return within(within(canvasElement).getByRole('main', { name: 'Thread' })).findByRole('textbox', undefined, LONG);
};
/** The list the sidebar reads is there: the switcher has it from the same place. */
const ready = async (canvasElement: HTMLElement) => {
  await sidebarParts(canvasElement).row('首页的两版设计');
};
const viewer = () => body.findByRole('dialog', undefined, LONG);
const noViewer = () => waitFor(() => expect(body.queryByRole('dialog')).toBeNull(), LONG);

export const Back: Story = {
  name: '按一下就松开：不出列表，直接回上一个，光标接在没发出的话后面；再按一下回来，文件和 Worker 还开着，从 ⌘L 走的也一样；别的标签页看过的也算',
  parameters: { rails: ['components', 'workers'] },
  play: async ({ canvasElement }) => {
    const user = userEvent.setup();
    const tap = () => user.keyboard('{Control>}{Tab}{/Control}');
    await ready(canvasElement);
    await user.type(await input(canvasElement, 'Issue 全文搜索'), '写了一半');

    await user.click(await sidebarParts(canvasElement).row('首页的两版设计'));
    await input(canvasElement, '首页的两版设计');
    storyRouter.current!.navigate({ search: '?worker=search-web' }, { replace: true });
    await waitFor(() => expect(address()).toContain('worker=search-web'));
    const thread = within(within(canvasElement).getByRole('main', { name: 'Thread' }));
    const pane = canvasElement.querySelector<HTMLElement>('.th-scroll:not([data-kept-hidden] *)')!;
    await user.click(await thread.findByRole('button', { name: /A7-1/ }, LONG));
    const first = await viewer();
    await user.click(await within(first).findByRole('button', { name: /^另带 1 个文件/ }, LONG));
    await user.click(await body.findByRole('menuitemradio', { name: /note\.txt/ }, LONG));
    await waitFor(() =>
      expect(readVisits(window)[0]).toMatchObject({
        id: ARTIFACTS_ID,
        search: expect.stringContaining('file=note.txt'),
      }),
    );
    const top = pane.scrollTop;

    await tap();
    await expect(list()).toBeNull();
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-search')));
    await noViewer();
    const field = await input(canvasElement, 'Issue 全文搜索');
    await waitFor(() => expect(field).toHaveFocus());
    await user.keyboard('，接着写');
    await expect(field).toHaveValue('写了一半，接着写');

    await tap();
    await waitFor(() => expect(address()).toBe(`${paths.coordinator(ARTIFACTS_ID)}?worker=search-web`), LONG);
    const again = await viewer();
    await expect(again).not.toBe(first);
    await waitFor(() => expect(again.querySelector('.rv-head')).toHaveTextContent('A7-1note.txt'), LONG);
    await waitFor(() => expect(again.contains(document.activeElement)).toBe(true), LONG);
    await expect(pane.isConnected).toBe(true);
    // What takes away the layers of a page on the way out is not the user closing the file.
    await shortcut('l');
    await user.click(
      await within(await body.findByRole('dialog', { name: 'Coordinator' })).findByRole('option', {
        name: /Issue 全文搜索/,
      }),
    );
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-search')), LONG);
    await input(canvasElement, 'Issue 全文搜索');
    await tap();
    const dialog = await viewer();
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noViewer();
    await waitFor(() => expect(address()).toBe(`${paths.coordinator(ARTIFACTS_ID)}?worker=search-web`));

    await expect(canvasElement.querySelector('.th-scroll:not([data-kept-hidden] *)')).toBe(pane);
    await expect(pane.scrollTop).toBe(top);
    // Another tab of this browser shows another one meanwhile; then the user comes to this tab again.
    keepVisits(window, noteVisit(readVisits(window), 'c-notes', ''));
    fireEvent.focus(window);
    await expect(readVisits(window).slice(0, 2).map(({ id }) => id)).toEqual([ARTIFACTS_ID, 'c-notes']);
    await tap();
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-notes')));
  },
};

export const Hold: Story = {
  name: '按住出列表，连按往下，到底回第一行，Shift 往上；按着时数字变、行不动；Esc 和切去别的 App 都不换；松开才换',
  play: async ({ canvasElement }) => {
    const user = userEvent.setup();
    await ready(canvasElement);
    const field = await input(canvasElement, 'Issue 全文搜索');
    field.focus();
    await user.keyboard('{Control>}{Tab}');
    await expect(list()).toBeNull();
    clock.pass();
    await waitFor(() => expect(list()).not.toBeNull());
    const order = ['Issue 全文搜索', 'Dispatcher 进程登记重构', LONG_NAME, '首页的两版设计', '站点的搜索', 'RSS 输出全文'];
    await expect(names()).toEqual(order);
    await expect(rows()[0]).toHaveTextContent('当前');
    await expect(on()).toBe(order[1]);
    await user.keyboard('{Tab}{Tab}');
    await expect(on()).toBe(order[3]);
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    await expect(on()).toBe(order[2]);
    // Held down, Tab counts once.
    for (let n = 0; n < 4; n++) fireEvent.keyDown(document.body, { key: 'Tab', ctrlKey: true, repeat: true });
    await expect(on()).toBe(order[2]);
    await user.keyboard('{Tab}{Tab}{Tab}{Tab}');
    await expect(on()).toBe(order[0]);

    // Something new waits meanwhile, and the user is heard elsewhere: its number changes, no row moves.
    const record = server.world.coordinators!.find((each) => each.id === 'c-notes')!.demo.work;
    const askedAt = new Date().toISOString();
    record.entries = [...record.entries, routerCall(1, askedAt, null, 'ask_user', {}, ['Q1'])];
    record.questions = questionGroup(1, { askedEntry: 1, forWorker: null, createdAt: askedAt } as never, [['用哪个字段排序？']]);
    sync.deck.refresh();
    await waitFor(() => expect(within(rows()[4]!).getByLabelText('1 件等你处理')).toBeVisible(), LONG);
    await expect(names()).toEqual(order);

    await user.keyboard('{Tab}{Escape}');
    await expect(list()).toBeNull();
    await user.keyboard('{/Control}');
    await expect(address()).toBe(paths.coordinator('c-search'));
    await expect(field).toHaveFocus();

    await user.keyboard('{Control>}{Tab}{Tab}');
    await expect(list()).not.toBeNull();
    fireEvent.blur(window);
    await waitFor(() => expect(list()).toBeNull());
    await user.keyboard('{/Control}');
    await expect(address()).toBe(paths.coordinator('c-search'));

    await user.keyboard('{Control>}{Tab}{Tab}{Tab}{/Control}');
    await expect(list()).toBeNull();
    await waitFor(() => expect(address()).toBe(paths.coordinator(ARTIFACTS_ID)));
  },
};

export const Mouse: Story = {
  name: '鼠标停在上面不算选，动了才选中，松开鼠标就打开；点外面不换',
  play: async ({ canvasElement }) => {
    const user = userEvent.setup();
    await ready(canvasElement);
    const open = async () => {
      await user.keyboard('{Control>}{Tab}{Tab}');
      await waitFor(() => expect(list()).not.toBeNull());
    };
    await open();
    const layer = document.querySelector('.sw-layer')!;
    fireEvent.pointerMove(rows()[4]!, { clientX: 700, clientY: 500 });
    fireEvent.pointerMove(rows()[4]!, { clientX: 700, clientY: 500 });
    await expect(on()).toBe(LONG_NAME);
    fireEvent.pointerMove(rows()[4]!, { clientX: 701, clientY: 500 });
    await waitFor(() => expect(on()).toBe('站点的搜索'));
    fireEvent.pointerUp(layer);
    await waitFor(() => expect(list()).toBeNull());
    await user.keyboard('{/Control}');
    await expect(address()).toBe(paths.coordinator('c-search'));
    await open();
    fireEvent.pointerUp(rows()[3]!, { ctrlKey: true });
    await waitFor(() => expect(address()).toBe(paths.coordinator(ARTIFACTS_ID)));
    await expect(list()).toBeNull();
    await user.keyboard('{/Control}');
  },
};

export const FromHome: Story = {
  name: '首页上没有「当前」，先选中第一个；菜单里的「快捷键」写着这个键',
  parameters: { url: '/' },
  play: async ({ canvasElement }) => {
    const user = userEvent.setup();
    await ready(canvasElement);
    await user.keyboard('{Control>}{Tab}');
    clock.pass();
    await waitFor(() => expect(list()).not.toBeNull());
    await expect(names()).toEqual(['Dispatcher 进程登记重构', LONG_NAME, '首页的两版设计', '站点的搜索', 'RSS 输出全文']);
    await expect(on()).toBe('Dispatcher 进程登记重构');
    await expect(list()).not.toHaveTextContent('当前');
    await user.keyboard('{Escape}{/Control}');
    await user.click(await within(canvasElement).findByRole('button', { name: '导航与账号' }, LONG));
    await user.click(await body.findByRole('menuitem', { name: '快捷键' }));
    const keys = await body.findByRole('dialog', { name: '快捷键' });
    const line = within(keys).getByText(SWITCHER_NAME).closest('div')!;
    await expect(line).toHaveTextContent('按住不放，连按来选，松开打开');
    await expect(line.querySelector('kbd')!.textContent).toMatch(/^(⌘|Ctrl\+)E$/);
  },
};

export const Files: Story = {
  name: '在网页文件里按的也算，列表盖在文件上面；没有地址的附件，回来时也还开着',
  parameters: { url: paths.coordinator(ARTIFACTS_ID) + '?artifact=A7-1' },
  play: async ({ canvasElement }) => {
    const user = userEvent.setup();
    const dialog = await viewer();
    const frame = await waitFor(() => {
      const found = dialog.querySelector('iframe');
      expect(found).not.toBeNull();
      return found!;
    }, LONG);
    const say = (said: Parameters<typeof pageSays>[0]) =>
      window.dispatchEvent(new MessageEvent('message', { data: pageSays(said), source: frame.contentWindow }));
    await waitFor(() => {
      say({ type: 'switch', by: 1, hold: 'Meta' });
      say({ type: 'switch', by: 1, hold: 'Meta' });
      expect(list()).not.toBeNull();
    }, LONG);
    await expect(document.querySelector('.sw')).toHaveTextContent('松开 ⌘ 打开');
    const at = rows()[2]!.getBoundingClientRect();
    await expect(document.elementFromPoint(at.x + 200, at.y + 20)?.closest('[role=option]')).toBe(rows()[2]);
    fireEvent.keyDown(document.body, { key: 'Escape', metaKey: true, modifierMeta: true });
    await waitFor(() => expect(list()).toBeNull());
    await expect(dialog).toBeInTheDocument();
    keepVisits(window, noteVisit(noteVisit([], 'c-search', ''), ARTIFACTS_ID, '?artifact=A7-1'));
    say({ type: 'switch', by: 1, hold: 'Meta' });
    say({ type: 'letGo', hold: 'Meta' });
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-search')));

    await input(canvasElement, 'Issue 全文搜索');
    await user.click(await within(canvasElement).findByRole('button', { name: /记录\.txt/ }, LONG));
    await waitFor(async () => expect(await viewer()).toHaveTextContent('frame 1'), LONG);
    await user.keyboard('{Control>}{Tab}{/Control}');
    await waitFor(() => expect(address()).toContain('artifact=A7-1'), LONG);
    await user.keyboard('{Control>}{Tab}{/Control}');
    await waitFor(() => expect(address()).toBe(paths.coordinator('c-search')), LONG);
    await waitFor(async () => expect(await viewer()).toHaveTextContent('frame 1'), LONG);
  },
};

/** Held open, to be looked at. */
const look: Story = {
  play: async ({ canvasElement }) => {
    await ready(canvasElement);
    await userEvent.setup().keyboard('{Control>}{Tab}{Tab}');
    await waitFor(() => expect(list()).not.toBeNull());
    const [head, ...others] = rows().map((row) => row.querySelector('.sb-st')!.getBoundingClientRect().left);
    await expect(new Set([head, ...others]).size).toBe(1);
    for (const row of rows()) {
      const box = row.getBoundingClientRect();
      for (const part of row.querySelectorAll('.nm, .pj, .sb-n'))
        await expect(part.getBoundingClientRect().right).toBeLessThanOrEqual(box.right);
    }
  },
};
export const Light: Story = { ...look, name: '浅色：很长的项目名和名字，竖线仍是一条', globals: { theme: 'light' } };
export const Dark: Story = { ...look, name: '深色', globals: { theme: 'dark' } };

export const FromAnotherTab: Story = {
  name: '本页没打开过的文件，按另一个标签页留下的地址打开',
  play: async ({ canvasElement }) => {
    await ready(canvasElement);
    await input(canvasElement, 'Issue 全文搜索');
    keepVisits(window, noteVisit(noteVisit([], ARTIFACTS_ID, '?artifact=A7-1&file=note.txt'), 'c-search', ''));
    await userEvent.keyboard('{Control>}{Tab}{/Control}');
    await waitFor(() => expect(address()).toContain('artifact=A7-1&file=note.txt'), LONG);
    const dialog = await viewer();
    await waitFor(() => expect(dialog.querySelector('.rv-head')).toHaveTextContent('A7-1note.txt'), LONG);
  },
};
