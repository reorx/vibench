import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { idle, working, itemsOf } from '@/storybook/coordinator/build.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { server } from '@/storybook/runtime.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { CoordinatorsPage } from './CoordinatorsPage.tsx';

const meta = {
  title: 'Coordinator/Worker 工具调用',
  id: 'coordinator-steps',
  component: CoordinatorsPage,
  parameters: { url: paths.coordinator('c-search') + '?worker=search-api' },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const command = 'pnpm test test/search.test.ts --filter "' + '搜索包含空格的文件名'.repeat(6) + '"';
const original = 'cd /projects/search/tmp/2026-12-15-worker-step-build/worktree && CI=1 mise exec -- ' + command;
function stepsWorld(done = false) {
  const world = coordinatorWorld();
  const demo = world.coordinators!.find((row) => row.id === 'c-search')!.demo;
  const id = 'as_search-api';
  const make = itemsOf(id);
  const at = new Date(Date.now() - 4500).toISOString();
  const api = demo.work.workers.find((worker) => worker.name === 'search-api')!;
  Object.assign(api, {
    agent: 'codex',
    model: 'gpt-5.5',
    provider: null,
    state: done ? idle(at) : working(at),
    activity: done ? null : { text: `commandExecution /bin/zsh -lc '${original}'`, since: at },
  });
  const items = [
    make.input(at, '核对搜索接口，补全测试。'),
    make.text(at, '先核对接口。'),
    make.step(at, 'Read', 'apps/server/src/http/app.ts'),
    make.text(at, '看看旧会话的改动。'),
    make.step(at, 'fileChange', 'fileChange'),
    make.text(at, '先查一下分词器的配置。'),
    make.step(at, 'Grep', 'trigram'),
    make.step(at, 'mcpToolCall', 'read_issue'),
    make.text(at, '找到了，先修正排序，再跑回归。'),
    make.step(at, 'fileChange', 'query.ts +2 −1'),
    { ...make.step(at, 'commandExecution', '/bin/zsh -lc "pnpm test"', 'error'), updatedAt: new Date().toISOString() },
    make.step(at, 'Bash', 'git diff', 'unfinished'),
    make.text(at, '补上带空格的文件名，单独跑这组用例。'),
    ...Array.from({ length: done ? 80 : 3 }, (_, i) => make.step(at, 'Read', 'cases/' + i + '.ts')),
  ];
  const run = make.step(at, 'commandExecution', `/bin/zsh -lc '${original}'`, done ? 'done' : 'running');
  demo.sessions[id] = [...items, run, ...(done ? [make.text(at, '搜索测试通过。'), make.end(at)] : [])];
  world.sessionDetails = {
    [id]: {
      10: { input: { changes: [{ path: 'src/query.ts', diff: '@@ -1 +1,2 @@\n-old\n+new\n+next' }] } },
      11: {
        input: { command: '/bin/zsh -lc "pnpm test"' },
        result: { text: 'running search tests\n'.repeat(11) + 'expected 2 matches, got 1', truncated: false },
      },
      12: { cleared: true },
      [run.id]: { input: { command: run.summary } },
    },
  };
  return world;
}

export const Cleared: Story = {
  name: '过了保留期限的步骤：那一行还在，展开只有一句说明',
  parameters: { world: stepsWorld(true) },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole('button', { name: /1 次失败.*3 步/ }));
    await userEvent.click(page.getByRole('button', { name: /Bash git diff/ }));
    const detail = await page.findByRole('dialog', { name: '步骤详情' });
    await expect(await within(detail).findByText('这一步的输入和输出过了保留期限，已自动清理。')).toBeVisible();
    await expect(within(detail).queryByText('没有记下输入')).toBeNull();
  },
};

export const Running: Story = {
  name: '长命令运行中，工作中独占一行',
  parameters: { world: stepsWorld() },
  play: async ({ canvasElement }) => {
    const live = await within(canvasElement).findByText('工作中', { selector: '.live span' });
    const rect = live.parentElement!.getBoundingClientRect();
    await expect(live.getBoundingClientRect().left - rect.left).toBeLessThan(60);
    await expect(rect.height).toBeLessThan(30);
    await expect(canvasElement.querySelector('.worker-step[data-state=running] .step-time')).toBeVisible();
    await expect(within(canvasElement).getByText(command)).toBeVisible();
  },
};

