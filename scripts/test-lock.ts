import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, loadavg } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { once } from 'node:events';
import { pitfallHint } from './pitfalls.ts';

export const LOCK_DIR = '/tmp/vibench-test-heavy.lock';
/** No command runs this long (the limits add up to 56 minutes in quiet mode), so an older lock is left over from a crash and a reused pid. */
const STALE_MS = 3 * 3600_000;

export type LockOwner = {
  pid: number;
  command: string;
  cwd: string;
  startedAt: string;
  group?: number;
  summary?: boolean;
};

export function needsLock(pkg: string, command: string, args: string[], env: NodeJS.ProcessEnv): boolean {
  if (command === 'typecheck') return false;
  if (env.VIBENCH_TEST_LOCKED === '1' || env.VIBENCH_TEST_UNLOCKED === '1') return false;
  if (
    command !== 'test' ||
    pkg === 'noise' ||
    env.VIBENCH_E2E === '1' ||
    env.VIBENCH_E2E_HOSTED === '1' ||
    args.some((arg) => /^--(browser|project)([.=]|$)/.test(arg))
  )
    return true;
  if (['home', 'http', 'perf', 'prompts', 'protocol', 'connection', 'test-kit', 'work-report'].includes(pkg))
    return false;
  // Unknown filters (a directory, substring or test name) can select the whole package.
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-t' || args[i] === '--testNamePattern') i++;
    else files.push(args[i]!);
  }
  return (
    !files.length ||
    files.length > 3 ||
    !files.every((file) => /\.test\.tsx?$/.test(file) && statSync(file, { throwIfNoEntry: false })?.isFile())
  );
}

export function trackGroup(dir: string, group: number) {
  const holder = readOwner(dir);
  if (holder?.pid !== process.pid) return;
  const pending = join(dir, 'owner.tmp');
  writeFileSync(pending, JSON.stringify({ ...holder, group }));
  renameSync(pending, join(dir, 'owner.json'));
}

export function testTiming(now = () => performance.now()) {
  let queued: number | undefined;
  let started: number | undefined;
  return {
    onQueue() {
      queued = now();
    },
    start() {
      started = now();
    },
    summary() {
      const end = now();
      const start = started ?? end;
      const seconds = (ms: number) => (ms / 1000).toFixed(3) + 's';
      return '排队 ' + seconds(start - (queued ?? start)) + '，运行 ' + seconds(end - start);
    },
  };
}

/** CPU seconds each running process has used. No names: another project shares the test machine. */
export type Processes = Map<number, { parent: number; cpu: number }>;

/** Reads `ps -o pid=,ppid=,time=`, where a time is [[days-]hours:]minutes:seconds. */
export function parseProcesses(output: string): Processes {
  const found: Processes = new Map();
  for (const line of output.trim().split('\n')) {
    const [pid, parent, time] = line.trim().split(/\s+/);
    const [clock, days] = time!.split('-').reverse();
    const cpu = clock!.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days ?? 0) * 86400;
    found.set(Number(pid), { parent: Number(parent), cpu });
  }
  return found;
}

function readIfThere(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

function output(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 1000 });
}

/** Where sampleLoad() reads from. */
export const machine = {
  now: () => performance.now(),
  load: () => loadavg()[0]!,
  /** The group running in a lane of remote-test-host.sh. The file names the lane's last job, its ticket the state. */
  lane(file: string): string | null {
    const [job, group] = readIfThere(file).split(' ');
    return job && readIfThere(join(dirname(file), job + '.job')).endsWith(' 运行中') ? group! : null;
  },
  processes: () => parseProcesses(output('ps', ['-A', '-o', 'pid=,ppid=,time='])),
  /** Processes with the text in their arguments. pgrep compares, so other programs' arguments never get here.
   * On macOS -a includes this process and the ones that started it. */
  matching: (text: string) => output('pgrep', ['-a', '-f', text]).trim().split('\n').map(Number),
};
export type Machine = typeof machine;

type Reading = { sample: () => void; report: () => string | undefined };

