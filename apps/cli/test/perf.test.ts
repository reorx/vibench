import { expect, it } from 'bun:test';
import { aggregate, output, workerReadings } from '../src/perf/index.ts';
import { render } from '../src/perf/report.ts';
import { parseLine } from '@vibench/server/src/cli/perf-log.ts';

it('counts directly recorded pauses from 400 ms even without a waiting request', () => {
  const lines = [399, 400].map((ms, i) => ({
    at: i * 3600000,
    message: 'main thread stalled',
    fields: { ms, cpuMs: 0, pageReads: 0, work: [] },
  }));
  const data = aggregate([], lines, 0, 3600001);
  expect(data.targets[0]).toMatchObject({ name: 'Server 直接记录的停顿（每小时，至少 0.4 秒）', value: 1 });
  expect(render([data])).toContain('即使没有请求在等待，Server 直接记录的停顿也算在内。');
});

it('没有完整分钟时不从旧日志重复计数，终端和报告都列覆盖范围', () => {
  const hit = { at: 500, kind: 'stallHit' as const, source: 'server' as const, v: '1.8.0', ms: 460 };
  const lines = [{ at: 500, message: 'main thread stalled', fields: { ms: 460, work: [] } }];
  const data = aggregate([hit], lines, 0, 1000);
  expect(data.slow).toEqual([]);
  expect(JSON.parse(output(data, '', [], true)).coverage).toMatchObject({ stalls: 1, minutes: 0, hours: 0 });
  expect(data.targets[0]!.missed).toBeNull();
  for (const result of [output(data, '', [], false), output(data, 'compare', [], false), render([data])])
    expect(result).toContain('超标停顿 1 次，覆盖 0 分钟');
});

it('never renders user fields in any format (seed 253)', () => {
  let seed = 253;
  for (let i = 0; i < 40; i++) {
    seed = (1664525 * seed + 1013904223) >>> 0;
    const secret = 'secret_' + seed.toString(16).padStart(8, '0');
    const lines = [0, 1, 2].map(
      (n) =>
        parseLine(
          JSON.stringify({
            ts: new Date(n * 1000),
            message: 'web',
            title: secret,
            body: secret,
            name: secret,
            path: '/Users/' + secret,
            access: 'GET /api/coordinators/' + secret + ' 200 ' + (500 + n) + 'ms',
          }),
        )!,
    );
    lines.push({
      at: 1000,
      message: 'web',
      fields: { access: 'GET /api/' + secret.replace(/[^a-z]/g, '') + '/unknown 200 810ms' },
    });
    const data = aggregate([], lines, 0, 3000);
    expect(render([data])).not.toContain('/unknown');
    expect(render([data])).toContain('<h2>和目标比</h2>');
    expect(data.targets[1]?.value).toBe(501);
    for (const cmd of ['', 'compare', 'errors', 'slow', 'report']) {
      for (const json of [true, false]) expect(output(data, cmd, [], json)).not.toContain(secret);
    }
    expect(render([data])).not.toContain(secret);
  }
});
it('pools individual new Pi samples and never substitutes an output for a missing request', () => {
  const worker = { role: 'worker', situation: 'new', agent: 'pi', ready: 630 };
  expect(
    workerReadings([
      worker,
      { ...worker, ready: 700, request: 170 },
      { ...worker, agent: 'codex', ready: 590 },
      { ...worker, agent: 'claude', request: 130 },
      { ...worker, role: 'router' },
      { ...worker, situation: 'resume' },
    ]),
  ).toEqual({ missingPiRequests: 1, values: { ready: { n: 3, value: 630 }, request: { n: 2, value: 170 } } });
  const data = aggregate([], [], 0, 1000, workerReadings([worker]));
  expect(data.targets.find((t) => t.key === 'request')?.value).toBeUndefined();
  expect(output(data, '', [], false)).toContain('1 个 Pi 未记录请求时间');
  expect(render([data])).toContain('新 Codex 和 Pi Worker 就绪');
});
