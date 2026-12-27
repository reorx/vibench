import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from '@vibench/test-kit';
import { MIGRATIONS_DIR, openDatabase } from '../src/db/client.ts';
import { appliedMigrations, checkIntegrity, deviceMigrations, endDeviceSessions, migrateCheck, projectPaths, snapshot } from '../src/db/tools.ts';
import { smoke } from '../src/smoke.ts';
import { SERVER_DIR, runCli } from './support/host.ts';

// What the installed `vibench` does to a database goes through the package's own program (kb/plans/2026-11-13-release-
// package-spec.md, T4/T5, B4): db-tools snapshots it before an upgrade, checks it, counts its migrations (the
// downgrade guard) and tries a package's migrations on a throwaway copy first; smoke is the build's check that the
// Server in the package starts at all. bin/vibench runs both (`__db-tools`, `__server-cli smoke`, apps/cli/src/entries.ts).

const MIGRATION_NAMES = readdirSync(MIGRATIONS_DIR)
  .filter((name) => /^\d{14}_/.test(name))
  .sort();
const silent = { info() {}, warn() {}, error() {} };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-db-tools-'));
  dirs.push(dir);
  return dir;
}

/** A database of this checkout with a user and a device, opened the way the Server opens it. */
function database(dir = temp()): string {
  const path = join(dir, 'vibench.sqlite');
  const db = openDatabase(path, { logger: silent, backup: false });
  db.$client.exec(
    "INSERT INTO users (id, username, passwordHash, createdAt, updatedAt) VALUES ('usr_1', 'me', 'h', '2026-11-13T00:00:00Z', '2026-11-13T00:00:00Z')",
  );
  // No other user is left behind: Bun's close() is deferred while statements live, and would remove the -wal later.
  db.$client.exec('PRAGMA journal_mode = DELETE');
  db.$client.close();
  return path;
}

/** The checkout's migrations plus hand-written ones, in a folder of their own. */
function migrationsWith(extra: Record<string, string>): string {
  const dir = join(temp(), 'drizzle');
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  for (const [name, sql] of Object.entries(extra)) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'migration.sql'), sql);
  }
  return dir;
}

function backupsIn(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.includes('.bak-'));
}

