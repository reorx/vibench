import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import { HttpTunnel } from '../src/relay/http-tunnel.ts';
import { createTunnelDispatch } from '../src/relay/ingress.ts';
import { expect, it, vi } from '@vibench/test-kit';
import { readRecords, StallWatch, type SlowRecord } from '@vibench/perf';
import { IssueService } from '../src/domain/issue-service.ts';
import { AppError } from '../src/errors.ts';
import { RequestTiming } from '../src/http/web-entry.ts';
import { recordErrors } from '../src/logger.ts';
import { createIssue, removeAfter, startTestServer, waitFor } from './support/harness.ts';
import { hostedServer, registerDevice } from './support/passkeys.ts';

const dir = () => removeAfter(mkdtempSync(join(tmpdir(), 'perf-')));
const header = 'server-timing';
const safe =
  /^(?:handle|receive|save|device|gzip);dur=\d+(?:\.\d+)?(?:, *(?:handle|receive|save|device|gzip);dur=\d+(?:\.\d+)?)*$/;

it('睡醒跨日后请求按开始时刻存档，停顿和页面按系统钟对时', async () => {
  const perfDir = dir();
  const at = Date.UTC(2026, 11, 27, 23, 59, 59);
  let wall = at,
    mono = 0;
  const stalls = new StallWatch({ warn() {} }, () => mono);
  const server = await startTestServer({ perfDir }, undefined, { stalls, perfNow: () => wall });
  const perf = server.runtime.perf!;
  const op = perf.recorder.begin('request', 'GET /api/projects');
  wall += 1800000;
  mono += 500;
  stalls.check();
  op.end();
  perf.page.receive([['opening', 500, 500, 500, 0, 0, 0, 0, 0, 0]], 'w');
  await server.close();
  const rows = await readRecords(perfDir);
  expect(rows.find((r) => r.kind === 'request' && r.name === 'GET /api/projects')).toMatchObject({ at, ms: 500 });
  expect(rows.find((r) => r.kind === 'stall')).toMatchObject({ at: wall, ms: 400 });
  expect(rows.find((r) => r.kind === 'page')).toMatchObject({ at: wall - 500 });
});

it('默认关闭，写文件失败只报一次，请求仍成功', async () => {
  const off = await startTestServer();
  expect((await off.api.get('/api/projects')).headers.has(header)).toBe(false);
  const perfDir = join(dir(), 'file');
  writeFileSync(perfDir, '');
  const warn = vi.fn();
  const server = await startTestServer({ perfDir }, undefined, { logger: { info() {}, error() {}, warn } });
  expect((await server.api.get('/api/projects')).status).toBe(200);
  await server.close();
  expect(warn.mock.calls.filter(([msg]) => msg === 'performance recording stopped')).toHaveLength(1);
});

it('经隧道只给登录后的普通请求写段名和用时，登录、配对都没有', async () => {
  const server = await hostedServer({ perfDir: dir() });
  expect((await server.api.login()).headers.has(header)).toBe(false);
  const { device } = await registerDevice(server);
  expect((await device.request('POST', '/api/auth/passkey/login/options')).headers.has(header)).toBe(false);
  expect((await device.request('POST', '/api/passkey-links')).headers.has(header)).toBe(false);
  expect((await device.request('GET', '/api/devices/pairings/private')).headers.has(header)).toBe(false);
  expect((await device.request('GET', '/api/projects')).headers.get(header)).toMatch(safe);
});

