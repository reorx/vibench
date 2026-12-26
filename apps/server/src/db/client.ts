import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { type MigrationMeta, readMigrationFiles } from 'drizzle-orm/migrator';
import { getMigrationsToRun } from 'drizzle-orm/migrator.utils';
import { type Logger, consoleLogger } from '../logger.ts';
import { reuseStatements } from './statements.ts';

/** The migrations of this checkout: apps/server/drizzle. */
export const MIGRATIONS_DIR = join(import.meta.dirname, '..', '..', 'drizzle');

/**
 * Where the migrations are: under VIBENCH_RESOURCE_DIR when it is set (the installed package sets it to
 * current/server; in a bundle import.meta.dirname is no longer src/db), this checkout's otherwise.
 */
export function migrationsDir(env: Record<string, string | undefined> = process.env): string {
  return env.VIBENCH_RESOURCE_DIR ? join(env.VIBENCH_RESOURCE_DIR, 'drizzle') : MIGRATIONS_DIR;
}

/** drizzle's record of the migrations that have been applied. Its layout is drizzle's. */
const MIGRATIONS_TABLE = '__drizzle_migrations';

export type Db = ReturnType<typeof openDatabase>;
/** A transaction handle, or the database itself. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0] | Db;

export interface OpenOptions {
  /** Tests use migrations of their own. Default: migrationsDir(). */
  migrationsFolder?: string;
  /**
   * Whether a file database is copied next to itself before pending migrations run (default true). Only a start
   * during an upgrade, which has just taken and checked its own snapshot, turns it off (VIBENCH_MIGRATION_BACKUP=off),
   * and db-tools' migrate-check, which migrates a throwaway copy.
   */
  backup?: boolean;
  logger?: Logger;
  now?: () => Date;
}

/**
 * A read-only connection to a database, also to one in WAL mode whose -wal is not there: Bun's node:sqlite (macOS's
 * SQLite) cannot open that read-only ("unable to open database file"), and it is how Node leaves a database it
 * closed (server-on-bun M15). For such a file a read-write connection reads from it first, which makes the -wal and
 * -shm, and stays open until the read-only one is: it writes nothing, and closed while the other is open it neither
 * checkpoints nor removes them. They are left beside the database, as a running Server has them. Only a file that
 * is there is opened read-write: a missing one is the read-only open's error, as before.
 * The connection waits 5 seconds for a lock another process holds for a moment, as when it closes the database. It
 * has read the file once: one that cannot be read throws here, and its connection is closed.
 */
export function openDatabaseReadOnly(path: string): DatabaseSync {
  const opener = !existsSync(`${path}-wal`) && inWalMode(path) ? new DatabaseSync(path) : undefined;
  try {
    opener?.exec('PRAGMA busy_timeout = 5000; PRAGMA schema_version');
    return readOnlyConnection(path);
  } finally {
    opener?.close();
  }
}

