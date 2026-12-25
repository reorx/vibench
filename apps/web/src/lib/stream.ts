import type { PushEvent } from './api/types.ts';
import type { VersionGate } from './connection/version-gate.ts';
import { withVersionQuery } from './connection/versions.ts';

/** The part of the browser's EventSource that is used here. */
export interface EventSourceLike {
  readonly readyState: number;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

export type StreamState = 'connecting' | 'open' | 'closed';

/** The version gate as the push channel uses it. */
export type StreamGate = Pick<VersionGate, 'state' | 'client' | 'ahead' | 'ready' | 'check' | 'inspectReady' | 'watch'>;

export interface PushStreamOptions {
  url?: string;
  createEventSource?: (url: string) => EventSourceLike;
  /**
   * The version gate: a connection is opened while the versions are equal or not known yet, with the
   * page's in its query, and used only once its ready says the same versions. Without it, as before versions.
   */
  gate?: StreamGate;
  /**
   * PUT /api/stream/:streamId/sessions: has the server push the timelines of these sessions on the
   * connection from now on. Answers what it now holds; throws when it could not (the connection is gone).
   */
  changeSessions: (streamId: string, sessionIds: string[]) => Promise<{ sessionIds: string[] }>;
  /** Every message except ready and ping. */
  onEvent: (event: PushEvent) => void;
  /** Every message as it came, ping and ready included: for the traffic recorder. */
  onMessage?: (data: string) => void;
  /** The connection is set up; sessionIds are the sessions it carries the timelines of. */
  onReady: (sessionIds: string[]) => void;
  /**
   * The open connection now also carries these sessions' timelines, without a new connection: only
   * what they missed is to be read, nothing else.
   */
  onSubscribed: (sessionIds: string[]) => void;
  /** The browser stopped retrying, e.g. because the login is gone. */
  onGaveUp?: () => void;
  onStateChange?: (state: StreamState) => void;
  /** Transport lost, excluding deliberate closes and tunnel replacements. */
  onInterruption?: () => void;
  retryDelayMs?: number;
  /** A connection that has said nothing for this long is taken for dead. */
  silentLimitMs?: number;
}

const CLOSED = 2;
const DEFAULT_RETRY_DELAY_MS = 5000;
/** The server sends a ping every 15 seconds: three missed in a row. */
const DEFAULT_SILENT_LIMIT_MS = 45_000;

/**
 * The push channel (GET /api/stream). Timelines are only pushed for the sessions the connection is
 * subscribed to: those in its URL, until a change of sessions (PUT /api/stream/:streamId/sessions,
 * with the id its ready said) replaces them. A change goes out once the connection is open, one at
 * a time with the latest set; one that fails falls back to a new connection, whose URL has the
 * sessions. Before a ready there is no id, and a change of sessions means a new connection.
 *
 * The browser reconnects by itself after a drop, with the URL the connection was opened with: the
 * server holds that set again, so after every ready the set is changed again when it differs from
 * the wanted one. When the browser gives up, this retries after a delay. A connection that stays
 * silent past the server's pings has died without the browser noticing; it is replaced.
 *
 * With the version gate, the ready that starts a connection must say the page's versions before
 * anything on it is used, and a connection the browser gave up on has the versions asked for again.
 * As the page opens, the first connection does not wait for the versions (VersionGate.readsAhead).
 * While they differ there is no connection
 * and no retry; once the gate finds them equal again, it connects after the retry delay.
 */
export class PushStream {
  state: StreamState = 'closed';
  /**
   * Since when the channel has been away while the page asks for it: from starting or leaving open,
   * through every new try, until it is open again. Undefined while open or stopped, and while only
   * started ahead: nobody sees a page yet that it should keep up to date.
   */
  downSince: number | undefined;

  private readonly options: PushStreamOptions;
  private readonly subscriptions = new Map<string, number>();
  private readonly watchers = new Set<() => void>();
  private source: EventSourceLike | undefined;
  /** The sessions in the URL of the current connection: what the server holds after each of its readys. */
  private opened: string[] = [];
  /** The sessions the server holds for the current connection now. */
  private connected: string[] = [];
  /** What the current connection's ready called it; undefined until then and after it dropped. */
  private streamId: string | undefined;
  /** The change of sessions on its way on the current connection: the next waits for it. A new connection forgets it. */
  private changing: object | undefined;
  /** The sessions whose timelines are being pushed right now. */
  private ready = new Set<string>();
  private running = false;
  /** Started ahead of knowing who is logged in (`startAhead`); `start` takes it over. */
  private early = false;
  /** Each connection, and each wait for the gate before one, is a generation: what an older one says is dropped. */
  private attempt = 0;
  /** The versions differ: no connection, no retry, until the gate finds them equal. */
  private blocked = false;
  /** The current connection's ready has said the same versions: its messages may be used. */
  private confirmed = false;
  private unwatchGate: (() => void) | undefined;
  private reconnectQueued = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: PushStreamOptions) {
    this.options = options;
  }