describe('snapshot', () => {
  it('还开着的库（WAL 里的也在）：写进目标目录（0600），快照完好，迁移条数对，源库不动', () => {
    const path = database();
    const writer = new DatabaseSync(path);
    // As the running Server has it; database() leaves the file out of WAL mode.
    writer.exec('PRAGMA journal_mode = WAL');
    writer.exec('PRAGMA wal_autocheckpoint = 0');
    writer.exec("UPDATE users SET username = 'still-in-wal'");
    // What this test is about: the change is in the -wal alone.
    expect(readFileSync(`${path}-wal`).includes('still-in-wal')).toBe(true);
    expect(readFileSync(path).includes('still-in-wal')).toBe(false);
    const target = join(temp(), 'backups', '20261113T120000Z-0.16.0');
    const result = snapshot(path, target);
    writer.close();
    expect(result).toEqual({
      path: join(target, 'vibench.sqlite'),
      migrations: MIGRATION_NAMES.length,
      bytes: expect.any(Number),
    });
    expect(statSync(result.path).mode & 0o777).toBe(0o600);
    expect(statSync(result.path).size).toBe(result.bytes);
    const copy = new DatabaseSync(result.path, { readOnly: true });
    expect(copy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(copy.prepare('SELECT username FROM users').all()).toEqual([{ username: 'still-in-wal' }]);
    copy.close();
    expect(backupsIn(target)).toEqual([]);
  });

  it('目标已经存在：拒绝，不覆盖', () => {
    const path = database();
    const target = temp();
    writeFileSync(join(target, 'vibench.sqlite'), 'keep me');
    expect(() => snapshot(path, target)).toThrow(/exists/);
  });

  it('库不存在：报错，不建空库', () => {
    const dir = temp();
    expect(() => snapshot(join(dir, 'missing.sqlite'), join(dir, 'out'))).toThrow(/missing\.sqlite/);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('integrity 与 migrations', () => {
  it('完好的库：integrity 是 ok；migrations 是已应用的条数；没有迁移表的是 0', () => {
    const path = database();
    expect(checkIntegrity(path)).toEqual({ ok: true, result: ['ok'] });
    expect(appliedMigrations(path)).toBe(MIGRATION_NAMES.length);
    const empty = join(temp(), 'empty.sqlite');
    new DatabaseSync(empty).close();
    expect(appliedMigrations(empty)).toBe(0);
  });

  it('坏了的文件：integrity 报不是 ok', () => {
    const path = database();
    const bytes = Buffer.alloc(statSync(path).size, 0x41);
    bytes.write('SQLite format 3\0', 0);
    writeFileSync(path, bytes);
    expect(() => checkIntegrity(path)).toThrow();
  });
});

describe('migrate-check（升级前用新包的迁移试一份拷贝）', () => {
  it('新迁移能跑通：列出执行了哪些，不留 .bak-*', () => {
    const path = database();
    const folder = migrationsWith({ '29991231000000_harmless': 'ALTER TABLE `users` ADD `nickname` text;' });
    expect(migrateCheck(path, folder, silent)).toEqual({
      applied: ['29991231000000_harmless'],
      migrations: MIGRATION_NAMES.length + 1,
      migrationsDir: folder,
    });
    // Nothing beside the database: no .bak-*, no -wal, no -shm; and it opens read-only.
    expect(readdirSync(join(path, '..'))).toEqual(['vibench.sqlite']);
    expect(appliedMigrations(path)).toBe(MIGRATION_NAMES.length + 1);
  });

  it('没有新迁移：applied 为空', () => {
    const path = database();
    expect(migrateCheck(path, MIGRATIONS_DIR, silent).applied).toEqual([]);
  });

  it('迁移的 SQL 出错：抛错，库回到原样，不留 .bak-*', () => {
    const path = database();
    const folder = migrationsWith({ '29991231000000_broken': 'ALTER TABLE `nope` ADD `x` text;' });
    expect(() => migrateCheck(path, folder, silent)).toThrow(/29991231000000_broken.*nope/s);
    expect(appliedMigrations(path)).toBe(MIGRATION_NAMES.length);
    expect(backupsIn(join(path, '..'))).toEqual([]);
  });

  it('迁移会丢行：抛错，写明是哪张表', () => {
    const path = database();
    const folder = migrationsWith({ '29991231000000_lossy': 'DELETE FROM `users`;' });
    expect(() => migrateCheck(path, folder, silent)).toThrow(/users had 1, now 0/);
  });
});

describe('device-migrations（设备库，Dispatcher 的 sessions.sqlite）', () => {
  /** A store as the Dispatcher leaves it on a clean close: WAL mode, no -wal content. */
  function store(applied: Record<string, string>): string {
    const path = join(temp(), 'sessions.sqlite');
    const client = new DatabaseSync(path);
    client.exec('PRAGMA journal_mode = WAL');
    client.exec('CREATE TABLE __device_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const add = client.prepare('INSERT INTO __device_migrations VALUES (?, ?)');
    for (const [name, at] of Object.entries(applied)) add.run(name, at);
    client.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    client.close();
    return path;
  }

  it('条数和最后一条的时间；没有库、还没有迁移表时是 0', () => {
    const path = store({ '1_a': '2026-12-01T00:00:00.000Z', '2_b': '2026-12-23T08:00:00.000Z' });
    expect(deviceMigrations(path)).toEqual({ migrations: 2, lastAppliedAt: '2026-12-23T08:00:00.000Z' });
    expect(deviceMigrations(join(temp(), 'sessions.sqlite'))).toEqual({ migrations: 0, lastAppliedAt: null });
    const empty = join(temp(), 'sessions.sqlite');
    new DatabaseSync(empty).close();
    expect(deviceMigrations(empty)).toEqual({ migrations: 0, lastAppliedAt: null });
  });

  it('读过之后主文件的大小和时间不变，-wal 是空的：Dispatcher 的 .clean 标记仍然有效', () => {
    const path = store({ '1_a': '2026-12-01T00:00:00.000Z' });
    const before = statSync(path, { bigint: true });
    deviceMigrations(path);
    const after = statSync(path, { bigint: true });
    expect([after.size, after.mtimeNs]).toEqual([before.size, before.mtimeNs]);
    expect(statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0).toBe(0);
  });

  it('不是数据库：抛错，不当作 0', () => {
    const path = join(temp(), 'sessions.sqlite');
    writeFileSync(path, 'not a database, but long enough to have a header'.repeat(4));
    expect(() => deviceMigrations(path)).toThrow();
  });
});

describe('end-device-sessions（退回不认识这个 Agent 的版本之前）', () => {
  /** A store with the Dispatcher's real tables: a session of each Agent that runs, and one of Pi that is over. */
  function store(running: string[]): string {
    const path = join(temp(), 'sessions.sqlite');
    const client = new DatabaseSync(path);
    client.exec('PRAGMA journal_mode = WAL');
    const folder = join(SERVER_DIR, '..', '..', 'packages', 'sessions', 'drizzle');
    for (const name of readdirSync(folder).sort())
      client.exec(readFileSync(join(folder, name, 'migration.sql'), 'utf8').replaceAll('--> statement-breakpoint', ''));
    const add = client.prepare(
      "INSERT INTO as_sessions (id, owner, device_id, cwd, agent, launch, observe_git, status, turn_active, created_at, updated_at) VALUES (?, 'o', 'dsp_1', '/', ?, '{}', 0, ?, ?, '2026-12-26', '2026-12-26')",
    );
    for (const agent of running) {
      add.run(`as_${agent}`, agent, 'running', 1);
      client.prepare('INSERT INTO as_runs (session_id, pid) VALUES (?, 7)').run(`as_${agent}`);
    }
    add.run('as_over', 'pi', 'ended', 0);
    client.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    client.close();
    return path;
  }
  function rows(path: string) {
    const client = new DatabaseSync(path);
    const all = (sql: string) => client.prepare(sql).all().map((row) => Object.values(row));
    const read = {
      sessions: all('SELECT id, status, turn_active, end_reason, ended_at IS NOT NULL FROM as_sessions ORDER BY id'),
      runs: all('SELECT session_id FROM as_runs ORDER BY session_id').flat(),
    };
    client.close();
    return read;
  }

  it('没有正常停下、还标着在运行的，记成已结束，也不再等着恢复；别的 Agent 的不动', () => {
    const path = store(['claude', 'pi']);
    expect(endDeviceSessions(path, 'pi')).toEqual({ ended: 1 });
    expect(rows(path)).toEqual({
      sessions: [
        ['as_claude', 'running', 1, null, 0],
        ['as_over', 'ended', 0, null, 0],
        ['as_pi', 'ended', 0, 'lost', 1],
      ],
      runs: ['as_claude'],
    });
    expect(endDeviceSessions(path, 'pi')).toEqual({ ended: 0 });
  });

  it('没有要改的就不写：主文件的大小和时间不变，Dispatcher 的 .clean 标记仍然有效', () => {
    const path = store(['claude']);
    const before = statSync(path, { bigint: true });
    expect(endDeviceSessions(path, 'pi')).toEqual({ ended: 0 });
    const after = statSync(path, { bigint: true });
    expect([after.size, after.mtimeNs]).toEqual([before.size, before.mtimeNs]);
  });

  it('没有库、还没有会话的表时是 0，也不建库', () => {
    const none = join(temp(), 'sessions.sqlite');
    expect(endDeviceSessions(none, 'pi')).toEqual({ ended: 0 });
    expect(statSync(none, { throwIfNoEntry: false })).toBeUndefined();
    new DatabaseSync(none).close();
    expect(endDeviceSessions(none, 'pi')).toEqual({ ended: 0 });
  });
});

describe('project-paths（回滚时要换写法的配置文件在哪些项目里）', () => {
  it('这台设备的全部项目，删掉的也在，别的设备的不在', () => {
    const path = database();
    const db = new DatabaseSync(path);
    for (const id of ['dsp_1', 'dsp_2'])
      db.exec(
        `INSERT INTO devices (id, name, version, os, arch, createdAt) VALUES ('${id}', '${id}', '1', 'darwin', 'arm64', '2026-11-13T00:00:00Z')`,
      );
    const add = (id: string, device: string, folder: string, deletedAt: string | null) =>
      db
        .prepare(
          "INSERT INTO projects (id, deviceId, name, path, deletedAt, createdAt) VALUES (?, ?, ?, ?, ?, '2026-11-13T00:00:00Z')",
        )
        .run(id, device, id, folder, deletedAt);
    add('prj_1', 'dsp_1', '/b', null);
    add('prj_2', 'dsp_1', '/a', '2026-11-14T00:00:00Z');
    add('prj_3', 'dsp_2', '/c', null);
    db.close();
    expect(projectPaths(path, 'dsp_1')).toEqual({ paths: ['/a', '/b'] });
    expect(projectPaths(path, 'dsp_3')).toEqual({ paths: [] });
    expect(() => projectPaths(join(temp(), 'none.sqlite'), 'dsp_1')).toThrow('none.sqlite');
  });
});

describe('命令行 db-tools', () => {
  it('输出一行 JSON；失败时退出码 1，标准错误里有原因', async () => {
    const path = database();
    const target = join(temp(), 'snap');
    const ok = await runCli('db-tools.ts', ['snapshot', path, target], {});
    expect(ok.code, ok.stderr).toBe(0);
    expect(JSON.parse(ok.stdout)).toEqual({
      path: join(target, 'vibench.sqlite'),
      migrations: MIGRATION_NAMES.length,
      bytes: expect.any(Number),
    });

    const folder = migrationsWith({ '29991231000000_broken': 'ALTER TABLE `nope` ADD `x` text;' });
    // migrate-check changes the file it is given (and puts it back when it fails), so like an upgrade it gets one that
    // nothing else is reading.
    const checked = database();
    const [count, device, folders, failed, usage] = await Promise.all([
      runCli('db-tools.ts', ['migrations', path], {}),
      runCli('db-tools.ts', ['device-migrations', join(temp(), 'sessions.sqlite')], {}),
      runCli('db-tools.ts', ['project-paths', path, 'dsp_1'], {}),
      runCli('db-tools.ts', ['migrate-check', checked, '--migrations', folder], {}),
      runCli('db-tools.ts', ['snapshot', path], {}),
    ]);
    expect(JSON.parse(count.stdout)).toEqual({ migrations: MIGRATION_NAMES.length });
    expect(JSON.parse(device.stdout)).toEqual({ migrations: 0, lastAppliedAt: null });
    expect(JSON.parse(folders.stdout)).toEqual({ paths: [] });
    expect(failed.code).toBe(1);
    expect(failed.stdout).toBe('');
    expect(JSON.parse(failed.stderr.trim().split('\n').at(-1)!)).toMatchObject({
      error: 'migrate_failed',
      message: expect.stringContaining('nope'),
    });
    expect(usage.code).toBe(1);
    expect(JSON.parse(usage.stderr.trim().split('\n').at(-1)!)).toMatchObject({ error: 'usage' });
  });

  it('migrate-check 能迁移原本是 WAL 模式的独占拷贝，成功后只留下主文件', async () => {
    const path = database();
    const client = new DatabaseSync(path);
    client.exec('PRAGMA journal_mode = WAL');
    client.close();
    expect(readFileSync(path).subarray(18, 20)).toEqual(Buffer.from([2, 2]));
    expect(readdirSync(join(path, '..'))).toEqual(['vibench.sqlite']);

    const name = '29991231000000_harmless';
    const folder = migrationsWith({ [name]: 'ALTER TABLE `users` ADD `nickname` text;' });
    const result = await runCli('db-tools.ts', ['migrate-check', path, '--migrations', folder], {});
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      applied: [name],
      migrations: MIGRATION_NAMES.length + 1,
      migrationsDir: folder,
    });
    expect(readFileSync(path).subarray(18, 20)).toEqual(Buffer.from([1, 1]));
    expect(readdirSync(join(path, '..'))).toEqual(['vibench.sqlite']);
    expect(appliedMigrations(path)).toBe(MIGRATION_NAMES.length + 1);
  });

  it('migrate-check 不带 --migrations：用 VIBENCH_RESOURCE_DIR 下的 drizzle', async () => {
    const path = database();
    const resources = temp();
    cpSync(
      migrationsWith({ '29991231000000_harmless': 'ALTER TABLE `users` ADD `nickname` text;' }),
      join(resources, 'drizzle'),
      { recursive: true },
    );
    const result = await runCli('db-tools.ts', ['migrate-check', path], { VIBENCH_RESOURCE_DIR: resources });
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      applied: ['29991231000000_harmless'],
      migrationsDir: join(resources, 'drizzle'),
    });
  });

  it('migrate-check 不带 --migrations、默认目录又不存在（编进 bin/vibench 时）：usage，库不动', async () => {
    const path = database();
    const before = readFileSync(path);
    const result = await runCli('db-tools.ts', ['migrate-check', path], { VIBENCH_RESOURCE_DIR: join(temp(), 'nowhere') });
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr.trim().split('\n').at(-1)!)).toEqual({
      error: 'usage',
      message: expect.stringContaining('--migrations'),
    });
    expect(readFileSync(path).equals(before)).toBe(true);
  });
});

