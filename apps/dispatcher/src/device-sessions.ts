// The sessions this dispatcher runs itself (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md, step 7):
// the device store, the sessions package on it with the local runner, and the device's sync with the server
// over the connection. dispatcher.ts holds one and hands it the hello, the welcome, the sessions.* commands and
// messages, and the connection's loss; it ticks each second.
//
// The order at start is fixed (「逻辑变动」apps/dispatcher): the store is open and its boot mark set (session-store.ts),
// then the package, the runner and the sync; then the session.ended the previous process left unsaid (as_runs);
// then the local device's entry (reconcile, the tidy-up after a restart, the lanes let go); then the tick.
//
// The store failing while running (D22) takes only this half down: its processes are ended, the sessions.*
// commands answer store_unavailable, and the connection is dropped so that the next hello says why. The Issue
// sessions in the same process go on.
import { randomUUID } from 'node:crypto';
import type {
  CommandPayload,
  Hello,
  JsonObject,
  SessionsDownMessage,
  SessionsUpMessage,
  Welcome,
} from '@vibench/protocol';
import {
  attachLocal,
  inspectEvents,
  contextMakeup,
  createDeviceSync,
  createSessions,
  type DeviceCommandName,
  type DeviceSync,
  type Sessions,
} from '@vibench/sessions';
import { CommandError } from './errors.ts';
import { LocalRunner, type LocalRunnerOptions } from './local-runner.ts';
import type { DevicePerformance } from './performance.ts';
import type { Logger } from './log.ts';
import type { DeviceStore, OpenStore } from './session-store.ts';

/** How often the package and the sync are ticked. */
const TICK_MS = 1000;
/** How often whenSettled looks. */
const SETTLED_POLL_MS = 20;

export interface DeviceSessionsOptions {
  perf?: DevicePerformance;
  store: DeviceStore;
  deviceId: string;
  /** Writes a frame on the connection; false (dropped) when there is none. */
  send(frame: SessionsUpMessage): boolean;
  runner: Omit<LocalRunnerOptions, 'db' | 'deviceId' | 'onFailure' | 'now'>;
  log: Logger;
  now?: () => Date;
  /** The store failed while running: the connection is dropped, the next hello says the store cannot be used. */
  onUnavailable(): void;
  /** Tests: no tick of its own (they tick). */
  tickMs?: number | null;
}

interface Running {
  sync: DeviceSync;
  sessions: Sessions;
  runner: LocalRunner;
  close(): void;
}

export class DeviceSessions {
  private running?: Running;
  /** Why the sessions of this device cannot run; undefined while they can. */
  private reason?: string;
  private timer?: ReturnType<typeof setInterval>;
  /** The processes being ended after a failure. */
  private ending: Promise<void> = Promise.resolve();
  private closed = false;
  /** The store's close: kept apart from the running half, which a failure drops while the store stays open. */
  private closeStore?: OpenStore['close'];
  /** The store gave an error: its close leaves no clean mark, so that the next start checks it. */
  private storeFailed = false;

  constructor(private readonly options: DeviceSessionsOptions) {
    const { store } = options;
    if (store.state === 'unavailable') {
      this.reason = store.reason;
      return;
    }
    const now = options.now ?? (() => new Date());
    try {
      this.running = this.make(store.db, now);
      this.closeStore = store.close;
    } catch (error) {
      this.reason = `start_failed: ${messageOf(error)}`;
      options.log.error('the sessions of this device could not start; running without them', {
        reason: this.reason,
        stack: stackOf(error),
      });
      store.close('failed');
      return;
    }
    const tickMs = options.tickMs === undefined ? TICK_MS : options.tickMs;
    if (tickMs !== null) this.timer = setInterval(() => this.tick(), tickMs);
  }

  get available() {
    return Boolean(this.running);
  }

  /** The two parts of the hello about these sessions. */
  hello(): Pick<Hello, 'sessionsStore' | 'sync'> {
    const running = this.running;
    if (running) {
      const parts = this.guard(() => running.sync.hello());
      if (parts) return parts;
    }
    return { sessionsStore: { state: 'unavailable', reason: this.reason ?? 'closed' }, sync: [] };
  }

