import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { demoEnd } from '@/storybook/coordinator/work-demo.ts';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import { ago } from '@/storybook/fixtures.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { HOUR, managed } from '@/storybook/scenes/project-management.ts';
import { ProjectManagementPage } from './ProjectManagementPage.tsx';
// OldLink opens it: read with this file, or its first compilation counts as the page being slow.
import '@/pages/CoordinatorPage.tsx';

const holding = (url: string, world = managed()) => ({ url, world: atNoon(world) });

const meta = {
  title: '页面/Project 管理',
  id: 'page-project-management',
  component: ProjectManagementPage,
  parameters: holding(paths.projects()),
  beforeEach: noonClock,
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof ProjectManagementPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const phone = { viewport: { value: 'phone', isRotated: false } };
const body = () => within(document.body);
const where = () => storyRouter.current!.state.location;
const fits = () => expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
const settingsOf = (name: string) => body().findByRole('dialog', { name });

export const List: Story = {
  name: '列表：每个 Project 的情况，按名字或路径找',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('5 个 Project');
    const row = (await canvas.findByRole('link', { name: /^vibench/ })).closest<HTMLElement>('[role=row]')!;
    await expect(within(row).getByText('Atlas · ~/Code/vibench · main')).toBeVisible();
    await expect(canvas.getByRole('link', { name: /^recipe-box/ })).toHaveTextContent('找不到文件夹 · Atlas');
    await expect(canvas.getByRole('link', { name: /^周报/ })).toHaveTextContent('不是 git 仓库');
    await expect(canvas.getByRole('link', { name: /^mobile-app/ })).toHaveTextContent('Orbit（离线）');
    fits();
    const find = canvas.getByRole('searchbox', { name: '按名字或路径找 Project' });
    await userEvent.type(find, 'documents');
    await waitFor(() => expect(canvas.queryByRole('link', { name: /^vibench/ })).toBeNull());
    await expect(canvas.getByRole('link', { name: /^周报/ })).toBeVisible();
    await userEvent.type(find, 'x');
    await canvas.findByText('没有对得上的 Project。');
    await userEvent.clear(find);
    await canvas.findByRole('link', { name: /^vibench/ });
  },
};

export const Rename: Story = {
  name: '设置：从列表打开，改名，关上回到列表',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('link', { name: /^notes-site/ }));
    const settings = within(await settingsOf('notes-site'));
    const name = await settings.findByRole('textbox', { name: '名字' });
    await expect(settings.queryByRole('button', { name: '保存' })).toBeNull();
    await userEvent.clear(name);
    await expect(settings.queryByRole('button', { name: '保存' })).toBeNull();
    await userEvent.type(name, '我的笔记');
    await userEvent.click(settings.getByRole('button', { name: '保存' }));
    await settingsOf('我的笔记');
    await waitFor(() => expect(settings.queryByRole('button', { name: '保存' })).toBeNull());
    await userEvent.click(settings.getByRole('button', { name: '关上设置' }));
    await waitFor(() => expect(where().pathname).toBe(paths.projects()));
    await canvas.findByRole('link', { name: /^我的笔记/ });
  },
};

export const MoveFolder: Story = {
  name: '换文件夹：有进行中的 Coordinator 时不能换；已经是别的 Project 的不能选',
  parameters: holding(paths.projectSettings('p-vibench')),
  play: async ({ canvasElement }) => {
    const busy = within(await settingsOf('vibench'));
    await expect(await busy.findByRole('button', { name: '换文件夹…' })).toBeDisabled();
    await expect(busy.getByText('2 个进行中的 Coordinator 在用它，都结束了才能换。')).toBeVisible();
    await userEvent.click(busy.getByRole('button', { name: '关上设置' }));
    await userEvent.click(await within(canvasElement).findByRole('link', { name: /^notes-site/ }));
    const settings = within(await settingsOf('notes-site'));
    await userEvent.click(await settings.findByRole('button', { name: '换文件夹…' }));
    const picker = within(await body().findByRole('dialog', { name: '「notes-site」现在在哪个文件夹' }));
    await picker.findByText('选它现在所在的文件夹。');
    await expect(picker.queryByRole('button', { name: '最近用过' })).toBeNull();
    await userEvent.click(await picker.findByRole('option', { name: /^vibench/ }));
    await picker.findByText('已经是另一个 Project「vibench」的文件夹了。');
    await userEvent.click(await picker.findByRole('option', { name: 'landing-page' }));
    await picker.findByText('git 仓库，main 分支。');
    await userEvent.click(picker.getByRole('button', { name: '换成这个文件夹' }));
    await settings.findByText('~/Code/landing-page');
  },
};

