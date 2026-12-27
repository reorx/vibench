import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bodyFailure, markBodyFailure, OutcomeUnknownError } from '../src/lib/api/client.ts';
import {
  QUERY_NAMES,
  RECORD_KEY,
  ROUTE_WORDS,
  pagePattern,
  recordSwitch,
  routePattern,
  summarize,
  recordExport,
  TrafficRecorder,
  tunnelWireBytes,
  type Recorded,
  type TrafficRecorderOptions,
} from '../src/lib/traffic-recorder.ts';
import { playedPage } from './support/page-signs.ts';

/** On a page that draws nothing: its timing has a test of its own (page-timing.test.ts). */
const testRecorder = (options: TrafficRecorderOptions) => new TrafficRecorder({ signs: playedPage().signs, ...options });

it('隧道线上和解压后的字节分别汇总', async () => {
  const recorder = testRecorder({ on: true, now: () => 1 });
  const response = new Response('界'.repeat(100));
  tunnelWireBytes.set(response, () => 30);
  await (await recorder.fetch(async () => response, '/api/projects')).text();
  expect(recorder.summary().requests).toMatchObject({
    bytes: 300,
    wireBytes: 30,
    routes: [{ bytes: { total: 300 }, wireBytes: { total: 30 } }],
  });
});

/** A fixed-seed generator (mulberry32): the same inputs every run. */
function seeded(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number) => Math.floor(next() * (max + 1));
  const pick = <T,>(list: readonly T[]) => list[int(list.length - 1)]!;
  return { int, pick };
}

const ULID = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A clock the test moves by hand. */
function clock(start = 0) {
  let now = start;
  return { now: () => now, move: (ms: number) => (now += ms), set: (ms: number) => (now = ms) };
}

/** A response whose body arrives in these chunks, `gapMs` apart on the test's clock. */
function streamed(chunks: string[], move: (ms: number) => void, gapMs = 0, init?: ResponseInit): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index === chunks.length) return controller.close();
      move(gapMs);
      controller.enqueue(encoder.encode(chunks[index++]!));
    },
  });
  return new Response(body, init);
}

function memoryStorage(entries: Record<string, string> = {}) {
  const held = new Map(Object.entries(entries));
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
    held,
  };
}

const empty = (startedAt = 0): Recorded => ({
  startedAt,
  requests: [],
  pushes: [],
  connections: 0,
  refreshes: [],
  droppedRefreshes: 0,
  truncated: false,
});

describe('记录开关（地址里带参数打开，记在 localStorage）', () => {
  it('带 on 打开并记下；之后不带参数也开着；带 off 关掉并忘掉', () => {
    const storage = memoryStorage();
    expect(recordSwitch('?worker=a&vibench-record=on', storage)).toBe(true);
    expect(storage.held.get(RECORD_KEY)).toBe('on');
    expect(recordSwitch('', storage)).toBe(true);
    expect(recordSwitch('?vibench-record=off', storage)).toBe(false);
    expect(storage.held.has(RECORD_KEY)).toBe(false);
    expect(recordSwitch('', storage)).toBe(false);
  });

  it('同一个地址刷新几次都一样', () => {
    const storage = memoryStorage();
    for (let i = 0; i < 3; i++) expect(recordSwitch('?vibench-record=on', storage)).toBe(true);
  });

  it('默认关；认不得的值不改开关', () => {
    expect(recordSwitch('', memoryStorage())).toBe(false);
    expect(recordSwitch('?vibench-record=1', memoryStorage({ [RECORD_KEY]: 'on' }))).toBe(true);
    expect(recordSwitch('?vibench-record=1', memoryStorage())).toBe(false);
  });

  it('localStorage 不让用：按地址这一次决定，不抛错', () => {
    const refuse = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    const refusing = { getItem: refuse, setItem: refuse, removeItem: refuse };
    expect(recordSwitch('?vibench-record=on', refusing)).toBe(true);
    expect(recordSwitch('', refusing)).toBe(false);
    expect(recordSwitch('', undefined)).toBe(false);
  });
});