  welcome(welcome: Pick<Welcome, 'sync' | 'sessionsConfig'>): void {
    const running = this.running;
    if (running) this.guard(() => running.sync.welcome(welcome));
  }

  receive(message: SessionsDownMessage): void {
    const running = this.running;
    if (running) this.guard(() => running.sync.receive(message));
  }

  async context({ sessionId }: CommandPayload<'sessions.context'>) {
    const { store, deviceId, now } = this.options;
    if (!this.running || store.state === 'unavailable')
      throw new CommandError('store_unavailable', 'store unavailable');
    try {
      return await contextMakeup(store.db, deviceId, sessionId, now?.().getTime() ?? Date.now());
    } catch {
      this.storeFailed = true;
      throw new CommandError('store_unavailable', 'cannot read events');
    }
  }

  inspect(payload: CommandPayload<'sessions.inspect'>) {
    const { store, deviceId, now } = this.options;
    if (!this.running || store.state === 'unavailable')
      throw new CommandError('store_unavailable', 'store unavailable');
    try {
      return inspectEvents(store.db, deviceId, payload, now?.().getTime() ?? Date.now());
    } catch {
      this.storeFailed = true;
      throw new CommandError('store_unavailable', 'cannot read events');
    }
  }

  /** One of the four sessions.* commands: its result, or a CommandError the dispatcher answers with. */
  execute<Name extends DeviceCommandName>(name: Name, payload: CommandPayload<Name>): JsonObject {
    const running = this.running;
    const result = running && this.guard(() => running.sync.execute(name, payload));
    if (!result)
      throw new CommandError('store_unavailable', `the sessions of this device cannot run: ${this.reason ?? 'closed'}`);
    if (!result.ok) throw new CommandError(result.error.code as CommandError['code'], result.error.message);
    return result.value;
  }

  /**
   * The process of a session the store has ended that this dispatcher still holds (a late end; process.end from the
   * server's process monitor, 决定 31, review rl-p6-rev9 B5): the runner stops it, and nothing of the session's rows
   * changes (no stop of the session: its requests, inputs and recovery stay as they are). false: the session is not
   * ended here, or there is no running half; the process is not this to end.
   */
  async stopEndedHeld(sessionId: string): Promise<boolean> {
    const running = this.running;
    if (!running || this.guard(() => running.sessions.get(sessionId)?.status) !== 'ended') return false;
    await running.runner.stop(this.options.deviceId, sessionId);
    return true;
  }

  disconnect(): void {
    this.running?.sync.disconnect();
  }

  tick(at?: Date): void {
    const running = this.running;
    if (!running) return;
    this.guard(() => {
      running.sync.tick(at);
      running.sessions.tick(at);
    });
    const { store, perf } = this.options;
    if (this.running && store.state === 'ready') perf?.checkBacklog(store.client);
  }

  runningProcesses(): Map<number, string> {
    return this.runner?.manager.runningProcesses() ?? new Map();
  }

  isClaude(sessionId: string): boolean {
    return this.runner?.manager.isClaude(sessionId) ?? false;
  }

  /** Ends every process of these sessions (the dispatcher is going away): session.ended with reason shutdown. */
  async shutdownAll(): Promise<void> {
    await this.ending;
    await this.runner?.manager.shutdownAll();
  }

  /** Claude's pause: as_runs says so before the processes are ended. */
  async haltClaude(): Promise<void> {
    await this.runner?.haltClaude();
  }

  /** Every row and event the server has to have is acknowledged, or ms went by: whether it is. */
  async whenSettled(ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    for (;;) {
      const running = this.running;
      if (!running || this.guard(() => running.sync.settled()) !== false) return true;
      if (Date.now() >= deadline) return false;
      await Bun.sleep(SETTLED_POLL_MS);
    }
  }