it('隧道上传第一块前的等待归处理，中途取消保留已收字节和接收时长', async () => {
  let now = 0;
  const perfDir = dir();
  const server = await hostedServer({ perfDir }, { perfNow: () => now });
  const { device } = await registerDevice(server);
  const { promise, resolve } = Promise.withResolvers<void>();
  const tunnel = new HttpTunnel({
    context: device.auth,
    dispatch: server.runtime.tunnel.dispatch,
    versions: { apiVersion: API_VERSION, tunnelVersion: TUNNEL_VERSION, build: 'test', dispatcherProtocolVersion: 1 },
    close() {},
    send(frame) {
      if (frame.kind === 'credit') resolve();
    },
  });
  try {
    const cookie = [...device.cookies].map(([k, v]) => k + '=' + v).join('; ');
    tunnel.receive({
      kind: 'request',
      id: 1,
      method: 'POST',
      path: '/api/attachments?name=private.png',
      headers: [
        ['cookie', cookie],
        ['content-length', '12'],
      ],
      apiVersion: API_VERSION,
      tunnelVersion: TUNNEL_VERSION,
    });
    await promise;
    now = 40;
    tunnel.receive({ kind: 'body', direction: 'request', id: 1, size: 2 }, Uint8Array.of(1, 2));
    now = 200;
    tunnel.receive({ kind: 'cancel', id: 1, reason: 'aborted' });
  } finally {
    tunnel.close();
  }
  await server.close();
  const rows = (await readRecords(perfDir)).filter(
    (r): r is SlowRecord => r.kind === 'request' && r.name === 'POST /api/attachments',
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ via: 't', ms: 200, bytes: 2, cut: true });
  expect(rows[0]!.spans).toContainEqual(['receive', 40, 160, -1]);
});

it('压缩只补已有计时头，既不带自定义头也不把发送时间算进去', async () => {
  const server = await hostedServer({ perfDir: dir() });
  const { device } = await registerDevice(server);
  for (const timed of [true, false]) {
    const dispatch = createTunnelDispatch(
      () =>
        Response.json(
          { text: 'x'.repeat(2048) },
          {
            headers: {
              'x-private': 'a name',
              ...(timed ? { 'server-timing': 'handle;dur=42' } : {}),
            },
          },
        ),
      'https://i.vibench.dev',
    );
    const res = await dispatch(
      {
        kind: 'request',
        id: 2,
        method: 'GET',
        path: '/api/projects',
        headers: [['accept-encoding', 'gzip']],
        apiVersion: API_VERSION,
        tunnelVersion: TUNNEL_VERSION,
      },
      undefined,
      new AbortController().signal,
      device.auth,
    );
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(res.headers.has('x-private')).toBe(false);
    if (timed) expect(res.headers.get(header)).toMatch(/^handle;dur=42, *gzip;dur=\d+\.\d+$/);
    else expect(res.headers.has(header)).toBe(false);
  }
});

it('等设备时另一个请求做了保存，只记一次占用，各自的段和 SQL 不串', async () => {
  let now = 0;
  const perfDir = dir();
  const stalls = new StallWatch(
    { warn() {} },
    () => now,
    () => ({
      cpuMs: now / 10,
      runnableMs: now / 5,
      pageReads: 0,
      diskBytes: now * 10000,
    }),
  );
  const server = await startTestServer({ perfDir }, undefined, { stalls, perfNow: () => now });
  const dispatcher = await server.connectDispatcher();
  const release = dispatcher.hold('repo.validate');
  const creating = server.api.post('/api/projects', { path: '/private/directory' });
  await waitFor(() => dispatcher.commandsNamed('repo.validate').length === 1, 'repo.validate');
  now = 500;
  stalls.check();
  const original = IssueService.prototype.uploadAttachment;
  const spy = vi.spyOn(IssueService.prototype, 'uploadAttachment').mockImplementation(function (
    this: IssueService,
    input,
  ) {
    server.runtime.db.$client.prepare('SELECT 1 AS only_in_save').get();
    now += 1200;
    return original.call(this, input);
  });
  try {
    const response = await fetch(server.url + '/api/attachments?name=test.txt', {
      method: 'POST',
      headers: server.api.headers(),
      body: 'file',
    });
    await response.text();
    expect(response.status).toBe(201);
    expect(response.headers.get(header)).toContain('save;dur=1200');
  } finally {
    spy.mockRestore();
  }
  stalls.check();
  now = 2000;
  release();
  const response = await creating;
  expect(response.headers.get(header)).toContain('device;dur=2000');
  await server.close();
  const rows = await readRecords(perfDir);
  const requests = rows.filter((r): r is SlowRecord => r.kind === 'request');
  const project = requests.find((r) => r.name === 'POST /api/projects')!;
  expect(project.blocked).toContainEqual([500, 1200, 'POST /api/attachments']);
  expect(project.spans).toContainEqual(['device', 0, 2000, -1, 'repo.validate']);
  const upload = requests.find((r) => r.name === 'POST /api/attachments')!;
  expect(upload.spans).toContainEqual(['save', 0, 1200, -1]);
  expect(upload.sql.length).toBeGreaterThan(0);
  expect(upload.sql).not.toEqual(project.sql);
  const stall = rows.find((r) => r.kind === 'stall' && r.ms >= 1000);
  expect(stall).toMatchObject({ diskReadMb: 12, coreWaitMs: 120 });
  expect(stall?.kind === 'stall' && stall.sql.length).toBeGreaterThan(0);
});

