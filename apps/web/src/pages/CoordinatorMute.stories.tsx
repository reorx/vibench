import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import type { CoordinatorNoticeMute } from '@/lib/api/types.ts';
import { DECK_COORDINATORS_KEY } from '@/lib/deck-coordinators.ts';
import { DECK_WAITS_KEY } from '@/lib/deck-waits.ts';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import { flag } from '@/storybook/coordinator/build.ts';
import { server } from '@/storybook/runtime.ts';
import { mobileWorld } from '@/storybook/scenes/coordinator-mobile.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { shortcut } from '@/storybook/shortcut.ts';
import { CoordinatorsPage } from './CoordinatorsPage.tsx';

// A Coordinator whose notices are muted (kb/plans/2026-12-25-notification-sound/coordinator-mute.md): the mark in every
// list, the title menu. The menu of a row is tried in 页面/Deck, what the words say in test/coordinator-mute.test.ts.

const loaded = Date.now();
const muted = (minutes: number | null): CoordinatorNoticeMute => ({
  until: minutes === null ? null : new Date(loaded + minutes * 60_000).toISOString(),
  since: new Date(loaded).toISOString(),
});

/** Two are muted, one of them with a name too long for its place. */
function world() {
  const all = coordinatorWorld();
  const [search, proc] = ['c-search', 'c-proc'].map((id) => all.coordinators!.find((each) => each.id === id)!);
  search!.noticeMute = muted(60);
  proc!.noticeMute = muted(null);
  proc!.demo.work.title = 'Dispatcher 进程登记重构，顺便把监控和重启以后的恢复一起理一遍，再补上对应的文档和走查';
  proc!.demo.work.flags = [flag(1, '真机重启还没人验证', { blocking: true, createdAt: muted(0).since })];
  return atNoon(all);
}
const phone = { viewport: { value: 'phone', isRotated: false } };

