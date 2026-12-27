// The device store (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md「数据变动」, question 7, D22): the
// database of the sessions this dispatcher runs itself, <state_dir>/sessions.sqlite. bun:sqlite, WAL,
// synchronous FULL, mode 0600 for the store, its backups and a corrupt one moved aside: they hold the sessions'
// MCP credentials and native events.
//
// Opening never throws. A store that cannot be used leaves the dispatcher running without its sessions (the
// Issue sessions still run here): the hello says why. A corrupt one is moved aside and a new one made.
//
// quick_check reads the whole file, seconds once it is large, and nothing else runs meanwhile. It looks for what an
// abnormal end left behind, so a clean close leaves a mark (<store>.clean) by which the next open goes without it
// (kb/plans/2026-12-22-agent-speed.md「戊」).
import { Database, SQLiteError } from 'bun:sqlite';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  renameSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { totalmem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import {
  DEVICE_MIGRATIONS,
  DEVICE_MIGRATIONS_TABLE,
  DEVICE_TRIGGER_NAMES,
  markBoot,
  type DeviceMigration,
  type SessionsDb,
} from '@vibench/sessions';
import type { Startup } from './performance.ts';
import type { Logger } from './log.ts';

/** The store's file name in state_dir. */
export const DEVICE_STORE_FILE = 'sessions.sqlite';

export interface OpenStore {
  db: SessionsDb;
  client: Database;
  /** 'failed': the store gave an error while it ran. It is closed without the clean mark, so the next open checks it. */
  close(how?: 'failed'): void;
}

export type DeviceStore =
  | ({ state: 'ready' } & OpenStore)
  | { state: 'unavailable'; reason: string };

export interface DeviceStoreOptions {
  startup?: Startup;
  log: Logger;
  now?: () => Date;
  /** Tests: other migrations, other triggers to check. */
  migrations?: readonly DeviceMigration[];
  triggers?: readonly string[];
  availableBytes?: (path: string) => number;
  unlink?: (path: string) => void;
  clone?: (source: string, target: string, flags: number) => void;
}

// Closing is close(true) throughout: bun:sqlite's close() leaves the connection open (the WAL not checkpointed, the
// files held) while a prepare()d statement is not finalized, and a corrupt store is renamed right after it.

/** Not a store to run sessions on; the message is the hello's reason. */
class Unavailable extends Error {}

/** A corrupt store: moved aside, a new one made. */
class Corrupt extends Error {}

/**
 * Opens the store at path: makes it, migrates it (after a backup when it had migrations before), checks the
 * triggers the replica depends on (D12), then sets the boot mark (markBoot, D25) before anything else writes.
 */
export function openDeviceStore(path: string, options: DeviceStoreOptions): DeviceStore {
  const now = options.now ?? (() => new Date());
  try {
    const store = open(path, options, now);
    // Only after open (including markBoot) succeeds. A corrupt store's replacement
    // deliberately leaves all recovery files alone on this boot.
    pruneBackups(path, options);
    if (compactStore(store.client, path, options)) return { state: 'ready', ...store };
    return { state: 'ready', ...store, close: () => store.close('failed') };
  } catch (error) {
    if (!(error instanceof Corrupt)) return unavailable(path, error, options.log);
    options.log.error('the device store is corrupt; moving it aside and making a new one', {
      path,
      problem: error.message,
    });
    try {
      moveAside(path, now(), options.log);
      return { state: 'ready', ...open(path, options, now) };
    } catch (again) {
      return unavailable(path, again, options.log);
    }
  }
}

function unavailable(path: string, error: unknown, log: Logger): DeviceStore {
  const reason = error instanceof Unavailable ? error.message : `cannot open the store: ${messageOf(error)}`;
  log.error('the device store cannot be used; running without the sessions of this device', { path, reason });
  return { state: 'unavailable', reason: reason.slice(0, 500) };
}

function open(path: string, options: DeviceStoreOptions, now: () => Date): OpenStore {
  const start = performance.now();
  mkdirSync(dirname(path), { recursive: true });
  // Before anything touches the store: whatever happens from here on, the mark is not there for the next open.
  const why = takeCleanMark(path, options);
  if (!existsSync(path)) closeSync(openSync(path, 'wx', 0o600));
  for (const file of storeFiles(path)) if (existsSync(file)) chmodSync(file, 0o600);
  let client: Database;
  try {
    client = new Database(path, { create: false, readwrite: true });
  } catch (error) {
    throw isCorrupt(error) ? new Corrupt(messageOf(error)) : error;
  }
  try {
    let readMs: number | undefined;
    const readOnce = () => {
      if (readMs !== undefined) return;
      options.startup?.step('read');
      readMs = readThrough(path);
      options.startup?.step('open', readMs);
    };
    let checkMs: number | undefined;
    if (why) {
      options.log.info('checking the whole device store', { path, bytes: statSync(path).size, why });
      readOnce();
      options.startup?.step('check');
      const from = performance.now();
      check(client);
      checkMs = Math.round(performance.now() - from);
      options.startup?.step('open', checkMs);
    }
    client.exec('PRAGMA journal_mode = WAL');
    client.exec('PRAGMA synchronous = FULL');
    client.exec('PRAGMA busy_timeout = 5000');
    for (const file of storeFiles(path)) if (existsSync(file)) chmodSync(file, 0o600);
    migrate(client, path, options, now(), readOnce);
    const missing = missingTriggers(client, options.triggers ?? DEVICE_TRIGGER_NAMES);
    if (missing.length) throw new Unavailable(`triggers_missing: ${missing.join(', ')}`);
    const db = drizzle({ client }) as unknown as SessionsDb;
    markBoot(db);
    options.log.info('device store opened', {
      path,
      checked: why !== undefined,
      ...(checkMs !== undefined && { checkMs }),
      ms: Math.round(performance.now() - start),
      readMs: readMs ?? 0,
    });
    return {
      db,
      client,
      close: (how) => {
        client.close(true);
        if (how !== 'failed') markClean(path, options.log);
      },
    };
  } catch (error) {
    client.close(true);
    if (isCorrupt(error)) throw new Corrupt(messageOf(error));
    throw error;
  }
}

const cleanMark = (path: string) => `${path}.clean`;

/** The store's file as it is: a write to it changes the time, if not the size. */
function fingerprint(path: string): string {
  const { size, mtimeNs } = statSync(path, { bigint: true });
  return JSON.stringify({ size: String(size), mtimeNs: String(mtimeNs) });
}

/** Whether the -wal holds anything. macOS's SQLite leaves it on a clean close, emptied; others remove it. */
function walLeft(path: string): boolean {
  return (statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0;
}

/** Takes the mark of the last clean close away: why the store has to be checked, or undefined when it need not be. */
function takeCleanMark(path: string, options: DeviceStoreOptions): string | undefined {
  const mark = cleanMark(path);
  try {
    if (!existsSync(path)) return 'new';
    if (!existsSync(mark)) return 'not closed cleanly';
    const kept = readFileSync(mark, 'utf8');
    (options.unlink ?? unlinkSync)(mark);
    if (walLeft(path)) return 'a -wal is left';
    return kept === fingerprint(path) ? undefined : 'the file is not as it was closed';
  } catch (error) {
    return `the clean mark cannot be used: ${messageOf(error)}`;
  }
}

/** After the close. A mark that cannot be written only costs the next open its check. */
function markClean(path: string, log: Logger): void {
  try {
    // Another connection (a reader) was open: the last writes are not in the file.
    if (walLeft(path)) return log.info('the device store was closed with a -wal left; the next start checks it', { path });
    const mark = cleanMark(path);
    writeFileSync(`${mark}.tmp`, fingerprint(path), { mode: 0o600 });
    renameSync(`${mark}.tmp`, mark);
  } catch (error) {
    log.warn('could not mark the device store as closed cleanly; the next start checks it', {
      path,
      problem: messageOf(error),
    });
  }
}

/** quick_check, on a store that is not touched otherwise before it passes (no journal_mode on a corrupt one). */
function check(client: Database): void {
  const rows = client.query('PRAGMA quick_check').all() as { quick_check: string }[];
  const problems = rows.map((row) => row.quick_check).filter((line) => line !== 'ok');
  if (problems.length) throw new Corrupt(`quick_check: ${problems.join('; ').slice(0, 500)}`);
}

// Both quick_check and building indexes jump around the whole store. Let the OS cache its pages
// in disk order first, but only if the file is small enough to stay in memory.
function readThrough(path: string): number {
  const bytes = statSync(path).size;
  if (!bytes || bytes > totalmem() / 2) return 0;
  const start = performance.now();
  const fd = openSync(path, 'r');
  try {
    const chunk = Buffer.allocUnsafe(8 * 1024 * 1024);
    while (readSync(fd, chunk, 0, chunk.length, null) > 0) {
      // Reuse the same buffer throughout.
    }
  } finally {
    closeSync(fd);
  }
  return Math.round(performance.now() - start);
}

function migrate(client: Database, path: string, options: DeviceStoreOptions, at: Date, readOnce: () => void): void {
  const known = options.migrations ?? DEVICE_MIGRATIONS;
  client.exec(`CREATE TABLE IF NOT EXISTS ${DEVICE_MIGRATIONS_TABLE} (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`);
  const applied = (client.query(`SELECT name FROM ${DEVICE_MIGRATIONS_TABLE}`).all() as { name: string }[]).map(
    (row) => row.name,
  );
  const names = new Set(known.map((migration) => migration.name));
  const unknown = applied.filter((name) => !names.has(name));
  // A program older than the store (rolled back): it does not know what the store has, and leaves it alone.
  if (unknown.length)
    throw new Unavailable(`store_ahead: the store has migrations this dispatcher does not know: ${unknown.join(', ')}`);
  const pending = known.filter((migration) => !applied.includes(migration.name));
  const [first] = pending;
  if (!first) return;
  if (applied.length) {
    options.startup?.step('backup');
    backUp(client, path, first.name, at, options);
    options.startup?.step('open');
    readOnce();
  }
  options.startup?.step('migrate');
  client.exec('BEGIN IMMEDIATE');
  try {
    for (const migration of pending) {
      for (const statement of migration.statements) client.exec(statement);
      client
        .query(`INSERT INTO ${DEVICE_MIGRATIONS_TABLE} (name, applied_at) VALUES (?, ?)`)
        .run(migration.name, at.toISOString());
    }
    client.exec('COMMIT');
  } catch (error) {
    // SQLite may have ended the transaction itself (a full disk, an I/O error): ROLLBACK would then throw in place of the error.
    if (client.inTransaction) client.exec('ROLLBACK');
    if (isCorrupt(error)) throw error;
    throw new Unavailable(
      `migration_failed: ${pending.map((migration) => migration.name).join(', ')}: ${messageOf(error)}`,
    );
  }
  options.startup?.step('open');
  options.log.info('device store migrated', { path, migrations: pending.map((migration) => migration.name) });
}

/** Keep the latest successful open's most recent migration backup. */
function backUp(client: Database, path: string, migration: string, at: Date, options: DeviceStoreOptions): void {
  const backup = `${path}.bak-${compactTime(at)}-before-${migration}`;
  let cloned = false;
  try {
    if (storeFiles(backup).some(existsSync)) throw new Error('backup already exists');
    // Only the Dispatcher writes this store. A reader may prevent the last WAL frames from
    // reaching the main file, in which case SQLite must make the snapshot itself.
    const checkpoint = client.query('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number };
    if (checkpoint.busy === 0) {
      try {
        (options.clone ?? copyFileSync)(path, backup, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL);
        cloned = true;
      } catch {
        // Not every filesystem supports cloning. Fall back to the original backup below.
      }
    }
    if (cloned) {
      // The backup must open read-only without its own WAL or shared memory file.
      const copy = new Database(backup, { readwrite: true, create: false });
      try {
        const mode = copy.query('PRAGMA journal_mode = DELETE').get() as { journal_mode: string };
        if (mode.journal_mode !== 'delete') throw new Error('cannot make a standalone backup');
      } finally {
        copy.close(true);
      }
      rmSync(`${backup}-shm`, { force: true });
    } else {
      client.query('VACUUM INTO ?').run(backup);
    }
    chmodSync(backup, 0o600);
  } catch (error) {
    throw new Unavailable(`backup_failed: ${backup}: ${messageOf(error)}`);
  }
  options.log.info('device store backed up before migrating', { backup, cloned });
}

function pruneBackups(path: string, options: DeviceStoreOptions): void {
  const dir = dirname(path);
  const prefix = `${basename(path)}.bak-`;
  const migrations = new Set((options.migrations ?? DEVICE_MIGRATIONS).map((m) => m.name));
  const removed: string[] = [];
  let bytes = 0;
  try {
    const backups = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => {
        if (!entry.isFile() || !entry.name.startsWith(prefix)) return false;
        const match = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z-before-(.+)$/.exec(entry.name.slice(prefix.length));
        if (!match || !migrations.has(match[7]!)) return false;
        const [, y, m, d, h, min, s] = match;
        const date = new Date(`${y}-${m}-${d}T${h}:${min}:${s}Z`);
        return Number.isFinite(date.getTime()) && entry.name.startsWith(prefix + compactTime(date));
      })
      .map((entry) => join(dir, entry.name))
      .sort();
    for (const file of backups.slice(0, -1)) {
      try {
        const size = statSync(file).size;
        (options.unlink ?? unlinkSync)(file);
        removed.push(file);
        bytes += size;
      } catch (error) {
        options.log.warn('cannot remove old device store backup', { file, problem: messageOf(error) });
      }
    }
    if (removed.length) options.log.info('removed old device store backups', { removed, bytes });
  } catch (error) {
    options.log.warn('cannot list device store backups', { dir, problem: messageOf(error) });
  }
}

function availableBytes(path: string): number {
  const { bavail, bsize } = statfsSync(path);
  return bavail * bsize;
}

/** false: it found the store damaged. It goes on as it is, and the next open checks it. */
function compactStore(client: Database, path: string, options: DeviceStoreOptions): boolean {
  try {
    const { pages, free, size } = client
      .query(
        'SELECT page_count AS pages, freelist_count AS free, page_size AS size FROM pragma_page_count, pragma_freelist_count, pragma_page_size',
      )
      .get() as { pages: number; free: number; size: number };
    if (free * 4 <= pages) return true;
    const required = 2 * pages * size;
    const available = (options.availableBytes ?? availableBytes)(path);
    if (available < required) {
      options.log.warn('skipping device store VACUUM: insufficient disk space', { path, required, available });
      return true;
    }
    const start = performance.now();
    client.exec('VACUUM');
    options.log.info('vacuumed device store', { path, pages, free, ms: Math.round(performance.now() - start) });
    return true;
  } catch (error) {
    options.log.warn('could not vacuum device store', { path, problem: messageOf(error) });
    return !isCorrupt(error);
  }
}

function missingTriggers(client: Database, names: readonly string[]): string[] {
  const present = new Set(
    (client.query("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]).map(
      (row) => row.name,
    ),
  );
  return names.filter((name) => !present.has(name));
}

/**
 * The store's three files, each renamed with `.corrupt-<UTC>`: not deleted, and no others touched (no wildcard:
 * the backups and stores moved aside before stay where they are). The old -wal must go too, or it would be
 * replayed into the new store.
 */
function moveAside(path: string, at: Date, log: Logger): void {
  const suffix = `.corrupt-${compactTime(at)}`;
  for (const file of storeFiles(path)) {
    if (!existsSync(file)) continue;
    renameSync(file, `${file}${suffix}`);
    chmodSync(`${file}${suffix}`, 0o600);
  }
  log.warn('moved the corrupt device store aside', { path, suffix });
}

function storeFiles(path: string): string[] {
  return [path, `${path}-wal`, `${path}-shm`];
}

/** SQLITE_CORRUPT (and its extended codes, SQLITE_CORRUPT_INDEX…) or SQLITE_NOTADB, also as a drizzle error's cause. */
function isCorrupt(error: unknown): boolean {
  if (error instanceof Corrupt) return true;
  const code = error instanceof SQLiteError ? error.code : (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && (code === 'SQLITE_NOTADB' || code.startsWith('SQLITE_CORRUPT'))) return true;
  const cause = (error as { cause?: unknown } | null)?.cause;
  return cause !== undefined && cause !== error && isCorrupt(cause);
}

function compactTime(at: Date): string {
  return at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
}

/** SQLite's words: drizzle's own message has the query and its parameters. */
function messageOf(error: unknown): string {
  let current = error;
  while (current instanceof Error && current.cause instanceof Error) current = current.cause;
  return current instanceof Error ? current.message : String(current);
}
