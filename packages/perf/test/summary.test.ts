import { expect, it } from '@vibench/test-kit';
import { readRecords, type MinuteRecord, type SlowRecord } from '../src/index.ts';
import { breakdown, errors, summary, labels } from '../src/summary.ts';

const rows = await readRecords(new URL('../fixtures', import.meta.url).pathname);
const minute = rows.find((r): r is MinuteRecord => r.kind === 'minute')!;
const end = minute.at + 60000;
it('随机分钟和时窗按事件计次，精简行不贡献总时长或慢操作，旧分钟标明限制', () => {
  let seed = 227;
  const random = () => (seed = (1664525 * seed + 1013904223) >>> 0);
  const hits = Array.from({ length: 200 }, () => ({
    kind: 'stallHit' as const,
    source: 'server' as const,
    at: random() % 600000,
    v: '2.0.0',
    ms: 400 + (random() % 600),
  }));
  const old = { ...minute, source: 'server' as const, at: 0, stall: [1, 500, 500] as [number, number, number] };
  for (const h of hits.slice(0, 30)) {
    const from = h.at,
      to = from + (random() % 180000);
    const data = summary(hits, from, to);
    expect(data.coverage.stalls).toBe(hits.filter((r) => r.at >= from && r.at < to).length);
    expect(data.targets[0]!.value).toBeUndefined();
    expect(data.targets[0]!.missed).toBeNull();
    expect(data.slow).toEqual([]);
  }
  const data = summary([old, ...hits], 0, 600001);
  expect(data.coverage).toMatchObject({ stalls: 200, minutes: 1, hours: 1 / 60, sampled: true });
  expect(data.targets[0]!.value).toBe(12000);
  expect(data.hours.reduce((sum, r) => sum + r.stall, 0)).toBe(0.5);
});

it('睡醒后仍匹配同进程重叠的停顿，校时和重启不会误配', () => {
  const stall = rows.find((r) => r.kind === 'stall')!;
  const request: SlowRecord = {
    kind: 'request',
    source: 'server',
    name: 'read',
    v: stall.v,
    at: 1000,
    ms: 2000,
    clock: 'a',
    mono: 100,
    blocked: [[0, 1500, 'read']],
    spans: [],
    sql: [],
  };
  const hit = { ...stall, source: 'server' as const, clock: 'a', mono: 1500, at: 1802000, ms: 1200 };
  const data = summary([request, hit, { ...hit, clock: 'b', at: 2100 }, { ...hit, mono: 5000, at: 2200 }], 0, 2000000);
  expect(data.slow[0]!.samples.map((s) => s.at)).toEqual([1802000]);
});

it('函数保留代码名，HTTP 报错没有附加名称时只显示已知字段', () => {
  const row = rows.find((r) => r.kind === 'stall');
  if (!row || row.kind !== 'stall') throw Error('missing stall');
  const data = summary([{ ...row, at: 1, cpuMs: 120, stack: [['tick', 'activity.ts', 2, 50]] }], 0, 2);
  expect(data.programs).toEqual([{ name: 'tick', value: 60 }]);
  const err = [
    { operation: 'GET /api/projects', message: 'HTTP error', name: '', code: 'unauthorized', count: 1, total: 1 },
  ];
  expect(errors([{ ...minute, err }], end)[0]).toMatchObject({ name: '', operation: 'GET /api/projects' });
});
it('设备启动不受最慢 15 条限制，按启动时间取左闭右开，卡顿不挤占原始步骤', () => {
  const boot: SlowRecord = {
    kind: 'startup',
    source: 'device',
    name: 'startup',
    v: '1.6.1',
    at: 5,
    ms: 68,
    spans: [
      ['open', 0, 10, -1],
      ['read', 10, 0, -1],
      ['open', 10, 15, -1],
      ['align', 25, 40, -1],
    ],
    blocked: [[26, 20, 'permission.check']],
    sql: [],
  };
  const busy = Array.from({ length: 19 }, () => ({ ...boot, kind: 'command' as const, ms: 1000 }));
  const data = summary([boot, ...busy, { ...boot, at: 6, cut: true }, { ...boot, at: 7 }], 5, 7);
  expect(data.slow).toHaveLength(15);
  expect(data.startups.map((r) => r.at)).toEqual([6, 5]);
  expect(data.startups[0]?.cut).toBe(true);
  expect(data.startups[1]?.parts.map((p) => p.ms)).toEqual([10, 0, 15, 40, 3]);
  expect(data.startups[1]?.parts.at(-1)?.name).toBe('未分段');
});