describe('路由的样式：ID 换成占位', () => {
  it.each([
    ['GET', '/api/coordinators/crd_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A', 'GET /api/coordinators/:crd'],
    ['GET', '/api/coordinators/crd_01K6/thread?after=12&limit=200', 'GET /api/coordinators/:crd/thread?after&limit'],
    ['GET', '/api/sessions/as_01K6A8/items?limit=200&before=31', 'GET /api/sessions/:as/items?before&limit'],
    ['GET', '/api/sessions/ses_01K6A8/items', 'GET /api/sessions/:ses/items'],
    [
      'GET',
      '/api/coordinators/crd_1/workers/search-api/items?session=2',
      'GET /api/coordinators/:crd/workers/:name/items?session',
    ],
    ['GET', '/api/coordinators/crd_1/thread/42', 'GET /api/coordinators/:crd/thread/:n'],
    [
      'POST',
      '/api/coordinators/crd_1/tool-confirmations/97ce54b3-e29b-4082-939e-c27bdb2edaf2',
      'POST /api/coordinators/:crd/tool-confirmations/:uuid',
    ],
    [
      'POST',
      '/api/coordinators/crd_1/workers/private-name/archive',
      'POST /api/coordinators/:crd/workers/:name/archive',
    ],
    ['PUT', '/api/stream/3f1c2a9e-8d7b-4c6a-9e5f-0a1b2c3d4e5f/sessions', 'PUT /api/stream/:uuid/sessions'],
    ['GET', 'https://vibench-live.localhost/api/workbench', 'GET /api/workbench'],
    ['GET', '/api/version?api=91&tunnel=3', 'GET /api/version?api&tunnel'],
  ])('%s %s', (method, url, pattern) => {
    expect(routePattern(method, url)).toBe(pattern);
  });

  it('对任何 ID 都成立：换了 ID 样式不变，样式里不留 ID', () => {
    const random = seeded(20261207);
    const ulid = () => Array.from({ length: 26 }, () => random.pick([...ULID])).join('');
    for (let run = 0; run < 200; run++) {
      const prefix = random.pick(['crd', 'as', 'ses', 'iss']);
      const [a, b, n] = [ulid(), ulid(), random.int(100_000)];
      const one = routePattern('GET', `/api/coordinators/${prefix}_${a}/thread/${n}?limit=${random.int(500)}`);
      const other = routePattern('GET', `/api/coordinators/${prefix}_${b}/thread/${n + 1}?limit=${random.int(500)}`);
      expect(one).toBe(other);
      expect(one).not.toContain(a);

      expect(one).not.toContain(String(n));
    }
  });
});