describe('smoke（构建时对解出的包跑一次）', () => {
  /** A package as the release lays it out: server/drizzle, web/, bin/. */
  function packageRoot(): string {
    const root = temp();
    cpSync(MIGRATIONS_DIR, join(root, 'server', 'drizzle'), { recursive: true });
    mkdirSync(join(root, 'web', 'assets'), { recursive: true });
    writeFileSync(join(root, 'web', 'index.html'), '<!doctype html><title>Vibench</title>');
    writeFileSync(join(root, 'web', 'assets', 'index-a1b2.js'), 'console.log("page");\n'.repeat(4096));
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin', 'vibench'), 'cli', { mode: 0o755 });
    writeFileSync(join(root, 'bin', 'vibench-dispatcher'), 'dispatcher', { mode: 0o755 });
    return root;
  }

  it('临时库跑完全部迁移，Server 起来，/healthz、两个下载、浏览器入口、owner socket 都对；跑完什么都不留', async () => {
    const root = packageRoot();
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith('vibench-smoke-'));
    const result = await smoke(root, { version: '0.16.0-local.202611131200', logger: silent });
    expect(result).toEqual({
      ok: true,
      version: '0.16.0-local.202611131200',
      migrations: MIGRATION_NAMES.length,
      checks: [
        'migrations',
        'healthz',
        'cli_download',
        'dispatcher_download',
        'web_index',
        'web_asset',
        'web_api_version',
        'server_status',
      ],
    });
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith('vibench-smoke-'))).toEqual(before);
  });

  it.each([
    ['web/index.html', /index\.html/],
    ['web/assets', /web\/assets/],
    ['bin/vibench', /bin\/vibench/],
    ['server/drizzle', /drizzle/],
  ])('包里少了 %s：失败，说明缺什么', async (missing, message) => {
    const root = packageRoot();
    rmSync(join(root, missing), { recursive: true });
    await expect(smoke(root, { logger: silent })).rejects.toThrow(message);
  });

  it('命令行：成功时一行 JSON、退出码 0；包的路径可以是相对的', async () => {
    const root = packageRoot();
    const result = await runCli('smoke.ts', [relative(SERVER_DIR, root), '--version', '0.16.0'], {});
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, version: '0.16.0' });
  });
});
