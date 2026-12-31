import type { Meta, StoryObj } from '@storybook/react-vite';
import { waitFor } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { server, sync } from '@/storybook/runtime.ts';
import { LONG_THREAD_ID, longThreadWorld } from '@/storybook/scenes/coordinator-long-thread.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 手动入口，量工作页的开销用（kb/plans/2026-12-18-coordinator-page-render-cost.md），不进故事测试。
// 同一条约 900 条的 Thread：「约 50 条」只读进最新一页，和刚刷新时一样；「约 900 条」打开后把更早的全读进来。
// 右下角的开关每秒推一次内容不变的 coordinator.updated，和 Worker 在工作时 Server 推的一样。
// 量法：打开 iframe.html?id=coordinator-long-thread--<故事>&viewMode=story，在控制台粘贴
// tmp/2026-12-18-web-cpu-profiling/probe.js。

/**
 * Pushes the Coordinator as it is, once a second, while the box is ticked. Plain DOM: a page story renders the
 * app's router in place of the story's own tree (.storybook/preview.tsx), so a decorator would not show.
 */
function pulse(): () => void {
  const label = document.createElement('label');
  label.className =
    'fixed right-3 bottom-3 z-50 flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm shadow';
  const box = document.createElement('input');
  box.type = 'checkbox';
  label.append(box, '每秒推送一次（内容不变）');
  document.body.append(label);
  let timer: ReturnType<typeof setInterval> | undefined;
  box.addEventListener('change', () => {
    clearInterval(timer);
    if (box.checked) timer = setInterval(() => playCoordinator(server, LONG_THREAD_ID, (demo) => demo), 1000);
  });
  return () => {
    clearInterval(timer);
    label.remove();
  };
}

const meta = {
  title: 'Coordinator/长 Thread（手动量性能）',
  id: 'coordinator-long-thread',
  component: CoordinatorPage,
  tags: ['!test'],
  globals: { viewport: { value: 'wide', isRotated: false } },
  parameters: { url: paths.coordinator(LONG_THREAD_ID), world: longThreadWorld() },
  beforeEach: pulse,
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Latest: Story = { name: '约 50 条（只读进最新一页）' };

export const All: Story = {
  name: '约 900 条（把更早的全读进来）',
  play: async () => {
    const first = () => sync.coordinators.thread(LONG_THREAD_ID).segments[0];
    await waitFor(() => {
      if (!first()) throw new Error('the first page is not in yet');
    });
    while (first()!.from > 1) await sync.coordinators.loadOlder(LONG_THREAD_ID);
  },
};

export const Gap: Story = {
  name: '停在旧消息，中间一段可以从两头接着读',
  play: async () => {
    await waitFor(() => {
      if (!sync.coordinators.thread(LONG_THREAD_ID).segments.length) throw new Error('还在读最新一页');
    });
    await sync.coordinators.loadAt(LONG_THREAD_ID, 60);
    await waitFor(() => {
      const gap = document.querySelector('.th-gap');
      if (!gap) throw new Error('还在读旧消息');
      gap.scrollIntoView({ block: 'center' });
    });
  },
};
