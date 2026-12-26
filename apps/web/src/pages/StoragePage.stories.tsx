import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths, v1 } from '@/app/paths.ts';
import type { StorageDevice } from '@/lib/api/types.ts';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import { storyRouter } from '@/storybook/route.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { atlas, storage, worktreesLost, node } from '@/storybook/scenes/storage.ts';
import { StoragePage } from './StoragePage.tsx';

/** The stories open at noon: atNoon moves the times made from here. */
const real = new Date();
const holding = (devices: StorageDevice[], parts: Parameters<typeof coordinatorWorld>[0] = {}) => ({
  url: paths.storage(),
  world: atNoon(coordinatorWorld({ storage: storage(real, devices), ...parts })),
});
const hoursOld = (device: StorageDevice, hours: number): StorageDevice => ({
  ...device,
  result: { ...device.result!, at: new Date(real.getTime() - hours * 3600_000).toISOString() },
});

const meta = {
  title: '页面/存储',
  id: 'page-storage',
  component: StoragePage,
  parameters: holding([node(real), atlas(real)]),
  beforeEach: noonClock,
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof StoragePage>;

export default meta;
type Story = StoryObj<typeof meta>;

const phone = { viewport: { value: 'phone', isRotated: false } };
const region = (canvas: ReturnType<typeof within>, name: string) => canvas.findByRole('region', { name });
/** The page never scrolls sideways, whatever is open on it. */
const fits = () => expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);

export const Ready: Story = {
  name: '正常：默认看运行 Server 的设备，展开分类，切到另一台',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const overview = within(await region(canvas, '总览'));
    await expect(overview.getByText('11.8 GB')).toBeVisible();
    await expect(overview.getByText('共 460 GB')).toBeVisible();

    const categories = within(await region(canvas, '空间用在哪里'));
    await userEvent.click(categories.getByRole('button', { name: /^备份/ }));
    await userEvent.click(categories.getAllByRole('button', { name: '看每一份' })[1]!);
    await expect(categories.getByText('pre-p3b-20261114T144556Z')).toBeVisible();
    await expect(categories.getByText(/只留最近一份迁移备份/)).toBeVisible();
    await expect(categories.getByText(/手工改名的文件和损坏的库文件不会自动清理/)).toBeVisible();
    await userEvent.click(categories.getByRole('button', { name: /^worktree/ }));
    await expect(categories.getByRole('link', { name: /^#115/ })).toHaveAttribute('href', v1.issue('i115'));

    await userEvent.click(canvas.getByRole('button', { name: /^node/ }));
    await expect(within(await region(canvas, '总览')).getByText('122 MB')).toBeVisible();
    const nodeCategories = within(await region(canvas, '空间用在哪里'));
    await userEvent.click(nodeCategories.getByRole('button', { name: /^备份/ }));
    await expect(nodeCategories.getByText(/未升级的设备保留全部迁移备份/)).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^worktree/ })).toBeNull();
    fits();
  },
};

export const Phone: Story = {
  name: '手机：一列看完，全部展开也没有横向滚动，从列表打开 Coordinator',
  globals: phone,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const categories = within(await region(canvas, '空间用在哪里'));
    for (const head of categories.getAllByRole('button', { expanded: false })) await userEvent.click(head);
    for (const each of categories.getAllByRole('button', { name: '看每一份' })) await userEvent.click(each);
    await expect(categories.getByText(/^sessions\.sqlite\.bak-.*-before-/)).toBeVisible();
    await expect(categories.getByText(/^sessions\.sqlite\.b13-before-rollback/)).toBeVisible();
    await expect(categories.getByText(/^sessions\.sqlite\.corrupt-/)).toBeVisible();
    fits();
    const largest = within(await region(canvas, '占用最多的 Coordinator 和 Issue'));
    await expect(largest.getAllByRole('link')).toHaveLength(10);
    await userEvent.click(largest.getByRole('link', { name: /Coordinator 机制优化/ }));
    await waitFor(() => expect(storyRouter.current?.state.location.pathname).toBe(paths.coordinator('c-search')));
  },
};

export const FromMenu: Story = {
  name: '从右上角菜单进来',
  parameters: { ...holding([node(real), atlas(real)]), url: paths.deck() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: '导航与账号' }));
    await userEvent.click(await canvas.findByRole('menuitem', { name: '存储' }));
    await canvas.findByRole('heading', { level: 1, name: '存储' });
    await region(canvas, '总览');
  },
};

export const First: Story = {
  name: '第一次计算，还没有结果',
  parameters: holding([atlas(real, { result: null, measuring: true, history: [] })]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const overview = within(await region(canvas, '总览'));
    await expect(overview.getByText('正在计算')).toBeVisible();
    await expect(overview.getByText('41.4 GB')).toBeVisible();
    await expect(canvas.getByRole('button', { name: '正在计算' })).toBeDisabled();
  },
};

