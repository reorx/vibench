// The WebSocket to the server: handshake, keepalive, and reconnecting with backoff.
// See "建立连接" in kb/docs/dispatcher-protocol.md.
import { connect as connectSocket } from 'node:net';
// The alias loads ws itself. Bun's built-in shim for the bare "ws" import ignores createConnection.
import OwnerWebSocket from 'ws-unix';
import {
  CLOSE_CODES,
  CONNECTION_TIMEOUT_MS,
  DISPATCHER_WS_PATH,
  PING_INTERVAL_MS,
  PROTOCOL_VERSION,
  commandSchema,
  serverMessageSchema,
  welcomeSchema,
  type Command,
  type DispatcherMessage,
  type Hello,
  type Welcome,
  type SessionsDownMessage,
} from '@vibench/protocol';
import type { Logger } from './log.ts';

export interface Timing {
  pingIntervalMs: number;
  /** Give up on a connection whose welcome has not arrived by then. */
  welcomeTimeoutMs: number;
  /** Give up on a connection that has received nothing, not even a pong, for this long. */
  livenessTimeoutMs: number;
  reconnectBaseMs: number;
  reconnectMaxMs: number;
  /** How long an exiting dispatcher waits for the server to acknowledge its last events. */
  shutdownAckMs: number;
  /** How long a claude left behind by the previous dispatcher process gets to exit before it is killed. */
  orphanGraceMs: number;
}

export const DEFAULT_TIMING: Timing = {
  pingIntervalMs: PING_INTERVAL_MS,
  welcomeTimeoutMs: 10_000,
  livenessTimeoutMs: CONNECTION_TIMEOUT_MS,
  reconnectBaseMs: 1000,
  reconnectMaxMs: 30_000,
  shutdownAckMs: 5000,
  orphanGraceMs: 3000,
};

/** Reconnecting cannot help; the dispatcher should exit. */
export class FatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FatalError';
  }
}

export function reconnectDelay(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(baseMs * 2 ** Math.min(attempt, 30), maxMs);
}

export interface ConnectionHandlers {
  versionMismatch?(reason: string): Promise<void>;
  /** Builds the hello for a fresh connection. */
  hello(): Promise<Hello>;
  /** welcome arrived: commands and events may flow now. */
  ready(welcome: Welcome): void;
  message(message: Command | SessionsDownMessage, received: number, started: number): void;
  retrying?(): void;
  /** A JSON frame after welcome that breaks the protocol. `problem` names what is wrong. */
  invalid(frame: unknown, problem: string): void;
  /** A ready connection is gone. */
  lost(): void;
}

export interface Endpoint {
  url: string;
  token: string;
  ownerSocket?: string;
  /** The dispatcher id, for error messages. */
  dispatcherId: string;
}

type ConnectionSocket = WebSocket | OwnerWebSocket;

export class Connection {
  private ws?: ConnectionSocket;
  private ready = false;
  private closed = false;
  private attempt = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private finish: () => void = () => {};
  private fail: (error: Error) => void = () => {};

  constructor(
    private readonly endpoint: Endpoint,
    private readonly handlers: ConnectionHandlers,
    private readonly log: Logger,
    private readonly timing: Timing = DEFAULT_TIMING,
  ) {}

