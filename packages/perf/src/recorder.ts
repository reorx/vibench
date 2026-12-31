import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { currentOperation, inOperation } from './context.ts';
import type { StallLine, StallWatch } from './stalls.ts';
import type { Sampler } from './sampler.ts';
import {
  BUCKETS_MS,
  SPANS,
  type Blocked,
  type ErrorCount,
  type Frame,
  type Metrics,
  type MinuteRecord,
  type OperationKind,
  type PerfRecord,
  type Query,
  type Requests,
  type SlowQuery,
  type SlowRecord,
  type Source,
  type Span,
  type SpanName,
  type StallRecord,
  type Timing,
  type Via,
} from './types.ts';

export interface RecorderOptions {
  source: Source;
  version: string;
  write: (row: PerfRecord) => void;
  /** Unix milliseconds. */
  now?: () => number;
  /** Milliseconds on the StallWatch clock. */
  monotonic?: () => number;
  watch?: StallWatch;
  stack?: () => Frame[] | null;
  /** Code constants only. Unknown labels are collapsed before aggregation. */
  names: readonly string[];
  messages?: readonly string[];
  codes?: readonly string[];
}

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const empty = (): Timing => [0, 0, 0];
function add(t: Timing | Requests | Query, ms: number) {
  t[0]++;
  t[1] += ms;
  t[2] = Math.max(ms, t[2]);
}
function summary() {
  return {
    req: Object.create(null) as MinuteRecord['req'],
    work: Object.create(null) as MinuteRecord['work'],
    cmd: Object.create(null) as MinuteRecord['cmd'],
    stall: empty(),
  };
}

class Queries {
  private data = new Map<string, Query>();
  count(hash: string, ms: number, rows: number) {
    let q = this.data.get(hash);
    if (!q) this.data.set(hash, (q = [0, 0, 0, 0]));
    add(q, ms);
    q[3] += rows;
  }
  top() {
    // A busy request may have hundreds of different statements. Keep only the five
    // leaders while scanning, preserving first-seen order for equal totals.
    const best: [string, Query][] = [];
    this.data.forEach((query, hash) => {
      if (best.length === 5 && best[4]![1][1] >= query[1]) return;
      let index = best.length;
      while (index && best[index - 1]![1][1] < query[1]) index--;
      best.splice(index, 0, [hash, query]);
      if (best.length > 5) best.pop();
    });
    return best;
  }
  slow(): SlowQuery[] {
    return this.top().map(([hash, [count, total, , rows]]) => [hash, count, total, rows]);
  }
}

class RecordingTotals {
  readonly queries = new Queries();
  private readonly totals = new Map<string, { name: string; ms: number; sqlMs: number }>();
  readonly start: number;

  constructor(start: number) {
    this.start = start;
  }

  operation(name: string) {
    let row = this.totals.get(name);
    if (!row) this.totals.set(name, (row = { name, ms: 0, sqlMs: 0 }));
    return row;
  }

  top() {
    const top = [...this.totals.values()]
      .filter((row) => row.name !== 'unknown')
      .sort((a, b) => b.ms - a.ms || b.sqlMs - a.sqlMs)
      .slice(0, 10);
    const unknown = this.totals.get('unknown');
    if (unknown) top.push(unknown);
    return top;
  }
}

function normalize(sql: string) {
  return sql
    .replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g, "'…'")
    .replace(/\bin\s*\(\s*\?(?:\s*,\s*\?)+\s*\)/gi, 'in (?…)')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}
function messageKey(raw: string) {
  let depth = 0;
  const out: string[] = [];
  for (const c of raw) {
    if (c === '(' || c === '（') depth++;
    else if (c === ')' || c === '）') depth = Math.max(0, depth - 1);
    else if (!depth) out.push(c);
    if (out.length === 60) break;
  }
  return out.join('').trim();
}

function ordered(parts: Blocked[]) {
  const result: Blocked[] = [];
  for (const part of parts.sort((a, b) => a[0] - b[0])) {
    const prev = result.at(-1);
    if (prev && prev[2] === part[2] && prev[0] + prev[1] === part[0]) prev[1] += part[1];
    else result.push(part);
  }
  return result;
}

export class Operation {
  readonly at: number;
  readonly queries = new Queries();
  readonly spans: Span[] = [];
  private readonly recorder: Recorder;
  private readonly row: SlowRecord;
  private readonly start: number;
  ended = false;

