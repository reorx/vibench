import type { ClaudeProvider } from '@vibench/http';
import { getTableColumns, sql } from 'drizzle-orm';
import { index, integer, primaryKey, type SQLiteTable, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { AgentId } from '@vibench/protocol';
import type { ContextUsageObservation, ItemData, ItemDetail, RateLimitObservation } from './items.ts';
import type {
  AutoInput,
  BackgroundTaskDetail,
  Delivery,
  EndReason,
  LastEnd,
  LaunchOptions,
  OutboxKind,
  OutboxState,
  RecoveryFailure,
  SessionError,
  SessionRetry,
  SettleCause,
  SessionStatus,
  StartKind,
  Unreachable,
  UsageWait,
} from './types.ts';

// The package's four tables (kb/plans/coordinator/sessions-package.md「数据变动」). No foreign key leaves
// them (K19): devices and owners are the host's strings. The host generates the migrations from this
// file; the package's tests make their tables from it too (K23).
//
// The columns of as_sessions and as_items come from two factories: the server's replica of them is made
// from the same ones (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md D11), and the reads take
// either pair of tables (ReadTables).

/** The columns of a session's row, the id its primary key: as_sessions and the replica of it. */
export const sessionColumns = () => ({
  id: text('id').primaryKey(),
  /** The user of the package that opened it; not read by the package. */
  owner: text('owner').notNull(),
  deviceId: text('device_id').notNull(),
  cwd: text('cwd').notNull(),
  agent: text('agent').$type<AgentId>().notNull(),
  provider: text('provider').$type<ClaudeProvider>(),
  authSource: text('auth_source'),
  claudeCredentialUserId: text('claude_credential_user_id'),
  claudeCredentialVersion: text('claude_credential_version'),
  model: text('model'),
  effort: text('effort'),
  /** Sent the same on every start. */
  launch: text('launch', { mode: 'json' }).$type<LaunchOptions>().notNull(),
  /** Whether a turn's end looks at git. */
  observeGit: integer('observe_git', { mode: 'boolean' }).notNull(),
  agentSessionId: text('agent_session_id'),
  transcriptPath: text('transcript_path'),
  status: text('status').$type<SessionStatus>().notNull(),
  endReason: text('end_reason').$type<EndReason>(),
  /** The native reason, exit code and error of the end, or what made the start fail. */
  error: text('error', { mode: 'json' }).$type<SessionError>(),
  endedAt: text('ended_at'),
  /** The session cannot be used any more (its start failed): send refuses it. */
  dead: integer('dead', { mode: 'boolean' }).notNull().default(false),
  runSeq: integer('run_seq').notNull().default(0),
  /** When this run's session.start was handed to the runner; null: not handed yet. */
  startSentAt: text('start_sent_at'),
  startedAt: text('started_at'),
  turnActive: integer('turn_active', { mode: 'boolean' }).notNull().default(false),
  turnStartedAt: text('turn_started_at'),
  turnEndedAt: text('turn_ended_at'),
  /** Turns that have ended. The current turn is turnCount + 1, begun or not. */
  turnCount: integer('turn_count').notNull().default(0),
  /** Codex: the reply of the turn so far. */
  turnReply: text('turn_reply', { mode: 'json' }).$type<{ text: string; final: boolean }>(),
  interruptPending: integer('interrupt_pending', { mode: 'boolean' }).notNull().default(false),
  interruptTurn: integer('interrupt_turn'),
  interruptAfter: integer('interrupt_after'),
  /** The calls of interrupt that returned turn, counted over the session's life: each is an intent of its own. */
  interruptSeq: integer('interrupt_seq').notNull().default(0),
  stopRequested: integer('stop_requested', { mode: 'boolean' }).notNull().default(false),
  stopAfter: integer('stop_after'),
  pendingDeclines: text('pending_declines', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
  backgroundTasks: integer('background_tasks').notNull().default(0),
  busySeq: integer('busy_seq').notNull().default(0),
  busySince: text('busy_since'),
  quietSince: text('quiet_since'),
  settleDueAt: text('settle_due_at'),
  settleCause: text('settle_cause').$type<SettleCause>(),
  lastEnd: text('last_end', { mode: 'json' }).$type<LastEnd>(),
  lastOutputAt: text('last_output_at'),
  activity: text('activity'),
  activitySince: text('activity_since'),
  contextUsage: text('context_usage', { mode: 'json' }).$type<ContextUsageObservation>(),
  rateLimit: text('rate_limit', { mode: 'json' }).$type<RateLimitObservation>(),
  /** The HEAD seen last ({ head: null } before the first commit); null: no continuous baseline. */
  gitBase: text('git_base', { mode: 'json' }).$type<{ head: string | null }>(),
  lastSeq: integer('last_seq').notNull().default(0),
  /** What the package sends on its own (kb/plans/coordinator/sessions-recovery.md「数据变动」); null: off. */
  autoInput: text('auto_input', { mode: 'json' }).$type<AutoInput>(),
  /** When it was queued on its device to come back; null: not queued. */
  recovering: text('recovering'),
  startKind: text('start_kind').$type<StartKind>().notNull().default('first'),
  /** This run's start is a recovery: which end it recovers from and what it reports; null: not one. */
  recover: text('recover', { mode: 'json' }).$type<RecoverIntent>(),
  /** The last automatic recovery (the one that sends the resume words). */
  resumedAt: text('resumed_at'),
  recoveryFailed: text('recovery_failed', { mode: 'json' }).$type<RecoveryFailure>(),
  /** The usage limit's plan; null: no wait. */
  usage: text('usage', { mode: 'json' }).$type<UsageWait>(),
  /** A start or input that could not reach the device; null: none. */
  offline: text('offline', { mode: 'json' }).$type<OfflineWait>(),
  /** The waiting events written so far. */
  waitSeq: integer('wait_seq').notNull().default(0),
  /** The release under way: its stop is out for this run. */
  release: text('release', { mode: 'json' }).$type<ReleaseMark>(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  // From here the columns the sixth period added (issue-on-sessions.md「数据变动」6A): at the end because the
  // device's migration adds them to the tables of the fifth period, and its columns come after the old ones.
  /** What the server last asked of the session; no row of the fifth period has one: they read as the default. */
  policy: text('policy', { mode: 'json' }).$type<SessionPolicy>().notNull().default(sql`'{"afterHalt":"resume","tasks":null}'`),
  /** A compaction under way; null: none. */
  compacting: text('compacting', { mode: 'json' }).$type<{ since: string }>(),
  /** When the session began waiting for its background tasks; null: not waiting. */
  backgroundWaitSince: text('background_wait_since'),
  /** The background tasks stopped for waiting too long. */
  backgroundStop: text('background_stop', { mode: 'json' }).$type<BackgroundStop>(),
  /** The model the Agent reported it runs. */
  observedModel: text('observed_model'),
  /** The effort the Agent said it runs at when this run started; null: it did not say. */
  observedEffort: text('observed_effort'),
  backgroundTaskDetails: text('background_task_details', { mode: 'json' })
    .$type<BackgroundTaskDetail[]>()
    .notNull()
    .default(sql`'[]'`),
  /** The Agent tries its request to the model again, in this turn; null: it does not say so. */
  retrying: text('retrying', { mode: 'json' }).$type<SessionRetry>(),
});

export const asSessions = sqliteTable('as_sessions', sessionColumns(), (table) => [
  index('as_sessions_owner').on(table.owner),
  index('as_sessions_device').on(table.deviceId, table.status),
  // The device checks these sets every second. A full dead index competes with usage for continueDue.
  index('as_sessions_status').on(table.status),
  // Keep columns unqualified: SQLite cannot rename the table with qualified partial index predicates.
  index('as_sessions_usage')
    .on(table.id)
    .where(sql`usage IS NOT NULL`),
  index('as_sessions_dead').on(table.id).where(sql`dead = 1`),
  index('as_sessions_offline').on(table.id).where(sql`offline IS NOT NULL`),
  index('as_sessions_recovering').on(table.deviceId, table.recovering).where(sql`recovering IS NOT NULL`),
]);

/**
 * release: when the stop went out and for which run. cause: why; a mark written before the sixth period has none
 * and is an idle one. minutes: how long the session had been idle when it was released (idle ones only).
 */
export interface ReleaseMark {
  at: string;
  runSeq: number;
  cause?: 'idle' | 'manual';
  minutes?: number;
}

/**
 * What the server last asked of a session besides its autoInput (which has its own column): afterHalt, whether a
 * session that was working when Claude was paused comes back by itself after the pause; tasks, what to do with the
 * background tasks left after a turn (null: only count them, as the Coordinator's sessions do); the message's text
 * may hold TASKS_PLACEHOLDER (tasks.ts), which the package fills with the lines of the tasks it stops.
 */
export interface SessionPolicy {
  afterHalt: 'resume' | 'wait';
  tasks: { timeoutMs: number; message: { text: string; origin: string } } | null;
  /**
   * The package writes the timeline's lines of the session's state (the interrupt's mark, the pause of a released or
   * gone process, the end nobody reported, the compactions) and takes backgroundPending off a settled turn_end. An
   * Issue's sessions have it; without it (the Coordinator's) the timeline is the Agent's alone (review rl-p6-rev2 B1).
   */
  statusItems?: boolean;
}

/** The background tasks the package stopped for waiting longer than the policy allows: when, after how many minutes, which. */
export interface BackgroundStop {
  at: string;
  minutes?: number;
  tasks: { taskId: string; description: string }[];
  /** The item of the message the package told the Agent with: its own words (context.ts ownWords). Never read out. */
  input?: number;
}

/**
 * recover: the end it recovers from, the tasks lost with it, whether started reports as recovered, the package's own
 * inputs; continued: an automatic recovery that sent its own words to go on (autoInput.resume).
 */
export interface RecoverIntent {
  runSeq: number;
  lostTasks: number;
  report: boolean;
  own: number[];
  continued?: true;
}

/**
 * offline: since the first command that could not go; reported, the kind of the last waiting written; refused,
 * what the Dispatcher said; seq, the number of a wait taken over from the server's proxy (adoptWait): its
 * resumed has that number, and a waiting of another kind written after drops it.
 */
export interface OfflineWait {
  since: string;
  reported: Unreachable | null;
  refused: Unreachable | null;
  seq?: number;
}

export const asEvents = sqliteTable(
  'as_events',
  {
    sessionId: text('session_id').notNull(),
    seq: integer('seq').notNull(),
    name: text('name').notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    at: text('at').notNull(),
    /** Why the event broke the protocol; null for every valid one. */
    problem: text('problem'),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.seq] })],
);