describe('汇总', () => {
  it('按路由分开数次数、字节数、耗时；按次数从多到少排', () => {
    const recorded = empty();
    recorded.requests.push(
      { at: 1_000, route: 'GET /api/coordinators/:crd', status: 200, bytes: 4_000, ms: 120, complete: true },
      { at: 5_000, route: 'GET /api/coordinators/:crd', status: 200, bytes: 6_000, ms: 80, complete: true },
      { at: 9_000, route: 'GET /api/coordinators/:crd', status: 200, bytes: 5_000, ms: 100, complete: true },
      { at: 9_500, route: 'GET /api/sessions/:as/items?limit', status: 500, bytes: 100, ms: 30, complete: true },
    );
    const summary = summarize(recorded, 60_000);
    expect(summary.durationMs).toBe(60_000);
    expect(summary.requests.total).toBe(4);
    expect(summary.requests.perMinute).toBe(4);
    expect(summary.requests.routes).toEqual([
      {
        route: 'GET /api/coordinators/:crd',
        count: 3,
        perMinute: 3,
        failed: 0,
        incomplete: 0,
        bytes: { total: 15_000, median: 5_000, p90: 6_000, max: 6_000 },
        wireBytes: { total: 15_000, median: 5_000, p90: 6_000, max: 6_000 },
        ms: { median: 100, p90: 120, max: 120 },
      },
      {
        route: 'GET /api/sessions/:as/items?limit',
        count: 1,
        perMinute: 1,
        failed: 1,
        incomplete: 0,
        bytes: { total: 100, median: 100, p90: 100, max: 100 },
        wireBytes: { total: 100, median: 100, p90: 100, max: 100 },
        ms: { median: 30, p90: 30, max: 30 },
      },
    ]);
  });

  it('推送按事件的种类数条数和字节数；连接数单独记', () => {
    const recorded = empty();
    recorded.connections = 1;
    recorded.pushes.push(
      { at: 10, type: 'ready', bytes: 120 },
      { at: 20, type: 'coordinator.updated', bytes: 900 },
      { at: 30, type: 'coordinator.updated', bytes: 1_100 },
      { at: 40, type: 'ping', bytes: 15 },
    );
    const summary = summarize(recorded, 30_000);
    expect(summary.push).toEqual({
      connections: 1,
      bytes: 2_135,
      events: [
        { type: 'coordinator.updated', count: 2, bytes: 2_000 },
        { type: 'ping', count: 1, bytes: 15 },
        { type: 'ready', count: 1, bytes: 120 },
      ],
    });
  });

  it('下行流量 = 请求的响应 + 推送，按从开始算起的每一分钟分桶，空的分钟也列出', () => {
    const recorded = empty(1_000);
    recorded.requests.push({ at: 1_000 + 10_000, route: 'GET /a', status: 200, bytes: 1_000, ms: 1, complete: true });
    recorded.pushes.push({ at: 1_000 + 61_000, type: 'session.item.created', bytes: 500 });
    recorded.requests.push({ at: 1_000 + 150_000, route: 'GET /a', status: 200, bytes: 2_000, ms: 1, complete: true });
    const summary = summarize(recorded, 1_000 + 180_000);
    expect(summary.downlink).toEqual({ bytes: 3_500, perMinute: 1_167, byMinute: [1_000, 500, 2_000] });
  });

  it('从收到「变了」到页面更新完：中位数、P90、最大值，另记没等到更新就作废的', () => {
    const recorded = empty();
    recorded.refreshes.push(300, 100, 200, 5_000);
    recorded.droppedRefreshes = 2;
    expect(summarize(recorded, 10_000).coordinatorRefresh).toEqual({
      count: 4,
      dropped: 2,
      ms: { median: 200, p90: 5_000, max: 5_000 },
    });
  });

  it('什么都没记：数都是 0，统计值是 null', () => {
    const summary = summarize(empty(), 0);
    expect(summary.requests).toEqual({ total: 0, perMinute: 0, bytes: 0, wireBytes: 0, routes: [] });
    expect(summary.coordinatorRefresh).toEqual({ count: 0, dropped: 0, ms: { median: null, p90: null, max: null } });
    expect(summary.downlink).toEqual({ bytes: 0, perMinute: 0, byMinute: [] });
  });
});

