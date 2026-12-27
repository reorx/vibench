import { watchWrites } from '../../src/writes.ts';
import { DatabaseSync } from 'node:sqlite';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/payload/sqlite';
import {
  parseDispatcherMessage,
  parseServerMessage,
  type CommandPayload,
  type JsonObject,
  type SessionsDownMessage,
  type SessionsUpMessage,
} from '@vibench/protocol';
import type { SessionsDb, SessionsLog } from '../../src/host.ts';
import type { RunnerResult } from '../../src/runner.ts';
import * as remote from '../../src/remote/schema.ts';
import { asItems, asOutbox, asSessions } from '../../src/schema.ts';
import { asOutboxUid } from '../../src/device/schema.ts';
import {
  createSessionsProxy,
  ReplicaRejected,
  type SessionsProxy,
  type SessionsProxyHost,
} from '../../src/remote/proxy.ts';
import type { DeviceCommandName } from '../../src/device/sync.ts';
import { claude, FakeSessionsDevice, type NativeEvent } from '../../src/testing.ts';
import type { SessionsEvent } from '../../src/types.ts';
import { deviceDb, type TestDb } from './db.ts';
import { Clock } from './host.ts';
import { CONFIG } from './replica-server.ts';

// The server's proxy on its own in-memory database (the replica's tables, sessions-on-device.md「数据变动」) and
// the fake device of step 6 on its store, linked the way the gateway links them (sessions-on-device.md step 8):
// commands go one way and are answered on a microtask, frames go the other way and are answered on the same
// connection. The link can go down (what is on it is lost, commands on their way answer dispatcher_disconnected),
// lose a command's answer after the device ran it (command_timeout), and lose frames. The server restarts on
// its database (a new proxy, recoverAfterRestart), the device on its store (a new fake device: its processes
// are gone), and either can go back to a copy of an earlier moment.

export const DEVICE = 'mac';
export const OWNER = 'u';
export const SECRET = 'test-secret';

/** What the user keeps of each event it took: in the server's database, in the transaction of its consume. */
const taken = sqliteTable('test_taken', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  eventId: integer('event_id').notNull(),
  sessionId: text('session_id').notNull(),
  kind: text('kind').notNull(),
  event: text('event', { mode: 'json' }).$type<SessionsEvent>().notNull(),
});

let ddl: Promise<string[]> | undefined;
function proxyStatements(): Promise<string[]> {
  ddl ??= (async () =>
    generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...remote, taken })))();
  return ddl;
}

export async function proxyDb(): Promise<TestDb> {
  const client = new DatabaseSync(':memory:');
  for (const statement of await proxyStatements()) client.exec(statement);
  return { db: drizzle({ client }) as unknown as SessionsDb, client };
}

// What crosses the link crosses it as the gateway's WebSocket carries it: JSON, and checked against the protocol
// (a frame the protocol refuses never reaches the proxy; here the test fails instead).
const up = (frame: SessionsUpMessage): SessionsUpMessage =>
  parseDispatcherMessage(JSON.stringify(frame)) as SessionsUpMessage;
const down = (message: SessionsDownMessage): SessionsDownMessage =>
  parseServerMessage(JSON.stringify(message)) as SessionsDownMessage;
const command = (name: DeviceCommandName, payload: CommandPayload<DeviceCommandName>) =>
  (parseServerMessage(JSON.stringify({ kind: 'command', id: 'cmd', name, payload })) as { payload: unknown }).payload;

interface Pending {
  connection: number;
  resolve(result: RunnerResult<JsonObject>): void;
}

export interface ProxyWorldOptions {
  /** Each frame and answer of the link goes through the next microtask (default) or several. */
  offlineGraceMs?: number;
  /** The users of the sessions: every owner's events are taken by OWNER's handler. */
  autoTake?: boolean;
  /** Both sides': the server's own and what its welcome says (default 0: no step is cleared). */
  stepDetailDays?: number;
}

