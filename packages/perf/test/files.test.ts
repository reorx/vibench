import { appendFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from '@vibench/test-kit';
import { Recorder, PerfFiles, readRecords, type SlowRecord, type Source } from '../src/index.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const day = 86400000;
async function setup(maxBytes = 150_000_000) {
  const parent = await mkdtemp(join(tmpdir(), 'perf-'));
  dirs.push(parent);
  const dir = join(parent, 'records');
  let time = Date.UTC(2026, 0, 2);
  const now = () => time;
  const errors: unknown[] = [];
  const files = new PerfFiles({ dir, owner: 'server', maxBytes, now, onError: (error) => errors.push(error) });
  function row(source: Source = 'server', ms = 500): SlowRecord {
    return { source, kind: 'work', at: time, v: '1.7.0', name: 'read', ms, sql: [], blocked: [], spans: [] };
  }
  return { dir, files, errors, now, row, pass: (ms: number) => (time += ms) };
}

it('UTC 跨月留 30 天，只删自己的记录，目录和文件不对外开放', async () => {
  const { dir, files, errors, row, pass } = await setup();
  files.write(row());
  await files.flush();
  expect((await stat(dir)).mode & 0o777).toBe(0o700);
  expect((await stat(join(dir, 'server-slow-2026-01-02.jsonl'))).mode & 0o777).toBe(0o600);
  const other = [
    'device-slow-2025-01-01.jsonl',
    'notes',
    'server-slow-2024-13-12.jsonl',
    'server-slow-2020-01-01.jsonl.bak',
  ];
  for (const name of other) await writeFile(join(dir, name), 'keep');
  for (let i = 0; i < 30; i++) {
    pass(day);
    files.write(row());
  }
  await files.flush();
  const names = await readdir(dir);
  expect(names).toHaveLength(34);
  for (const name of other) expect(names).toContain(name);
  expect(names).not.toContain('server-slow-2026-01-02.jsonl');
  expect(errors).toEqual([]);
});

it('同一天的 Server 和页面一起算，超过总预算一起删掉最老的一天', async () => {
  const { dir, files, pass, row } = await setup(360);
  files.write(row());
  files.write(row('page'));
  pass(day);
  files.write(row());
  await files.flush();
  expect(await readdir(dir)).toEqual(['server-slow-2026-01-03.jsonl']);
});

it('当天已有 10 MB，只收至少一秒的明细，隔日恢复；坏行跳过，跨来源合并按时间裁剪', async () => {
  const { dir, files, pass, row, now } = await setup();
  await mkdir(dir);
  const path = join(dir, 'server-slow-2026-01-02.jsonl');
  await writeFile(path, ' '.repeat(10_000_000) + '\n');
  const from = now();
  files.write(row('page', 999));
  pass(10);
  files.write(row('page', 1000));
  pass(10);
  files.write(row('server', 2000));
  pass(day);
  files.write(row('server', 300));
  await files.flush();
  await appendFile(path, 'null\n' + JSON.stringify({ ...row(), at: from, spans: [false] }) + '\n{');
  const rows = await readRecords(dir, { from, to: now() + 1 });
  expect(rows.map((r) => [r.source, r.at - from])).toEqual([
    ['page', 10],
    ['server', 20],
    ['server', day + 20],
  ]);
  expect(await readRecords(dir, { from: from + 20, to: now() })).toEqual([rows[1]!]);
});

it('10 MB 起 Server 超标只写一行，精简记录和秒级明细在截断后仍可读', async () => {
  const { dir, files, now } = await setup();
  await mkdir(dir);
  const path = join(dir, 'server-slow-2026-01-02.jsonl');
  await writeFile(path, ' '.repeat(9_999_999) + '{');
  const perf = new Recorder({ source: 'server', names: [], version: 'dev', now, write: files.write });
  for (const ms of [399, 400, 999, 1000]) {
    perf.stall({
      ms,
      cpuMs: 0,
      coreWaitMs: null,
      diskReadMb: null,
      pageReads: 0,
      load: 0,
      work: [],
      open: [],
      unnamedMs: ms,
    });
  }
  await perf.close();
  await files.flush();
  const rows = await readRecords(dir);
  expect(rows.filter((r) => r.kind !== 'minute')).toEqual([
    ...[400, 999].map((ms) => ({ at: now(), source: 'server', kind: 'stallHit', v: 'dev', ms })),
    expect.objectContaining({ kind: 'stall', ms: 1000 }),
  ]);
});

it('写入失败只通知一次，排队的和之后的都停写', async () => {
  const { dir, files, errors, row } = await setup();
  await writeFile(dir, 'not a directory');
  files.write(row());
  files.write(row());
  await files.flush();
  await rm(dir);
  files.write(row());
  await files.flush();
  expect(errors).toHaveLength(1);
  expect(await readdir(dir).catch(() => null)).toBeNull();
});

it('跨 UTC 日回拨后按开始时间归档，超过保留期的迟到样本不重建旧文件', async () => {
  for (const owner of ['server', 'device'] as const) {
    const { dir, now, row, pass } = await setup();
    const files = new PerfFiles({
      dir,
      owner,
      now,
      maxBytes: 10000,
      onError: (e) => {
        throw e;
      },
    });
    const start = row(owner);
    pass(-1);
    files.write(start);
    await files.flush();
    expect(await readRecords(dir)).toEqual([start]);
    pass(31 * day);
    files.write(start);
    await files.flush();
    expect(await readRecords(dir)).toEqual([]);
  }
});

it('重启后追加时隔开上次写到一半的行，设备只管理自己的文件', async () => {
  const { dir, now, row, errors, files } = await setup();
  await mkdir(dir);
  const path = join(dir, 'device-slow-2026-01-02.jsonl');
  await writeFile(path, '{"at":');
  const device = new PerfFiles({ dir, owner: 'device', now, maxBytes: 50_000_000, onError: (e) => errors.push(e) });
  files.write(row('device'));
  device.write(row('server'));
  device.write(row('device'));
  await files.flush();
  await device.flush();
  expect(errors).toEqual([]);
  expect(await readRecords(dir)).toEqual([row('device')]);
});

it('样本包含三种来源、分钟、停顿、慢操作和内存分类', async () => {
  const rows = await readRecords(join(import.meta.dirname, '../fixtures'));
  expect(new Set(rows.map((r) => r.source))).toEqual(new Set(['device', 'server', 'page']));
  expect(rows.some((r) => r.kind === 'minute' && r.objects)).toBe(true);
  expect(rows.some((r) => r.kind === 'stall' && r.stack?.length)).toBe(true);
  expect(rows.some((r) => r.kind === 'request' && r.blocked.length)).toBe(true);
});