  constructor(recorder: Recorder, kind: OperationKind, name: string, via?: Via, received?: number, started?: number) {
    this.recorder = recorder;
    this.at = received ?? recorder.now();
    this.start = started ?? recorder.monotonic();
    this.row = {
      ...recorder.base(this.at),
      clock: recorder.clock,
      mono: this.start,
      kind,
      name: recorder.label(name),
      via,
      ms: 0,
      spans: this.spans,
      blocked: [],
      sql: [],
    };
  }

  run<T>(call: () => T): T {
    return inOperation(this, call);
  }

  get name() {
    return this.row.name;
  }

  elapsed() {
    return Math.max(0, this.recorder.monotonic() - this.start);
  }

  span(name: SpanName, offset: number, ms: number, parent = -1, detail?: string) {
    if (this.ended || !SPANS.includes(name) || parent < -1 || parent >= this.spans.length) return -1;
    const span: Span = [name, offset, ms, parent];
    if (detail) span.push(this.recorder.label(detail));
    return this.spans.push(span) - 1;
  }

  /** Interval on the watch clock. Clip earlier work to this operation. */
  blocked(from: number, ms: number, name: string) {
    if (this.ended) return;
    const overlap = ms - Math.max(0, this.start - from);
    if (overlap > 0) this.row.blocked.push([Math.max(0, from - this.start), overlap, this.recorder.label(name)]);
  }

  end(options: { name?: string; bytes?: number; cut?: boolean } = {}): SlowRecord {
    const row = this.row;
    if (this.ended) return row;
    this.ended = true;
    row.ms = this.elapsed();
    if (options.name) row.name = this.recorder.label(options.name);
    if (options.cut) row.cut = true;
    if (options.bytes !== undefined) row.bytes = options.bytes;
    row.blocked = ordered(row.blocked);
    row.sql = this.queries.slow();
    this.recorder.finish(this, row);
    return row;
  }
}

export class Recorder {
  readonly clock = crypto.randomUUID();
  readonly monotonic: () => number;
  readonly now: () => number;
  readonly watch?: StallWatch;
  private readonly options: RecorderOptions;
  private readonly names: Set<string>;
  private readonly codes: Set<string>;
  private readonly messages: Set<string>;
  private readonly open = new Set<Operation>();
  private readonly cache = new Map<string, (ms: number, rows: number) => void>();
  private readonly dictionary = new Map<string, string>();
  private readonly defined = new Map<number, Set<string>>();
  private counts = summary();
  private errors = new Map<string, ErrorCount>();
  private queries = new Queries();
  private recent = new Queries();
  private recording?: RecordingTotals;
  private pending = new Set<Promise<void>>();
  private worst?: StallRecord;
  private readonly samples = new Map<string, SlowRecord>();
  private hour: number;
  private since: number;

  constructor(options: RecorderOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.monotonic = options.monotonic ?? (() => options.watch?.time() ?? performance.now());
    this.since = this.now();
    this.hour = Math.floor(this.since / hourMs);
    this.names = new Set(options.names);
    this.messages = new Set(options.messages?.map(messageKey));
    this.codes = new Set(options.codes ?? []);
    this.watch = options.watch;
    this.watch?.onCheck(
      (line, at, mono) => this.stall(line, line && line.ms >= 1000 ? options.stack?.() : null, at, mono),
      this.now,
    );
    this.watch?.onClaim((from, ms, name, owner) => {
      if (this.recording) {
        const overlap = ms - Math.max(0, this.recording.start - from);
        if (overlap > 0) this.recording.operation(this.label(name)).ms += overlap;
      }
      if (!this.open.size) return;
      for (const op of this.open) if (op !== owner) op.blocked(from, ms, name);
    });
  }
  base(at: number) {
    return { at, v: this.options.version, source: this.options.source };
  }
  label(name: string) {
    return this.names.has(name) ? name : 'unknown';
  }

  /** Route templates from the host's router, never a request path. */
  register(name: string) {
    this.names.add(name);
  }

  get idle() {
    return !this.open.size && !Object.keys(this.counts.req).length;
  }

  begin(kind: OperationKind, name: string, via?: Via, received?: number, started?: number) {
    const op = new Operation(this, kind, name, via, received, started);
    this.open.add(op);
    return op;
  }

