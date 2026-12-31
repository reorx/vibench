import { afterEach, expect, it, vi } from 'vitest';
import { API_VERSION } from '@vibench/connection/version';
import { digest } from '@vibench/connection/fixtures/push';
import { sentNotice } from '../src/storybook/fake-server/push.ts';
import type { PushNoticeEntry } from '../src/lib/api/types.ts';
import { LOCAL_OWNER } from '../src/lib/push-notice.ts';
import { watchNoticeReturn } from '../src/app/notice-return.ts';

const notice = {
  key: 'crd_1:1',
  event: 'question' as const,
  entry: '/notification?host=local&version=' + API_VERSION + '&coordinator=crd_1&question=1',
};

afterEach(() => vi.unstubAllGlobals());

function page(item: PushNoticeEntry = notice) {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const win = Object.assign(new EventTarget(), { location: { pathname: '/' } });
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  const values = new Map<string, string>();
  const stored = vi.fn((key: string, value: string) => {
    values.set(key, value);
  });
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: stored });
  const open = vi.fn();
  const opened = vi.fn(async () => {});
  const list = vi.fn(async () => ({ notices: [item] }));
  const stream = { connectionId: 's1', watch: vi.fn(() => () => {}) };
  let shown = true;
  const owner = vi.fn(async () => LOCAL_OWNER);
  const endpoint = vi.fn(async () => 'https://secret.test/push');
  const start = () =>
    watchNoticeReturn({
      stream,
      api: { pushNotices: list, pushNoticeOpened: opened },
      owner,
      endpoint,
      notifications: async () => (shown ? [{ data: { kind: 'vibench-notice', hostId: null, key: item.key } }] : []),
      open,
    });
  const visibility = (state: string) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  return {
    win,
    owner,
    endpoint,
    values,
    open,
    opened,
    stored,
    start,
    list,
    stream,
    visibility,
    remove: () => {
      shown = false;
    },
  };
}

it('首次只记，切回时先记再打开，重载后不重复，存储不含 endpoint', async () => {
  const p = page();
  const stop = p.start();
  await vi.waitFor(() => expect(p.stored).toHaveBeenCalledTimes(1));
  expect(p.open).not.toHaveBeenCalled();
  p.visibility('hidden');
  p.remove();
  p.visibility('visible');
  await vi.waitFor(() => expect(p.opened).toHaveBeenCalledWith('https://secret.test/push', notice.key));
  expect(p.open).toHaveBeenCalledWith(notice.entry);
  expect(p.stored.mock.invocationCallOrder[1]).toBeLessThan(p.open.mock.invocationCallOrder[0]!);
  expect(JSON.stringify([...p.values])).not.toContain('secret');
  stop();
  p.start();
  await vi.waitFor(() => expect(p.stored).toHaveBeenCalledTimes(3));
  expect(p.open).toHaveBeenCalledTimes(1);
});

it.each(['keydown', 'pointerdown', '/notification'])('%s 先到，即使原路由已经替换也只记', async (action) => {
  const p = page();
  const stop = p.start();
  await vi.waitFor(() => expect(p.stored).toHaveBeenCalledTimes(1));
  stop();
  p.remove();
  if (action.startsWith('/')) p.win.location.pathname = action;
  p.start();
  p.win.location.pathname = '/';
  p.win.dispatchEvent(new Event(action));
  await vi.waitFor(() => expect(p.stored).toHaveBeenCalledTimes(2));
  expect(p.open).not.toHaveBeenCalled();
  expect(p.opened).not.toHaveBeenCalled();
});

it.each(['https://other.test/notification', '/', notice.entry + '&question=2', notice.entry.replace('crd_1', 'crd_2')])(
  '不跟随非法或错配的入口 %s',
  async (entry) => {
    const p = page();
    p.start();
    await vi.waitFor(() => expect(p.stored).toHaveBeenCalledTimes(1));
    p.visibility('hidden');
    p.remove();
    p.list.mockResolvedValue({ notices: [{ ...notice, entry }] });
    p.visibility('visible');
    await vi.waitFor(() => expect(p.stored).toHaveBeenCalledTimes(2));
    expect(p.open).not.toHaveBeenCalled();
    expect(p.opened).not.toHaveBeenCalled();
  },
);

it('切换订阅后重新记，关闭通知不查询', async () => {
  const p = page();
  p.start();
  await vi.waitFor(() => expect(p.stored).toHaveBeenCalledTimes(1));
  p.visibility('hidden');
  p.remove();
  p.endpoint.mockResolvedValue('https://new.test/push');
  p.visibility('visible');
  await vi.waitFor(() => expect(p.stored).toHaveBeenCalledTimes(2));
  expect(p.open).not.toHaveBeenCalled();
  p.visibility('hidden');
  p.owner.mockResolvedValue({ ...LOCAL_OWNER, notificationEnabled: false });
  p.visibility('visible');
  await vi.waitFor(() => expect(p.owner).toHaveBeenCalledTimes(5));
  expect(p.list).toHaveBeenCalledTimes(2);
});

it('挂起的手机切回来可以识别合并提醒', async () => {
  const entry = '/notification?host=local&version=' + API_VERSION + '&page=waits';
  const p = page(sentNotice(digest));
  const stop = p.start();
  await vi.waitFor(() => expect(p.stored).toHaveBeenCalledTimes(1));
  p.visibility('hidden');
  p.remove();
  p.visibility('visible');
  await vi.waitFor(() => expect(p.open).toHaveBeenCalledWith(entry));
  stop();
});
