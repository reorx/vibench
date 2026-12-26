import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { busyDevice, DEVICE } from '@/storybook/scenes/device-processes.ts';
import { DevicePage } from './DevicePage.tsx';

const meta = {
  title: '页面/设备',
  id: 'page-device',
  component: DevicePage,
  parameters: { url: paths.device(DEVICE), world: busyDevice() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof DevicePage>;

export default meta;
type Story = StoryObj<typeof meta>;

const COMMAND = /^bun test --isolate/;

export const Processes: Story = {
  name: '进程：最占 CPU 的 Worker 在最前，写着它在跑的命令',
  play: async ({ canvasElement }) => {
    const list = within(await within(canvasElement).findByRole('list', { name: 'Agent 进程' }));
    const rows = list.getAllByRole('listitem').map((row) => row.textContent!);
    const order = ['search-index', 'search-ui', '全文搜索Coordinator', 'docs', '#86'];
    await expect(rows.map((text, at) => text.includes(order[at]!))).toEqual(order.map(() => true));
    await expect(list.getByText(COMMAND)).toHaveAttribute(
      'title',
      expect.stringContaining('search-query.property.test.ts'),
    );
    // The scene's times are from when the stories were loaded: minutes ago by the time a whole run gets here.
    await expect(rows[0]).toMatch(/· \d+ 分钟/);
    // Idle ones have no command line; only an Issue's session can be released.
    await expect(rows[2]).not.toContain('bun');
    await expect(list.queryByRole('button', { name: '释放' })).toBeNull();
  },
};

export const Phone: Story = {
  name: '进程，手机：命令截成一行，时间还在',
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const command = await within(canvasElement).findByText(COMMAND);
    await expect(command.scrollWidth).toBeGreaterThan(command.clientWidth);
    await expect(within(command.parentElement!).getByText(/\d+ 分钟/)).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};
