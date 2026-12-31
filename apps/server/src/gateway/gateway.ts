import { currentOperation, type Recorder } from '@vibench/perf';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  type Command,
  type CommandName,
  type CommandPayload,
  type DispatcherMessage,
  type Hello,
  type HerdrStateMessage,
  type HerdrTerminalFrameMessage,
  type HerdrTerminalClosedMessage,
  type MonitorStateMessage,
  type ProtocolError,
  type Result,
  type ResultPayload,
  type ServerMessage,
  type SessionsDownMessage,
  type SessionsUpMessage,
  type Welcome,
  CLOSE_CODES,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  commandSchema,
  dispatcherMessageSchema,
  versionMismatchReason,
} from '@vibench/protocol';
import { type RawData, type WebSocket, WebSocketServer } from 'ws-npm';
import { fromThisMachine } from '../http/loopback.ts';
import { newId } from '../ids.ts';
import type { Logger } from '../logger.ts';

/** What the rest of the server does with the things a dispatcher reports. */
interface GatewayHooks {
  /** A frame has come in; what is returned is called when it is dealt with. kind() is 'invalid' until it is parsed. */
  onFrame?(kind: () => string): () => void;
  authenticateDevice?(token: string): string | undefined;
  /** Whether the dispatcher that says hello is taken now; asked before versions are compared. */
  admits?(dispatcherId: unknown): boolean;
  allowDevice?(deviceId: string, shared: boolean): boolean;
  beforeCommand?(deviceId: string, command: Command): { code: string; message: string } | undefined;
  /** Returns what the welcome says about the sessions that run on the device (v26). */
  onHello(hello: Hello): WelcomeContent;
  onReady?(deviceId: string): void;
  onVersionMismatch?(
    deviceId: string,
    version: string,
    report: Pick<Hello['dispatcher'], 'downloadFailed' | 'claudeProxy'>,
  ): boolean;
  onClaudeGuard?(deviceId: string, guard: Hello['claudeGuard']): void;
  onHerdrState?(deviceId: string, message: HerdrStateMessage): void;
  onHerdrTerminalFrame?(deviceId: string, message: HerdrTerminalFrameMessage): void;
  onHerdrTerminalClosed?(deviceId: string, message: HerdrTerminalClosedMessage): void;
  /** Protocol v18: a sample of the device's recorded Agent process groups and the machine, every 30 seconds. */
  onMonitorState?(deviceId: string, message: MonitorStateMessage): void;
  /**
   * Protocol v26: a message about the sessions that run on the device. Answered with sendSessionsMessage (or
   * sendClaudeApiKey). Throwing closes the connection as a protocol error, nothing acknowledged.
   */
  onSessionsMessage(deviceId: string, message: SessionsUpMessage): void;
  onDisconnect(deviceId: string): void;
}

type WelcomeContent = Pick<Welcome, 'sync' | 'sessionsConfig'>;

/**
 * What the server may send about the sessions on a device. Not the answer that carries a Claude API key: that
 * one comes with the check that the connection is protected, as sendCommand makes for agent.inspect.
 */
export type SessionsReply = Exclude<SessionsDownMessage, { claudeAuth: unknown }>;

/** The answer to sessions.claude_api.request that carries the key (D19). */
export type ClaudeApiKeyMessage = Extract<SessionsDownMessage, { claudeAuth: unknown }>;

export interface GatewayOptions {
  perf?: Recorder;
  /** The shared secret of dev's and the tests' dispatchers; without it only device tokens are taken. */
  secret?: string;
  helloTimeoutMs: number;
  connectionTimeoutMs: number;
  commandTimeoutMs: number;
  now: () => Date;
  logger: Logger;
  hooks: GatewayHooks;
}

export type CommandOutcome<Name extends CommandName> =
  | { ok: true; payload: ResultPayload<Name> }
  | { ok: false; error: ProtocolError };

interface PendingCommand {
  name: CommandName;
  connection: Connection;
  timer: NodeJS.Timeout;
  timing?: { tookMs?: number };
  settle(outcome: CommandOutcome<CommandName>): void;
}

type Identity = { kind: 'shared' } | { kind: 'device'; deviceId: string };
interface Connection {
  identity: Identity;
  socket: WebSocket;
  /** Set once the handshake is complete. */
  deviceId: string | undefined;
  /** The dispatcher runs on this machine (fromThisMachine). */
  loopback: boolean;
  protectedClaudeApi: boolean;
  helloTimer: NodeJS.Timeout | undefined;
  idleTimer: NodeJS.Timeout | undefined;
  /** When the last data arrived, by the server's clock. */
  lastSeenAt: number;
}

