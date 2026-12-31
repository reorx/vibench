// The page's traffic recorder (kb/plans/2026-12-07-runtime-layering/stream-subscriptions.md, S6 and
// 「逻辑变动 / 量测」): how many requests the page sends and what each reads, how long each takes to be
// read to its end, what the push channel brings, how long a Coordinator's page takes from a
// `coordinator.updated` to the end of the read it set off, how long the page took to open and how often
// it stood still (page-timing.ts). Turned on with `?vibench-record=on` in
// the address, remembered in localStorage, off with `?vibench-record=off`; in every build, off by
// default, nothing kept while off. Nothing leaves the page: the summary is copied by hand, and it
// holds no id, name or query value (`pagePattern`).

import { type ApiError, bodyFailure, markBodyFailure } from './api/client.ts';
import { browserSigns, type Opening, type PageSigns, PageTiming, STALL_MS } from './page-timing.ts';

/** The address's parameter that turns the recorder on (`on`) or off (`off`). */
const RECORD_PARAM = 'vibench-record';
/** Where the switch is remembered. */
export const RECORD_KEY = 'vibench.record.v1';

type SwitchStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Whether the recorder is on: the address's parameter says so and is remembered, or else what was
 * remembered. `on` and `off` say what they mean, so a reload with the same address changes nothing.
 * Storage that refuses is no error: the address decides this once.
 */
export function recordSwitch(search: string, storage: SwitchStorage | undefined): boolean {
  const asked = new URLSearchParams(search).get(RECORD_PARAM);
  if (asked === 'on' || asked === 'off') {
    attempt(() => (asked === 'on' ? storage?.setItem(RECORD_KEY, 'on') : storage?.removeItem(RECORD_KEY)));
    return asked === 'on';
  }
  return attempt(() => storage?.getItem(RECORD_KEY)) === 'on';
}

function attempt<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}

/**
 * The literal segments of the API's routes (as lib/api/client.ts builds them) and of the page's
 * addresses (app/paths.ts): only these are kept in a pattern. Anything else is a placeholder, so
 * no id, name or code the user made can be in an export; a route added without its words here only
 * reads less well (test/traffic-recorder.test.ts says which words are missing).
 */
export const ROUTE_WORDS: ReadonlySet<string> = new Set([
  'perf',
  'usage',
  'page',
  'pages',
  ...['update', 'download', 'restart'],
  ...['project-list', 'details'],
  ...['folders', 'places', 'dialog'],
  'coordinator-preference',
  'guidelines',
  'deputy-seen',
  'makeup',
  'opened',
  'cards',
  ...['alerts', 'claim', 'notices', 'notifications', 'notification-settings', 'notification-sounds'],
  ...['api', 'version', 'accept', 'access', 'activities', 'agent-presets', 'agents', 'answer', 'appearance'],
  ...['autopilot', 'day', 'preferences', 'prompt', 'always', 'accuracy', 'passages'],
  ...['questions', 'look', 'shown', 'feedback'],
  ...['approve', 'attachments', 'auth', 'authorizations', 'auto-continue', 'blocks', 'cancel', 'categories'],
  ...['check', 'claude-api-credentials', 'claude-runtime-settings', 'cli', 'clients', 'comments', 'compact'],
  ...['compaction', 'continue', 'coordinators', 'decide', 'deny', 'devices', 'end', 'execute', 'fast-forward'],
  ...['files', 'follow-up-agent-settings', 'herdr', 'history', 'interrupt', 'issue-choices', 'issues', 'items'],
  ...['join', 'link', 'login', 'logout', 'main-branch', 'me', 'merge', 'messages', 'methods', 'monitor'],
  ...[
    'models',
    'move',
    'now',
    'options',
    'pairings',
    'passkey',
    'passkey-links',
    'passkeys',
    'permissions',
    'preference',
    'presence',
    'preview',
    'processes',
  ],
  ...[
    'projects',
    'prompts',
    'push',
    'question-groups',
    'queue',
    'read',
    'rebase',
    'rebuild',
    'recycle',
    'refresh',
    'refs',
    'request',
  ],
  ...[
    'register',
    'relay',
    'release',
    'reload',
    'render',
    'reopen',
    'reply',
    'report',
    'reports',
    'requests',
    'restore',
  ],
  ...['resume', 'retry', 'review', 'revise', 'router', 'session-templates', 'sessions', 'shelve'],
  ...['side-agent-settings', 'start', 'start-settings', 'state', 'status', 'stream', 'submissions', 'subscriptions'],
  ...['tasks', 'terminal'],
  ...['test', 'thread', 'use', 'verify', 'versions', 'workbench', 'workers', 'worktree', 'input', 'mouse'],
  ...[
    'scroll',
    'size',
    'switch-model',
    'switch-session',
    'annotations',
    'artifacts',
    'context',
    'calls',
    'records',
    'search',
    'switch-threshold',
    'tool-confirmations',
    'takeover',
    'take-over',
    'hand-back',
    'archive',
  ],
  'setup-guide',
  ...['deck', 'attention', 'issue-events', 'stats', 'planned', 'layout', 'storage', 'measure'],
  ...['work-report', 'commits', 'rewrite', 'labels', 'confirmed'],
  // The page's own addresses.
  ...[
    'v1',
    'account',
    'authorize',
    'board',
    'connection',
    'edit',
    'home',
    'new',
    'notification',
    'templates',
    'welcome',
  ],
]);

