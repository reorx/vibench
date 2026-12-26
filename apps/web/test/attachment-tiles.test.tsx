import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { within } from 'storybook/test';
import { AttachmentStrip } from '@/features/attachments/AttachmentStrip.tsx';
import { AttachmentTiles } from '@/features/attachments/IssueAttachments.tsx';
import { attachmentDraft } from '@/features/attachments/use-attachment-draft.ts';
import { MessageFiles } from '@/features/coordinator/MessageFiles.tsx';
import '@/features/coordinator/coordinator.css';
import '@/features/coordinator/mobile.css';
import { api, queryClient } from '@/storybook/runtime.ts';
import imageUrl from '@/storybook/data/login-ok.png';

const names = ['image-20261215-030211.png', 'image-20261215-030211-12.png', '短图.png'];
const files = names.map((name) => ({
  id: name,
  fileId: name,
  name,
  mime: 'image/png',
  size: 78000,
  width: 640,
  height: 480,
  delivered: true,
  createdAt: 't',
}));
const items = files.map((file) => ({ ...file, key: file.id, status: 'done' as const, url: imageUrl }));
const draft = attachmentDraft(items, { get: () => items, set: () => {} });
const strip = {
  draft,
  description: names.map((n) => `![[${n}]]`).join(' '),
  refused: [],
  picker: false,
  onRemove: () => {},
  onInsert: () => {},
  onAdd: () => {},
};
let root: Root;
afterEach(() => {
  root.unmount();
  document.body.replaceChildren();
  queryClient.clear();
  vi.restoreAllMocks();
});

// Measure the actual text, including the part a trailing ellipsis would hide.
function checkName(label: HTMLElement) {
  expect(label.textContent).toBe(label.title);
  const box = label.getBoundingClientRect();
  const range = document.createRange();
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  const start = walker.nextNode()!;
  range.setStart(start, 0);
  range.setEnd(start, 1);
  const first = range.getBoundingClientRect();
  expect(first.left).toBeGreaterThanOrEqual(box.left - 1);
  while (walker.nextNode()) {}
  const end = walker.currentNode as Text;
  const suffix = label.title.endsWith('-12.png') ? '11-12.png' : '11.png';
  range.setStart(end, end.length - (label.title.startsWith('image-') ? suffix.length : 1));
  range.setEnd(end, end.length);
  const last = range.getBoundingClientRect();
  expect(last.left).toBeGreaterThanOrEqual(first.right - 1);
  expect(last.right).toBeLessThanOrEqual(box.right + 1);
  expect(last.top).toBeLessThan(first.bottom);
}

it('紧凑草稿、已发消息、Issue 表单和只读格子都能看到长文件名的首尾，悬停有全名', async () => {
  await page.viewport(700, 415);
  vi.spyOn(api, 'fileUrl').mockReturnValue(imageUrl);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(
    <QueryClientProvider client={queryClient}>
      <div className="grid grid-cols-2 gap-3 p-4">
        <div>
          Coordinator 草稿
          <AttachmentStrip {...strip} compact />
          已发送
          <MessageFiles files={files} links={{ url: () => imageUrl, page: () => imageUrl }} />
        </div>
        <div>
          Issue 表单
          <AttachmentStrip {...strip} draft={{ ...draft, items: items.slice(0, 2) }} />
          只读附件
          <AttachmentTiles issueId="i" attachments={files.slice(0, 2)} />
        </div>
      </div>
    </QueryClientProvider>,
  );
  const body = within(document.body);
  await body.findAllByTitle(names[1]!);
  for (const name of names) {
    const labels = body.getAllByTitle(name);
    expect(labels).toHaveLength(name === '短图.png' ? 2 : 4);
    labels.forEach(checkName);
  }
});

it('390px 的 Coordinator 横排格子里，删除按钮不遮住时间、序号和扩展名', async () => {
  await page.viewport(390, 96);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(
    <div className="crd mobile" style={{ height: 96 }}>
      <div className="composer-files p-3">
        <AttachmentStrip {...strip} row compact />
      </div>
    </div>,
  );
  const body = within(document.body);
  const label = await body.findByTitle(names[1]!);
  const remove = body.getByRole('button', { name: `删除附件 ${names[1]}` });
  expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(remove.getBoundingClientRect().left);
  checkName(label);
});

it.each([true, false])('进度、排队、等重传、改传原图（横排 %s）', async (row) => {
  const original = new File([new Uint8Array(Math.round(4.7 * 1024 * 1024))], 'camera.jpeg', { type: 'image/jpeg' });
  const state = attachmentDraft(
    [
      { ...items[0]!, status: 'uploading', progress: 47 },
      { ...items[1]!, status: 'uploading', held: 'queue' },
      { ...items[2]!, status: 'uploading', held: 'connection' },
      { ...items[0]!, key: 'photo', name: 'camera.jpg', original, size: 1100000 },
    ],
    { get: () => [], set: () => {} },
  );
  root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(<AttachmentStrip {...strip} draft={state} row={row} />);
  const body = within(document.body);
  await body.findByText(/47%/);
  expect(body.getByText(/排队中/)).toBeVisible();
  expect(body.getByText(/等待重传/)).toBeVisible();
  expect(body.getByText(/已缩小/)).toBeVisible();
  expect(body.getByRole('button', { name: /改传原图 4.7 MB/ })).toBeVisible();
});