  /** Connects, and reconnects whenever the connection drops, until close(). Rejects with a FatalError. */
  run(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.finish = resolve;
      this.fail = reject;
      this.connect();
    });
  }

  /** Sends when the connection is ready. Returns false when the message was dropped. */
  send(message: DispatcherMessage): boolean {
    if (!this.ready || !this.ws) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  close(): void {
    this.shutDown();
    this.finish();
  }

  /** Drops the connection and connects again as after any drop (a new hello); nothing when there is none. */
  reconnect(reason: string): void {
    if (this.closed || !this.ws) return;
    this.log.warn('reconnecting', { reason });
    this.ws.terminate();
  }

  private connect(tryOwner = true) {
    if (this.closed) return;
    this.log.debug('connecting', { url: this.endpoint.url });
    const { url, token, ownerSocket } = this.endpoint;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    const target = new URL(url);
    const useOwner =
      tryOwner &&
      ownerSocket &&
      target.protocol === 'ws:' &&
      target.hostname === '127.0.0.1' &&
      target.pathname === DISPATCHER_WS_PATH &&
      !target.search &&
      !target.hash &&
      !target.username &&
      !target.password;
    const ws = useOwner
      ? new OwnerWebSocket(url, {
          headers,
          createConnection: () => connectSocket(ownerSocket),
          handshakeTimeout: this.timing.welcomeTimeoutMs,
        })
      : new WebSocket(url, { headers });
    this.ws = ws;
    let opened = false;
    let lastHeard = Date.now();
    const heard = () => (lastHeard = Date.now());

    ws.addEventListener('open', () => {
      opened = true;
      heard();
      this.timers.push(setTimeout(() => this.onWelcomeTimeout(ws), this.timing.welcomeTimeoutMs));
      this.timers.push(setInterval(() => this.keepAlive(ws, Date.now() - lastHeard), this.timing.pingIntervalMs));
      this.handlers.hello().then(
        (hello) => ws === this.ws && ws.send(JSON.stringify(hello)),
        (error: unknown) => this.log.error('could not build hello', { error: String(error) }),
      );
    });
    if (ws instanceof OwnerWebSocket) ws.on('pong', heard);
    else ws.addEventListener('pong', heard); // Bun also emits pong, outside its typed event map.
    ws.addEventListener('message', (event: { data: unknown }) => {
      heard();
      if (ws === this.ws) this.receive(String(event.data));
    });
    ws.addEventListener('error', (event: Event | { message: string }) => {
      this.log.debug('websocket error', { message: 'message' in event ? event.message : undefined });
    });
    ws.addEventListener('close', (event: { code: number; reason: string }) =>
      this.onClose(ws, event.code, event.reason, Boolean(useOwner && !opened)),
    );
  }

  private receive(frame: string) {
    const received = Date.now();
    const started = performance.now();
    let data: unknown;
    try {
      data = JSON.parse(frame);
    } catch {
      this.log.warn('ignored a frame that is not JSON', { length: frame.length });
      return;
    }
    try {
      if (this.ready) this.onMessage(data, received, started);
      else this.onHandshake(data);
    } catch {
      this.log.error('failed to handle a message', { length: frame.length });
    }
  }

  private onMessage(data: unknown, received: number, started: number) {
    // Validate against the schema of the stated kind, so that the problem names the offending field.
    const kind = (data as { kind?: unknown } | null)?.kind;
    const schema = kind === 'command' ? commandSchema : serverMessageSchema;
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      const problem = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
      return this.handlers.invalid(data, problem);
    }
    if (parsed.data.kind === 'welcome') return this.log.warn('ignored a second welcome');
    this.handlers.message(parsed.data, received, started);
  }

  private onHandshake(data: unknown) {
    const welcome = welcomeSchema.safeParse(data);
    if (!welcome.success) return this.log.warn('ignored a message that arrived before welcome');
    if (welcome.data.protocolVersion !== PROTOCOL_VERSION) {
      return this.fatal(
        `protocol version mismatch: the server speaks version ${welcome.data.protocolVersion}, this dispatcher speaks ${PROTOCOL_VERSION}`,
      );
    }
    this.ready = true;
    this.attempt = 0;
    this.log.info('connected', { url: this.endpoint.url });
    this.handlers.ready(welcome.data);
  }

  private onWelcomeTimeout(ws: ConnectionSocket) {
    if (ws !== this.ws || this.ready) return;
    this.log.warn('no welcome from the server, reconnecting');
    ws.terminate();
  }

  private keepAlive(ws: ConnectionSocket, silentMs: number) {
    if (ws !== this.ws) return;
    if (silentMs > this.timing.livenessTimeoutMs) {
      this.log.warn('heard nothing from the server, reconnecting', { silentMs });
      ws.terminate();
      return;
    }
    ws.ping();
  }

  private onClose(ws: ConnectionSocket, code: number, reason: string, ownerUnavailable: boolean) {
    if (ws !== this.ws) return;
    const wasReady = this.ready;
    this.clearTimers();
    this.ws = undefined;
    this.ready = false;
    if (wasReady) this.handlers.lost();
    if (this.closed) return;
    this.handlers.retrying?.();
    if (ownerUnavailable) {
      this.log.warn('owner socket unavailable, using the configured Dispatcher address');
      this.connect(false);
      return;
    }

    // Reconnecting cannot change the outcome of these; the old sockets never get here (see above).
    if (code === CLOSE_CODES.unauthorized) {
      return this.fatal(`the server rejected the token of dispatcher ${this.endpoint.dispatcherId}: ${reason}`);
    }
    if (code === CLOSE_CODES.versionMismatch) {
      this.shutDown();
      if (!this.handlers.versionMismatch) return this.fatal(`the server rejected the protocol version: ${reason}`);
      void this.handlers.versionMismatch(reason).then(
        () => this.fatal('protocol update attempted; restarting dispatcher'),
        (error: unknown) => this.fatal(`protocol update failed: ${String(error)}`),
      );
      return;
    }
    if (code === CLOSE_CODES.replaced) {
      return this.fatal(`another dispatcher connected with the same id ${this.endpoint.dispatcherId}: ${reason}`);
    }
    if (code === CLOSE_CODES.protocolError && !wasReady) {
      return this.fatal(`the server rejected the hello as breaking the protocol: ${reason}`);
    }
    const delay = reconnectDelay(this.attempt++, this.timing.reconnectBaseMs, this.timing.reconnectMaxMs);
    this.log.warn('disconnected', { code, reason, retryInMs: delay });
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private fatal(message: string) {
    this.shutDown();
    this.fail(new FatalError(message));
  }

  private shutDown() {
    this.closed = true;
    this.clearTimers();
    clearTimeout(this.reconnectTimer);
    this.ws?.close(1000, 'dispatcher shutting down');
  }

  private clearTimers() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }
}