/** The query parameters kept by name in a pattern; any other is `:key`. Values are never kept. */
export const QUERY_NAMES: ReadonlySet<string> = new Set([
  ...['after', 'before', 'limit', 'session', 'sessionId', 'refresh', 'range', 'agent', 'provider', 'name'],
  ...['width', 'height', 'view', 'api', 'tunnel', 'build', 'code', 'worker', 'question', 'tab', 'state'],
  ...['device', 'pane', 'category', 'afterSeq', 'have', RECORD_PARAM],
]);

/** The prefixes of the server's ids (apps/server/src/ids.ts), kept so a pattern tells kinds apart. */
const ID_PREFIXES = new Set(
  'hv ht psub nsnd pk pkl pair dsp cli usr prj crd iss ses cmd ii iiv cat act stp sub upl rpt fil as rh'.split(' '),
);

/**
 * `GET /api/sessions/:as/items?before&limit`: the request's method and its address's pattern
 * (`pagePattern`). Routes stay few, and the id's prefix still tells a Worker's timeline (`as_`)
 * from an Issue session's (`ses_`).
 */
export function routePattern(method: string, url: string): string {
  return `${method.toUpperCase()} ${pagePattern(url)}`;
}

/**
 * An address with only what the code wrote into it: the known words of its path, each other segment
 * a placeholder (`:<prefix>` for a server id, `:n` for a number, `:uuid`, `:name` for a Worker's name,
 * `:id` otherwise), the names of known query parameters (`:key` for others), no value.
 */
export function pagePattern(url: string): string {
  const parsed = new URL(url, 'http://page.invalid');
  const segments = parsed.pathname.split('/').map((segment, index, all) => placeholder(segment, all[index - 1]));
  const keys = [...new Set([...parsed.searchParams.keys()].map((key) => (QUERY_NAMES.has(key) ? key : ':key')))];
  return `${segments.join('/')}${keys.length ? `?${keys.sort().join('&')}` : ''}`;
}

function placeholder(segment: string, before: string | undefined): string {
  // A Worker's name is the user's, whatever it looks like.
  if (before === 'workers') return ':name';
  if (segment === '' || ROUTE_WORDS.has(segment)) return segment;
  if (/^\d+$/.test(segment)) return ':n';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) return ':uuid';
  const prefix = /^([a-z]+)_/.exec(segment)?.[1];
  return prefix !== undefined && ID_PREFIXES.has(prefix) ? `:${prefix}` : ':id';
}

/** Tunnel body frame payloads received, including unread bytes at cancellation. */
export const tunnelWireBytes = new WeakMap<Response, () => number>();

interface RequestRecord {
  wireBytes?: number;
  /** When it was sent, on the recorder's clock. */
  at: number;
  route: string;
  /** 0: no answer came (the network, the tunnel). */
  status: number;
  /** What was read of the body, not what Content-Length says. */
  bytes: number;
  /** From sending to the last byte read, or to where reading stopped. */
  ms: number;
  /** The body was read to its end; false: cancelled by its reader, broken off, or no answer. */
  complete: boolean;
}

