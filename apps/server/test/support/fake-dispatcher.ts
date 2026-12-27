import { createHash } from 'node:crypto';
import { connect as connectSocket } from 'node:net';
import {
  type AgentInspection,
  type Command,
  type CommandName,
  type CommandOf,
  type Hello,
  type HerdrStateMessage,
  type Result,
  type SessionsDownMessage,
  type Welcome,
  DISPATCHER_WS_PATH,
  parseDispatcherMessage,
  parseServerMessage,
} from '@vibench/protocol';
import type { LocalCommand, LocalCommandName, LocalCommandOf, RunnerResult, SessionEvent } from '@vibench/sessions';
import WebSocket from 'ws-npm';
import { FakeMachine, type MachinePeer } from './fake-machine.ts';
import { hasFixture, loadFixture } from './fixtures.ts';
import { waitFor } from './wait.ts';

export interface FakeDispatcherOptions {
  /** e.g. ws://127.0.0.1:8787 */
  url: string;
  ownerSocket?: string;
  secret?: string;
  ca?: string | Buffer;
  /** More headers of the upgrade request, e.g. the Host of a dispatcher that came through a tailnet forward. */
  headers?: Record<string, string>;
  /** Changes applied to fixtures/valid/hello.json. */
  hello?: Partial<Hello>;
  /** Runs before hello is sent, to script the answers to commands the server sends right after the handshake. */
  prepare?: (dispatcher: FakeDispatcher) => void;
  /**
   * The machine's sessions (fake-machine.ts). Two connections given the same one are the same machine
   * reconnecting; without it, hello makes one of this connection's own.
   */
  machine?: FakeMachine;
  /** This connection is a new Dispatcher process on the machine: what ran there is gone. */
  restarted?: boolean;
}

export interface Closed {
  code: number;
  reason: string;
}

/** What a scripted command handler may return: a result fixture name, a result message, or nothing to stay silent. */
export type Reply = string | Record<string, unknown> | undefined;
/**
 * What a test scripts: the commands of the wire and the calls of the device's own runner (session.start and the
 * like, B10), told apart only by where they come from.
 */
export type ScriptedCommand = Command | LocalCommand;
export type ScriptedName = CommandName | LocalCommandName;
export type ScriptedOf<Name extends ScriptedName> = Name extends CommandName
  ? CommandOf<Name>
  : Name extends LocalCommandName
    ? LocalCommandOf<Name>
    : never;
export type Responder<Name extends ScriptedName = ScriptedName> = (command: ScriptedOf<Name>) => Reply;
/**
 * Answers the commands a hold() kept: as the rules in force now say, or with the given reply. With count, only the
 * first count of them get the reply, the rest the rules' answer (a late answer to one start, not to the device's
 * own recovery start after it).
 */
export type Release = (reply?: Reply, count?: number) => void;

/**
 * Stands in for the real dispatcher in tests. Connects to the gateway, shakes hands,
 * answers commands as scripted and sends events built from the protocol's example messages.
 *
 * It also runs the sessions the server puts on its device (sessions.*): the real package and device sync
 * (fake-machine.ts). What the package there tells its runner (session.start, session.send, session.stop,
 * repo.status and so on) is recorded in commands and answered by the same script as the wire's, and an
 * event emitted for such a session goes to the package instead of the wire. So a test scripts a session the
 * same way wherever it runs.
 */
export class FakeDispatcher {
  readonly files = new Map<string, { bytes: Uint8Array; modifiedAt: string }>();
  readonly commands: ScriptedCommand[] = [];
  /** What the server answered about sessions that run on the device, in order. */
  readonly sessionsMessages: SessionsDownMessage[] = [];
  welcome: Welcome | undefined;
  closed: Closed | undefined;

