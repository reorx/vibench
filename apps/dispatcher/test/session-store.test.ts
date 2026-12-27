// The device store (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md「数据变动」, question 7, D22, step 7):
// openDeviceStore on bun:sqlite. A new store, a migrated one (backed up first), a corrupt one moved aside (only its
// three files), one migrated further than this program knows, one without the triggers, a migration that fails;
// the files are 0600; the boot mark is set.
import { afterAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  appendFileSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEVICE_MIGRATIONS, DEVICE_TRIGGER_NAMES, type DeviceMigration } from '@vibench/sessions';
import { createLogger } from '../src/log.ts';
import { openDeviceStore, type DeviceStore } from '../src/session-store.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-store-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let dirs = 0;
const AT = new Date('2026-12-09T03:04:05.678Z');
const STAMP = '20261209T030405Z';

function place(): string {
  const dir = join(root, String(++dirs));
  mkdirSync(dir, { recursive: true });
  return join(dir, 'sessions.sqlite');
}

function lines() {
  const out: string[] = [];
  return { out, log: createLogger('debug', (line) => void out.push(line)) };
}

function open(path: string, options: { migrations?: readonly DeviceMigration[]; triggers?: readonly string[] } = {}) {
  return openDeviceStore(path, { log: lines().log, now: () => AT, ...options });
}

function ready(store: DeviceStore): Extract<DeviceStore, { state: 'ready' }> {
  if (store.state !== 'ready') throw new Error(`the store is not ready: ${store.reason}`);
  return store;
}

const mode = (path: string) => statSync(path).mode & 0o777;
const names = (client: Database, type: string) =>
  (client.query('SELECT name FROM sqlite_master WHERE type = ? ORDER BY name').all(type) as { name: string }[]).map(
    (row) => row.name,
  );

/** A session row through the store's own tables (its trigger makes the as_sync row). */
function addSession(client: Database, id: string): void {
  client
    .query(
      "INSERT INTO as_sessions (id, owner, device_id, cwd, agent, launch, observe_git, status, created_at, updated_at) VALUES (?, 'u', 'mac', '/tmp', 'claude', '{}', 0, 'running', 'x', 'x')",
    )
    .run(id);
}

