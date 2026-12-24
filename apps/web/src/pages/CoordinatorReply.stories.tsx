import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { ASKING, EARLY, EARLY_WORDS, POINTED_ID, pointedWorld } from '@/storybook/scenes/coordinator-pointed.ts';
import { server } from '@/storybook/runtime.ts';
import { CoordinatorsPage } from './CoordinatorsPage.tsx';

// Replying to a message of the Thread (kb/docs/coordinator/ui/02-work.md「回复一条消息」).

const meta = {
  title: 'Coordinator/回复一条消息',
  id: 'coordinator-reply',
  component: CoordinatorsPage,
  parameters: { url: paths.coordinator(POINTED_ID), world: pointedWorld() },
} satisfies Meta<typeof CoordinatorsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const wide = { viewport: { value: 'wide', isRotated: false } };
const phone = { viewport: { value: 'phone', isRotated: false } };
const EARLY_LINE = EARLY_WORDS;
const ASKED_LINE = '--json 要不要支持？列表命令都有，search 不加的话脚本里没法用。';

const body = within(document.body);
const thread = () => document.querySelector<HTMLElement>('main')!;
const field = () => body.findByRole<HTMLTextAreaElement>('textbox', { name: /对 Coordinator 说/ }, LONG);
const strip = () => body.queryByRole('group', { name: '正在回复' });
const row = async (seq: number) => {
  await waitFor(() => expect(thread().querySelector(`[data-anchor="${seq}"]`)).not.toBeNull(), LONG);
  return within(thread().querySelector<HTMLElement>(`.th-entry[data-anchor="${seq}"]`)!);
};
const sent = () => server.coordinatorWrites.filter((write) => write.call === 'send');
/** In view, whole. */
const inView = (element: Element) => {
  const box = element.getBoundingClientRect();
  const view = thread().querySelector('.th-scroll')!.getBoundingClientRect();
  expect(box.top).toBeGreaterThanOrEqual(view.top);
  expect(box.bottom).toBeLessThanOrEqual(view.bottom + 1);
};

export const Desktop: Story = {
  name: '桌面：悬停出 ↩，选一条、换一条、取消，发出后带小框',
  globals: wide,
  play: async () => {
    const input = await field();
    const reply = await (await row(63)).findByRole('button', { name: `回复 ${ASKING} 的这条消息` });
    // Not there until the mouse is on the message; nothing moves as it comes.
    expect(getComputedStyle(reply).opacity).toBe('0');
    // The day comes before the clock on any day but the scene's own (「昨天 13:30」).
    const time = within(reply.closest<HTMLElement>('.th-row')!).getByText(/(^|\s)13:30$/);
    const before = time.getBoundingClientRect().left;
    await userEvent.type(input, '要');
    await userEvent.click(reply);
    expect(time.getBoundingClientRect().left).toBe(before);
    await waitFor(() => expect(strip()).toHaveTextContent(`回复 ${ASKING}：${ASKED_LINE}`));
    expect(input).toHaveFocus();
    expect(input).toHaveValue('要');
    expect(input).toHaveAttribute('placeholder', '回复这条，发给 Coordinator');
    expect(reply).toHaveAttribute('aria-pressed', 'true');

    // Another one in its place; the row under the ↩ still leads to the session, the ↩ does not.
    await userEvent.click(await (await row(68)).findByRole('button', { name: '回复 search-api 的这条消息' }));
    expect(strip()).toHaveTextContent('回复 search-api：plan 改好了');
    expect(reply).toHaveAttribute('aria-pressed', 'false');
    expect(body.queryByLabelText('search-api 的 session')).toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(strip()).toBeNull();
    expect(input).toHaveValue('要');

    await userEvent.click(await (await row(64)).findByRole('button', { name: '回复 Coordinator 的这条回复' }));
    expect(strip()).toHaveTextContent(`回复 Coordinator：${ASKING} 在问 --json 要不要`);
    await userEvent.keyboard('{Enter}');
    // The recorded message's: the one drawn while it is being sent goes away under the click.
    const box = (await row(71)).getByRole('button', { name: /^回复 Coordinator：\s*search-cli 在问/ });
    expect(strip()).toBeNull();
    expect(input).toHaveValue('');
    expect(sent()).toEqual([expect.objectContaining({ text: '要', refs: [{ to: 'E:64' }] })]);
    await userEvent.click(box);
    const original = thread().querySelector('.th-entry[data-anchor="64"]')!;
    await waitFor(() => expect(original).toHaveAttribute('data-lit'));
    inView(original);
  },
};

export const Mention: Story = {
  name: '正在回复时写 @名字：不出候选，写明不能发；取消后照旧直接发',
  globals: wide,
  play: async () => {
    const input = await field();
    await userEvent.click(await (await row(63)).findByRole('button', { name: `回复 ${ASKING} 的这条消息` }));
    await userEvent.type(input, '@');
    expect(body.queryByRole('listbox')).toBeNull();
    await userEvent.type(input, `${ASKING} 要`);
    await body.findByText(`回复只发给 Coordinator。要直接对 ${ASKING} 说，先取消回复`);
    await userEvent.keyboard('{Enter}');
    expect(sent()).toEqual([]);
    await userEvent.click(body.getByRole('button', { name: '取消回复' }));
    expect(input).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await body.findByText('直接发给了', { exact: false }, LONG);
    expect(sent()).toEqual([expect.not.objectContaining({ refs: expect.anything() })]);
  },
};

