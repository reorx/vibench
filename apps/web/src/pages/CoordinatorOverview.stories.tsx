import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { replyAdvance } from '@/storybook/coordinator/work-demo.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { broadcastWorld, OVERVIEW_ID, overviewWorld } from '@/storybook/scenes/coordinator-overview.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Overview（kb/plans/2026-12-17-overview-command/index.md「界面」）：三个入口（`/` 提示、输入框下的按钮打开的面板、最新一张的
// 「重新整理」）和手机的「命令」菜单；卡片的各种样子，32 个和 111 个 Task 两种规模。数据是定稿 A36-3 用的两份记录。

const meta = {
  title: 'Coordinator/Overview',
  id: 'coordinator-overview',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(OVERVIEW_ID), world: overviewWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const button = (name: string | RegExp) => body().findByRole('button', { name });
const click = async (name: string | RegExp) => userEvent.click(await button(name));
const input = () => body().findByRole('textbox', { name: /对 Coordinator 说/ });
const cards = () => body().findAllByRole('region', { name: 'Overview' });
const latest = async () => (await cards()).at(-1)!;
const sends = () => server.coordinatorWrites.filter(({ call }) => call === 'send');
const sent = (text: string) => ({ call: 'send', id: OVERVIEW_ID, text });
const fits = () => {
  for (const element of document.querySelectorAll('.crd:not(.sb), .crd .scroll, .crd .center, .recap'))
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
};
const phone = (theme = 'light') => ({ viewport: { value: 'phone', isRotated: false }, theme });
const menu = () => body().findByRole('menu', { name: '命令' });
const TITLE = '看所有工作现在各到哪了、在等谁';
const asking = () => body().findByRole('dialog', { name: TITLE });
const asked = () => body().queryByRole('dialog', { name: TITLE });
const START = '开始进行 Overview';
const BUSY = '已经要了一张，写好了会出现在消息里';
const grey = (card: HTMLElement) => [...card.querySelectorAll('.stale')].map((each) => each.textContent);

export const Work: Story = { tags: ['!test'], name: '自己走一遍 · 点 Overview，或在输入框打 /' };

export const Broadcast: Story = {
  name: '广播模型 · 独立填写要求，保留主草稿',
  play: async () => {
    const field = await input();
    await userEvent.type(field, '上次的方案');
    await click('广播模型');
    const ask = await body().findByRole('textbox', { name: '想怎么调整模型？' });
    expect(await button('发送要求')).toBeDisabled();
    await userEvent.type(ask, 'plan 临时用 astra:high{Enter}保留备选');
    expect(sends()).toEqual([]);
    await click('发送要求');
    await waitFor(() => expect(sends()).toEqual([sent('/broadcast_model plan 临时用 astra:high\n保留备选')]));
    expect(field).toHaveValue('上次的方案');
  },
};

export const BroadcastSlash: Story = {
  name: '补全广播命令，要求空白时保留原文',
  play: async () => {
    const field = await input();
    await userEvent.type(field, '/bro{Enter}');
    expect(field).toHaveValue('/broadcast_model ');
    await userEvent.keyboard('{Enter}');
    await body().findByText(/请在 \/broadcast_model 后写明/);
    expect(field).toHaveValue('/broadcast_model ');
    expect(sends()).toEqual([]);
    await userEvent.keyboard('恢复到现在的全局配置{Enter}');
    await waitFor(() =>
      expect(sends()).toEqual([expect.objectContaining(sent('/broadcast_model 恢复到现在的全局配置'))]),
    );
  },
};

export const BroadcastPhoneStart: Story = {
  name: '手机 · 返回不发，重新打开还在',
  globals: phone(),
  play: async () => {
    const open = async () => {
      await click('命令');
      await userEvent.click(within(await menu()).getByRole('menuitem', { name: /广播模型/ }));
      return body().findByRole('textbox', { name: '想怎么调整模型？' });
    };
    const field = await open();
    expect(field).not.toHaveFocus();
    await userEvent.type(field, 'plan 临时用 astra:high');
    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(body().queryByRole('dialog')).toBeNull());
    expect(sends()).toEqual([]);
    expect(await open()).toHaveValue('plan 临时用 astra:high');
  },
};