describe('记录器', () => {
  it('关着时不记，请求原样交出', async () => {
    const time = clock();
    const recorder = testRecorder({ on: false, now: time.now });
    const response = new Response('{}');
    const fetched = await recorder.fetch(async () => response, '/api/workbench');
    expect(fetched).toBe(response);
    recorder.message('{"type":"ping"}');
    expect(recorder.recorded().requests).toEqual([]);
    expect(recorder.recorded().pushes).toEqual([]);
  });

  it('请求：字节数按实际读到的算，耗时到读完为止', async () => {
    const time = clock(1_000);
    const recorder = testRecorder({ on: true, now: time.now });
    const fetched = await recorder.fetch(
      async (input, init) => {
        expect([input, init?.method]).toEqual(['/api/coordinators/crd_1', 'GET']);
        time.move(50);
        // No content-length: what is read counts.
        return streamed(['{"a":', '"ü"}'], time.move, 25, { status: 200, headers: { 'x-api-version': '91' } });
      },
      '/api/coordinators/crd_1',
      { method: 'GET' },
    );
    expect(fetched.headers.get('x-api-version')).toBe('91');
    expect(recorder.recorded().requests).toEqual([]);
    expect(await fetched.json()).toEqual({ a: 'ü' });
    expect(recorder.recorded().requests).toEqual([
      { at: 1_000, route: 'GET /api/coordinators/:crd', status: 200, bytes: 10, ms: 100, complete: true },
    ]);
  });

  it('没有正文的回答（204）当场记下；发不出去的请求记成状态 0，错误照样抛出', async () => {
    const time = clock();
    const recorder = testRecorder({ on: true, now: time.now });
    await recorder.fetch(async () => new Response(null, { status: 204 }), '/api/stream/x/sessions', { method: 'PUT' });
    await expect(
      recorder.fetch(async () => Promise.reject(new TypeError('Failed to fetch')), '/api/workbench'),
    ).rejects.toThrow('Failed to fetch');
    expect(recorder.recorded().requests.map(({ route, status, bytes }) => [route, status, bytes])).toEqual([
      ['PUT /api/stream/:id/sessions', 204, 0],
      ['GET /api/workbench', 0, 0],
    ]);
  });

  it('推送：按种类记 UTF-8 字节数；推送连接每开一条记一次', () => {
    const recorder = testRecorder({ on: true, now: () => 5 });
    recorder.connection();
    recorder.message('{"type":"coordinator.updated","summary":{"title":"中"}}');
    recorder.message('not json');
    expect(recorder.recorded().connections).toBe(1);
    expect(recorder.recorded().pushes).toEqual([
      // 53 characters, 中 is three bytes in UTF-8.
      { at: 5, type: 'coordinator.updated', bytes: 56 },
      { at: 5, type: 'unreadable', bytes: 8 },
    ]);
  });

  it('Coordinator：推送要了一轮补读，到它之后开始的那一轮读完；轮次之前要的都算进这一轮', () => {
    const time = clock();
    const recorder = testRecorder({ on: true, now: time.now });
    recorder.asked('coordinator crd_1');
    time.move(100);
    recorder.asked('coordinator crd_1');
    const end = recorder.round('coordinator crd_1')!;
    // Arrives while the round is on its way: the next round is what shows it.
    time.move(50);
    recorder.asked('coordinator crd_1');
    time.move(250);
    end(true);
    expect(recorder.recorded().refreshes).toEqual([400, 300]);
    const next = recorder.round('coordinator crd_1')!;
    time.move(100);
    next(true);
    expect(recorder.recorded().refreshes).toEqual([400, 300, 350]);
  });

  it('Coordinator：作废的一轮（换了连接、读失败）不算更新完，记作作废；首页列表的轮次不管', () => {
    const recorder = testRecorder({ on: true, now: () => 0 });
    recorder.asked('coordinator crd_1');
    recorder.round('coordinator crd_1')!(false);
    expect(recorder.round('list')).toBeUndefined();
    expect(recorder.recorded().refreshes).toEqual([]);
    expect(recorder.recorded().droppedRefreshes).toBe(1);
  });

  it('没打开的 Coordinator 的推送不算：之后打开它，首轮不带上几分钟前的推送', () => {
    const time = clock();
    const recorder = testRecorder({ on: true, now: time.now });
    for (let i = 0; i < 15; i++) {
      recorder.message(`{"type":"coordinator.updated","rev":${i},"summary":{"id":"crd_1"}}`);
      time.move(4_000);
    }
    const first = recorder.round('coordinator crd_1');
    time.move(300);
    first?.(true);
    expect(recorder.recorded().refreshes).toEqual([]);
    expect(recorder.recorded().pushes).toHaveLength(15);
  });

  it('记得太多时丢最早的，并在汇总里说出来', () => {
    const recorder = testRecorder({ on: true, now: () => 0, limit: 3 });
    for (let i = 0; i < 5; i++) recorder.message(`{"type":"t${i}"}`);
    expect(recorder.recorded().pushes.map((push) => push.type)).toEqual(['t2', 't3', 't4']);
    expect(recorder.recorded().truncated).toBe(true);
  });

  it('打开：从现在算起；关上：已记的不留，之后不记', async () => {
    const time = clock(1_000);
    const recorder = testRecorder({ now: time.now });
    recorder.message('{"type":"ping"}');
    expect(recorder.recorded().pushes).toEqual([]);
    time.set(2_000);
    recorder.turn(true);
    recorder.message('{"type":"ping"}');
    expect(recorder.recorded()).toMatchObject({ startedAt: 2_000, pushes: [{ type: 'ping' }] });
    recorder.turn(false);
    recorder.message('{"type":"ping"}');
    await recorder.fetch(async () => new Response('x'), '/api/workbench');
    expect(recorder.recorded().pushes).toEqual([]);
    expect(recorder.recorded().requests).toEqual([]);
  });

  it('重新开始：清空已记的，从现在算起', () => {
    const time = clock(1_000);
    const recorder = testRecorder({ on: true, now: time.now });
    recorder.message('{"type":"ping"}');
    time.set(9_000);
    recorder.reset();
    expect(recorder.recorded()).toEqual(empty(9_000));
  });
});

