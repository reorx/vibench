import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient, onlineManager } from '@tanstack/react-query';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';
import { createApiClient } from '../src/lib/api/client.ts';
import { createReloadDrafts } from '../src/lib/connection/reload-drafts.ts';
import { VersionGate } from '../src/lib/connection/version-gate.ts';
import { PAGE_DISCOVERY, versionHeaders } from '../src/lib/connection/versions.ts';
import { handOver, restoreComposer, startDraft, submitComposer, type StartDraft } from '../src/lib/deck-composer.ts';
import {
  beginEdit,
  keepEdit,
  keepSubmission,
  restoreComment,
  restoreEdit,
  submitDraft,
  type IssueComment,
  type IssueEdit,
} from '../src/lib/deck-issue-edit.ts';
import { DeckDrafts } from '../src/lib/deck-draft.ts';
import { ServerSync } from '../src/lib/sync.ts';

const sample = deckExample('a');
const text = '  内容\n';
const composer = { key: 'composer-a', keep: handOver, restore: restoreComposer };
const comment = { key: 'comment', keep: keepSubmission, restore: restoreComment };
const edit = { key: 'edit', keep: keepEdit, restore: restoreEdit };
function tab() {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
}

afterEach(() => {
  onlineManager.setOnline(true);
});

it('切换项目、关闭抽屉、变窄后重载，保留卸载后传完的附件，提交在途转为待核对', () => {
  const storage = tab();
  const relay = createReloadDrafts(storage);
  const drafts = new DeckDrafts();
  const a = drafts.slot<StartDraft>('composer', 'a');
  const b = drafts.slot<StartDraft>('composer', 'b');
  const i = drafts.slot<IssueEdit>('issue', 'i');
  const c = drafts.slot<IssueComment>('comment', 'i');
  const away = a.subscribe(() => {});
  a.bindReload(relay, composer);
  a.set({ ...startDraft('a'), text, name: '修登录' });
  away();
  b.bindReload(relay, { ...composer, key: 'composer-b' });
  b.set({ ...startDraft('b'), text: 'B', name: '', pending: 'note' });
  const close = [i.subscribe(() => {}), c.subscribe(() => {})];
  i.bindReload(relay, edit);
  c.bindReload(relay, comment);
  i.set({ ...beginEdit(sample.detail.issue), description: text, pending: true });
  c.set({ text, pending: true });
  close.forEach((off) => off());
  const upload = { id: 'upl', name: 'a.txt', mime: 'text/plain', size: 2, width: null, height: null };
  a.set({
    ...a.get()!,
    pending: 'start',
    attachments: [{ ...upload, status: 'done', key: 'k', upload, uploadedAt: 10, url: 'blob:tmp' }],
  });
  expect(storage.getItem('vibench:reload-drafts')).toBeNull();
  expect(relay.flush()).toBe(true);
  const after = createReloadDrafts(storage);
  const fresh = new DeckDrafts();
  const restored = fresh.slot<StartDraft>('composer', 'a');
  restored.bindReload(after, composer);
  expect(restored.get()).toMatchObject({
    text,
    name: '修登录',
    unknown: 'start',
    attachments: [{ upload, status: 'done' }],
  });
  expect(restored.get()?.attachments[0]).not.toHaveProperty('url');
  expect(after.peek(composer.key, restoreComposer)).toBeUndefined();
  expect(after.peek('composer-b', restoreComposer)).toMatchObject({ text: 'B', name: '', unknown: 'note' });
  expect(after.peek(edit.key, restoreEdit)).toMatchObject({
    description: text,
    unknown: true,
    base: { updatedAt: sample.detail.issue.updatedAt },
  });
  expect(after.peek(comment.key, restoreComment)).toMatchObject({ text, unknown: true });
  restored.set({ ...startDraft('a'), text: '继续写' });
  restored.bindReload(after, composer);
  expect(after.flush()).toBe(true);
  expect(after.peek(composer.key, restoreComposer)?.text).toBe('继续写');
  restored.set(undefined);
  expect(after.flush()).toBe(true);
  expect(after.peek(composer.key, restoreComposer)).toBeUndefined();
});

it.each(['host', 'logout'])('%s 释放交接登记，阻断期间也不保存旧身份迟到的写入', (why) => {
  const relay = createReloadDrafts(tab(), () => true);
  const client = new QueryClient();
  const { deck } = new ServerSync(client, createApiClient({}));
  const slot = deck.drafts.slot<IssueComment>('comment', 'i');
  slot.bindReload(relay, comment);
  slot.set({ text });
  relay.flush();
  expect(relay.peek(comment.key, restoreComment)).toEqual({ text });
  if (why === 'host') deck.setHost('other');
  else deck.forget();
  slot.set({ text: '迟到' });
  relay.flush();
  expect(relay.peek(comment.key, restoreComment)).toBeUndefined();
  client.clear();
});

const refused = (status: number, headers?: HeadersInit) =>
  Response.json({ error: { code: 'invalid_request', message: 'bad' } }, { status, headers });
const headers = versionHeaders(PAGE_DISCOVERY);
it.each(['start', 'note', 'comment'] as const)(
  '%s 经版本检查，代理丢回执后核对前不能再发，业务拒绝及离线区分处理',
  async (action) => {
    for (const [response, unknown] of [
      [() => new Response('Gateway Timeout', { status: 504 }), true],
      [() => refused(502), true],
      [() => new Response('bad gateway', { status: 502, headers }), true],
      [() => refused(400, headers), false],
      [
        () => Response.json({ error: { code: 'dispatcher_offline', message: '离线' } }, { status: 503, headers }),
        false,
      ],
      [undefined, false],
    ] as const) {
      onlineManager.setOnline(!!response);
      const fetch = vi.fn(async () => response!());
      const gate = new VersionGate({ fetch });
      gate.state = { status: 'equal', host: PAGE_DISCOVERY };
      const client = new QueryClient();
      const { deck } = new ServerSync(client, createApiClient({ fetch: gate.fetch }));
      const start = deck.drafts.slot<StartDraft>('composer', 'a');
      const reply = deck.drafts.slot<IssueComment>('comment', 'i');
      start.set({ ...startDraft('a'), text });
      reply.set({ text });
      const submit = () =>
        action === 'comment'
          ? submitDraft(reply, reply.get()!, () => deck.comment('i', { text }))
          : submitComposer(start, action, { scope: 'a', projects: sample.projects.rows }, deck);
      await submit();
      await submit();
      const saved = action === 'comment' ? reply.get() : start.get();
      expect.soft(saved?.text).toBe(text);
      expect.soft(Boolean(saved?.unknown)).toBe(unknown);
      expect.soft(fetch).toHaveBeenCalledTimes(!response ? 0 : unknown ? 1 : 2);
      client.clear();
    }
  },
);