  /** Already running, it goes on as it is. */
  start(): void {
    const early = this.early;
    this.early = false;
    if (!this.running) this.run();
    // From here on the page is there to be kept up to date: only now does being away count.
    else if (early && this.state !== 'open') this.setDownSince(Date.now());
  }

  /** Opens the connection as the page opens, before it is known whether anybody is logged in. */
  startAhead(): void {
    if (this.running) return;
    this.early = true;
    this.run();
  }

  private run(): void {
    this.running = true;
    this.unwatchGate ??= this.options.gate?.watch(() => this.gateChanged());
    this.connect();
  }

  stop(): void {
    this.running = false;
    this.early = false;
    this.attempt += 1;
    this.blocked = false;
    this.unwatchGate?.();
    this.unwatchGate = undefined;
    clearTimeout(this.retryTimer);
    clearTimeout(this.silenceTimer);
    this.source?.close();
    this.source = undefined;
    this.setReady(new Set());
    this.setState('closed');
    // Already closed (it had given up): nothing changed state, the time away still goes.
    this.setDownSince(undefined);
  }

  /**
   * Starts over with a new connection. For moments when the current one may have died without
   * saying so: the network came back, or the page was in the background.
   */
  reconnect(): void {
    if (!this.running) return;
    this.blocked = false;
    this.connect();
  }

  /** The browser says the network is gone: whatever the connection says, nothing arrives now. */
  networkLost(): void {
    if (!this.running) return;
    this.options.onInterruption?.();
    this.setReady(new Set());
    this.setState('connecting');
  }