export class ProxyWorld {
  readonly clock = new Clock();
  server: TestDb;
  store: TestDb;
  device: FakeSessionsDevice;
  proxy: SessionsProxy;
  /** Every protocol error the proxy raised (the gateway would disconnect). */
  readonly rejected: ReplicaRejected[] = [];
  readonly logs: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
  readonly quotas: { sessionId: string; seq: number }[] = [];
  readonly balances: { sessionId: string; userId: string }[] = [];
  readonly keysGiven: { deviceId: string; userId: string | null; sessionId: string }[] = [];
  /** Each onSynced the host got: the device, and the replica's turns of each session then. */
  readonly synced: { deviceId: string; turns: Record<string, number> }[] = [];
  /** The host's onSynced throws (after it is counted in synced). */
  syncedThrows = false;
  /** Every message the proxy sent down, on every connection. */
  readonly down: { deviceId: string; message: SessionsDownMessage }[] = [];
  /** Per event uid, the replicaSeq its frame said: checked when the users take it. */
  readonly eventSeqs = new Map<string, number>();
  /** Events handed over while the replica was older than they said (question 2's invariant). */
  readonly violations: string[] = [];
  /** A command the device ran whose answer this says true of is lost (command_timeout). */
  dropAnswer?: (name: DeviceCommandName, payload: CommandPayload<DeviceCommandName>) => boolean;
    /** Answers a command in place of the device (which never sees it): a code of the gateway's or the device's. */
  answerWith?: (
    name: DeviceCommandName,
    payload: CommandPayload<DeviceCommandName>,
  ) => RunnerResult<JsonObject> | undefined;
  /** The device runs the command; its answer this says true of waits until the link goes down. */
  holdAnswer?: (name: DeviceCommandName, payload: CommandPayload<DeviceCommandName>) => boolean;
  /** A frame of the device this says true of is lost on its way. */
  dropUp?: (frame: SessionsUpMessage) => boolean;
  /** Loses a message of the proxy to the device (an acknowledgement on its way when the connection broke). */
  dropDown?: (message: SessionsDownMessage) => boolean;
  /** Commands as the device got them, answered or not. */
  readonly commands: { name: DeviceCommandName; payload: CommandPayload<DeviceCommandName> }[] = [];
  private connection = 0;
  private linked = false;
  private pending: Pending[] = [];
  private reply: ((message: SessionsDownMessage) => void) | undefined;
  private uuids = 0;
  /** The server's configuration: another value counts from its next restart, and the device's next welcome. */
  stepDetailDays: number;
  /** Goes up on every command, answer, frame and reply on the link: settle waits until it stays put. */
  private activity = 0;
  private ids = 0;
  private readonly options: ProxyWorldOptions;

  private constructor(server: TestDb, store: TestDb, options: ProxyWorldOptions) {
    this.server = server;
    this.store = store;
    this.options = options;
    this.stepDetailDays = options.stepDetailDays ?? 0;
    this.device = this.makeDevice(store);
    this.proxy = this.makeProxy();
  }

  static async create(options: ProxyWorldOptions = {}): Promise<ProxyWorld> {
    return new ProxyWorld(await proxyDb(), await deviceDb(), options);
  }

  uuid = (): string => `00000000-0000-4000-8000-${String(++this.uuids).padStart(12, '0')}`;

  get log(): SessionsLog {
    const put = (level: string) => (message: string, fields?: Record<string, unknown>) =>
      this.logs.push({ level, message, ...(fields ? { fields } : {}) });
    return { info: put('info'), warn: put('warn'), error: put('error') };
  }

  private makeDevice(store: TestDb): FakeSessionsDevice {
    const device = new FakeSessionsDevice({
      db: store.db,
      deviceId: DEVICE,
      now: this.clock.now,
      newUuid: this.uuid,
      ...(this.options.offlineGraceMs !== undefined ? { offlineGraceMs: this.options.offlineGraceMs } : {}),
    });
    device.dropUp = (frame) => this.dropUp?.(frame) ?? false;
    return device;
  }

