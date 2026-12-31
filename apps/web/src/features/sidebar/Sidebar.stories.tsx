import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { DeckPage } from '@/features/deck/DeckPage.tsx';
import { readSidebarView, SIDEBAR_KEY } from '@/lib/sidebar-list.ts';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import { flag, routerCall, worker, working } from '@/storybook/coordinator/build.ts';
import type { World } from '@/storybook/fake-server.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { deckWorld, fromSearch, quiet, waitsWorld } from '@/storybook/scenes/deck.ts';
import { alerting } from '@/storybook/scenes/quota-alerts.ts';
import { sidebarParts } from '@/storybook/sidebar-parts.ts';

// The two lists on the left of every main page, beside the home page. What they do beside a Coordinator that is open is
// in pages/SidebarAtWork.stories.tsx.

const meta = {
  title: '页面/侧栏',
  id: 'sidebar',
  component: DeckPage,
  parameters: { url: paths.deck(), world: waitsWorld },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof DeckPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const SEARCH = 'Issue 全文搜索';
const PROC = 'Dispatcher 进程登记重构';
const BENCH = '搜索的性能基线';
const TOC = '目录跟随阅读进度';

/** Projects in this order, the rest as the world has them. */
const placed = (world: World, layout: World['deckLayout']): World => ({
  ...world,
  deckLayout: { projects: ['p-vibench', 'p-notes'], ...layout },
});
const onWaits = (waits: object = {}) => localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ tab: 'waits', waits }));

export const Coordinators: Story = {
  name: 'Coordinators：按项目或状态分组，换先后，收起的组带着数字，刷新后都还在',
  parameters: { world: placed(waitsWorld, {}) },
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    await side.row(SEARCH);
    await expect(side.groups()).toEqual(['vibench', 'notes-site']);
    // Those that wait first, then those at work; in one state what entered it last on top.
    const all = [SEARCH, PROC, BENCH, TOC];
    await waitFor(() => expect(side.rows()).toEqual(all));

    await userEvent.click(side.mode(/^最近的在上/));
    await waitFor(() => expect(side.rows()).toEqual([PROC, SEARCH, BENCH, TOC]));
    await userEvent.click(side.mode(/^最久的在上/));
    await userEvent.click(side.mode(/^按项目分组/));
    await waitFor(() => expect(side.groups()).toEqual(['等你处理', '正在工作']));
    await expect(side.rows()).toEqual([SEARCH, PROC, TOC, BENCH]);

    await userEvent.click(side.fold(/^等你处理/));
    await waitFor(() => expect(side.rows()).toEqual([BENCH]));
    await expect(side.fold(/^等你处理/)).toHaveTextContent('等你处理3');
    await expect(within(side.group('等你处理')).getByLabelText(/^\d+ 件等你处理$/)).toBeVisible();
    await expect(readSidebarView(window).coordinators).toMatchObject({ group: 'phase', order: 'new' });
    await expect(readSidebarView(window).coordinators.folded).toContain('phase:waiting');

    // Folds of one way to group are not another's.
    await userEvent.click(side.mode(/^按状态分组/));
    await waitFor(() => expect(side.rows()).toEqual(all));
  },
};

