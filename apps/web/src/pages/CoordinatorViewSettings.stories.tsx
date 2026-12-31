import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { itemsOf } from '@/storybook/coordinator/build.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

const meta = {
  title: 'Coordinator/界面设置',
  id: 'coordinator-view-settings',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator('c-search'), world: coordinatorWorld(), rails: ['workers'] },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;
const session = 'as_search-api';
const thought = '接口草案在 docs/search-api.md，开始写查询。';
const button = (name: string | RegExp) => within(document.body).findByRole('button', { name });
const checkbox = (name: string) => within(document.body).findByRole('checkbox', { name });
async function workingRow() {
  const workers = await within(document.body).findByRole('complementary', { name: 'Workers' });
  return within(await within(workers).findByRole('button', { name: /search-api.*execute/ }));
}

export const Debug: Story = {
  name: 'Debug 默认关闭，独立开启并同步其他标签页的关闭',
  play: async () => {
    await userEvent.click(await button('界面设置'));
    const debug = await checkbox('Debug 模式');
    expect(debug).not.toBeChecked();
    await userEvent.click(debug);
    expect(await checkbox('显示调用细节')).toBeChecked();
    expect(debug).toBeChecked();
    localStorage.removeItem('vibench.coordinator.view.v1');
    window.dispatchEvent(new StorageEvent('storage', { key: 'vibench.coordinator.view.v1' }));
    await waitFor(() => expect(debug).not.toBeChecked());
  },
};
export const Work: Story = { tags: ['!test'], name: '自己走一遍 · 从左栏底部打开设置' };

export const Toggles: Story = {
  name: '默认只看思考，双开、只看工具和全关，关闭思考就退订',
  play: async () => {
    const row = await workingRow();
    await row.findByText(thought);
    expect(row.queryByText('Edit')).toBeNull();
    await userEvent.click(await button('界面设置'));
    await userEvent.click(await checkbox('显示工具调用'));
    expect(row.getByText('Edit')).toBeVisible();
    expect(row.getByText(thought)).toBeVisible();
    await userEvent.click(await checkbox('显示思考'));
    await waitFor(() => expect(server.subscribed(session)).toBe(false));
    expect(row.queryByText(thought)).toBeNull();
    expect(row.getByText('Edit')).toBeVisible();
    await userEvent.click(await checkbox('显示工具调用'));
    await userEvent.keyboard('{Escape}');
    expect(row.queryByText('Edit')).toBeNull();
    expect(row.queryByText(thought)).toBeNull();
    await userEvent.click(await button('界面设置'));
    expect(await checkbox('显示思考')).not.toBeChecked();
    expect(await checkbox('显示工具调用')).not.toBeChecked();
  },
};

export const Phone: Story = {
  name: '手机从全局打开，返回先关设置，列表可见才读过程文字',
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async () => {
    await userEvent.click(await button('查看全局'));
    await userEvent.click(await button('界面设置'));
    await userEvent.click(await checkbox('显示工具调用'));
    await storyRouter.current!.navigate(-1);
    await userEvent.click(await button('关闭全局'));
    expect(server.subscribed(session)).toBe(false);
    await userEvent.click(await button(/另有 .* 个|全部 Worker/));
    const row = await workingRow();
    await row.findByText(thought);
    expect(row.getByText('Edit')).toBeVisible();
  },
};

export const LongTurn: Story = {
  name: '最新文字在前一页，推送来了就更新，回合结束不再显示',
  parameters: {
    world: (() => {
      const world = coordinatorWorld();
      const items = world.coordinators!.find((each) => each.id === 'c-search')!.demo.sessions[session]!;
      const build = itemsOf(session, items.at(-1)!.id);
      for (let n = 0; n < 55; n++) items.push(build.step(items.at(-1)!.createdAt, 'Read', 'test.ts'));
      return world;
    })(),
  },
  play: async () => {
    const row = await workingRow();
    await row.findByText(thought);
    const update = (end: boolean) =>
      playCoordinator(server, 'c-search', (demo) => {
        const items = demo.sessions[session]!;
        const { id, createdAt } = items.at(-1)!;
        const build = itemsOf(session, id);
        const next = end ? build.end(createdAt) : build.text(createdAt, '开始测试。');
        return { ...demo, sessions: { ...demo.sessions, [session]: [...items, next] } };
      });
    update(false);
    await row.findByText('开始测试。');
    update(true);
    await waitFor(() => expect(row.queryByText('开始测试。')).toBeNull());
    expect(row.queryByText(thought)).toBeNull();
  },
};
