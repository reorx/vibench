// For cases that now and then run into their time limit: what they were waiting for, printed as VBTRACE lines 1.5 seconds
// before it. Nothing is printed, and no process started, before that. How to read them: kb/flaky-tests.md.
import { AsyncLocalStorage } from 'node:async_hooks';
import { ChildProcess } from 'node:child_process';

/** The limit of a case that has none of its own. */
const LIMIT_MS = 5000;
const STUCK_BEFORE_MS = 1500;
/** After every 'stuck' line of cases that run together: ps is a child process as well, and may wake what hangs. */
const PROCESSES_BEFORE_MS = 1000;

/** A process started while the case ran. */
interface Child {
  pid: number;
  command: string;
  /** The lines of this package that started it. */
  from: string[];
  started: number;
  /** When it last printed something; of a Bun.spawn read in one piece (`new Response(stdout).text()`), when that ended. */
  lastOutput: number | null;
  /** The promises and events that have not come yet. */
  waiting: Set<string>;
  /** What Bun itself has as its exit code: a number while 'exited' or 'exit' is waited for was lost on the way to us. */
  exitCode: () => number | null;
}

interface Trace {
  at: () => number;
  step: (what: string) => void;
  children: Child[];
  /** One of several that run together: it is told only of what it started itself. */
  scoped: boolean;
}

/** What `spawn` of node:child_process calls on the object it returns; not in the types. */
const node = ChildProcess.prototype as unknown as { spawn: (this: ChildProcess, ...args: unknown[]) => unknown };

const active = new Set<Trace>();
const scope = new AsyncLocalStorage<Trace>();
let unwatch: (() => void) | undefined;

/** A case that runs by itself. It is told of everything that is started, also by what an earlier case left behind. */
export function traceHang(test: string, seen: () => object = () => ({})) {
  const { trace, end } = begin(test, seen, false, LIMIT_MS);
  return { step: trace.step, end };
}

/** The body of a case that runs together with others. */
export function traced(test: string, body: () => unknown, limitMs = LIMIT_MS): () => Promise<void> {
  return async () => {
    const { trace, end } = begin(test, () => ({}), true, limitMs);
    try {
      await scope.run(trace, async () => body());
    } finally {
      end();
    }
  };
}

function begin(test: string, seen: () => object, scoped: boolean, limitMs: number): { trace: Trace; end: () => void } {
  const began = performance.now();
  const at = () => Math.round(performance.now() - began);
  const steps: string[] = [];
  const trace: Trace = { at, step: (what) => void steps.push(`${at()} ${what}`), children: [], scoped };
  /** The ones something is still waited for. */
  const pending = () => trace.children.filter(({ waiting }) => waiting.size);
  const print = (when: string, more: object) =>
    console.log(`VBTRACE ${JSON.stringify({ test, when, at: at(), steps, ...seen(), ...more })}`);
  active.add(trace);
  unwatch ??= watch();
  const stuck = setTimeout(() => print('stuck', { children: pending().map(described) }), limitMs - STUCK_BEFORE_MS);
  const processes = setTimeout(
    () => print('processes', { processes: processesOf(pending().map(({ pid }) => pid)) }),
    limitMs - PROCESSES_BEFORE_MS,
  );
  for (const timer of [stuck, processes]) timer.unref();
  const end = () => {
    clearTimeout(stuck);
    clearTimeout(processes);
    if (!active.delete(trace)) return;
    if (!active.size) unwatch = void unwatch?.();
    // Without a 'stuck' line before it: something held this thread, and the timer never had its turn.
    if (at() >= limitMs - STUCK_BEFORE_MS) print('end', {});
  };
  return { trace, end };
}

const told = () => {
  const own = scope.getStore();
  return [...active].filter((trace) => trace === own || !trace.scoped);
};

function described({ waiting, exitCode, ...child }: Child) {
  return { ...child, left: leftOf(child.pid), exitCode: exitCode(), waiting: [...waiting] };
}