export const Pinned: Story = {
  name: '固定：在菜单里固定，拖进去排先后，拖出来取消；没存上就恢复原样并说明',
  parameters: { world: placed(waitsWorld, {}) },
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    await side.row(BENCH);
    await side.choose(BENCH, '固定在最上面');
    await waitFor(() => expect(side.groups()).toEqual(['固定', 'vibench', 'notes-site']));
    await expect(within(side.group('固定')).getByRole('link', { name: new RegExp(BENCH) })).toBeVisible();
    await expect(within(side.group('vibench')).queryByRole('link', { name: new RegExp(BENCH) })).toBeNull();

    await side.drag(await side.row(TOC), await side.row(BENCH), 'above');
    await waitFor(() => expect(side.rows().slice(0, 2)).toEqual([TOC, BENCH]));
    await side.drag(await side.row(TOC), side.group('vibench'), 'above');
    await waitFor(() => expect(within(side.group('固定')).getAllByRole('link')).toHaveLength(1));

    // The page has it before the server does.
    await waitFor(() => {
      expect(server.layoutWrites).toHaveLength(3);
      expect(server.world.deckLayout?.pinned).toEqual(['c-bench']);
    });

    server.world.answers.saveDeckLayout = { fail: { status: 500, code: 'internal_error', message: '服务器出错' } };
    await side.choose(BENCH, '取消固定');
    await expect(await within(side.root()).findByRole('alert')).toHaveTextContent('已经恢复成原来的样子');
    await waitFor(() => expect(side.groups()).toEqual(['固定', 'vibench', 'notes-site']));
    await expect(server.layoutWrites.map(({ pinned }) => pinned)).toEqual([
      ['c-bench'],
      ['c-toc', 'c-bench'],
      ['c-bench'],
      [],
    ]);
  },
};

export const NewProjectFirst: Story = {
  name: '首次出现的项目排在最上，已有项目再开不动，全部结束后重新打开又排最上',
  parameters: { world: placed(waitsWorld, {}) },
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    await side.row(TOC);
    await server.api.createCoordinator('blog');
    const order = ['blog', 'vibench', 'notes-site'];
    await waitFor(() => expect(side.groups()).toEqual(order));
    await server.api.createCoordinator('p-vibench');
    await waitFor(() => expect(side.rows()).toHaveLength(6));
    await expect(side.groups()).toEqual(order);
    await server.api.endCoordinator('c-toc');
    await waitFor(() => expect(side.groups()).not.toContain('notes-site'));
    await server.api.reopenCoordinator('c-toc');
    await waitFor(() => expect(side.groups()).toEqual(['notes-site', 'blog', 'vibench']));
  },
};

export const ProjectOrder: Story = {
  name: '拖项目：换它在侧栏里的先后，项目表跟着变',
  parameters: { url: paths.projects(), world: placed(waitsWorld, {}) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const side = sidebarParts(canvasElement);
    await side.row(TOC);
    const table = await canvas.findByRole('table', { name: '项目' });
    const names = () => [...table.querySelectorAll('.pm-open')].slice(0, 2).map((each) => each.textContent);
    await waitFor(() => expect(names()).toEqual(['vibench', 'notes-site']));
    await side.drag(side.fold(/^notes-site/), side.group('vibench'), 'above');
    await waitFor(() => expect(side.groups()).toEqual(['notes-site', 'vibench']));
    await expect(names()).toEqual(['notes-site', 'vibench']);

    await side.drag(table.querySelector('[data-id=p-vibench]')!, table.querySelector('[data-id=p-notes]')!, 'above');
    await waitFor(() => expect(names()).toEqual(['vibench', 'notes-site']));
    await waitFor(() => expect(side.groups()).toEqual(['vibench', 'notes-site']));
  },
};

// Only what the lists wait for runs on this clock. Reads and the page's clock run normally.
function listClock() {
  let now = 0;
  const waiting = new Set<{ run: () => void; at: number }>();
  return {
    start(run: () => void, ms: number) {
      const own = { run, at: now + ms };
      waiting.add(own);
      return () => waiting.delete(own);
    },
    pass(ms: number) {
      now += ms;
      for (const own of [...waiting])
        if (own.at <= now) {
          waiting.delete(own);
          own.run();
        }
    },
  };
}
const clock = listClock();

