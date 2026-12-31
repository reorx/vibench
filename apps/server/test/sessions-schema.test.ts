import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/payload/sqlite';
import {
  asCommands,
  asDeviceStores,
  asReplicaItems,
  asReplicaMeta,
  asReplicaOutbox,
  asReplicaSessions,
  asReplicaSync,
} from '@vibench/sessions';
import * as coordinatorSchema from '@vibench/coordinator';
import { afterEach, describe, expect, it } from '@vibench/test-kit';
import { MIGRATIONS_DIR } from '../src/db/client.ts';

// K23: compare the complete server migration chain with both packages' schemas on an empty database. The
// sessions package's tables in the server are the proxy's (src/remote/schema.ts) since phase 5 step 11.
// Compare columns by name (type, null, default, primary key order), explicit indexes by name,
// SQLite's own indexes by their columns, and foreign keys.

/** VIBENCH_TEST_MIGRATIONS: a generated copy, to test a new migration before it goes into drizzle/. */
const ALL_MIGRATIONS = process.env.VIBENCH_TEST_MIGRATIONS ?? MIGRATIONS_DIR;
const PREFIXES = ['as_', 'crd_'];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Column {
  type: string;
  notNull: boolean;
  default: string | null;
  pk: number;
}
interface Index {
  columns: string[];
  unique: boolean;
  where: string | null;
}
interface Table {
  columns: Map<string, Column>;
  /** Explicit indexes by name, SQLite's own (sqlite_autoindex_…) by their sorted columns. */
  indexes: Map<string, Index>;
  foreignKeys: Set<string>;
}

type Row = Record<string, unknown>;

/** SQLite reports defaults as SQL, with the outer DEFAULT (...) already unwrapped. */
function normalDefault(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  // Fold bare keywords only. Quotes and case within text literals affect the stored value.
  return /^(true|false|null|current_(date|time|timestamp))$/i.test(text) ? text.toLowerCase() : text;
}

/** The WHERE of a partial index, from its CREATE statement. */
function whereOf(sql: unknown): string | null {
  const match = typeof sql === 'string' ? /\bwhere\b([\s\S]*)$/i.exec(sql) : null;
  return match ? match[1]!.replace(/\s+/g, ' ').trim().toLowerCase() : null;
}

export function readTables(db: DatabaseSync, prefixes = PREFIXES): Map<string, Table> {
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[])
    .map((row) => String(row.name))
    .filter((name) => prefixes.some((prefix) => name.startsWith(prefix)));
  const tables = new Map<string, Table>();
  for (const name of names) {
    const quoted = `"${name.replaceAll('"', '""')}"`;
    const columns = new Map<string, Column>();
    for (const row of db.prepare(`PRAGMA table_xinfo(${quoted})`).all() as Row[])
      columns.set(String(row.name), {
        type: String(row.type).toLowerCase(),
        notNull: row.notnull === 1,
        default: normalDefault(row.dflt_value),
        pk: Number(row.pk),
      });
    const indexes = new Map<string, Index>();
    for (const row of db.prepare(`PRAGMA index_list(${quoted})`).all() as Row[]) {
      const indexName = String(row.name);
      const columnsOf = (db.prepare(`PRAGMA index_info("${indexName.replaceAll('"', '""')}")`).all() as Row[])
        .sort((a, b) => Number(a.seqno) - Number(b.seqno))
        .map((column) => String(column.name));
      const sql = (
        db.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?').get('index', indexName) as
          | Row
          | undefined
      )?.sql;
      const auto = indexName.startsWith('sqlite_autoindex_');
      indexes.set(auto ? `(auto ${[...columnsOf].sort().join(', ')})` : indexName, {
        columns: auto ? [...columnsOf].sort() : columnsOf,
        unique: row.unique === 1,
        where: whereOf(sql),
      });
    }
    const groups = new Map<number, Row[]>();
    for (const row of db.prepare(`PRAGMA foreign_key_list(${quoted})`).all() as Row[])
      groups.set(Number(row.id), [...(groups.get(Number(row.id)) ?? []), row]);
    const foreignKeys = new Set(
      [...groups.values()].map((rows) => {
        const sorted = rows.sort((a, b) => Number(a.seq) - Number(b.seq));
        const pairs = sorted.map((row) => `${String(row.from)}→${String(row.to)}`).join(', ');
        return `(${pairs}) → ${String(sorted[0]!.table)} on delete ${String(sorted[0]!.on_delete).toLowerCase()} on update ${String(sorted[0]!.on_update).toLowerCase()}`;
      }),
    );
    tables.set(name, { columns, indexes, foreignKeys });
  }
  return tables;
}

