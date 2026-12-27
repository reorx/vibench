import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from '@vibench/test-kit';
import { readRecords, type SlowRecord } from '@vibench/perf';
import { RequestTiming } from '../src/http/web-entry.ts';
import { removeAfter, startTestServer } from './support/harness.ts';

const path = '/api/perf/page';

it('隧道等第一块的往返归页面网络，首块后的接收和保存仍算在 Server，各段与总时间相等', async () => {
  let now = 0;
  const server = await startTestServer(
    { perfDir: removeAfter(mkdtempSync(join(tmpdir(), 'page-upload-'))) },
    undefined,
    { perfNow: () => now },
  );
  const timing = new RequestTiming(server.runtime.perf!.recorder.begin('request', 'POST /api/attachments'));
  now = 3;
  timing.waitForBody();
  now += 300;
  timing.firstByte();
  now += 11;
  timing.received(100);
  timing.save(() => (now += 4));
  now += 2;
  const fields = Object.fromEntries(
    timing
      .handledHeader()
      .split(', ')
      .map((field) => {
        const [name, value] = field.split(';dur=');
        return [name, Number(value)];
      }),
  );
  expect(fields).toEqual({ handle: 5, receive: 11, save: 4 });
  const request = now + 300;
  const road = request - fields.handle! - fields.receive! - fields.save!;
  expect(road).toBe(600);
  expect(road + 5 + 11 + 4 + 16).toBe(request + 16);
  timing.finish(false);
  await server.close();
});

it('先验证登录，按字节限制 16 KiB，停用性能记录也一样', async () => {
  const server = await startTestServer();
  const tooBig = ['字'.repeat(5500)];
  expect((await server.anonymous().post(path, tooBig)).status).toBe(401);
  expect((await server.api.post(path, tooBig)).status).toBe(413);
  expect((await server.api.post(path, ['x'.repeat(16380)])).status).toBe(204);
});

it('只写已知操作、路由和数字，按主机时钟倒推，关机刷出快操作样本', async () => {
  const perfDir = removeAfter(mkdtempSync(join(tmpdir(), 'page-perf-')));
  const now = 1_798_250_405_000;
  const server = await startTestServer({ perfDir }, undefined, { perfNow: () => now });
  const res = await server.api.post(path, [
    ['upload', 1000, 630, 600, 10, 1, 2, 3, 4, 10],
    ['search', 200, 25, 20, 5, 0, 0, 0, 0, 0],
    ['route', 'GET /api/coordinators/:id', 2],
    ['error', 'TypeError', 1234, 3],
    ['event', 2, 80, 64],
    ['private', 500, 500, 500, 0, 0, 0, 0, 0, 0],
    ['route', 'GET /api/private', 1],
    ['route', 'POST /api/perf/page', 1],
    ['error', 'private', 0, 1],
    ['error', 'Error', 'private', 1],
    ['search', 500, 500, -1, 0, 0, 0, 0, 0, 0],
    null,
  ]);
  expect(res.status).toBe(204);
  expect(res.body).toBeUndefined();
  await server.close();
  const rows = (await readRecords(perfDir)).filter((r) => r.source === 'page');
  expect(JSON.stringify(rows)).not.toContain('private');
  const minute = rows.find((r) => r.kind === 'minute')!;
  expect(minute.work).toEqual({ upload: [1, 630, 630], search: [1, 25, 25], event: [2, 80, 64] });
  expect(Object.keys(minute.req)).toEqual(['w GET /api/coordinators/:id']);
  expect(Object.values(minute.req)[0]![0]).toBe(2);
  expect(minute.err).toMatchObject([{ name: 'TypeError', count: 3 }]);
  const slow = rows.filter((r): r is SlowRecord => r.kind === 'page');
  expect(slow).toHaveLength(2);
  expect(slow).toContainEqual(expect.objectContaining({ name: 'search', ms: 25 }));
  const upload = slow.find((r) => r.name === 'upload')!;
  expect(upload.at).toBe(now - 1000);
  expect(upload.spans.reduce((n, s) => n + s[2], 0)).toBe(630);
  expect(upload.spans).toContainEqual(['road', 0, 600, -1]);
});
