import type {
  PageErrors,
  PageOperation,
  PageOperations as Names,
  PagePerformance,
  PageReading,
  PageSample,
} from '@vibench/http';
import { routePattern } from './traffic-recorder.ts';

const names: readonly string[] = [
  'opening',
  'coordinator',
  'worker',
  'message',
  'upload',
  'search',
  'reconnect',
] satisfies Names;
const errors = [
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'URIError',
  'DOMException',
] satisfies PageErrors;
const minute = 60000;
const limit = 16 * 1024;
const batch = 5000;
const now = () => Math.round(performance.now());
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
interface Options {
  key: string;
  storage?: Store;
  busy(): boolean;
  painted(run: () => void): void;
  send(rows: PagePerformance): Promise<void>;
  excluded?(): boolean;
}
interface Measurement {
  name: PageOperation;
  key?: string;
  since: number;
  covered: number;
  parts: number[];
  painting?: boolean;
  pending?: number;
  ended?: boolean;
}

const phases = ['receive', 'handle', 'save', 'device', 'gzip'];
function measure(name: PageOperation, since: number): Measurement {
  return { name, since, covered: since, parts: [0, 0, 0, 0, 0, 0] };
}

/** Only the portion extending the wait counts. Parallel reads can never make a page take longer than it did. */
function include(op: Measurement, start: number, end: number, header: string) {
  // Server-Timing is in hundredths of a millisecond. Accumulate integer ticks.
  let left = 100 * (end - Math.max(start, op.covered));
  if (left <= 0) return;
  op.covered = end;
  for (const field of header.split(',')) {
    const match = /^\s*([a-z]+);dur=(\d+(?:\.\d+)?)\s*$/.exec(field);
    if (!match) continue;
    const index = phases.indexOf(match[1]!);
    if (index < 0) continue;
    const ms = Math.min(left, Math.round(100 * Number(match[2])));
    op.parts[index + 1]! += ms;
    left -= ms;
  }
  op.parts[0]! += left;
}

function sample(op: Measurement, end: number): PageSample {
  const ms = end - op.since;
  const [road, receive, handle, save, device, gzip] = op.parts.map((ticks) => ticks / 100);
  return [
    op.name,
    op.since,
    ms,
    road!,
    (ms * 100 - op.parts.reduce((a, b) => a + b, 0)) / 100,
    receive!,
    handle!,
    save!,
    device!,
    gzip!,
  ];
}

function routeOf(method: string, path: string) {
  return routePattern(method, path.split('?')[0]!).replace(/:[a-z]+/g, ':id');
}

