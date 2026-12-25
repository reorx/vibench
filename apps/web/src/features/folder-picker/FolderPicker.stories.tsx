import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { ProjectManagementPage } from '@/features/projects/ProjectManagementPage.tsx';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import { type DemoDisk, demoDisk } from '@/storybook/fake-server/folders.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { managed } from '@/storybook/scenes/project-management.ts';

// 选文件夹，照 kb/plans/2026-12-25-project-management/mockups/project-management.html。从 Project 管理打开。

const adding = (parts: Partial<DemoDisk> = {}, others: Record<string, DemoDisk> = {}) => {
  const world = managed();
  const devices = world.devices.map((device) => (others[device.id] ? { ...device, online: true } : device));
  return {
    url: `${paths.projects()}?add=1`,
    world: atNoon({ ...world, devices, disks: { dev_local: demoDisk(parts), ...others } }),
  };
};

const meta = {
  title: '页面/选文件夹',
  id: 'page-folder-picker',
  component: ProjectManagementPage,
  parameters: adding(),
  beforeEach: [
    noonClock,
    () => {
      localStorage.removeItem('vibench.add-project.device');
    },
  ],
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<typeof ProjectManagementPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const opened = async () => within(await body().findByRole('dialog', { name: /^添加 Project/ }));
type Picker = Awaited<ReturnType<typeof opened>>;
const field = (picker: Picker) => picker.getByRole('textbox', { name: '筛选，或粘贴路径' });
const row = (picker: Picker, column: string, name: string | RegExp) =>
  picker.findByRole('listbox', { name: column }).then((list) => within(list).findByRole('option', { name }));
const place = (picker: Picker, name: string) =>
  userEvent.click(within(picker.getByRole('navigation', { name: '位置' })).getByRole('button', { name }));
const button = (picker: Picker, name: string) => picker.findByRole('button', { name });
const paste = async (picker: Picker, text: string) => {
  await userEvent.clear(field(picker));
  await userEvent.click(field(picker));
  await userEvent.paste(text);
};

export const Recent: Story = {
  name: '最近用过：点一下就看得到会怎样，回车添加，新的一行在列表里',
  play: async ({ canvasElement }) => {
    const picker = await opened();
    await waitFor(() => expect(field(picker)).toHaveFocus());
    await picker.findByText('点一个文件夹。代码仓库或普通文件夹都行。');
    await expect(await button(picker, '添加')).toBeDisabled();
    await expect(picker.queryByRole('option', { name: /^周报/ })).toBeNull();
    await userEvent.click(await row(picker, '最近用过的文件夹', /^photo-tools.*Claude Code$/));
    await picker.findByText('git 仓库，dev 分支。');
    await userEvent.keyboard('{ArrowUp}');
    await picker.findByText('git 仓库，main 分支。');
    await userEvent.keyboard('{Enter}');
    await within(canvasElement).findByRole('link', { name: /^landing-page/ });
    await expect(body().queryByRole('dialog')).toBeNull();
    expect(server.receivedProjects).toEqual([{ path: '/Users/you/Code/landing-page', deviceId: 'dev_local' }]);
  },
};

export const Columns: Story = {
  name: '分栏：一层层点开，已添加的打开它，筛选，新建文件夹',
  play: async () => {
    const picker = await opened();
    await button(picker, '最近用过');
    await place(picker, '个人');
    await userEvent.click(await row(picker, '个人', 'Code'));
    await userEvent.click(await row(picker, 'Code', /^notes-site/));
    await picker.findByText('已经添加过了，叫「notes-site」。');
    await button(picker, '打开它');
    await userEvent.click(await row(picker, 'Code', 'playground'));
    await picker.findByText(/^不是 git 仓库：可以开 Coordinator/);
    await userEvent.type(field(picker), 'WEEK');
    await waitFor(() => expect(picker.queryByRole('option', { name: 'sketches' })).toBeNull());
    await row(picker, 'playground', 'week-3');
    await userEvent.clear(field(picker));
    await row(picker, 'playground', 'sketches');

    await userEvent.click(await button(picker, '新建文件夹'));
    await userEvent.type(await picker.findByRole('textbox', { name: '新文件夹的名字' }), 'sketches{Enter}');
    await expect(await picker.findByRole('alert')).toHaveTextContent('已经有一个同名的');
    await userEvent.type(picker.getByRole('textbox', { name: '新文件夹的名字' }), '-2{Enter}');
    await expect(await row(picker, 'playground', 'sketches-2')).toHaveAttribute('aria-selected', 'true');
    await picker.findByText('~/Code/playground/sketches-2');

    await userEvent.click(await row(picker, 'Code', /^notes-site/));
    await userEvent.click(await button(picker, '打开它'));
    await body().findByRole('dialog', { name: 'notes-site' });
    expect(storyRouter.current!.state.location.pathname).toBe(paths.projectSettings('p-notes'));
  },
};

export const Paste: Story = {
  name: '粘贴路径：仓库里面的、没有的、太大的、删除过的',
  play: async ({ canvasElement }) => {
    const picker = await opened();
    await button(picker, '最近用过');
    await paste(picker, '~/Code/photo-tools/src');
    await picker.findByText('src 在这个 git 仓库里，会添加整个仓库。');
    await expect(picker.getByText('~/Code/photo-tools')).toBeVisible();
    await expect(await row(picker, 'Code', 'photo-tools')).toHaveAttribute('aria-selected', 'true');
    await paste(picker, '/Users/you/nowhere');
    await picker.findByText('Atlas 上没有这个文件夹：/Users/you/nowhere');
    await expect(await button(picker, '添加')).toBeDisabled();
    await paste(picker, '~');
    await picker.findByText(/^范围太大/);
    await expect(await button(picker, '添加')).toBeDisabled();
    await paste(picker, '~/Code/old-blog');
    await picker.findByText('以前删除过。加回来，原来的 1 个 Issue 都在。');
    await userEvent.click(await button(picker, '加回来'));
    await within(canvasElement).findByRole('link', { name: /^old-blog/ });
    await waitFor(() => expect(body().queryByRole('dialog')).toBeNull());
  },
};

export const OtherDevice: Story = {
  name: '换一台设备：左边和中间都是那台上的，下次先给它',
  parameters: adding({ here: true }, {
    dev_orbit: demoDisk({
      home: '/Users/lab',
      root: { Users: { in: { lab: { in: { Developer: { in: { 'render-farm': { git: 'main' } } } } } } } },
      recent: [],
    }),
  }),
  play: async () => {
    const picker = await opened();
    const device = await picker.findByRole('combobox', { name: '设备' });
    await waitFor(() => expect(device).toHaveDisplayValue('Atlas（这台 Mac）'));
    await userEvent.click(await row(picker, '最近用过的文件夹', /^photo-tools/));
    await userEvent.selectOptions(device, 'Orbit');
    await userEvent.click(await row(picker, '个人', 'Developer'));
    await expect(picker.queryByRole('button', { name: '最近用过' })).toBeNull();
    await expect(picker.queryByRole('button', { name: '系统选择器' })).toBeNull();
    await userEvent.click(await row(picker, 'Developer', 'render-farm'));
    await picker.findByText('git 仓库，main 分支。');
    await userEvent.click(await button(picker, '添加'));
    await waitFor(() => expect(body().queryByRole('dialog')).toBeNull());
    expect(server.receivedProjects).toEqual([{ path: '/Users/lab/Developer/render-farm', deviceId: 'dev_orbit' }]);
    expect(localStorage.getItem('vibench.add-project.device')).toBe('dev_orbit');
  },
};

export const SystemPicker: Story = {
  name: '系统选择器：选好以后已经选中，回车就添加；不用了就回来',
  parameters: adding({ here: true }),
  play: async ({ canvasElement }) => {
    const picker = await opened();
    await userEvent.click(await button(picker, '系统选择器'));
    await picker.findByText('系统选择器已经打开。');
    await userEvent.click(await button(picker, '不用了，在这里选'));
    await row(picker, '最近用过的文件夹', /^landing-page/);
    await userEvent.click(await button(picker, '系统选择器'));
    await picker.findByText('系统选择器已经打开。');
    server.world.disks!.dev_local!.chosen = '/Volumes/Backup/归档';
    await picker.findByText('/Volumes/Backup/归档', undefined, { timeout: 4000 });
    await picker.findByText(/^不是 git 仓库/);
    await waitFor(async () => expect(await button(picker, '添加')).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await within(canvasElement).findByRole('link', { name: /^归档/ });
  },
};

export const AskingMac: Story = {
  name: '那台 Mac 在弹框问能不能读「文稿」：允许以后自己接着显示',
  parameters: adding({ asks: ['/Users/you/Documents'] }),
  play: async () => {
    const picker = await opened();
    await button(picker, '最近用过');
    await place(picker, '文稿');
    await picker.findByText('Atlas 正在弹框问：要不要让 Vibench 读「文稿」。');
    await expect(await button(picker, '添加')).toBeDisabled();
    server.world.disks!.dev_local!.asks = [];
    await expect(await picker.findByRole('option', { name: /^周报/ }, { timeout: 6000 })).toHaveTextContent('已添加');
  },
};

export const Phone: Story = {
  name: '手机：一次一列，第一行回上一级',
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const picker = await opened();
    await button(picker, '最近用过');
    await place(picker, '个人');
    await userEvent.click(await row(picker, '个人', 'Code'));
    await row(picker, 'Code', 'playground');
    await expect(picker.queryByRole('listbox', { name: '个人' })).toBeNull();
    await userEvent.click(within(await picker.findByRole('listbox', { name: 'Code' })).getByRole('button', { name: '个人' }));
    await row(picker, '个人', '文稿');
    await userEvent.click(await row(picker, '个人', 'Code'));
    await userEvent.click(await row(picker, 'Code', 'landing-page'));
    await picker.findByText('git 仓库，main 分支。');
    await expect(picker.queryByRole('button', { name: '新建文件夹' })).toBeNull();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    await userEvent.click(await button(picker, '添加'));
    await within(canvasElement).findByRole('link', { name: /^landing-page/ });
  },
};