  /** The dispatcher is done: no more ticks; the store is closed, with the clean mark unless it failed. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    const running = this.running;
    this.running = undefined;
    this.reason ??= 'closed';
    running?.close();
    this.closeStore?.(this.storeFailed ? 'failed' : undefined);
    this.closeStore = undefined;
  }

  /** The runner of a running half, or of one that failed (its processes are still being ended). */
  private get runner(): LocalRunner | undefined {
    return this.running?.runner ?? this.failedRunner;
  }
  private failedRunner?: LocalRunner;
  /** What failed while the half was being made. */
  private startFailure?: unknown;

  private make(db: Parameters<typeof createDeviceSync>[0]['db'], now: () => Date): Running {
    const { options } = this;
    // While starting, a failure is the start's (it is thrown below); later it takes this half down (D22). The
    // package's and the sync's steps that run after their call (a runner's answer, a microtask) report here too.
    const failure = (error: unknown) => (this.running ? this.fail(error) : void (this.startFailure ??= error));
    const sync = createDeviceSync({
      db,
      deviceId: options.deviceId,
      link: { send: (frame) => void options.send(frame) },
      now,
      newUuid: randomUUID,
      log: options.log,
      onFailure: failure,
    });
    const runner = new LocalRunner({
      ...options.runner,
      db,
      deviceId: options.deviceId,
      now,
      onFailure: failure,
    });
    const sessions = createSessions({
      ...sync.host,
      db,
      now,
      newId: () => `as_${randomUUID()}`,
      newUuid: randomUUID,
      runner,
      // Claude's pause on the device is the guard's (question 6): nothing goes to Claude while it is not clear.
      claudeBlocked: () => options.runner.guard.snapshot.state !== 'clear',
      log: options.log,
      onFailure: failure,
    });
    sync.attach(sessions);
    runner.attach(sessions);
    // Before the package's tidy-up after the restart (question 5): the input at work is handed back as lost.
    runner.recoverRuns();
    if (this.startFailure !== undefined) throw this.startFailure;
    attachLocal(sessions, options.deviceId);
    return {
      sync,
      sessions,
      runner,
      close: () => {
        sync.close();
        sessions.close();
      },
    };
  }

  /** What touches the store, run where a failure of it takes this half down instead of the dispatcher. */
  private guard<T>(action: () => T): T | undefined {
    if (!this.running) return undefined;
    try {
      return action();
    } catch (error) {
      this.fail(error);
      return undefined;
    }
  }

  /**
   * The store (or the package on it) failed while running (D22): nothing more goes to the package, no start is
   * taken, the processes are ended, and the connection is dropped so that the next hello says why. The store
   * stays open and as it is: as_runs still names the processes, which the next start records as lost.
   */
  private fail(error: unknown): void {
    const running = this.running;
    if (!running) return;
    this.running = undefined;
    this.storeFailed = true;
    this.failedRunner = running.runner;
    this.reason = `write_failed: ${messageOf(error)}`.slice(0, 500);
    clearInterval(this.timer);
    this.options.log.error('the device store failed; stopping the sessions of this device', {
      reason: this.reason,
      stack: stackOf(error),
    });
    running.runner.abandon();
    try {
      running.sync.close();
      running.sessions.close();
    } catch (closing) {
      this.options.log.warn('could not close the sessions of this device after the failure', {
        error: messageOf(closing),
      });
    }
    // A start may be in its synchronous part (the driver reports from inside create): let it register first.
    this.ending = Promise.resolve()
      .then(() => running.runner.manager.shutdownAll())
      .catch((ending: unknown) =>
        this.options.log.error('could not end the processes of this device’s sessions', { error: messageOf(ending) }),
      );
    this.options.onUnavailable();
  }
}

/**
 * The error drizzle wrapped (its own message has the query and its parameters, which may be a session's MCP
 * credential): only SQLite's words go into the log and the hello.
 */
function rootOf(error: unknown): unknown {
  let current = error;
  while (current instanceof Error && current.cause instanceof Error) current = current.cause;
  return current;
}

function messageOf(error: unknown): string {
  const root = rootOf(error);
  return root instanceof Error ? root.message : String(root);
}

function stackOf(error: unknown): string {
  const root = rootOf(error);
  return root instanceof Error ? (root.stack ?? root.message) : String(root);
}
