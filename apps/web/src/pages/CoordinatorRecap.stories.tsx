import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { replyAdvance } from '@/storybook/coordinator/work-demo.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { PANEL_ID, panelWorld } from '@/storybook/scenes/coordinator-panel.ts';
import { AGY, RECAP_ID, recapWorld } from '@/storybook/scenes/coordinator-recap.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Recap（kb/docs/coordinator/ui/02-work.md「Recap」）：点按钮先确认从哪里开始、以前的那几张、在输入框打 `/`、消息线上的
// 卡片。场景照 kb/plans/2026-12-16-recap.html「界面」里的那段记录。

const meta = {
  title: 'Coordinator/Recap',
  id: 'coordinator-recap',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(RECAP_ID), world: recapWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const button = (name: string | RegExp) => body().findByRole('button', { name });
const click = async (name: string | RegExp) => userEvent.click(await button(name));
const input = () => body().findByRole('textbox', { name: /对 Coordinator 说/ });
const own = () => body().findByRole('textbox', { name: '自己写从什么时候开始' });
const asking = () => body().findByRole('dialog', { name: '要看从什么时候开始的事？' });
const asked = () => body().queryByRole('dialog', { name: '要看从什么时候开始的事？' });
const going = (root: HTMLElement) => root.querySelector('.pop-f code')!.textContent;
const cards = () => body().findAllByRole('region', { name: 'Recap' });
const sends = () => server.coordinatorWrites.filter(({ call }) => call === 'send');
const sent = (text: string) => ({ call: 'send', id: RECAP_ID, text });
const fits = () => {
  for (const element of document.querySelectorAll('.crd:not(.sb), .crd .scroll, .crd .center, .recap, .rc-pop'))
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
};
/** Every line is a bullet; only a lead in 「还在做的」 is bold; a time is pressed without being underlined. */
const reads = (card: HTMLElement) => {
  const lines = [...card.querySelectorAll('.rc-sec li')];
  expect(lines).toHaveLength(10);
  for (const line of lines) {
    expect(getComputedStyle(line).display).toBe('list-item');
    expect(getComputedStyle(line).listStyleType).toBe('disc');
  }
  expect([...card.querySelectorAll('.rc-sec strong')].map((lead) => lead.textContent)).toEqual(['测试机规划']);
  const times = within(card).getAllByRole('button', { name: /\d\d:\d\d/ });
  expect(times).toHaveLength(6);
  for (const time of times) expect(getComputedStyle(time).textDecorationLine).toBe('none');
};
const LONG =
  '两个事情：先查一下有没有之前写好的对接 agy 的 plan 或 note，没有就说没有；再看看上次说的 iPhone 主屏幕 App 打开的是不是新版首页，点 Issue 通知会不会进错地方。查完先告诉我结果，不要直接开工，我看过以后再决定要不要开 Issue。';
const phone = (theme = 'light') => ({ viewport: { value: 'phone', isRotated: false }, theme });
/** The phone's Recap is in the 「命令」 menu (Q79). */
const fromMenu = async () => {
  await click('命令');
  await userEvent.click(await body().findByRole('menuitem', { name: /Recap/ }));
};

const panel = { url: paths.coordinator(PANEL_ID), world: panelWorld() };
const past = () => body().findByRole('dialog', { name: 'Recap 历史' });
const rows = async () =>
  (await within(await past()).findAllByRole('listitem')).map((row) => within(row).getByRole('button'));
/** The card the reader was taken to: open, lit, in view, with the way back to the end. */
const landed = async (words: string) => {
  const card = (await body().findByText(words, { selector: '.rc-head' })).closest<HTMLElement>('.recap')!;
  await waitFor(() => expect(card).toHaveFocus());
  expect(card).toHaveAttribute('data-lit');
  expect(card).not.toHaveClass('old');
  const { top } = card.getBoundingClientRect();
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top).toBeLessThan(window.innerHeight / 2);
  await button(/回到最新/);
  return card;
};

export const Work: Story = { tags: ['!test'], name: '自己走一遍 · 点 Recap 或 Overview，看历史，或在输入框打 /', parameters: panel };