/** What differs between what the migrations built (left) and what the schema builds (right), as "table: item: …". */
export function schemaDiff(migrated: Map<string, Table>, defined: Map<string, Table>): string[] {
  const out: string[] = [];
  for (const name of new Set([...migrated.keys(), ...defined.keys()])) {
    const left = migrated.get(name);
    const right = defined.get(name);
    if (!left || !right) {
      out.push(`${name}: only ${left ? 'the migrations' : 'the schema'} have this table`);
      continue;
    }
    for (const column of new Set([...left.columns.keys(), ...right.columns.keys()])) {
      const a = left.columns.get(column);
      const b = right.columns.get(column);
      if (!a || !b) out.push(`${name}: column ${column}: only in ${a ? 'the migrations' : 'the schema'}`);
      else
        for (const key of ['type', 'notNull', 'default', 'pk'] as const)
          if (a[key] !== b[key]) out.push(`${name}: column ${column}: ${key} ${String(a[key])} ≠ ${String(b[key])}`);
    }
    for (const index of new Set([...left.indexes.keys(), ...right.indexes.keys()])) {
      const a = left.indexes.get(index);
      const b = right.indexes.get(index);
      if (!a || !b) out.push(`${name}: index ${index}: only in ${a ? 'the migrations' : 'the schema'}`);
      else {
        if (a.columns.join(', ') !== b.columns.join(', '))
          out.push(`${name}: index ${index}: columns (${a.columns.join(', ')}) ≠ (${b.columns.join(', ')})`);
        if (a.unique !== b.unique) out.push(`${name}: index ${index}: unique ${a.unique} ≠ ${b.unique}`);
        if (a.where !== b.where) out.push(`${name}: index ${index}: where ${a.where} ≠ ${b.where}`);
      }
    }
    for (const key of left.foreignKeys)
      if (!right.foreignKeys.has(key)) out.push(`${name}: foreign key ${key}: only in the migrations`);
    for (const key of right.foreignKeys)
      if (!left.foreignKeys.has(key)) out.push(`${name}: foreign key ${key}: only in the schema`);
  }
  return out;
}

function databaseOf(statements: string[]): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const statement of statements) db.exec(statement);
  return db;
}