export const Finished: Story = {
  name: '完成后保留工具行，展开大量步骤和早期记录',
  parameters: { world: stepsWorld(true) },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await page.findByText('搜索测试通过。');
    // The steps folded into a line leave room: what is older is read by itself.
    await userEvent.click(await page.findByRole('button', { name: /前面还有 2 段，2 步/ }));
    await userEvent.click(page.getByRole('button', { name: /Edit 文件名未记录/ }));
    await expect(page.getByText('文件名未记录', { selector: '.worker-step span' })).toBeVisible();
    await userEvent.click(page.getByRole('button', { name: /81 步/ }));
    await expect(canvasElement.querySelectorAll('.worker-steps button.worker-step')).toHaveLength(82);
  },
};

export const Pinned: Story = {
  name: '悬停看改动，点击固定，鼠标移走仍可阅读',
  parameters: { world: stepsWorld() },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole('button', { name: /1 次失败.*3 步/ }));
    const edit = page.getByRole('button', { name: /Edit query.ts.*\+2/ });
    await userEvent.hover(edit);
    const detail = await page.findByRole('dialog', { name: '步骤详情' });
    await expect(await within(detail).findByText('src/query.ts')).toBeVisible();
    await userEvent.click(edit);
    await userEvent.unhover(edit);
    await expect(detail).toHaveAttribute('data-pinned', 'true');
    await expect(detail.getBoundingClientRect().right).toBeLessThan(
      edit.closest('.right')!.getBoundingClientRect().left,
    );
  },
};

export const Phone: Story = {
  name: '手机上查看失败的命令和输出',
  globals: { viewport: { value: 'phone', isRotated: false } },
  parameters: { world: stepsWorld() },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole('button', { name: /1 次失败.*3 步/ }));
    const step = page.getByRole('button', { name: /Bash pnpm test 失败/ });
    await expect(canvasElement.querySelector('.mob-activity')?.textContent).toBe('Bash ' + command);
    await expect(step.scrollWidth).toBeLessThanOrEqual(step.clientWidth);
    await userEvent.click(step);
    const detail = await within(document.body).findByRole('dialog', { name: '步骤详情' });
    await waitFor(() => expect(within(detail).getByText(/expected 2 matches, got 1/)).toBeVisible());
    await expect(within(detail).getByRole('button', { name: '显示全部 12 行' })).toBeVisible();
    await expect(detail.querySelector('.step-output')!.textContent!.split('\n')).toHaveLength(10);
  },
};

export const CompletedWhilePinned: Story = {
  name: '已固定的命令在运行结束后原位补上结果',
  parameters: { world: stepsWorld() },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole('button', { name: /Bash pnpm test test\/search/ }));
    const detail = await page.findByRole('dialog', { name: '步骤详情' });
    await within(detail).findByText(original);
    const id = 'as_search-api';
    playCoordinator(server, 'c-search', (demo) => {
      const items = demo.sessions[id]!;
      const run = items.at(-1)!;
      if (run.kind !== 'tool_call') throw new Error('Expected a running command');
      const now = new Date().toISOString();
      server.world.sessionDetails![id]![run.id]!.result = { text: '12 tests passed', truncated: false };
      const make = itemsOf(id, run.id);
      return {
        ...demo,
        sessions: {
          ...demo.sessions,
          [id]: [
            ...items.slice(0, -1),
            { ...run, state: 'done', updatedAt: now },
            make.text(now, '全部通过。'),
            make.end(now),
          ],
        },
      };
    });
    await page.findByText('全部通过。');
    await expect(await within(detail).findByText('12 tests passed')).toBeVisible();
    await expect(page.getByRole('button', { name: /Bash pnpm test.*Read.*4 步/ })).toBeVisible();
  },
};
