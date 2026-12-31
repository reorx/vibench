import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { ClaudeProvider } from '@vibench/http';
import { itemColumns, readTables, sessionColumns, type SessionPolicy } from '../schema.ts';
import { mentionsGit } from '../step-details.ts';
import type { AutoInput, OutboxKind, OutboxState } from '../types.ts';

// The server's tables of the sessions that run on the devices (kb/plans/2026-12-07-runtime-layering/
// sessions-on-device.md「数据变动」, Server 的库): the replica of the device's rows (the same columns, D11), what the
// server keeps of each session the device cannot write over (D28), the events the users take, the commands
// waiting for the device, and which store each device had. The server's migrations make them (step 11).

export const asReplicaSessions = sqliteTable('as_replica_sessions', sessionColumns(), (table) => [
  index('as_replica_sessions_open')
    .on(table.deviceId, table.id)
    .where(sql`${table.status} <> 'ended' OR ${table.recovering} IS NOT NULL OR ${table.usage} IS NOT NULL`),
  index('as_replica_sessions_owner').on(table.owner),
  index('as_replica_sessions_device').on(table.deviceId, table.status),
]);

/**
 * The device's items: keyed by the session and the device's number, which a whole push may reuse (D25). The detail of
 * old steps is cleared (step-details.ts), but for the commands the work report tells the commits by.
 */
export const asReplicaItems = sqliteTable(
  'as_replica_items',
  { id: integer('id').notNull(), ...itemColumns() },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.id] }),
    index('as_replica_items_kind').on(table.sessionId, table.id, table.kind),
    index('as_replica_items_git')
      .on(table.updatedAt, table.createdAt, table.sessionId, table.id)
      .where(mentionsGit(table)),
    index('as_replica_items_turn').on(table.sessionId, table.turn),
    index('as_replica_items_request').on(table.sessionId, table.requestId),
    index('as_replica_items_tool_use').on(table.sessionId, table.toolUseId),
    uniqueIndex('as_replica_items_input_uuid').on(table.sessionId, table.inputUuid),
    uniqueIndex('as_replica_items_ord').on(table.sessionId, table.ord),
    // The search reads only what the Agents wrote, by this (reads.ts saidQuery, written the same). Not on the device.
    index('as_replica_items_said')
      .on(table.sessionId, table.id, sql`json_extract(${table.data}, '$.text')`)
      .where(sql`${table.kind} = 'assistant_text'`),
  ],
);

/** The proxy's device wait (question 1「等待的交接」): since the first command that could not go; reported with waitSeq. */
export interface ProxyOfflineWait {
  since: string;
  reported: boolean;
  waitSeq: number | null;
}

/** pending: the server opened it and the device has not pushed it yet; device; legacy: from before phase 5, on no device. */
export type ReplicaOrigin = 'pending' | 'device' | 'legacy';

export const asReplicaSync = sqliteTable(
  'as_replica_sync',
  {
    sessionId: text('session_id').primaryKey(),
    /** Written when the server opens the session; the device's rows never change these (D28). */
    deviceId: text('device_id').notNull(),
    provider: text('provider').$type<ClaudeProvider>(),
    credentialUserId: text('credential_user_id'),
    /**
     * The device has no record of the session: it lost it (question 7) or refused its open. Known false from then
     * on: what the device pushes of it is not kept.
     */
    lost: integer('lost', { mode: 'boolean' }).notNull().default(false),
    /**
     * The server has seen the session dead (its open refused, the device lost it, a replica row said so). Only
     * ever set: a row the device pushes later does not undo it, and no Claude API key goes for it (D28, review
     * rl-p5-s8-rev B1).
     */
    dead: integer('dead', { mode: 'boolean' }).notNull().default(false),
    origin: text('origin').$type<ReplicaOrigin>().notNull(),
    /** The change number the replica is at (R). */
    replicaSeq: integer('replica_seq').notNull().default(0),
    /** A batch landed only in part: the change number it goes to; null otherwise. */
    partialSeq: integer('partial_seq'),
    /** The device's number of the last event stored (E). */
    eventId: integer('event_id').notNull().default(0),
    offline: text('offline', { mode: 'json' }).$type<ProxyOfflineWait>(),
    /** The smallest (negative) number the proxy gave a waiting of this session; 0 when none. */
    waitSeq: integer('wait_seq').notNull().default(0),
    /**
     * What the server last asked of the session (sessions.open, sessions.configure), whole: the policy and the
     * automatic words (autoInput, null for none; review rl-p6-rev3 B4). null: nothing yet.
     */
    policy: text('policy', { mode: 'json' }).$type<WantedPolicy>(),
  },
  (table) => [index('as_replica_sync_device').on(table.deviceId)],
);