export const BroadcastConfirm: Story = {
  name: '广播模型 · 核对差异后确认',
  parameters: { world: broadcastWorld() },
  play: async () => {
    await userEvent.click(await body().findByText('查看 3 处差异'));
    await body().findByText('1.0.0 发布（发起处）');
    await click('确认广播');
    await body().findByText(/3 处已套用临时配置/);
  },
};

export const BroadcastPhone: Story = {
  name: '手机 · 取消恢复日常全局配置',
  globals: phone(),
  parameters: { world: broadcastWorld(true) },
  play: async () => {
    await button('确认恢复');
    await click('取消');
    await body().findByText(/已取消，本次未广播/);
  },
};

export const BroadcastChecking: Story = {
  name: '广播模型 · 另一端已确认',
  parameters: { world: broadcastWorld(false, true) },
  play: async () => {
    await body().findByText('正在核对…');
    expect(body().queryByRole('button', { name: '确认广播' })).toBeNull();
  },
};

export const BroadcastPreview: Story = {
  tags: ['!test'],
  name: '广播模型 · 查看影响',
  parameters: { world: broadcastWorld() },
};

export const Ask: Story = {
  name: '点按钮：先打开面板，回车就开始；输入框里写了一半的话不动；写好之前不能再要，写好后卡片出现',
  play: async () => {
    await userEvent.type(await input(), '写了一半');
    await click('Overview');
    const window = within(await asking());
    await waitFor(() => expect(window.getByRole('button', { name: START })).toHaveFocus());
    expect(await window.findByRole('button', { name: '还没有做过 Overview' })).toBeDisabled();
    expect(sends()).toEqual([]);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(sends()).toEqual([sent('/overview')]));
    await waitFor(() => expect(asked()).toBeNull());
    expect(await input()).toHaveValue('写了一半');
    await waitFor(async () => expect(await input()).toHaveFocus());
    // Asked already: not again until it is written.
    await click('Overview');
    expect(within(await asking()).getByRole('button', { name: BUSY })).toBeDisabled();
    // The words are in the Thread before the Coordinator takes them.
    await body().findByText('/overview');
    playCoordinator(server, OVERVIEW_ID, (demo) => replyAdvance(demo));
    const card = await latest();
    await within(card).findByText('演示：所有工作都在这里。');
    expect(card).toHaveTextContent(/\d\d:\d\d 写的/);
    // The window that stayed open knows it.
    expect(await within(await asking()).findByRole('button', { name: START })).toBeEnabled();
    await within(await asking()).findByRole('button', { name: /查看历史\s*1 条/ });
  },
};

export const Unsent: Story = {
  name: '没发出去：面板留着，按钮下面写原因，还能再点',
  parameters: {
    world: {
      ...overviewWorld(),
      answers: { sendCoordinatorMessage: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    },
  },
  play: async () => {
    await click('Overview');
    const window = within(await asking());
    await userEvent.click(window.getByRole('button', { name: START }));
    expect(await window.findByRole('alert')).toHaveTextContent('服务器出错');
    await waitFor(() => expect(window.getByRole('button', { name: START })).toHaveFocus());
  },
};

export const Slash: Story = {
  name: '在最开头打 /：四个命令都列出来，和按钮是同一份',
  play: async () => {
    const field = await input();
    await userEvent.type(field, '/');
    const options = await body().findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      '/recap总结你上次发消息之后的事。后面可以写从什么时候开始',
      '/overview看所有工作现在各到哪了、在等谁。后面可以写侧重看什么',
      '/btw顺便问一句，不打断 Coordinator。后面写要问的问题',
      '/broadcast_model调整所有开着的 Coordinator 的模型。后面写改动要求，确认后才广播',
    ]);
    await userEvent.type(field, 'ov{Enter}');
    expect(field).toHaveValue('/overview ');
    await waitFor(() => expect(body().queryByRole('listbox')).toBeNull());
    await userEvent.type(field, '重点看分发{Enter}');
    await waitFor(() => expect(sends()).toEqual([sent('/overview 重点看分发')]));
  },
};

