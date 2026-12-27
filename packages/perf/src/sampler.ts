import type { Profiler } from 'node:inspector';
import { setTimeout as delay } from 'node:timers/promises';
import { basename } from 'node:path';
import type { Frame } from './types.ts';

// Inspector times cover the samples, which may leave out idle time at either end.
type Profile = Profiler.Profile & { vibenchRecordingSeconds?: number };
interface Driver {
  start(): Promise<void>;
  stop(): Promise<Profile>;
  disconnect(): void;
}
export interface SamplerOptions {
  /** False for a host which only samples on demand. */
  continuous: boolean;
  now?: () => number;
  open?: () => Promise<Driver>;
  delay?: (ms: number, signal: AbortSignal) => Promise<void>;
}
export interface Recording {
  profile: Profile;
  stack: Frame[];
}

async function openInspector(): Promise<Driver> {
  const { Session } = await import('node:inspector/promises');
  const session = new Session();
  session.connect();
  let enabled = false;
  return {
    async start() {
      if (!enabled) {
        await session.post('Profiler.enable');
        await session.post('Profiler.setSamplingInterval', { interval: 1000 });
        enabled = true;
      }
      await session.post('Profiler.start');
    },
    async stop() {
      return (await session.post('Profiler.stop')).profile;
    },
    disconnect: () => session.disconnect(),
  };
}

// Construct a new object, never forward inspector metadata (URLs, source, deoptimization details).
function clean(node: Profiler.ProfileNode): Profiler.ProfileNode {
  const { id, callFrame: f, children, hitCount } = node;
  const file = basename(f.url);
  const sqlite = f.url === 'node:sqlite' || f.url === 'bun:sqlite';
  const own =
    !f.url.includes('/node_modules/') &&
    /^(?:file:\/\/\/|\/|\$bunfs\/)/.test(f.url) &&
    /^[\w.-]+\.[cm]?[jt]sx?$/.test(file);
  const compiled = /^(?:file:\/\/)?\/\$bunfs\/root\/[\w.-]+$/.test(f.url);
  const url = sqlite ? 'node:sqlite' : own || compiled ? file : '';
  const functionName = !url ? '(other)' : /^[\w.$<>]+$/.test(f.functionName) ? f.functionName : 'anonymous';
  return {
    id,
    children,
    hitCount,
    callFrame: {
      functionName,
      url,
      scriptId: /^\d+$/.test(f.scriptId) ? f.scriptId : '0',
      lineNumber: url ? f.lineNumber : -1,
      columnNumber: url ? f.columnNumber : -1,
    },
  };
}

export function programs(profile: Profile, lastMs = Infinity): Frame[] {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parents = new Map<number, number>();
  for (const n of profile.nodes) for (const child of n.children ?? []) parents.set(child, n.id);
  const totals = new Map<string, Frame>();
  let at = profile.startTime,
    count = 0;
  const since = profile.endTime - lastMs * 1000;
  for (const [i, id] of (profile.samples ?? []).entries()) {
    at += profile.timeDeltas?.[i] ?? 0;
    if (at < since) continue;
    let node = nodes.get(id);
    let remaining = nodes.size;
    while (node && !node.callFrame.url && remaining-- > 0) node = nodes.get(parents.get(node.id) ?? -1);
    if (!node?.callFrame.url) continue;
    const { functionName, url, lineNumber } = node.callFrame;
    const key = functionName + ' ' + url + ' ' + lineNumber;
    const frame = totals.get(key) ?? [functionName, url, lineNumber + 1, 0];
    frame[3]++;
    totals.set(key, frame);
    count++;
  }
  return [...totals.values()]
    .sort((a, b) => b[3] - a[3])
    .slice(0, 10)
    .map(([fn, file, line, n]) => [fn, file, line, Math.round((n * 1000) / count) / 10]);
}

