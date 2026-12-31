import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths, v1 } from '@/app/paths.ts';
import { homeOverview } from '@/storybook/scenes.ts';
import { HomePage } from './HomePage.tsx';

// 首页: what waits on the user (轮到你), what is at work (工作中), the projects and the devices (kb/docs/web/home-and-projects.md).
// Each story only checks that the page opens with its main content.

const meta = {
  title: '页面/首页',
  id: 'page-home',
  component: HomePage,
  parameters: { url: v1.home(), world: homeOverview() },
} satisfies Meta<typeof HomePage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Phone: Story = {
  name: '手机：有轮到你的 Issue 和工作中的 Issue',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const waiting = await canvas.findByRole('region', { name: '轮到你' });
    await expect(await within(waiting).findByRole('link', { name: /看板视图/ })).toBeVisible();
    await expect(await canvas.findByRole('region', { name: '工作中' })).toBeVisible();
    await expect(
      within(canvas.getByRole('navigation', { name: '位置' })).getByRole('heading', { level: 1 }),
    ).toHaveTextContent(/^旧版首页$/);
    await expect(canvas.queryByRole('link', { name: /Coordinator/ })).toBeNull();
    await userEvent.click(canvas.getAllByRole('button', { name: '导航与账号' })[0]!);
    const sheet = within(await within(document.body).findByRole('dialog', { name: '导航与账号' }));
    const prompts = await sheet.findByRole('link', { name: /提示词/ });
    // The sheet slides in: visible once it has.
    await waitFor(() => expect(prompts).toBeVisible());
    await expect(sheet.queryByText('旧版首页')).toBeNull();
    await expect(sheet.queryByText('新版首页')).toBeNull();
    await expect(canvas.queryByText('新版首页')).toBeNull();
  },
};

export const DesktopOldHome: Story = {
  parameters: { url: paths.deck() },
  name: '桌面从菜单切换到 Signal Box，进入 Issue 后回到旧版首页，再从菜单切回 Coordinator',
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: '首页' });
    // By keyboard: Enter on the menu button, the arrow keys down to the item, Enter on it.
    const deckMenu = canvas.getByRole('button', { name: '导航与账号' });
    deckMenu.focus();
    await userEvent.keyboard('{Enter}');
    const item = await within(document.body).findByRole('menuitem', { name: /Signal Box/ });
    await expect(item).toHaveAttribute('href', v1.home());
    for (let step = 0; step < 20 && document.activeElement !== item; step++) await userEvent.keyboard('{ArrowDown}');
    await expect(item).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(await canvas.findByRole('region', { name: '轮到你' })).toBeVisible();
    const quota = await canvas.findByRole('region', { name: '设备与额度' });
    await expect(quota).toBeVisible();
    // What is left, not what was used: 92% used is 8% left.
    await expect(within(quota).getAllByRole('meter', { name: '5 小时剩余' })[0]).toHaveAttribute('aria-valuenow', '8');
    await expect(quota).toHaveTextContent('快用完');
    await expect(
      within(canvas.getByRole('navigation', { name: '位置' })).getByRole('heading', { level: 1 }),
    ).toHaveTextContent(/^旧版首页$/);
    // The page of the old pages' 首页: pressed in here, and gone back to from an issue.
    await expect(canvas.getByRole('link', { name: '回到首页' })).toHaveAttribute('aria-current', 'page');
    const waiting = within(canvas.getByRole('region', { name: '轮到你' }));
    await userEvent.click(
      waiting.getAllByRole('link').find((link) => link.getAttribute('href')?.startsWith('/v1/issues/'))!,
    );
    await canvas.findByRole('region', { name: 'Issue 的会话' }, { timeout: 4000 });
    await expect(canvas.queryByRole('link', { name: '新版首页' })).toBeNull();
    // The old pages' menu goes to the Deck; 旧版首页 is the 首页 beside it.
    await userEvent.click(canvas.getByRole('button', { name: '导航与账号' }));
    const deck = await within(document.body).findByRole('menuitem', { name: /Coordinator.*新版/ });
    await expect(deck).toHaveAttribute('href', paths.deck());
    await expect(within(document.body).queryByRole('menuitem', { name: '旧版首页' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    // The page is aria-hidden until the menu has closed.
    await userEvent.click(await canvas.findByRole('link', { name: '回到首页' }));
    await expect(await canvas.findByRole('region', { name: '设备与额度' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: '导航与账号' }));
    await userEvent.click(await within(document.body).findByRole('menuitem', { name: /Coordinator.*新版/ }));
    await expect(await canvas.findByRole('heading', { name: '首页' })).toBeVisible();
  },
};