function otherLane(on: Machine, file: string): Reading {
  let first: string | undefined;
  let taken = 0;
  let busy = 0;
  const groups = new Set<string>();
  const read = () => {
    const group = on.lane(file);
    taken++;
    if (group) {
      busy++;
      groups.add(group);
    }
    return group ? '在跑 ' + group : '空闲';
  };
  return {
    sample() {
      // Only the very first sample is the start.
      if (first === undefined) {
        first = '没取到';
        first = read();
      } else read();
    },
    report() {
      if (!taken) return;
      const share = Math.ceil((busy / taken) * 100);
      const names = groups.size ? `（${[...groups].join('、')}）` : '';
      return `测试机的另一条道：起跑时${first}，运行中 ${share}% 的时间有任务${names}`;
    },
  };
}

/** Cores used by everything but the jobs of both lanes. A process that starts and ends between two samples is missed. */
function outsideCpu(on: Machine, folder: string): Reading {
  let before: Processes | undefined;
  let ours = new Set<number>();
  let seconds = 0;
  let from = 0;
  let to = 0;
  return {
    sample() {
      const at = on.now();
      const all = on.processes();
      // Ours stay ours when the process that started them is gone.
      ours = new Set([...ours, ...on.matching(folder)].filter((pid) => all.has(pid)));
      for (let size = -1; size < ours.size; ) {
        size = ours.size;
        for (const [pid, { parent }] of all) if (ours.has(parent)) ours.add(pid);
      }
      if (!ours.has(process.pid)) throw Error('没认出自己的进程');
      if (!before) from = at;
      else
        for (const [pid, { cpu }] of all) {
          if (ours.has(pid)) continue;
          const used = cpu - (before.get(pid)?.cpu ?? 0);
          seconds += used < 0 ? cpu : used; // Less than before: a new process with a pid used before.
        }
      before = all;
      to = at;
    },
    report() {
      if (to <= from) return;
      const cores = (seconds / ((to - from) / 1000)).toFixed(1);
      return `我们的测试之外平均占 CPU ${cores} 核（共 ${availableParallelism()} 核）`;
    },
  };
}

/** Knowing the machine matters less than the test run: a sample that fails is skipped and the summary says so. */
function tolerant(name: string, reading: Reading) {
  let failed = 0;
  let reason = '时间太短';
  return {
    sample() {
      try {
        reading.sample();
      } catch (error) {
        failed++;
        reason = (error as Error).message.split('\n')[0]!;
      }
    },
    report() {
      const text = reading.report();
      if (!text) return `${name}：没取到（${reason}）`;
      return failed ? `${text}，另有 ${failed} 次没取到` : text;
    },
  };
}

