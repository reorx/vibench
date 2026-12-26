import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { server } from '@/storybook/runtime.ts';
import { storyRouter } from '@/storybook/route.ts';
import { CALLS_ID } from '@/storybook/scenes/coordinator-calls.ts';
import {
  agyLeft,
  bothAgents,
  claudeLeft,
  claudeOnly,
  codexLeft,
  quotaWorld,
  signedIn,
  threeAgents,
  windowLeft,
} from '@/storybook/scenes/coordinator-quota.ts';
import { alerting } from '@/storybook/scenes/quota-alerts.ts';
import { CoordinatorsPage } from './CoordinatorsPage.tsx';

// 工作页顶栏的额度按钮和面板（kb/docs/coordinator/ui/02-work.md「额度」），画面照
// kb/plans/2026-12-16-topbar-quota 的原型第 2 到 7 节。怎么判断在 test/coordinator-quota.test.ts，
// 各种宽度在 test/coordinator-quota-width.test.tsx。

const HOUR = 3600_000;
const URL = paths.coordinator(CALLS_ID);

const meta = {
  title: 'Coordinator/额度',
  id: 'coordinator-quota',
  component: CoordinatorsPage,
  parameters: { url: URL, world: quotaWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const LONG = { timeout: 4000 };
const button = (name: string | RegExp = /^剩余额度/) => body().findByRole('button', { name }, LONG);
const panel = () => body().findByRole('dialog', { name: '剩余额度' });
const closed = () => waitFor(() => expect(body().queryByRole('dialog', { name: '剩余额度' })).toBeNull());
/** The panel's rows that stand out: the numbers on the button. */
const bold = (root: HTMLElement) => [...root.querySelectorAll('.qw-r.on')].map((row) => row.firstChild!.textContent);
const opened = async () => {
  await userEvent.click(await button());
  return panel();
};
const scene = (options: Parameters<typeof quotaWorld>[0]) => ({ world: quotaWorld(options) });
const phone = (theme = 'light') => ({ viewport: { value: 'phone', isRotated: false }, theme });

export const Work: Story = { tags: ['!test'], name: '自己走一遍 · 鼠标停在顶栏的额度上看面板，点一下留着' };

export const Panel: Story = {
  name: '两种 Agent：停上去就开，移开就关；点一下留着，Esc 和点外面关上',
  play: async () => {
    const quota = await button('剩余额度：Claude 59%，Codex 65%');
    await userEvent.hover(quota);
    const shown = await panel();
    expect(shown).toHaveTextContent('剩余额度Atlas');
    expect(shown).toHaveTextContent('Coordinator 和 2 个 Worker 在用');
    expect(shown).toHaveTextContent('2 个 Worker 在用');
    expect(shown).toHaveTextContent('Claude 没有报告');
    expect(bold(shown)).toEqual(['7 天', '7 天']);
    await userEvent.unhover(quota);
    await closed();

    await userEvent.click(quota);
    await panel();
    await userEvent.unhover(quota);
    await userEvent.keyboard('{Escape}');
    await closed();
    await waitFor(() => expect(quota).toHaveFocus());
    await userEvent.click(quota);
    await panel();
  },
};

export const One: Story = {
  tags: ['!test'],
  name: '只有 Claude 在用：一个读数，面板里 Codex 说没有在用',
  parameters: scene({ workers: claudeOnly() }),
  play: async () => {
    await button('剩余额度：Claude 59%');
    expect(await opened()).toHaveTextContent('这个 Coordinator 没有在用');
  },
};

export const Low: Story = {
  tags: ['!test'],
  name: '快用完和用完了',
  parameters: scene({ agents: [claudeLeft(8, 31), codexLeft(0)] }),
  play: async () => {
    await button('剩余额度：Claude 8%（快用完），Codex 0%（用完了）');
    await opened();
  },
};

export const Old: Story = {
  name: '超过 1 小时：圆环和图标变淡，一收到新数字就恢复',
  parameters: scene({ agents: [claudeLeft(), codexLeft(65, { age: 2 * HOUR + 60_000 })] }),
  play: async () => {
    const quota = await button(/Codex 65%（.*更新）/);
    expect(quota.querySelectorAll('.q.stale')).toHaveLength(1);
    const shown = await opened();
    expect(shown).toHaveTextContent('这之后在别处（如终端）用掉的没算进来，实际可能更少');
    // What a reply of Codex brings: the device, pushed with its new numbers.
    const { deviceDetails, devices } = server.world;
    deviceDetails!.dev_local!.agents[1] = codexLeft(60, { age: 0 });
    server.setDevice(devices[0]!);
    await button('剩余额度：Claude 59%，Codex 60%');
    expect(quota.querySelectorAll('.q.stale')).toHaveLength(0);
    await waitFor(() => expect(shown).not.toHaveTextContent('实际可能更少'));
  },
};

export const OldRow: Story = {
  tags: ['!test'],
  name: '只有 Fable 那一行旧了；快用完的旧了也不变淡',
  parameters: scene({
    agents: [
      signedIn('claude', 'Claude Ultra', [
        windowLeft('seven_day', 59),
        windowLeft('seven_day_overage_included', 67, { age: 6 * HOUR + 60_000 }),
      ]),
      codexLeft(8, { age: 3 * HOUR + 60_000 }),
    ],
  }),
  play: async () => {
    const quota = await button();
    expect(quota.querySelectorAll('.q.stale')).toHaveLength(0);
    expect(await opened()).toHaveTextContent(/的数字/);
  },
};

export const Offline: Story = {
  tags: ['!test'],
  name: '设备离线',
  parameters: scene({ device: { online: false } }),
  play: async () => {
    const quota = await button(/^剩余额度（Atlas 离线）/);
    expect(quota.querySelectorAll('.q.stale')).toHaveLength(2);
    expect(await opened()).toHaveTextContent('Atlas 离线，下面是断开前最后收到的数字');
  },
};

export const Empty: Story = {
  tags: ['!test'],
  name: '没有数字：已经重置的，从来没收到过的',
  parameters: scene({
    agents: [
      signedIn('claude', 'Claude Ultra', [windowLeft('seven_day', 59, { age: 20 * HOUR, resets: -HOUR })]),
      signedIn('codex', 'prolite', []),
    ],
  }),
  play: async () => {
    await button('剩余额度：Claude 没有数据，Codex 没有数据');
    const shown = await opened();
    expect(shown).toHaveTextContent('已经重置，Claude 下次回复后更新');
    expect(shown).toHaveTextContent('还没有收到过数字，不代表用完了。Codex 回复一次后就有');
  },
};

const API = { agent: 'claude', provider: 'api', model: 'claude-sonnet-5-5', effort: 'medium' } as const;

export const Api: Story = {
  tags: ['!test'],
  name: 'Claude API：余额不足',
  parameters: scene({
    defaults: { router: API, default: API },
    balanceLowAt: new Date().toISOString(),
    workers: [...claudeOnly().map((worker) => ({ ...worker, provider: 'api' as const })), ...bothAgents().slice(2)],
  }),
  play: async () => {
    await button('剩余额度：Claude API 余额不足，Codex 65%');
    expect(await opened()).toHaveTextContent('按量计费，没有订阅额度。最近一次调用返回余额不足');
  },
};

function alertsWorld() {
  const held = quotaWorld({ agents: [claudeLeft(4, 31), codexLeft()] });
  return { ...held, coordinators: held.coordinators!.map((record) => alerting(record)) };
}

const openMenu = async () => {
  await userEvent.click(document.querySelector<HTMLElement>('.title-btn')!);
  return within(await body().findByRole('dialog', { name: 'Coordinator 的菜单' }));
};

export const Alerts: Story = {
  name: '配置里有额度提醒：在标题菜单里关掉、再打开，额度面板里没有开关',
  parameters: { world: alertsWorld() },
  play: async () => {
    expect(await opened()).not.toHaveTextContent('额度提醒');
    // The phone's layer closes by what is beside it.
    const beside = body().queryByRole('button', { name: '关掉剩余额度' });
    await (beside ? userEvent.click(beside) : userEvent.keyboard('{Escape}'));
    await closed();

    const menu = await openMenu();
    const rules = menu.getByText('额度提醒').closest<HTMLElement>('.pf-row')!;
    expect(rules).toHaveTextContent('Claude 的 7 天额度低于 5%');
    await userEvent.click(menu.getByRole('button', { name: '关闭额度提醒' }));
    // The menu stays, and says how it stands now.
    const on = await menu.findByRole('button', { name: '打开额度提醒' });
    expect(menu.queryByRole('button', { name: '关闭额度提醒' })).toBeNull();
    await waitFor(() => expect(rules).toHaveTextContent('已关闭'));

    server.world.answers.updateCoordinator = { fail: { status: 500, code: 'internal_error', message: '服务器出错' } };
    await userEvent.click(on);
    expect(await menu.findByRole('alert')).toHaveTextContent('打开额度提醒没成功：服务器出错');
    delete server.world.answers.updateCoordinator;
    await userEvent.click(menu.getByRole('button', { name: '打开额度提醒' }));
    await menu.findByRole('button', { name: '关闭额度提醒' });
    expect(menu.queryByRole('alert')).toBeNull();
    expect(rules).not.toHaveTextContent('已关闭');
    // Off, the one that failed, and on.
    expect(server.coordinatorWrites.map(({ quotaAlerts }) => quotaAlerts)).toEqual([false, true, true]);
  },
};

export const NoAlerts: Story = {
  tags: ['!test'],
  name: '配置里没有额度提醒：标题菜单里没有开关',
  play: async () => {
    await button();
    const menu = await openMenu();
    await menu.findByRole('button', { name: '改名' });
    expect(menu.queryByRole('button', { name: /额度提醒/ })).toBeNull();
  },
};

/** The marks drawn in the button, and the numbers and names to be read beside them. */
const marks = (button: HTMLElement) => button.querySelectorAll('.mk').length;
const words = (button: HTMLElement) =>
  [...button.querySelectorAll<HTMLElement>('.n, .nm')].filter((each) => each.getClientRects().length > 0);

export const Three: Story = {
  name: '三种 Agent：Claude、Codex、Antigravity 都有图标',
  parameters: scene({ agents: [claudeLeft(), codexLeft(), agyLeft()], workers: threeAgents() }),
  play: async () => {
    const quota = await button('剩余额度：Claude 59%，Codex 65%，Antigravity 77%');
    expect(marks(quota)).toBe(3);
    expect(quota.querySelector('.nm')).toBeNull();
    const shown = await opened();
    expect(within(shown).getByRole('region', { name: 'Antigravity' }).querySelector('.mk')).not.toBeNull();
  },
};

export const Dark: Story = {
  tags: ['!test'],
  name: '深色',
  parameters: scene({ agents: [claudeLeft(8, 31), codexLeft(65, { age: 2 * HOUR + 60_000 })] }),
  globals: { ...meta.globals, theme: 'dark' },
  play: async () => void (await opened()),
};

export const Phone: Story = {
  name: '手机：点一下打开，点旁边和后退都关上',
  globals: phone(),
  play: async () => {
    const root = await body().findByRole('main', { name: 'Thread' }, LONG);
    expect(words(await button('剩余额度：Claude 59%，Codex 65%'))).toEqual([]);
    expect(await opened()).toHaveTextContent('59%');
    await userEvent.click(await button('关掉剩余额度'));
    await closed();
    const shown = await opened();
    const { left, right } = shown.getBoundingClientRect();
    expect([left, window.innerWidth - right]).toEqual([12, 12]);
    for (const element of [shown, root, root.querySelector('.head')!])
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
    await storyRouter.current!.navigate(-1);
    await closed();
    expect(storyRouter.current!.state.location.pathname).toBe(URL);
    await opened();
  },
};

export const PhoneThree: Story = {
  tags: ['!test'],
  name: '手机：三种 Agent，只有图标',
  parameters: Three.parameters,
  globals: phone(),
  play: async () => {
    const quota = await button('剩余额度：Claude 59%，Codex 65%，Antigravity 77%');
    expect(marks(quota)).toBe(3);
    expect(words(quota)).toEqual([]);
  },
};

/** Without its words, the colour of the mark is what warns. */
export const PhoneWarns: Story = {
  name: '手机：余额不足、用完了、快用完，图标带颜色',
  parameters: scene({
    agents: [claudeLeft(), codexLeft(0), agyLeft(8)],
    defaults: { router: API, default: API },
    balanceLowAt: new Date().toISOString(),
    workers: [...claudeOnly().map((worker) => ({ ...worker, provider: 'api' as const })), ...threeAgents().slice(2)],
  }),
  globals: phone(),
  play: async () => {
    const quota = await button('剩余额度：Claude API 余额不足，Codex 0%（用完了），Antigravity 8%（快用完）');
    expect(words(quota)).toEqual([]);
    for (const reading of quota.querySelectorAll('.q'))
      expect(getComputedStyle(reading.querySelector('.mk')!).fill).toBe(getComputedStyle(reading).color);
  },
};

export const PhoneDark: Story = {
  tags: ['!test'],
  name: '手机，深色，快用完和旧数字',
  parameters: Dark.parameters,
  globals: phone('dark'),
  play: async () => void (await opened()),
};