export const Written: Story = {
  name: '写好了（32 个 Task）：树、等你的事、做完的线收成一行留在原处；编号点开原记录',
  parameters: { world: overviewWorld('written') },
  play: async () => {
    const card = await latest();
    const inside = within(card);
    expect(card).toHaveTextContent('文档一直没开。');
    expect(inside.getByRole('group', { name: '等你的事' })).toHaveTextContent('卡着 T30、T16、T14、T17');
    expect(card.querySelectorAll('.you').length).toBeGreaterThan(0);
    expect(grey(card)).toEqual([]);
    expect(card.querySelector('.chg')).toBeNull();
    // 「多 Agent 主会话」 was all done when written: one row, in its place.
    const names = [...card.querySelectorAll('.ln-h > b, .all-h > b')].map((name) => name.textContent);
    expect(names.indexOf('多 Agent 主会话')).toBe(5);
    const folded = inside.getByRole('button', { name: /多 Agent 主会话/ });
    await userEvent.click(folded);
    expect(folded).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(inside.getAllByRole('button', { name: /做完了 \d+ 个/ })[0]!);
    await userEvent.click(inside.getAllByRole('button', { name: '查看 T14' })[0]!);
    await body().findByRole('dialog', { name: /T14/ });
    await userEvent.keyboard('{Escape}');
    fits();
  },
};

export const Changed: Story = {
  name: '写好后变了：标题栏写出几个变了，说到的那句灰；点「重新整理」再要一张',
  parameters: { world: overviewWorld('changed') },
  play: async () => {
    const card = await latest();
    expect(card.querySelector('.chg')).toHaveTextContent('写好后有 3 个 Task 变了，新增 1 个');
    expect(card).toHaveTextContent('在做 → 已交');
    expect(grey(card).length).toBeGreaterThan(0);
    expect(within(card).getByRole('region', { name: '写好后新增' })).toHaveTextContent('T33');
    await userEvent.click(within(card).getByRole('button', { name: '重新整理' }));
    await waitFor(() => expect(sends()).toEqual([sent('/overview')]));
  },
};

export const Older: Story = {
  name: '更早的一张收成一行，点开是当时的原样：不标变化，没有「重新整理」',
  parameters: { world: overviewWorld('older') },
  play: async () => {
    const [older] = await cards();
    expect(older).toHaveClass('old');
    await userEvent.click(within(older!).getByRole('button', { expanded: false }));
    const opened = (await cards())[0]!;
    expect(within(opened).queryByRole('button', { name: '重新整理' })).toBeNull();
    expect(opened).toHaveTextContent('文档一直没开。');
    expect(within(await latest()).getByRole('button', { name: '重新整理' })).toBeEnabled();
  },
};

export const Large: Story = {
  tags: ['!test'],
  name: '108 个 Task：整条做完的线各收成一行',
  parameters: { world: overviewWorld('large') },
  play: async () => {
    const card = await latest();
    expect(card.querySelectorAll('.all').length).toBe(11);
    fits();
  },
};

export const LargeChanged: Story = {
  tags: ['!test'],
  name: '最坏的：两小时后 11 个没做完的变了 10 个，Question 答了、Flag 关了',
  parameters: { world: overviewWorld('large-changed') },
  play: async () => {
    const card = await latest();
    expect(card.querySelector('.chg')).toHaveTextContent('写好后有 10 个 Task 变了，新增 2 个');
    expect(card.querySelector('.rc-sec.need.settled')).not.toBeNull();
    expect(card).toHaveTextContent('（下面 5 个都做完了）');
  },
};

export const AllDone: Story = {
  tags: ['!test'],
  name: '111 个 Task 全部了结：一行一条线',
  parameters: { world: overviewWorld('all-done') },
  play: async () => void expect((await latest()).querySelectorAll('.ln').length).toBe(0),
};

export const Writing: Story = {
  name: '正在整理：面板照常打开，不能再要一张',
  parameters: { world: overviewWorld('writing') },
  play: async () => {
    await within(await latest()).findByText('正在整理所有工作的进展');
    await click('Overview');
    expect(within(await asking()).getByRole('button', { name: BUSY })).toBeDisabled();
  },
};

export const Returned: Story = {
  tags: ['!test'],
  name: '被退回补写，回合还在进行：仍显示正在整理',
  parameters: { world: overviewWorld('returned') },
  play: async () => void (await within(await latest()).findByText('正在整理所有工作的进展')),
};

export const Failed: Story = {
  name: '没写成：再发一次是同一句话',
  parameters: { world: overviewWorld('failed') },
  play: async () => {
    await body().findByText('Coordinator 回复了，但没有写出 Overview');
    await click('再发一次');
    await waitFor(() => expect(sends()).toEqual([sent('/overview')]));
  },
};