export const Steady: Story = {
  name: '鼠标在列表上时来一件事：行里照常更新，位置不变；移开或停下三秒才换位置',
  parameters: { world: placed(waitsWorld, {}), sidebarTimer: clock.start },
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    const target = await side.row(BENCH);
    await side.row(TOC);
    const work = server.world.coordinators!.find((c) => c.id === 'c-bench')!.demo.work;
    const push = () => server.push({ type: 'deck.changed', projectId: 'p-vibench', coordinatorId: 'c-bench' });
    const wait = (n: number) => {
      const createdAt = new Date().toISOString();
      work.entries = [...work.entries, routerCall(n, createdAt, null, 'read_status', {})];
      work.flags = Array.from({ length: n }, (_, i) =>
        flag(i + 1, `要你定第 ${i + 1} 件`, { blocking: true, createdAt }),
      );
      push();
    };
    const move = () => target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
    const before = side.rows();
    const { top } = target.getBoundingClientRect();
    move();
    wait(1);
    await waitFor(() => expect(target).toHaveTextContent('1 件等你处理'));
    await expect(side.rows()).toEqual(before);
    await expect(target.getBoundingClientRect().top).toBe(top);
    target.dispatchEvent(
      new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body }),
    );
    await waitFor(() => expect(side.rows()[0]).toBe(BENCH));

    move();
    clock.pass(2500);
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }));
    work.flags = [];
    push();
    await waitFor(() => expect(target).not.toHaveTextContent('件等你处理'));
    clock.pass(2999);
    await expect(side.rows()[0]).toBe(BENCH);
    clock.pass(1);
    await waitFor(() => expect(side.rows()).toEqual(before));
  },
};

export const Card: Story = {
  name: '鼠标停在一行上：卡片写全名字、进展和每一件等你处理的事，点一件就去',
  parameters: { world: placed(waitsWorld, {}), sidebarTimer: clock.start },
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    const row = await side.row(TOC);
    await waitFor(() => expect(row).toHaveTextContent('2 件等你处理'));
    await userEvent.hover(row);
    clock.pass(549);
    await expect(document.querySelector('.sb-card')).toBeNull();
    clock.pass(1);
    const card = within(await within(document.body).findByRole('group', { name: TOC }));
    await expect(card.getByText(/^notes-site/)).toBeVisible();
    await userEvent.click(await card.findByRole('link', { name: /字体的授权快到期了/ }));
    await waitFor(() => expect(storyRouter.current!.state.location.search).toBe('?flag=2'));
    await expect(document.querySelector('.sb-card')).toBeNull();
  },
};

const reminded = quiet('c-ci', '等 CI 修好再合并', -200);
reminded.demo.reminders = [
  { id: 'R1', dueAt: '2026-12-23T01:30:00.000Z', text: '看 CI 修好没有', createdAt: reminded.createdAt },
];