  private readonly responders = new Map<ScriptedName, Responder>();
  /** Commands kept unanswered by hold(), by name, in the order they arrived. */
  private readonly holds = new Map<ScriptedName, ScriptedCommand[]>();
  /**
   * The attachment copies this device has, by path, as a real dispatcher keeps them under its
   * attachment_root (protocol v12): attachment.stat finds them, attachment.write adds them.
   */
  readonly attachments = new Map<string, { sha256: string; size: number; bytes: Buffer }>();
  private readonly attachmentParts = new Map<string, Buffer>();
  private readonly nextSeq = new Map<string, number>();
  private readonly socket: WebSocket;
  /** The protection snapshot of the hello sent, sent again once welcome arrives. */
  private guard: Hello['claudeGuard'] | undefined;
  /**
   * Per session, the native requests its process still waits on as this dispatcher reported them:
   * asked, and neither cancelled, answered nor ended since. stopsSessions (support/queue.ts) cancels
   * them first, as the real dispatcher does when it stops a process.
   */
  private readonly waiting = new Map<string, Set<string>>();
  /** The sessions that run on this dispatcher's machine; made by hello when the test gave none. */
  machine: FakeMachine | undefined;
  /** Whether the hello sent said the store of sessions can be used. */
  private storeReady = false;
  private readonly peer: MachinePeer = {
    send: (message) => this.send(message),
    runLocal: (command, done) => {
      this.locals.set(command, done);
      this.answer(command);
    },
  };
  /** The commands of the device's own runner: their answer goes back to it, not over the wire. */
  private readonly locals = new WeakMap<ScriptedCommand, (result: RunnerResult<unknown>) => void>();

