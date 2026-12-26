import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, totalmem, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MonitorStateMessage } from '@vibench/protocol';
import { monitorStateMessageSchema } from '@vibench/protocol';
import { output, parseMeminfo, ProcessMonitor, readMachine } from '../src/monitor.ts';
import { processTable, recordAgentProcess, type ProcessInfo } from '../src/orphans.ts';
import { processes } from '../src/process-table.ts';
import { readRecord, seenAfterMembers, setSeenAt } from './support/agent-records.ts';
import linuxProc from './fixtures/linux-proc.json';

const dir = mkdtempSync(join(tmpdir(), 'vibench-monitor-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Stand-ins run as `sh <script>`: a new executable costs an XProtect scan on its first run.
const twoTools = join(dir, 'two-tools');
writeFileSync(twoTools, 'sleep 300 &\nsleep 300 &\nread _\n');
const oneTool = join(dir, 'one-tool');
writeFileSync(oneTool, 'sleep 300 &\nread _\n');
// For a leader without stdin: it waits for its tool instead.
const waiting = join(dir, 'waiting');
writeFileSync(waiting, 'sleep 300 &\nwait\n');

let started: number[] = [];
afterEach(() => {
  for (const pid of started) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
  started = [];
});

let stateDirs = 0;
function stateDir(): string {
  const path = join(dir, `state-${++stateDirs}`);
  mkdirSync(path);
  return path;
}

/**
 * A detached group led by a child of this test, as the dispatcher starts claude. Every tool runs its own program by
 * then: just forked, it still has the leader's command line.
 */
async function group(script: string, members: number) {
  const child = spawn('sh', [script], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  const pid = child.pid!;
  started.push(pid);
  const deadline = Date.now() + 5000;
  for (;;) {
    const found = processTable().filter((info) => info.pgid === pid);
    if (found.filter((info) => info.command === 'sleep 300').length >= members - 1) {
      started.push(...found.map((info) => info.pid));
      break;
    }
    if (Date.now() > deadline) throw new Error(`group ${pid} did not get ${members} members`);
    await Bun.sleep(25);
  }
  return {
    pid,
    exitLeader: () =>
      new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.stdin!.end();
      }),
  };
}

const MACHINE: MonitorStateMessage['machine'] = {
  cpuCount: 10,
  load1: 1,
  load5: 1,
  load15: 1,
  memTotalBytes: 32,
  memUsedBytes: 16,
  memPressure: 'normal',
  diskTotalBytes: 100,
  diskFreeBytes: 50,
};

/** A monitor whose process table is the real one, kept so the test can add up the same numbers. */
function monitorOf(state: string, running = new Map<number, string>()) {
  const tables: ProcessInfo[][] = [];
  let clock = Date.parse('2026-11-15T10:00:00.000Z');
  const monitor = new ProcessMonitor({
    stateDir: state,
    vibenchHome: state,
    running: () => running,
    timing: { sampleMs: 3_600_000 },
    machine: async () => MACHINE,
    processTable: async () => {
      const table = await processes.read();
      tables.push(table);
      return table;
    },
    now: () => clock,
  });
  return { monitor, tables, advance: (ms: number) => (clock += ms) };
}

function sumOf(table: ProcessInfo[], pgid: number) {
  const members = table.filter((info) => info.pgid === pgid);
  return { members: members.length, rssBytes: members.reduce((sum, info) => sum + info.rssBytes, 0) };
}

describe('ProcessMonitor', () => {
  it('每个登记过、还有成员活着的进程组一行：成员数和合计内存与 ps 的一致，CPU 第一次是 null、第二次有值', async () => {
    const state = stateDir();
    const a = await group(twoTools, 3);
    const b = await group(oneTool, 2);
    recordAgentProcess(state, { pid: a.pid, agent: 'claude', sessionId: 'ses_a' });
    recordAgentProcess(state, { pid: b.pid, agent: 'codex', sessionId: 'ses_b' });
    const { monitor, tables, advance } = monitorOf(
      state,
      new Map([
        [a.pid, 'ses_a'],
        [b.pid, 'ses_b'],
      ]),
    );

    const first = await monitor.sample();
    expect(monitorStateMessageSchema.parse(first)).toEqual(first);
    const table = tables[0]!;
    const rows = new Map(first.processes.map((row) => [row.pid, row]));
    expect(rows.get(a.pid)).toMatchObject({
      agent: 'claude',
      sessionId: 'ses_a',
      held: true,
      leaderAlive: true,
      cpuPercent: null,
      ...sumOf(table, a.pid),
    });
    expect(rows.get(b.pid)).toMatchObject({
      agent: 'codex',
      sessionId: 'ses_b',
      held: true,
      leaderAlive: true,
      cpuPercent: null,
      ...sumOf(table, b.pid),
    });
    expect(rows.get(a.pid)!.command).toContain(twoTools);
    expect(first.processes).toHaveLength(2);
    expect(monitor.latest).toBe(first);

    advance(30_000);
    const second = await monitor.sample();
    for (const row of second.processes) {
      expect(typeof row.cpuPercent).toBe('number');
      expect(row.cpuPercent!).toBeGreaterThanOrEqual(0);
    }
  });

  it('组长退出后留下的组员：没人握着、组长不在，命令取最老的组员；登记还在', async () => {
    const state = stateDir();
    const a = await group(oneTool, 2);
    recordAgentProcess(state, { pid: a.pid, agent: 'claude', sessionId: 'ses_a' });
    seenAfterMembers(state, a.pid);
    await a.exitLeader();
    const { monitor, tables } = monitorOf(state);
    const sample = await monitor.sample();
    expect(sample.processes).toEqual([
      expect.objectContaining({
        pid: a.pid,
        sessionId: 'ses_a',
        held: false,
        leaderAlive: false,
        command: 'sleep 300',
        ...sumOf(tables[0]!, a.pid),
      }),
    ]);
    expect(sample.processes[0]!.members).toBe(1);
  });

  it('每次采样把还活着的组的 seenAt 改成取进程表之前的时间；组长不在、证明不了是原来那一组的不报，登记删掉', async () => {
    const state = stateDir();
    const a = await group(oneTool, 2);
    const record = recordAgentProcess(state, { pid: a.pid, agent: 'claude', sessionId: 'ses_a' })!;
    setSeenAt(state, a.pid, Date.parse(record.startedAt));
    const { monitor } = monitorOf(state);
    const before = Date.now();
    await monitor.sample();
    const seenAt = Date.parse(readRecord(state, a.pid).seenAt as string);
    expect(seenAt).toBeGreaterThanOrEqual(before);
    expect(seenAt).toBeLessThanOrEqual(Date.now());
    await a.exitLeader();
    setSeenAt(state, a.pid, Date.parse(record.startedAt) - 60_000);
    expect((await monitor.sample()).processes).toEqual([]);
    expect(existsSync(join(state, 'agent-processes', `${a.pid}.json`))).toBe(false);
  });

  it('还在跑的探测进程（没有会话、组长是这个 Dispatcher 的子进程）不报；它退出后留下的才报', async () => {
    const state = stateDir();
    const probe = await group(oneTool, 2);
    recordAgentProcess(state, { pid: probe.pid, agent: 'claude' });
    const { monitor } = monitorOf(state);
    expect((await monitor.sample()).processes).toEqual([]);
    seenAfterMembers(state, probe.pid);
    await probe.exitLeader();
    const sample = await monitor.sample();
    expect(sample.processes).toEqual([
      expect.objectContaining({ pid: probe.pid, held: false, leaderAlive: false, members: 1 }),
    ]);
    expect(sample.processes[0]).not.toHaveProperty('sessionId');
  });

  it('会话不在运行表里、组长的父进程是 launchd（上一个 Dispatcher 留下的）：held 为 false', async () => {
    const state = stateDir();
    const shell = Bun.spawnSync(['sh', '-c', `perl -e 'setpgrp(0,0); exec @ARGV' sh '${waiting}' </dev/null >/dev/null 2>&1 & echo $!`]);
    const pid = Number(shell.stdout.toString().trim());
    started.push(pid);
    while (processTable().filter((info) => info.pgid === pid).length < 2) await Bun.sleep(25);
    started.push(...processTable().filter((info) => info.pgid === pid).map((info) => info.pid));
    recordAgentProcess(state, { pid, agent: 'claude', sessionId: 'ses_gone' });
    const { monitor } = monitorOf(state);
    expect((await monitor.sample()).processes).toEqual([
      expect.objectContaining({ pid, sessionId: 'ses_gone', held: false, leaderAlive: true, members: 2 }),
    ]);
  });

  it('没有登记的进程组一概不报，不按命令行去找', async () => {
    const state = stateDir();
    await group(oneTool, 2);
    const { monitor, tables } = monitorOf(state);
    expect((await monitor.sample()).processes).toEqual([]);
    expect(tables).toHaveLength(0);
  });

  it('没有登记时不读进程表；报 Dispatcher 自己和整机', async () => {
    const state = stateDir();
    const { monitor, tables } = monitorOf(state);
    const sample = await monitor.sample();
    expect(tables).toHaveLength(0);
    expect(sample.processes).toEqual([]);
    expect(sample.machine).toEqual(MACHINE);
    // B10: the old event files are no longer measured (pendingEventBytes is gone from the message).
    expect(sample.dispatcher).toMatchObject({ pid: process.pid });
    expect(sample.dispatcher).not.toHaveProperty('pendingEventBytes');
    expect(sample.dispatcher.rssBytes).toBeGreaterThan(0);
    expect(sample.at).toBe('2026-11-15T10:00:00.000Z');
  });

  it('start 之后立即采一次，之后按间隔采；每次都交给 onChange，不去重；stop 之后不再采', async () => {
    const state = stateDir();
    const samples: MonitorStateMessage[] = [];
    const monitor = new ProcessMonitor({
      stateDir: state,
      vibenchHome: state,
      running: () => new Map(),
      timing: { sampleMs: 40 },
      machine: async () => MACHINE,
    });
    monitor.onChange = (sample) => samples.push(sample);
    monitor.start();
    while (samples.length < 3) await Bun.sleep(10);
    await monitor.stop();
    const count = samples.length;
    await Bun.sleep(100);
    expect(samples.length).toBe(count);
    expect(samples[0]!.processes).toEqual(samples[1]!.processes);
  });

  it('采样失败只记一行日志，下一次照常采', async () => {
    const state = stateDir();
    let failures = 1;
    const samples: MonitorStateMessage[] = [];
    const warnings: string[] = [];
    const monitor = new ProcessMonitor({
      stateDir: state,
      vibenchHome: state,
      running: () => new Map(),
      timing: { sampleMs: 30 },
      machine: async () => {
        if (failures-- > 0) throw new Error('sysctl failed');
        return MACHINE;
      },
      log: { warn: (message: string) => warnings.push(message) } as never,
    });
    monitor.onChange = (sample) => samples.push(sample);
    monitor.start();
    while (samples.length < 1) await Bun.sleep(10);
    await monitor.stop();
    expect(warnings).toEqual(['could not sample processes and the machine']);
  });
});

describe('最占 CPU 的成员', () => {
  const START = '2026-11-15T09:00:00.000Z';
  const AT = Date.parse('2026-11-15T10:00:00.000Z');

  /** A group led by a process of a made-up table; each sample takes the CPU seconds and commands given for it. */
  function madeUp(members: Array<{ command: string; startedAt?: string }>) {
    const state = stateDir();
    let table: ProcessInfo[] = [];
    let clock = AT;
    const infos = (seconds: number[]) =>
      members.slice(0, seconds.length).map(({ command, startedAt = START }, index) => ({
        pid: 900_001 + index,
        ppid: index ? 900_001 : process.pid,
        pgid: 900_001,
        startedAt,
        cpuSeconds: seconds[index]!,
        rssBytes: 1024,
        command,
      }));
    recordAgentProcess(
      state,
      { pid: 900_001, agent: 'claude', sessionId: 'ses_a' },
      {
        moment: () => ({ at: Date.now() }),
        find: (pid) => infos([0]).find((info) => info.pid === pid),
        table: () => table,
        read: async () => table,
      },
    );
    const monitor = new ProcessMonitor({
      stateDir: state,
      vibenchHome: state,
      running: () => new Map([[900_001, 'ses_a']]),
      machine: async () => MACHINE,
      processTable: async () => table,
      now: () => clock,
    });
    return async (...seconds: number[]) => {
      table = infos(seconds);
      const { processes: rows } = await monitor.sample();
      clock += 30_000;
      return { busyCommand: rows[0]!.busyCommand, busyStartedAt: rows[0]!.busyStartedAt };
    };
  }
  const NONE = { busyCommand: null, busyStartedAt: null };

  it('报这段间隔里 CPU 增量最大的成员，不是累计最多的；第一次采样没有，停下后变回空', async () => {
    const testStart = '2026-11-15T09:55:00.000Z';
    const sample = madeUp([
      { command: 'claude --verbose' },
      { command: 'node mcp-server.js' },
      { command: 'bun test --isolate', startedAt: testStart },
    ]);
    expect(await sample(500, 100, 10)).toEqual(NONE);
    expect(await sample(502, 100, 35)).toEqual({ busyCommand: 'bun test --isolate', busyStartedAt: testStart });
    expect(await sample(502, 100, 35)).toEqual(NONE);
  });

  it('间隔里才启动的成员算它的全部 CPU 时间', async () => {
    const startedAt = new Date(AT + 10_000).toISOString();
    const sample = madeUp([{ command: 'claude' }, { command: 'pnpm typecheck', startedAt }]);
    await sample(5);
    expect(await sample(6, 12)).toEqual({ busyCommand: 'pnpm typecheck', busyStartedAt: startedAt });
  });

  it('谁都没用到间隔的 5% 就报空，正好 5% 报出来', async () => {
    const sample = madeUp([{ command: 'claude' }, { command: 'node server.js' }, { command: 'tail -f log' }]);
    await sample(0, 0, 0);
    expect(await sample(1.4, 1.4, 1.4)).toEqual(NONE);
    expect((await sample(1.4, 2.9, 1.4)).busyCommand).toBe('node server.js');
  });

  it('先遮掉密钥参数的值，再截到 200 字', async () => {
    const sample = madeUp([{ command: `deploy --token=${'s'.repeat(300)} --region eu ${'x'.repeat(300)}` }]);
    await sample(0);
    const { busyCommand } = await sample(20);
    expect(busyCommand).toStartWith('deploy --token=*** --region eu xxx');
    expect(busyCommand).toHaveLength(200);
  });
});

describe('整机', () => {
  it('核数、内存总量来自 os；已用内存在 0 和总量之间；压力是三种之一；磁盘是这个目录所在的卷', async () => {
    const machine = await readMachine(dir);
    expect(machine.cpuCount).toBe(cpus().length);
    expect(machine.memTotalBytes).toBe(totalmem());
    expect(machine.memUsedBytes).not.toBeNull();
    expect(machine.memUsedBytes!).toBeGreaterThan(0);
    expect(machine.memUsedBytes!).toBeLessThanOrEqual(machine.memTotalBytes);
    expect(['normal', 'warn', 'critical']).toContain(machine.memPressure!);
    expect(machine.diskFreeBytes).toBeLessThanOrEqual(machine.diskTotalBytes);
    expect(machine.load1).toBeGreaterThanOrEqual(0);
  });

  it('Linux：已用 = MemTotal − MemAvailable，读自真实的 /proc/meminfo；压力没有；其余照常', async () => {
    expect(parseMeminfo(linuxProc.meminfo)).toBe((4009868 - 2329092) * 1024);
    const meminfo = join(dir, 'meminfo');
    writeFileSync(meminfo, linuxProc.meminfo);
    const machine = await readMachine(dir, { platform: 'linux', meminfo });
    expect(machine).toMatchObject({ memUsedBytes: (4009868 - 2329092) * 1024, memPressure: null });
    expect(machine.cpuCount).toBe(cpus().length);
    expect(machine.memTotalBytes).toBe(totalmem());
    expect(machine.diskTotalBytes).toBeGreaterThan(0);
  });

  it('Linux：缺一项（老内核没有 MemAvailable）或读不到文件时只有已用是 null', async () => {
    expect(parseMeminfo('MemTotal: 4009868 kB\nMemFree: 1 kB\n')).toBeNull();
    expect(parseMeminfo('MemAvailable: 1 kB\n')).toBeNull();
    expect(parseMeminfo('')).toBeNull();
    const machine = await readMachine(dir, { platform: 'linux', meminfo: join(dir, 'none') });
    expect(machine).toMatchObject({ memUsedBytes: null, memPressure: null, cpuCount: cpus().length });
  });

  it('系统里没有要跑的程序：那一项没有，不抛错', async () => {
    expect(await output([join(dir, 'no-such-sysctl')])).toBeUndefined();
  });
});