export const Refused: Story = {
  name: '发送失败：消息下面的小框还在；放回输入框，字和回复的目标都回来',
  globals: wide,
  parameters: {
    world: {
      ...pointedWorld(),
      answers: { sendCoordinatorMessage: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    },
  },
  play: async () => {
    const input = await field();
    await userEvent.click(await (await row(63)).findByRole('button', { name: `回复 ${ASKING} 的这条消息` }));
    await userEvent.type(input, '要{Enter}');
    await body.findByRole('alert');
    expect(strip()).toBeNull();
    const out = within(body.getByRole('region', { name: '还没送到的消息' }));
    expect(out.getByRole('button', { name: new RegExp(`^回复 ${ASKING}：`) })).toBeVisible();
    await userEvent.click(out.getByRole('button', { name: '放回输入框' }));
    await waitFor(() => expect(input).toHaveValue('要'));
    expect(strip()).toHaveTextContent(`回复 ${ASKING}：`);
  },
};

/** A reply sent before to a message some sixty entries up, which the page has not read. */
function farWorld() {
  const world = pointedWorld();
  const { work, now } = world.coordinators![0]!.demo;
  const said = { ...work.entries.find((entry) => entry.seq === 67)! };
  const seq = work.entries.at(-1)!.seq + 1;
  const refs = [{ to: `E:${EARLY}` }];
  work.entries = [
    ...work.entries,
    {
      ...said,
      seq,
      at: now.toISOString(),
      links: [`E:${EARLY}`],
      placement: { ...said.placement, inBatch: null },
      content: { text: '去掉，只留一个输入框。', refs },
    } as typeof said,
  ];
  return world;
}

export const Far: Story = {
  name: '原消息还没加载：小框先认出它，点了加载、失败能再试，再跳过去',
  globals: wide,
  parameters: { world: farWorld() },
  play: async () => {
    const box = await body.findByRole('button', { name: new RegExp(`^回复 Coordinator：\\s*${EARLY_LINE.slice(0, 20)}`) }, LONG);
    expect(thread().querySelector(`[data-anchor="${EARLY}"]`)).toBeNull();
    server.world.answers.getCoordinatorThread = {
      fail: { status: 0, code: 'network_error', message: '连不上 Server' },
    };
    await userEvent.click(box);
    await waitFor(() => expect(box).toHaveTextContent('没加载出来：连不上主机。点这里再试'));
    server.world.answers.getCoordinatorThread = { holdResponse: true };
    await userEvent.click(box);
    await waitFor(() => expect(box).toHaveTextContent('正在加载更早的消息…'));
    await waitFor(() => expect(server.responseHeld('getCoordinatorThread')).toBe(true));
    delete server.world.answers.getCoordinatorThread;
    server.releaseResponse('getCoordinatorThread');
    await waitFor(() => {
      const original = thread().querySelector(`.th-entry[data-anchor="${EARLY}"]`);
      expect(original).toHaveAttribute('data-lit');
      inView(original!);
    }, LONG);
    expect(box).toHaveTextContent(`回复 Coordinator：${EARLY_LINE}`);
  },
};

export const Phone: Story = {
  name: '手机：点一下消息才出操作，点「回复」输入框就有焦点',
  globals: phone,
  play: async () => {
    const input = await field();
    const asking = await row(63);
    const actions = () => body.queryAllByRole('button', { name: '回复' });
    expect(actions()).toHaveLength(0);
    expect(body.queryByRole('button', { name: /的这条/ })).toBeNull();
    const words = asking.getByText(/列表命令都有/);
    await userEvent.click(words);
    expect(actions()).toHaveLength(1);
    asking.getByRole('button', { name: '打开会话' });
    // One at a time; again, or anywhere else, puts it away.
    const answer = await row(70);
    await userEvent.click(answer.getByText(/请再看一遍/));
    expect(actions()).toHaveLength(1);
    answer.getByRole('button', { name: '复制' });
    expect(asking.queryByRole('button', { name: '回复' })).toBeNull();
    inView(answer.getByRole('button', { name: '回复' }));
    await userEvent.click(answer.getByText(/请再看一遍/));
    expect(actions()).toHaveLength(0);
    await userEvent.click(words);
    await userEvent.click(thread().querySelector('.th-cap')!);
    expect(actions()).toHaveLength(0);

    await userEvent.click(words);
    fireEvent.click(asking.getByRole('button', { name: '回复' }));
    // In the same tap: iOS opens the keyboard for nothing later.
    expect(input).toHaveFocus();
    await waitFor(() => expect(strip()).toHaveTextContent(`回复 ${ASKING}：${ASKED_LINE}`));
    expect(actions()).toHaveLength(0);
    await userEvent.type(input, '要，--json 和 --limit 都要。');
    await userEvent.click(body.getByRole('button', { name: '发送消息' }));
    await body.findByRole('button', { name: new RegExp(`^回复 ${ASKING}：\\s*--json`) }, LONG);
    expect(sent()).toEqual([expect.objectContaining({ refs: [{ to: 'E:63' }] })]);
  },
};

export const PhoneRow: Story = {
  name: '手机：点 Worker 的行先出操作，点它的名字直接进会话',
  globals: phone,
  play: async () => {
    const line = await row(68);
    await userEvent.click(line.getByText(/plan 改好了/));
    await userEvent.click(line.getByRole('button', { name: '打开会话' }));
    await body.findByLabelText('search-api 的 session', undefined, LONG);
  },
};

const none = pointedWorld();
none.coordinators![0]!.demo.work.life = { state: 'ended', endedAt: '2026-12-22T07:20:00.000Z' };

export const Ended: Story = {
  name: '已经结束：没有「回复」，Worker 的行点了直接进会话',
  globals: phone,
  parameters: { world: none },
  play: async () => {
    const line = await row(68);
    expect(body.queryByRole('button', { name: /的这条/ })).toBeNull();
    await userEvent.click(line.getByRole('button', { name: /plan 改好了/ }));
    await body.findByLabelText('search-api 的 session', undefined, LONG);
  },
};
