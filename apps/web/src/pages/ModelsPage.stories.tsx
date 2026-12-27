import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import { endHeldUpdates } from '@/storybook/fake-server/agent-versions.ts';
import { server } from '@/storybook/runtime.ts';
import { modelsWorld, piModelsWorld, troubledModelsWorld } from '@/storybook/scenes/models.ts';
import { ModelsPage } from './ModelsPage.tsx';

const meta = {
  title: '页面/模型',
  id: 'page-models',
  component: ModelsPage,
  beforeEach: noonClock,
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof ModelsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const agent = async (canvas: ReturnType<typeof within>, name: string) =>
  within(await canvas.findByRole('region', { name }));

export const Refresh: Story = {
  name: '从菜单进来，刷新出新的模型，再看离线的设备',
  // Each story's own: Storybook would merge a world of the meta into them.
  parameters: { url: paths.deck(), world: atNoon(modelsWorld()) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: '导航与账号' }));
    await userEvent.click(await canvas.findByRole('menuitem', { name: '模型' }));
    await canvas.findByRole('heading', { level: 1, name: '模型' });

    const claude = await agent(canvas, 'Claude Code');
    // The world is as old as the run of the stories is long.
    await claude.findByText(/^上次检查：\d+ 分钟前$/);
    await expect(claude.getByText('2.1.320')).toBeVisible();
    await expect(claude.getByText('Key sk-ant-…7Qa2 · 和订阅的模型目录相同')).toBeVisible();
    await expect(claude.queryByText('claude-opus-5-6')).toBeNull();
    const missing = await agent(canvas, 'Antigravity');
    await expect(missing.getByText('没安装')).toBeVisible();
    const codex = await agent(canvas, 'Codex');
    await expect(await codex.findByText('· 随 ChatGPT 应用更新，不能在这里更新')).toBeVisible();
    await expect(codex.getAllByRole('button')).toEqual([
      codex.getByRole('button', { name: '刷新 Codex 的模型目录' }),
    ]);

    await userEvent.click(claude.getByRole('button', { name: '刷新 Claude Code 的模型目录' }));
    await claude.findByText('刚刚刷新 · 模型目录有变化');
    await expect(claude.getByText('新增 Opus 5.6、Sonnet 5.6。之后按别名开的会话会用新模型。')).toBeVisible();
    await expect(claude.getAllByText('这次新增')).toHaveLength(2);
    await expect(claude.getByText('2.1.354')).toBeVisible();
    await expect(claude.getByText('· 已是最新')).toBeVisible();

    await userEvent.click(canvas.getByRole('button', { name: /^Orbit/ }));
    await canvas.findByText('Orbit 2 天前离线，下面是它最后一次检查的结果。连上以后才能刷新、检查新版本。');
    const old = await agent(canvas, 'Claude Code');
    await expect(old.getByText('旧结果')).toBeVisible();
    await expect(old.getByRole('button', { name: '刷新 Claude Code 的模型目录' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    // Looking at another device kept what the refresh found.
    await userEvent.click(canvas.getByRole('button', { name: /^Atlas/ }));
    await expect(await canvas.findByText('刚刚刷新 · 模型目录有变化')).toBeVisible();
  },
};

export const Update: Story = {
  name: '更新 Claude Code：先确认，离开再回来仍在更新，完成后列出新的模型',
  parameters: { url: paths.models(), world: atNoon(modelsWorld({ agentUpdateMs: 'held' })) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    const claude = await agent(canvas, 'Claude Code');
    await claude.findByText('· 有新版本 2.1.354');
    await userEvent.click(claude.getByRole('button', { name: 'Claude Code：更新到 2.1.354' }));
    const dialog = within(await page.findByRole('dialog', { name: '把 Claude Code 更新到 2.1.354？' }));
    await expect(dialog.getByText('4 条 Claude Code 会话')).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: '更新到 2.1.354' }));
    await claude.findByText(/^· 正在更新到 2\.1\.354 · 已经 \d+ 秒$/);
    await expect(page.queryByRole('dialog')).toBeNull();

    await userEvent.click(canvas.getByRole('link', { name: '回到首页' }));
    await userEvent.click(await canvas.findByRole('button', { name: '导航与账号' }));
    await userEvent.click(await canvas.findByRole('menuitem', { name: '模型' }));
    const again = await agent(canvas, 'Claude Code');
    await again.findByText(/^· 正在更新到 2\.1\.354/);
    await expect(again.getByRole('button', { name: '刷新 Claude Code 的模型目录' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    endHeldUpdates(server);
    await again.findByText('刚刚更新到 2.1.354，并刷新了模型目录 · 模型目录有变化', undefined, { timeout: 10_000 });
    await expect(again.getByText('· 已是最新')).toBeVisible();
    await expect(again.getAllByText('这次新增')).toHaveLength(2);
  },
};

export const Pi: Story = {
  name: 'Pi：两家供应商各一段，可以收起；没装的设备和没登录的设备各说怎么办',
  parameters: { url: paths.models(), world: atNoon(piModelsWorld()) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const pi = await agent(canvas, 'Pi');
    await expect(await pi.findByText('· 有新版本 0.81.0')).toBeVisible();
    await expect(pi.getByText('anthropic, openai')).toBeVisible();
    const openai = within(pi.getByRole('region', { name: 'openai' }));
    await expect(within(pi.getByRole('region', { name: 'anthropic' })).getByText('anthropic/claude-opus-5-6')).toBeVisible();
    await expect(openai.getByText('openai/gpt-6.1-sol')).toBeVisible();
    await userEvent.click(openai.getByRole('button', { name: '收起' }));
    await expect(openai.queryByText('openai/gpt-6.1-sol')).toBeNull();
    await expect(openai.getByRole('button', { name: '展开' })).toHaveAttribute('aria-expanded', 'false');
    await expect(pi.getByText('anthropic/claude-opus-5-6')).toBeVisible();

    await userEvent.click(canvas.getByRole('button', { name: /^Orbit/ }));
    const none = await agent(canvas, 'Pi');
    await none.findByText('没安装');
    await expect(canvasElement).toHaveTextContent(
      '这台设备没有装 Pi。装好以后在终端运行 pi，输入 /login 登录一家供应商，再点刷新。',
    );

    await userEvent.click(canvas.getByRole('button', { name: /^Devbox/ }));
    const out = await agent(canvas, 'Pi');
    await out.findByText('没登录');
    await expect(canvasElement).toHaveTextContent(
      'Pi 还没有登录任何供应商。在设备的终端运行 pi，输入 /login 登录，再点刷新。',
    );
    await userEvent.click(out.getByRole('button', { name: '刷新 Pi 的模型目录' }));
    await out.findByText('刚刚刷新 · 读到了模型目录');
    // One provider needs no folding.
    const only = within(out.getByRole('region', { name: 'anthropic' }));
    await expect(only.queryByRole('button', { name: '收起' })).toBeNull();
  },
};

export const PhoneTroubled: Story = {
  name: '手机：Claude 保护暂停、Codex 没登录也没更新成功、Antigravity 检查失败，没有横向滚动',
  parameters: { url: paths.models(), world: atNoon(troubledModelsWorld()) },
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const claude = await agent(canvas, 'Claude Code');
    await claude.findByText('已暂停');
    await expect(claude.getByText('Opus 5.5')).toBeVisible();
    const codex = await agent(canvas, 'Codex');
    await expect(codex.getByText('codex login')).toBeVisible();
    await expect(await codex.findByText(/^Updating Codex/)).toBeVisible();
    await expect(codex.getByRole('button', { name: 'Codex：再试一次' })).toBeVisible();
    const agy = await agent(canvas, 'Antigravity');
    await expect(agy.getByText(/^没有检查成功：agy models 退出了/)).toBeVisible();
    await expect(agy.getByText('检查失败，读不到版本')).toBeVisible();
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};
