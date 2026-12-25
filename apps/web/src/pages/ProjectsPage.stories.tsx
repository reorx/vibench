import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { v1 } from '@/app/paths.ts';
import { storyRouter } from '@/storybook/route.ts';
import { world } from '@/storybook/fixtures.ts';
import { ProjectsPage } from './ProjectsPage.tsx';

const meta = {
  title: '页面/项目',
  id: 'page-projects',
  component: ProjectsPage,
  parameters: { url: v1.projects() },
} satisfies Meta<typeof ProjectsPage>;
export default meta;

export const Add: StoryObj<typeof meta> = {
  name: '添加项目：和新版同一个窗口，添加后打开它',
  parameters: { world: world({ projects: [] }) },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: '添加项目' }));
    const picker = within(await within(document.body).findByRole('dialog', { name: /^添加 Project/ }));
    await userEvent.click(await picker.findByRole('option', { name: /^周报/ }));
    await picker.findByText(/^不是 git 仓库：可以开 Coordinator/);
    await userEvent.click(await picker.findByRole('button', { name: '添加' }));
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toMatch(/^\/v1\/projects\/prj_/));
  },
};
