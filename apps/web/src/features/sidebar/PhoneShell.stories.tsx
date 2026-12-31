import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { dateName } from '@/lib/coordinator-name.ts';
import { DeckPage } from '@/features/deck/DeckPage.tsx';
import { queryKeys } from '@/lib/query-keys.ts';
import { readSidebarView } from '@/lib/sidebar-list.ts';
import type { World } from '@/storybook/fake-server.ts';
import { phoneParts } from '@/storybook/phone-parts.ts';
import { storyRouter } from '@/storybook/route.ts';
import { presence, queryClient, server, stream } from '@/storybook/runtime.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { quiet, waitsWorld } from '@/storybook/scenes/deck.ts';
import { openWaits } from '@/storybook/sidebar-parts.ts';

// The main pages of a phone: the two lists with the bar below them, the home page, the projects and one of them. One
// thing after another in the work pages is in pages/CoordinatorMobile.stories.tsx.

const meta = {
  title: '页面/手机主界面',
  id: 'phone-shell',
  component: DeckPage,
  parameters: {
    url: paths.coordinators(),
    world: { ...waitsWorld, deckLayout: { projects: ['p-vibench', 'p-notes'] } } satisfies World,
  },
  globals: { viewport: { value: 'phone', isRotated: false } },
} satisfies Meta<typeof DeckPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const SEARCH = 'Issue 全文搜索';
const BENCH = '搜索的性能基线';
const FONT = '换正文字体';
const narrow = {
  parameters: {
    viewport: {
      options: { narrow: { name: '窄手机 320×568', styles: { width: '320px', height: '568px' }, type: 'mobile' } },
    },
  },
  globals: { viewport: { value: 'narrow', isRotated: false } },
};
const here = () => storyRouter.current!.state.location.pathname;
const back = () => storyRouter.current!.navigate(-1);

export const Lists: Story = {
  name: '打开就是列表：换标签，分组和排序各写一句，进一个再回来都还在',
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    phone.fits();
    await expect(phone.groups()).toEqual(['vibench', 'notes-site']);
    await userEvent.click(phone.page().getByRole('button', { name: /^按项目分组/ }));
    await expect(await phone.page().findByText('按状态分组')).toBeVisible();
    await waitFor(() => expect(phone.groups()).toEqual(['等你处理', '正在工作']));

    await userEvent.click(await phone.tab('待处理'));
    const asks = await waitFor(() => {
      expect(phone.asks().length).toBeGreaterThan(1);
      return phone.asks();
    });
    await userEvent.click(phone.page().getByRole('button', { name: /^按 Coordinator 分组/ }));
    await waitFor(() => expect(phone.groups()).toEqual([]));
    await expect(new Set(phone.asks())).toEqual(new Set(asks));

    await userEvent.click(await phone.tab('Coordinators'));
    await userEvent.click(await phone.row(BENCH));
    await waitFor(() => expect(here()).toBe(paths.coordinator('c-bench')));
    await expect(document.querySelector('.ph-bot')).toBeNull();
    await back();
    await phone.row(SEARCH);
    await expect(phone.groups()).toEqual(['等你处理', '正在工作']);
    await expect(readSidebarView(window)).toMatchObject({ tab: 'coordinators', waits: { group: false } });
  },
};

export const Waits: Story = {
  name: '待处理：一件一行，点一件进到它的 Coordinator',
  beforeEach: openWaits,
  play: async () => {
    const phone = phoneParts();
    await userEvent.click(await phone.wait('中文分词'));
    await waitFor(() => expect(here()).toBe(paths.coordinator('c-search')));
    await expect(await phone.page().findByRole('region', { name: 'Question Q2' })).toBeVisible();
  },
};

export const WaitsFromTop: Story = {
  name: '待处理：点标签从最上面看起，进一件再后退还在原处',
  beforeEach: () => {
    openWaits();
    // Room for a few rows only.
    const short = document.createElement('style');
    short.textContent = '.ph-list { max-height: 120px }';
    document.head.append(short);
    return () => short.remove();
  },
  play: async () => {
    const phone = phoneParts();
    const last = async () => {
      await phone.wait('中文分词');
      return [...phone.list().querySelectorAll<HTMLElement>('.sb-hit')].at(-1)!;
    };
    await last();
    await expect(phone.list().scrollHeight).toBeGreaterThan(phone.list().clientHeight + 60);
    const down = async () => {
      const told = new Promise((done) => phone.list().addEventListener('scroll', done, { once: true }));
      phone.list().scrollTop = 60;
      await told;
    };
    await down();
    (await last()).click();
    await waitFor(() => expect(document.querySelector('.ph-list')).toBeNull());
    await back();
    await last();
    await expect(phone.list().scrollTop).toBe(60);

    await userEvent.click(await phone.tab('Coordinators'));
    await phone.row(SEARCH);
    await userEvent.click(await phone.tab('待处理'));
    await phone.wait('中文分词');
    await expect(phone.list().scrollTop).toBe(0);
  },
};

