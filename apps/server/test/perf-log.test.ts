import { expect, it } from '@vibench/test-kit';
import { type LogLine, parseLine, printReport, readReport, routeOf } from '../src/cli/perf-log.ts';

const START = Date.parse('2026-12-22T03:00:00.000Z');

/** A line as the file has it: launchd's time, then the logger's JSON. */
function line(after: number, message: string, fields: Record<string, unknown>): LogLine {
  const ts = new Date(START + after).toISOString();
  return parseLine(`${ts} ${JSON.stringify({ ts, level: 'info', message, ...fields })}`)!;
}
const web = (after: number, access: string) => line(after, 'web', { access });

it('按路由归到一起，参数最少的优先；不在契约里的把 ID 换掉', () => {
  expect(routeOf('GET', '/api/coordinators/crd_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A')).toBe('GET /api/coordinators/:id');
  expect(routeOf('GET', '/api/deck/coordinators')).toBe('GET /api/deck/coordinators');
  expect(routeOf('GET', '/api/gone/crd_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A/x')).toBe('GET /api/gone/:id/x');
  expect(routeOf('GET', '/assets/index-abc.js')).toBe('GET /assets/*');
  expect(routeOf('GET', '/c/crd_1')).toBe('GET （页面）');
  expect(parseLine('    at receive (gateway.ts:1:1)')).toBeUndefined();
  expect(parseLine('2026-12-22T03:00:00.000Z {broken')).toBeUndefined();
});

it('每个接口的次数、分位、最长和总耗时，按总耗时排；推送通道不算，局域网的行带来源地址也认得', () => {
  const lines = [
    ...Array.from({ length: 100 }, (_, i) => web(i * 10, `GET /api/coordinators 200 ${i + 1}ms`)),
    web(2000, 'GET /api/deck/stats 200 7ms 192.168.1.40'),
    web(2001, 'GET /api/stream 200 14177157ms'),
  ];
  const { web: routes, tunnel, inferred } = readReport(lines.toReversed());
  expect(routes).toEqual([
    { route: 'GET /api/coordinators', count: 100, p50: 51, p95: 96, p99: 100, max: 100, totalMs: 5050 },
    { route: 'GET /api/deck/stats', count: 1, p50: 7, p95: 7, p99: 7, max: 7, totalMs: 7 },
  ]);
  expect(tunnel).toEqual([]);
  expect(inferred).toEqual([]);
});

it('隧道的行单独统计，带处理、压缩、大小和没发完的次数', () => {
  const { tunnel, web: routes } = readReport([
    line(0, 'tunnel', { access: 'GET /api/coordinators/:id 200 900ms', handleMs: 150, gzipMs: 12, bytes: 20480 }),
    line(1, 'tunnel', { access: 'GET (no route) - 3ms', bytes: 0, cut: true }),
  ]);
  expect(routes).toEqual([]);
  expect(tunnel).toMatchObject([
    { route: 'GET /api/coordinators/:id', count: 1, max: 900, handleP50: 150, gzipP50: 12, kbP50: 20, cut: 0 },
    { route: 'GET (no route)', count: 1, max: 3, cut: 1 },
  ]);
});

it('停顿：Server 自己记的按名字汇总；没有记录的旧日志从「一段没有日志，然后一批等过的请求」推断', () => {
  const stalled = (after: number, ms: number, work: object[], unnamedMs: number) =>
    line(after, 'main thread stalled', { ms, cpuMs: ms, pageReads: 0, load: 3, work, unnamedMs, open: [] });
  const detail = { name: 'GET /api/coordinators/:id', ms: 500, count: 2 };
  const report = readReport([
    web(0, 'GET /api/deck/stats 200 1ms'),
    // 3 s of nothing, then two that had waited and one that had not.
    web(3000, 'GET /api/coordinators/crd_1 200 2900ms'),
    web(3010, 'GET /api/deck/stats 200 800ms'),
    web(3020, 'GET /api/version 200 1ms'),
    // Nothing for a while and nobody waiting: idle.
    web(9000, 'GET /api/version 200 1ms'),
    // Longer than the gap before it: it waited for a device.
    web(10_000, 'GET /api/devices/dsp_1/agents 200 5400ms'),
    stalled(20_000, 520, [detail], 80),
    stalled(30_000, 6000, [detail, { name: 'tick sessions', ms: 100, count: 1 }], 5500),
  ]);
  expect(report.inferred.map(({ at, ms, names }) => [at - START, ms, names])).toEqual([
    [3000, 2900, ['GET /api/coordinators/:id', 'GET /api/deck/stats']],
    [10_000, 1000, ['GET /api/devices/:id/agents']],
  ]);
  expect(report.recorded.stalls.map(({ ms }) => ms)).toEqual([520, 6000]);
  expect(report.recorded.byName).toEqual([
    { name: '（没有名字）', stalls: 1, ms: 5500 },
    { name: 'GET /api/coordinators/:id', stalls: 2, ms: 1000 },
    { name: 'tick sessions', stalls: 1, ms: 100 },
  ]);
  const text = printReport(report, false);
  expect(text).toContain('0.4 秒以上 2 次');
  expect(text).toContain('5 秒以上 1 次');
  expect(text).toContain('1 秒以上 1 次');
  expect(text).not.toContain('读盘');
});

it('最长停顿里即使工作很多也列出读盘和等 CPU 的时间', () => {
  const work = Array.from({ length: 8 }, (_, i) => ({ name: 'job' + i, count: 1, ms: 50 }));
  const report = readReport([
    line(1000, 'main thread stalled', {
      ms: 1000,
      cpuMs: 300,
      pageReads: 0,
      diskReadMb: 7.2,
      coreWaitMs: 0,
      load: 3,
      work,
      unnamedMs: 600,
      open: [],
    }),
  ]);
  const text = printReport(report, false);
  expect(text).toContain('读盘 7.2 MB');
  expect(text).toContain('等 CPU 0ms');
  expect(text).toContain('1 秒以上 1 次');
});
