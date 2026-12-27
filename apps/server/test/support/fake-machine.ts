import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  type Command,
  type CommandPayload,
  type JsonObject,
  type SessionsDownMessage,
  type SessionsUpMessage,
  type Welcome,
} from '@vibench/protocol';
import {
  asOutbox,
  contextMakeup,
  inspectEvents,
  asSessions,
  asSync,
  DEVICE_MIGRATIONS,
  type DeviceCommandName,
  eventSchema,
  type RunnerResult,
  type SessionEvent,
  type SessionsDb,
} from '@vibench/sessions';
import { type FakeCommand, FakeSessionsDevice } from '@vibench/sessions/testing';
import { reuseStatements } from '../../src/db/statements.ts';
import type { ScriptedCommand } from './fake-dispatcher.ts';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-sqlite';

// The sessions that run on the fake dispatcher's device (phase 5 of the runtime layering,
// kb/plans/2026-12-07-runtime-layering/sessions-on-device.md step 10): the package's FakeSessionsDevice (the
// real device sync and the real package) on a store that outlives connections and Dispatcher restarts, its
// link and its runner handed to whichever FakeDispatcher is the machine's connection.

/** The connection the machine speaks through: a FakeDispatcher. */
export interface MachinePeer {
  send(message: SessionsUpMessage): void;
  /** A command the device's own runner got: recorded and answered by the same script as the wire's. */
  runLocal(command: ScriptedCommand, done: (result: RunnerResult<unknown>) => void): void;
}

/** What the device's runner is told that a test scripts, under the name the same thing has on the wire. */
const LOCAL_COMMANDS = {
  start: 'session.start',
  send: 'session.send',
  interrupt: 'session.interrupt',
  stop: 'session.stop',
  answer: 'session.answer',
  compact: 'session.compact',
  stopTask: 'session.stop_task',
  gitStatus: 'repo.status',
} as const;

let localIds = 0;

export class FakeMachine {
  readonly id: string;
  /** The server's clock of the connection in force (the harness sets it). */
  now: () => Date = () => new Date();
  /** Moves the server's clock of the connection in force (the harness sets it): for a helper that has only the dispatcher. */
  advance: (ms: number) => void = () => {};
  /** Claude paused here, as the dispatcher last said (hello, claude.guard). */
  claudeHalted = false;
  /** The device's random number for when a usage limit's wait ends (the harness sets it from the case's options). */
  random: (() => number) | undefined;
  device: FakeSessionsDevice;
  private readonly db: SessionsDb;
  private readonly client: DatabaseSync;
  /** Stays after the connection is gone: the processes go on, and its script answers them, until another takes over. */
  private peer: MachinePeer | undefined;
  /** The hello of the connection being made. */
  private said: ReturnType<FakeSessionsDevice['sync']['hello']> | undefined;

  constructor(id: string) {
    this.id = id;
    ({ db: this.db, client: this.client } = deviceStore());
    this.device = this.boot();
  }

  /** This connection is the machine's from now on; the one before is dropped. */
  take(peer: MachinePeer): void {
    this.device.disconnect();
    this.peer = peer;
  }

  /** The two parts of hello about the sessions. */
  hello() {
    this.said = this.device.sync.hello();
    return this.said;
  }

  /** The welcome arrived: the device goes over it and pushes. */
  link(peer: MachinePeer, welcome: Welcome): void {
    if (peer !== this.peer) return;
    const { sync } = this.device;
    const { hello } = sync;
    const said = this.said!;
    // connect() asks the sync for a hello again, which would list the store as it is now rather than what was
    // sent: a session written in between would be taken for one the server does not know, and stopped.
    sync.hello = () => said;
    try {
      this.device.connect({
        hello: () => ({ sync: welcome.sync, sessionsConfig: welcome.sessionsConfig }),
        frame: (_deviceId, frame) => peer.send(frame),
      });
    } finally {
      sync.hello = hello;
    }
  }

  unlink(peer: MachinePeer): void {
    if (peer === this.peer) this.device.disconnect();
  }

  /**
   * A message of the server's, as the fake device's own way down takes one: a microtask later, lost with the
   * connection or by dropDown. Not that way down itself, which is only handed out with a frame of the device's.
   */
  receive(peer: MachinePeer, message: SessionsDownMessage): void {
    if (peer !== this.peer) return;
    const { device } = this;
    queueMicrotask(() => {
      if (device.connected && !device.dropDown?.(message)) device.sync.receive(message);
    });
  }

  /** The Dispatcher process is new, on the same store: the processes of the old one are gone with it. */
  restart(): void {
    this.device.close();
    this.device = this.boot();
  }

