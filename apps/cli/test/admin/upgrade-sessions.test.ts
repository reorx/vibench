// The sessions of this Mac in `vibench upgrade`: the Dispatcher's store goes back with the program and the database when
// the new version has migrated it (T1, T2), a new version that cannot use it has failed (T3), and what is asked before the
// services stop (disk) and while they start (time, T4) counts it in. kb/plans/2026-12-23-in-app-update/transaction.md
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { canClone, copyStoreFiles, putStoreBack } from '../../src/admin/device-store.ts';
import { readState } from '../../src/admin/state.ts';
import { diskProblem } from '../../src/admin/prepare.ts';
import { waitSeconds } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { readDb, readStore, storePath, writeStore } from './support/fake-package.ts';
import { healthy, installedHost, type HostOptions } from './support/host.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-ses-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

const B = '0.16.0-local.202611130002';
const C = '0.16.0-local.202611130003';
const short = { config: { 'service.health_seconds': '2' } };

/** Installed with a store of one migration and one session in it. */
async function host(options: HostOptions = {}) {
  const made = await installedHost(root(), { ...options, running: false });
  writeStore(made.home, { migrations: 1, rows: ['session'] });
  await made.services.start('server');
  await made.services.start('dispatcher');
  expect(await healthy(made.ctx)).toBe(true);
  return made;
}
const aside = (home: string) => readdirSync(dirname(storePath(home))).filter((name) => name.includes('.failed-'));
const copies = (home: string) =>
  readdirSync(join(home, 'backups')).filter((name) => existsSync(join(home, 'backups', name, 'device-store')));