export const Held: Story = {
  name: '长按出菜单：松手不进去，固定、静音、结束；动了一下就不出',
  parameters: {
    world: { ...waitsWorld, coordinators: [...waitsWorld.coordinators!, quiet('c-font', FONT, -100, 'p-notes')] },
  },
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    const menu = (name = BENCH) => phone.page().findByRole('dialog', { name });
    const moved = await phone.press(BENCH);
    moved.move(30);
    const finger = await phone.press(BENCH);
    const sheet = within(await menu());
    finger.lift();
    await expect(here()).toBe('/');
    await userEvent.click(await sheet.findByRole('button', { name: '固定在最上面' }));
    await waitFor(() => expect(phone.groups()).toEqual(['固定', 'vibench', 'notes-site']));
    await waitFor(() => expect(server.world.deckLayout?.pinned).toEqual(['c-bench']));

    await phone.gone(() => document.querySelector('[role=dialog]'));
    (await phone.press(BENCH)).lift();
    // Too short a press is a tap.
    await waitFor(() => expect(here()).toBe(paths.coordinator('c-bench')));
    await back();
    await phone.row(BENCH);
    const again = await phone.press(BENCH);
    const mute = within(await menu());
    again.lift();
    await userEvent.click(await mute.findByRole('button', { name: '静音通知' }));
    await userEvent.click(await phone.page().findByRole('button', { name: /一直/ }));
    await waitFor(() => expect(document.querySelector('.ph-list .mute-mark')).not.toBeNull());

    await phone.gone(() => document.querySelector('[role=dialog]'));
    const last = await phone.press(BENCH);
    const end = within(await menu());
    last.lift();
    await userEvent.click(await end.findByRole('button', { name: '结束' }));
    // It would cut a Worker short: asked first.
    const ask = within(await phone.page().findByRole('dialog', { name: `结束「${BENCH}」？` }));
    await userEvent.click(await ask.findByRole('button', { name: '取消' }));

    // Nothing to cut short: ended at once, where it stands.
    await phone.gone(() => document.querySelector('[role=dialog]'));
    const rows = phone.rows();
    const quietly = await phone.press(FONT);
    const plain = within(await menu(FONT));
    quietly.lift();
    await userEvent.click(await plain.findByRole('button', { name: '结束' }));
    await expect(await phone.page().findByRole('button', { name: '重新打开' })).toBeVisible();
    await expect(phone.rows()).toEqual(rows);
  },
};

export const ProjectOrder: Story = {
  name: '按住项目名拖着换先后：松在标签栏上也算，拖着时来了新项目不换位，没存上就恢复',
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    const group = (name: string) => within(phone.list()).getByRole('region', { name });
    const fold = () => within(phone.list()).getByRole('button', { name: /^vibench/ });
    await userEvent.click(fold());
    await expect(fold()).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(fold());
    await phone.row(SEARCH);

    const up = await phone.lift('notes-site');
    up.over(group('vibench'), 10);
    await waitFor(() => expect(group('vibench')).toHaveClass('sb-into', { exact: true }));
    await up.drop();
    await waitFor(() => expect(phone.groups()).toEqual(['notes-site', 'vibench']));
    await expect(server.layoutWrites).toHaveLength(1);
    await waitFor(() =>
      expect(server.world.deckLayout?.projects?.slice(0, 2)).toEqual(['p-notes', 'p-vibench']),
    );

    const down = await phone.lift('notes-site');
    const tab = await phone.tab('待处理');
    down.over(tab, 10);
    await waitFor(() => expect(group('vibench')).toHaveClass('sb-into after', { exact: true }));
    const { world } = server;
    world.coordinators = [...world.coordinators!, quiet('c-font', FONT, -100, 'blog')];
    // The Server puts a project's first Coordinator on top.
    const layout = { pinned: [], projects: ['blog', 'p-notes', 'p-vibench'], updatedAt: new Date().toISOString() };
    world.deckLayout = layout;
    server.push({ type: 'deck.layout.updated', layout });
    await queryClient.invalidateQueries({ queryKey: queryKeys.deck.all });
    await expect(JSON.stringify(queryClient.getQueryData(queryKeys.deck.coordinators(null)))).toContain(FONT);
    await expect(phone.groups()).toEqual(['notes-site', 'vibench']);
    await down.drop();
    await waitFor(() => expect(phone.groups()).toEqual(['blog', 'vibench', 'notes-site']));
    await expect(server.layoutWrites).toHaveLength(2);

    // Let go where it was picked up, or taken away by the system: nothing changes.
    const still = await phone.lift('vibench');
    still.over(group('vibench'), 10);
    await still.drop();
    await (await phone.lift('vibench')).cancel();
    await expect(server.layoutWrites).toHaveLength(2);

    world.answers.saveDeckLayout = DOWN;
    const lost = await phone.lift('notes-site');
    lost.over(phone.page().getByRole('navigation', { name: '页面' }), 10);
    await lost.drop();
    await expect(await phone.page().findByRole('alert')).toHaveTextContent(/^项目的先后没有保存，已经恢复成原来的样子/);
    await waitFor(() => expect(phone.groups()).toEqual(['blog', 'vibench', 'notes-site']));
  },
};