interface PushRecord {
  at: number;
  /** The message's `type`; `unreadable` when it has none. */
  type: string;
  /** Its data in UTF-8, without the SSE framing. */
  bytes: number;
}

export interface Recorded {
  startedAt: number;
  requests: RequestRecord[];
  pushes: PushRecord[];
  /** Push connections opened (a page load's first, and every reconnect after it). */
  connections: number;
  /** From a `coordinator.updated` to the end of the round that read what it said, in ms. */
  refreshes: number[];
  /** Pushes whose round was dropped (a new connection, a failed read) before it showed them. */
  droppedRefreshes: number;
  /** The oldest records were dropped to stay within the limit. */
  truncated: boolean;
}

interface Spread {
  median: number | null;
  p90: number | null;
  max: number | null;
}

interface RouteSummary {
  route: string;
  count: number;
  perMinute: number;
  /** Requests without a 2xx answer (no answer included). */
  failed: number;
  /** Bodies not read to their end: cancelled by their reader or broken off. Their bytes count, their time does not. */
  incomplete: number;
  wireBytes: { total: number } & Spread;
  bytes: { total: number } & Spread;
  /** Of the requests read to their end. */
  ms: Spread;
}

export interface TrafficSummary {
  durationMs: number;
  /** How the page opened, whenever the recording started over since. */
  opening: Opening;
  /** Times the page in front drew nothing for `overMs` or longer. */
  stalls: { overMs: number; count: number; longestMs: number };
  requests: { total: number; perMinute: number; bytes: number; wireBytes: number; routes: RouteSummary[] };
  push: { connections: number; bytes: number; events: { type: string; count: number; bytes: number }[] };
  coordinatorRefresh: { count: number; dropped: number; ms: Spread };
  /** What came down: the requests' bodies and the push channel's messages; `byMinute` from the start. */
  downlink: { bytes: number; perMinute: number; byMinute: number[] };
  truncated: boolean;
}

/** Median, P90 and maximum, from one sort. */
function spread(values: number[]): Spread {
  if (values.length === 0) return { median: null, p90: null, max: null };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]!;
  return { median: at(0.5), p90: at(0.9), max: sorted[sorted.length - 1]! };
}

const MINUTE = 60_000;

/** What was recorded from `startedAt` up to `now`, the way the export shows it; the page's timing is beside it. */
export function summarize(recorded: Recorded, now: number): Omit<TrafficSummary, 'opening' | 'stalls'> {
  const durationMs = Math.max(0, now - recorded.startedAt);
  const minutes = durationMs / MINUTE;
  const rate = (count: number) => (minutes > 0 ? Math.round(count / minutes) : 0);

  const byRoute = new Map<string, RequestRecord[]>();
  for (const request of recorded.requests) {
    const held = byRoute.get(request.route);
    if (held) held.push(request);
    else byRoute.set(request.route, [request]);
  }
  const routes = [...byRoute].map(([route, requests]): RouteSummary => {
    const bytes = requests.map((request) => request.bytes);
    const wireBytes = requests.map((request) => request.wireBytes ?? request.bytes);
    return {
      route,
      count: requests.length,
      perMinute: rate(requests.length),
      failed: requests.filter((request) => request.status < 200 || request.status > 299).length,
      incomplete: requests.filter((request) => !request.complete).length,
      bytes: { total: sum(bytes), ...spread(bytes) },
      wireBytes: { total: sum(wireBytes), ...spread(wireBytes) },
      ms: spread(requests.filter((request) => request.complete).map((request) => request.ms)),
    };
  });
  routes.sort((a, b) => b.count - a.count || a.route.localeCompare(b.route));

  const byType = new Map<string, { count: number; bytes: number }>();
  for (const push of recorded.pushes) {
    const held = byType.get(push.type) ?? { count: 0, bytes: 0 };
    byType.set(push.type, { count: held.count + 1, bytes: held.bytes + push.bytes });
  }
  const events = [...byType].map(([type, held]) => ({ type, ...held })).sort((a, b) => a.type.localeCompare(b.type));

  const byMinute = Array.from({ length: Math.ceil(minutes) }, () => 0);
  for (const { at, bytes } of [recorded.requests, recorded.pushes].flat()) {
    const index = Math.min(Math.floor((at - recorded.startedAt) / MINUTE), byMinute.length - 1);
    if (index >= 0) byMinute[index]! += bytes;
  }
  const requestBytes = sum(recorded.requests.map((request) => request.bytes));
  const pushBytes = sum(recorded.pushes.map((push) => push.bytes));

  return {
    durationMs,
    requests: {
      total: recorded.requests.length,
      perMinute: rate(recorded.requests.length),
      bytes: requestBytes,
      wireBytes: sum(routes.map((route) => route.wireBytes.total)),
      routes,
    },
    push: { connections: recorded.connections, bytes: pushBytes, events },
    coordinatorRefresh: {
      count: recorded.refreshes.length,
      dropped: recorded.droppedRefreshes,
      ms: spread(recorded.refreshes),
    },
    downlink: { bytes: requestBytes + pushBytes, perMinute: rate(requestBytes + pushBytes), byMinute },
    truncated: recorded.truncated,
  };
}