const meta = {
  title: 'Coordinator/静音通知',
  id: 'coordinator-mute',
  component: CoordinatorsPage,
  beforeEach: noonClock,
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<typeof CoordinatorsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const body = () => within(document.body);
const marks = () => document.querySelectorAll('.mute-mark');
/** Each mark within the box of its row, however long the name before it. */
const whole = () => {
  for (const mark of marks()) {
    const row = mark.closest('a, button, .cb-h, .cb-row')!.getBoundingClientRect();
    const box = mark.getBoundingClientRect();
    expect(box.width).toBeGreaterThan(10);
    expect(box.right).toBeLessThanOrEqual(row.right);
  }
};
const marked =
  (count: number): Story['play'] =>
  async () => {
    await waitFor(() => expect(marks()).toHaveLength(count), LONG);
    whole();
  };

const look = { tags: ['!test'] };
// Storybook merges a story's parameters into the file's: the world is each story's own, never the file's.
const at = (url: string) => ({ parameters: { url, world: world() } });
export const Rows: Story = { ...look, ...at(paths.deck()), name: 'Deck 的两个列表', play: marked(4) };
export const Grouped: Story = {
  ...look,
  ...at(paths.deck()),
  name: '两个列表都分组：等你处理的标记在组名后面',
  beforeEach: () => {
    localStorage.setItem(DECK_WAITS_KEY, JSON.stringify({ group: true, order: 'old' }));
    localStorage.setItem(DECK_COORDINATORS_KEY, JSON.stringify({ group: true, order: 'new', folded: [] }));
    return noonClock();
  },
  play: marked(3),
};
const bar = (key: 'l' | 'k'): Story['play'] => {
  return async (context) => {
    await marked(4)!(context);
    await shortcut(key);
    await waitFor(() => expect(marks()).toHaveLength(6));
    whole();
  };
};
export const Bar: Story = { ...look, ...at(paths.deck()), name: '命令栏：Coordinator', play: bar('l') };
export const BarWaits: Story = { ...look, ...at(paths.deck()), name: '命令栏：等你处理', play: bar('k') };
export const Beside: Story = {
  ...look,
  ...at(paths.coordinator('c-search')),
  name: '工作页左边的列表',
  globals: { viewport: { value: 'wide', isRotated: false } },
  play: async () => {
    await userEvent.click(await body().findByRole('button', { name: /显示所有 Coordinator/ }, LONG));
    await marked(4)!({} as never);
  },
};
export const PhoneHome: Story = { ...look, ...at(paths.coordinators()), name: '手机：首页，等你处理和列表', globals: phone, play: marked(4) };
export const PhoneInbox: Story = {
  ...look,
  name: '手机：等你处理',
  globals: phone,
  parameters: {
    url: paths.coordinators(),
    world: (() => {
      const all = mobileWorld();
      all.coordinators![0]!.noticeMute = muted(60);
      return atNoon(all);
    })(),
  },
  play: marked(3),
};

const openMenu = async () => {
  // Not the one in its place while the page is read.
  await userEvent.click(await body().findByRole('button', { name: /^Issue 全文搜索/, expanded: false }, LONG));
  return within(await body().findByRole('dialog', { name: 'Coordinator 的菜单' }, LONG));
};
const sent = () => server.coordinatorWrites.map(({ noticeMute }) => noticeMute);
/** Beside the title: with its words where there is room, as a mark on the phone. */
const besideTitle = () => document.querySelector('.title-mute, .title-line .mute-mark');

export const Title: Story = {
  name: '在标题菜单里静音、换时长、取消；存不上时说为什么',
  parameters: { url: paths.coordinator('c-search'), world: atNoon(coordinatorWorld()) },
  play: async () => {
    const menu = await openMenu();
    await userEvent.click(menu.getByRole('button', { name: '静音通知' }));
    const picks = () => within(menu.getByRole('group', { name: '静音多久' })).getAllByRole('button');
    expect(picks().map((each) => each.querySelector('b')!.textContent)).toEqual([
      '30 分钟',
      '1 小时',
      '4 小时',
      '到早上 8 点',
      '一直静音',
    ]);
    await userEvent.click(picks()[1]!);
    const line = await menu.findByText(/^通知已静音，到今天 13:\d\d$/);
    expect(menu.queryByRole('button', { name: '静音通知' })).toBeNull();
    expect(menu.queryByRole('group', { name: '静音多久' })).toBeNull();
    const now = line.textContent!.slice(-5);
    await waitFor(() => expect(besideTitle()).toBeVisible());
    expect(besideTitle()!.ariaLabel ?? besideTitle()!.textContent).toMatch(new RegExp(`(静音|今天 |到 )${now}$`));

    await userEvent.click(menu.getByRole('button', { name: '换个时长' }));
    expect(picks().map((each) => each.ariaPressed)).toEqual(['false', 'true', 'false', 'false', 'false']);
    expect(picks()[1]).toHaveTextContent(`到 ${now}`);
    server.world.answers.updateCoordinator = { fail: { status: 500, code: 'internal_error', message: '服务器出错' } };
    await userEvent.click(picks()[4]!);
    expect(await menu.findByRole('alert')).toHaveTextContent('没有静音：服务器出错');
    expect(line).toBeVisible();
    delete server.world.answers.updateCoordinator;
    await userEvent.click(menu.getByRole('button', { name: '换个时长' }));
    await userEvent.click(picks()[4]!);
    await menu.findByText('通知已静音，直到取消');
    expect(menu.queryByRole('alert')).toBeNull();

    await userEvent.click(menu.getByRole('button', { name: '取消静音' }));
    await menu.findByRole('button', { name: '静音通知' });
    expect(menu.queryByText(/^通知已静音/)).toBeNull();
    expect(besideTitle()).toBeNull();
    expect(sent()).toEqual([{ until: expect.any(String) }, { until: null }, { until: null }, null]);
  },
};
export const TitlePhone: Story = { ...Title, name: '手机：标题菜单里静音、换时长、取消', globals: phone };
export const TitleOpen: Story = {
  ...look,
  ...at(paths.coordinator('c-search')),
  name: '标题菜单：静音着，换个时长',
  play: async () => {
    const menu = await openMenu();
    await userEvent.click(menu.getByRole('button', { name: '换个时长' }));
  },
};
export const TitleOpenPhone: Story = { ...TitleOpen, name: '手机的标题菜单：静音着，换个时长', globals: phone };
export const TitleLong: Story = {
  ...look,
  ...at(paths.coordinator('c-proc')),
  name: '标题很长、窗口窄：标记和标题都在',
  globals: { viewport: { value: 'laptop', isRotated: false } },
  play: async () => {
    await waitFor(() => expect(besideTitle()).toBeVisible(), LONG);
    expect(document.querySelector('.title-name')!.getBoundingClientRect().width).toBeGreaterThan(60);
  },
};