  /** A timed subtask, or a batch of observations from a remote clock. */
  count(kind: OperationKind, name: string, ms: number, via: Via = 'w') {
    name = this.label(name);
    if (kind === 'request') {
      const req = (this.counts.req[via + ' ' + name] ??= [0, 0, 0, Array(BUCKETS_MS.length + 1).fill(0)]);
      add(req, ms);
      const index = BUCKETS_MS.findIndex((limit) => ms <= limit);
      req[3][index < 0 ? BUCKETS_MS.length : index]!++;
    } else {
      const map = kind === 'command' ? this.counts.cmd : this.counts.work;
      add((map[name] ??= empty()), ms);
    }
  }

  finish(op: Operation, row: SlowRecord) {
    if (!this.open.delete(op)) return;
    this.rollHour();
    this.count(row.kind, row.name, row.ms, row.via);
    if (row.kind === 'startup' || row.ms >= 300 || row.cut) this.emit(row);
    else if (Math.floor(row.at / hourMs) !== this.hour) this.emit(row);
    else if ((this.samples.get(row.name)?.ms ?? -1) < row.ms) this.samples.set(row.name, row);
  }

  /** SQL templates only. Never pass bound values. */
  query(sql: string, ms: number, rows: number) {
    this.prepareQuery(sql)(ms, rows);
  }