  private constructor(socket: WebSocket, machine: FakeMachine | undefined) {
    this.socket = socket;
    this.machine = machine;
    this.on('repo.changes', (c) => ({
      kind: 'result',
      name: c.name,
      ok: true,
      payload: { commits: [], moreCommits: 0, uncommitted: [], moreUncommitted: 0 },
    }));
    this.on('fs.stat', (c) => {
      const file = this.files.get(c.payload.path);
      if (!file) return { kind: 'result', name: c.name, ok: false, error: { code: 'path_not_found', message: '文件不存在' } };
      return { kind: 'result', name: c.name, ok: true, payload: { path: c.payload.path, size: file.bytes.length, modifiedAt: file.modifiedAt,
        ...(c.payload.hash ? { sha256: createHash('sha256').update(file.bytes).digest('hex') } : {}) } };
    });
    this.on('fs.readBytes', c => {
      const file = this.files.get(c.payload.path);
      if (!file) return { kind: 'result', name: c.name, ok: false, error: { code: 'path_not_found', message: '文件不存在' } };
      const bytes = file.bytes.slice(c.payload.offset, c.payload.offset + c.payload.length);
      return { kind: 'result', name: c.name, ok: true, payload: { path: c.payload.path, offset: c.payload.offset,
        size: file.bytes.length, modifiedAt: file.modifiedAt, base64: Buffer.from(bytes).toString('base64'), eof: c.payload.offset + bytes.length >= file.bytes.length } };
    });
    // Like the device's: makes a file, never changes one.
    this.on('fs.create', ({ name, payload: { path, content } }) => {
      if (this.files.has(path)) return { kind: 'result', name, ok: false, error: { code: 'file_exists', message: '文件已存在' } };
      this.files.set(path, { bytes: new TextEncoder().encode(content), modifiedAt: new Date().toISOString() });
      return { kind: 'result', name, ok: true, payload: {} };
    });
    // Like the device's: changes a file that is there, and only one with the content the command names.
    this.on('fs.replace', ({ name, payload: { path, sha256, content } }) => {
      const fail = (code: string) => ({ kind: 'result', name, ok: false, error: { code, message: code } });
      const file = this.files.get(path);
      if (!file) return fail('path_not_found');
      if (createHash('sha256').update(file.bytes).digest('hex') !== sha256) return fail('file_changed');
      this.files.set(path, { bytes: new TextEncoder().encode(content), modifiedAt: new Date().toISOString() });
      return { kind: 'result', name, ok: true, payload: {} };
    });
    socket.on('message', (data) => this.receive(data.toString()));
    socket.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      this.machine?.unlink(this.peer);
    });
  }

  /** Connects without sending hello. Rejects with the HTTP status when the server refuses the upgrade. */
  static open(options: FakeDispatcherOptions): Promise<FakeDispatcher> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.secret !== undefined) headers.Authorization = `Bearer ${options.secret}`;
    const owner = options.ownerSocket;
    const socket = new WebSocket(options.url + DISPATCHER_WS_PATH, {
      headers,
      ca: options.ca,
      ...(owner && { createConnection: () => connectSocket(owner) }),
    });
    return new Promise((resolve, reject) => {
      socket.once('open', () => resolve(new FakeDispatcher(socket, options.machine)));
      socket.once('unexpected-response', (_request, response) => {
        reject(new Error(`upgrade refused with HTTP ${response.statusCode}`));
        socket.terminate();
      });
      socket.once('error', reject);
    });
  }

  /** Connects and completes the handshake. */
  static async connect(options: FakeDispatcherOptions): Promise<FakeDispatcher> {
    const dispatcher = await FakeDispatcher.open(options);
    options.prepare?.(dispatcher);
    if (options.restarted && dispatcher.machine) {
      dispatcher.machine.take(dispatcher.peer);
      dispatcher.machine.restart();
    }
    dispatcher.sendHello(options.hello);
    await dispatcher.waitForWelcome();
    return dispatcher;
  }

  sendHello(overrides: Partial<Hello> = {}): void {
    const base = { ...loadFixture<Hello>('hello'), ...overrides };
    this.machine ??= new FakeMachine(base.dispatcher.id);
    this.machine.take(this.peer);
    const hello = { ...base, ...this.machine.hello(), ...overrides };
    this.storeReady = hello.sessionsStore.state === 'ready';
    this.guard = hello.claudeGuard;
    this.send(hello);
  }

  /** Decides how commands of this name are answered from now on. */
  on<Name extends ScriptedName>(name: Name, responder: Responder<Name>): void {
    this.responders.set(name, responder as unknown as Responder);
  }

  /** Answers commands of this name with the given result fixture, e.g. `result.session.start.error`. */
  replyWith(name: ScriptedName, fixture: string): void {
    this.on(name, () => fixture);
  }

  /**
   * Commands of this name get no answer, so the server waits out its command timeout (500 ms in the tests).
   * A test that wants that outcome uses timeOut(); one that needs the command in flight uses hold().
   */
  ignore(name: ScriptedName): void {
    this.on(name, () => undefined);
  }

  /** Commands of this name end at once as if they had timed out: see timedOut(). */
  timeOut(name: ScriptedName): void {
    this.on(name, (command) => timedOut(command.name));
  }

  /**
   * Keeps commands of this name in flight: they get no answer until release() is called, which answers every
   * command kept so far, in the order they came, as the rules in force then say (or with the given reply).
   * Commands that arrive after release() are answered at once again. Use it instead of ignore() when a test
   * only needs the command still in flight, so it does not wait out the command timeout.
   */
  hold(name: ScriptedName): Release {
    const held: ScriptedCommand[] = [];
    this.holds.set(name, held);
    return (reply, count = Infinity) => {
      if (this.holds.get(name) === held) this.holds.delete(name);
      held.splice(0).forEach((command, index) =>
        this.reply(command, (index < count ? reply : undefined) ?? this.responderOf(command)(command)),
      );
    };
  }

  /**
   * sessions.* commands of this name are run on the device and their answer is lost on the way back. (ignore()
   * is a command that never got there.)
   */
  loseAnswer(name: SessionsCommandName): void {
    this.on(name, (command) => {
      this.runOnDevice(command);
      return undefined;
    });
  }

  /**
   * An event built from an example message, delivered as deliver() does. sessionId is required; seq continues
   * the session's sequence unless given; ts is the current time unless given.
   */
  emit(fixture: string, overrides: Partial<SessionEvent> & { sessionId: string }): SessionEvent {
    const base = loadFixture<SessionEvent>(fixture);
    // A session on the device goes on from what the package there has, whichever connection numbered it.
    const seq =
      overrides.seq ??
      (this.machine?.hosts(overrides.sessionId)
        ? this.machine.lastSeq(overrides.sessionId) + 1
        : (this.nextSeq.get(overrides.sessionId) ?? 1));
    const event = { ...base, ts: new Date().toISOString(), ...overrides, seq } as SessionEvent;
    this.deliver(event);
    return event;
  }

  /**
   * The one way an event of a session's process gets in: to the package on the device. Every session runs there
   * since B10 took the raw events off the wire; one that does not is a test that forgot to open it.
   */
  deliver(event: SessionEvent): void {
    if (!this.machine?.hosts(event.sessionId))
      throw new Error(`session ${event.sessionId} does not run on this device: open it first`);
    this.nextSeq.set(event.sessionId, Math.max(event.seq + 1, this.nextSeq.get(event.sessionId) ?? 1));
    this.track(event);
    this.machine.handleEvent(event);
  }

  /** The second's tick of the sessions on the device: idle release, usage limits, settling. */
  tick(at?: Date): void {
    this.machine?.tick(at);
  }

  /** The requests the session's process still waits on, oldest first. */
  pendingRequests(sessionId: string): string[] {
    return [...(this.waiting.get(sessionId) ?? [])];
  }

  private track(event: SessionEvent): void {
    if (event.name === 'session.request') {
      const ids = this.waiting.get(event.sessionId) ?? new Set<string>();
      this.waiting.set(event.sessionId, ids.add(event.payload.requestId));
    }
    if (event.name === 'session.request_cancelled') this.waiting.get(event.sessionId)?.delete(event.payload.requestId);
    if (event.name === 'session.ended') this.waiting.delete(event.sessionId);
  }

  /** Sends a session.message event that carries the given claude message. */
  emitMessage(sessionId: string, message: Record<string, unknown>, seq?: number): SessionEvent {
    const overrides = { sessionId, payload: { message }, ...(seq === undefined ? {} : { seq }) };
    return this.emit('event.session.message.assistant', overrides as never);
  }

  /** Device-level full snapshot. */
  emitHerdr(message: HerdrStateMessage): void {
    this.send(message);
  }

  send(message: unknown): void {
    const said = (message ?? {}) as { kind?: string; guard?: Hello['claudeGuard']; claudeGuard?: Hello['claudeGuard'] };
    const guard = said.kind === 'claude.guard' ? said.guard : said.kind === 'hello' ? said.claudeGuard : undefined;
    if (guard && this.machine) this.machine.claudeHalted = guard.state !== 'clear';
    this.socket.send(JSON.stringify(message));
  }

  sendRaw(frame: string): void {
    this.socket.send(frame);
  }

  ping(): void {
    this.socket.ping();
  }

  /** Pings and resolves once the pong is back, so the server has taken it as a sign of life. */
  heartbeat(): Promise<void> {
    return new Promise((resolve) => {
      this.socket.once('pong', () => resolve());
      this.socket.ping();
    });
  }

  waitForWelcome(): Promise<Welcome> {
    return waitFor(() => this.welcome, 'welcome');
  }

  waitForCommand<Name extends ScriptedName>(name: Name, skip = 0): Promise<ScriptedOf<Name>> {
    return waitFor(
      () => this.commands.filter((command) => command.name === name)[skip] as ScriptedOf<Name> | undefined,
      `command ${name}`,
    );
  }

  /** Waits until the server has what the device pushed of the session's events up to seq, acknowledged. */
  async waitForAck(sessionId: string, seq: number): Promise<void> {
    const machine = this.machine;
    if (!machine?.hosts(sessionId)) throw new Error(`session ${sessionId} does not run on this device`);
    await waitFor(
      () => (machine.serverHas(sessionId, seq) ? true : undefined),
      `the server's copy of ${sessionId} up to ${seq}`,
    );
  }

  waitForClose(timeoutMs = 2000): Promise<Closed> {
    return waitFor(() => this.closed, 'close', timeoutMs);
  }

  commandsNamed<Name extends ScriptedName>(name: Name): ScriptedOf<Name>[] {
    return this.commands.filter((command) => command.name === name) as ScriptedOf<Name>[];
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.machine?.unlink(this.peer);
    this.socket.close(1000);
    await this.waitForClose();
  }

  /** Drops the connection without a closing handshake, like a crash. */
  terminate(): void {
    this.machine?.unlink(this.peer);
    this.socket.terminate();
  }

  private receive(frame: string): void {
    const message = parseServerMessage(frame);
    if (message.kind === 'welcome') {
      this.welcome = message;
      // Like the real dispatcher once it is ready: its current protection, then whatever it resends.
      if (this.guard) this.send({ kind: 'claude.guard', guard: this.guard });
      if (this.storeReady) this.machine?.link(this.peer, message);
    }
    if (message.kind === 'command') this.answer(message);
    else if (message.kind !== 'welcome') {
      this.sessionsMessages.push(message);
      this.machine?.receive(this.peer, message);
    }
  }

  /** A sessions.* command run by the device sync, as the dispatcher answers it. */
  private runOnDevice(command: Command): Reply {
    const result =
      this.machine && this.storeReady
        ? this.machine.command(command)
        : { ok: false as const, error: { code: 'store_unavailable', message: 'the store of sessions cannot be used' } };
    return result.ok
      ? { kind: 'result', name: command.name, ok: true, payload: result.value }
      : { kind: 'result', name: command.name, ok: false, error: result.error };
  }

  /** attachment.stat and attachment.write the way the dispatcher does them, in memory. */
  private attachmentResponder(command: ScriptedCommand): Reply {
    if (command.name !== 'attachment.stat' && command.name !== 'attachment.write') return undefined;
    const { scope, itemId, name, sha256, size } = command.payload;
    const path = `${FAKE_ATTACHMENT_ROOT}/${scope}/${itemId}/${name}`;
    if (command.name === 'attachment.stat') {
      const copy = this.attachments.get(path);
      return { kind: 'result', name: command.name, ok: true, payload: { path, present: copy?.sha256 === sha256 && copy.size === size } };
    }
    const chunk = Buffer.from(command.payload.base64, 'base64');
    const part = Buffer.concat([command.payload.offset === 0 ? Buffer.alloc(0) : this.attachmentParts.get(path) ?? Buffer.alloc(0), chunk]);
    if (part.length < size) {
      this.attachmentParts.set(path, part);
      return { kind: 'result', name: command.name, ok: true, payload: { path, complete: false } };
    }
    this.attachmentParts.delete(path);
    if (createHash('sha256').update(part).digest('hex') !== sha256)
      return { kind: 'result', name: command.name, ok: false, error: { code: 'checksum_mismatch', message: 'checksum mismatch' } };
    this.attachments.set(path, { sha256, size, bytes: part });
    return { kind: 'result', name: command.name, ok: true, payload: { path, complete: true } };
  }

  private answer(command: ScriptedCommand): void {
    this.commands.push(command);
    if (command.name === 'session.start') {
      this.nextSeq.set(command.payload.sessionId, command.payload.firstSeq ?? 1);
    }
    const held = this.holds.get(command.name);
    if (held) return void held.push(command);
    this.reply(command, this.responderOf(command)(command));
  }

  private responderOf(command: ScriptedCommand): Responder {
    return this.responders.get(command.name) ?? ((command: ScriptedCommand) => this.defaultReply(command));
  }

  private defaultReply(command: ScriptedCommand): Reply {
    if (command.name === 'sessions.context' && this.machine) {
      const { name } = command;
      void this.machine
        .context(command.payload.sessionId)
        .then((payload) => this.reply(command, { kind: 'result', name, ok: true, payload }));
      return undefined;
    }
    if (isSessionsCommand(command.name)) return this.runOnDevice(command as Command);
    // The device's own runner stopping a process: as the real dispatcher does, the process ends (what it still waited
    // on cancelled) before the answer. The package waits for that end; the old way took the answer for it.
    if (command.name === 'session.stop' && this.locals.has(command)) {
      const { sessionId } = command.payload;
      for (const requestId of this.pendingRequests(sessionId))
        this.emit('event.session.request_cancelled', { sessionId, payload: { requestId, reason: 'stopped' } } as never);
      this.emit('event.session.ended.stopped', { sessionId });
      return { kind: 'result', name: command.name, ok: true, payload: {} };
    }
    // The device's own runner asking git as it starts a session: a clean main branch, unless a test says otherwise.
    if (command.name === 'repo.status' && this.locals.has(command)) return 'result.repo.status';
    return this.attachmentResponder(command) ?? defaultResponder(command);
  }

  private reply(command: ScriptedCommand, reply: Reply): void {
    if (reply === undefined) return;
    const result = typeof reply === 'string' ? loadFixture<{ ok?: boolean }>(reply) : reply;
    if (command.name === 'session.answer' && result.ok) this.waiting.get(command.payload.sessionId)?.delete(command.payload.requestId);
    const local = this.locals.get(command);
    if (local) local(runnerResultOf({ ...result, id: command.id }));
    else this.send({ ...result, id: command.id });
  }
}