export const Start: Story = {
  name: '点按钮：默认从你上一条消息开始，回车就发；输入框里写了一半的话不动',
  play: async () => {
    await userEvent.type(await input(), '写了一半');
    await click('Recap');
    const window = await asking();
    const rows = within(window).getAllByRole('radio');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBeChecked();
    await waitFor(() => expect(rows[0]).toHaveFocus());
    expect(window).toHaveTextContent(/你上一条消息，\d+ 分钟前（.*\d\d:\d\d）/);
    expect(window).toHaveTextContent('之后有 1 条记录');
    expect(going(window)).toBe('/recap');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(asked()).toBeNull());
    expect(sends()).toEqual([sent('/recap')]);
    expect(await input()).toHaveValue('写了一半');
    await waitFor(async () => expect(await input()).toHaveFocus());
    // The Router takes it and writes: the older card folds, the new one is open.
    playCoordinator(server, RECAP_ID, (demo) => replyAdvance(demo));
    await body().findByText('演示：这段时间的事都在这里。');
    expect((await cards()).map((card) => card.classList.contains('old'))).toEqual([true, false]);
  },
};

export const History: Story = {
  name: '面板里查看历史：返回时写的字还在；点一条跳到那张卡片，自动展开，也能收起',
  parameters: panel,
  play: async () => {
    await userEvent.type(await input(), '写了一半');
    await click('Recap');
    await asking();
    await userEvent.type(await own(), '从昨天开始');
    await click(/查看历史\s*5 条/);
    expect((await rows()).map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^14:06落地页的十二条建议/),
      expect.stringMatching(/^08:52nightly 双站/),
      expect.stringMatching(/^昨天 13:10落地页和调查页/),
      expect.stringMatching(/21:48向导的页面设计/),
      expect.stringMatching(/09:05六件审计的清理/),
    ]);
    fits();
    await waitFor(async () => expect(await button('返回')).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    expect(await own()).toHaveValue('从昨天开始');
    expect(going(await asking())).toBe('/recap 从昨天开始');
    await click(/查看历史/);
    await userEvent.click((await rows())[4]!);
    const card = await landed('六件审计的清理都做完了；落地页的第一版等你看，看完才能写文案。');
    expect(body().queryByRole('dialog', { name: 'Recap 历史' })).toBeNull();
    expect(await input()).toHaveValue('写了一半');
    expect(sends()).toEqual([]);
    await userEvent.click(within(card).getByRole('button', { expanded: true }));
    expect((await cards())[0]).toHaveClass('old');
  },
};

export const Earlier: Story = {
  name: '选了更早的一条：发出的话里引着那条消息',
  play: async () => {
    await click('Recap');
    await asking();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(asked()).toBeNull());
    expect(sends()).toEqual([]);
    await click('Recap');
    const window = await asking();
    await userEvent.click(within(window).getByRole('radio', { name: /日志方案/ }));
    expect(going(window)).toMatch(/^\/recap 从「两个事情：「日志方案调研」.*」这条消息开始$/);
    await userEvent.click(within(window).getByRole('radio', { name: /上次 Recap 之后/ }));
    await userEvent.click(within(window).getByRole('button', { name: '发出' }));
    await waitFor(() => expect(sends()).toEqual([sent('/recap 从上次 Recap 之后开始')]));
  },
};