// A stall can split an explicit recording. Use one root, unique node IDs and the gap
// between the last sample of one chunk and the first of the next, in microseconds.
function combine(parts: Profile[]): Profile {
  const root: Profiler.ProfileNode = {
    id: 1,
    children: [],
    callFrame: {
      functionName: '(root)',
      url: '',
      scriptId: '0',
      lineNumber: -1,
      columnNumber: -1,
    },
  };
  const nodes = [root],
    samples: number[] = [],
    timeDeltas: number[] = [];
  const startTime = parts[0]!.startTime;
  let last = startTime;
  for (const part of parts) {
    const ids = new Map(part.nodes.map((node, i) => [node.id, i === 0 ? 1 : nodes.length + i]));
    root.children!.push(...(part.nodes[0]?.children ?? []).map((id) => ids.get(id)!));
    for (const n of part.nodes.slice(1))
      nodes.push({ ...n, id: ids.get(n.id)!, children: n.children?.map((id) => ids.get(id)!) });
    let at = part.startTime;
    for (const [i, id] of (part.samples ?? []).entries()) {
      at += part.timeDeltas?.[i] ?? 0;
      const us = Math.max(0, Math.round(at - last));
      timeDeltas.push(us);
      last += us;
      samples.push(ids.get(id)!);
    }
  }
  const profile = { nodes, samples, timeDeltas, startTime, endTime: parts.at(-1)!.endTime };
  // Chrome's timeline requires a sample even when no JS ran during the recording.
  if (!samples.length) {
    root.children!.push(nodes.length + 1);
    nodes.push({ id: nodes.length + 1, hitCount: 1, callFrame: { ...root.callFrame, functionName: '(idle)' } });
    samples.push(nodes.length);
    timeDeltas.push(0);
  }
  return profile;
}

/** One session per process. The watch drives rotation, so a delayed timer never
 * discards the only evidence of the stall it is about to report. */
export class Sampler {
  private readonly options: SamplerOptions;
  private readonly now: () => number;
  private driver?: Driver;
  private running = false;
  private failed = false;
  private closed = false;
  private due = Infinity;
  private queue = Promise.resolve();
  private active?: AbortController;
  private parts?: Profile[];

  constructor(options: SamplerOptions) {
    this.options = options;
    this.now = options.now ?? (() => performance.now());
  }

  private serial<T>(call: () => Promise<T>): Promise<T> {
    const result = this.queue.then(call);
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private async begin() {
    if (this.closed) return;
    this.driver ??= await (this.options.open ?? openInspector)();
    if (this.closed) return;
    await this.driver.start();
    this.running = true;
    this.due = this.now() + 10000;
  }

  private async take() {
    const p = await this.driver!.stop();
    this.running = false;
    this.due = Infinity;
    return p;
  }

  private disconnect() {
    const driver = this.driver;
    this.driver = undefined;
    this.running = false;
    this.due = Infinity;
    driver?.disconnect();
  }

  private unavailable() {
    this.failed = true;
    this.active?.abort();
    this.disconnect();
  }

  start() {
    return this.serial(async () => {
      if (this.options.continuous && !this.running && !this.failed && !this.closed) await this.begin();
    }).catch(() => this.unavailable());
  }

  /** Call on every watch tick. Only long stalls need to await a stack. */
  check(ms = 0): Promise<Frame[] | null> | null {
    if (!this.running || this.closed || (ms < 1000 && (this.active || this.now() < this.due))) return null;
    return this.serial(async () => {
      if (this.closed || !this.running) return null;
      const p = await this.take();
      await this.begin();
      if (ms < 1000) return null;
      p.nodes = p.nodes.map(clean);
      this.parts?.push(p);
      return programs(p, ms + 100);
    }).catch(() => {
      this.unavailable();
      return null;
    });
  }

  async record(seconds = 30): Promise<Recording> {
    if (this.closed) throw Error('closing');
    if (this.failed) throw Error('sampler_unavailable');
    if (this.active) throw Error('recording_busy');
    if (!Number.isInteger(seconds) || seconds < 5 || seconds > 120) throw Error('invalid_message');
    const controller = (this.active = new AbortController());
    try {
      await this.serial(async () => {
        if (this.running) await this.take();
        if (this.closed) return;
        this.parts = [];
        await this.begin();
      });
      if (!controller.signal.aborted) {
        const wait = this.options.delay ?? ((ms, signal) => delay(ms, undefined, { signal }));
        await wait(seconds * 1000, controller.signal);
      }
      return await this.serial(async () => {
        if (controller.signal.aborted) throw Error('closing');
        const p = await this.take();
        if (controller.signal.aborted) throw Error('closing');
        if (this.options.continuous) await this.begin();
        else this.disconnect();
        p.nodes = p.nodes.map(clean);
        this.parts!.push(p);
        const profile = combine(this.parts!);
        profile.vibenchRecordingSeconds = seconds;
        this.parts = undefined;
        return { profile, stack: programs(profile) };
      });
    } catch {
      if (this.closed) throw Error('closing');
      this.unavailable();
      throw Error('sampler_unavailable');
    } finally {
      this.active = undefined;
      this.parts = undefined;
    }
  }

  close() {
    this.closed = true;
    this.active?.abort();
    return this.serial(async () => {
      if (this.running) await this.take();
      this.disconnect();
    }).catch(() => this.unavailable());
  }
}