/** Even a stack frame can have a user-supplied name. Group the first named frame by a number only. */
function functionHash(stack = '') {
  const fn = /(?:^|\n)(?:\s*at (?:async )?)?([\w$.]+)(?:@| \()/.exec(stack)?.[1];
  if (!fn) return 0;
  let hash = 2166136261;
  for (const char of fn) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

function valid(row: unknown): row is PageReading {
  if (!Array.isArray(row)) return false;
  const [name, a, b, c] = row;
  if (name === 'route') {
    if (row.length !== 3 || !Number.isSafeInteger(b) || typeof a !== 'string' || a.length > 256) return false;
    const [method, path] = a.split(' ');
    return !!path && /^(GET|POST|PUT|PATCH|DELETE|HEAD) \/api\//.test(a) && routeOf(method!, path) === a;
  }
  if (name === 'error') return row.length === 4 && errors.includes(a) && [b, c].every(Number.isSafeInteger);
  if (name === 'event' || name === 'longtask') return row.length === 4 && row.slice(1).every(Number.isSafeInteger);
  return names.includes(name) && row.length === 10 && row.slice(1).every(Number.isFinite);
}

/** All strings are ASCII from fixed tables. A prefix that fits, including brackets and commas. */
function take(rows: PagePerformance, bytes: number) {
  let size = 1;
  let i = 0;
  for (const row of rows) {
    size += 1 + JSON.stringify(row).length;
    if (size > bytes) break;
    i++;
  }
  return rows.splice(0, i);
}

/** One signed-in tab. No periodic work when empty. IDs are used only to match an in-flight action to its view. */
export class PageOperations {
  private options?: Options;
  private signed = false;
  private hidden = false;
  private operations = new Map<string, Measurement>();
  private uploads = 0;
  private rows: PagePerformance = [];
  private counts = new Map<string, PageReading>();
  private timer?: ReturnType<typeof setTimeout>;
  private epoch = 0;
  private sending = false;
  private last = -Infinity;

  start(options: Options) {
    this.options = options;
  }

  /** First reads race /me. Keep their numeric intervals in memory only until the login is known. */
  opening() {
    if (this.options && !this.options.excluded?.()) this.operations.set('opening', measure('opening', 0));
  }

  login(signed: boolean) {
    if (!signed) {
      this.epoch++;
      this.operations.clear();
      this.counts.clear();
      this.rows = [];
      clearTimeout(this.timer);
      this.timer = undefined;
      this.uploads = 0;
      if (this.signed) this.saved(true);
    }
    this.signed = signed;
    if (signed && !this.hidden) this.restore();
  }

  private get active() {
    return this.options && this.signed && !this.hidden && !this.options.excluded?.();
  }

  begin(name: PageOperation, key = '', since = now()) {
    if (!this.active || (name === 'coordinator' && this.operations.has('opening'))) return;
    const id = name === 'message' ? name + key : name;
    if (name === 'reconnect' && this.operations.has(id)) return;
    if (this.operations.size >= 64) this.operations.delete(this.operations.keys().next().value!);
    this.operations.set(id, { ...measure(name, Math.round(since)), key });
  }

  cancel(name: PageOperation) {
    this.operations.delete(name);
  }

  connected() {
    const op = this.operations.get('reconnect');
    if (op) include(op, op.since, now(), '');
  }

  drawn(name: PageOperation, key = '') {
    const id = name === 'message' ? name + key : name;
    const op = this.operations.get(id);
    if (!op || op.painting || (op.key && key !== op.key) || !this.active) return;
    if (name === 'reconnect' && op.pending) {
      op.ended = true;
      return;
    }
    op.painting = true;
    this.options!.painted(() => {
      if (this.operations.get(id) !== op) return;
      this.operations.delete(id);
      this.finish(op);
    });
  }

  private finish(op: Measurement) {
    if (!this.active) return;
    this.rows.push(sample(op, now()));
    if (this.rows.length > 1024) this.rows.shift();
    this.schedule();
  }

  readonly request = (method: string, path: string, sendId?: string) => {
    if (
      !this.options ||
      (!this.active && !this.operations.has('opening')) ||
      /^\/api\/(?:auth|perf|passkey-links|devices\/pairings|relay\/join|cli\/authorizations)(?:\/|$)/.test(path)
    )
      return;
    const start = now();
    const epoch = this.epoch;
    const route = routeOf(method, path);
    // The shared Issue/Workbench composer sends one message at a time per session.
    const session = sendId && path.startsWith('/api/sessions/');
    if (session) this.begin('message', sendId, start);
    const upload = route === 'POST /api/attachments' ? measure('upload', start) : undefined;
    if (upload) this.uploads++;
    const targets = upload
      ? [upload]
      : [...this.operations.values()].filter((op) => {
          switch (op.name) {
            case 'worker':
              return route.endsWith('/workers/:id/items') || route === 'GET /api/sessions/:id/items';
            case 'search':
              return route.endsWith('/search');
            case 'message':
              return !!sendId && op.key === sendId;
            case 'reconnect':
            case 'opening':
              return method === 'GET';
            default:
              return false;
          }
        });
    const reconnect = targets.find((op) => op.name === 'reconnect');
    if (reconnect) reconnect.pending = (reconnect.pending ?? 0) + 1;
    return (response?: Response) => {
      if (epoch !== this.epoch) return;
      if (reconnect?.pending) {
        reconnect.pending--;
        if (!reconnect.pending && reconnect.ended && this.operations.get('reconnect') === reconnect)
          this.drawn('reconnect');
      }
      if (upload) this.uploads--;
      if (this.active) {
        const prev = this.counts.get(route);
        if (prev?.[0] === 'route') prev[2]++;
        else if (this.counts.size < 256) this.counts.set(route, ['route', route, 1]);
      }
      if (!response?.ok) {
        if (session) this.operations.delete('message' + sendId);
        return;
      }
      const end = now();
      const header = response.headers.get('Server-Timing') ?? '';
      // Touch prefetch starts on pointerup, before the click reaches the loader. Count only
      // the part still outstanding while opening the requested Coordinator.
      const current = this.operations.get('coordinator');
      if (
        current &&
        method === 'GET' &&
        route.startsWith('GET /api/coordinators/:id') &&
        path.split('/')[3]?.split('?')[0] === current.key
      )
        include(current, start, end, header);
      for (const op of targets) include(op, start, end, header);
      if (upload && this.active)
        this.options!.painted(() => {
          if (epoch === this.epoch) this.finish(upload);
        });
    };
  };

  error(reason: unknown) {
    if (!this.active) return;
    const error = reason instanceof Error ? reason : undefined;
    const kind = errors.find((name) => name === error?.name) ?? 'Error';
    const hash = functionHash(error?.stack);
    const key = kind + hash;
    const prev = this.counts.get(key);
    if (prev?.[0] === 'error') prev[3]++;
    else if (this.counts.size < 256) this.counts.set(key, ['error', kind, hash, 1]);
    this.schedule();
  }

  observed(name: 'event' | 'longtask', duration: number) {
    if (!this.active) return;
    const ms = Math.round(duration);
    const prev = this.counts.get(name);
    if (prev && (prev[0] === 'event' || prev[0] === 'longtask')) {
      prev[1]++;
      prev[2] += ms;
      prev[3] = Math.max(ms, prev[3]);
    } else this.counts.set(name, [name, 1, ms, ms]);
    if (name === 'event') this.schedule();
  }

  private schedule() {
    if (this.timer || !this.active) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, minute);
  }

  private collect() {
    this.rows.push(...this.counts.values());
    this.counts.clear();
  }

  private async flush() {
    if (!this.active || !this.options) return;
    if (this.uploads || this.options.busy() || this.sending || now() - this.last < minute) return this.schedule();
    this.collect();
    if (!this.rows.length) return;
    const at = now();
    const rows = this.rows.map((row) => elapsed(row, at));
    const sending = take(rows, batch);
    this.rows.splice(0, sending.length);
    if (this.rows.length) this.schedule();
    this.last = at;
    this.sending = true;
    try {
      await this.options.send(sending);
    } catch {
      // A lost observation never wakes up the user or the connection.
    } finally {
      this.sending = false;
    }
  }

  visibility(hidden: boolean) {
    this.hidden = hidden;
    if (!this.signed) return;
    if (!hidden) return this.restore();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.operations.clear();
    this.collect();
    this.saved(false);
  }

  private saved(clear: boolean) {
    if (!this.options?.storage) return;
    const { storage, key } = this.options;
    try {
      if (clear) return storage.removeItem(key);
      if (!this.rows.length) return;
      const at = now();
      const latest = this.rows.map((row) => elapsed(row, at)).reverse();
      storage.setItem(key, JSON.stringify([Date.now(), take(latest, limit - 24).reverse()]));
      this.rows = [];
    } catch {
      // Storage can be disabled or full. Keep what is still in memory.
    }
  }

  private restore() {
    const { storage, key } = this.options!;
    try {
      const text = storage?.getItem(key);
      if (text) {
        storage!.removeItem(key);
        if (text.length <= limit) {
          const [when, rows] = JSON.parse(text);
          const at = now() - Math.max(0, Date.now() - when);
          if (Number.isSafeInteger(when) && Array.isArray(rows))
            this.rows.unshift(...rows.filter(valid).map((row) => elapsed(row, at)));
        }
      }
    } catch {
      // Storage is optional and untrusted.
    }
    if (this.rows.some(([name]) => name !== 'longtask' && name !== 'route')) this.schedule();
  }
}

/** The second slot is a monotonic start in memory, an age on the wire and in storage. */
function elapsed(row: PageReading, at: number): PageReading {
  if (row.length !== 10) return row;
  const copy: PageSample = [...row];
  copy[1] = at - row[1];
  return copy;
}

export const operations = new PageOperations();

export function observeInteractions(page: PageOperations) {
  if (typeof PerformanceObserver === 'undefined') return;
  for (const type of ['event', 'longtask'] as const) {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) continue;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (type === 'longtask' || entry.name === 'click') page.observed(type, entry.duration);
      }
    });
    const options = type === 'event' ? { type, durationThreshold: 16 } : { type };
    observer.observe(options);
  }
}
