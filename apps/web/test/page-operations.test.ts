import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PagePerformance } from '@vibench/http';
import { PageOperations, observeInteractions } from '../src/lib/page-operations.ts';
import { createApiClient } from '../src/lib/api/client.ts';
import { FakeServer } from '../src/storybook/fake-server.ts';
import { world } from '../src/storybook/fixtures.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(store = new Map<string, string>(), key = 'local') {
  const sent: PagePerformance[] = [];
  const frames: (() => void)[] = [];
  let busy = false;
  const page = new PageOperations();
  page.start({
    key,
    busy: () => busy,
    painted: (run) => frames.push(run),
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    },
    send: async (batch) => {
      sent.push(batch);
      throw new Error('lost');
    },
  });
  return {
    page,
    sent,
    frames,
    store,
    busy: (v: boolean) => (busy = v),
    paint: () => frames.splice(0).forEach((run) => run()),
  };
}

const ok = (timing = 'handle;dur=2') => new Response('{}', { headers: { 'Server-Timing': timing } });
const tick = (ms: number) => vi.advanceTimersByTime(ms);

it('假 Server 同样先查登录，接受空批次，超长按字节拒绝', async () => {
  const api = new FakeServer(world()).api;
  const anonymous = new FakeServer(world({ loggedOut: true })).api;
  const tooBig: PagePerformance = [['route', '字'.repeat(5500), 1]];
  const checks = Promise.all([
    expect(anonymous.reportPerformance(tooBig)).rejects.toMatchObject({ status: 401 }),
    expect(api.reportPerformance(tooBig)).rejects.toMatchObject({ status: 413 }),
    expect(api.reportPerformance([])).resolves.toBeUndefined(),
  ]);
  tick(1000);
  await checks;
});

it('旧版会话发送或带消息恢复，在同一个会话显示自己的消息时才结束', async () => {
  const { page, sent, paint } = setup();
  page.login(true);
  const api = createApiClient({
    measure: page.request,
    fetch: async () => {
      tick(30);
      return ok();
    },
  });
  for (const call of [api.sendMessage, api.resumeSession]) {
    await call('ses_private', 'private');
    page.drawn('message', 'ses_other');
    tick(5);
    paint();
    page.drawn('message', 'ses_private');
    tick(6);
    paint();
  }
  tick(60000);
  expect(
    sent
      .flat()
      .filter((r) => r[0] === 'message')
      .map((r) => r.slice(2, 5)),
  ).toEqual([
    [41, 28, 11],
    [41, 28, 11],
  ]);
  expect(JSON.stringify(sent)).not.toContain('private');
});

it('未登录、空闲和纯后台请求十分钟不发、不占帧，退出丢弃在途结果', () => {
  const { page, sent, frames } = setup();
  page.begin('worker');
  page.drawn('worker');
  page.error(new Error('before'));
  tick(600000);
  page.login(true);
  for (let i = 0; i < 10; i++) {
    page.request('GET', '/api/projects')?.(ok());
    tick(60000);
  }
  expect(frames).toHaveLength(0);
  expect(sent).toHaveLength(0);
  const end = page.request('POST', '/api/attachments');
  page.login(false);
  end?.(ok());
  tick(60000);
  expect(frames).toHaveLength(0);
  expect(sent).toHaveLength(0);
});

it('时钟相差几分钟，重叠读取只算一次，别的路由只数次数，晚到的首读不能计入切换', () => {
  const { page, sent, paint } = setup();
  page.login(true);
  page.begin('coordinator', 'crd_a');
  const old = page.request('GET', '/api/coordinators/crd_a');
  tick(10);
  page.begin('coordinator', 'crd_b');
  const first = page.request('GET', '/api/coordinators/crd_b');
  tick(10);
  const last = page.request('GET', '/api/coordinators/crd_b/thread');
  tick(40);
  old?.(ok('save;dur=50'));
  first?.(ok('handle;dur=10'));
  tick(20);
  last?.(ok('gzip;dur=2, device;dur=5, private;dur=100'));
  page.drawn('coordinator', 'crd_b');
  vi.setSystemTime(Date.now() + 300000);
  tick(10);
  paint();
  tick(60000);
  const reading = sent.flat().find((r) => r[0] === 'coordinator')!;
  expect(reading.slice(2)).toEqual([80, 53, 10, 0, 10, 0, 5, 2]);
});

it('手指松开时已开始的预读，计入点开 Coordinator 之后仍在等待的部分', () => {
  const { page, paint, sent } = setup();
  page.login(true);
  const done = page.request('GET', '/api/coordinators/crd_a');
  tick(30);
  page.begin('coordinator', 'crd_a');
  tick(50);
  done?.(ok('handle;dur=15'));
  page.drawn('coordinator', 'crd_a');
  tick(10);
  paint();
  tick(60000);
  expect(sent[0]).toContainEqual(['coordinator', expect.any(Number), 60, 35, 10, 0, 15, 0, 0, 0]);
});