  host(): SessionsProxyHost {
    return {
      db: this.server.db,
      writes: watchWrites(this.server.client, true),
      checkKept: true,
      now: this.clock.now,
      newId: () => `as_${++this.ids}`,
      newUuid: this.uuid,
      secret: SECRET,
      files: this.device.runner,
      claudeBlocked: (deviceId) => this.device.runner.device(deviceId).halted,
      recordQuota: (_tx, _deviceId, _agent, event) => this.quotas.push({ sessionId: event.sessionId, seq: event.seq }),
      credentialBalance: (change, sessionId) => this.balances.push({ sessionId, userId: change.userId }),
      resolveClaudeApi: (deviceId, userId, sessionId) => {
        this.keysGiven.push({ deviceId, userId, sessionId });
        return { ok: true, claudeAuth: { mode: 'api_key', apiKey: `key-of-${userId}` }, version: 'v1' };
      },
      offlineGraceMs: this.options.offlineGraceMs ?? 30_000,
      stepDetailDays: this.stepDetailDays,
      log: this.log,
      onSynced: (deviceId) => {
        this.synced.push({
          deviceId,
          turns: Object.fromEntries(
            this.server.db
              .select({ id: remote.asReplicaSessions.id, turnCount: remote.asReplicaSessions.turnCount })
              .from(remote.asReplicaSessions)
              .all()
              .map((row) => [row.id, row.turnCount]),
          ),
        });
        if (this.syncedThrows) throw new Error('the host failed on synced');
      },
      link: {
        online: (deviceId) => deviceId === DEVICE && this.linked,
        command: (deviceId, name, payload) => this.command(deviceId, name, payload),
        send: (deviceId, message) => {
          this.activity++;
          this.down.push({ deviceId, message });
          if (!this.reply) throw new Error('the proxy sent a message outside a frame of the device');
          if (this.dropDown?.(message)) return;
          this.reply(down(message));
        },
      },
    };
  }

  private makeProxy(): SessionsProxy {
    const proxy = createSessionsProxy(this.host());
    if (this.options.autoTake !== false)
      proxy.onEvent(OWNER, (event) => {
        this.server.db.transaction((tx) => {
          if (!proxy.consume(tx, event.id)) return;
          this.checkEvent(event);
          tx.insert(taken).values({ eventId: event.id, sessionId: event.sessionId, kind: event.kind, event }).run();
        });
      });
    return proxy;
  }

  /** Question 2's invariant, from the user's side: the replica is at least as new as the event it takes. */
  private checkEvent(event: SessionsEvent): void {
    const row = this.server.db
      .select()
      .from(remote.asReplicaOutbox)
      .where(eq(remote.asReplicaOutbox.id, event.id))
      .get();
    const uid = row?.dedupeKey.startsWith('dev:') ? row.dedupeKey.slice(4) : undefined;
    if (uid === undefined) return;
    const need = this.eventSeqs.get(uid) ?? 0;
    const sync = this.server.db
      .select()
      .from(remote.asReplicaSync)
      .where(eq(remote.asReplicaSync.sessionId, event.sessionId))
      .get();
    if ((sync?.replicaSeq ?? 0) < need)
      this.violations.push(`${event.sessionId}#${event.id}: ${sync?.replicaSeq} < ${need}`);
  }

  private command(
    deviceId: string,
    name: DeviceCommandName,
    payload: CommandPayload<DeviceCommandName>,
  ): Promise<RunnerResult<JsonObject>> {
    if (deviceId !== DEVICE || !this.linked)
      return Promise.resolve({ ok: false, error: { code: 'dispatcher_offline', message: 'offline' } });
    const connection = this.connection;
    return new Promise((resolve) => {
      const waiting: Pending = { connection, resolve };
      this.pending.push(waiting);
      this.activity++;
      const settle = (result: RunnerResult<JsonObject>) => {
        this.activity++;
        this.pending = this.pending.filter((entry) => entry !== waiting);
        resolve(result);
      };
            queueMicrotask(() => {
        if (connection !== this.connection) return;
        const instead = this.answerWith?.(name, payload);
        if (instead) {
          queueMicrotask(() => settle(instead));
          return;
        }
        this.commands.push({ name, payload });
        const result = JSON.parse(JSON.stringify(this.device.command(name, command(name, payload) as never))) as RunnerResult<JsonObject>;
        if (this.holdAnswer?.(name, payload)) return;
        if (this.dropAnswer?.(name, payload)) {
          // The device ran it; the answer never comes: the gateway's timeout.
          queueMicrotask(() => settle({ ok: false, error: { code: 'command_timeout', message: 'no answer' } }));
          return;
        }
        queueMicrotask(() => {
          if (connection !== this.connection) return;
          settle(result);
        });
      });
    });
  }