  /** One of the four sessions.* commands. */
  command(command: Command): RunnerResult<JsonObject> {
    if (command.name === 'sessions.inspect')
      return { ok: true, value: inspectEvents(this.db, this.id, command.payload, Date.now()) };
    return this.device.command(command.name as DeviceCommandName, command.payload as CommandPayload<DeviceCommandName>);
  }

  /** sessions.context reads the store in steps, so it answers later than the others. */
  context(sessionId: string) {
    return contextMakeup(this.db, this.id, sessionId, this.now().getTime());
  }

  /** Whether the session runs here. */
  hosts(sessionId: string): boolean {
    return this.device.sessions.owns(sessionId);
  }

  /** The seq of the last event the package took of a session it hosts. */
  lastSeq(sessionId: string): number {
    return this.row(sessionId)?.lastSeq ?? 0;
  }

  /** An event of a hosted session's process, checked as the server's gateway checks one off the wire. */
  handleEvent(event: SessionEvent): void {
    this.device.sessions.handleEvent(this.id, eventSchema.parse(JSON.parse(JSON.stringify(event))));
  }

  /**
   * Whether the server has what the event with this seq made: the device took it, every row it changed is
   * acknowledged and no event of the package's is on its way (one still waiting, for git say, is not).
   */
  serverHas(sessionId: string, seq: number): boolean {
    if (this.lastSeq(sessionId) < seq) return false;
    const sync = this.db.select().from(asSync).where(eq(asSync.sessionId, sessionId)).get();
    if (!sync || sync.detached || sync.ackedSeq < sync.changeSeq) return false;
    const next = this.db
      .select({ state: asOutbox.state })
      .from(asOutbox)
      .where(and(eq(asOutbox.sessionId, sessionId), inArray(asOutbox.state, ['waiting', 'ready'])))
      .orderBy(asc(asOutbox.id))
      .limit(1)
      .get();
    return next?.state !== 'ready';
  }

  tick(at?: Date): void {
    this.device.tick(at);
  }

  /** Whether the device let the session go: the server forgot it, or does not know it (sessions.forget, D25). */
  detached(sessionId: string): boolean {
    return (
      this.db.select({ detached: asSync.detached }).from(asSync).where(eq(asSync.sessionId, sessionId)).get()
        ?.detached === true
    );
  }

  close(): void {
    this.device.close();
    this.client.close();
  }

  private row(sessionId: string) {
    return this.db.select({ lastSeq: asSessions.lastSeq }).from(asSessions).where(eq(asSessions.id, sessionId)).get();
  }

  private boot(): FakeSessionsDevice {
    const device = new FakeSessionsDevice({
      db: this.db,
      deviceId: this.id,
      now: () => this.now(),
      newUuid: () => randomUUID(),
      claudeBlocked: () => this.claudeHalted,
      random: () => (this.random ? this.random() : Math.random()),
    });
    for (const name of Object.keys(LOCAL_COMMANDS) as (keyof typeof LOCAL_COMMANDS)[]) device.runner.hold(name);
    // Answered a microtask later, as a runner does: a script that emits events must not run inside the package's call.
    device.runner.before = (command) => queueMicrotask(() => this.runLocal(command));
    return device;
  }

  private runLocal(command: FakeCommand): void {
    const name = LOCAL_COMMANDS[command.name as keyof typeof LOCAL_COMMANDS];
    // The files' commands are not the device's own runner's: the runner answers them itself.
    if (!name) return;
    const sent = {
      kind: 'command',
      id: `local-${++localIds}`,
      name,
      // As it would come off the wire: no undefined fields.
      payload: JSON.parse(JSON.stringify(command.payload)),
    } as ScriptedCommand;
    this.peer?.runLocal(sent, (result) => command.resolve(result));
  }
}

let migrated: Uint8Array | undefined;

/** A device store in memory, migrated as the Dispatcher migrates one; copied from one made once per test file. */
function deviceStore(): { db: SessionsDb; client: DatabaseSync } {
  if (!migrated) {
    const template = new DatabaseSync(':memory:');
    for (const migration of DEVICE_MIGRATIONS) for (const statement of migration.statements) template.exec(statement);
    migrated = template.serialize();
    template.close();
  }
  const client = new DatabaseSync(':memory:');
  client.deserialize(migrated);
  client.exec('PRAGMA foreign_keys = ON');
  // Prepared statements reused for the tests' speed only: the Dispatcher's store does not (session-store.ts).
  const db = drizzle({ client: reuseStatements(client) as DatabaseSync });
  return { db: Object.assign(db, { $client: client }) as unknown as SessionsDb, client };
}
