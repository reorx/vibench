import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// The device store's own tables (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md「数据变动」), next
// to the package's four (../schema.ts). They are only on the device: the server's migrations do not list this
// file. The device's migrations (packages/sessions/drizzle/, DEVICE_MIGRATIONS) are generated from both files,
// with the triggers below added by hand after drizzle-kit's statements: drizzle-kit does not know triggers.

/** Which of DEVICE_MIGRATIONS a store has had, by name, and when. Not in the migrations: whoever opens the store makes it. */
export const DEVICE_MIGRATIONS_TABLE = '__device_migrations';

/** Per session: how far its rows have changed and how far the server has them (D12, D25). */
export const asSync = sqliteTable('as_sync', {
  sessionId: text('session_id').primaryKey(),
  /** The session's change number: each insert or update of its row or of one of its items adds one. */
  changeSeq: integer('change_seq').notNull().default(0),
  /** The change number the server acknowledged. */
  ackedSeq: integer('acked_seq').notNull().default(0),
  /** The change number when the store was opened, before it was reconciled with the server; null once it was (markBoot). */
  bootSeq: integer('boot_seq'),
  /** The server does not know the session: it is not pushed, recovered nor listed in the hello any more. */
  detached: integer('detached', { mode: 'boolean' }).notNull().default(false),
  /** When it was marked detached; null: not. Its 30 days are counted from here, not from the end of the session (the one deleted is often long over). */
  detachedAt: text('detached_at'),
});

/** The rows changed since the server's acknowledgement: item 0 is the session's row; rev, the change number of its last change. */
export const asChanges = sqliteTable(
  'as_changes',
  {
    sessionId: text('session_id').notNull(),
    itemId: integer('item_id').notNull(),
    rev: integer('rev').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.itemId] }),
    index('as_changes_rev').on(table.sessionId, table.rev),
  ],
);

/** Each outbox event's random value, which the server tells events apart by (a store rolled back reuses ids, not these). */
export const asOutboxUid = sqliteTable('as_outbox_uid', {
  outboxId: integer('outbox_id').primaryKey(),
  uid: text('uid').notNull(),
});

/** Observations the host writes (quota, balance), pushed with a session's last batch; rev, the change number they took. */
export const asReports = sqliteTable(
  'as_reports',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    rev: integer('rev').notNull(),
    kind: text('kind').$type<'quota' | 'balance'>().notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  },
  (table) => [index('as_reports_session').on(table.sessionId, table.rev)],
);

/** The commands the device ran, by their key, with their result: a command that comes again gets it again. */
export const asApplied = sqliteTable(
  'as_applied',
  {
    sessionId: text('session_id').notNull(),
    key: text('key').notNull(),
    result: text('result', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    at: text('at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.key] })],
);

/** A session's MCP credential, given by the server with its open (D20). Never pushed, never logged. */
export const asSecrets = sqliteTable('as_secrets', {
  sessionId: text('session_id').primaryKey(),
  credential: text('credential').notNull(),
  /** The Agent command line's credential (sessions.open cliCredential); null: the session has none. */
  cli: text('cli'),
});

/** The processes the local runner started and that have not reported their end (question 5). */
export const asRuns = sqliteTable('as_runs', {
  sessionId: text('session_id').primaryKey(),
  pid: integer('pid'),
  /** Claude was paused: the end it is given after a crash is halted, not lost. */
  halted: integer('halted', { mode: 'boolean' }).notNull().default(false),
});

/** The store's own values: store_id, and the sixth period's SERVER_META_KEYS. */
export const asMeta = sqliteTable('as_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/** The keys of as_meta that hold the configuration the last welcome gave (the sixth period; no migration writes them). */
export const SERVER_META_KEYS = ['server_url', 'idle_timeout_ms', 'auto_resume', 'step_detail_days'] as const;

/**
 * The triggers that keep as_sync, as_changes and as_outbox_uid (D12, D25). They only write those side tables,
 * never the table they fire on, so none sets another off. They avoid any conflict clause of their own: a
 * statement's OR IGNORE or OR REPLACE would override it inside the trigger. Only inserts and updates are watched:
 * the package deletes no session nor event the server still has, and an item only to insert it again under its
 * number in the same transaction (step-details.ts), which the trigger of the insert lists.
 *
 * Copied by hand into the device's migration (drizzle/): test/device-store.test.ts checks that an empty store
 * migrated with DEVICE_MIGRATIONS has exactly the tables, indexes and triggers the tests make. A migration
 * that rebuilds as_sessions, as_items or as_outbox drops their triggers with the old table: it creates them
 * again (packages/sessions/AGENTS.md).
 */
export const DEVICE_TRIGGERS: readonly string[] = [
  `CREATE TRIGGER as_sessions_sync AFTER INSERT ON as_sessions BEGIN
  INSERT INTO as_sync (session_id) SELECT NEW.id WHERE NOT EXISTS (SELECT 1 FROM as_sync WHERE session_id = NEW.id);
  UPDATE as_sync SET change_seq = change_seq + 1 WHERE session_id = NEW.id;
  DELETE FROM as_changes WHERE session_id = NEW.id AND item_id = 0;
  INSERT INTO as_changes (session_id, item_id, rev) SELECT NEW.id, 0, change_seq FROM as_sync WHERE session_id = NEW.id;
END`,
  `CREATE TRIGGER as_sessions_change AFTER UPDATE ON as_sessions BEGIN
  UPDATE as_sync SET change_seq = change_seq + 1 WHERE session_id = NEW.id;
  DELETE FROM as_changes WHERE session_id = NEW.id AND item_id = 0;
  INSERT INTO as_changes (session_id, item_id, rev) SELECT NEW.id, 0, change_seq FROM as_sync WHERE session_id = NEW.id;
END`,
  `CREATE TRIGGER as_items_insert_change AFTER INSERT ON as_items BEGIN
  UPDATE as_sync SET change_seq = change_seq + 1 WHERE session_id = NEW.session_id;
  DELETE FROM as_changes WHERE session_id = NEW.session_id AND item_id = NEW.id;
  INSERT INTO as_changes (session_id, item_id, rev) SELECT NEW.session_id, NEW.id, change_seq FROM as_sync WHERE session_id = NEW.session_id;
END`,
  `CREATE TRIGGER as_items_update_change AFTER UPDATE ON as_items BEGIN
  UPDATE as_sync SET change_seq = change_seq + 1 WHERE session_id = NEW.session_id;
  DELETE FROM as_changes WHERE session_id = NEW.session_id AND item_id = NEW.id;
  INSERT INTO as_changes (session_id, item_id, rev) SELECT NEW.session_id, NEW.id, change_seq FROM as_sync WHERE session_id = NEW.session_id;
END`,
  `CREATE TRIGGER as_outbox_uid_insert AFTER INSERT ON as_outbox BEGIN
  INSERT INTO as_outbox_uid (outbox_id, uid) VALUES (NEW.id, lower(hex(randomblob(16))));
END`,
];

/** The triggers' names, for the store's check after migrating (D22: a store missing one is unavailable). */
export const DEVICE_TRIGGER_NAMES: readonly string[] = DEVICE_TRIGGERS.map(
  (statement) => /^CREATE TRIGGER (\w+)/.exec(statement)![1]!,
);