  /** hello, welcome, ready; the device goes over the welcome and pushes, then says sessions.synced. */
  connect(): void {
    this.disconnect();
    this.linked = true;
    this.connection++;
    const connection = this.connection;
    const proxy = this.proxy;
    this.device.connect({
      hello: (deviceId, hello) => {
        const sync = proxy.onHello(deviceId, hello);
        proxy.onReady(deviceId);
        return { sync, sessionsConfig: { ...CONFIG, stepDetailDays: this.stepDetailDays } };
      },
      frame: (deviceId, frame, reply) => {
        if (connection !== this.connection) return;
        this.activity++;
        if (frame.kind === 'sessions.event') this.eventSeqs.set(frame.uid, frame.replicaSeq);
        this.reply = reply;
        try {
          proxy.onFrame(deviceId, up(frame));
        } catch (error) {
          if (!(error instanceof ReplicaRejected)) throw error;
          this.rejected.push(error);
          queueMicrotask(() => this.disconnect());
        } finally {
          this.reply = undefined;
        }
      },
    });
  }

  disconnect(): void {
    if (!this.linked) return;
    this.linked = false;
    this.connection++;
    this.device.disconnect();
    this.proxy.onDisconnect(DEVICE);
    for (const waiting of this.pending.splice(0))
      waiting.resolve({ ok: false, error: { code: 'dispatcher_disconnected', message: 'disconnected' } });
  }

    get connected(): boolean {
    return this.linked;
  }

  /** A frame from any device, straight to the proxy: what it answered, or the protocol error it raised. */
  frameFrom(deviceId: string, frame: SessionsUpMessage): { replies: SessionsDownMessage[]; rejected?: ReplicaRejected } {
    const replies: SessionsDownMessage[] = [];
    const before = this.reply;
    this.reply = (message) => replies.push(message);
    try {
      this.proxy.onFrame(deviceId, up(frame));
      return { replies };
    } catch (error) {
      if (!(error instanceof ReplicaRejected)) throw error;
      return { replies, rejected: error };
    } finally {
      this.reply = before;
    }
  }

  /** The server restarts on its database (or on another, an earlier copy): a new proxy; the device reconnects. */
  restartServer(server: TestDb = this.server, options: { connect?: boolean } = {}): void {
    this.disconnect();
    this.proxy.close();
    this.server = server;
    this.proxy = this.makeProxy();
    this.proxy.recoverAfterRestart();
    if (options.connect !== false) this.connect();
  }

  /** The Dispatcher restarts on its store (or an earlier copy): its processes are gone; it reconnects. */
  restartDevice(store: TestDb = this.store, options: { connect?: boolean } = {}): void {
    this.disconnect();
    this.device.close();
    this.store = store;
    this.device = this.makeDevice(store);
    if (options.connect !== false) this.connect();
  }

  /**
   * Lets the link run until it is quiet: everything on both sides is scheduled on microtasks, which one round of
   * the event loop drains; three rounds in a row without a command, answer, frame or reply end it (at most `rounds`).
   */
  async settle(rounds = 200): Promise<void> {
    let quiet = 0;
    for (let i = 0; i < rounds && quiet < 3; i++) {
      const before = this.activity;
      await new Promise<void>((resolve) => setImmediate(resolve));
      quiet = this.activity === before ? quiet + 1 : 0;
    }
  }

  /** The clock goes on; the device's tick and the server's. */
  async tick(ms = 0): Promise<void> {
    this.clock.advance(ms);
    this.device.tick();
    this.proxy.tick();
    await this.settle();
  }

  emit(sessionId: string, events: NativeEvent[]): void {
    this.device.runner.device(DEVICE).emitAll(sessionId, events);
  }

  /** Has the process of the session report started. */
  started(sessionId: string): void {
    this.emit(sessionId, [claude.started()]);
  }