const MANY = ['recipe-box', 'dotfiles', 'blog', 'cli'];
const TITLES = ['整理配置', '改首页文案', '升级依赖'];
export const LongOrder: Story = {
  name: '列表比屏幕长：拖到下边自己滚，能放到原来看不见的项目后面',
  parameters: {
    world: {
      ...waitsWorld,
      deckLayout: { projects: ['p-vibench', 'p-notes', ...MANY] },
      coordinators: [
        ...waitsWorld.coordinators!,
        ...MANY.flatMap((id, i) => TITLES.map((title, n) => quiet(`c-${id}-${n}`, title, -100 - i * 10 - n, id))),
      ],
    } satisfies World,
  },
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    const list = phone.list();
    const bar = document.querySelector('.ph-tabs')!;
    await expect(list.scrollHeight).toBeGreaterThan(list.clientHeight + 100);
    const down = await phone.lift('vibench');
    await waitFor(
      () => {
        down.over(bar, 10);
        expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(list.scrollHeight - 1);
      },
      { timeout: 4000 },
    );
    await down.drop();
    await waitFor(() => expect(phone.groups()).toEqual(['notes-site', ...MANY, 'vibench']));
  },
};

export const Home: Story = {
  name: '首页：输入框、Issue、统计在一列；开工进去，后退回首页，再退回列表',
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    await userEvent.click(phone.page().getByRole('link', { name: '首页' }));
    const input = await phone.page().findByRole('textbox', { name: /^写一句话开工/ });
    await phone.page().findByText('没关的 Issue');
    phone.fits();
    await expect(phone.page().getAllByRole('tab', { selected: false })).toHaveLength(2);
    await expect(document.querySelector('.ph-rd')).toBeNull();

    await userEvent.click(phone.page().getByRole('button', { name: '新开一个 Coordinator' }));
    await waitFor(() => expect(input).toHaveFocus());
    await userEvent.click(phone.page().getByRole('button', { name: /选项目|vibench|notes-site/ }));
    await userEvent.click(await phone.page().findByRole('menuitem', { name: /^vibench/ }));
    await userEvent.type(input, '给页脚加上日期');
    await userEvent.click(phone.page().getByRole('button', { name: '开工' }));
    await waitFor(() => expect(here()).toMatch(/^\/coordinators\//));
    await back();
    await waitFor(() => expect(here()).toBe('/deck'));
    await back();
    await phone.row(SEARCH);
  },
};

export const Projects: Story = {
  name: '项目：点一个进它的页面，标签都不亮；设置在右上角，关掉回到这里',
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    await userEvent.click(phone.page().getByRole('link', { name: '项目' }));
    const row = await phone.page().findByRole('link', { name: /^vibench/ });
    phone.fits();
    await userEvent.click(row);
    await waitFor(() => expect(here()).toBe(paths.deck('p-vibench')));
    await userEvent.click(await phone.page().findByRole('link', { name: '这个项目的设置' }));
    await expect(await phone.page().findByRole('textbox', { name: '名字' })).toHaveValue('vibench');
    await expect(document.querySelector('.ph-bot')).toBeNull();
    await userEvent.click(phone.page().getByRole('button', { name: '返回' }));
    await waitFor(() => expect(here()).toBe(paths.deck('p-vibench')));
    await userEvent.click(await phone.tab('待处理'));
    await waitFor(() => expect(here()).toBe('/'));
    await expect(await phone.tab('待处理')).toHaveAttribute('aria-selected', 'true');
  },
};

