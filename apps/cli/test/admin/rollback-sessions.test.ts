// The sessions of this Mac in `vibench rollback` (kb/plans/2026-12-23-in-app-update/transaction.md T11): a version that
// does not know the device store as it is gets the one from before the upgrade, or is not gone back to at all. And, as
// interrupt.test.ts for the upgrade: a rollback whose process dies anywhere leaves the whole version it came from, with
// what was written on it.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readMarker, readState, writeState } from '../../src/admin/state.ts';
import { recover, rollback } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { buildPackage, readDb, readStore, storePath, writeDb, writeStore } from './support/fake-package.ts';
import { installedOnce, instantHost } from './support/instant.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-rbs-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

const A = '0.16.0-local.202611130001';
const B = '0.16.0-local.202611130002';
const installed = installedOnce(
  join(work.path, 'installed'),
  buildPackage(join(work.path, 'a'), { version: A, migrations: 2, deviceMigrations: 4 }),
);
const migrating = [
  { server: false, store: false },
  { server: true, store: false },
  { server: false, store: true },
  { server: true, store: true },
].map((what, i) => ({
  ...what,
  b: buildPackage(join(work.path, `b${i}`), {
    version: B,
    migrations: what.server ? 3 : 2,
    deviceMigrations: what.store ? 5 : 4,
  }),
}));

type Host = Awaited<ReturnType<typeof instantHost>>;
const before = { db: { migrations: 2, rows: ['a'] }, store: { migrations: 4, rows: ['s'] } };

/** Upgraded to `b`, and used since: a row more in both databases. */
async function used(b: (typeof migrating)[number]['b'], from = installed, databases = before, answers: string[] = []) {
  const host = await instantHost(root(), from, databases, { answers });
  await host.services.start('server');
  await host.services.start('dispatcher');
  await upgrade(host.ctx, { from: b.archive, yes: true, force: false });
  writeDb(host.home, { ...readDb(host.home), rows: ['a', 'later'] });
  writeStore(host.home, { ...readStore(host.home), rows: ['s', 'later'] });
  return host;
}
const crashAt = (host: Host, place: string | undefined) =>
  void (host.ctx.hooks = place === undefined ? undefined : { phase: (at) => (at === place ? 'crash' : undefined) });
const aside = (host: Host) => {
  const dir = dirname(storePath(host.home));
  return readdirSync(dir)
    .filter((name) => name.includes('.failed-'))
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')));
};
const copies = (host: Host) =>
  readdirSync(host.ctx.paths.backups).filter((name) => existsSync(join(host.ctx.paths.backups, name, 'device-store')));

function expectWhole(host: Host, version: string): void {
  const { paths } = host.ctx;
  expect(readlinkSync(paths.current)).toBe(`versions/${version}`);
  expect(readFileSync(paths.dispatcherBin, 'utf8')).toContain(`# ${version}\n`);
  expect(existsSync(paths.upgrade)).toBe(false);
  expect(existsSync(paths.lock)).toBe(false);
  expect([...host.services.running].sort()).toEqual(['dispatcher', 'server']);
}

describe.each(migrating)(
  'the version to leave has migrated the database: $server, the store: $store',
  ({ server, store, b }) => {
    test('goes back; what the old version does not know is the one from before the upgrade', async () => {
      const host = await used(b);
      try {
        const now = { db: readDb(host.home), store: readStore(host.home) };
        await rollback(host.ctx, { yes: true });
        expectWhole(host, A);
        expect(readDb(host.home)).toEqual(server ? before.db : now.db);
        expect(readStore(host.home)).toEqual(store ? before.store : now.store);
        expect(aside(host)).toEqual(store ? [now.store] : []);
        expect(copies(host).filter((name) => name.startsWith('before-rollback-'))).toEqual([]);
        const said = `${A} 不认识现在的会话数据（有 5 条迁移，它只认 4 条）：要把本机的会话数据换回升级到 ${B} 之前的`;
        if (store) {
          expect(host.io.stderr).toContain(said);
          expect(host.io.stderr).toContain('那之后新开的会话不能接着聊；原有的会话可以接着聊，但那之后的对话会从页面上消失。');
        }
        else expect(host.io.stderr).not.toContain('会话数据');
        expect(readState(host.ctx.paths).history.at(-1)).not.toHaveProperty('deviceStores');
      } finally {
        host.services.stopAll();
      }
    });

    const PLACES = ['stopping', 'snapshotting', 'switching', 'store-replaced', 'database-replaced', 'starting'];
    const UNDOING = [undefined, 'reverting', 'stores-restored', 'database-restored', 'switched-back'];
    // Killed twice only where there is most to put back; the upgrade has every combination (interrupt.test.ts).
  test.each(PLACES.flatMap((place) => (server && store ? UNDOING : [undefined]).map((again) => [place, again] as const)))(
      'killed in %s, the recovery in %s: back on the version it came from, with everything written on it',
      async (place, again) => {
        const host = await used(b);
        try {
          const now = { db: readDb(host.home), store: readStore(host.home) };
          crashAt(host, place);
          await expect(rollback(host.ctx, { yes: true })).rejects.toThrow(`interrupted at ${place}`);
          if (place === 'starting') {
            await host.services.start('server');
            await host.services.start('dispatcher');
          }
          crashAt(host, again);
          if (again) await expect(recover(host.ctx)).rejects.toThrow(`interrupted at ${again}`);
          crashAt(host, undefined);
          await recover(host.ctx);
          expectWhole(host, B);
          expect({ db: readDb(host.home), store: readStore(host.home) }).toEqual(now);
        } finally {
          host.services.stopAll();
        }
      },
    );
  },
);