/**
 * The columns of an item but its id: as_items numbers its own, the replica keeps the device's (its key is
 * the session and that number).
 */
export const itemColumns = () => ({
  sessionId: text('session_id').notNull(),
  /** The event it came from; null for the inputs the package wrote. */
  seq: integer('seq'),
  /** Inputs only: their order in the session. */
  ord: integer('ord'),
  kind: text('kind').notNull(),
  toolUseId: text('tool_use_id'),
  requestId: text('request_id'),
  data: text('data', { mode: 'json' }).$type<ItemData>().notNull(),
  detail: text('detail', { mode: 'json' }).$type<ItemDetail>(),
  /** Inputs only. */
  delivery: text('delivery').$type<Delivery>(),
  /** Inputs only: the id the harness gets with the input (session.send inputId). */
  inputUuid: text('input_uuid'),
  /** Inputs only: when it was handed to the runner. */
  sentAt: text('sent_at'),
  /** First evidence from the adapter that this input entered the conversation history. */
  inHistoryAt: text('in_history_at'),
  /** Which turn it belongs to: an input the turn that handled it (null until known), any other item the turn it came in. */
  turn: integer('turn'),
  turnInferred: integer('turn_inferred', { mode: 'boolean' }).notNull().default(false),
  /** An input that was handed over and whose turn could not be told: never a candidate again. */
  turnUnknown: integer('turn_unknown', { mode: 'boolean' }).notNull().default(false),
  origin: text('origin'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const asItems = sqliteTable(
  'as_items',
  {
    /** Grows with arrival order and doubles as the pagination cursor, as session_items' id. */
    id: integer('id').primaryKey({ autoIncrement: true }),
    ...itemColumns(),
  },
  (table) => [
    index('as_items_session').on(table.sessionId, table.id),
    index('as_items_turn').on(table.sessionId, table.turn),
    index('as_items_tool_use').on(table.sessionId, table.toolUseId),
    index('as_items_request').on(table.sessionId, table.requestId),
    uniqueIndex('as_items_input_uuid').on(table.sessionId, table.inputUuid),
    uniqueIndex('as_items_ord').on(table.sessionId, table.ord),
    // Latest compaction, including sessions without one. Keep kind before id on the partial indexes
    // too, or SQLite prefers this full index for finishToolCalls. See test/index-use.test.ts.
    index('as_items_kind').on(table.sessionId, table.kind, table.id),
    // Restart looks across sessions. For one session, ord keeps queued inputs off as_items_ord.
    index('as_items_delivery')
      .on(table.delivery, table.sessionId, table.ord)
      .where(sql`${table.delivery} IS NOT NULL`),
    index('as_items_running')
      .on(table.sessionId, table.kind, table.id)
      .where(sql`${table.kind} = 'tool_call' AND json_extract(${table.data}, '$.state') = 'running'`),
    index('as_items_pending')
      .on(table.sessionId, table.kind, table.id)
      .where(sql`${table.kind} = 'request' AND json_extract(${table.data}, '$.state') = 'pending'`),
  ],
);

export const asOutbox = sqliteTable(
  'as_outbox',
  {
    /** The order of delivery. */
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    owner: text('owner').notNull(),
    kind: text('kind').$type<OutboxKind>().notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    state: text('state').$type<OutboxState>().notNull(),
    /** waiting: delivered from then on at the latest. */
    holdUntil: text('hold_until'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('as_outbox_dedupe').on(table.sessionId, table.kind, table.dedupeKey),
    index('as_outbox_open').on(table.state, table.sessionId, table.id),
  ],
);

export type SessionRow = typeof asSessions.$inferSelect;
export type ItemRow = typeof asItems.$inferSelect;
export type OutboxRow = typeof asOutbox.$inferSelect;

/**
 * The session and item tables the reads look at (sessions-on-device.md「逻辑变动」): the device reads its own,
 * the server's proxy its replica. Any pair made from sessionColumns and itemColumns, the items' id an integer.
 */
export interface ReadTables {
  sessions: typeof asSessions;
  items: typeof asItems;
}

/** The package's own tables. */
export const OWN_TABLES: ReadTables = { sessions: asSessions, items: asItems };

/**
 * Another pair for the reads (the replica's). Their types differ from the package's own only in the table's
 * name and the flags of the items' id, which the reads do not look at; that they have the same columns is
 * checked here, once.
 */
export function readTables(sessions: SQLiteTable, items: SQLiteTable): ReadTables {
  for (const [table, own] of [
    [sessions, asSessions],
    [items, asItems],
  ] as const) {
    const names = (t: SQLiteTable) =>
      Object.entries(getTableColumns(t))
        .map(([key, column]) => `${key}:${column.name}:${column.columnType}`)
        .sort()
        .join(',');
    if (names(table) !== names(own)) throw new Error('a read table is not made from the package\'s columns');
  }
  return { sessions, items } as unknown as ReadTables;
}