export const Begin: Story = {
  name: '在列表里点笔：只有顶上一个，从底部出开工弹窗，项目在里面选',
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    await expect(within(phone.list()).queryAllByRole('button', { name: /新开一个 Coordinator$/ })).toEqual([]);
    await userEvent.click(phone.page().getByRole('button', { name: '新开一个 Coordinator' }));
    const dialog = await phone.page().findByRole('dialog', { name: '新开一个 Coordinator' });
    const input = await within(dialog).findByRole('textbox', { name: '写一句话开工' });
    const name = within(dialog).getByRole('textbox', { name: '名称' });
    await waitFor(() => expect(name).toHaveValue(dateName()));
    await expect(getComputedStyle(name).fontSize).toBe('16px');
    await expect(name.parentElement!.getBoundingClientRect().height).toBe(42);
    await waitFor(() => expect(input).toHaveFocus());
    await userEvent.click(within(dialog).getByRole('button', { name: /选项目|vibench|notes-site/ }));
    await userEvent.click(await phone.page().findByRole('menuitem', { name: /^notes-site/ }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'notes-site' })).toBeVisible());
    await waitFor(() => expect(Math.round(dialog.getBoundingClientRect().bottom)).toBe(window.innerHeight));
    await userEvent.type(input, '改一下页脚');
    await userEvent.click(within(dialog).getByRole('button', { name: '开工' }));
    await waitFor(() => expect(here()).toMatch(/^\/coordinators\//));
  },
};

const DOWN = { fail: { status: 503, code: 'unavailable', message: '连接断了' } };
/** As a phone brought back to the front: the push channel is away, and what is read again does not come. */
const cut = async () => {
  Object.assign(server.world.answers, { listDeckCoordinators: DOWN, getDeckAttention: DOWN });
  server.world.stream = 'connecting';
  stream.reconnect();
  await queryClient.invalidateQueries({ queryKey: queryKeys.deck.all });
  for (const key of [queryKeys.deck.coordinators(null), queryKeys.deck.attention(null)])
    await expect(queryClient.getQueryState(key)?.status).toBe('error');
};

export const Stale: Story = {
  name: '再读没读到：两份列表留着上次的内容，不出提示',
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    const rows = phone.rows();
    await cut();
    // Another tab and back: both are drawn after the reads failed.
    await userEvent.click(await phone.tab('待处理'));
    await phone.wait('中文分词');
    await expect(phone.list().querySelector('.dk-read')).toBeNull();
    await userEvent.click(await phone.tab('Coordinators'));
    await phone.row(SEARCH);
    await expect(phone.list().querySelector('.dk-read')).toBeNull();
    await expect(phone.rows()).toEqual(rows);
  },
};

export const Reconnected: Story = {
  name: '连上以后，列表自己换成最新的',
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    await cut();
    server.world.coordinators = [...server.world.coordinators!, quiet('c-font', FONT, -100, 'p-notes')];
    await expect(phone.rows()).not.toContain(FONT);
    delete server.world.answers.listDeckCoordinators;
    delete server.world.answers.getDeckAttention;
    server.world.stream = 'open';
    stream.reconnect();
    await phone.row(FONT);
  },
};

export const Fetching: Story = {
  name: '切回来，还没读到最新的：顶上一条灰线在走',
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    Object.assign(server.world.answers, { listDeckCoordinators: { hang: true }, getDeckAttention: { hang: true } });
    presence.cameBack();
    void queryClient.invalidateQueries({ queryKey: queryKeys.deck.all });
    const line = await phone.page().findByRole('progressbar', { name: '正在获取最新的列表' });
    await waitFor(() => expect(getComputedStyle(line).opacity).toBe('1'));
  },
};

export const Empty: Story = {
  name: '一个项目都没有：先添加一个项目',
  parameters: { world: coordinatorWorld({ projects: [], coordinators: [] }) },
  play: async () => {
    const phone = phoneParts();
    await userEvent.click(await phone.page().findByRole('button', { name: '添加项目' }));
    await phone.page().findByRole('dialog', { name: '添加项目' });
  },
};

export const Narrow: Story = {
  ...narrow,
  name: '320 宽：两个列表、首页、项目都不超出屏幕',
  play: async () => {
    const phone = phoneParts();
    await phone.row(SEARCH);
    phone.fits();
    await userEvent.click(await phone.tab('待处理'));
    await phone.wait('中文分词');
    phone.fits();
    await userEvent.click(phone.page().getByRole('link', { name: '首页' }));
    await phone.page().findByText('没关的 Issue');
    phone.fits();
    await userEvent.click(phone.page().getByRole('link', { name: '项目' }));
    await phone.page().findByRole('link', { name: /^vibench/ });
    phone.fits();
  },
};

export const Dark: Story = { name: '深色', globals: { theme: 'dark', viewport: { value: 'phone', isRotated: false } } };

export const Digest: Story = {
  name: '点开合并提醒切到待处理，已经在首页也能切换',
  parameters: { url: paths.waits(), world: waitsWorld },
  play: async () => {
    const phone = phoneParts();
    const opened = async () => {
      await waitFor(() => expect(phone.asks()).toHaveLength(5));
      await waitFor(() => expect(storyRouter.current!.state.location.search).toBe(''));
    };
    await opened();
    await userEvent.click(await phone.tab('Coordinators'));
    await waitFor(() => expect(phone.asks()).toHaveLength(0));
    await storyRouter.current!.navigate(paths.waits());
    await opened();
  },
};