export const EndRow: Story = {
  name: '结束：没在做事的直接结束，留在原处能重新打开；会打断事情的先确认',
  parameters: {
    // 换正文字体 is the only one of its project, whose group stands before another.
    world: placed(
      {
        ...deckWorld,
        coordinators: [...deckWorld.coordinators!, quiet('c-font', '换正文字体', -100, 'p-notes'), reminded],
      },
      { projects: ['p-notes', 'p-vibench'] },
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const side = sidebarParts(canvasElement);
    const ends = () => server.coordinatorWrites.filter(({ call }) => call === 'end').map(({ id }) => id);
    const chooseEnd = async (title: string) => {
      (await side.more(title)).focus();
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(canvas.getByRole('menuitem', { name: '固定在最上面' })).toHaveFocus());
      await userEvent.keyboard('{End}');
      await waitFor(() => expect(canvas.getByRole('menuitem', { name: '结束' })).toHaveFocus());
      await userEvent.keyboard('{Enter}');
    };

    // By the keyboard alone: the focus goes from ⋯ to 重新打开 in the same place, and back.
    const row = await side.row('换正文字体');
    await side.row(BENCH);
    const before = side.rows();
    await chooseEnd('换正文字体');
    const again = await canvas.findByRole('button', { name: '重新打开' });
    await waitFor(() => expect(again).toHaveFocus());
    await expect(row).toHaveTextContent('刚刚结束');
    // Even after the hover snapshot is released, the undo row must not jump to the end.
    await fireEvent.pointerOut(again, { pointerType: 'mouse', relatedTarget: document.body });
    await expect(side.groups().slice(0, 2)).toEqual(['notes-site', 'vibench']);
    await expect(side.rows()).toEqual(before);
    await expect(ends()).toEqual(['c-font']);
    await userEvent.keyboard('{Enter}');
    await waitFor(async () => expect(await side.more('换正文字体')).toHaveFocus());
    await expect(row).not.toHaveTextContent('刚刚结束');
    await expect(side.rows()).toEqual(before);

    await chooseEnd(BENCH);
    const asked = await canvas.findByRole('dialog', { name: `结束「${BENCH}」？` });
    await expect(asked).toHaveTextContent('还有 1 个 Worker 在工作，会被停下：bench。');
    await waitFor(() => expect(within(asked).getByRole('button', { name: '结束' })).toHaveFocus());
    await userEvent.tab({ shift: true });
    await expect(within(asked).getByRole('button', { name: '取消' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(async () => expect(await side.more(BENCH)).toHaveFocus());
    await expect(canvas.queryByRole('dialog')).toBeNull();

    // What it is doing cannot be read: it is not ended, and says why.
    server.world.answers.getCoordinator = { fail: { status: 500, code: 'internal_error', message: '服务器出错' } };
    await chooseEnd('等 CI 修好再合并');
    await expect(await canvas.findByRole('alert')).toHaveTextContent('结束没成功：服务器出错');
    delete server.world.answers.getCoordinator;
    await chooseEnd('等 CI 修好再合并');
    await expect(await canvas.findByRole('dialog')).toHaveTextContent(/的提醒不会响：「看 CI 修好没有」/);
    await expect(canvas.queryByRole('alert')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(canvas.queryByRole('dialog')).toBeNull());
    await expect(side.rows()).toEqual(before);
    await expect(ends()).toEqual(['c-font']);
  },
};

export const QuotaAlerts: Story = {
  name: '菜单里关掉、打开额度提醒；配置里没有规则的没有这一项',
  parameters: {
    world: {
      ...deckWorld,
      coordinators: [
        ...deckWorld.coordinators!,
        alerting(quiet('c-docs', '整理 API 文档', -100)),
        quiet('c-plain', '更新依赖', -120),
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const side = sidebarParts(canvasElement);
    const items = async (title: string) => {
      (await side.more(title)).focus();
      await userEvent.keyboard('{Enter}');
      return (await canvas.findAllByRole('menuitem')).map((item) => item.textContent);
    };
    const closed = () => waitFor(() => expect(canvas.queryByRole('menu')).toBeNull());
    const choose = async (name: string) => {
      await userEvent.click(canvas.getByRole('menuitem', { name }));
      await closed();
    };
    const sent = () => server.coordinatorWrites.map(({ call, id, quotaAlerts }) => ({ call, id, quotaAlerts }));
    const PIN = '固定在最上面';

    await expect(await items('更新依赖')).toEqual([PIN, '静音通知', '结束']);
    await userEvent.keyboard('{Escape}');
    await closed();

    await expect(await items('整理 API 文档')).toEqual([PIN, '静音通知', '关闭额度提醒', '结束']);
    await choose('关闭额度提醒');
    await waitFor(() => expect(sent()).toEqual([{ call: 'update', id: 'c-docs', quotaAlerts: false }]));
    await waitFor(async () => {
      const shown = await items('整理 API 文档');
      if (shown[2] !== '打开额度提醒') await userEvent.keyboard('{Escape}');
      expect(shown).toEqual([PIN, '静音通知', '打开额度提醒', '结束']);
    });

    server.world.answers.updateCoordinator = { fail: { status: 500, code: 'internal_error', message: '服务器出错' } };
    await choose('打开额度提醒');
    await expect(await canvas.findByRole('alert')).toHaveTextContent('打开额度提醒没成功：服务器出错');
    delete server.world.answers.updateCoordinator;
    await expect(await items('整理 API 文档')).toEqual([PIN, '静音通知', '打开额度提醒', '结束']);
  },
};

export const Mute: Story = {
  name: '静音通知：键盘进二级菜单选时长，名字后面出现标记；换时长、取消；存不上时说为什么',
  parameters: { world: atNoon(deckWorld) },
  beforeEach: noonClock,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const side = sidebarParts(canvasElement);
    const row = await side.row(BENCH);
    const more = await side.more(BENCH);
    const mark = () => within(row).queryByRole('img', { name: /^通知已静音/ });
    const closed = () => waitFor(() => expect(canvas.queryByRole('menu')).toBeNull());
    const choices = () => canvas.getAllByRole('menuitemradio');
    const height = row.getBoundingClientRect().height;

    // By the keyboard alone, in and out of the second menu.
    more.focus();
    await userEvent.keyboard('{Enter}{ArrowDown}');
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
    await expect(row.getBoundingClientRect().height).toBe(height);
    await waitFor(() => expect(more).toHaveFocus());

    // By the mouse: a press opens it too.
    fireEvent.contextMenu(row);
    await userEvent.click(await canvas.findByRole('menuitem', { name: `已静音 到 ${until}` }));
    await waitFor(() =>
      expect(choices().map((each) => each.ariaChecked)).toEqual(['false', 'true', 'false', 'false', 'false']),
    );
    server.world.answers.updateCoordinator = { fail: { status: 500, code: 'internal_error', message: '服务器出错' } };
    await userEvent.click(choices()[4]!);
    await expect(await canvas.findByRole('alert')).toHaveTextContent('没有静音：服务器出错');
    await expect(mark()!.ariaLabel).toContain(until);
    delete server.world.answers.updateCoordinator;
    fireEvent.contextMenu(row);
    await userEvent.click(await canvas.findByRole('menuitem', { name: `已静音 到 ${until}` }));
    await userEvent.click(await canvas.findByRole('menuitemradio', { name: /^一直静音/ }));
    await waitFor(() => expect(mark()).toHaveAccessibleName(/直到取消$/));
    await expect(canvas.queryByRole('alert')).toBeNull();

    await closed();
    fireEvent.contextMenu(row);
    await userEvent.click(await canvas.findByRole('menuitem', { name: '已静音 直到取消' }));
    await userEvent.click(await canvas.findByRole('menuitem', { name: '取消静音' }));
    await waitFor(() => expect(mark()).toBeNull());
    await expect(server.coordinatorWrites.map(({ id, noticeMute }) => [id, noticeMute])).toEqual([
      ['c-bench', { until: expect.any(String) }],
      ['c-bench', { until: null }],
      ['c-bench', { until: null }],
      ['c-bench', null],
    ]);
  },
};

export const Waits: Story = {
  name: '待处理：标签上是件数，按 Coordinator 分组或不分组，换先后，去工作页再后退都还在',
  parameters: { world: waitsWorld },
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    await waitFor(() => expect(side.tab('waits')).toHaveTextContent('待处理5'));
    await userEvent.click(side.tab('waits'));
    await waitFor(() => expect(side.asks()).toHaveLength(5));
    // The group of what has waited longest comes first.
    await expect(side.groups()).toEqual([TOC, PROC, SEARCH]);
    await expect(side.asks().slice(0, 2)).toEqual(['线上的旧文章没有小节标题', '字体的授权快到期了，要你续']);
    await userEvent.click(side.mode(/^等得最久的在上/));
    await waitFor(() => expect(side.groups()).toEqual([TOC, SEARCH, PROC]));
    await expect(side.asks()[0]).toBe('字体的授权快到期了，要你续');

    await userEvent.click(side.fold(new RegExp(`^${TOC}`)));
    await waitFor(() => expect(side.asks()).toHaveLength(3));
    await expect(side.fold(new RegExp(`^${TOC}`))).toHaveTextContent('2');
    await userEvent.click(side.mode(/^按 Coordinator 分组/));
    await waitFor(() => expect(side.asks()).toHaveLength(5));
    await expect(side.groups()).toEqual([]);
    // Whose it is, and of which project.
    const whose = (await side.wait('字体的授权')).querySelector('.who')!;
    await expect([...whose.children].map((each) => each.textContent)).toEqual([TOC, 'notes-site']);
    await expect(readSidebarView(window).waits).toEqual({ group: false, order: 'new' });

    await userEvent.click(await side.wait('中文分词'));
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toBe(paths.coordinator('c-search')));
    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toBe('/'));
    await expect(side.tab('waits')).toHaveAttribute('aria-selected', 'true');
    await expect(side.asks()).toHaveLength(5);
  },
};

export const Shelf: Story = {
  name: '待处理里搁置：失败后重试，原处撤销，再搁置并移开鼠标以后收起',
  parameters: { world: waitsWorld, shelfUndoMs: 50 },
  beforeEach: () => onWaits(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const side = sidebarParts(canvasElement);
    const row = () => canvas.getByText(/线上.*小节标题/).closest<HTMLElement>('.sb-td')!;
    await side.wait('线上的旧文章');
    const action = (name: string) => within(row()).getByRole('button', { name });
    const before = row().querySelector('.when')!.textContent;
    server.world.answers.sendCoordinatorMessage = { fail: { status: 0, code: 'network_error', message: '连不上主机' } };
    await userEvent.hover(row());
    await userEvent.click(action('搁置'));
    expect(await canvas.findByRole('alert')).toHaveTextContent('连不上主机');
    delete server.world.answers.sendCoordinatorMessage;
    await userEvent.click(action('搁置'));
    await waitFor(() => expect(row()).toHaveTextContent('已搁置'));
    await userEvent.click(action('撤销'));
    await waitFor(() => expect(row()).not.toHaveTextContent('已搁置'));
    expect(row().querySelector('.when')!.textContent).toBe(before);
    await userEvent.hover(row());
    await userEvent.click(action('搁置'));
    await waitFor(() => expect(row()).toHaveTextContent('已搁置'));
    // Move both pointer and keyboard focus out. Either one alone keeps Undo available.
    await userEvent.unhover(row());
    await userEvent.click(canvas.getByRole('heading', { name: '首页' }));
    await waitFor(() => expect(canvas.queryByText(/线上.*小节标题/)).toBeNull());
  },
};

export const Width: Story = {
  name: '侧栏的宽度：键盘调，双击恢复',
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    await side.row(SEARCH);
    const grip = within(canvasElement).getByRole('separator', { name: '侧栏的宽度' });
    grip.focus();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    await expect(side.root().offsetWidth).toBe(292);
    await expect(readSidebarView(window).width).toBe(292);
    await userEvent.dblClick(grip);
    await expect(side.root().offsetWidth).toBe(276);
  },
};