/** The policy the server asked for: the session's policy and its automatic words (I34). */
export type WantedPolicy = SessionPolicy & { autoInput: AutoInput | null };

/** The events the users take: the device's (dedupe key dev:<uid>) and the proxy's own, in the order they came. */
export const asReplicaOutbox = sqliteTable(
  'as_replica_outbox',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    owner: text('owner').notNull(),
    kind: text('kind').$type<OutboxKind>().notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    state: text('state').$type<OutboxState>().notNull(),
    holdUntil: text('hold_until'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('as_replica_outbox_dedupe').on(table.sessionId, table.kind, table.dedupeKey),
    index('as_replica_outbox_open').on(table.state, table.sessionId, table.id),
  ],
);

export type CommandKind =
  | 'open'
  | 'send'
  | 'interrupt'
  | 'stop'
  // Phase 6 (issue-on-sessions.md, step A6); forget's row has no sync row of its session left.
  | 'answer'
  | 'cancel_request'
  | 'compact'
  | 'release'
  | 'configure'
  | 'add_request'
  | 'forget';
export type CommandState = 'pending' | 'sent' | 'done' | 'failed';

/** The commands waiting for the device (question 1): per session, in id order, one at a time. */
export const asCommands = sqliteTable(
  'as_commands',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    deviceId: text('device_id').notNull(),
    kind: text('kind').$type<CommandKind>().notNull(),
    /** The session's id (open), the input's (send), or a commandId of the proxy's. */
    key: text('key').notNull(),
    /** The command's payload as it goes (an open's may carry stop: true). */
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    state: text('state').$type<CommandState>().notNull(),
    error: text('error', { mode: 'json' }).$type<{ code: string; message: string }>(),
    createdAt: text('created_at').notNull(),
    /** First sent at; null: never sent (a stop cancels only those). */
    sentAt: text('sent_at'),
    /** The replica showed the command's result (question 3「对账之后核对已经答复的命令」). */
    confirmed: integer('confirmed', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    uniqueIndex('as_commands_key').on(table.sessionId, table.key),
    index('as_commands_unconfirmed')
      .on(table.deviceId, table.sessionId)
      .where(sql`${table.state} = 'done' AND ${table.confirmed} = 0`),
    index('as_commands_open').on(table.state, table.sessionId, table.id),
    index('as_commands_word').on(table.sessionId, table.kind, table.state, table.key, table.createdAt),
  ],
);

/** The replica's own values: how far the clearing of old steps has got (step-details.ts). */
export const asReplicaMeta = sqliteTable('as_replica_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/** Which store each device had last (question 7: another one means its sessions are lost). */
export const asDeviceStores = sqliteTable('as_device_stores', {
  deviceId: text('device_id').primaryKey(),
  storeId: text('store_id').notNull(),
});

export type ReplicaSyncRow = typeof asReplicaSync.$inferSelect;
export type CommandRow = typeof asCommands.$inferSelect;
export type ReplicaOutboxRow = typeof asReplicaOutbox.$inferSelect;

/** The replica, for the package's reads. */
export const REPLICA_TABLES = readTables(asReplicaSessions, asReplicaItems);