  /** The events the users took, in order. */
  taken(): SessionsEvent[] {
    return this.server.db
      .select()
      .from(taken)
      .orderBy(asc(taken.id))
      .all()
      .map((row) => row.event);
  }

  open(
    options: {
      id?: string;
      provider?: 'api' | 'subscription';
      userId?: string;
      mcp?: boolean;
      deviceId?: string;
      agent?: 'claude' | 'codex';
      /** An Issue's kind of session (phase 6): its requests asked about, its own lines written. */
      ask?: boolean;
    } = {},
  ): string {
    return this.server.db.transaction((tx) =>
      this.proxy.open(tx, {
        ...(options.id ? { id: options.id } : {}),
        owner: OWNER,
        deviceId: options.deviceId ?? DEVICE,
        cwd: '/tmp/work',
        agent: options.agent ?? 'claude',
        ...(options.provider ? { provider: options.provider } : {}),
        ...(options.userId ? { claudeCredentialUserId: options.userId } : {}),
        ...(options.mcp === false
          ? options.ask
            ? { launch: { requests: 'ask' as const } }
            : {}
          : {
              launch: {
                mcpServers: [{ name: 'coordinator', path: '/mcp/coordinator' }],
                ...(options.ask ? { requests: 'ask' as const } : {}),
              },
            }),
        ...(options.ask ? { policy: { statusItems: true } } : {}),
      }),
    );
  }

  send(sessionId: string, text: string, inputId?: string): string {
    return this.server.db.transaction((tx) => this.proxy.send(tx, sessionId, text, inputId ? { inputId } : {}));
  }

  stop(sessionId: string): void {
    this.server.db.transaction((tx) => this.proxy.stop(tx, sessionId));
  }

  interrupt(sessionId: string) {
    return this.server.db.transaction((tx) => this.proxy.interrupt(tx, sessionId));
  }

  commandRows(sessionId?: string) {
    const rows = this.server.db.select().from(remote.asCommands).orderBy(asc(remote.asCommands.id)).all();
    return sessionId === undefined ? rows : rows.filter((row) => row.sessionId === sessionId);
  }

  syncRow(sessionId: string) {
    return this.server.db
      .select()
      .from(remote.asReplicaSync)
      .where(eq(remote.asReplicaSync.sessionId, sessionId))
      .get();
  }
}

type Row = Record<string, unknown>;

/** The device's rows and the server's copy of them, the same way round. */
export function rowsOf(w: ProxyWorld, sessionId: string) {
  return {
    device: {
      session: w.store.db.select().from(asSessions).where(eq(asSessions.id, sessionId)).get() as Row | undefined,
      items: w.store.db
        .select()
        .from(asItems)
        .where(eq(asItems.sessionId, sessionId))
        .orderBy(asc(asItems.id))
        .all() as Row[],
    },
    replica: {
      session: w.server.db
        .select()
        .from(remote.asReplicaSessions)
        .where(eq(remote.asReplicaSessions.id, sessionId))
        .get() as Row | undefined,
      items: w.server.db
        .select()
        .from(remote.asReplicaItems)
        .where(eq(remote.asReplicaItems.sessionId, sessionId))
        .orderBy(asc(remote.asReplicaItems.id))
        .all() as Row[],
    },
  };
}

/** The device's events of a session by their uid, with their state on the device. */
export function deviceEvents(w: ProxyWorld, sessionId: string) {
  return w.store.db
    .select({ id: asOutbox.id, state: asOutbox.state, kind: asOutbox.kind, uid: asOutboxUid.uid })
    .from(asOutbox)
    .innerJoin(asOutboxUid, eq(asOutboxUid.outboxId, asOutbox.id))
    .where(eq(asOutbox.sessionId, sessionId))
    .orderBy(asc(asOutbox.id))
    .all();
}

export function replicaEvents(w: ProxyWorld, sessionId: string) {
  return w.server.db
    .select()
    .from(remote.asReplicaOutbox)
    .where(eq(remote.asReplicaOutbox.sessionId, sessionId))
    .orderBy(asc(remote.asReplicaOutbox.id))
    .all();
}