export const Queued: Story = {
  tags: ['!test'],
  name: '排着一条 /overview：面板里不能再要一张',
  parameters: { world: overviewWorld('queued') },
  play: async () => {
    await click('Overview');
    expect(await within(await asking()).findByRole('button', { name: BUSY })).toBeDisabled();
  },
};

export const Unplaced: Story = {
  tags: ['!test'],
  name: '有 Task 没归线：最后多一段「还没归线」',
  parameters: { world: overviewWorld('unplaced') },
  play: async () => {
    const box = within(await latest()).getByRole('region', { name: '还没归线' });
    expect(box).toHaveTextContent('Coordinator 没写这 3 个属于哪条线');
  },
};

export const Raw: Story = {
  tags: ['!test'],
  name: '认不出层级：按原文显示，下面列出全部 Task',
  parameters: { world: overviewWorld('raw') },
  play: async () => {
    const card = await latest();
    expect(card.querySelector('.raw')).toHaveTextContent('落地页和调查页已经上线');
    expect(within(card).getByRole('region', { name: '全部 Task' })).toBeInTheDocument();
  },
};

export const Narrow: Story = {
  name: '窄桌面，Workers 展开着：输入框下面一行放不下，换成「命令」菜单；卡片没有横向滚动',
  parameters: { world: overviewWorld('changed'), rails: ['workers'] },
  globals: { viewport: { value: 'small', isRotated: false } },
  play: async () => {
    await latest();
    fits();
    await click('命令');
    const items = within(await menu()).getAllByRole('menuitem');
    expect(items.map((item) => item.querySelector('b')!.textContent)).toEqual(['Recap', 'Overview', '顺便问', '广播模型']);
    await userEvent.click(items[1]!);
    await asking();
    expect(body().queryByRole('menu')).toBeNull();
  },
};

export const Dark: Story = {
  tags: ['!test'],
  name: '深色',
  parameters: { world: overviewWorld('changed') },
  globals: { ...meta.globals, theme: 'dark' },
  play: async () => void (await cards()),
};

export const Phone: Story = {
  name: '手机：「命令」菜单，点 Overview 从底部升起面板，再开始；开始打字按钮收起',
  globals: phone(),
  parameters: { world: overviewWorld('written') },
  play: async () => {
    const field = await input();
    await click('命令');
    const items = within(await menu()).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Autopilot关',
      'Recap总结你上次发消息之后的事',
      'Overview看所有工作现在各到哪了、在等谁',
      '顺便问另开一个 Worker 回答，不打断 Coordinator',
      '广播模型调整所有开着的 Coordinator 的模型，确认后才广播',
    ]);
    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(body().queryByRole('menu')).toBeNull());
    await userEvent.type(field, '好');
    expect(body().queryByRole('button', { name: '命令' })).toBeNull();
    await userEvent.clear(field);
    await click('命令');
    await userEvent.click(within(await menu()).getByRole('menuitem', { name: /Overview/ }));
    await userEvent.click(within(await asking()).getByRole('button', { name: START }));
    await waitFor(() => expect(sends()).toEqual([sent('/overview')]));
    await waitFor(() => expect(asked()).toBeNull());
    expect(body().queryByRole('menu')).toBeNull();
    await click('命令');
    await userEvent.click(within(await menu()).getByRole('menuitem', { name: /Overview/ }));
    expect(within(await asking()).getByRole('button', { name: BUSY })).toBeDisabled();
    await within(await asking()).findByRole('button', { name: /查看历史\s*1 条/ });
  },
};

export const PhoneCard: Story = {
  name: '手机：卡片往下排，没有横向滚动，编号能点开',
  parameters: { world: overviewWorld('changed') },
  globals: phone(),
  play: async () => {
    const card = await latest();
    fits();
    await userEvent.click(within(card).getAllByRole('button', { name: '查看 T14' })[0]!);
    await body().findByRole('dialog', { name: /T14/ });
  },
};

export const PhoneLarge: Story = {
  tags: ['!test'],
  name: '手机：108 个 Task',
  parameters: { world: overviewWorld('large') },
  globals: phone(),
  play: async () => {
    await latest();
    fits();
  },
};

export const PhoneDark: Story = {
  tags: ['!test'],
  name: '手机，深色',
  parameters: { world: overviewWorld('changed') },
  globals: phone('dark'),
};