export const Measuring: Story = {
  name: '正在重新计算：先显示上次的结果',
  parameters: holding([node(real), hoursOld(atlas(real, { measuring: true }), 2)]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: '正在重新计算' })).toBeDisabled();
    await expect(canvas.getByText('下面是今天 10:00 的结果')).toBeVisible();
    await expect(within(await region(canvas, '总览')).getByText('11.8 GB')).toBeVisible();
  },
};

export const Stale: Story = {
  name: '上次结果超过 1 小时：打开就重新算，7 天里还是一天一根',
  parameters: holding([node(real), hoursOld(atlas(real), 3)]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('button', { name: '正在重新计算' });
    await expect(canvas.getByText('下面是今天 09:00 的结果')).toBeVisible();
    await canvas.findByText('刚刚算的', undefined, { timeout: 5000 });
    await expect(canvas.getAllByRole('button', { name: /^今天，/ })).toHaveLength(1);
    // node was measured less than an hour ago, so it was left alone.
    await userEvent.click(canvas.getByRole('button', { name: /^node/ }));
    await expect(canvas.getByText('今天 11:35 算的')).toBeVisible();
  },
};

export const Failed: Story = {
  name: '重新计算失败：上次的结果还在，写明原因，可以再点',
  parameters: holding([node(real), atlas(real, { error: 'timeout' })], {
    storageNext: { dev_atlas: { error: 'timeout' } },
  }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('刚才没有重新算成：Atlas 在 2 分钟内没有回答。下面还是今天 11:40 的结果。');
    await expect(canvas.getByRole('button', { name: '重新计算' })).toBeEnabled();
  },
};

export const Offline: Story = {
  tags: ['!test'],
  name: '设备离线：显示上次的结果，没有按钮',
  parameters: holding([node(real, { online: false }), atlas(real)]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const tab = await canvas.findByRole('button', { name: /^node/ });
    await expect(tab).toHaveTextContent('122 MB · 离线');
    await userEvent.click(tab);
    await canvas.findByText('node 离线，下面是今天 11:35 的结果。连上以后才能重新计算。');
    await expect(canvas.queryByRole('button', { name: '重新计算' })).toBeNull();
  },
};

export const Never: Story = {
  tags: ['!test'],
  name: '设备离线，从没算过',
  parameters: holding([node(real, { online: false, result: null, history: [] }), atlas(real)]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /^node/ }));
    await canvas.findByRole('heading', { name: '还没有 node 的数据' });
  },
};

export const Partly: Story = {
  tags: ['!test'],
  name: '有一类没有算出来：自动展开写原因，合计写「至少」，今天不画进图',
  parameters: holding([node(real), worktreesLost(real)]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(within(await region(canvas, '总览')).getByText('至少 9.4 GB')).toBeVisible();
    await expect(canvas.getByText('worktree 没有算出来，没有加进来。', { exact: false })).toBeVisible();
    await expect(canvas.getByText(/读取 ~\/\.vibench\/worktrees 超过 60 秒，停下了/)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: '今天，结果不完整' }));
    await expect(canvas.getByText(/^今天的结果不完整，没有画进来/)).toBeVisible();
  },
};

export const NoSessions: Story = {
  name: '这台设备上还没有会话（手机）',
  parameters: holding([node(real, { local: true })]),
  globals: phone,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('这台设备上还没有 Vibench 启动的会话。');
    await expect(canvas.getByText('还没有 Coordinator 或 Issue 在这台设备上留下会话和文件。')).toBeVisible();
    fits();
  },
};

export const FirstDay: Story = {
  tags: ['!test'],
  name: '第一天：只有一根柱子',
  parameters: holding([atlas(real, { history: atlas(real).history.slice(-1) })]),
  play: async ({ canvasElement }) => {
    const growth = within(await region(within(canvasElement), '最近 7 天'));
    await expect(growth.getByText(/^目前只有今天的记录/)).toBeVisible();
    await expect(growth.queryByRole('columnheader', { name: /^比/ })).toBeNull();
  },
};

export const MissingDay: Story = {
  name: '7 天里缺一天：空着写「没有记录」，后一天和前一个有记录的日子比',
  parameters: holding([node(real), atlas(real, { history: atlas(real).history.filter((_, i) => i !== 3) })]),
  play: async ({ canvasElement }) => {
    const growth = within(await region(within(canvasElement), '最近 7 天'));
    const days = growth.getAllByRole('button');
    await expect(days).toHaveLength(7);
    await expect(days[3]).toHaveAccessibleName(/没有记录$/);
    await userEvent.click(days[3]!);
    await expect(growth.getByText(/没有记录，这台设备那天没有算过。$/)).toBeVisible();
    await userEvent.click(days[4]!);
    const before = days[2]!.getAttribute('aria-label')!.split('，')[0];
    await expect(growth.getByRole('columnheader', { name: `比 ${before}` })).toBeVisible();
    await userEvent.click(growth.getByRole('button', { name: '看整段的变化' }));
    await expect(growth.getByRole('columnheader', { name: '今天' })).toBeVisible();
  },
};