it('每一次启动都保留，输入顺序和范围之外的记录不影响结果（种子 264）', () => {
  let seed = 264;
  const boots: SlowRecord[] = Array.from({ length: 200 }, () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return {
      kind: 'startup',
      source: 'device',
      name: 'startup',
      v: 'dev',
      at: seed % 100,
      ms: seed % 500,
      spans: [],
      blocked: [],
      sql: [],
    };
  });
  const all = summary(boots, 10, 90).startups;
  expect(all.map((r) => r.at)).toEqual(
    boots
      .map((r) => r.at)
      .filter((t) => t >= 10 && t < 90)
      .sort((a, b) => b - a),
  );
  for (const r of all) expect(r.parts.reduce((sum, p) => sum + p.ms, 0)).toBe(r.ms);
});
it('counts successful minutes too and compares rates with seven daily peaks', () => {
  const days = Array.from({ length: 8 }, (_, i) => {
    const factor = i ? 1 : 5;
    const err = ['timeout', 'busy', 'path_not_found', ...(!i ? ['new'] : [])].map((code) => ({
      name: 'fs.stat',
      message: 'command failed',
      code,
      total: 1000 * factor,
      count: code === 'busy' && !i ? 220 : 20 * factor,
    }));
    const at = minute.at - i * 86400000;
    return [
      { ...minute, at, cmd: { 'fs.stat': [1000 * factor, 0, 0] }, err },
      { ...minute, at: at - 60000, cmd: { 'fs.stat': [1000 * factor, 0, 0] } },
    ] as MinuteRecord[];
  }).flat();
  expect(
    errors(days, end)
      .map((e) => [e.code, e.status, e.total])
      .sort(),
  ).toEqual([
    ['busy', '变多', 10000],
    ['new', '新出现', 10000],
    ['timeout', '', 10000],
  ]);
});
it('isolates the cause without double counting overlapping spans', () => {
  const base = rows.find((r): r is SlowRecord => r.kind === 'request')!;
  for (const [span, cause] of [
    ['road', '网络'],
    ['save', '等磁盘'],
    ['device', '等设备'],
  ] as const) {
    expect(
      breakdown({
        ...base,
        blocked: [],
        spans: [
          ['handle', 0, base.ms, -1],
          [span, 0, base.ms, 0],
        ],
      }),
    ).toEqual([{ name: cause, ms: base.ms }]);
  }
  const parts = breakdown(base);
  expect(parts.some((p) => p.name.includes('卡住') && p.ms === 1090)).toBe(true);
  expect(parts.reduce((n, p) => n + p.ms, 0)).toBe(base.ms);
});
it('lists missing translations for fixture operations', () => {
  expect(rows.flatMap((r) => ('name' in r && !Object.hasOwn(labels, r.name) ? [r.name] : []))).toEqual([]);
  expect(summary(rows, minute.at, end + 7200000).versions).toHaveLength(2);
});
it('uses 13 seconds inclusively and abstains below five starts', () => {
  const result = (n: number, value: number) =>
    summary([], 0, 1, { dispatch: { n, value } }).targets.find((t) => t.key === 'dispatch')!;
  expect(result(4, 14000).status).toBe('次数不够');
  expect(result(5, 13000).missed).toBe(false);
  expect(result(5, 13001).missed).toBe(true);
});
it('weights the request distribution by count across minutes', () => {
  const row = (at: number, n: number, i: number) =>
    ({
      ...minute,
      at,
      req: { 'w GET /api/coordinators/:id': [n, 0, 0, Array.from({ length: 9 }, (_, j) => (i === j ? n : 0))] },
    }) as MinuteRecord;
  expect(summary([row(0, 1, 6), row(60000, 10, 2)], 0, 120000).targets[1]).toMatchObject({
    n: 11,
    value: 50,
    missed: false,
  });
});
