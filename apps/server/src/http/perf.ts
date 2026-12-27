import type { PageErrors, PageOperations, PageSample } from '@vibench/http';
import { BUCKETS_MS, type MinuteRecord, type PerfFiles, type SlowRecord, type Via } from '@vibench/perf';
import { readBodyText } from './body.ts';

const names: readonly string[] = [
  'opening',
  'coordinator',
  'worker',
  'message',
  'upload',
  'search',
  'reconnect',
] satisfies PageOperations;
const errors: readonly string[] = [
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'URIError',
  'DOMException',
] satisfies PageErrors;
const ms = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 86400000;
const count = (n: number) => Number.isInteger(n) && n > 0 && n <= 1000000;
const hour = 3600000;

export async function pagePerformance(request: Request, page: PageRecords | undefined, via: Via) {
  const text = await readBodyText(request, 16 * 1024);
  const rows: unknown = JSON.parse(text);
  if (page && Array.isArray(rows)) page.receive(rows, via);
  return new Response(null, { status: 204 });
}

function sample(row: unknown[]): row is PageSample {
  if (row.length !== 10 || typeof row[0] !== 'string' || !names.includes(row[0])) return false;
  const numbers = row.slice(1);
  if (!numbers.every(ms)) return false;
  const [age, total, ...parts] = numbers;
  return age! >= total! && Math.abs(parts.reduce((a, b) => a + b, 0) - total!) < 0.1;
}

/** Same writer and rotation as the Server. Only reconstruct rows from known constants and bounded numbers. */
export class PageRecords {
  private routes = new Map<string, string>();
  private minute?: MinuteRecord;
  private samples = new Map<string, SlowRecord>();
  private readonly write: PerfFiles['write'];
  private readonly now: () => number;
  private readonly version: string;

  constructor(write: PerfFiles['write'], now: () => number, version: string) {
    this.write = write;
    this.now = now;
    this.version = version;
  }

  register(method: string, path: string) {
    if (
      method === 'ALL' ||
      !path.startsWith('/api/') ||
      /^\/api\/(?:auth|perf|passkey-links|devices\/pairings|relay\/join|cli\/authorizations)(?:\/|$)/.test(path)
    )
      return;
    this.routes.set(method + ' ' + path.replace(/:[\w]+/g, ':id'), method + ' ' + path);
    if (method === 'GET') this.register('HEAD', path);
  }

  flush(closing = false) {
    if (this.minute) this.write(this.minute);
    this.minute = undefined;
    for (const [name, row] of this.samples) {
      if (closing || Math.floor(row.at / hour) < Math.floor(this.now() / hour)) {
        this.write(row);
        this.samples.delete(name);
      }
    }
  }

  receive(rows: unknown[], via: Via) {
    const now = this.now();
    const minute: MinuteRecord = this.minute ?? {
      kind: 'minute',
      source: 'page',
      v: this.version,
      at: now,
      up: 0,
      cpuMs: null,
      waitMs: null,
      readMb: null,
      wroteMb: null,
      memMb: null,
      heapMb: null,
      work: {},
      req: {},
      cmd: {},
      sql: {},
      err: [],
      stall: [0, 0, 0],
    };
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const [name, a, b, c] = row;
      if (name === 'route') {
        const route = this.routes.get(a);
        if (!route || !count(b)) continue;
        const key = via + ' ' + route;
        const req = (minute.req[key] ??= [0, 0, 0, Array(BUCKETS_MS.length + 1).fill(0)]);
        req[0] += b;
      } else if (name === 'error') {
        if (!errors.includes(a) || !Number.isInteger(b) || b < 0 || b > 0xffffffff || !count(c)) continue;
        // The report's safe labels allow letters only. Map hex digits 0–9 to g–p.
        const code = 'fn.' + b.toString(16).replace(/\d/g, (n: string) => String.fromCharCode(103 + Number(n)));
        const prev = minute.err.find((e) => e.name === a && e.code === code);
        if (prev) prev.count += c;
        else if (minute.err.length < 128) minute.err.push({ name: a, code, count: c, total: 0, message: 'script' });
      } else if (name === 'event' || name === 'longtask') {
        if (!count(a) || !ms(b) || !ms(c) || c > b) continue;
        add(minute, name, a, b, c);
      } else if (sample(row)) {
        add(minute, row[0], 1, row[2], row[2]);
        this.operation(row, now, via);
      } else continue;
      this.minute = minute;
    }
  }

  private operation(
    [name, age, ms, road, draw, receive, handle, save, device, gzip]: PageSample,
    now: number,
    via: Via,
  ) {
    const at = now - age;
    const row: SlowRecord = {
      source: 'page',
      kind: 'page',
      v: this.version,
      via,
      name,
      at,
      ms,
      spans: [],
      blocked: [],
      sql: [],
    };
    let offset = 0;
    for (const [key, length] of Object.entries({ road, receive, handle, save, device, gzip, draw })) {
      if (length) row.spans.push([key as SlowRecord['spans'][number][0], offset, length, -1]);
      offset += length;
    }
    if (ms >= 300) return this.write(row);
    const key = name + Math.floor(at / hour);
    if (ms > (this.samples.get(key)?.ms ?? -1)) this.samples.set(key, row);
  }
}

function add(minute: MinuteRecord, name: string, count: number, sum: number, max: number) {
  const t = (minute.work[name] ??= [0, 0, 0]);
  t[0] += count;
  t[1] += sum;
  t[2] = Math.max(t[2], max);
}
