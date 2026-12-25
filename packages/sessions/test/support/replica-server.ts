import { DatabaseSync } from 'node:sqlite';
import { and, asc, eq, gt, lte, ne, or } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { integer, primaryKey, sqliteTable, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/payload/sqlite';
import type {
  SessionsConfig,
  SessionsDownMessage,
  SessionsEventMessage,
  SessionsReplicaMessage,
  SessionsReport,
  SessionsUpMessage,
} from '@vibench/protocol';
import { itemColumns, sessionColumns } from '../../src/schema.ts';
import type { SessionsDb } from '../../src/host.ts';
import type { SessionsServerEnd } from '../../src/testing.ts';

// The server of the device sync's tests (sessions-on-device.md step 6「对着一个照脚本回 welcome 和确认的假 Server」):
// it keeps a copy of the device's rows by the rules of question 3 (base, whole pushes replaced by ranges, a
// batch only partly landed) in tables with the replica's unique indexes, stores events once by their uid,
// answers only a batch's last frame, and lets a test say what its welcome holds, lose its state (go back to
// a snapshot), forget a session, answer Claude API questions. The real one is the proxy's (step 8).

const rSessions = sqliteTable('r_sessions', sessionColumns());
const rItems = sqliteTable('r_items', { id: integer('id').notNull(), ...itemColumns() }, (table) => [
  primaryKey({ columns: [table.sessionId, table.id] }),
  uniqueIndex('r_items_input_uuid').on(table.sessionId, table.inputUuid),
  uniqueIndex('r_items_ord').on(table.sessionId, table.ord),
]);

type Row = Record<string, unknown>;

export interface Cursor {
  /** false: the server does not know the session (welcome known false, acknowledgements unknown). */
  known: boolean;
  /** Listed in the welcome even when the hello does not list it (the server thinks it open, or has commands for it). */
  open: boolean;
  replicaSeq: number;
  partialSeq: number | null;
  eventId: number;
}

interface Snapshot {
  cursors: Map<string, Cursor>;
  sessions: Row[];
  items: Row[];
  events: SessionsEventMessage[];
}

export const CONFIG: SessionsConfig = {
  serverUrl: 'http://127.0.0.1:4620',
  idleTimeoutMs: 0,
  stepDetailDays: 0,
  autoResume: true,
  declineWords: {
    claude: 'not here',
    codex: {
      unsupported_request: '{name} is not supported',
      question_format: 'question format',
      secret_question: 'secret question',
      option_format: 'option format',
      duplicate_question_id: 'duplicate question id',
    },
  },
};

let ddl: Promise<string[]> | undefined;

export class ScriptedServer implements SessionsServerEnd {
  readonly db: SessionsDb;
  readonly cursors = new Map<string, Cursor>();
  /** The events stored, once each, in the order they came. */
  events: SessionsEventMessage[] = [];
  /** Every frame that came, on every connection. */
  readonly frames: SessionsUpMessage[] = [];
  /** The observations stored. */
  readonly reports: (SessionsReport & { sessionId: string })[] = [];
  /** The missing of each sessions.synced. */
  readonly synced: string[][] = [];
  /** Events that came before the copy was as new as they say: the invariant of question 2 broken. */
  readonly violations: string[] = [];
  config: SessionsConfig = CONFIG;
  /** Sessions left out of the welcome even when the hello lists them. */
  readonly omit = new Set<string>();
  /** While true, the answers wait in held until release(). */
  delayReplies = false;
  private held: (() => void)[] = [];
  /** The answer to a Claude API question; none: not answered. */
  claudeApi?: (request: { requestId: string; sessionId: string }) => SessionsDownMessage | undefined;

  private constructor(db: SessionsDb) {
    this.db = db;
  }

  static async create(): Promise<ScriptedServer> {
    ddl ??= (async () =>
      generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ rSessions, rItems })))();
    const client = new DatabaseSync(':memory:');
    for (const statement of await ddl) client.exec(statement);
    return new ScriptedServer(drizzle({ client }) as unknown as SessionsDb);
  }

  /** The server opened this session on the device: it knows it and lists it. */
  expect(sessionId: string): void {
    this.cursors.set(sessionId, { known: true, open: true, replicaSeq: 0, partialSeq: null, eventId: 0 });
  }

  cursor(sessionId: string): Cursor {
    const cursor = this.cursors.get(sessionId);
    if (!cursor) throw new Error(`the server does not know ${sessionId}`);
    return cursor;
  }

  snapshot(): Snapshot {
    return {
      cursors: new Map([...this.cursors].map(([id, cursor]) => [id, { ...cursor }])),
      sessions: this.db.select().from(rSessions).all() as Row[],
      items: this.db.select().from(rItems).all() as Row[],
      events: [...this.events],
    };
  }

  /** The server's store goes back to the snapshot (a rollback of the server). */
  restore(snapshot: Snapshot): void {
    this.cursors.clear();
    for (const [id, cursor] of snapshot.cursors) this.cursors.set(id, { ...cursor });
    this.db.transaction((tx) => {
      tx.delete(rItems).run();
      tx.delete(rSessions).run();
      for (const row of snapshot.sessions)
        tx.insert(rSessions)
          .values(row as never)
          .run();
      for (const row of snapshot.items)
        tx.insert(rItems)
          .values(row as never)
          .run();
    });
    this.events = [...snapshot.events];
  }

  sessionRow(sessionId: string): Row | undefined {
    return this.db.select().from(rSessions).where(eq(rSessions.id, sessionId)).get() as Row | undefined;
  }

  items(sessionId: string): Row[] {
    return this.db.select().from(rItems).where(eq(rItems.sessionId, sessionId)).orderBy(asc(rItems.id)).all() as Row[];
  }

  hello(_deviceId: string, hello: { sync: { sessionId: string; changeSeq: number }[] }) {
    const ids = new Set([
      ...hello.sync.map((entry) => entry.sessionId),
      ...[...this.cursors].filter(([, cursor]) => cursor.known && cursor.open).map(([id]) => id),
    ]);
    for (const id of this.omit) ids.delete(id);
    const sync = [...ids].map((sessionId) => {
      const cursor = this.cursors.get(sessionId);
      if (!cursor?.known) return { sessionId, known: false, replicaSeq: 0, seenSeq: 0, eventId: 0 };
      return {
        sessionId,
        known: true,
        replicaSeq: cursor.replicaSeq,
        seenSeq: Math.max(cursor.replicaSeq, cursor.partialSeq ?? 0),
        eventId: cursor.eventId,
      };
    });
    return { sync, sessionsConfig: this.config };
  }

  /** Sends the answers held so far, in order, and answers at once from now on. */
  release(): void {
    this.delayReplies = false;
    for (const send of this.held.splice(0)) send();
  }

  frame(_deviceId: string, frame: SessionsUpMessage, send: (message: SessionsDownMessage) => void): void {
    const reply = (message: SessionsDownMessage) => {
      if (this.delayReplies) this.held.push(() => send(message));
      else send(message);
    };
    this.frames.push(frame);
    switch (frame.kind) {
      case 'sessions.replica':
        return this.replica(frame, reply);
      case 'sessions.event': {
        const cursor = this.cursors.get(frame.sessionId);
        if (!cursor?.known)
          return reply({ kind: 'sessions.event.ack', sessionId: frame.sessionId, id: frame.id, unknown: true });
        if (frame.replicaSeq > cursor.replicaSeq) {
          this.violations.push(`${frame.sessionId}#${frame.id}: replicaSeq ${frame.replicaSeq} > ${cursor.replicaSeq}`);
          return;
        }
        if (!this.events.some((event) => event.uid === frame.uid)) this.events.push(frame);
        cursor.eventId = frame.id;
        return reply({ kind: 'sessions.event.ack', sessionId: frame.sessionId, id: frame.id });
      }
      case 'sessions.synced':
        this.synced.push(frame.missing);
        return;
      case 'sessions.claude_api.request': {
        const answer = this.claudeApi?.(frame);
        if (answer) reply(answer);
        return;
      }
    }
  }

  private replica(frame: SessionsReplicaMessage, reply: (message: SessionsDownMessage) => void): void {
    const { sessionId } = frame;
    const cursor = this.cursors.get(sessionId);
    const answer = (extra: Partial<Extract<SessionsDownMessage, { kind: 'sessions.replica.ack' }>> = {}) => {
      if (frame.last) reply({ kind: 'sessions.replica.ack', sessionId, seq: frame.seq, ...extra });
    };
    if (!cursor?.known) return answer({ unknown: true });
    if (!frame.full && frame.base !== cursor.replicaSeq)
      return answer({
        stale: {
          replicaSeq: cursor.replicaSeq,
          seenSeq: Math.max(cursor.replicaSeq, cursor.partialSeq ?? 0),
          eventId: cursor.eventId,
        },
      });
    this.db.transaction((tx) => {
      const items = frame.items as Row[];
      if (frame.full) this.replace(tx, sessionId, frame.after ?? 0, items, frame.last);
      else for (const item of items) this.put(tx, sessionId, item);
      if (!frame.last) {
        cursor.partialSeq = Math.max(cursor.partialSeq ?? 0, frame.seq);
        return;
      }
      tx.delete(rSessions).where(eq(rSessions.id, sessionId)).run();
      tx.insert(rSessions)
        .values(frame.session as never)
        .run();
      for (const report of frame.reports) this.reports.push({ ...report, sessionId });
      cursor.replicaSeq = frame.seq;
      cursor.partialSeq = null;
      if (frame.full) cursor.eventId = frame.eventId ?? 0;
    });
    answer();
  }

  private put(tx: SessionsDb, sessionId: string, item: Row): void {
    tx.delete(rItems)
      .where(and(eq(rItems.sessionId, sessionId), eq(rItems.id, item.id as number)))
      .run();
    tx.insert(rItems)
      .values(item as never)
      .run();
  }

  /** A frame of a whole push: the range after `after` up to its last item becomes the frame (question 3, step 3). */
  private replace(tx: SessionsDb, sessionId: string, after: number, items: Row[], last: boolean): void {
    const upTo = (items.at(-1)?.id as number | undefined) ?? after;
    const old = new Map(
      (
        tx
          .select()
          .from(rItems)
          .where(and(eq(rItems.sessionId, sessionId), gt(rItems.id, after), lte(rItems.id, upTo)))
          .all() as Row[]
      ).map((row) => [row.id as number, row]),
    );
    const changed = items.filter((item) => JSON.stringify(old.get(item.id as number)) !== JSON.stringify(item));
    const kept = new Set(items.map((item) => item.id as number));
    for (const id of old.keys())
      if (!kept.has(id))
        tx.delete(rItems)
          .where(and(eq(rItems.sessionId, sessionId), eq(rItems.id, id)))
          .run();
    for (const item of changed) {
      const same = [
        ...(item.ord != null ? [eq(rItems.ord, item.ord as number)] : []),
        ...(item.inputUuid != null ? [eq(rItems.inputUuid, item.inputUuid as string)] : []),
      ];
      if (same.length)
        tx.delete(rItems)
          .where(
            and(eq(rItems.sessionId, sessionId), gt(rItems.id, after), ne(rItems.id, item.id as number), or(...same)),
          )
          .run();
    }
    for (const item of changed) this.put(tx, sessionId, item);
    if (last)
      tx.delete(rItems)
        .where(and(eq(rItems.sessionId, sessionId), gt(rItems.id, upTo)))
        .run();
  }
}