const busy: World = placed(
  {
    ...waitsWorld,
    coordinators: [
      ...waitsWorld.coordinators!,
      quiet('c-docs', '整理 API 文档', -100),
      (() => {
        const row = quiet('c-font', '换正文字体', 200, 'p-notes');
        row.demo.work.workers = [worker('fonts', working(fromSearch(40)))];
        return row;
      })(),
    ],
  },
  { pinned: ['c-search'] },
);
const look = { tags: ['!test'], parameters: { world: busy } };
export const Dark: Story = { ...look, name: '深色：Coordinators', globals: { theme: 'dark' } };
export const DarkWaits: Story = {
  ...look,
  name: '深色：待处理',
  globals: { theme: 'dark' },
  beforeEach: () => onWaits(),
};

export const Digest: Story = {
  name: '点开合并提醒切到待处理，已经在首页也能切换',
  parameters: { url: paths.waits(), world: waitsWorld },
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    const opened = async () => {
      await waitFor(() => expect(side.asks()).toHaveLength(5));
      await waitFor(() => expect(storyRouter.current!.state.location.search).toBe(''));
    };
    await opened();
    await userEvent.click(side.tab('coordinators'));
    await waitFor(() => expect(side.asks()).toHaveLength(0));
    await storyRouter.current!.navigate(paths.waits());
    await opened();
  },
};
