import type { Database } from 'bun:sqlite';
import { COMMAND_NAMES, ERROR_CODES, type Command, type Result } from '@vibench/protocol';
import {
  PerfFiles,
  Recorder,
  Sampler,
  StallWatch,
  usage,
  type Metrics,
  type Operation,
  type SpanName,
} from '@vibench/perf';
import type { Logger } from './log.ts';
import { VERSION } from './version.ts';

const backlog = 'event backlog';
const messages = [
  'command failed',
  'failed to handle a message',
  'ignored a frame that is not JSON',
  'could not build hello',
  'no welcome from the server, reconnecting',
  'disconnected',
  'the device store cannot be used; running without the sessions of this device',
  'the device store is corrupt; moving it aside and making a new one',
  'the sessions of this device could not start; running without them',
  'result dropped, the connection is gone',
  'performance sample failed',
  backlog,
];

function objects(): Record<string, number> {
  const counts: Record<string, number> = require('bun:jsc').heapStats().objectTypeCounts;
  return Object.fromEntries(
    Object.entries(counts).filter(([name, n]) => /^[\w.$<> ]+$/.test(name) && Number.isSafeInteger(n) && n >= 0),
  );
}

/** The first connection only. Subsequent retries can interrupt a handshake or reconciliation. */
export class Startup {
  private since = 0;
  private phase: SpanName = 'config';
  constructor(private op: Operation) {}

  step(next: SpanName, measuredMs?: number) {
    if (this.op.ended) return;
    const end = this.op.elapsed();
    this.op.span(this.phase, this.since, measuredMs ?? end - this.since);
    this.phase = next;
    this.since = end;
  }

  finish(cut = false) {
    if (this.op.ended) return;
    this.step('align');
    this.op.end({ cut });
  }
}

export class DevicePerformance {
  readonly log: Logger;
  readonly startup: Startup;
  readonly recorder: Recorder;
  private readonly watch: StallWatch;
  private readonly files: PerfFiles;
  private readonly timer: ReturnType<typeof setInterval>;
  private previous = usage();
  private nextHeap: number;
  private behind = false;

  constructor(
    dir: string,
    log: Logger,
    now?: () => number,
    private readonly sampler = new Sampler({ continuous: false }),
    monotonic = now,
  ) {
    this.watch = new StallWatch(log, monotonic);
    this.files = new PerfFiles({
      dir,
      owner: 'device',
      maxBytes: 50_000_000,
      now,
      onError: (error) => log.warn('performance recording stopped', { error: String(error) }),
    });
    this.recorder = new Recorder({
      source: 'device',
      version: VERSION,
      watch: this.watch,
      write: this.files.write,
      now,
      names: [...COMMAND_NAMES, 'startup', 'claude', 'codex', 'agy', 'pi', 'sessions', backlog],
      messages,
      codes: ERROR_CODES,
    });
    this.recorder.observe(this.sampler);
    this.startup = new Startup(this.recorder.begin('startup', 'startup'));
    this.nextHeap = this.recorder.now() + 6 * 3600000;
    // Never copy arbitrary log fields. A command throwing and its resulting warning count just once.
    const entry =
      (level: 'warn' | 'error'): Logger['warn'] =>
      (message, fields) => {
        if (message !== 'command failed' && message !== 'command threw') this.recorder.error(message);
        log[level](message, fields);
      };
    this.log = { ...log, warn: entry('warn'), error: entry('error') };
    this.watch.start();
    this.timer = setInterval(() => {
      try {
        this.minute();
      } catch (error) {
        this.log.warn('performance sample failed', { error: String(error) });
      }
    }, 60000).unref();
  }

  sessions(work: () => void) {
    this.watch.run('sessions', work);
  }

  /** Bind the watch to this command without carrying a timing context into the long-lived agent callbacks. */
  begin(command: Command, received: number, started: number) {
    const op = this.recorder.begin('command', command.name, undefined, received, started);
    const end = this.watch.begin(command.name, false, op);
    const from = op.elapsed();
    op.span('queue', 0, from);
    const agent = command.name === 'agent.inspect' ? command.payload.agent : undefined;
    return (result: Result, tookMs: number) => {
      end();
      op.span(agent ? 'agent' : 'handle', from, tookMs, -1, agent);
      op.end();
      if (!result.ok)
        this.recorder.error('command failed', { operation: result.name, name: result.name, code: result.error.code });
    };
  }

  /** Read only the ready part of as_outbox_open. Waiting events are deliberately held, detached ones never sent. */
  checkBacklog(client: Database) {
    try {
      const rows = client
        .query(`SELECT o.created_at FROM as_outbox o JOIN as_sync s ON s.session_id=o.session_id
        WHERE o.state='ready' AND s.detached=0 LIMIT 101`)
        .all() as { created_at: string }[];
      const now = this.recorder.now();
      const age = rows.reduce((oldest, r) => Math.max(oldest, now - Date.parse(r.created_at)), 0);
      const behind = rows.length > 100 || age > 1000;
      if (behind && !this.behind) {
        this.recorder.count('work', backlog, age);
        this.log.warn(backlog, { atLeast: rows.length, ageMs: Math.round(age) });
      }
      this.behind = behind;
    } catch (error) {
      this.log.warn('performance sample failed', { error: String(error) });
    }
  }

  async memory() {
    const counts = objects();
    return { objects: counts, file: await this.files.writeMemory(counts) };
  }

  async record(seconds: number) {
    const { profile, stack } = await this.recorder.record(this.sampler, seconds);
    return { file: await this.files.writeProfile(profile), stack };
  }

  private metrics(): Metrics {
    const before = this.previous;
    const sample = (this.previous = usage());
    const cpuMs = sample.cpuMs - before.cpuMs;
    const memory = process.memoryUsage();
    const mb = (a?: number | null, b?: number | null) => (a == null || b == null ? null : (b - a) / 1e6);
    return {
      up: Math.floor(process.uptime()),
      cpuMs,
      waitMs:
        before.runnableMs === null || sample.runnableMs === null
          ? null
          : Math.max(0, sample.runnableMs - before.runnableMs - cpuMs),
      readMb: mb(before.diskBytes, sample.diskBytes),
      wroteMb: mb(before.writtenBytes, sample.writtenBytes),
      memMb: (sample.footprint ?? memory.rss) / 1e6,
      heapMb: memory.heapUsed / 1e6,
    };
  }

  minute() {
    const values = this.metrics();
    if (this.recorder.now() >= this.nextHeap && this.recorder.idle) {
      this.nextHeap = this.recorder.now() + 6 * 3600000;
      values.objects = objects();
    }
    return this.recorder.minute(values);
  }

  async close() {
    clearInterval(this.timer);
    this.watch.stop();
    await this.sampler.close();
    this.startup.finish(true);
    await this.recorder.close(this.metrics());
    await this.files.flush();
  }
}