type SessionsCommandName = Extract<CommandName, `sessions.${string}`>;

const isSessionsCommand = (name: ScriptedName): name is SessionsCommandName => name.startsWith('sessions.');

/**
 * A scripted result as the device's runner gives it. Checked as the server checks one off the wire: a script
 * whose answer breaks the protocol throws here instead of dropping the connection.
 */
function runnerResultOf(reply: Record<string, unknown>): RunnerResult<unknown> {
  // The runner's own calls (session.*) have no result schema since B10: a scripted answer is only ok or an error.
  if (typeof reply.name === 'string' && reply.name.startsWith('session.')) {
    const scripted = reply as { ok?: boolean; error?: { code: string; message: string } };
    return scripted.ok === false && scripted.error ? { ok: false, error: scripted.error } : { ok: true, value: undefined };
  }
  const result = parseDispatcherMessage(JSON.stringify(reply)) as Result;
  if (!result.ok) return { ok: false, error: result.error };
  if (result.name !== 'repo.status') return { ok: true, value: undefined };
  const { currentBranch, head, dirty } = result.payload;
  return { ok: true, value: { currentBranch, head, dirty } };
}

export const FAKE_ATTACHMENT_ROOT = '/Users/me/.vibench/attachments';
/** What a device without Pi answers (apps/dispatcher/src/agents/pi/inspect.ts). */
export const noPi: AgentInspection = {
  agent: 'pi',
  installed: false,
  authenticated: false,
  models: [],
  error: { code: 'agent_not_found', message: 'Pi was not found; set pi_path' },
};

