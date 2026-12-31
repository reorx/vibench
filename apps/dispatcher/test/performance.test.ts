import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'bun:test';
import { DEVICE_MIGRATIONS } from '@vibench/sessions';
import { readRecords, Sampler } from '@vibench/perf';
import type { AgentId, Command, Result } from '@vibench/protocol';
import { DevicePerformance } from '../src/performance.ts';
import { openDeviceStore } from '../src/session-store.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'device-perf-'));
  roots.push(root);
  const warnings: string[] = [];
  const log = {
    info() {},
    debug() {},
    error() {},
    warn(message: string) {
      warnings.push(message);
    },
  };
  return { root, log, warnings };
}

it('升级前检查、备份和迁移分开，顺序读只一次，和设备日志同一数值', async () => {
  const { root, log } = setup();
  const path = join(root, 'sessions.sqlite');
  const old = openDeviceStore(path, { log, migrations: DEVICE_MIGRATIONS.slice(0, -1) });
  if (old.state !== 'ready') throw Error(old.reason);
  old.close('failed');
  let readMs: number | undefined;
  const perf = new DevicePerformance(root, log);
  perf.startup.step('open');
  const store = openDeviceStore(path, {
    startup: perf.startup,
    log: {
      ...log,
      info(message, fields) {
        if (message === 'device store opened') readMs = fields?.readMs as number;
      },
    },
  });
  if (store.state !== 'ready') throw Error(store.reason);
  store.close();
  perf.startup.finish();
  await perf.close();
  const boot = (await readRecords(root)).find((r) => r.kind === 'startup');
  if (boot?.kind !== 'startup') throw Error('missing startup');
  const steps = boot.spans.filter((s) => s[0] !== 'config' && s[0] !== 'open');
  expect(steps.map((s) => s[0])).toEqual(['read', 'check', 'backup', 'migrate']);
  if (typeof readMs !== 'number') throw Error('missing readMs');
  expect(steps[0]![2]).toBe(readMs);
});

it('只算待发且仍挂接的事件，超过 100 条或一秒各记一次，恢复再报', async () => {
  const { root, log, warnings } = setup();
  let now = Date.now();
  const p = new DevicePerformance(root, log, () => now);
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE as_outbox(session_id, state, created_at); CREATE TABLE as_sync(session_id,detached); INSERT INTO as_sync VALUES(1,0),(2,1)',
  );
  const add = db.prepare('INSERT INTO as_outbox VALUES (?,?,?)');
  const at = new Date(now - 1000).toISOString();
  add.run(1, 'waiting', new Date(0).toISOString());
  add.run(2, 'ready', new Date(0).toISOString());
  for (let i = 0; i < 100; i++) add.run(1, 'ready', at);
  p.checkBacklog(db);
  expect(warnings).toEqual([]);
  add.run(1, 'ready', at);
  p.checkBacklog(db);
  p.checkBacklog(db);
  db.exec('DELETE FROM as_outbox WHERE rowid=3');
  p.checkBacklog(db);
  now++;
  p.checkBacklog(db);
  p.checkBacklog(db);
  expect(warnings).toEqual(['event backlog', 'event backlog']);
  expect(p.minute().work['event backlog']).toEqual([2, 2001, 1001]);
  db.close();
  await p.close();
});

it('跨日睡醒后设备按接收时刻存档，排队和处理不含睡眠与校时', async () => {
  const { root, log } = setup();
  const at = Date.UTC(2026, 11, 27, 23, 59, 59);
  let now = at,
    mono = 1;
  const p = new DevicePerformance(
    root,
    log,
    () => now,
    undefined,
    () => mono,
  );
  now += 1800000;
  mono += 20;
  const done = p.begin({ name: 'fs.stat' } as Command, at, 1);
  now -= 10000;
  mono += 400;
  done({ ok: true } as Result, 400);
  await p.close();
  const rows = await readRecords(root);
  expect(rows.find((r) => r.kind === 'command')).toMatchObject({
    at,
    ms: 420,
    spans: [
      ['queue', 0, 20, -1],
      ['handle', 20, 400, -1],
    ],
  });
  expect(rows.find((r) => r.kind === 'startup')).toMatchObject({ at, cut: true, ms: 420 });
});

it('关机等迟到的停顿栈落盘', async () => {
  const { root, log } = setup();
  const p = new DevicePerformance(root, log);
  const pending = Promise.withResolvers<null>();
  p.recorder.stall(
    {
      ms: 1000,
      cpuMs: 0,
      diskReadMb: null,
      coreWaitMs: null,
      pageReads: 0,
      load: 0,
      open: [],
      work: [],
      unnamedMs: 1000,
    },
    pending.promise,
  );
  const entered = Promise.withResolvers<void>();
  const close = p.recorder.close.bind(p.recorder);
  p.recorder.close = (metrics) => {
    entered.resolve();
    return close(metrics);
  };
  const closing = p.close();
  await entered.promise;
  pending.resolve(null);
  await closing;
  expect((await readRecords(root)).find((r) => r.kind === 'stall')).toMatchObject({ ms: 1000 });
});

it('检查 Agent 用了多久，记着是哪一个', async () => {
  const { root, log } = setup();
  let now = Date.now();
  const p = new DevicePerformance(root, log, () => now);
  const agents: AgentId[] = ['claude', 'codex', 'agy', 'pi'];
  for (const agent of agents) {
    const done = p.begin({ name: 'agent.inspect', payload: { agent } } as Command, now, now);
    now += 400;
    done({ ok: true } as Result, 400);
  }
  await p.close();
  const spans = (await readRecords(root)).flatMap((r) => (r.kind === 'command' ? r.spans : []));
  expect(spans.filter(([name]) => name === 'agent').map((span) => span[4])).toEqual(agents);
});

it('写入失败只告警一次，关闭仍然完成', async () => {
  const { root, log, warnings } = setup();
  const path = join(root, 'file');
  writeFileSync(path, '');
  const p = new DevicePerformance(path, log);
  await p.close();
  expect(warnings).toEqual(['performance recording stopped']);
});

it('按需开采样，仅返回文件名和摘要，停机打断未完成的录制', async () => {
  const { root, log } = setup();
  let starts = 0;
  const entered = Promise.withResolvers<void>();
  const sampler = new Sampler({
    continuous: false,
    open: async () => ({
      async start() {
        starts++;
      },
      async stop() {
        return { nodes: [], startTime: 0, endTime: 123 };
      },
      disconnect() {},
    }),
    delay: async (ms, signal) => {
      expect(ms).toBe(30000);
      if (starts === 1) return;
      entered.resolve();
      await new Promise<void>((done) => signal.addEventListener('abort', () => done(), { once: true }));
    },
  });
  const p = new DevicePerformance(root, log, undefined, sampler);
  p.startup.finish();
  expect(starts).toBe(0);
  const result = await p.record(30);
  expect(result).toEqual({ file: expect.stringMatching(/^device-record-\d+\.cpuprofile$/), stack: [] });
  expect(JSON.parse(readFileSync(join(root, result.file), 'utf8')).endTime).toBe(123);
  const memory = await p.memory();
  expect(JSON.parse(readFileSync(join(root, memory.file), 'utf8'))).toEqual(memory.objects);
  const pending = p.record(30).catch((e) => e.message);
  await entered.promise;
  await expect(p.record(30)).rejects.toThrow('recording_busy');
  await p.close();
  expect(await pending).toBe('closing');
});