/** Read once: SQLite opens the file on first use, and until the read-only connection has read, the opener is the only one. */
function readOnlyConnection(path: string): DatabaseSync {
  const client = new DatabaseSync(path, { readOnly: true });
  try {
    client.exec('PRAGMA busy_timeout = 5000; PRAGMA schema_version');
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

/** Bytes 18 and 19 of the header (the file format's write and read versions) are 2 in WAL mode. */
function inWalMode(path: string): boolean {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return false;
  const header = Buffer.alloc(20);
  const fd = openSync(path, 'r');
  try {
    return readSync(fd, header, 0, 20, 0) === 20 && header[18] === 2 && header[19] === 2;
  } finally {
    closeSync(fd);
  }
}

/** Opens the database and brings its tables up to date, see migrateSafely. */
export function openDatabase(path: string, options: OpenOptions = {}) {
  const { client } = openMigratedDatabase(path, options);
  const db = drizzle({ client: reuseStatements(client) as DatabaseSync });
  // $client is the connection itself, for the statements that do not go through drizzle.
  return Object.assign(db, { $client: client });
}

/** Opens and migrates on one connection, also returning the names for db-tools' rehearsal. */
export function openMigratedDatabase(path: string, options: OpenOptions = {}): { client: DatabaseSync; applied: string[] } {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const client = new DatabaseSync(path);
  const logger = options.logger ?? consoleLogger;
  try {
    // The timeout first: switching a database that is not in WAL mode fails at once while another process reads it.
    client.exec('PRAGMA busy_timeout = 5000');
    client.exec('PRAGMA journal_mode = WAL');
    // Every commit reaches the disk. Node's default already; Bun's in WAL mode is NORMAL, which can lose the last
    // transactions when the Mac loses power.
    client.exec('PRAGMA synchronous = FULL');
    // Other I/O can evict macOS's file cache. 128 MiB keeps the reads of a dozen open Coordinators
    // and the regular checks in SQLite itself (64 MiB thrashed). Allocated as needed.
    client.exec('PRAGMA cache_size = -131072');
    const applied = migrateSafely(client, path, {
      migrationsFolder: options.migrationsFolder ?? migrationsDir(),
      backup: options.backup ?? true,
      logger,
      now: options.now ?? (() => new Date()),
    });
    client.exec('PRAGMA foreign_keys = ON');
    if (path !== ':memory:') {
      try {
        vacuumIfMostlyFree(client, logger);
      } catch (error) {
        // VACUUM swaps in the rebuilt database only when done. It needs as much free disk as the database uses.
        logger.warn('could not vacuum the database', { error: String(error) });
      }
    }
    return { client, applied };
  } catch (error) {
    client.close();
    throw error;
  }
}

/**
 * Gives the space of deleted rows back when more than a quarter of the file is free pages: a table dropped by a
 * migration leaves its pages behind (B9's session_events, issue-on-sessions.md 问题 4). The database is held for
 * the whole of it; measured on a copy of live, 1 s for 893 MB to 179 MB (B8a).
 */
function vacuumIfMostlyFree(client: DatabaseSync, logger: Logger): void {
  const pages = Number(client.prepare('PRAGMA page_count').get()?.page_count);
  const free = Number(client.prepare('PRAGMA freelist_count').get()?.freelist_count);
  if (!(free * 4 > pages)) return;
  const pageSize = Number(client.prepare('PRAGMA page_size').get()?.page_size);
  const started = Date.now();
  client.exec('VACUUM');
  const after = Number(client.prepare('PRAGMA page_count').get()?.page_count);
  logger.info('database vacuumed', { beforeBytes: pages * pageSize, afterBytes: after * pageSize, ms: Date.now() - started });
}

/**
 * Applies the pending migrations so that no row can get lost, and so that anything that went wrong
 * can be undone. The database holds sessions that are half way through, the user's work.
 *
 * 1. A file database is copied with VACUUM INTO before anything changes: a complete snapshot,
 *    including what is still in the WAL. Migrating starts only once the copy is known to be good,
 *    and the copy is never deleted. The log names it. Unless the caller has a snapshot of its own (backup: false).
 * 2. Foreign keys are off. SQLite cannot drop a constraint, so a migration rebuilds the table, and
 *    with foreign keys on DROP TABLE first deletes the rows of every table that references it with
 *    ON DELETE CASCADE. The switch has to happen outside a transaction, where drizzle runs them.
 * 3. All pending migrations run in one transaction, which commits only when PRAGMA
 *    foreign_key_check finds nothing and no table has fewer rows than before. Otherwise it is rolled
 *    back: the database is as it was, and every later start refuses in the same way, instead of
 *    running on a database whose migration went wrong. A migration that is meant to delete rows
 *    names the tables in a statement, `-- vibench:removes-rows logins, passkeys`; only those may shrink.
 *
 * What is pending is decided the way drizzle's migrate does it, and applying one is recorded in
 * drizzle's table the way it does, so drizzle-kit and drizzle's migrate keep working with it.
 */
function migrateSafely(
  client: DatabaseSync,
  path: string,
  options: { migrationsFolder: string; backup: boolean; logger: Logger; now: () => Date },
): string[] {
  const pending = pendingMigrations(client, readMigrationFiles({ migrationsFolder: options.migrationsFolder }));
  const [first] = pending;
  if (!first) return [];
  const migrations = pending.map(name);

  const before = countRows(client);
  const backup =
    path === ':memory:' || !options.backup ? undefined : backUp(client, path, first.name, before, options.now());
  if (backup) options.logger.info('database backed up before migrating', { backup, migrations });
  else if (path !== ':memory:') options.logger.info('migrating without a backup of its own', { migrations });

  client.exec('PRAGMA foreign_keys = OFF');
  if (client.prepare('PRAGMA foreign_keys').get()?.foreign_keys !== 0) {
    throw new Error(`could not turn foreign keys off, nothing was migrated${backupHint(backup)}`);
  }
  client.exec('BEGIN IMMEDIATE');
  try {
    for (const migration of pending) {
      const changed = apply(client, migration, options.now());
      if (Object.keys(changed).length && path !== ':memory:')
        options.logger.info('migration changed rows', { migration: migration.name, changed });
    }
    checkNothingLost(client, before, new Set(pending.flatMap(removesRows)));
    client.exec('COMMIT');
  } catch (error) {
    client.exec('ROLLBACK');
    throw new Error(`migrating failed and was rolled back (${migrations.join(', ')}): ${String(error)}${backupHint(backup)}`, {
      cause: error,
    });
  }
  if (path !== ':memory:') options.logger.info('database migrated', { migrations });
  return migrations;
}

/** The migrations in the folder that the database has not had, by the rule of drizzle's migrate. */
function pendingMigrations(client: DatabaseSync, migrations: MigrationMeta[]): MigrationMeta[] {
  if (!tableExists(client, MIGRATIONS_TABLE)) {
    client.exec(
      `CREATE TABLE ${MIGRATIONS_TABLE} (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT)`,
    );
    return migrations;
  }
  const columns = client
    .prepare('SELECT name FROM pragma_table_info(?)')
    .all(MIGRATIONS_TABLE)
    .map((row) => row.name);
  // An older layout, from before drizzle kept names. Upgrading it is drizzle's business; this
  // database has never had one.
  if (!columns.includes('name')) throw new Error(`${MIGRATIONS_TABLE} has a layout this server does not know`);
  const applied = client.prepare(`SELECT id, hash, created_at, name FROM ${MIGRATIONS_TABLE}`).all() as Array<{
    id: number;
    hash: string;
    created_at: string;
    name: string | null;
  }>;
  return getMigrationsToRun({ localMigrations: migrations, dbMigrations: applied });
}

/**
 * Runs one migration and records it, statement by statement like drizzle's migrate. Returns how many rows each
 * statement that names itself `-- vibench:logs <label>` changed.
 */
function apply(client: DatabaseSync, migration: MigrationMeta, now: Date): Record<string, number> {
  const changed: Record<string, number> = {};
  for (const statement of migration.sql) {
    const { changes } = client.prepare(statement).run();
    const label = /^--\s*vibench:logs\s+(\S+)/m.exec(statement)?.[1];
    if (label) changed[label] = Number(changes);
  }
  client
    .prepare(`INSERT INTO ${MIGRATIONS_TABLE} ("hash", "created_at", "name", "applied_at") VALUES (?, ?, ?, ?)`)
    .run(migration.hash, migration.folderMillis, migration.name, now.toISOString());
  return changed;
}

/**
 * Copies the database next to it before a migration, and checks the copy. Returns its path. Throws
 * when there is no good copy, so that nothing is migrated.
 */
function backUp(client: DatabaseSync, path: string, migration: string, rows: RowCounts, now: Date): string {
  const backup = `${resolve(path)}.bak-${compactTime(now)}-before-${migration}`;
  try {
    client.prepare('VACUUM INTO ?').run(backup);
    checkBackup(backup, rows);
  } catch (error) {
    throw new Error(`database backup failed, nothing was migrated: ${backup}: ${String(error)}`);
  }
  return backup;
}

function checkBackup(backup: string, rows: RowCounts): void {
  const copy = openDatabaseReadOnly(backup);
  try {
    const integrity = copy.prepare('PRAGMA integrity_check').get()?.integrity_check;
    if (integrity !== 'ok') throw new Error(`integrity_check says ${String(integrity)}`);
    const copied = countRows(copy);
    for (const [table, count] of rows) {
      if (copied.get(table) !== count) throw new Error(`${table} has ${copied.get(table)} rows instead of ${count}`);
    }
  } finally {
    copy.close();
  }
}

/** The tables a migration declares it removes rows from. */
function removesRows(migration: MigrationMeta): string[] {
  return migration.sql.flatMap((statement) =>
    [...statement.matchAll(/^--\s*vibench:removes-rows\s+(.+)$/gm)].flatMap((match) => match[1]!.split(/[\s,]+/).filter(Boolean)),
  );
}

/** Still inside the transaction of the migrations: throwing rolls them back. */
function checkNothingLost(client: DatabaseSync, before: RowCounts, removable: Set<string>): void {
  const broken = client.prepare('PRAGMA foreign_key_check').all();
  if (broken.length > 0) {
    const tables = [...new Set(broken.map((row) => `${row.table} → ${row.parent}`))].join(', ');
    throw new Error(`${broken.length} rows break a foreign key (${tables})`);
  }
  const after = countRows(client);
  const lost = [...before].filter(([table, count]) => !removable.has(table) && (after.get(table) ?? 0) < count);
  if (lost.length > 0) {
    throw new Error(
      `rows would be lost: ${lost.map(([table, count]) => `${table} had ${count}, now ${after.get(table) ?? 0}`).join('; ')}`,
    );
  }
}

function backupHint(backup: string | undefined): string {
  return backup ? `. The database as it was before: ${backup}` : '';
}

type RowCounts = Map<string, number>;

/** Number of rows of every table, drizzle's own and SQLite's left out. */
function countRows(client: DatabaseSync): RowCounts {
  const tables = client
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '${MIGRATIONS_TABLE}'`,
    )
    .all()
    .map((row) => String(row.name));
  return new Map(
    tables.map((table) => [table, Number(client.prepare(`SELECT count(*) AS n FROM "${table}"`).get()?.n)]),
  );
}

function tableExists(client: DatabaseSync, table: string): boolean {
  return client.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
}

/** 2026-09-30T03:30:05.123Z → 20260930T033005Z, for file names. */
export function compactTime(date: Date): string {
  return `${date.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
}

function name(migration: MigrationMeta): string {
  return migration.name;
}