/** By signal 0, starting nothing: 'there' while it runs or is a zombie nobody collected, ESRCH once it was collected. */
function leftOf(pid: number): string {
  try {
    process.kill(pid, 0);
    return 'there';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

/** Notes what is started by Bun.spawn, Bun.spawnSync and node:child_process, and what of it arrives. */
function watch(): () => void {
  const { spawn, spawnSync } = Bun;
  const { Response } = globalThis;
  const nodeSpawn = node.spawn;
  /** Which output of which children a stream is. */
  const streams = new WeakMap<object, (what: 'waits' | 'ended') => void>();
  let ofNode = false;

  Object.assign(Bun, {
    spawn: (...args: Parameters<typeof spawn>) => {
      const proc = spawn(...args);
      const children = note(said(args[0]), proc.pid, () => proc.exitCode);
      // node:child_process has its own events, and never asks for these.
      if (ofNode) return proc;
      waitFor(children, 'exited', proc.exited);
      for (const name of ['stdout', 'stderr'] as const) {
        const stream = proc[name];
        if (stream instanceof ReadableStream)
          streams.set(stream, (what) => {
            for (const { child, trace } of children)
              if (what === 'waits') child.waiting.add(name);
              else if (child.waiting.delete(name)) child.lastOutput = trace.at();
          });
      }
      return proc;
    },
    spawnSync: (...args: Parameters<typeof spawnSync>) => {
      const traces = told();
      for (const { step } of traces) step(`sync ${said(args[0])}`);
      const result = spawnSync(...args);
      for (const { step } of traces) step(`sync done ${result.exitCode}`);
      return result;
    },
  });
  // By what it was made of: asking it for its `body` would change how Bun reads it.
  globalThis.Response = new Proxy(Response, {
    construct(target, args: ConstructorParameters<typeof Response>, newTarget) {
      const response = Reflect.construct(target, args, newTarget) as Response;
      const tell = args[0] instanceof ReadableStream ? streams.get(args[0]) : undefined;
      if (tell) {
        const text = () => {
          tell('waits');
          const read = Response.prototype.text.call(response);
          const ended = () => tell('ended');
          read.then(ended, ended);
          return read;
        };
        Object.defineProperty(response, 'text', { value: text });
      }
      return response;
    },
  });
  node.spawn = function (this: ChildProcess, ...args: unknown[]) {
    ofNode = true;
    const before = told().map(({ children }) => children.length);
    let result: unknown;
    try {
      result = nodeSpawn.apply(this, args);
    } finally {
      ofNode = false;
    }
    const children = told().flatMap((trace, i) => trace.children.slice(before[i]).map((child) => ({ child, trace })));
    for (const event of ['exit', 'close']) {
      for (const { child } of children) child.waiting.add(event);
      this.once(event, () => {
        for (const { child, trace } of children) {
          child.waiting.delete(event);
          trace.step(`${child.pid} ${event}`);
        }
      });
    }
    for (const stream of [this.stdout, this.stderr]) {
      if (!stream) continue;
      const push = stream.push.bind(stream);
      stream.push = (...chunk) => {
        for (const { child, trace } of children) if (chunk[0] !== null) child.lastOutput = trace.at();
        return push(...chunk);
      };
    }
    return result;
  };
  return () => {
    Object.assign(Bun, { spawn, spawnSync });
    globalThis.Response = Response;
    node.spawn = nodeSpawn;
  };
}

function note(command: string, pid: number, exitCode: () => number | null) {
  const from = startedFrom();
  return told().map((trace) => {
    const child: Child = { pid, command, from, started: trace.at(), lastOutput: null, waiting: new Set(), exitCode };
    trace.children.push(child);
    trace.step(`started ${pid} ${command}`);
    return { child, trace };
  });
}

function waitFor(children: { child: Child }[], name: string, promise: Promise<unknown>) {
  for (const { child } of children) child.waiting.add(name);
  const come = () => void children.forEach(({ child }) => child.waiting.delete(name));
  promise.then(come, come);
}

/** The first of the command line only, and never the environment. */
function said(command: unknown): string {
  const words = Array.isArray(command) ? command : (command as { cmd: string[] }).cmd;
  return words.slice(0, 5).join(' ').slice(0, 100);
}

function startedFrom(): string[] {
  return (new Error().stack ?? '')
    .split('\n')
    .map((line) => /apps\/dispatcher\/((?:src|test)\/[^)]*)/.exec(line)?.[1] ?? '')
    .filter((line) => line && !line.includes('hang-trace'))
    .slice(0, 4);
}

let table = { taken: -Infinity, lines: [''] };
/** One ps for all that print together: it holds this thread, and with it the cases that still run. */
function processTable(): string[] {
  if (performance.now() - table.taken < 1000) return table.lines;
  const ps = Bun.spawnSync(['/bin/ps', '-axo', 'pid,ppid,pgid,stat,etime,comm'], { timeout: 1000 });
  const lines = ps.stdout.toString().trimEnd().split('\n');
  const others = lines.filter((line) => Number(line.trim().split(/\s+/)[0]) !== ps.pid);
  table = { taken: performance.now(), lines: ps.exitCode === 0 ? others : [`ps did not finish: ${ps.exitCode}`] };
  return table.lines;
}

/** What ps says of `pids`, of what is in their process groups, and of this process's other children. */
function processesOf(pids: number[]): string[] {
  const [head = '', ...lines] = processTable();
  const ours = lines.map((line) => ({ line, ids: line.trim().split(/\s+/).map(Number) }));
  const own = ours.filter(({ ids: [pid, , pgid] }) => pids.includes(pid!) || pids.includes(pgid!));
  const others = ours.filter((entry) => entry.ids[1] === process.pid && !own.includes(entry));
  const more = others.length ? [`${others.length} other children, zombies: ${others.filter(({ line }) => /\sZ/.test(line)).length}`] : [];
  return [head, ...own.map(({ line }) => line), ...more];
}