describe('响应体没读完', () => {
  /** A body that sends `first` and then breaks the way the tunnel's does, with the failure marked. */
  function breaking(first: string) {
    const failure = new OutcomeUnknownError('tunnel_closed');
    let pulls = 0;
    const response = new Response(
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (pulls++ === 0) controller.enqueue(new TextEncoder().encode(first));
            else controller.error(new TypeError('network error'));
          },
        },
        { highWaterMark: 0 },
      ),
      { status: 200 },
    );
    markBodyFailure(response, () => failure);
    return { response, failure };
  }

  it('中途断了：交出去的回答照样说出断的原因（隧道标记的 OutcomeUnknownError），不是引擎的 TypeError', async () => {
    const recorder = testRecorder({ on: true, now: () => 0 });
    const { response, failure } = breaking('{"a');
    const wrapped = await recorder.fetch(async () => response, '/api/issues', { method: 'POST' });
    const error = await wrapped.json().catch((e: unknown) => bodyFailure(wrapped, e));
    expect(error).toBe(failure);
  });

  it('中途断了：照样记下，字节是读到的，记作没读完', async () => {
    const time = clock();
    const recorder = testRecorder({ on: true, now: time.now });
    const wrapped = await recorder.fetch(async () => breaking('{"a').response, '/api/workbench');
    time.move(40);
    await wrapped.text().catch(() => undefined);
    expect(recorder.recorded().requests).toEqual([
      { at: 0, route: 'GET /api/workbench', status: 200, bytes: 3, ms: 40, complete: false },
    ]);
  });

  it('读的一方取消（预览超了上限、下载取消）：照样记下，记作没读完', async () => {
    const time = clock();
    const recorder = testRecorder({ on: true, now: time.now });
    const wrapped = await recorder.fetch(
      async () => streamed(['abcd', 'efgh', 'ijkl'], time.move),
      '/api/issues/iss_1/files/fil_1',
    );
    const reader = wrapped.body!.getReader();
    await reader.read();
    time.move(10);
    await reader.cancel('too big');
    expect(recorder.recorded().requests).toEqual([
      { at: 0, route: 'GET /api/issues/:iss/files/:fil', status: 200, bytes: 4, ms: 10, complete: false },
    ]);
  });

  it('汇总里按路由数没读完的；耗时只算读完的', () => {
    const recorded = empty();
    recorded.requests.push(
      { at: 0, route: 'GET /a', status: 200, bytes: 10, ms: 100, complete: true },
      { at: 0, route: 'GET /a', status: 200, bytes: 3, ms: 9_000, complete: false },
    );
    expect(summarize(recorded, 60_000).requests.routes[0]).toMatchObject({
      count: 2,
      incomplete: 1,
      bytes: { total: 13 },
      ms: { median: 100, p90: 100, max: 100 },
    });
  });
});