/** Where the summary was recorded: the export says it before the numbers. */
export interface RecordContext {
  mode: 'local' | 'hosted';
  build: string;
  /** The page open when exported (its path and search): the export has only its pattern. */
  page: string;
  userAgent: string;
  exportedAt: Date;
}

export type RecordExport = { recorder: 1; startedAt: string; exportedAt: string } & Omit<RecordContext, 'exportedAt'> &
  TrafficSummary;

/** What 导出记录 copies: one JSON object, the context first. */
export function recordExport(summary: TrafficSummary, context: RecordContext): RecordExport {
  const { exportedAt, page, ...rest } = context;
  return {
    recorder: 1,
    ...rest,
    page: pagePattern(page),
    startedAt: new Date(exportedAt.getTime() - summary.durationMs).toISOString(),
    exportedAt: exportedAt.toISOString(),
    ...summary,
  };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Statuses whose Response cannot carry a body. */
const NO_BODY = new Set([101, 103, 204, 205, 304]);
/** Each kind of record keeps at most this many; the oldest go first. */
const DEFAULT_LIMIT = 50_000;
const COORDINATOR_ROUND = 'coordinator ';

export interface TrafficRecorderOptions {
  on?: boolean;
  /** Milliseconds since the page's start; `performance.now` in the page. */
  now?: () => number;
  limit?: number;
  /** What says how the page paints; the browser. */
  signs?: PageSigns;
}

/**
 * Records while on. The runtime puts it around the transport's fetch and the push channel's
 * messages, and the Coordinator sync tells it its rounds; while off each of those is passed through
 * and nothing of the page is observed.
 */
export class TrafficRecorder {
  private recording: boolean;
  private readonly now: () => number;
  private readonly limit: number;
  private record: Recorded;
  /** `coordinator.updated` arrivals per Coordinator, not yet taken by a round. */
  private readonly arrivals = new Map<string, number[]>();
  private readonly encoder = new TextEncoder();
  /** How the page opened and stood still. */
  readonly timing: PageTiming;

  constructor({
    on = false,
    now = () => performance.now(),
    limit = DEFAULT_LIMIT,
    signs = browserSigns,
  }: TrafficRecorderOptions = {}) {
    this.recording = false;
    this.now = now;
    this.limit = limit;
    this.record = blank(now());
    this.timing = new PageTiming(signs, now);
    if (on) this.turn(true);
  }

  get on(): boolean {
    return this.recording;
  }

  /** Turned on (from now, with nothing before) or off (what was kept goes). */
  turn(on: boolean): void {
    this.recording = on;
    if (on) this.timing.start();
    else this.timing.stop();
    this.reset();
  }

  recorded(): Recorded {
    return this.record;
  }

  summary(): TrafficSummary {
    const { opening, stalls } = this.timing;
    return {
      ...summarize(this.record, this.now()),
      opening: { ...opening },
      stalls: { overMs: STALL_MS, ...stalls },
    };
  }

  /** Starts over from now; how the page opened stays. */
  reset(): void {
    this.record = blank(this.now());
    this.arrivals.clear();
    this.timing.restartStalls();
  }

  /** The page now draws what it read (app/content-shown.ts). */
  contentDrawn(): void {
    if (this.on) this.timing.contentDrawn();
  }

  /** `fetch` with this request recorded once its body has been read to the end. */
  async fetch(fetch: Fetch, input: string, init?: RequestInit): Promise<Response> {
    if (!this.on || input === '/api/usage/pages') return fetch(input, init);
    const at = this.now();
    const route = routePattern(init?.method ?? 'GET', input);
    let response: Response;
    try {
      response = await fetch(input, init);
    } catch (error) {
      this.keep(this.record.requests, { at, route, status: 0, bytes: 0, ms: this.now() - at, complete: false });
      throw error;
    }
    const { status } = response;
    if (!response.body || NO_BODY.has(status)) {
      this.keep(this.record.requests, { at, route, status, bytes: 0, ms: this.now() - at, complete: true });
      return response;
    }
    let bytes = 0;
    let kept = false;
    const keep = (complete: boolean) => {
      if (kept) return;
      kept = true;
      const wireBytes = tunnelWireBytes.get(response)?.();
      this.keep(this.record.requests, {
        at,
        route,
        status,
        bytes,
        ...(wireBytes === undefined ? {} : { wireBytes }),
        ms: this.now() - at,
        complete,
      });
    };
    const reader = response.body.getReader();
    // Read through, counting: kept once it ends, breaks off or its reader cancels it.
    const counted = new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          try {
            const { done, value } = await reader.read();
            if (done) {
              keep(true);
              controller.close();
              return;
            }
            bytes += value.byteLength;
            controller.enqueue(value);
          } catch (error) {
            keep(false);
            controller.error(error);
          }
        },
        cancel: (reason) => {
          keep(false);
          return reader.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    );
    const wrapped = new Response(counted, { status, statusText: response.statusText, headers: response.headers });
    // What the tunnel said of a body that broke off (OutcomeUnknownError, the cut's reason) goes with it.
    markBodyFailure(wrapped, () => bodyFailure(response, undefined) as ApiError | undefined);
    return wrapped;
  }

  /** A push connection was opened. */
  connection(): void {
    if (this.on) this.record.connections += 1;
  }

  /** A message of the push channel, as it came. */
  message(data: string): void {
    if (!this.on) return;
    const type = typeOf(data) ?? 'unreadable';
    if (type === 'ready') this.timing.pushReady();
    this.keep(this.record.pushes, { at: this.now(), type, bytes: this.encoder.encode(data).length });
  }

  /**
   * A push asked the Coordinator sync for a round (its run's name): only a Coordinator open on the
   * page does, so a push about one not looked at is not waited for by the round of a page opened later.
   */
  asked(name: string): void {
    if (!this.on || !name.startsWith(COORDINATOR_ROUND)) return;
    const id = name.slice(COORDINATOR_ROUND.length);
    const held = this.arrivals.get(id);
    if (held) this.keep(held, this.now());
    else this.arrivals.set(id, [this.now()]);
  }

  /**
   * A round of the Coordinator sync starts (its run's name). For an open Coordinator's round: it shows
   * what the pushes asked before it started; returns what to call once it ended, read to its end or not.
   */
  round(name: string): ((completed: boolean) => void) | undefined {
    if (!this.on || !name.startsWith(COORDINATOR_ROUND)) return undefined;
    const id = name.slice(COORDINATOR_ROUND.length);
    const taken = this.arrivals.get(id) ?? [];
    this.arrivals.delete(id);
    return (completed) => {
      if (!completed) {
        this.record.droppedRefreshes += taken.length;
        return;
      }
      const now = this.now();
      for (const at of taken) this.keep(this.record.refreshes, now - at);
    };
  }

  private keep<T>(list: T[], entry: T): void {
    list.push(entry);
    if (list.length <= this.limit) return;
    list.splice(0, list.length - this.limit);
    this.record.truncated = true;
  }
}

function blank(startedAt: number): Recorded {
  return {
    startedAt,
    requests: [],
    pushes: [],
    connections: 0,
    refreshes: [],
    droppedRefreshes: 0,
    truncated: false,
  };
}

/** A push message's type. */
function typeOf(data: string): string | undefined {
  try {
    const { type } = JSON.parse(data) as { type?: unknown };
    return typeof type === 'string' ? type : undefined;
  } catch {
    return undefined;
  }
}
