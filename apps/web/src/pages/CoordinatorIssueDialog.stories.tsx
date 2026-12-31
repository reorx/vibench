// Load the work page up front so the first interaction waits only for the fake Server.
import './coordinator-routes.ts';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { itemsOf } from '@/storybook/coordinator/build.ts';
import { holdFile } from '@/storybook/fake-server/files.ts';
import { session } from '@/storybook/fixtures.ts';
import { readsAndEditsMarkdown, showsAttachmentsInPlace, withAttachments } from '@/storybook/issue-markdown.ts';
import { storyRouter } from '@/storybook/route.ts';
import { artifacts } from '@/storybook/runtime.ts';
import { ISSUES_ID, issuesWorld } from '@/storybook/scenes/coordinator-issues.ts';
import { PreviewLoader } from '@/lib/tunnel/preview.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

function dialogWorld() {
  const world = issuesWorld();
  const first = world.issues[0]!;
  const run = { ...first.run, session: session({ id: 'ses_123', issueId: first.id }) };
  const issue = { ...first, dependsOn: ['iss_130'], planned: true, run };
  world.issues = [issue, ...world.issues.slice(1)];
  const at = issue.createdAt;
  const items = itemsOf('as_guide');
  world.coordinators![0]!.demo.sessions = {
    as_guide: [items.input(at, '读一下'), items.text(at, '见 #123，#77 已删除。'), items.end(at)],
  };
  const name = '搜索结果.png';
  const file = holdFile(
    world,
    { file: () => 'fil_search', item: () => 'ii_search', version: () => 'iiv_search' },
    { name, mime: 'image/png', size: 48213, stored: true },
    { issueId: issue.id, deviceId: null, path: null, at, width: 720, height: 480 },
  );
  issue.attachments = [
    {
      id: 'ii_search',
      fileId: file.id,
      name,
      mime: file.mime,
      size: file.size,
      width: 720,
      height: 480,
      createdAt: at,
    },
  ];
  const base = {
    issueId: issue.id,
    sessionId: null,
    sessionItemId: null,
    attention: null,
    createdAt: at,
    updatedAt: at,
  };
  world.activities = [
    {
      ...base,
      id: 'old',
      kind: 'comment',
      data: {
        text: '设计稿看过了',
        author: { type: 'coordinator', coordinatorId: ISSUES_ID, title: null, worker: 'guide', sessionId: 's' },
      },
    },
    ...Array.from({ length: 51 }, (_, i) => ({
      ...base,
      id: 'comment-' + i,
      kind: 'comment' as const,
      data: { text: i === 50 ? '检索结果\n'.repeat(10) : '记录 ' + i, author: { type: 'user' as const } },
    })),
  ];
  return world;
}

