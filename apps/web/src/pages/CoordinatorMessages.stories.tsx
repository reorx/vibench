import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { userSays, userTalks } from '@/storybook/coordinator/build.ts';
import { SAMPLE_IMAGE } from '@/storybook/fake-server/files.ts';
import { storyRouter } from '@/storybook/route.ts';
import { coordinatorWorld, LONG_ID, longCoordinator } from '@/storybook/scenes/coordinators.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

const steps = [
  '先检查窄屏下的工作页。打开 Worker，向上翻到上一轮，再回到最新一条。',
  '在输入框贴入截图，确认附件能打开。关闭预览后保留原来的草稿和阅读位置。',
  '模拟设备断开，恢复连接后检查是否有重复记录，再确认末尾的新消息仍然可见。',
];
const request = [
  '  请核对手机上的阅读位置 👩🏽‍💻',
  '',
  '复现步骤和日志见下文。',
  ...Array.from({ length: 24 }, (_, i) => i + 1 + '. ' + steps[i % steps.length]),
  '请参考 ![[记录.txt]]，先告诉我哪一步能复现。  ',
].join('\n');
const log = [
  '帮我查一下这段运行记录。',
  '窗口变窄后，最后一行还在视口里吗？',
  '```log',
  ...Array.from({ length: 37 }, (_, i) => '  frame ' + (i + 1) + '  height=' + (900 - i * 10)),
  '```',
].join('\n');

function messages(queued = false) {
  const record = longCoordinator();
  const { work, sessions, now } = record.demo;
  const at = now.toISOString();
  const attachment = {
    fileId: 'cfl_log',
    name: '记录.txt',
    mime: 'text/plain',
    size: 500,
    width: null,
    height: null,
    delivered: !queued,
  };
  work.title = '工作页滚动位置';
  work.entries = work.entries.map((entry) =>
    entry.seq === 119 ? { ...userSays(119, at, request, 60), attachments: [attachment] } : entry,
  );
  sessions.as_long = sessions.as_long!.map((item) =>
    item.kind === 'user_message' && item.turn === 30
      ? { ...item, text: log.replace('frame 12', `[File: /attachments/${LONG_ID}/cfl_missing/记录.txt]`) }
      : item,
  );
  if (queued) {
    const said = userTalks(121, at, 'long', request, true);
    work.entries = [
      ...work.entries,
      { ...said, attachments: [attachment], placement: { ...said.placement, held: 'attachments' } },
    ];
  }
  return coordinatorWorld({ coordinators: [record], coordinatorTexts: { cfl_log: log } });
}