/** Samples until the returned function is called, which gives the lines for the summary. */
export function sampleLoad(on = machine) {
  // Set by remote-test-host.sh. Removed so that test commands started by a test do not sample as well.
  const lane = process.env.VIBENCH_TEST_OTHER_LANE;
  delete process.env.VIBENCH_TEST_OTHER_LANE;
  const readings = lane
    ? [
        tolerant('测试机的另一条道', otherLane(on, lane)),
        tolerant('我们的测试之外占的 CPU', outsideCpu(on, basename(dirname(lane)))),
      ]
    : [];
  const start = on.load();
  let peak = start;
  const sample = () => {
    peak = Math.max(peak, on.load());
    for (const reading of readings) reading.sample();
  };
  sample();
  const timer = setInterval(sample, 5000).unref();
  return () => {
    clearInterval(timer);
    sample();
    return [
      '运行期间 1 分钟负载峰值 ' + peak.toFixed(1),
      // The system's answer when it cannot tell is 0.
      '起跑时 1 分钟负载' + (start ? ' ' + start.toFixed(1) : '：没取到'),
      ...readings.map((reading) => reading.report()),
    ].join('\n');
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readOwner(dir: string): LockOwner | null {
  try {
    return JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** Old clients write plain tickets and can only claim the original directory.
 * The oldest new client may also use slot two, even behind an old waiter. */
function candidates(queue: string, ticket: string, dir: string): string[] {
  let first = true;
  for (const name of readdirSync(queue).sort()) {
    if (name === ticket) return first ? [dir, dir + '.2'] : [dir + '.2'];
    if (!/^\d+-\d+(?:-v2)?$/.test(name)) continue;
    if (!alive(Number(name.split('-')[1]))) {
      rmSync(join(queue, name), { force: true });
      continue;
    }
    if (name.endsWith('-v2')) return [];
    first = false;
  }
  return [];
}

function busy(holder: LockOwner, live: typeof alive): boolean {
  return (
    (live(holder.pid) && Date.now() - Date.parse(holder.startedAt) <= STALE_MS) ||
    Boolean(holder.group && live(-holder.group))
  );
}

function trySlot(dir: string, owner: LockOwner, live: typeof alive): boolean {
  const holder = readOwner(dir);
  if (holder && busy(holder, live)) return false;
  if (holder || lockAge(dir) > 10000) {
    if (readOwner(dir)?.pid !== holder?.pid) return false;
    rmSync(dir, { recursive: true, force: true });
  }
  try {
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  owner.startedAt = new Date().toISOString();
  writeFileSync(join(dir, 'owner.json'), JSON.stringify(owner));
  return true;
}

/** Returns the acquired directory for group tracking and release, or false on cancellation. */
export async function acquireLock(
  dir: string,
  owner: LockOwner,
  opts: {
    pollMs?: number;
    onWait?: (holder: LockOwner) => void;
    onQueue?: () => void;
    signal?: AbortSignal;
    wait?: () => Promise<void>;
    alive?: typeof alive;
  } = {},
): Promise<string | false> {
  let announced = '';
  let hinted = false;
  // Monotonic across processes on this host. Old clients read the pid from the second field.
  const queue = dir + '.queue';
  mkdirSync(queue, { recursive: true });
  const ticket = String(process.hrtime.bigint()).padStart(24, '0') + '-' + process.pid + '-v2';
  const path = join(queue, ticket);
  writeFileSync(path, '');
  try {
    for (;;) {
      if (opts.signal?.aborted) return false;
      const live = opts.alive ?? alive;
      const slots = candidates(queue, ticket, dir);
      const primary = readOwner(dir);
      const secondary = readOwner(dir + '.2');
      // pnpm -r --report-summary always writes the same file in the workspace root.
      const conflict =
        owner.summary &&
        [primary, secondary].find(
          (other) =>
            other &&
            other.cwd === owner.cwd &&
            busy(other, live) &&
            (other.summary ?? /^pnpm test(?::all)?(?: |$)/.test(other.command)),
        );
      if (!conflict) {
        for (const slot of slots) {
          if (trySlot(slot, owner, live)) return slot;
        }
      }
      const holder = conflict || primary || secondary;
      if (!hinted) {
        opts.onQueue?.();
        console.error('正在排队。让命令在后台排着，先做别的事，不用等。');
        hinted = true;
      }
      if (holder) {
        const minute = `${holder.pid}:${Math.floor((Date.now() - Date.parse(holder.startedAt)) / 60_000)}`;
        if (minute !== announced) opts.onWait?.(holder);
        announced = minute;
      }
      await (opts.wait?.() ?? sleep(opts.pollMs ?? 1000, opts.signal));
    }
  } finally {
    rmSync(path, { force: true });
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

function lockAge(dir: string): number {
  try {
    return Date.now() - statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

export function releaseLock(dir: string, pid: number): void {
  if (readOwner(dir)?.pid === pid) rmSync(dir, { recursive: true, force: true });
}

/**
 * A test command that ends up starting itself never stops: on 2026-12-22 one filled the memory and the disk and took
 * the Mac down (#165). Every command adds itself to the list its children inherit. Returns that variable for them, or
 * null when the command is on the list already, whatever started it again.
 */
export function enterOnce(entry: string, env: NodeJS.ProcessEnv): Record<string, string> | null {
  const inside = env.VIBENCH_TEST_INSIDE?.split('\n') ?? [];
  return inside.includes(entry) ? null : { VIBENCH_TEST_INSIDE: [...inside, entry].join('\n') };
}

/** Why a command was refused and what to run instead; steps are the commands it was to run. */
export function reentryMessage(entry: string, steps: string[][], env: NodeJS.ProcessEnv): string {
  const stopped = `已停止：${entry} 又启动了它自己，再往下会无限递归，占满内存和磁盘。`;
  const bun = steps.find((step) => step[0] === 'bun');
  // Bun puts BUN_OPTIONS before `test` and takes the first word without a dash as what to run: the value of
  // `--preload <file>`. `test` is then the package.json script of that name.
  if (bun && /(^|\s)[^-\s]/.test(env.BUN_OPTIONS ?? '')) {
    const script = relative(process.cwd(), import.meta.filename);
    return [
      stopped,
      `原因：BUN_OPTIONS="${env.BUN_OPTIONS}" 里选项和值用空格隔开，bun test 因此变成运行 package.json 里的 test 脚本。`,
      `去掉 BUN_OPTIONS，把参数直接写进命令：mise exec -- node ${script} ${bun.join(' ')} ${env.BUN_OPTIONS} -- test/<文件>`,
    ].join('\n');
  }
  return `${stopped}\n它启动的命令或测试里，有一处又运行了同一条命令，去掉那一处。只跑一个文件：到包目录里运行 pnpm test test/<文件>。`;
}

/** What went wrong before in the files that are not committed yet. A failure here must not change the result. */
function sayPitfalls(root: string) {
  try {
    const hint = pitfallHint(root);
    if (hint) console.error(hint);
  } catch {
    // Not a repository, or git failed.
  }
}

// package.json supplies one or two commands before --. Forward pnpm's filters to each.
async function main(argv: string[]) {
  const split = argv.indexOf('--');
  const args = argv.slice(split + 1);
  const commands = argv.slice(0, split);
  const next = commands.indexOf(':::');
  const steps = next < 0 ? [commands] : [commands.slice(0, next), commands.slice(next + 1)];
  const command = process.env.npm_lifecycle_event ?? 'test';
  const entry = `${process.cwd()} pnpm ${command}`;
  const inside = enterOnce(entry, process.env);
  if (!inside) {
    console.error(reentryMessage(entry, steps, process.env));
    return 2;
  }
  const heavy = needsLock(basename(process.cwd()), command, args, process.env);
  const controller = new AbortController();
  let slot: string | false = false;
  let group: number | undefined;
  const stop = (signal: NodeJS.Signals) => {
    controller.abort(signal);
    if (group) {
      try {
        process.kill(-group, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  let finish: ReturnType<typeof sampleLoad> | undefined;
  const timing = testTiming();
  try {
    if (heavy) {
      const owner = { pid: process.pid, command: 'pnpm ' + command, cwd: process.cwd(), startedAt: '' };
      slot = await acquireLock(LOCK_DIR, owner, {
        onQueue: timing.onQueue,
        signal: controller.signal,
        onWait: (h) => console.error('等待 ' + h.command + '（' + h.cwd + '，pid ' + h.pid + '）结束'),
      });
      if (!slot) return 130;
      finish = sampleLoad();
    }
    timing.start();
    for (const step of steps) {
      if (controller.signal.aborted) return 130;
      const child = spawn(step[0]!, [...step.slice(1), ...args], {
        stdio: 'inherit',
        detached: heavy,
        env: { ...process.env, ...inside, VIBENCH_TEST_WRAPPED: '1', ...(heavy ? { VIBENCH_TEST_LOCKED: '1' } : {}) },
      });
      if (slot && child.pid) {
        group = child.pid;
        trackGroup(slot, group);
      }
      const [code, signal] = await once(child, 'exit');
      group = undefined;
      if (code !== 0) return code ?? (signal === 'SIGTERM' ? 143 : 130);
    }
    return 0;
  } finally {
    if (finish && slot) {
      releaseLock(slot, process.pid);
      console.error(finish());
    }
    const parent = basename(join(process.cwd(), '..'));
    if ((parent === 'apps' || parent === 'packages') && process.env.VIBENCH_TEST_LOCKED !== '1') {
      const line = `${new Date().toISOString()} ${parent}/${basename(process.cwd())} pnpm ${command} ${timing.summary()}`;
      console.error(line);
      const dir = join(process.cwd(), '../../tmp/test-runs');
      try {
        mkdirSync(dir, { recursive: true });
        appendFileSync(join(dir, 'packages.log'), line + '\n');
      } catch (error) {
        console.error('无法写入包测试日志', error);
      }
      if (command.startsWith('test')) sayPitfalls(join(process.cwd(), '../..'));
    }
  }
}
if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