describe.concurrent('the store in an upgrade that fails', () => {
  test('migrated by a Dispatcher that then does not connect: put back, the migrated one kept aside', async () => {
    const h = await host(short);
    try {
      const b = h.build({ version: B, deviceMigrations: 2, store: 'migrate-then-exit' });
      await expect(upgrade(h.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
        /本机的 Dispatcher \d+ 秒内没有连上 Server.*已退回/,
      );
      expect(readlinkSync(h.ctx.paths.current)).toBe(`versions/${h.a.version}`);
      expect(readStore(h.home)).toEqual({ migrations: 1, rows: ['session'] });
      const [failed] = aside(h.home);
      expect(JSON.parse(readFileSync(join(dirname(storePath(h.home)), failed!), 'utf8')).migrations).toBe(2);
      expect(h.io.stderr).toContain(`会话数据已换回升级前的；改动过的留在 ${storePath(h.home)}.failed-`);
      expect(readDb(h.home)).toEqual({ migrations: 2, rows: ['a', 'b'] });
      expect(copies(h.home)).toEqual([]);
      expect(await healthy(h.ctx)).toBe(true);
    } finally {
      await h.services.stopAll();
    }
  }, 30_000);

  test('a new version that connects but cannot use the store has failed, with its reason', async () => {
    const h = await host();
    try {
      const b = h.build({ version: B, deviceMigrations: 2, store: 'broken' });
      await expect(upgrade(h.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
        /升级没有成功（本机的会话数据不能用（migration_failed: fake）.*已退回/,
      );
      expect(readlinkSync(h.ctx.paths.current)).toBe(`versions/${h.a.version}`);
      expect(readStore(h.home)).toEqual({ migrations: 1, rows: ['session'] });
      // It was not migrated, so it was not touched.
      expect(aside(h.home)).toEqual([]);
      expect(await healthy(h.ctx)).toBe(true);
    } finally {
      await h.services.stopAll();
    }
  }, 30_000);
});

describe.concurrent('the store in an upgrade that goes through', () => {
  test('a store that could not be used before does not have to be after', async () => {
    const h = await host({ installed: { store: 'broken' } });
    try {
      const b = h.build({ version: B, store: 'broken' });
      await upgrade(h.ctx, { from: b.archive, yes: true, force: false });
      expect(readState(h.ctx.paths).current).toBe(B);
    } finally {
      await h.services.stopAll();
    }
  }, 30_000);

  test('nor with a Server that does not tell', async () => {
    const h = await host();
    try {
      const b = h.build({ version: B, store: 'broken', reportsStore: false });
      await upgrade(h.ctx, { from: b.archive, yes: true, force: false });
      expect(readState(h.ctx.paths).current).toBe(B);
    } finally {
      await h.services.stopAll();
    }
  }, 30_000);

  test('the copy is noted for rollback, and only the one of the last upgrade is kept', async () => {
    const h = await host();
    try {
      await upgrade(h.ctx, { from: h.build({ version: B, deviceMigrations: 2 }).archive, yes: true, force: false });
      const [first] = copies(h.home);
      expect(readState(h.ctx.paths).history.at(-1)!.deviceStores).toEqual([
        { path: storePath(h.home), copy: `backups/${first}/device-store`, migrations: 1 },
      ]);
      const copy = join(h.home, 'backups', first!, 'device-store', 'sessions.sqlite');
      expect(JSON.parse(readFileSync(copy, 'utf8'))).toEqual({ migrations: 1, rows: ['session'] });
      expect(statSync(copy).mode & 0o777).toBe(0o600);
      await upgrade(h.ctx, { from: h.build({ version: C, deviceMigrations: 2 }).archive, yes: true, force: false });
      expect(copies(h.home)).toHaveLength(1);
      expect(copies(h.home)).not.toEqual([first]);
      // The database's snapshot of the first is as it was.
      expect(existsSync(join(h.home, 'backups', first!, 'vibench.sqlite'))).toBe(true);
    } finally {
      await h.services.stopAll();
    }
  }, 30_000);
});

describe('copying and putting back the files', () => {
  const files = (dir: string, of: Record<string, string>) => {
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(of)) writeFileSync(join(dir, name), text);
  };
  const store = { 'sessions.sqlite': 'main', 'sessions.sqlite-wal': 'wal', 'sessions.sqlite.clean': 'mark' };

  test('clones the store with its -wal and its mark of a clean close, with their times; nothing else', () => {
    const home = root();
    files(join(home, 'state'), { ...store, 'sessions.sqlite.bak-1': 'backup', 'mcp-relay.json': '{}' });
    const path = join(home, 'state', 'sessions.sqlite');
    expect(canClone(path, join(home, 'run'))).toBe(true);
    expect(readdirSync(join(home, 'run'))).toEqual([]);
    expect(copyStoreFiles(path, join(home, 'copy'), true)).toBe(true);
    expect(readdirSync(join(home, 'copy')).sort()).toEqual(Object.keys(store).sort());
    const time = (file: string) => statSync(file, { bigint: true }).mtimeNs;
    expect(time(join(home, 'copy', 'sessions.sqlite'))).toBe(time(path));
  });

  test('where nothing can be cloned: a real copy, or none when nothing would ever be put back', () => {
    const home = root();
    files(join(home, 'state'), store);
    const path = join(home, 'state', 'sessions.sqlite');
    const cannot = () => false;
    expect(copyStoreFiles(path, join(home, 'skipped'), true, cannot)).toBe(false);
    expect(existsSync(join(home, 'skipped'))).toBe(false);
    expect(copyStoreFiles(path, join(home, 'copied'), false, cannot)).toBe(true);
    expect(readFileSync(join(home, 'copied', 'sessions.sqlite'), 'utf8')).toBe('main');
  });

  test('put back: the one there goes aside with its -wal, so that it still opens', () => {
    const home = root();
    files(join(home, 'copy'), { 'sessions.sqlite': 'old', 'sessions.sqlite.clean': 'mark' });
    files(join(home, 'state'), store);
    const path = join(home, 'state', 'sessions.sqlite');
    expect(putStoreBack({ path, copy: 'copy', migrations: 1 }, home, 'T')).toBe(`${path}.failed-T`);
    expect(readdirSync(join(home, 'state')).sort()).toEqual([
      'sessions.sqlite',
      'sessions.sqlite.clean',
      'sessions.sqlite.failed-T',
      'sessions.sqlite.failed-T-wal',
    ]);
    expect(readFileSync(path, 'utf8')).toBe('old');
  });

  test('a copy that is not whole: refused with the store still in its place', () => {
    const home = root();
    files(join(home, 'copy'), { 'sessions.sqlite-wal': 'wal' });
    files(join(home, 'state'), store);
    const path = join(home, 'state', 'sessions.sqlite');
    expect(() => putStoreBack({ path, copy: 'copy', migrations: 1 }, home, 'T')).toThrow('没有 sessions.sqlite');
    expect(readdirSync(join(home, 'state')).sort()).toEqual(Object.keys(store).sort());
  });

  test('there was no store before: the new one goes aside and none takes its place', () => {
    const home = root();
    files(join(home, 'copy'), {});
    files(join(home, 'state'), store);
    const path = join(home, 'state', 'sessions.sqlite');
    putStoreBack({ path, copy: 'copy', migrations: 0 }, home, 'T');
    expect(existsSync(path)).toBe(false);
  });
});

test('how long to wait: a minute more for each GB that is migrated', () => {
  const gb = 1024 ** 3;
  expect(waitSeconds(60, 3 * gb, true)).toBe(240);
  expect(waitSeconds(60, 3 * gb, false)).toBe(60);
  expect(waitSeconds(60, gb / 2, true)).toBe(90);
  expect(waitSeconds(60, 0, true)).toBe(60);
});

test('disk: what goes on each volume, how much is missing', () => {
  const mb = 1024 ** 2;
  const free: Record<string, { id: string; free: number }> = {
    '/home/data': { id: '1', free: 100 * mb },
    '/home': { id: '1', free: 100 * mb },
    '/big/state': { id: '2', free: 1000 * mb },
  };
  const volume = (dir: string) => free[dir]!;
  const needs = [
    { dir: '/home/data', bytes: 80 * mb, what: '两份库' },
    { dir: '/big/state', bytes: 500 * mb, what: '一份会话数据' },
    { dir: '/home', bytes: 20 * mb, what: '程序' },
  ];
  expect(diskProblem(needs, volume)).toBeUndefined();
  expect(diskProblem([...needs, { dir: '/home', bytes: 30 * mb, what: '升级前的会话数据' }], volume)).toEqual({
    missing: 30 * mb,
    message:
      '磁盘不够：升级要 130.0 MiB（两份库 80.0 MiB、程序 20.0 MiB、升级前的会话数据 30.0 MiB），/home/data 所在的磁盘只剩 100.0 MiB，还差 30.0 MiB。先腾出空间',
  });
});