it('主线程在工作里停住时，记录计算时间、工作名和 SQL，原有日志不改', async () => {
  const perfDir = dir();
  let now = 0;
  const warn = vi.fn();
  const stalls = new StallWatch(
    { warn },
    () => now,
    () => ({ cpuMs: now, diskBytes: 0, runnableMs: now, pageReads: 0 }),
  );
  const server = await startTestServer({ perfDir }, undefined, { stalls, perfNow: () => now });
  stalls.check();
  stalls.run('tick sessions', () => {
    for (let i = 0; i < 7; i++) server.runtime.db.$client.prepare('SELECT ' + i).get();
    now += 1300;
  });
  stalls.check();
  expect(warn).toHaveBeenCalledWith('main thread stalled', expect.objectContaining({ ms: 1200, cpuMs: 1300 }));
  await server.close();
  const rows = await readRecords(perfDir);
  const stall = rows.find((r) => r.kind === 'stall')!;
  expect(stall).toMatchObject({
    ms: 1200,
    diskReadMb: 0,
    cpuMs: 1300,
    work: [{ name: 'tick sessions', count: 1, ms: 1300 }],
  });
  expect(stall.sql).toHaveLength(5);
  expect(rows.find((r) => r.kind === 'minute')?.work['tick sessions']).toEqual([1, 1300, 1300]);
});

it('拒绝未读完的正文只算一次接收，两个并行命令只算一次重叠', async () => {
  let now = 0;
  const server = await startTestServer({ perfDir: dir() }, undefined, { perfNow: () => now });
  const recorder = server.runtime.perf!.recorder;
  const op = recorder.begin('request', 'POST /api/attachments');
  const request = new RequestTiming(op);
  request.firstByte();
  now = 50;
  expect(request.handledHeader()).toBe('receive;dur=50.00');
  now = 90;
  request.finish(false, 8);
  expect(op.spans).toEqual([
    ['receive', 0, 50, -1],
    ['send', 50, 40, -1],
  ]);
  const other = recorder.begin('request', 'GET /api/projects');
  const parallel = new RequestTiming(other);
  other.span('device', 0, 170, -1, 'fs.stat');
  other.span('device', 50, 150, -1, 'repo.validate');
  now += 200;
  expect(parallel.handledHeader()).toBe('device;dur=200.00');
  parallel.finish(false);
  expect(other.spans.filter((s) => s[3] !== -1)).toHaveLength(2);
});

it('版本闸门直接返回的错误也有错误码，同一路由的 409 只计请求次数', async () => {
  const perfDir = dir();
  const server = await startTestServer({ perfDir });
  for (const value of ['', 'invalid', String(API_VERSION - 1)]) {
    const response = await fetch(server.url + '/api/projects', {
      headers: value ? { ...server.api.headers(), 'X-Vibench-Api-Version': value } : {},
    });
    await response.text();
  }
  await server.close();
  const minute = (await readRecords(perfDir)).find((r) => r.kind === 'minute')!;
  expect(minute.err.map((e) => [e.operation, e.code, e.count, e.total])).toEqual([
    ['GET /api/projects', 'version_required', 1, 3],
    ['GET /api/projects', 'invalid_version', 1, 3],
  ]);
});