  /** Resolve the template once when a statement enters a connection's cache.
   * Only the hash is fixed. Each execution can belong to a different request. */
  prepareQuery(sql: string) {
    const existing = this.cache.get(sql);
    if (existing) return existing;
    const text = normalize(sql);
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 16);
    this.dictionary.set(hash, text);
    const record = (ms: number, rows: number) => {
      this.queries.count(hash, ms, rows);
      this.recent.count(hash, ms, rows);
      const current = this.open.size ? currentOperation() : undefined;
      const op = current && this.open.has(current) ? current : undefined;
      if (this.recording) {
        this.recording.queries.count(hash, ms, rows);
        if (ms > 0) this.recording.operation(op?.name ?? 'unknown').sqlMs += ms;
      }
      op?.queries.count(hash, ms, rows);
    };
    if (this.cache.size >= 2048) this.cache.clear();
    this.cache.set(sql, record);
    return record;
  }

  error(raw: string, fields: { operation?: string; name?: string; code?: string } = {}) {
    const { name = '', code = '' } = fields;
    if ((fields.operation ?? name) === 'fs.stat' && (code === 'path_not_found' || code === 'not_a_file')) return;
    const message = messageKey(raw);
    const err = {
      ...(fields.operation ? { operation: this.label(fields.operation) } : {}),
      message: this.messages.has(message) ? message : 'unknown',
      name: /^[a-z._]+$/.test(name) ? this.label(name) : '',
      code: /^[a-z._]+$/.test(code) && this.codes.has(code) ? code : '',
      count: 0,
      total: 0,
    };
    const key = JSON.stringify(err);
    const existing = this.errors.get(key);
    if (existing) existing.count++;
    else this.errors.set(key, { ...err, count: 1 });
  }

  observe(sampler: Pick<Sampler, 'check'>) {
    this.watch?.onCheck((line, at, mono) => this.stall(line, sampler.check(line?.ms), at, mono), this.now);
  }

  /** The recording can span minute boundaries. Count executions, not preparations. */
  async record(sampler: Pick<Sampler, 'record'>, seconds: number) {
    if (this.recording) throw Error('recording_busy');
    const totals = (this.recording = new RecordingTotals(this.watch?.time() ?? 0));
    try {
      const recording = await sampler.record(seconds);
      const sql = totals.queries
        .top()
        .map(([hash, [count, ms, , rows]]) => ({ text: this.dictionary.get(hash)!, count, ms, rows }));
      return { ...recording, sql, operations: totals.top() };
    } finally {
      this.recording = undefined;
    }
  }

  /** Freeze the window before waiting for inspector. It can reply after the next query or tick. */
  stall(line?: StallLine, stack: Frame[] | Promise<Frame[] | null> | null = null, at?: number, mono?: number) {
    const recent = this.recent;
    this.recent = new Queries();
    if (!line) return;
    add(this.counts.stall, line.ms);
    const { ms, cpuMs, coreWaitMs, diskReadMb, pageReads, load, unnamedMs } = line;
    const row: StallRecord = {
      ...this.base(at ?? this.now()),
      kind: 'stall',
      clock: this.clock,
      mono: mono ?? this.monotonic(),
      ms,
      cpuMs,
      coreWaitMs,
      diskReadMb,
      pageReads,
      load,
      unnamedMs,
      work: line.work.map(({ name, ms, count }) => ({ name: this.label(name), ms, count })),
      open: line.open.map((name) => this.label(name)),
      sql: recent.slow(),
      stack: null,
    };
    const publish = (frames: Frame[] | null) => {
      row.stack =
        frames
          ?.slice(0, 10)
          .map(([fn, file, n, p]) => [/^[\w.$<>]+$/.test(fn) ? fn : 'unknown', basename(file), n, p] as Frame) ?? null;
      this.emit(row);
    };
    if (ms >= 1000 && stack instanceof Promise) {
      const task = stack.then(publish, () => publish(null)).finally(() => this.pending.delete(task));
      this.pending.add(task);
    } else if (ms >= 1000) publish(Array.isArray(stack) ? stack : null);
    else if (ms >= 400 && row.source === 'server') this.emit(row);
    else if (ms > (this.worst?.ms ?? 0)) this.worst = row;
  }

  /** Called by the host once per minute, even when idle. */
  minute(metrics: Partial<Metrics> = {}): MinuteRecord {
    this.rollHour();
    if (this.worst) this.emit(this.worst);
    this.worst = undefined;
    const { req, work, cmd } = this.counts;
    const err = [...this.errors.values()];
    for (const e of err) {
      const name = e.operation ?? e.name;
      e.total =
        (work[name]?.[0] ?? 0) + (cmd[name]?.[0] ?? 0) + (req['w ' + name]?.[0] ?? 0) + (req['t ' + name]?.[0] ?? 0);
    }
    const row: MinuteRecord = {
      ...this.base(this.since),
      kind: 'minute',
      ...(this.options.source === 'server' ? { allStalls400: true as const } : {}),
      ...this.counts,
      sql: Object.fromEntries(this.queries.top()),
      err,
      up: metrics.up ?? 0,
      cpuMs: metrics.cpuMs ?? null,
      waitMs: metrics.waitMs ?? null,
      readMb: metrics.readMb ?? null,
      wroteMb: metrics.wroteMb ?? null,
      memMb: metrics.memMb ?? null,
      heapMb: metrics.heapMb ?? null,
      objects:
        metrics.objects &&
        Object.fromEntries(Object.entries(metrics.objects).filter(([name]) => /^[\w.$<> ]+$/.test(name))),
      size: metrics.size && { dbMb: metrics.size.dbMb, walMb: metrics.size.walMb, entries: metrics.size.entries },
    };
    this.since = this.now();
    this.counts = summary();
    this.errors.clear();
    this.queries = new Queries();
    this.emit(row);
    return row;
  }

  close(metrics?: Partial<Metrics>) {
    this.minute(metrics);
    this.watch?.onWork(undefined);
    this.rollHour(true);
    this.watch?.onClaim(undefined);
    this.watch?.onCheck(undefined);
    return Promise.all(this.pending);
  }

  private rollHour(force = false) {
    const hour = Math.floor(this.now() / hourMs);
    if (!force && hour === this.hour) return;
    for (const row of this.samples.values()) this.emit(row);
    this.samples.clear();
    this.hour = hour;
  }
  private emit(row: Exclude<PerfRecord, { kind: 'sql' | 'stallHit' }>) {
    const day = Math.floor(row.at / 86400000);
    const hashes = row.kind === 'minute' ? Object.keys(row.sql) : row.sql.map((q) => q[0]);
    // A stall in the new day may be written before the previous minute or hourly samples.
    let defined = this.defined.get(day);
    if (!defined) {
      for (const old of this.defined.keys()) if (old < day - 1) this.defined.delete(old);
      this.defined.set(day, (defined = new Set()));
    }
    const text: Record<string, string> = {};
    for (const hash of hashes) {
      if (defined.has(hash)) continue;
      text[hash] = this.dictionary.get(hash)!;
      defined.add(hash);
    }
    if (Object.keys(text).length) this.options.write({ ...this.base(row.at), kind: 'sql', text });
    this.options.write(row);
  }
}