  /** Asks for the timeline of a session to be pushed. Returns the function that ends it. */
  subscribe(sessionId: string): () => void {
    this.subscriptions.set(sessionId, (this.subscriptions.get(sessionId) ?? 0) + 1);
    this.queueReconnect();
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const count = (this.subscriptions.get(sessionId) ?? 1) - 1;
      if (count > 0) this.subscriptions.set(sessionId, count);
      else this.subscriptions.delete(sessionId);
      this.queueReconnect();
    };
  }

  /** What the server calls the open connection; undefined while there is none. Each new one has its own. */
  get connectionId(): string | undefined {
    return this.state === 'open' ? this.streamId : undefined;
  }

  /** True once the server has confirmed a connection that carries this session. */
  isReady(sessionId: string): boolean {
    return this.ready.has(sessionId);
  }

  /** For useSyncExternalStore: called whenever the state or the readiness changes. */
  watch = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  };

  /** Several subscription changes in a row lead to one change of sessions, or one new connection. */
  private queueReconnect(): void {
    if (this.reconnectQueued) return;
    this.reconnectQueued = true;
    queueMicrotask(() => {
      this.reconnectQueued = false;
      if (this.running) this.follow();
    });
  }

  /**
   * Brings the server's set to the wanted one: by a change of sessions while the connection is open
   * and its id known (after the one on its way), by a new connection otherwise.
   */
  private follow(): void {
    if (this.source && sameIds(this.wanted(), this.connected)) return;
    if (this.source && this.changing !== undefined) return;
    if (this.source && this.streamId !== undefined && this.confirmed) {
      this.changeSessions(this.streamId);
      return;
    }
    this.connect();
  }

  private changeSessions(streamId: string): void {
    const attempt = this.attempt;
    const sessionIds = this.wanted();
    // Whatever the answer, it is about this connection while it still has this id.
    const current = () =>
      this.running &&
      this.source !== undefined &&
      this.confirmed &&
      attempt === this.attempt &&
      this.streamId === streamId;
    const change = {};
    this.changing = change;
    const settled = () => {
      if (this.changing === change) this.changing = undefined;
    };
    this.options.changeSessions(streamId, sessionIds).then(
      (held) => {
        settled();
        if (!current()) return this.followLater();
        const before = new Set(this.connected);
        this.connected = [...new Set(held.sessionIds)].sort();
        this.setReady(new Set(this.connected));
        const added = this.connected.filter((id) => !before.has(id));
        if (added.length > 0) this.options.onSubscribed(added);
        this.follow();
      },
      () => {
        settled();
        if (!current()) return this.followLater();
        this.connect();
      },
    );
  }

  /** An answer about a connection since replaced: the one there now follows the wanted set by itself, once it can. */
  private followLater(): void {
    if (this.running && this.source && this.streamId !== undefined && this.confirmed) this.follow();
  }

  private connect(): void {
    clearTimeout(this.retryTimer);
    this.source?.close();
    this.source = undefined;
    const attempt = ++this.attempt;
    this.setReady(new Set());
    this.setState('connecting');
    const gate = this.options.gate;
    if (!gate || gate.ahead()) {
      this.open();
      return;
    }
    void gate.ready().then((state) => {
      if (attempt !== this.attempt || !this.running) return;
      if (state.status === 'equal') this.open();
      else if (state.status === 'offline') this.retryLater();
      else this.block();
    });
  }

  private open(): void {
    const sessionIds = this.wanted();
    const create = this.options.createEventSource ?? ((url: string) => new EventSource(url));
    const url = streamUrl(this.options.url ?? '/api/stream', sessionIds);
    const gate = this.options.gate;
    const source = create(gate ? withVersionQuery(url, gate.client) : url);
    this.source = source;
    this.opened = sessionIds;
    this.connected = sessionIds;
    this.streamId = undefined;
    this.changing = undefined;
    this.confirmed = false;
    this.watchSilence();

    source.onmessage = (event) => {
      if (this.source === source) this.receive(event.data, source);
    };
    source.onerror = () => {
      if (this.source === source) this.lost(source);
    };
  }

  private receive(data: unknown, source: EventSourceLike): void {
    this.watchSilence();
    if (typeof data === 'string') this.options.onMessage?.(data);
    const message = parseMessage(data);
    if (!message || message.type === 'ping') return;
    const gate = this.options.gate;
    if (message.type !== 'ready') {
      // With versions a connection starts with its ready: nothing before it is used, and the versions are asked again.
      if (gate && !this.confirmed) {
        this.drop(source);
        void gate.check();
        return;
      }
      this.options.onEvent(message);
      return;
    }
    if (gate && !gate.inspectReady((message as { versions?: unknown }).versions)) {
      this.drop(source);
      return;
    }
    this.confirmed = true;
    // Also after the browser reconnected by itself: the server holds the URL's sessions again.
    const { streamId } = message as { streamId?: unknown };
    this.streamId = typeof streamId === 'string' ? streamId : undefined;
    this.connected = this.opened;
    this.setReady(new Set(this.opened));
    this.setState('open');
    this.options.onReady(this.opened);
    if (this.source === source) this.follow();
  }

  private lost(source: EventSourceLike): void {
    this.options.onInterruption?.();
    this.setReady(new Set());
    // The browser reconnects by itself: that connection starts with a ready of its own, and a new id.
    this.confirmed = false;
    this.streamId = undefined;
    this.changing = undefined;
    if (source.readyState !== CLOSED) {
      this.setState('connecting');
      return;
    }
    source.close();
    this.source = undefined;
    clearTimeout(this.silenceTimer);
    this.setState('closed');
    this.options.onGaveUp?.();
    // A server of other versions refuses the connection (409) and the browser cannot read why: ask.
    void this.options.gate?.check();
    this.retryLater();
  }

  /** A connection that must not be used: closed, and tried again later unless the versions differ. */
  private drop(source: EventSourceLike): void {
    this.options.onInterruption?.();
    source.close();
    if (this.source === source) this.source = undefined;
    clearTimeout(this.silenceTimer);
    this.setReady(new Set());
    this.setState('closed');
    this.retryLater();
  }

  private retryLater(): void {
    if (this.blocked) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this.running) this.connect();
    }, this.options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
  }

  /** The versions differ: no connection and no retry. */
  private block(): void {
    this.blocked = true;
    this.attempt += 1;
    clearTimeout(this.retryTimer);
    clearTimeout(this.silenceTimer);
    this.source?.close();
    this.source = undefined;
    this.setReady(new Set());
    this.setState('closed');
  }

  private gateChanged(): void {
    if (!this.running) return;
    const { status } = this.options.gate!.state;
    if (status === 'mismatch' || status === 'unreadable') this.block();
    else if (status === 'equal' && this.blocked) {
      this.blocked = false;
      this.retryLater();
    }
  }

  /** (Re)starts the count of how long the current connection has said nothing. */
  private watchSilence(): void {
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      if (this.running) this.connect();
    }, this.options.silentLimitMs ?? DEFAULT_SILENT_LIMIT_MS);
  }

  private wanted(): string[] {
    return [...this.subscriptions.keys()].sort();
  }

  private setState(state: StreamState): void {
    if (this.state === state) return;
    this.state = state;
    this.downSince = state === 'open' || !this.running || this.early ? undefined : (this.downSince ?? Date.now());
    this.options.onStateChange?.(state);
    this.notify();
  }

  private setDownSince(since: number | undefined): void {
    if (this.downSince === since) return;
    this.downSince = since;
    this.notify();
  }

  private setReady(ready: Set<string>): void {
    if (ready.size === 0 && this.ready.size === 0) return;
    this.ready = ready;
    this.notify();
  }

  private notify(): void {
    for (const watcher of this.watchers) watcher();
  }
}

function streamUrl(base: string, sessionIds: string[]): string {
  if (sessionIds.length === 0) return base;
  const params = new URLSearchParams(sessionIds.map((sessionId) => ['sessionId', sessionId]));
  return `${base}?${params}`;
}

function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function parseMessage(data: unknown): PushEvent | undefined {
  if (typeof data !== 'string') return undefined;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (typeof message !== 'object' || message === null) return undefined;
  if (typeof (message as { type?: unknown }).type !== 'string') return undefined;
  return message as PushEvent;
}