const url = paths.coordinator(ISSUES_ID);
const meta = {
  title: 'Coordinator/Issue 详情',
  id: 'coordinator-issue-dialog',
  component: CoordinatorPage,
  parameters: { url: url + '?issue=123', world: dialogWorld() },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;
const page = () => within(document.body);
const dialog = (n = 123) => page().findByRole('dialog', { name: 'Issue #' + n });
const back = () => storyRouter.current!.navigate(-1);
const location = () => storyRouter.current!.state.location;
const click = async (name: string) => userEvent.click(await page().findByRole('button', { name }));

export const Dependencies: Story = {
  name: '手机按标题查找依赖，Esc 只关搜索',
  play: async () => {
    const modal = within(await dialog());
    await click('添加依赖');
    const search = await modal.findByRole('combobox');
    await userEvent.type(search, '#123');
    await modal.findByText('不能依赖当前 Issue');
    await userEvent.clear(search);
    await userEvent.type(search, '搜索');
    await modal.findByRole('option', { name: /#131 搜索结果的高亮/ });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(modal.queryByRole('combobox')).toBeNull());
    expect(modal.getByRole('button', { name: '添加依赖' })).toBeVisible();
  },
};

export const Phone: Story = {
  name: '手机打开依赖和附件，返回只退一层',
  play: async () => {
    await dialog();
    await click('查看附件 搜索结果.png');
    await waitFor(() => expect(location().state.layers).toEqual(['issue', 'viewer']));
    await back();
    await dialog();
    await click('#130 手机版的通知 · 打开');
    // Never run: there is nothing of it in Signal Box.
    expect(within(await dialog(130)).queryByText(/Signal Box/)).toBeNull();
    expect(location().search).toContain('issue=130');
    await click('返回 #123');
    await dialog();
    await click('#130 手机版的通知 · 打开');
    await dialog(130);
    await back();
    await waitFor(() => expect(page().queryByRole('dialog')).toBeNull());
    expect(location().search).toBe('');
  },
};

export const Desktop: Story = {
  name: '双栏里看动态、收起菜单和附件，提到 Issue 时光标回到 Router',
  globals: { viewport: { value: 'wide', isRotated: false } },
  play: async () => {
    const modal = within(await dialog());
    await click('展开全文');
    await click('收起');
    expect(modal.getByText('会话和排队在 Signal Box 里看')).toBeVisible();
    expect(document.querySelector('a[href^="/v1"]')).toBeNull();
    await click('关掉 Issue');
    const menu = await modal.findByRole('group', { name: '关掉 Issue' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(menu).not.toBeInTheDocument());
    await click('查看附件 搜索结果.png');
    const file = await page().findByRole('dialog', { name: /搜索结果.png/ });
    // Over the dialog it was opened from, beside the sidebar as that is.
    const { left, right } = file.getBoundingClientRect();
    expect([left, right]).toEqual([document.querySelector('.sb')!.getBoundingClientRect().right, innerWidth]);
    expect(within(file).getByRole('button', { name: '最大化' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await dialog();
    await click('在输入框里提到 #123');
    const input = await page().findByRole('textbox', { name: /对 Coordinator 说/ });
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveValue('#123 ');
    await userEvent.click(await page().findByRole('button', { name: /guide.*在 #123 留了评论/ }));
    await userEvent.click(await within(await dialog()).findByRole('button', { name: 'guide' }));
    await waitFor(() => expect(location().search).toBe('?worker=guide'));
    expect(location().state?.layers).toBeUndefined();
  },
};

export const Markdown: Story = {
  name: '弹窗里描述和评论按 Markdown 画，点描述改原文',
  globals: { viewport: { value: 'wide', isRotated: false } },
  play: async () => readsAndEditsMarkdown(await dialog()),
};

export const Attachments: Story = {
  name: '弹窗里描述引用的附件：图片画在原处，其他文件是标签，点开看，点文字改原文',
  globals: { viewport: { value: 'wide', isRotated: false } },
  parameters: { world: withAttachments(dialogWorld(), 'iss_123') },
  play: async () => showsAttachmentsInPlace(await dialog()),
};

// The tunnel's reads wait until the story lets them go.
const tunnel = { open: () => {} };
const unread = () => {
  throw new Error('nothing is downloaded here');
};
const sample = { mime: 'image/png', width: 720, height: 480 };

export const AttachmentsHosted: Story = {
  name: '托管页面的手机上：图片经隧道读，读到之前留好位置，太大的是标签',
  parameters: {
    world: withAttachments(dialogWorld(), 'iss_123', '![[截图.png]]\n\n原图 ![[原图.png]]\n\n下一段', [
      { ...sample, name: '截图.png', size: 2051 },
      { ...sample, name: '原图.png', size: 11 * 1024 * 1024 },
    ]),
  },
  beforeEach: () => {
    const opened = new Promise<void>((resolve) => (tunnel.open = resolve));
    artifacts.access = {
      kind: 'tunnel',
      previews: new PreviewLoader({
        fetch: async (address, init) => {
          await opened;
          return fetch(address, init);
        },
        createObjectURL: (blob) => URL.createObjectURL(blob),
        revokeObjectURL: (address) => URL.revokeObjectURL(address),
        rasterize: () => Promise.reject(new Error('no SVG here')),
      }),
      downloads: { start: unread, abortAll: () => {} },
      sandbox: undefined,
    };
    return () => {
      artifacts.access = { kind: 'url' };
    };
  },
  play: async () => {
    const detail = await dialog();
    const image = await within(detail).findByRole('button', { name: '放大查看 截图.png' });
    expect(image.querySelector('img')).toBeNull();
    const words = image.closest<HTMLElement>('.md')!;
    const next = within(words).getByText('下一段');
    // As laid out: the dialog may still be growing into view.
    const below = next.offsetTop;
    expect(image.offsetWidth).toBe(words.offsetWidth);
    expect(image.offsetHeight).toBe(Math.round(words.offsetWidth / 1.5));
    within(words).getByRole('button', { name: '下载 原图.png' });

    tunnel.open();
    const read = await within(image).findByRole<HTMLImageElement>('img', { name: '截图.png' });
    await waitFor(() => expect(read.naturalWidth).toBe(720));
    expect(read.src).toMatch(/^blob:/);
    expect(next.offsetTop).toBe(below);
  },
};

export const FromComment: Story = {
  name: '手机从早期评论进 Worker，再从 Worker 提到 Issue，退回 Thread 保留草稿',
  parameters: { url },
  play: async () => {
    const thread = await page().findByRole('main', { name: 'Thread' });
    const router = within(thread).getByRole('textbox', { name: /对 Coordinator 说/ });
    await userEvent.type(router, '再看 ');
    await userEvent.click(await within(thread).findByRole('button', { name: /guide.*在 #123 留了评论/ }));
    const detail = await dialog();
    const author = await within(detail).findByRole('button', { name: 'guide' });
    expect(author.closest('[data-target]')).toHaveTextContent('设计稿看过了');
    expect(author.getBoundingClientRect().top).toBeLessThan(detail.getBoundingClientRect().bottom);
    await userEvent.click(author);
    await waitFor(() => expect(location().search).toBe('?worker=guide'));
    expect(location().state.layers).toEqual(['worker']);
    const workers = within(await page().findByRole('complementary', { name: 'Workers' }));
    const link = await workers.findByRole('button', { name: '查看 #123' });
    expect(workers.queryByRole('button', { name: '查看 #77' })).toBeNull();
    await userEvent.click(link);
    await dialog();
    expect(location().state.layers).toEqual(['worker', 'issue']);
    await back();
    await waitFor(() => expect(location().search).toBe('?worker=guide'));
    await userEvent.click(link);
    await click('在输入框里提到 #123');
    await waitFor(() => expect(router).toHaveFocus());
    expect(router).toHaveValue('再看 #123 ');
    expect(location().search).toBe('');
    expect(location().state?.layers).toBeUndefined();
  },
};
export const Inline: Story = {
  name: '用户消息和 Router 回复中的编号都能预览和打开，关闭再开时保留编辑和评论',
  parameters: { url },
  globals: { viewport: { value: 'wide', isRotated: false } },
  play: async () => {
    const thread = within(await page().findByRole('main', { name: 'Thread' }));
    const refs = await thread.findAllByRole('button', { name: '查看 #123' });
    expect(refs).toHaveLength(2);
    await userEvent.hover(refs[0]!);
    expect(await page().findByRole('tooltip')).toHaveTextContent('Issue 全文搜索');
    await userEvent.click(refs[0]!);
    await click('编辑标题');
    await userEvent.type(page().getByRole('textbox', { name: '标题' }), '草稿');
    await userEvent.type(page().getByRole('textbox', { name: '写评论' }), '还没写完');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(refs[0]).toHaveFocus());
    await userEvent.click(refs[1]!);
    expect(await page().findByRole('textbox', { name: '标题' })).toHaveValue('Issue 全文搜索草稿');
    expect(page().getByRole('textbox', { name: '写评论' })).toHaveValue('还没写完');
  },
};