export const MissingFolder: Story = {
  name: '设置：找不到文件夹，重新选一次',
  parameters: holding(paths.projectSettings('p-recipes')),
  play: async () => {
    const settings = within(await settingsOf('recipe-box'));
    await expect(await settings.findByText(/^Atlas 上找不到这个文件夹/)).toBeVisible();
    await userEvent.click(settings.getByRole('button', { name: '重新选…' }));
    const picker = within(await body().findByRole('dialog', { name: '「recipe-box」现在在哪个文件夹' }));
    await userEvent.click(await picker.findByRole('option', { name: 'photo-tools' }));
    await picker.findByText('git 仓库，dev 分支。');
    await userEvent.click(await picker.findByRole('button', { name: '换成这个文件夹' }));
    await settings.findByText('~/Code/photo-tools');
    await expect(settings.queryByText(/找不到这个文件夹/)).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(where().pathname).toBe(paths.projects()));
  },
};

export const DeleteAndRestore: Story = {
  name: '删除：说清楚会停下什么，中途变了要再点一次，然后恢复',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: '「vibench」的操作' }));
    await userEvent.click(await body().findByRole('menuitem', { name: '删除…' }));
    const ask = within(await body().findByRole('alertdialog', { name: '删除「vibench」？' }));
    await ask.findByText(/^2 个进行中的 Coordinator 会被结束/);
    await expect(ask.getByText('电脑上的文件夹不动。')).toBeVisible();

    // One of them ends elsewhere while the question is open.
    const going = server.world.coordinators!.find((each) => each.id === 'c-search')!;
    going.script = 'none';
    going.demo = demoEnd(going.demo);
    await userEvent.click(ask.getByRole('button', { name: '结束 2 个 Coordinator 并删除' }));
    await expect(await ask.findByRole('alert')).toHaveTextContent('没有删除：进行中的内容刚刚变了');
    await userEvent.click(ask.getByRole('button', { name: '结束 1 个 Coordinator 并删除' }));

    await waitFor(() => expect(canvas.queryByRole('link', { name: /^vibench/ })).toBeNull());
    await canvas.findByText('4 个 Project');
    await userEvent.click(await canvas.findByRole('button', { name: '恢复「vibench」' }));
    await canvas.findByRole('link', { name: /^vibench/ });
    await expect(canvas.queryByRole('button', { name: '恢复「vibench」' })).toBeNull();
    await expect(canvas.getByRole('button', { name: '恢复「old-blog」' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: '恢复「trip-2025」' })).toBeNull();
    await expect(canvas.getByText('旧 MacBook 已经移除，重新接入以后才能恢复。')).toBeVisible();
  },
};

export const Phone: Story = {
  name: '手机：设置是单独一页，删除后回到列表',
  globals: phone,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = await canvas.findByRole('link', { name: /^vibench/ });
    await expect(row).toHaveTextContent('个 Coordinator');
    fits();
    await userEvent.click(row);
    await canvas.findByRole('heading', { level: 1, name: 'vibench' });
    await expect(canvas.queryByRole('link', { name: /^notes-site/ })).toBeNull();
    fits();
    await userEvent.click(await canvas.findByRole('button', { name: '删除 Project…' }));
    const ask = within(await body().findByRole('alertdialog'));
    await userEvent.click(await ask.findByRole('button', { name: /并删除$/ }));
    await canvas.findByRole('heading', { level: 1, name: 'Project 管理' });
    await expect(await canvas.findByRole('button', { name: '恢复「vibench」' })).toBeVisible();
  },
};

export const OldLink: Story = {
  name: '删除以后打开以前的 Coordinator：只能看，带去恢复的链接',
  parameters: (() => {
    const world = managed();
    world.projects.find((each) => each.id === 'p-vibench')!.deletedAt = ago(HOUR);
    const ended = world.coordinators!.find((each) => each.id === 'c-search')!;
    ended.script = 'none';
    ended.demo = demoEnd(ended.demo);
    return holding(paths.coordinator('c-search'), world);
  })(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const notice = await canvas.findByText(/^这个 Project 已经删除/);
    await expect(canvas.queryByRole('button', { name: 'Reopen' })).toBeNull();
    await expect(within(notice).getByRole('link', { name: '去恢复' })).toHaveAttribute(
      'href',
      paths.projects({ deleted: 'p-vibench' }),
    );
  },
};

export const ToRestore: Story = {
  name: '从旧链接来恢复：已删除的展开着，标出那一个',
  parameters: holding(paths.projects({ deleted: 'p-blog' })),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: '恢复「old-blog」' }));
    await canvas.findByRole('link', { name: /^old-blog/ });
    await expect(canvas.queryByRole('button', { name: '恢复「old-blog」' })).toBeNull();
  },
};