it('按路由和错误码数 500，不数 409，日志原文照发但不写进记录', async () => {
  const perfDir = dir();
  const error = vi.fn();
  const server = await startTestServer({ perfDir }, undefined, { logger: { info() {}, warn() {}, error } });
  const spy = vi
    .spyOn(IssueService.prototype, 'uploadAttachment')
    .mockImplementationOnce(() => {
      throw new AppError(409, 'project_exists', 'private conflict');
    })
    .mockImplementationOnce(() => {
      throw Error('private exception');
    });
  try {
    for (const status of [409, 500]) {
      const response = await fetch(server.url + '/api/attachments?name=test.txt', {
        method: 'POST',
        headers: server.api.headers(),
        body: 'file',
      });
      await response.text();
      expect(response.status).toBe(status);
    }
  } finally {
    spy.mockRestore();
  }
  await server.close();
  expect(error).toHaveBeenCalledWith('request failed', expect.objectContaining({ error: 'Error: private exception' }));
  const rows = await readRecords(perfDir);
  expect(JSON.stringify(rows)).not.toContain('private exception');
  const errors = rows.find((r) => r.kind === 'minute')!.err;
  expect(errors.filter((e) => e.message === 'HTTP error')).toEqual([
    expect.objectContaining({ operation: 'POST /api/attachments', code: 'internal_error', count: 1, total: 2 }),
  ]);
  expect(errors).toContainEqual(expect.objectContaining({ message: 'request failed', total: 2 }));
});

it('定时检查退栈后才报错，分母仍是本分钟这项工作的次数', async () => {
  const stalls = new StallWatch({ warn() {} });
  const server = await startTestServer({ perfDir: dir() }, undefined, { stalls });
  const perf = server.runtime.perf!;
  const logger = recordErrors({ info() {}, warn() {}, error() {} }, perf.recorder);
  for (let i = 0; i < 3; i++) stalls.run('tick sessions', () => {});
  logger.error('the sessions tick failed', { error: '/private/log' });
  expect(perf.minute().err).toContainEqual(expect.objectContaining({ operation: 'tick sessions', count: 1, total: 3 }));
});

it('六小时到了等一个没有请求的分钟，才统计对象', async () => {
  let now = 0;
  const perfDir = dir();
  const server = await startTestServer({ perfDir }, undefined, { perfNow: () => now });
  const perf = server.runtime.perf!;
  now += 6 * 3600000;
  expect(perf.minute().objects).toBeUndefined();
  now += 60000;
  const idle = perf.minute();
  expect(idle.objects?.Object).toBeGreaterThan(0);
  expect(idle.memMb).toBeGreaterThan(0);
  expect(idle.heapMb).toBeGreaterThan(0);
  now += 60000;
  expect(perf.minute().objects).toBeUndefined();
});

it('真实请求里随机的名字、路径、标题、正文、ID 和报错不出现在头或文件', async () => {
  const perfDir = dir();
  const server = await startTestServer({ perfDir });
  const dispatcher = await server.connectDispatcher();
  const secrets: string[] = [];
  await fc.assert(
    fc.asyncProperty(fc.uuid(), fc.uuid(), fc.uuid(), fc.uuid(), async (id, name, title, description) => {
      const path = '/private/' + id;
      const res = await server.api.post('/api/projects', { path, name });
      expect(res.status).toBe(201);
      const project = res.body.project.id;
      const issue = await createIssue(server, project, { title, description });
      secrets.push(id, name, title, description, project, issue.id);
      const missing = await server.api.get('/api/issues/' + id);
      expect(missing.status).toBe(404);
      for (const r of [res, missing, await server.api.get('/api/issues/' + issue.id)]) {
        expect(r.headers.get(header)).toMatch(safe);
        expect(r.headers.get(header)).not.toContain(id);
      }
      for (const code of ['path_not_found', 'not_a_file', 'internal_error']) {
        dispatcher.on('fs.stat', () => ({
          kind: 'result',
          name: 'fs.stat',
          ok: false,
          error: { code, message: id },
        }));
        await server.runtime.gateway.sendCommand('dsp_macmini', 'fs.stat', { path });
      }
    }),
    { seed: 252, numRuns: 6 },
  );
  await server.close();
  const rows = await readRecords(perfDir);
  const raw = readdirSync(perfDir)
    .map((file) => readFileSync(join(perfDir, file), 'utf8'))
    .join('\n');
  for (const secret of secrets) expect(raw).not.toContain(secret);
  const minute = rows.find((r) => r.kind === 'minute')!;
  expect(minute.cmd['fs.stat']?.[0]).toBe(18);
  expect(minute.err.filter((e) => e.operation === 'fs.stat')).toEqual([
    expect.objectContaining({ code: 'internal_error', count: 6, total: 18 }),
  ]);
  expect(minute.err).toContainEqual(
    expect.objectContaining({ operation: 'GET /api/issues/:issueId', count: 6, total: 12 }),
  );
});
