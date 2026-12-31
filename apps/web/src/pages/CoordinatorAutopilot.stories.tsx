import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import { dragSlider } from '@/storybook/drag-slider.ts';
import { server } from '@/storybook/runtime.ts';
import {
  atNoonOf,
  AUTOPILOT_ID,
  type AutopilotScene,
  autopilotWorld,
  NIGHT,
  NOON,
} from '@/storybook/scenes/coordinator-autopilot.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Autopilot at work (kb/plans/2026-12-30-autopilot-levels/index.md「页面」): the card over the input in each of its
// levels, the phone's from the bottom, and what the Thread says after a night. All of them open at noon. The rules of
// the day and the words are in test/autopilot.test.ts, the page of the working hours in AutopilotPage.stories.tsx.

const meta = {
  title: 'Coordinator/autopilot',
  id: 'coordinator-autopilot',
  component: CoordinatorPage,
  beforeEach: noonClock,
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const phone = { viewport: { value: 'phone', isRotated: false } };
const look = { tags: ['!test'] };
const body = () => within(document.body);
const at = (...given: Parameters<typeof autopilotWorld>) => ({
  parameters: { url: paths.coordinator(AUTOPILOT_ID), world: atNoon(autopilotWorld(...given)) },
});
const scene = (name: AutopilotScene) => at(name);

const button = () => body().findByRole('button', { name: /^Autopilot：/ }, LONG);
const card = () => body().findByRole('dialog', { name: 'Autopilot' }, LONG);
const open = async () => {
  await userEvent.click(await button());
  return card();
};
const slider = (inside: HTMLElement) => within(inside).getByRole('slider');
const sent = () => server.coordinatorWrites.map(({ autopilot }) => autopilot);
const field = () =>
  body()
    .getByRole('textbox', { name: /对 Coordinator 说/ })
    .getBoundingClientRect();

export const Card: Story = {
  ...scene('plan'),
  name: '拖到一档、选多久、回到自动：输入框不动，按钮亮到哪一档',
  play: async () => {
    await button();
    const before = field().top;
    const shown = await open();
    await expect(shown).toHaveTextContent('现在是工作时段，到 01:00');
    await expect(shown).toHaveTextContent('夜里 01:00 自动开到「推到底」');
    await dragSlider(slider(shown), 2 / 3);
    await waitFor(() => expect(sent()).toEqual([{ level: 'mid' }]));
    await waitFor(() => expect(shown).toHaveTextContent('你手动开的，到 01:00，之后自动开到「推到底」'), LONG);
    await expect(await button()).toHaveAccessibleName('Autopilot：开发不问');
    expect((await button()).querySelector('.au-capsule')).toHaveAttribute('data-n', '2');

    await userEvent.click(within(shown).getByRole('button', { name: '1 小时' }));
    // An hour from noon; the clock goes on while the story runs.
    await waitFor(() => expect(shown).toHaveTextContent(/你手动开的，到 13:0\d，之后自动关掉/), LONG);
    // Another level keeps the time chosen.
    slider(shown).focus();
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(sent().at(-1)).toEqual({ level: 'high', minutes: 60 }));
    await expect(within(shown).getByRole('button', { name: '1 小时' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(within(shown).getByRole('button', { name: '现在就回到自动' }));
    await waitFor(() => expect(within(shown).getByRole('link', { name: '设置工作时段' })).toBeVisible(), LONG);
    await expect(slider(shown)).toHaveAttribute('aria-valuetext', '关');
    await expect(within(shown).getByRole('button', { name: '1 小时' })).toBeDisabled();
    expect(field().top).toBe(before);
  },
};

const never = () => at('plan', { day: [{ from: '00:00', rest: 'off' }, { from: '09:00', rest: null }] });
const byHand = async (shown: HTMLElement) => {
  await waitFor(() => expect(shown).toHaveTextContent('autopilot 不会自己开，只在你手动时开'), LONG);
  await dragSlider(slider(shown), 1 / 3);
  await waitFor(() => expect(sent()).toEqual([{ level: 'low' }]));
  await waitFor(() => expect(within(shown).getByRole('button', { name: '现在就关掉' })).toBeVisible(), LONG);
};

export const Never: Story = {
  ...never(),
  name: '每段休息都不自动开：写明只在手动时开，按钮是关掉',
  play: async () => {
    const shown = await open();
    await byHand(shown);
    await userEvent.click(within(shown).getByRole('button', { name: '现在就关掉' }));
    await waitFor(() => expect(within(shown).getByRole('link', { name: '设置工作时段' })).toBeVisible(), LONG);
    await waitFor(() => expect(sent().at(-1)).toEqual({ follow: true }), LONG);
    await expect(slider(shown)).toHaveAttribute('aria-valuetext', '关');
  },
};

export const NeverPhone: Story = {
  ...never(),
  globals: phone,
  name: '手机上每段休息都不自动开',
  play: async () => {
    await userEvent.click(await body().findByRole('button', { name: '命令' }, LONG));
    await userEvent.click(await body().findByRole('menuitem', { name: 'Autopilot：关' }, LONG));
    await byHand(await card());
  },
};

export const NoModel: Story = {
  ...at('plan', { day: NIGHT, deputy: { ready: false, reason: '没有能运行 deputy 的模型' } }),
  name: '没有能运行 deputy 的模型：打不开，写明为什么',
  play: async () => {
    const shown = await open();
    await waitFor(() => expect(shown).toHaveTextContent('现在打不开：没有能运行 deputy 的模型'), LONG);
    await dragSlider(slider(shown), 1);
    await expect(slider(shown)).toHaveAttribute('aria-valuetext', '关');
    expect(sent()).toEqual([]);
    await expect(within(shown).getByRole('link', { name: '查看模型' })).toHaveAttribute('href', paths.models());
  },
};

export const Failed: Story = {
  ...scene('plan'),
  name: '没改成：退回原来那一档，写明为什么',
  play: async () => {
    const shown = await open();
    server.world.answers.updateCoordinator = { fail: { status: 500, code: 'internal', message: '主机出错了' } };
    await dragSlider(slider(shown), 1 / 3);
    await expect(await within(shown).findByRole('alert', undefined, LONG)).toHaveTextContent('没有改：主机出错了');
    await expect(slider(shown)).toHaveAttribute('aria-valuetext', '关');
  },
};

export const Phone: Story = {
  ...scene('plan'),
  name: '手机：在「命令」里点开，从底部弹出，换档以后关上',
  globals: phone,
  play: async () => {
    await userEvent.click(await body().findByRole('button', { name: '命令' }, LONG));
    await userEvent.click(await body().findByRole('menuitem', { name: 'Autopilot：关' }, LONG));
    const shown = await card();
    await dragSlider(slider(shown), 1 / 3);
    await waitFor(() => expect(shown).toHaveTextContent('你手动开的，到 01:00'), LONG);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body().queryByRole('dialog', { name: 'Autopilot' })).toBeNull(), LONG);
    await userEvent.click(await body().findByRole('button', { name: '命令，Autopilot：少问我' }));
    await body().findByRole('menuitem', { name: 'Autopilot：少问我' }, LONG);
  },
};

export const Morning: Story = {
  ...scene('morning'),
  name: '早上回来：没把握、退回了再问、发布了、先开工；理由里的编号能点开原文',
  play: async () => {
    const thread = await body().findByRole('main', { name: 'Thread' }, LONG);
    await within(thread).findByText(/^休息时段结束，请 Coordinator/, undefined, LONG);
    await expect(within(thread).getByText(/^休息时段结束，请 Coordinator/)).toHaveTextContent('没把握的 Q2；改了线上的 Q4');
    await expect(thread).toHaveTextContent('09:');
    await expect(within(thread).getByRole('button', { name: /A3-1.*已先开工/ })).toBeVisible();
    await userEvent.click(within(thread).getByRole('button', { name: /deputy 替你定了 3 题/ }));
    const list = await body().findByRole('dialog', { name: /deputy 替你定/ }, LONG);
    // The one it was not sure of comes first.
    const first = within(list).getAllByRole('listitem')[0]!;
    await expect(first).toHaveTextContent('没把握');
    await userEvent.click(within(first).getByRole('button', { name: /D1/ }));
    await body().findByText('不多跑一个服务，数据量在一万条左右够用', undefined, LONG);
  },
};

export const Off: Story = { ...look, ...scene('plan'), name: '样子：关', play: async () => void (await open()) };
export const Low: Story = {
  ...look,
  ...at('plan', { day: NIGHT }, atNoonOf(NIGHT, { level: 'low', minutes: 780 })),
  name: '样子：少问我，手动开整个工作时段',
  play: async () => void (await open()),
};
export const Mid: Story = {
  ...look,
  ...at('plan', { day: NOON }),
  name: '样子：开发不问，休息时自动开的',
  play: async () => void (await open()),
};
export const High: Story = {
  ...look,
  ...at('plan', { day: NIGHT }, atNoonOf(NIGHT, { level: 'high', minutes: 120 })),
  name: '样子：推到底，手动开 2 小时',
  play: async () => void (await open()),
};
export const Looking: Story = {
  ...look,
  ...at('looking', { day: NOON }),
  name: '样子：方案刚交上来，deputy 在看',
};
export const PhoneMorning: Story = { ...look, ...scene('morning'), name: '样子：手机上的早上', globals: phone };
export const Walk: Story = { ...look, ...scene('morning'), name: '自己走一遍' };