describe('汇总的规模', () => {
  it('五万条记录（上限）一次汇总完，各数都对', () => {
    const recorded = empty();
    for (let i = 0; i < 50_000; i++)
      recorded.requests.push({ at: i, route: i % 2 ? 'GET /a' : 'GET /b', status: 200, bytes: i, ms: i, complete: true });
    for (let i = 0; i < 50_000; i++) recorded.refreshes.push(i);
    const summary = summarize(recorded, 60_000);
    expect(summary.requests.routes.map((route) => [route.route, route.count])).toEqual([
      ['GET /a', 25_000],
      ['GET /b', 25_000],
    ]);
    expect(summary.requests.routes[0]!.ms.max).toBe(49_999);
    expect(summary.coordinatorRefresh.ms.max).toBe(49_999);
  });
});

describe('导出里不带 ID、名字和查询值', () => {
  it.each([
    ['GET', '/api/coordinators/crd_1/workers/auth_fix/items?session=1', 'GET /api/coordinators/:crd/workers/:name/items?session'],
    ['GET', '/api/coordinators/crd_1/workers/items/items', 'GET /api/coordinators/:crd/workers/:name/items'],
    ['GET', '/api/cli/authorizations/ABCD-2345', 'GET /api/cli/authorizations/:id'],
    ['GET', '/api/prompts/reporter', 'GET /api/prompts/:id'],
    ['GET', '/api/devices/zzz_secret/agents', 'GET /api/devices/:id/agents'],
    ['GET', '/api/workbench?secret-key=1&limit=2', 'GET /api/workbench?:key&limit'],
    ['GET', '/api/deck/attention?projectId=prj_secret', 'GET /api/deck/attention?:key'],
    ['GET', '/api/deck/issue-events?projectId=prj_secret', 'GET /api/deck/issue-events?:key'],
    ['GET', '/api/deck/stats?projectId=prj_secret', 'GET /api/deck/stats?:key'],
    ['PUT', '/api/deck/issues/iss_secret/planned', 'PUT /api/deck/issues/:iss/planned'],
  ])('%s %s', (method, url, pattern) => {
    expect(routePattern(method, url)).toBe(pattern);
  });

  it.each([
    ['/coordinators/crd_01K6A8Q2ZB?worker=billing-refactor&vibench-record=on', '/coordinators/:crd?vibench-record&worker'],
    ['/v1/issues/iss_01K6A8?session=ses_01K6A8', '/v1/issues/:iss?session'],
    ['/account/cli/authorize?code=ABCD-2345', '/account/cli/authorize?code'],
    ['/herdr/dsp_1/w3%3Ap7', '/herdr/:dsp/:id'],
    ['/projects/prj_secret', '/projects/:prj'],
  ])('页面 %s', (page, pattern) => {
    expect(pagePattern(page)).toBe(pattern);
  });

  it('API client 和页面地址里写死的每一段都认得（新加了路由就在 ROUTE_WORDS 里补上，否则那一段显示成占位）', () => {
    const words = new Set<string>();
    const client = readFileSync(new URL('../src/lib/api/client.ts', import.meta.url), 'utf8');
    for (const match of client.matchAll(/(?:\/api|\})((?:\/(?:[a-z][a-z-]*|\$\{[^}]*\}))+)/g))
      for (const segment of match[1]!.split('/')) if (segment && !segment.startsWith('${')) words.add(segment);
    for (const match of client.matchAll(/'((?:\/[a-z][a-z-]*)+)'/g))
      for (const segment of match[1]!.split('/')) if (segment) words.add(segment);
    const paths = readFileSync(new URL('../src/app/paths.ts', import.meta.url), 'utf8');
    for (const match of paths.matchAll(/[`'](\/[a-z0-9/-]*)/g))
      for (const segment of match[1]!.split('/')) if (segment) words.add(segment);
    expect([...words].filter((word) => !ROUTE_WORDS.has(word))).toEqual([]);
  });

  it('对任何地址：样式里每一段要么是认得的字、要么是占位，查询只剩认得的参数名，随机的值一个都不出现', () => {
    const random = seeded(20261207);
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789_-';
    // At least one digit: never a word of the allowlist, nor a piece of a placeholder.
    const secret = () =>
      Array.from({ length: 6 + random.int(10) }, () => random.pick([...alphabet])).join('') + random.int(9);
    const words = [...ROUTE_WORDS];
    const prefixes = ['crd', 'as', 'ses', 'iss', 'zzz', 'auth'];
    for (let run = 0; run < 500; run++) {
      const secrets: string[] = [];
      const take = (value: string) => (secrets.push(value), value);
      const segments = Array.from({ length: 1 + random.int(6) }, () => {
        switch (random.int(3)) {
          case 0:
            return random.pick(words);
          case 1:
            return take(secret());
          case 2:
            return `${random.pick(prefixes)}_${take(secret())}`;
          default:
            return 'workers';
        }
      });
      const query = Array.from({ length: random.int(3) }, () =>
        random.int(1) ? `${random.pick([...QUERY_NAMES])}=${take(secret())}` : `${take(secret())}=${take(secret())}`,
      );
      const url = `/${segments.map(encodeURIComponent).join('/')}${query.length ? `?${query.join('&')}` : ''}`;
      for (const pattern of [routePattern('GET', url), pagePattern(url)]) {
        for (const value of secrets) expect(pattern, url).not.toContain(value);
        const [path, search = ''] = pattern.replace(/^GET /, '').split('?');
        for (const segment of path!.split('/').filter(Boolean))
          expect(ROUTE_WORDS.has(segment) || /^:[a-z]+$/.test(segment), `${url} → ${pattern}`).toBe(true);
        for (const name of search.split('&').filter(Boolean))
          expect(QUERY_NAMES.has(name) || name === ':key', `${url} → ${pattern}`).toBe(true);
      }
    }
  });
});

describe('导出的 JSON', () => {
  it('页面地址同样只留样式：导出的整段 JSON 里找不到 ID、Worker 名和查询值', async () => {
    const recorder = testRecorder({ on: true, now: () => 0 });
    await recorder.fetch(async () => new Response('{}'), '/api/coordinators/crd_01SECRET1/workers/auth_fix9/items?session=7');
    await recorder.fetch(async () => new Response('{}'), '/api/cli/authorizations/ABCD-2345');
    const json = JSON.stringify(
      recordExport(recorder.summary(), {
        mode: 'hosted',
        build: 'abc',
        page: '/coordinators/crd_01SECRET1?worker=billing-refactor9&question=3',
        userAgent: 'iPhone',
        exportedAt: new Date(0),
      }),
    );
    for (const value of ['01SECRET1', 'auth_fix9', 'billing-refactor9', 'ABCD-2345', 'session=7', 'question=3'])
      expect(json).not.toContain(value);
    expect(json).toContain('"page":"/coordinators/:crd?question&worker"');
  });

  it('汇总之前写明是哪个页面、哪个构建、什么时候从什么时候记起', () => {
    const recorded = empty(1_000);
    recorded.requests.push({ at: 2_000, route: 'GET /a', status: 200, bytes: 10, ms: 5, complete: true });
    const summary = { ...testRecorder({}).summary(), ...summarize(recorded, 121_000) };
    const exported = recordExport(summary, {
      mode: 'hosted',
      build: 'abc',
      page: '/coordinators/crd_1',
      userAgent: 'iPhone',
      exportedAt: new Date('2026-12-07T10:02:00.000Z'),
    });
    expect(exported).toMatchObject({
      recorder: 1,
      mode: 'hosted',
      build: 'abc',
      page: '/coordinators/:crd',
      userAgent: 'iPhone',
      startedAt: '2026-12-07T10:00:00.000Z',
      exportedAt: '2026-12-07T10:02:00.000Z',
      durationMs: 120_000,
      requests: { total: 1 },
    });
    expect(JSON.parse(JSON.stringify(exported))).toEqual(exported);
  });
});