/**
 * A reply that ends a command with exactly the outcome the gateway gives one that got no answer in time
 * (`sendCommand` in src/gateway/gateway.ts), so a test of what follows a timeout does not wait the timeout out.
 * The Server cannot tell the two apart; test/fake-dispatcher.test.ts checks that they stay the same, and the
 * timer itself is tested in gateway.test.ts.
 */
export function timedOut(name: ScriptedName): Reply {
  return { kind: 'result', name, ok: false, error: { code: 'command_timeout', message: '等待 Dispatcher 答复超时' } };
}

function defaultResponder(command: ScriptedCommand): Reply {
  if (command.name === 'storage.measure')
    return {
      kind: 'result',
      name: command.name,
      ok: true,
      payload: { root: '/test', entries: [], store: null, diskTotalBytes: 0, diskFreeBytes: 0 },
    };
  if (command.name === 'permission.check') return loadFixture<Result>('result.permission.check');
  if (command.name === 'device.check')
    return {
      kind: 'result',
      name: command.name,
      ok: false,
      error: { code: 'internal_error', message: 'device checks are not scripted in this scenario' },
    };
  if (command.name === 'agent.inspect' && command.payload.agent === 'pi')
    return { kind: 'result', name: command.name, ok: true, payload: noPi };
  if (command.name === 'agent.inspect')
    return {
      kind: 'result',
      name: command.name,
      ok: true,
      payload: {
        agent: command.payload.agent,
        installed: true,
        authenticated: true,
        models: [
          {
            id:
              command.payload.agent === 'claude'
                ? 'claude-opus-5-5'
                : command.payload.agent === 'agy'
                  ? 'gemini-4-neon'
                  : 'gpt-6.1-sol',
            displayName: 'Test model',
            isDefault: true,
            efforts: ['low', 'medium', 'high'],
            defaultEffort: 'high',
          },
        ],
      },
    };
  const fixture = `result.${command.name}.ok`;
  if (command.name === 'repo.validate') {
    const result = loadFixture<{ payload: Record<string, unknown> }>(fixture);
    return { ...result, payload: { ...result.payload, dir: command.payload.path, gitRoot: command.payload.path } };
  }
  if (hasFixture(fixture)) return fixture;
  return { kind: 'result', name: command.name, ok: true, payload: {} };
}
