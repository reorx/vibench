import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEVICE_MIGRATIONS_TABLE } from '@vibench/sessions';
import type { Logger } from '../logger.ts';
import { openDatabaseReadOnly, openMigratedDatabase } from './client.ts';

// What the installed `vibench` does to a database, through the package's own Node (cli/db-tools.ts): the same
// SQLite as the Server's, never the system's sqlite3 or Bun's (kb/plans/2026-11-13-release-install/release-package.md, T5).

const MIGRATIONS_TABLE = '__drizzle_migrations';

/** A refusal with a code of its own, which the command line prints instead of the command's generic one. */
export class ToolError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface Snapshot {
  path: string;
  /** Rows of drizzle's migrations table in the copy. */
  migrations: number;
  bytes: number;
}

/**
 * A complete copy of a database, the open server's WAL included, into a new file <dir>/<file name>, 0600: the
 * source is checked before, the copy after. A copy that is not right is removed and the error thrown.
 */
export function snapshot(database: string, dir: string): Snapshot {
  requireFile(database);
  const target = join(dir, basename(database));
  if (existsSync(target)) throw new Error(`the snapshot exists already: ${target}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  checkIntegrity(database);
  const source = openDatabaseReadOnly(database);
  try {
    source.prepare('VACUUM INTO ?').run(target);
    chmodSync(target, 0o600);
    checkIntegrity(target);
    return { path: target, migrations: appliedMigrations(target), bytes: statSync(target).size };
  } catch (error) {
    rmSync(target, { force: true });
    throw error;
  } finally {
    source.close();
  }
}

/** PRAGMA integrity_check; throws with what it found unless that is `ok`. */
export function checkIntegrity(database: string): { ok: true; result: string[] } {
  requireFile(database);
  const client = openDatabaseReadOnly(database);
  try {
    const result = client.prepare('PRAGMA integrity_check').all().map((row) => String(row.integrity_check));
    if (result.length !== 1 || result[0] !== 'ok') throw new Error(`integrity_check of ${database}: ${result.slice(0, 20).join('; ')}`);
    return { ok: true, result };
  } finally {
    client.close();
  }
}

/** How many migrations the database has had: compared with build.json's `migrations` before an upgrade. */
export function appliedMigrations(database: string): number {
  requireFile(database);
  const client = openDatabaseReadOnly(database);
  try {
    return countMigrations(client);
  } finally {
    client.close();
  }
}

export interface DeviceMigrations {
  /** Compared with build.json's `deviceMigrations`; 0 when there is no store yet. */
  migrations: number;
  /** When the last one ran: whether an upgrade at a known time brought it. */
  lastAppliedAt: string | null;
}

/**
 * How many migrations a Dispatcher's device store (sessions.sqlite) has had. Reading it leaves its file's size and
 * time as they are, by which the Dispatcher knows that it closed the store cleanly.
 */
export function deviceMigrations(store: string): DeviceMigrations {
  if (!existsSync(store)) return { migrations: 0, lastAppliedAt: null };
  const client = openDatabaseReadOnly(store);
  try {
    if (!hasTable(client, DEVICE_MIGRATIONS_TABLE)) return { migrations: 0, lastAppliedAt: null };
    const row = client.prepare(`SELECT count(*) AS n, max(applied_at) AS at FROM ${DEVICE_MIGRATIONS_TABLE}`).get()!;
    return { migrations: Number(row.n), lastAppliedAt: (row.at as string | null) ?? null };
  } finally {
    client.close();
  }
}

/**
 * Ends the sessions of an Agent in a Dispatcher's device store, for a version that does not know the Agent: its
 * Dispatcher takes up what the store has as running when it starts, and fails there with every other session as well.
 * After an orderly stop there are none, and then the file stays as it is (see deviceMigrations). Only with the
 * Dispatcher stopped.
 */
export function endDeviceSessions(store: string, agent: string): { ended: number } {
  if (!existsSync(store) || !hasRunningSessions(store, agent)) return { ended: 0 };
  const client = new DatabaseSync(store);
  try {
    client.exec('BEGIN IMMEDIATE');
    client.prepare('DELETE FROM as_runs WHERE session_id IN (SELECT id FROM as_sessions WHERE agent = ?)').run(agent);
    const { changes } = client
      .prepare(
        "UPDATE as_sessions SET status = 'ended', end_reason = 'lost', ended_at = ?, turn_active = 0 WHERE agent = ? AND status <> 'ended'",
      )
      .run(new Date().toISOString(), agent);
    client.exec('COMMIT');
    return { ended: Number(changes) };
  } finally {
    client.close();
  }
}

function hasRunningSessions(store: string, agent: string): boolean {
  const client = openDatabaseReadOnly(store);
  try {
    if (!hasTable(client, 'as_sessions')) return false;
    return !!client.prepare("SELECT 1 FROM as_sessions WHERE agent = ? AND status <> 'ended'").get(agent);
  } finally {
    client.close();
  }
}

/** The folders of a device's Projects, also of those deleted, for `vibench rollback` (apps/cli admin/config-notation.ts). */
export function projectPaths(database: string, deviceId: string): { paths: string[] } {
  requireFile(database);
  const client = openDatabaseReadOnly(database);
  try {
    const rows = client.prepare('SELECT path FROM projects WHERE deviceId = ? ORDER BY path').all(deviceId);
    return { paths: rows.map((row) => String(row.path)) };
  } finally {
    client.close();
  }
}

export interface MigrateCheck {
  /** The migrations that ran, by name; empty when the folder has nothing new. */
  applied: string[];
  migrations: number;
  migrationsDir: string;
}

/**
 * Migrates a database the way the Server does at startup (openDatabase: foreign keys, row counts, all or nothing),
 * without the copy it makes before: it is meant for a throwaway copy of the real database, which it changes.
 * Throws the Server's error, which names the migration, the table and the reason.
 */
export function migrateCheck(database: string, migrationsDir: string, logger: Logger): MigrateCheck {
  requireFile(database);
  // Bun can keep a closed reader attached to an existing WAL until its statements are collected. Use the migration
  // connection alone so switching back to DELETE can get the exclusive lock and leave just the database file.
  const { client, applied } = openMigratedDatabase(database, { migrationsFolder: migrationsDir, backup: false, logger });
  try {
    const migrations = countMigrations(client);
    client.exec('PRAGMA journal_mode = DELETE');
    return { applied, migrations, migrationsDir };
  } finally {
    client.close();
  }
}

/**
 * Clears the token a device was given when it was adopted (kb/plans/2026-11-13-release-install/live-switch.md, S5), so the
 * shared secret connects as it again (allowDevice); nothing else of the row changes. The Server must not be running:
 * the caller holds its owner lock.
 */
export function clearDeviceToken(database: string, deviceId: string): { deviceId: string; changed: number } {
  requireFile(database);
  const client = new DatabaseSync(database);
  try {
    const row = client.prepare('SELECT tokenHash FROM devices WHERE id = ?').get(deviceId);
    if (!row) throw new ToolError('device_not_found', `no device ${deviceId} in ${database}`);
    if (row.tokenHash === null) throw new ToolError('no_token', `device ${deviceId} has no token to clear`);
    const { changes } = client
      .prepare('UPDATE devices SET tokenHash = NULL WHERE id = ? AND tokenHash IS NOT NULL')
      .run(deviceId);
    // Into the database file now: Bun's close() leaves it in the -wal once a statement was prepared. Not
    // journal_mode = DELETE as in migrateCheck: only the Server is locked out here, a read-only command may have the
    // file open, and the switch would then fail after the change is already committed.
    client.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return { deviceId, changed: Number(changes) };
  } finally {
    client.close();
  }
}

function countMigrations(client: DatabaseSync): number {
  return hasTable(client, MIGRATIONS_TABLE) ? Number(client.prepare(`SELECT count(*) AS n FROM ${MIGRATIONS_TABLE}`).get()?.n) : 0;
}

function hasTable(client: DatabaseSync, name: string): boolean {
  return !!client.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

/** Opening a path that is not there would make an empty database. */
function requireFile(database: string): void {
  if (!existsSync(database)) throw new Error(`no database at ${database}`);
}