const GOING_AWAY = 1001;
/** Not in CLOSE_CODES: dispatchers of every version connect again after a code they do not know. */
const TRY_AGAIN_LATER = 1013;

/** The server's end of the protocol described in kb/docs/dispatcher-protocol.md. */
export class DispatcherGateway {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  private readonly connections = new Set<Connection>();
  private readonly online = new Map<string, Connection>();
  private readonly pending = new Map<string, PendingCommand>();
  private readonly options: GatewayOptions;

  constructor(options: GatewayOptions) {
    this.options = options;
    options.perf?.register('hello');
  }

  /**
   * Takes over an HTTP upgrade request for the dispatcher endpoint. A WebSocket with the wrong
   * secret is accepted and closed with 4401 right away, because Bun's client cannot see an HTTP
   * status: a 401 would look to it like a server that is down.
   */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, protection?: 'owner' | 'device'): void {
    const identity = this.authenticate(request.headers.authorization);
    if (identity) {
      this.wss.handleUpgrade(request, socket, head, (ws) =>
        this.accept(
          ws,
          identity,
          protection === 'owner' || fromThisMachine(request),
          protection === 'owner' || (protection === 'device' && identity.kind === 'device'),
        ),
      );
    } else if (request.headers.upgrade?.toLowerCase() === 'websocket') {
      this.wss.handleUpgrade(request, socket, head, (ws) => ws.close(CLOSE_CODES.unauthorized, 'wrong secret'));
    } else {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    }
  }

  disconnect(deviceId: string, code: number): void {
    const connection = this.online.get(deviceId);
    if (connection) this.drop(connection, code, 'device removed');
  }

  localDeviceId(): string | null {
    for (const id of this.online.keys()) if (this.isLoopback(id)) return id;
    return null;
  }

  isOnline(deviceId: string): boolean {
    const connection = this.online.get(deviceId);
    return connection !== undefined && this.isFresh(connection);
  }

  supportsClaudeApi(deviceId: string): boolean {
    return this.isOnline(deviceId) && this.online.get(deviceId)?.protectedClaudeApi === true;
  }

  /** Whether the device is online through a connection from this machine. */
  isLoopback(deviceId: string): boolean {
    return this.isOnline(deviceId) && (this.online.get(deviceId)?.loopback ?? false);
  }

  /** Sends a message about sessions to the device, if it is connected. Neither queued nor resent. */
  sendSessionsMessage(deviceId: string, message: SessionsReply): void {
    const connection = this.online.get(deviceId);
    if (connection) this.send(connection, message);
  }

  /**
   * Sends a Claude API key a device asked for, on the connection it asked on. The last check before it goes out
   * (sessions-on-device.md「逻辑变动」apps/server), as for agent.inspect: only a protected connection carries it.
   * Otherwise the key is not written, a security warning is logged and the device gets a failure without it.
   * The frame itself is never logged.
   */
  sendClaudeApiKey(deviceId: string, message: ClaudeApiKeyMessage): void {
    const connection = this.online.get(deviceId);
    if (!connection) return;
    if (!connection.protectedClaudeApi) {
      this.options.logger.warn('security: a Claude API key was kept from an unprotected dispatcher connection', {
        deviceId,
        requestId: message.requestId,
      });
      this.send(connection, {
        kind: 'sessions.claude_api',
        requestId: message.requestId,
        error: {
          code: 'claude_api_transport_unprotected',
          message: 'Claude API 需要受保护的 Dispatcher 连接，请检查本机启动配置或子设备的 TLS 入口',
        },
      });
      return;
    }
    this.send(connection, message);
  }

  /**
   * Sends a command and waits for its result. Never rejects because of the dispatcher:
   * offline, timeout and a lost connection are reported as a failed outcome.
   * Commands are neither queued nor resent.
   */
  sendCommand<Name extends CommandName>(
    deviceId: string,
    name: Name,
    payload: CommandPayload<Name>,
    timeoutMs = this.options.commandTimeoutMs,
  ): Promise<CommandOutcome<Name>> {
    const perf = this.options.perf;
    if (!perf) return this.dispatchCommand(deviceId, name, payload, timeoutMs);
    const op = currentOperation();
    const at = perf.now();
    // Keep wire metadata local to this call. Domain callers only get the outcome.
    const timing: { tookMs?: number } = {};
    return this.dispatchCommand(deviceId, name, payload, timeoutMs, timing).then((result) => {
      const ms = perf.now() - at;
      perf.count('command', name, ms);
      // Only the split is known, not which leg of the round trip accounted for the difference.
      const own = Math.min(ms, timing.tookMs ?? ms);
      op?.span('device', at - op.at, own, -1, name);
      if (ms > own) op?.span('road', at - op.at + own, ms - own, -1, name);
      if (!result.ok) {
        const { code } = result.error;
        const message = code === 'internal_error' ? 'dispatcher reported an unclassified error' : 'command failed';
        perf.error(message, { operation: name, name, code });
      }
      return result;
    });
  }

  private dispatchCommand<Name extends CommandName>(
    deviceId: string,
    name: Name,
    payload: CommandPayload<Name>,
    timeoutMs: number,
    timing?: { tookMs?: number },
  ): Promise<CommandOutcome<Name>> {
    const connection = this.online.get(deviceId);
    // A socket that is closing is still in the map until its close event arrives.
    if (!connection || connection.socket.readyState !== connection.socket.OPEN || !this.isFresh(connection)) {
      return Promise.resolve(failed('dispatcher_offline', 'Dispatcher 不在线'));
    }

    const command = commandSchema.parse({ kind: 'command', id: newId('cmd'), name, payload });
    const denied = this.options.hooks.beforeCommand?.(deviceId, command);
    if (denied) return Promise.resolve(failed(denied.code, denied.message));
    if (
      command.name === 'agent.inspect' &&
      command.payload.claudeAuth?.mode === 'api_key' &&
      !connection.protectedClaudeApi
    )
      return Promise.resolve(
        failed(
          'claude_api_transport_unprotected',
          'Claude API 需要受保护的 Dispatcher 连接，请检查本机启动配置或子设备的 TLS 入口',
        ),
      );
    const outcome = this.waitForCommand<Name>(command.id, name, connection, timeoutMs, timing);
    this.send(connection, command);
    return outcome;
  }

  private waitForCommand<Name extends CommandName>(
    id: string,
    name: Name,
    connection: Connection,
    timeoutMs: number,
    timing?: { tookMs?: number },
  ): Promise<CommandOutcome<Name>> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle(id, failed('command_timeout', '等待 Dispatcher 答复超时')), timeoutMs);
      this.pending.set(id, {
        name,
        connection,
        timer,
        timing,
        settle: resolve as PendingCommand['settle'],
      });
    });
  }

  async close(): Promise<void> {
    for (const connection of [...this.connections]) this.drop(connection, GOING_AWAY, 'server is shutting down');
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }

  // ---- connection ----

  private authenticate(header: string | undefined): Identity | null {
    if (this.options.secret !== undefined) {
      const expected = Buffer.from(`Bearer ${this.options.secret}`);
      const given = Buffer.from(header ?? '');
      if (given.length === expected.length && timingSafeEqual(given, expected)) return { kind: 'shared' };
    }
    if (!header?.startsWith('Bearer ')) return null;
    const deviceId = this.options.hooks.authenticateDevice?.(header.slice(7));
    return deviceId ? { kind: 'device', deviceId } : null;
  }

  private accept(socket: WebSocket, identity: Identity, loopback: boolean, protectedClaudeApi: boolean): void {
    const connection: Connection = {
      socket,
      identity,
      loopback,
      protectedClaudeApi,
      deviceId: undefined,
      helloTimer: undefined,
      idleTimer: undefined,
      lastSeenAt: this.options.now().getTime(),
    };
    this.connections.add(connection);
    connection.helloTimer = setTimeout(
      () => this.drop(connection, CLOSE_CODES.helloTimeout, 'hello did not arrive in time'),
      this.options.helloTimeoutMs,
    );
    this.touch(connection);

    socket.on('message', (data, isBinary) => this.receive(connection, data, isBinary));
    socket.on('ping', () => this.touch(connection));
    socket.on('pong', () => this.touch(connection));
    socket.on('close', () => this.cleanUp(connection));
    socket.on('error', (error) => {
      this.options.logger.warn('dispatcher connection error', { error: String(error) });
      this.drop(connection, CLOSE_CODES.protocolError, 'connection error');
    });
  }

  /** Any data counts as a sign of life. */
  private touch(connection: Connection): void {
    // Frames still arrive on a dropped connection until the socket is closed. A timer armed now would be
    // out of reach of cleanUp and close(), and would keep the process up for the whole time limit.
    if (!this.connections.has(connection)) return;
    connection.lastSeenAt = this.options.now().getTime();
    clearTimeout(connection.idleTimer);
    connection.idleTimer = setTimeout(() => {
      this.options.logger.warn('dispatcher connection timed out', { deviceId: connection.deviceId });
      connection.socket.terminate();
    }, this.options.connectionTimeoutMs);
  }

  /**
   * Whether the connection was heard from within the timeout. After the machine sleeps, the
   * clock has jumped but the idle timer fires only some time after waking, and the dispatcher's
   * end may already be gone: such a connection is not used (2026-11-12, #55).
   */
  private isFresh(connection: Connection): boolean {
    return this.options.now().getTime() - connection.lastSeenAt < this.options.connectionTimeoutMs;
  }

  /** The outermost handler of an incoming frame: whatever goes wrong ends the connection, not the server. */
  private receive(connection: Connection, data: RawData, isBinary: boolean): void {
    this.touch(connection);
    let kind = 'invalid';
    const done = this.options.hooks.onFrame?.(() => kind);
    try {
      if (isBinary) throw new Error('binary frames are not part of the protocol');
      const frame: unknown = JSON.parse(data.toString());
      // Older hello shapes must be able to reach the upgrade path before current zod validation.
      const raw = frame as {
        kind?: unknown;
        protocolVersion?: unknown;
        dispatcher?: { id?: unknown; version?: unknown; downloadFailed?: unknown; claudeProxy?: unknown };
      } | null;
      // Before the versions: a sub-device told that they differ replaces its own program, and this Server may go back.
      if (raw?.kind === 'hello' && this.options.hooks.admits?.(raw.dispatcher?.id) === false)
        return this.drop(connection, TRY_AGAIN_LATER, 'the server is being updated');
      if (raw?.kind === 'hello' && Number.isInteger(raw.protocolVersion) && raw.protocolVersion !== PROTOCOL_VERSION) {
        if (connection.deviceId !== undefined) throw new Error('hello sent twice');
        const id = raw.dispatcher?.id;
        let allowed = false;
        if (typeof id === 'string') {
          if (
            (connection.identity.kind === 'device' && connection.identity.deviceId !== id) ||
            this.options.hooks.allowDevice?.(id, connection.identity.kind === 'shared') === false
          )
            return this.drop(connection, CLOSE_CODES.unauthorized, 'invalid device identity');
          const { downloadFailed, claudeProxy, version } = raw.dispatcher!;
          const failed = downloadFailed === 'direct' || downloadFailed === 'proxy' ? downloadFailed : undefined;
          const permission = this.options.hooks.onVersionMismatch?.(
            id,
            typeof version === 'string' ? version : String(raw.protocolVersion),
            { downloadFailed: failed, claudeProxy: proxyOrigin(claudeProxy) },
          );
          allowed = !!failed && !!permission;
        }
        return this.drop(connection, CLOSE_CODES.versionMismatch, versionMismatchReason(PROTOCOL_VERSION, allowed));
      }
      const hello = raw?.kind === 'hello' ? this.options.perf?.begin('work', 'hello') : undefined;
      try {
        const parsed = dispatcherMessageSchema.safeParse(frame);
        if (!parsed.success) throw parsed.error;
        kind = parsed.data.kind;
        if (hello) hello.run(() => this.handle(connection, parsed.data));
        else this.handle(connection, parsed.data);
      } finally {
        if (hello) {
          hello.span('hello', 0, hello.elapsed());
          hello.end();
        }
      }
    } catch (error) {
      this.options.logger.warn('dropping dispatcher connection', {
        deviceId: connection.deviceId,
        error: String(error),
      });
      this.drop(connection, CLOSE_CODES.protocolError, 'message broke the protocol');
    } finally {
      done?.();
    }
  }

  private handle(connection: Connection, message: DispatcherMessage): void {
    if (message.kind === 'hello') return this.handleHello(connection, message);
    if (connection.deviceId === undefined) throw new Error(`${message.kind} before hello`);
    if (message.kind === 'claude.guard') return this.options.hooks.onClaudeGuard?.(connection.deviceId, message.guard);
    if (message.kind === 'herdr.state') return this.options.hooks.onHerdrState?.(connection.deviceId, message);
    if (message.kind === 'herdr.terminal.frame') return this.options.hooks.onHerdrTerminalFrame?.(connection.deviceId, message);
    if (message.kind === 'herdr.terminal.closed') return this.options.hooks.onHerdrTerminalClosed?.(connection.deviceId, message);
    if (message.kind === 'monitor.state') return this.options.hooks.onMonitorState?.(connection.deviceId, message);
    if (message.kind === 'result') return this.handleResult(connection, message);
    this.options.hooks.onSessionsMessage(connection.deviceId, message);
  }

  private handleHello(connection: Connection, hello: Hello): void {
    if (connection.deviceId !== undefined) throw new Error('hello sent twice');
    clearTimeout(connection.helloTimer);
    if (hello.protocolVersion !== PROTOCOL_VERSION) {
      const reason = versionMismatchReason(PROTOCOL_VERSION);
      return this.drop(connection, CLOSE_CODES.versionMismatch, reason);
    }

    hello.dispatcher.claudeProxy = proxyOrigin(hello.dispatcher.claudeProxy);
    const deviceId = hello.dispatcher.id;
    if (
      (connection.identity.kind === 'device' && connection.identity.deviceId !== deviceId) ||
      this.options.hooks.allowDevice?.(deviceId, connection.identity.kind === 'shared') === false
    ) {
      return this.drop(connection, CLOSE_CODES.unauthorized, 'invalid device identity');
    }
    const previous = this.online.get(deviceId);
    if (previous) this.drop(previous, CLOSE_CODES.replaced, 'replaced by a new connection');

    connection.deviceId = deviceId;
    this.online.set(deviceId, connection);
    const content = this.options.hooks.onHello(hello);
    this.send(connection, {
      kind: 'welcome',
      protocolVersion: PROTOCOL_VERSION,
      serverTime: this.options.now().toISOString(),
      ...content,
    });
    this.options.hooks.onReady?.(deviceId);
  }

  private handleResult(connection: Connection, result: Result): void {
    const pending = this.pending.get(result.id);
    if (!pending || pending.connection !== connection) {
      this.options.logger.warn('result without a pending command', { id: result.id, name: result.name });
      return;
    }
    if (pending.timing && result.name === pending.name) pending.timing.tookMs = result.tookMs;
    if (!result.ok) return this.settle(result.id, { ok: false, error: this.withoutStack(connection, result) });
    if (result.name !== pending.name) {
      const message = `expected a result for ${pending.name}, got one for ${result.name}`;
      return this.settle(result.id, failed('invalid_result', message));
    }
    this.settle(result.id, { ok: true, payload: result.payload });
  }

  private send(connection: Connection, message: ServerMessage | Command): void {
    connection.socket.send(JSON.stringify(message));
  }

  /**
   * internal_error is an error the device did not classify. Its detail is not raw error text for the user:
   * dispatchers before 2026-11-14 (ri-tcc-back) put their JS stack there. It stays in this log.
   */
  private withoutStack(connection: Connection, result: Extract<Result, { ok: false }>): ProtocolError {
    if (result.error.code !== 'internal_error') return result.error;
    this.options.logger.warn('dispatcher reported an unclassified error', {
      deviceId: connection.deviceId,
      command: result.name,
      message: result.error.message,
      ...(result.error.detail !== undefined && { detail: result.error.detail }),
    });
    return { code: result.error.code, message: result.error.message };
  }

  private settle(commandId: string, outcome: CommandOutcome<CommandName>): void {
    const pending = this.pending.get(commandId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(commandId);
    pending.settle(outcome);
  }

  /** Closes the connection and releases everything that hangs on it, without waiting for the peer. */
  private drop(connection: Connection, code: number, reason: string): void {

    connection.socket.close(code, reason);
    this.cleanUp(connection);
  }

  private cleanUp(connection: Connection): void {
    if (!this.connections.delete(connection)) return;
    clearTimeout(connection.helloTimer);
    clearTimeout(connection.idleTimer);
    for (const [id, pending] of this.pending) {
      if (pending.connection === connection) {
        this.settle(id, failed('dispatcher_disconnected', '等待答复期间与 Dispatcher 的连接断开了'));
      }
    }
    const deviceId = connection.deviceId;
    if (deviceId === undefined || this.online.get(deviceId) !== connection) return;
    this.online.delete(deviceId);
    this.options.hooks.onDisconnect(deviceId);
  }
}

function failed(code: string, message: string): { ok: false; error: ProtocolError } {
  return { ok: false, error: { code, message } };
}

/** Even a hello too old to validate must not hand credentials to the web. */
function proxyOrigin(value: unknown): string | undefined {
  if (value === 'none') return value;
  if (typeof value !== 'string' || !URL.canParse(value)) return;
  const url = new URL(value);
  if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value) return value;
}