export const Written: Story = {
  name: '自己写了：以写的为准；没发出去时弹框和写的字都在',
  parameters: {
    world: {
      ...recapWorld(),
      answers: { sendCoordinatorMessage: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    },
  },
  play: async () => {
    await click('Recap');
    const window = await asking();
    await userEvent.type(await own(), '从我问 agy 调研那条开始，重点说 agy');
    for (const row of within(window).getAllByRole('radio')) expect(row).not.toBeChecked();
    await userEvent.keyboard('{Enter}');
    expect(await within(window).findByRole('alert')).toHaveTextContent('没发出去，原稿还在');
    expect(await own()).toHaveValue('从我问 agy 调研那条开始，重点说 agy');
    expect(going(window)).toBe('/recap 从我问 agy 调研那条开始，重点说 agy');
  },
};

export const Slash: Story = {
  name: '在最开头打 /：列出 /recap，选中后接着写，回车发出',
  play: async () => {
    const field = await input();
    await userEvent.type(field, '/re');
    const option = await body().findByRole('option', { name: /\/recap/ });
    expect(option).toHaveTextContent('总结你上次发消息之后的事。后面可以写从什么时候开始');
    body().getByRole('listbox', { name: '可以用的命令' });
    await userEvent.keyboard('{Enter}');
    expect(field).toHaveValue('/recap ');
    await waitFor(() => expect(body().queryByRole('listbox')).toBeNull());
    expect(sends()).toEqual([]);
    await userEvent.type(field, '只说等我处理的{Enter}');
    await waitFor(() => expect(sends()).toEqual([sent('/recap 只说等我处理的')]));
    await userEvent.type(field, '/re');
    await body().findByRole('option', { name: /\/recap/ });
  },
};

export const Card: Story = {
  name: '写好了：各段按固定顺序，点时间回到那条回复，点编号和别处一样',
  parameters: { world: recapWorld('written') },
  play: async () => {
    const card = (await cards()).at(-1)!;
    const inside = within(card);
    expect([...card.querySelectorAll('.name')].map((name) => name.textContent)).toEqual([
      '等你处理',
      '你该知道的',
      '完成了',
      '你定下的',
      '还在做的',
    ]);
    expect(card).toHaveTextContent(new RegExp(`你 .*\\d\\d:\\d\\d 说：${AGY}`));
    expect(card).toHaveTextContent(/\d\d:\d\d 到 .*\d\d:\d\d，2 小时/);
    reads(card);
    await userEvent.click(inside.getByRole('button', { name: /^看 .*\d\d:\d\d 的回复$/ }));
    const reply = document.querySelector<HTMLElement>('.th-entry[data-anchor="3"]')!;
    await waitFor(() => expect(reply).toHaveFocus());
    expect(reply.getBoundingClientRect().top).toBeLessThan(window.innerHeight);
    await userEvent.click(inside.getByRole('button', { name: '查看 T18' }));
    await body().findByRole('dialog', { name: /T18/ });
    await userEvent.keyboard('{Escape}');
    fits();
  },
};

export const FromTime: Story = {
  tags: ['!test'],
  name: '从某个时间开始：没有「你上次说的」那一段',
  parameters: { world: recapWorld('from-time') },
  play: async () => {
    const card = (await cards()).at(-1)!;
    expect(card).toHaveTextContent('等你处理');
    expect(card.querySelector('.rc-asked')).toBeNull();
  },
};

export const Writing: Story = {
  name: '正在整理；更早的收成一行，点开能看',
  parameters: { world: recapWorld('writing') },
  play: async () => {
    const [older, latest] = await cards();
    expect(latest).toHaveTextContent('正在整理这段时间的事');
    expect(body().queryByText('处理中', { selector: '.th-live span' })).toBeNull();
    await userEvent.click(within(older!).getByRole('button', { expanded: false }));
    const opened = (await cards())[0]!;
    expect(opened).toHaveTextContent('要不要正式接入 agy。');
    await userEvent.click(within(opened).getByRole('button', { expanded: true }));
    expect((await cards())[0]).not.toHaveTextContent('要不要正式接入 agy。');
  },
};

export const Failed: Story = {
  name: '没写成：回复照常在下面，再发一次是同一句话',
  parameters: { world: recapWorld('failed') },
  play: async () => {
    await body().findByText('Coordinator 回复了，但没有写出 recap');
    await body().findByText('这段时间主要是 agy 的调研和 live 发布，两件都有结果了。');
    await click('再发一次');
    await waitFor(() => expect(sends()).toEqual([sent(`/recap 从「${AGY}」这条消息开始`)]));
    // It waits for the Router now; pressing twice would ask twice.
    await waitFor(() => expect(body().queryByRole('button', { name: '再发一次' })).toBeNull());
  },
};

export const Queued: Story = {
  tags: ['!test'],
  name: 'Router 在忙：排着，没有卡片；取消后也没有',
  parameters: { world: recapWorld('queued') },
  play: async () => {
    expect(await cards()).toHaveLength(1);
    await click('取消发送');
    await body().findByText(/取消/, { selector: '.ub-gone-t, .ub-gone-t *' });
    expect(await cards()).toHaveLength(1);
  },
};

export const Dark: Story = {
  tags: ['!test'],
  name: '深色',
  parameters: { world: recapWorld('written') },
  globals: { ...meta.globals, theme: 'dark' },
  play: async () => void (await cards()),
};

export const Phone: Story = {
  name: '手机：从输入框左边的「命令」点 Recap，弹框贴底，后退一次回到消息；开始打字按钮收起',
  globals: phone(),
  play: async () => {
    const field = await input();
    await fromMenu();
    await asking();
    fits();
    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(asked()).toBeNull());
    expect(body().queryByRole('menu')).toBeNull();
    await userEvent.type(field, '好');
    expect(body().queryByRole('button', { name: '命令' })).toBeNull();
    await userEvent.clear(field);
    await fromMenu();
    await userEvent.click(within(await asking()).getByRole('button', { name: '发出' }));
    await waitFor(() => expect(asked()).toBeNull());
    expect(sends()).toEqual([sent('/recap')]);
  },
};