const url = paths.coordinator(LONG_ID);
const meta = {
  title: 'Coordinator/长消息',
  id: 'coordinator-messages',
  component: CoordinatorPage,
  parameters: { url: url + '?worker=long', world: messages() },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const shot = 'CleanShot 2026-12-15 at 15.34.13@2x.png';
const second = '手机 截图@2x.png';

function inlineFiles() {
  const record = longCoordinator();
  const { work, sessions, now } = record.demo;
  const files = [shot, second, '说明.txt'].map((name, i) => ({
    name,
    fileId: 'cfl_' + i,
    mime: i === 2 ? 'text/plain' : 'image/png',
    size: 26000,
    width: null,
    height: null,
    delivered: true,
  }));
  work.title = '核对工作页的布局';
  const request =
    '![[' + shot + ']] 这一栏和顶部的信息重复了，能不能合并到会话卡片里？\n\n手机上也看一下。![[' + second + ']]';
  work.entries = work.entries.map((entry) =>
    entry.seq === 119 ? { ...userSays(119, now.toISOString(), request, 60), attachments: files } : entry,
  );
  const root = '/Users/me/.vibench/attachments/' + LONG_ID;
  const text = '看一下 [Image: ' + root + '/cfl_1/' + second + '] 和 [File: ' + root + '/cfl_2/说明.txt]。';
  sessions.as_long = sessions.as_long!.map((item) =>
    item.kind === 'user_message' && item.turn === 30 ? { ...item, text } : item,
  );
  return coordinatorWorld({
    coordinators: [record],
    fileUrls: { cfl_0: SAMPLE_IMAGE, cfl_1: SAMPLE_IMAGE },
    coordinatorTexts: { cfl_2: '把重复的信息合并到会话卡片里。' },
  });
}

export const InlineDesktop: Story = {
  name: '桌面，Worker 消息里的图片和文件按快照打开',
  parameters: { world: inlineFiles() },
  globals: { viewport: { value: 'wide', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('第 30 个任务做完了。');
    const worker = within(canvasElement.querySelector<HTMLElement>('aside[aria-label="Workers"]')!);
    for (const name of [second, '说明.txt']) {
      const button = worker.getByRole('button', { name: '打开附件 ' + name });
      await userEvent.click(button);
      const dialog = await within(document.body).findByRole('dialog', { name });
      if (name === second) await within(dialog).findByRole('img', { name });
      else await within(dialog).findByText('把重复的信息合并到会话卡片里。');
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      await waitFor(() => expect(button).toHaveFocus());
    }
  },
};

export const InlinePhone: Story = {
  name: '手机，点正文第二个文件名打开第二张图，返回原消息',
  parameters: { url, world: inlineFiles() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const button = await canvas.findByRole('button', { name: '打开附件 ' + second });
    await userEvent.click(button);
    const dialog = await within(document.body).findByRole('dialog', { name: second });
    await within(dialog).findByRole('img', { name: second });
    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(button).toHaveFocus());
  },
};

export const Folded: Story = {
  name: '桌面，Thread 超过字节上限、Worker 日志超过行数上限',
  globals: { viewport: { value: 'wide', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('第 30 个任务做完了。');
    for (const column of ['main', 'aside[aria-label="Workers"]']) {
      const scope = within(canvasElement.querySelector<HTMLElement>(column)!);
      const bubble = (await scope.findByRole('button', { name: /查看全文/ })).closest('.ub-wrap');
      await expect(bubble).toHaveTextContent('记录.txt');
      await expect(bubble).not.toHaveTextContent(/13\. |frame 13 /);
    }
  },
};

export const Phone: Story = {
  name: '手机，全文独立滚动，返回后保留附件',
  parameters: { url },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /查看全文/ }));
    const dialog = await within(document.body).findByRole('dialog', { name: '你发的消息' });
    await expect(dialog.getBoundingClientRect().width).toBe(window.innerWidth);
    await expect(dialog.querySelector('[data-message-text]')?.textContent).toBe(request);
    await userEvent.click(within(dialog).getByRole('button', { name: '打开附件 记录.txt' }));
    const viewer = await within(document.body).findByRole('dialog', { name: '记录.txt' });
    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(viewer).not.toBeInTheDocument());
    await expect(dialog).toBeInTheDocument();
    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await canvas.findByRole('button', { name: '查看附件 记录.txt' });
  },
};

export const MissingFile: Story = {
  name: '手机，Worker 折叠消息里的本地路径没有对应附件',
  play: async ({ canvasElement }) => {
    const session = await within(canvasElement).findByLabelText('long 的 session');
    const worker = within(session);
    await userEvent.click(await worker.findByRole('button', { name: '打开附件 记录.txt' }));
    await worker.findByText('找不到这条消息引用的附件');
  },
};

export const Queued: Story = {
  name: '手机，Worker 会话里还在等附件的消息',
  parameters: { world: messages(true) },
  play: async ({ canvasElement }) => {
    const button = await within(canvasElement).findByRole('button', { name: '查看附件 记录.txt' });
    const bubble = within(button.closest<HTMLElement>('.ub-wrap')!);
    await userEvent.click(bubble.getByRole('button', { name: /查看全文/ }));
    const dialog = await within(document.body).findByRole('dialog', { name: '你发的消息' });
    await expect(dialog.querySelector('[data-message-text]')?.textContent).toBe(request);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(button).toBeVisible());
  },
};