describe('openDeviceStore', () => {
  const backup = (path: string, stamp: string) => `${path}.bak-${stamp}-before-${DEVICE_MIGRATIONS[1]!.name}`;
  const seedBackups = (path: string) => {
    const names = ['20261207T030405Z', '20261208T030405Z', '20261206T030405Z'].map((stamp) => backup(path, stamp));
    for (const name of names) writeFileSync(name, 'old');
    return names;
  };

  it('keeps the latest UTC backup on a normal open, then only the new backup after migration', () => {
    const path = place();
    ready(open(path)).close();
    const files = seedBackups(path);
    const other = [
      `${path}.corrupt-${STAMP}`,
      `${path}.b13-before-rollback`,
      `${files[0]}.manual`,
      backup(path, '20261330T090909Z'),
      backup(path, 'not-a-stamp'),
      `${path}.bak-${STAMP}-before-20261209000000_manual`,
      backup(join(path, '..', 'server.sqlite'), STAMP),
    ];
    for (const file of other) writeFileSync(file, 'keep');
    const { out, log } = lines();
    ready(openDeviceStore(path, { log })).close();
    expect(files.filter(existsSync)).toEqual([files[1]!]);
    expect(out.join(' ')).toContain('"bytes":6');
    expect(out.join(' ')).toContain(files[0]!);
    const extra = { name: '20270101000000_extra', statements: ['CREATE TABLE as_extra (x integer)'] };
    ready(open(path, { migrations: [...DEVICE_MIGRATIONS, extra] })).close();
    expect(files.filter(existsSync)).toEqual([]);
    expect(existsSync(`${path}.bak-${STAMP}-before-${extra.name}`)).toBe(true);
    expect(other.filter(existsSync)).toEqual(other);
  });

  it('leaves backups alone on migration or trigger failure, and logs unlink errors on success', () => {
    const path = place();
    ready(open(path)).close();
    const files = seedBackups(path);
    expect(open(path, { triggers: ['missing'] }).state).toBe('unavailable');
    expect(files.filter(existsSync)).toEqual(files);
    const broken = { name: '20270101000000_broken', statements: ['NOT SQL'] };
    expect(open(path, { migrations: [...DEVICE_MIGRATIONS, broken] }).state).toBe('unavailable');
    expect(files.filter(existsSync)).toEqual(files);
    const { out, log } = lines();
    ready(
      openDeviceStore(path, {
        log,
        unlink: () => {
          throw new Error('denied deletion');
        },
      }),
    ).close();
    expect(files.filter(existsSync)).toEqual(files);
    expect(out.join(' ')).toContain('denied deletion');
  });

  it('skips VACUUM below twice the file size and releases free pages at the threshold', () => {
    const path = place();
    const store = ready(open(path));
    store.client.exec('CREATE TABLE padding (x); INSERT INTO padding VALUES (zeroblob(2000000)); DROP TABLE padding');
    store.close();
    const bytes = statSync(path).size;
    const { log, out } = lines();
    ready(openDeviceStore(path, { log, availableBytes: () => bytes * 2 - 1 })).close();
    expect(out.join(' ')).toContain(String(bytes * 2));
    expect(out.join(' ')).toContain(String(bytes * 2 - 1));
    expect(statSync(path).size).toBe(bytes);
    ready(openDeviceStore(path, { log, availableBytes: () => bytes * 2 })).close();
    expect(statSync(path).size).toBeLessThan(bytes);
  });

  it('makes a new store: every table and trigger, WAL, synchronous FULL, 0600, the boot mark of none', () => {
    const path = place();
    const store = ready(open(path));
    const { client } = store;
    expect(names(client, 'trigger').sort()).toEqual([...DEVICE_TRIGGER_NAMES].sort());
    expect(names(client, 'table')).toEqual(
      expect.arrayContaining(['as_sessions', 'as_items', 'as_outbox', 'as_events', 'as_sync', 'as_runs', 'as_meta']),
    );
    expect(client.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    expect(client.query('PRAGMA synchronous').get()).toEqual({ synchronous: 2 });
    addSession(client, 'as_1');
    // While it is open: all three files are there (a clean close may leave the -wal and -shm empty, or not at all).
    for (const file of [path, `${path}-wal`, `${path}-shm`]) expect(mode(file)).toBe(0o600);
    store.close();
    // No backup for a store that had nothing to lose.
    expect(readdirSync(join(path, '..')).filter((file) => file.includes('.bak-'))).toEqual([]);
  });

  it('sets the boot mark on open: a session not reconciled keeps the change number of the first open', () => {
    const path = place();
    const first = ready(open(path));
    addSession(first.client, 'as_1');
    first.client.exec("UPDATE as_sessions SET status = 'ended' WHERE id = 'as_1'");
    first.close();
    const second = ready(open(path));
    expect(second.client.query("SELECT change_seq, boot_seq FROM as_sync WHERE session_id = 'as_1'").get()).toEqual({
      change_seq: 2,
      boot_seq: 2,
    });
    second.client.exec("UPDATE as_sessions SET status = 'running' WHERE id = 'as_1'");
    second.close();
    const third = ready(open(path));
    expect(third.client.query("SELECT change_seq, boot_seq FROM as_sync WHERE session_id = 'as_1'").get()).toEqual({
      change_seq: 3,
      boot_seq: 2,
    });
    third.close();
  });

  it('migrates a store that had migrations: backs it up first (0600), runs the new ones in a transaction', () => {
    const path = place();
    const extra: DeviceMigration = { name: '20270101000000_extra', statements: ['CREATE TABLE as_extra (x integer);'] };
    const first = ready(open(path));
    addSession(first.client, 'as_1');
    first.close();
    const store = ready(open(path, { migrations: [...DEVICE_MIGRATIONS, extra] }));
    expect(names(store.client, 'table')).toContain('as_extra');
    expect(
      (store.client.query('SELECT name FROM __device_migrations ORDER BY name').all() as { name: string }[]).map(
        (row) => row.name,
      ),
    ).toEqual([...DEVICE_MIGRATIONS.map((migration) => migration.name), extra.name]);
    store.close();
    const backup = `${path}.bak-${STAMP}-before-${extra.name}`;
    expect(mode(backup)).toBe(0o600);
    const copy = new Database(backup, { readonly: true });
    expect(copy.query('SELECT id FROM as_sessions').all()).toEqual([{ id: 'as_1' }]);
    expect(names(copy, 'table')).not.toContain('as_extra');
    copy.close();
  });

  it.each([true, false])('migration keeps the last WAL write in a standalone backup (clone supported: %s)', (clone) => {
    const path = place();
    const previous = DEVICE_MIGRATIONS.slice(0, -1);
    const first = ready(open(path, { migrations: previous }));
    const reader = new Database(path, { readonly: true });
    reader.query('SELECT id FROM as_sessions').all();
    addSession(first.client, 'as_last');
    first.close();
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
    const { out, log } = lines();
    const attempts: number[] = [];
    const store = ready(
      openDeviceStore(path, {
        log,
        now: () => AT,
        clone: (source, target, flags) => {
          attempts.push(flags);
          if (!clone) throw new Error('no file cloning');
          copyFileSync(source, target);
        },
      }),
    );
    reader.close(true);
    store.close();
    expect(attempts).toEqual([constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL]);
    expect(out.join(' ')).toMatch(/device store opened .*"readMs":\d+/);
    const backup = `${path}.bak-${STAMP}-before-${DEVICE_MIGRATIONS.at(-1)!.name}`;
    expect(mode(backup)).toBe(0o600);
    expect(existsSync(`${backup}-wal`)).toBe(false);
    expect(existsSync(`${backup}-shm`)).toBe(false);
    const copy = new Database(backup, { readonly: true });
    expect(copy.query('SELECT id FROM as_sessions').all()).toEqual([{ id: 'as_last' }]);
    expect(copy.query('SELECT name FROM __device_migrations ORDER BY name').all()).toEqual(
      previous.map(({ name }) => ({ name })),
    );
    copy.close(true);
  });

  it('a failed backup leaves the existing backup and the migration history alone', () => {
    const path = place();
    ready(open(path, { migrations: DEVICE_MIGRATIONS.slice(0, -1) })).close();
    const backup = `${path}.bak-${STAMP}-before-${DEVICE_MIGRATIONS.at(-1)!.name}`;
    writeFileSync(backup, 'keep');
    const result = open(path);
    expect(result.state === 'unavailable' && result.reason).toStartWith('backup_failed:');
    expect(readFileSync(backup, 'utf8')).toBe('keep');
    const client = new Database(path);
    expect(client.query('SELECT name FROM __device_migrations').all()).toHaveLength(DEVICE_MIGRATIONS.length - 1);
    client.close(true);
  });

  it('a store of the fifth period is backed up, then migrated with the real migrations: its rows keep, the new columns are defaults', () => {
    const path = place();
    const [first, ...later] = DEVICE_MIGRATIONS;
    // The store as the fifth period left it: only the first migration, with a session in it.
    const old = ready(open(path, { migrations: [first!] }));
    addSession(old.client, 'as_1');
    old.client.exec("UPDATE as_sessions SET release = '{\"at\":\"x\",\"runSeq\":1}' WHERE id = 'as_1'");
    old.close();
    const store = ready(open(path));
    expect(
      store.client.query("SELECT release, policy, compacting, observed_model FROM as_sessions WHERE id = 'as_1'").get(),
    ).toEqual({ release: '{"at":"x","runSeq":1}', policy: '{"afterHalt":"resume","tasks":null}', compacting: null, observed_model: null });
    expect(names(store.client, 'trigger').sort()).toEqual([...DEVICE_TRIGGER_NAMES].sort());
    store.close();
    // The copy from before the migration: 0600, the old shape (no new column), the session in it.
    const backup = `${path}.bak-${STAMP}-before-${later[0]!.name}`;
    expect(mode(backup)).toBe(0o600);
    const copy = new Database(backup, { readonly: true });
    expect(copy.query('SELECT id FROM as_sessions').all()).toEqual([{ id: 'as_1' }]);
    expect((copy.query('PRAGMA table_xinfo(as_sessions)').all() as { name: string }[]).map((c) => c.name)).not.toContain('policy');
    copy.close();
  });

  it('a migration that fails is rolled back: the store is as it was and cannot be used', () => {
    const path = place();
    ready(open(path)).close();
    const broken: DeviceMigration = {
      name: '20270101000000_broken',
      statements: ['CREATE TABLE as_half (x integer);', 'NOT SQL AT ALL;'],
    };
    const store = open(path, { migrations: [...DEVICE_MIGRATIONS, broken] });
    expect(store).toMatchObject({ state: 'unavailable' });
    expect(store.state === 'unavailable' && store.reason).toStartWith('migration_failed: 20270101000000_broken');
    const client = new Database(path, { readonly: true });
    expect(names(client, 'table')).not.toContain('as_half');
    expect(client.query('SELECT count(*) AS n FROM __device_migrations').get()).toEqual({
      n: DEVICE_MIGRATIONS.length,
    });
    client.close();
  });

  it('a migration whose transaction SQLite ended itself still says migration_failed, not the ROLLBACK’s error', () => {
    const path = place();
    ready(open(path)).close();
    const ended: DeviceMigration = { name: '20270101000000_ended', statements: ['ROLLBACK;', 'NOT SQL AT ALL;'] };
    const store = open(path, { migrations: [...DEVICE_MIGRATIONS, ended] });
    expect(store.state === 'unavailable' && store.reason).toStartWith('migration_failed: 20270101000000_ended');
  });

  it('a store migrated further than this program knows (rolled back) cannot be used and is left alone', () => {
    const path = place();
    const later: DeviceMigration = { name: '20270101000000_later', statements: ['CREATE TABLE as_later (x integer);'] };
    ready(open(path, { migrations: [...DEVICE_MIGRATIONS, later] })).close();
    const before = readFileSync(path);
    const store = open(path);
    expect(store.state === 'unavailable' && store.reason).toStartWith('store_ahead:');
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it('a store without the triggers the replica depends on cannot be used', () => {
    const path = place();
    const store = open(path, { triggers: [...DEVICE_TRIGGER_NAMES, 'as_no_such_trigger'] });
    expect(store.state === 'unavailable' && store.reason).toBe('triggers_missing: as_no_such_trigger');
    const client = new Database(path);
    client.exec('DROP TRIGGER as_outbox_uid_insert');
    client.close();
    expect(open(path)).toMatchObject({ state: 'unavailable', reason: 'triggers_missing: as_outbox_uid_insert' });
  });

  it('a file that is not a database is moved aside, its three files only, and a new store is made', () => {
    const path = place();
    const dir = join(path, '..');
    writeFileSync(path, 'not a database '.repeat(500));
    writeFileSync(`${path}-wal`, 'old wal');
    writeFileSync(`${path}-shm`, 'old shm');
    // Earlier backups and stores moved aside stay where they are.
    writeFileSync(`${path}.bak-20260101T000000Z-before-x`, 'an old backup');
    writeFileSync(`${path}.corrupt-20260101T000000Z`, 'an old corrupt store');
    const store = ready(open(path));
    addSession(store.client, 'as_1');
    store.close();
    const suffix = `.corrupt-${STAMP}`;
    for (const file of ['sessions.sqlite', 'sessions.sqlite-wal', 'sessions.sqlite-shm'])
      expect(mode(join(dir, `${file}${suffix}`))).toBe(0o600);
    expect(readFileSync(`${path}${suffix}`, 'utf8')).toStartWith('not a database');
    // SQLite itself resets a -wal it cannot read while it looks at the store; what is moved is the file.
    expect(existsSync(`${path}-wal${suffix}`)).toBe(true);
    expect(readFileSync(`${path}.bak-20260101T000000Z-before-x`, 'utf8')).toBe('an old backup');
    expect(readFileSync(`${path}.corrupt-20260101T000000Z`, 'utf8')).toBe('an old corrupt store');
    const fresh = new Database(path, { readonly: true });
    expect(fresh.query('SELECT id FROM as_sessions').all()).toEqual([{ id: 'as_1' }]);
    fresh.close();
  });

  it('a store whose pages are damaged (quick_check fails) is moved aside and a new one made', () => {
    const path = place();
    const first = ready(open(path));
    const insert = first.client.prepare('INSERT INTO as_meta (key, value) VALUES (?, ?)');
    for (let i = 0; i < 3000; i++) insert.run(`key ${i}`, 'v'.repeat(60));
    insert.finalize();
    first.client.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    first.close();
    const bytes = readFileSync(path);
    const page = 4096;
    // Two pages in the middle of the table, overwritten.
    bytes.fill(0xab, Math.floor(bytes.length / 2 / page) * page, Math.floor(bytes.length / 2 / page) * page + 2 * page);
    writeFileSync(path, bytes);
    const store = ready(open(path));
    expect(store.client.query('SELECT count(*) AS n FROM as_meta').get()).toEqual({ n: 0 });
    store.close();
    expect(existsSync(`${path}.corrupt-${STAMP}`)).toBe(true);
  });

  it('a path that cannot be opened leaves the store unavailable, with why', () => {
    const path = place();
    mkdirSync(path);
    const store = open(path);
    expect(store.state).toBe('unavailable');
    expect(store.state === 'unavailable' && store.reason).toStartWith('cannot open the store:');
  });

  it('renaming the files right after close leaves nothing of the old store in the new one (bun:sqlite, KI-146)', () => {
    const path = place();
    const first = ready(open(path));
    addSession(first.client, 'as_old');
    first.close();
    for (const file of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(file)) renameSync(file, `${file}.moved`);
    const second = ready(open(path));
    expect(second.client.query('SELECT id FROM as_sessions').all()).toEqual([]);
    addSession(second.client, 'as_new');
    second.close();
    // Read-write: bun:sqlite cannot open a WAL store read-only without its -wal (its own is renamed with it).
    const moved = new Database(`${path}.moved`);
    expect(moved.query('SELECT id FROM as_sessions').all()).toEqual([{ id: 'as_old' }]);
    moved.close();
    const again = ready(open(path));
    expect(again.client.query('SELECT id FROM as_sessions').all()).toEqual([{ id: 'as_new' }]);
    again.close();
  });
});

// kb/plans/2026-12-22-agent-speed.md「戊」: a clean close leaves <store>.clean, and the next open goes without
// quick_check by it. Each case opens a store with damaged pages: moved aside means it was checked.
describe('the check at open, and the mark a clean close leaves', () => {
  const PAGE = 4096;
  const markOf = (path: string) => `${path}.clean`;
  const asClosed = (path: string) => {
    const { size, mtimeNs } = statSync(path, { bigint: true });
    return JSON.stringify({ size: String(size), mtimeNs: String(mtimeNs) });
  };
  const moved = (path: string) => existsSync(`${path}.corrupt-${STAMP}`);

  /** A store closed cleanly whose pages in the middle of a table are damaged, with the mark of the file as it is. */
  function damaged(): string {
    const path = place();
    const { client, close } = ready(open(path));
    // One transaction: 3000 of them are seconds of syncing.
    client.exec(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
      INSERT INTO as_meta (key, value) SELECT 'key ' || i, printf('%060d', i) FROM n`);
    close();
    const bytes = readFileSync(path);
    const middle = Math.floor(bytes.length / 2 / PAGE) * PAGE;
    writeFileSync(path, bytes.fill(0xab, middle, middle + 2 * PAGE));
    writeFileSync(markOf(path), asClosed(path));
    return path;
  }

  it('a clean close leaves the mark (0600): the size and the time of the file as it was closed', () => {
    const path = place();
    const store = ready(open(path));
    addSession(store.client, 'as_1');
    expect(existsSync(markOf(path))).toBe(false);
    store.close();
    expect(readFileSync(markOf(path), 'utf8')).toBe(asClosed(path));
    expect(mode(markOf(path))).toBe(0o600);
    expect(readdirSync(join(path, '..')).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('with the mark of the file as it is, the store is not checked, and the log says so', () => {
    const path = damaged();
    const { out, log } = lines();
    const store = ready(openDeviceStore(path, { log, now: () => AT }));
    expect(moved(path)).toBe(false);
    expect(existsSync(markOf(path))).toBe(false);
    expect(out.join(' ')).toMatch(/device store opened \{.*"checked":false,"ms":\d+/);
    store.close();
  });

  const cases: [string, (path: string) => void][] = [
    ['there is no mark (not closed cleanly)', (path) => unlinkSync(markOf(path))],
    ['only the size differs', (path) => {
      const { size } = statSync(path);
      appendFileSync(path, Buffer.alloc(PAGE));
      writeFileSync(markOf(path), JSON.stringify({ ...JSON.parse(asClosed(path)), size: String(size) }));
    }],
    ['only the time differs', (path) => utimesSync(path, AT, AT)],
    ['a -wal is left', (path) => writeFileSync(`${path}-wal`, 'frames not in the file yet')],
    ['the mark is broken', (path) => writeFileSync(markOf(path), '{"size":')],
    ['the mark is empty', (path) => writeFileSync(markOf(path), '')],
    ['the mark cannot be read', (path) => {
      unlinkSync(markOf(path));
      mkdirSync(markOf(path));
    }],
  ];
  it.each(cases)('checked, the damage found and the store moved aside: %s', (_name, change) => {
    const path = damaged();
    change(path);
    const { out, log } = lines();
    const store = ready(openDeviceStore(path, { log, now: () => AT }));
    expect(moved(path)).toBe(true);
    expect(store.client.query('SELECT count(*) AS n FROM as_meta').get()).toEqual({ n: 0 });
    expect(out.join(' ')).toMatch(/checking the whole device store \{.*"why":"[^"]+/);
    store.close();
  });

  it('the mark is gone before the store is touched; one that cannot be removed does not count', () => {
    const path = place();
    ready(open(path)).close();
    for (const file of [`${path}-wal`, `${path}-shm`]) rmSync(file, { force: true });
    const touched: boolean[] = [];
    const unlink = (file: string) => {
      if (file === markOf(path)) touched.push(existsSync(`${path}-shm`));
      unlinkSync(file);
    };
    const store = ready(openDeviceStore(path, { log: lines().log, unlink }));
    expect(touched).toEqual([false]);
    expect(existsSync(`${path}-shm`)).toBe(true);
    store.close();

    const stuck = damaged();
    const refuse = () => {
      throw new Error('denied deletion');
    };
    ready(openDeviceStore(stuck, { log: lines().log, now: () => AT, unlink: refuse })).close();
    expect(moved(stuck)).toBe(true);
  });

  it('no mark while the store runs, after a failed open, after a close that says it failed, or with a -wal left', () => {
    const path = place();
    ready(open(path)).close();
    const running = ready(open(path));
    expect(existsSync(markOf(path))).toBe(false);
    running.close('failed');
    expect(existsSync(markOf(path))).toBe(false);

    ready(open(path)).close();
    expect(existsSync(markOf(path))).toBe(true);
    const broken = { name: '20270101000000_broken', statements: ['NOT SQL'] };
    expect(open(path, { migrations: [...DEVICE_MIGRATIONS, broken] }).state).toBe('unavailable');
    expect(existsSync(markOf(path))).toBe(false);

    // Another connection keeps the last writes in the -wal over the close.
    const store = ready(open(path));
    const reader = new Database(path, { readonly: true });
    reader.query('SELECT id FROM as_sessions').all();
    addSession(store.client, 'as_1');
    store.close();
    expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
    expect(existsSync(markOf(path))).toBe(false);
    reader.close(true);
  });

  it('damage the VACUUM at open runs into: the store goes on, is closed without the mark, and the next open finds it', () => {
    const path = damaged();
    const client = new Database(path);
    client.exec('CREATE TABLE padding (x); INSERT INTO padding VALUES (zeroblob(2000000)); DROP TABLE padding');
    client.close(true);
    writeFileSync(markOf(path), asClosed(path));
    const { out, log } = lines();
    const store = ready(openDeviceStore(path, { log, now: () => AT }));
    expect(out.join(' ')).toContain('could not vacuum device store');
    store.close();
    expect(moved(path)).toBe(false);
    expect(existsSync(markOf(path))).toBe(false);
    ready(open(path)).close();
    expect(moved(path)).toBe(true);
  });

  it('a mark that cannot be written is only logged: the store is closed, the next start checks it', () => {
    const path = place();
    const { out, log } = lines();
    const store = ready(openDeviceStore(path, { log }));
    mkdirSync(`${markOf(path)}.tmp`);
    store.close();
    expect(out.join(' ')).toContain('could not mark the device store as closed cleanly');
    expect(() => store.client.query('SELECT 1').get()).toThrow();
  });

  it('a new store and one with migrations to run open as before, with or without the mark', () => {
    const extra: DeviceMigration = { name: '20270101000000_extra', statements: ['CREATE TABLE as_extra (x integer);'] };
    for (const marked of [true, false]) {
      const path = place();
      const first = ready(open(path));
      addSession(first.client, 'as_1');
      first.close();
      if (!marked) unlinkSync(markOf(path));
      const store = ready(open(path, { migrations: [...DEVICE_MIGRATIONS, extra] }));
      expect(names(store.client, 'table')).toContain('as_extra');
      expect(store.client.query('SELECT id FROM as_sessions').all()).toEqual([{ id: 'as_1' }]);
      expect(existsSync(`${path}.bak-${STAMP}-before-${extra.name}`)).toBe(true);
      store.close();
      expect(existsSync(markOf(path))).toBe(true);
    }
  });
});