export const PhoneWritten: Story = {
  tags: ['!test'],
  name: '手机：弹框里自己写',
  globals: phone(),
  play: async () => {
    await fromMenu();
    await userEvent.type(await own(), '从我问 agy 调研那条开始，重点说 agy');
    fits();
  },
};

export const PhoneSlash: Story = {
  tags: ['!test'],
  name: '手机：打 / 的提示',
  globals: phone(),
  play: async () => {
    await userEvent.type(await input(), '/');
    await body().findByRole('option', { name: /\/recap/ });
  },
};

export const PhoneCard: Story = {
  name: '手机：卡片占满宽度，段名在内容上方，点时间回到原文',
  parameters: { world: recapWorld('written') },
  globals: phone(),
  play: async () => {
    const card = (await cards()).at(-1)!;
    reads(card);
    fits();
    await userEvent.click(within(card).getByRole('button', { name: /^看 .* 的回复$/ }));
    await waitFor(() => expect(document.querySelector('.th-entry[data-anchor="3"]')).toHaveFocus());
  },
};

export const PhoneLongQuote: Story = {
  name: '手机：你上次说的话很长，换行写全',
  parameters: { world: recapWorld('written', LONG) },
  globals: phone(),
  play: async () => {
    const quote = (await cards()).at(-1)!.querySelector('.rc-asked > p')!;
    expect(quote.textContent!.endsWith(` 说：${LONG}`)).toBe(true);
    expect(quote.scrollWidth).toBeLessThanOrEqual(quote.clientWidth);
    expect(quote.scrollHeight).toBeLessThanOrEqual(quote.clientHeight);
    expect(quote.clientHeight).toBeGreaterThan(3 * 21);
    fits();
  },
};

export const PhoneHistory: Story = {
  name: '手机：历史在同一个弹框里，后退一次回到第一层，再后退回到消息；点一条跳到那张卡片',
  parameters: panel,
  globals: phone(),
  play: async () => {
    await fromMenu();
    await click(/查看历史\s*5 条/);
    await rows();
    fits();
    await storyRouter.current!.navigate(-1);
    await asking();
    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(asked()).toBeNull());
    await fromMenu();
    await click(/查看历史/);
    await userEvent.click((await rows())[3]!);
    await landed('向导的页面设计已经合入；分发定了先做安装脚本，Homebrew 放到 1.0.0 之后。');
    expect(body().queryByRole('dialog')).toBeNull();
  },
};

export const PhoneDark: Story = {
  tags: ['!test'],
  name: '手机，深色',
  parameters: { world: recapWorld('written') },
  globals: phone('dark'),
};