it('上传中、隧道忙时不发，每分钟最多一次且失败不重传，批次不超过 5 KiB', async () => {
  const { page, sent, busy, paint } = setup();
  page.login(true);
  page.error(new RangeError('secret'));
  const done = page.request('POST', '/api/attachments?name=secret');
  tick(60000);
  expect(sent).toHaveLength(0);
  done?.(ok('receive;dur=100, save;dur=20, handle;dur=5'));
  tick(16);
  paint();
  busy(true);
  tick(60000);
  expect(sent).toHaveLength(0);
  busy(false);
  await vi.advanceTimersByTimeAsync(60000);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContainEqual(['upload', expect.any(Number), 60016, 59875, 16, 100, 5, 20, 0, 0]);
  tick(120000);
  expect(sent).toHaveLength(1);
  for (let i = 0; i < 500; i++) {
    page.begin('message', String(i));
    page.drawn('message', String(i));
    tick(10);
    paint();
  }
  tick(55009);
  expect(sent).toHaveLength(1);
  tick(1);
  expect(sent).toHaveLength(2);
  expect(sent.every((rows) => JSON.stringify(rows).length <= 5120)).toBe(true);
});

it('转后台只存最近 16 KiB，同主机恢复，换主机和被篡改的内容不外送', () => {
  const { page, store, paint } = setup();
  page.login(true);
  for (let i = 1; i <= 800; i++) {
    page.begin('worker');
    page.drawn('worker');
    tick(i);
    paint();
  }
  page.visibility(true);
  const raw = [...store.values()].find((s) => s.includes('worker'))!;
  expect(raw.length).toBeLessThanOrEqual(16384);
  expect(raw).toContain(',800,');
  expect(raw).not.toContain(',1,0,1,');
  const other = setup(store, 'different');
  other.page.login(true);
  const again = setup(store);
  again.page.login(true);
  tick(60000);
  expect(other.sent).toHaveLength(0);
  expect(again.sent).toHaveLength(1);
  expect(again.sent.flat().every((row) => row[0] === 'worker')).toBe(true);
  store.set(
    'local',
    JSON.stringify([
      Date.now(),
      [
        ['route', 'GET /api/secret', 3],
        ['error', 'secret', 0, 1],
        ['worker', 0, 'secret'],
      ],
    ]),
  );
  const tampered = setup(store);
  tampered.page.login(true);
  tick(60000);
  expect(tampered.sent).toEqual([]);
});

it('断线到补齐等最后一个并发读取，保留 Server 的百分之一毫秒', () => {
  const { page, sent, frames, paint } = setup();
  page.login(true);
  page.begin('reconnect');
  tick(123);
  page.connected();
  const read = page.request('GET', '/api/projects');
  page.drawn('reconnect');
  expect(frames).toHaveLength(0);
  tick(22);
  read?.(ok('handle;dur=1.21, gzip;dur=0.02'));
  tick(14);
  paint();
  tick(60000);
  expect(sent[0]).toContainEqual(['reconnect', expect.any(Number), 159, 143.77, 14, 0, 1.21, 0, 0, 0.02]);
});

it('固定种子随机名字、标题、正文、ID、路径、脚本报错和未识别的头永不出现在批次中', async () => {
  const { page, sent, paint } = setup();
  page.login(true);
  let seed = 20261226;
  const random = () => 'secret' + (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0).toString(36);
  const api = createApiClient({ fetch: async () => ok('handle;dur=2, ' + random() + ';dur=1'), measure: page.request });
  for (let i = 0; i < 100; i++) {
    const id = 'crd_' + random();
    const name = random();
    page.begin('worker', name);
    await api.listCoordinatorWorkerItems(id, name, 1, {});
    await api.searchCoordinator(id, { scope: 'all', query: random() }, new AbortController().signal);
    await api.renameCoordinator(id, random());
    await api.sendCoordinatorMessage(id, random(), [], { sendId: random(), to: name });
    const error = new TypeError(random());
    error.stack = 'TypeError: ' + error.message + '\n    at render (https://example.com/' + random() + ':1:2)';
    page.error(error);
    page.drawn('worker', name);
    tick(10);
    paint();
  }
  await vi.advanceTimersByTimeAsync(180000);
  const body = JSON.stringify(sent);
  expect(sent.flat().filter((r) => r[0] === 'worker')).toHaveLength(100);
  expect(sent.flat().some((r) => r[0] === 'route' && r[1].endsWith('/messages'))).toBe(true);
  expect(body).toContain('TypeError');
  expect(body).toContain('worker');
  expect(body).not.toMatch(/secret|https:|crd_/);
});

it('只有浏览器给出的 click 和长任务耗时，没有 Event Timing 就不补测', () => {
  const { page, sent } = setup();
  page.login(true);
  observeInteractions(page);
  tick(60000);
  expect(sent).toEqual([]);
  class Observer {
    static supportedEntryTypes = ['event', 'longtask'];
    callback: (list: { getEntries(): { name: string; duration: number }[] }) => void;
    constructor(callback: Observer['callback']) {
      this.callback = callback;
    }
    observe({ type }: { type: string }) {
      this.callback({
        getEntries: () =>
          type === 'event'
            ? [
                { name: 'keydown', duration: 400 },
                { name: 'click', duration: 32 },
                { name: 'click', duration: 64 },
              ]
            : [{ name: 'self', duration: 72 }],
      });
    }
  }
  vi.stubGlobal('PerformanceObserver', Observer);
  try {
    observeInteractions(page);
  } finally {
    vi.unstubAllGlobals();
  }
  tick(60000);
  expect(sent[0]).toContainEqual(['event', 2, 96, 64]);
  expect(sent[0]).toContainEqual(['longtask', 1, 72, 72]);
});