test('undone only after its version had run on the older data and migrated it: what was there before the rollback is back', async () => {
  const host = await used(migrating[3]!.b, installed, before, ['y']);
  try {
    const now = { db: readDb(host.home), store: readStore(host.home) };
    crashAt(host, 'database-replaced');
    await expect(rollback(host.ctx, { yes: true })).rejects.toThrow('interrupted');
    crashAt(host, 'reverting');
    for (let i = 0; i < 3; i++) await expect(recover(host.ctx)).rejects.toThrow('interrupted');
    crashAt(host, undefined);
    // Given up: B is started on what is there, A's data, and brings it to its own number of migrations.
    await expect(recover(host.ctx)).rejects.toThrow('恢复了 3 次');
    expect([readDb(host.home).migrations, readStore(host.home).migrations]).toEqual([3, 5]);
    expect(readStore(host.home).rows).toEqual(['s']);
    await recover(host.ctx);
    expectWhole(host, B);
    expect({ db: readDb(host.home), store: readStore(host.home) }).toEqual(now);
  } finally {
    host.services.stopAll();
  }
});

describe('no going back when the sessions could not be used after', () => {
  test('the copy is gone: refused, nothing touched', async () => {
    const host = await used(migrating[2]!.b);
    try {
      const [name] = copies(host);
      rmSync(join(host.ctx.paths.backups, name!, 'device-store'), { recursive: true });
      const now = readStore(host.home);
      await expect(rollback(host.ctx, { yes: true })).rejects.toThrow(/没有这份副本.*不能回去/);
      expectWhole(host, B);
      expect(readStore(host.home)).toEqual(now);
      expect(readMarker(host.ctx.paths)).toBeUndefined();
    } finally {
      host.services.stopAll();
    }
  });

  // build.json of versions before this one does not say how many migrations the store has.
  const old = installedOnce(
    join(work.path, 'installed-old'),
    buildPackage(join(work.path, 'old'), { version: A, migrations: 2, deviceMigrations: null }),
  );
  const first = { db: before.db, store: { migrations: 1, rows: ['s'] } };
  const [same, migrated] = [1, 2].map((deviceMigrations) =>
    buildPackage(join(work.path, `to-${deviceMigrations}`), { version: B, migrations: 2, deviceMigrations }),
  );
  /** As the old version's own upgrade leaves it: no copy, none noted. */
  const withoutCopy = (host: Host) => {
    const { paths } = host.ctx;
    const state = readState(paths);
    writeState(paths, { ...state, history: state.history.map(({ deviceStores: _, ...entry }) => entry) });
  };

  test.each([
    ['not migrated since, no copy: goes back, the store as it is', same!, false, ['s', 'later']],
    ['not migrated since, with a copy: the same', same!, true, ['s', 'later']],
    ['migrated since, with a copy: the copy', migrated!, true, ['s']],
    ['migrated since, no copy: refused', migrated!, false, undefined],
  ])('a version that does not say what it knows — %s', async (_what, b, copy, rows) => {
    const host = await used(b, old, first);
    try {
      if (!copy) withoutCopy(host);
      if (rows) {
        await rollback(host.ctx, { yes: true });
        expectWhole(host, A);
        expect(readStore(host.home).rows).toEqual(rows);
      } else {
        await expect(rollback(host.ctx, { yes: true })).rejects.toThrow('升级之后改过格式');
        expectWhole(host, B);
      }
    } finally {
      host.services.stopAll();
    }
  });
});