describe('the sessions and Coordinator packages’ tables (K23)', () => {
  it('the server’s migrations build what both packages’ schemas define', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vibench-k23-'));
    dirs.push(dir);
    using client = new DatabaseSync(join(dir, 'migrated.sqlite'));
    migrate(drizzle({ client }), { migrationsFolder: ALL_MIGRATIONS });
    using defined = databaseOf(
      await generateMigration(
        await generateDrizzleJson({}),
        await generateDrizzleJson({
          asReplicaSessions,
          asReplicaItems,
          asReplicaMeta,
          asReplicaSync,
          asReplicaOutbox,
          asCommands,
          asDeviceStores,
          ...coordinatorSchema,
        }),
      ),
    );
    const migrated = readTables(client);
    expect(schemaDiff(migrated, readTables(defined))).toEqual([]);
    expect([...migrated.keys()].sort()).toEqual([
      'as_commands',
      'as_device_stores',
      'as_replica_items',
      'as_replica_meta',
      'as_replica_outbox',
      'as_replica_sessions',
      'as_replica_sync',
      'crd_artifact_files',
      'crd_artifacts',
      'crd_assignments',
      'crd_attachments',
      'crd_batch_attempts',
      'crd_batches',
      'crd_coordinators',
      'crd_decisions',
      'crd_deputy_preferences',
      'crd_deputy_prompts',
      'crd_entries',
      'crd_flags',
      'crd_notices',
      'crd_questions',
      'crd_read_marks',
      'crd_reminders',
      'crd_reply_files',
      'crd_reviews',
      'crd_router_sessions',
      'crd_settings',
      'crd_task_notes',
      'crd_tasks',
      'crd_worker_sessions',
      'crd_workers',
      'crd_worktree_uses',
      'crd_worktrees',
    ]);
    expect(migrated.get('crd_workers')?.columns.get('tasks_after')).toMatchObject({
      type: 'integer',
      notNull: false,
      default: null,
    });
    expect(migrated.get('crd_batches')?.columns.get('through_entry')).toMatchObject({ type: 'integer', notNull: true });
  });

  // The check itself: it must not see a difference where there is none, and must name the one there is.
  const TABLES = [
    'CREATE TABLE as_parent (id text PRIMARY KEY)',
    `CREATE TABLE as_child (
      id integer PRIMARY KEY AUTOINCREMENT, parent_id text NOT NULL REFERENCES as_parent(id) ON DELETE cascade,
      ord integer DEFAULT 0 NOT NULL, kind text DEFAULT 'a' NOT NULL, ready integer DEFAULT false NOT NULL,
      UNIQUE (parent_id, ord)
    )`,
    'CREATE INDEX as_child_kind ON as_child (kind, ord) WHERE kind IS NOT NULL',
    'CREATE TABLE other_table (x text)',
  ];

  it('sees nothing between the same tables made in another order and spelling', () => {
    const reordered = [
      'CREATE TABLE other_table (y integer)',
      `CREATE TABLE as_child (
        kind TEXT NOT NULL DEFAULT ('a'), ord INTEGER NOT NULL DEFAULT (0), id INTEGER PRIMARY KEY AUTOINCREMENT,
        parent_id TEXT NOT NULL REFERENCES as_parent(id) ON DELETE CASCADE, ready INTEGER NOT NULL DEFAULT (FALSE),
        UNIQUE (ord, parent_id)
      )`,
      'CREATE INDEX as_child_kind ON as_child (kind, ord) WHERE kind IS NOT NULL',
      'CREATE TABLE as_parent (id TEXT PRIMARY KEY)',
    ];
    expect(schemaDiff(readTables(databaseOf(TABLES)), readTables(databaseOf(reordered)))).toEqual([]);
  });

  it('distinguishes boolean defaults from quoted text and preserves the case of text defaults', () => {
    const defaults = [
      'CREATE TABLE crd_batch_attempts (saw_turn_end integer DEFAULT false NOT NULL)',
      "CREATE TABLE as_sessions (dead integer DEFAULT false NOT NULL, start_kind text DEFAULT 'first' NOT NULL)",
    ];
    using defined = databaseOf(defaults);
    using changed = databaseOf(
      defaults.map((sql) => sql.replace('DEFAULT false', "DEFAULT 'false'").replace("'first'", "'FIRST'")),
    );
    expect(schemaDiff(readTables(changed), readTables(defined))).toEqual([
      "crd_batch_attempts: column saw_turn_end: default 'false' ≠ false",
      "as_sessions: column dead: default 'false' ≠ false",
      "as_sessions: column start_kind: default 'FIRST' ≠ 'first'",
    ]);
  });

  it('names the table and the item that differ: a column left out of a composite unique, a foreign key’s action', () => {
    const narrower = TABLES.map((sql) => sql.replace('UNIQUE (parent_id, ord)', 'UNIQUE (parent_id)'));
    expect(schemaDiff(readTables(databaseOf(TABLES)), readTables(databaseOf(narrower)))).toEqual([
      'as_child: index (auto ord, parent_id): only in the migrations',
      'as_child: index (auto parent_id): only in the schema',
    ]);
    const setNull = TABLES.map((sql) => sql.replace('ON DELETE cascade', 'ON DELETE set null'));
    expect(schemaDiff(readTables(databaseOf(TABLES)), readTables(databaseOf(setNull)))).toEqual([
      'as_child: foreign key (parent_id→id) → as_parent on delete cascade on update no action: only in the migrations',
      'as_child: foreign key (parent_id→id) → as_parent on delete set null on update no action: only in the schema',
    ]);
  });
});
