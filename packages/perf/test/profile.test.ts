import { expect, it, afterEach } from '@vibench/test-kit';
import { mkdtemp, readdir, stat, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PerfFiles, Recorder, StallWatch, type PerfRecord, type Frame, type Recording } from '../src/index.ts';
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const profile = { nodes: [], startTime: 0, endTime: 10, samples: [], timeDeltas: [] };
const day = 86400000;
it('前十名之外仍列出无法归属的查询', async () => {
  const names = Array.from({ length: 11 }, (_, i) => 'op' + i);
  const recorder = new Recorder({ source: 'server', version: 'test', names, write() {} });
  const result = Promise.withResolvers<Recording>();
  const pending = recorder.record({ record: () => result.promise }, 5);
  for (const name of names) {
    const op = recorder.begin('request', name);
    op.run(() => recorder.query('SELECT ?', 2, 1));
    op.end();
  }
  recorder.query('SELECT ?', 1, 1);
  result.resolve({ profile, stack: [] });
  const { operations } = await pending;
  expect(operations).toHaveLength(11);
  expect(operations.at(-1)).toEqual({ name: 'unknown', ms: 0, sqlMs: 1 });
});
it('按操作汇总录制期间的主线程和查询用时，嵌套工作不重复计时', async () => {
  let t = 0;
  const watch = new StallWatch({ warn() {} }, () => t);
  const recorder = new Recorder({
    source: 'server',
    watch,
    now: () => t,
    version: 'test',
    names: ['refresh', 'tick'],
    write() {},
  });
  const query = recorder.prepareQuery('SELECT ?');
  const op = recorder.begin('request', 'refresh');
  const end = watch.begin('refresh');
  t = 10;
  const result = Promise.withResolvers<Recording>();
  const pending = recorder.record({ record: () => result.promise }, 5);
  op.run(() => query(4, 1));
  t += 5;
  watch.run('tick', () => {
    t += 3;
  });
  t += 2;
  end();
  op.end();
  recorder.minute();
  watch.run('refresh', () => {
    t += 6;
  });
  watch.run('/Users/private', () => {
    t += 1;
  });
  query(2, 1);
  result.resolve({ profile, stack: [] });
  expect((await pending).operations).toEqual([
    { name: 'refresh', ms: 13, sqlMs: 4 },
    { name: 'tick', ms: 3, sqlMs: 0 },
    { name: 'unknown', ms: 1, sqlMs: 2 },
  ]);
  expect((await recorder.record({ record: async () => ({ profile, stack: [] }) }, 5)).operations).toEqual([]);
});
it('对象统计与录制同样保留七天，同毫秒的两次命令不会覆盖或停写', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'record-'));
  dirs.push(dir);
  let at = Date.UTC(2026, 1, 10);
  const files = new PerfFiles({
    dir,
    owner: 'server',
    now: () => at,
    maxBytes: 10000,
    onError: (e) => {
      throw e;
    },
  });
  const first = await files.writeMemory({ Object: 4 });
  const second = await files.writeMemory({ Array: 7 });
  expect(first).not.toBe(second);
  expect(first).toMatch(/^memory-\d+\.json$/);
  at += 7 * day + 1;
  const name = await files.writeProfile(profile);
  expect(await readdir(dir)).toEqual([name]);
});
it('录制与分钟文件共用预算，重开后仍算，满七天只删自己的录制', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'record-'));
  dirs.push(dir);
  let at = Date.UTC(2026, 1, 10);
  const size = Buffer.byteLength(JSON.stringify(profile));
  const make = () =>
    new PerfFiles({
      dir,
      owner: 'server',
      now: () => at,
      maxBytes: size * 2,
      onError: (e) => {
        throw e;
      },
    });
  const files = make();
  const first = await files.writeProfile(profile);
  expect((await stat(join(dir, first))).mode & 0o777).toBe(0o600);
  await writeFile(join(dir, 'record-other.cpuprofile'), 'keep');
  await writeFile(join(dir, 'device-record-' + at + '.cpuprofile'), 'keep');
  at += day;
  const second = await files.writeProfile(profile);
  at += day;
  const reopened = make();
  const third = await reopened.writeProfile(profile);
  expect(await readdir(dir)).not.toContain(first);
  expect(await readdir(dir)).toContain(second);
  at += 6 * day;
  await reopened.writeProfile(profile);
  expect(await readdir(dir)).not.toContain(second);
  expect(await readdir(dir)).toContain(third);
  at += day;
  const last = await reopened.writeProfile(profile);
  expect((await readdir(dir)).sort()).toEqual(
    [
      'device-record-' + Date.UTC(2026, 1, 10) + '.cpuprofile',
      last,
      'record-' + (at - day) + '.cpuprofile',
      'record-other.cpuprofile',
    ].sort(),
  );
});
it('录制文件挤不掉当天的分钟统计，超过预算明确失败', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'record-'));
  dirs.push(dir);
  const at = Date.UTC(2026, 1, 10);
  const files = new PerfFiles({
    dir,
    owner: 'server',
    now: () => at,
    maxBytes: 100,
    onError: (e) => {
      throw e;
    },
  });
  await writeFile(join(dir, 'server-minutes-2026-02-10.jsonl'), 'x'.repeat(80));
  await expect(files.writeProfile(profile)).rejects.toThrow('capacity');
  expect(await readdir(dir)).toEqual(['server-minutes-2026-02-10.jsonl']);
});
it('异步取栈不会把后来的 SQL 算进停顿，录制跨分钟后仍只有录制内的查询', async () => {
  let t = 0;
  const rows: PerfRecord[] = [];
  const watch = new StallWatch({ warn() {} }, () => t);
  const recorder = new Recorder({
    source: 'server',
    watch,
    now: () => t,
    version: 'test',
    names: [],
    write: (r) => rows.push(r),
  });
  const sample = Promise.withResolvers<Frame[]>();
  const result = Promise.withResolvers<Recording>();
  const sampler = { check: (ms = 0) => (ms >= 1000 ? sample.promise : null), record: () => result.promise };
  recorder.observe(sampler);
  recorder.query('SELECT before', 1, 0);
  watch.check();
  const recording = recorder.record(sampler, 30);
  recorder.query('SELECT during', 13, 3);
  t = 1300;
  watch.check();
  recorder.minute();
  recorder.query('SELECT after_stall', 2, 1);
  result.resolve({ profile, stack: [] });
  const r = await recording;
  expect(r.sql).toEqual([
    { text: 'SELECT during', count: 1, ms: 13, rows: 3 },
    { text: 'SELECT after_stall', count: 1, ms: 2, rows: 1 },
  ]);
  const stack: Frame[] = [['busy', 'a.ts', 3, 99]];
  sample.resolve(stack);
  await recorder.close();
  const row = rows.find((r) => r.kind === 'stall')!;
  expect(row).toMatchObject({ at: 1300, stack });
  expect(row.sql).toHaveLength(1);
});
