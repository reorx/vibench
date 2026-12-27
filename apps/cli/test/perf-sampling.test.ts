import { expect, it } from 'bun:test';
import { aggregate, output, perf } from '../src/perf/index.ts';
import { compareObjects } from '../src/perf/memory.ts';
import { recordingText } from '../src/perf/record.ts';
import type { MinuteRecord, StallRecord, SlowRecord } from '../../../packages/perf/src/types.ts';

it('只比较一天前最近的 Server 读数，同时显示消失和新增的类型', () => {
  const hour = 3600000;
  const old = {
    kind: 'minute',
    at: hour,
    source: 'server',
    objects: { Object: 5, Gone: 1 },
  } as unknown as MinuteRecord;
  const current = { Object: 8, New: 2 };
  const result = compareObjects(
    current,
    [old, { ...old, at: 0, source: 'device' }, { ...old, at: 3 * hour, objects: { Object: 100 } }],
    24 * hour,
  );
  expect(result.baseline).toBe(hour);
  expect(result.types).toEqual([
    { name: 'Object', count: 8, delta: 3 },
    { name: 'New', count: 2, delta: 2 },
    { name: 'Gone', count: 0, delta: -1 },
  ]);
  expect(compareObjects(current, [old], 32 * hour).types[0]?.delta).toBeNull();
});
it('只关联同一来源、版本和被占时间内的长停顿', () => {
  const op: SlowRecord = {
    kind: 'request',
    name: 'tick',
    at: 1000,
    source: 'server',
    v: '1',
    ms: 3000,
    sql: [],
    spans: [],
    blocked: [[500, 1300, 'tick']],
  };
  const stall = {
    kind: 'stall',
    at: 2800,
    source: 'server',
    v: '1',
    ms: 1300,
    cpuMs: 1250,
    work: [],
    stack: [['burn', 'main.ts', 7, 99]],
  } as unknown as StallRecord;
  const other = { ...stall, stack: null };
  const data = aggregate(
    [op, stall, { ...other, at: 1500 }, { ...other, v: 'old' }, { ...other, source: 'device' }],
    [],
    0,
    5000,
  );
  expect(data.slow[0]?.samples).toHaveLength(1);
  expect(output(data, 'slow', ['1'], false)).toContain('burn main.ts:7 99%');
  expect(output(data, 'slow', ['2'], false)).toContain('没有采样');
  let seed = 273;
  for (let i = 0; i < 50; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const ms = seed / 100000;
    data.slow[0]!.ms = ms;
    data.slow[0]!.samples[0]!.ms = ms;
    const detail = output(data, 'slow', ['1'], false);
    expect(detail.split('\n')[0]).toEndWith(Math.round(ms) + ' 毫秒');
    expect(detail).toContain('停顿 ' + Math.round(ms) + ' 毫秒');
    expect(JSON.parse(output(data, 'slow', ['1'], true)).ms).toBe(ms);
  }
});
it('录制显示文件、热点和查询，拒绝错误的时长或选项', async () => {
  const content = recordingText({
    file: 'record-123.cpuprofile',
    operations: [{ name: 'GET /api/coordinators/:id', ms: 1085.68603515625, sqlMs: 741.876 }],
    stack: [['burn', 'main.ts', 7, 99]],
    sql: [{ text: 'SELECT ?', count: 3, ms: 12, rows: 1 }],
  });
  expect(content).toContain('刷新 Coordinator 页面　主线程 1086 毫秒　查询 742 毫秒');
  const partial = recordingText({
    file: 'record-123.cpuprofile',
    stack: [],
    operations: [
      { name: 'tick', ms: 0.4, sqlMs: 0 },
      { name: 'unknown', ms: 0, sqlMs: 5 },
    ],
  });
  expect(partial).toContain('例行检查　主线程 <1 毫秒\n未归属　查询 5 毫秒');
  for (const text of ['burn main.ts:7 99%', '3 次', 'SELECT ?', 'record-123.cpuprofile'])
    expect(content).toContain(text);
  for (const args of [
    ['record', '--seconds', '121'],
    ['record', '--seconds', '1.5'],
    ['memory', '--seconds', '30'],
    ['record', '--since', '1h'],
  ])
    await expect(perf(args)).rejects.toThrow(/秒|vibench perf/);
});
