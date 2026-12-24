// An upgrade whose process dies, at every place it can die, once or once more while it is being undone: whatever was
// started by then, `upgrade --recover` leaves the whole old version. Program, database and device store belong to one
// version, with what was in them, and the marker is gone (kb/plans/2026-12-23-in-app-update/transaction.md,「中断测试」).
// The combinations are finite, so all of them run; services and db-tools are in this process (support/instant.ts).
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { recover } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { buildPackage, readDb, readStore, storePath, type FakePackage } from './support/fake-package.ts';
import { installedOnce, instantHost } from './support/instant.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-int-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

const A = '0.16.0-local.202611130001';
const installed = installedOnce(
  join(work.path, 'installed'),
  buildPackage(join(work.path, 'a'), { version: A, migrations: 2, deviceMigrations: 4 }),
);
const migrating = [
  { server: false, store: false },
  { server: true, store: false },
  { server: false, store: true },
  { server: true, store: true },
];
const packages = migrating.map(({ server, store }, i) =>
  buildPackage(join(work.path, `b${i}`), {
    version: `0.16.0-local.20261113001${i}`,
    migrations: server ? 3 : 2,
    deviceMigrations: store ? 5 : 4,
  }),
);

const PHASES = ['stopping', 'snapshotting', 'switching', 'starting'];
/** And the places between two steps of one that leave something different behind. */
const PLACES = [...PHASES, 'snapshotted', 'placed'];
/** The same of undoing it. */
const UNDOING = ['reverting', 'stores-restored', 'database-restored', 'switched-back'];

const before = { db: { migrations: 2, rows: ['a', 'b'] }, store: { migrations: 4, rows: ['s'] } };

type Host = Awaited<ReturnType<typeof instantHost>>;

/** The upgrade to `b` dies at `place`; in `starting` launchd had both new services up by then. */
async function cutShort(b: FakePackage, place: string): Promise<Host> {
  const host = await instantHost(root(), installed, before);
  host.ctx.hooks = { phase: (at) => (at === place ? 'crash' : undefined) };
  await host.services.start('server');
  await host.services.start('dispatcher');
  await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
    `interrupted at ${place}`,
  );
  if (place === 'starting') {
    await host.services.start('server');
    await host.services.start('dispatcher');
  }
  return host;
}

function expectWholeOldVersion(host: Host): void {
  const { paths } = host.ctx;
  expect(readlinkSync(paths.current)).toBe(`versions/${A}`);
  expect(existsSync(paths.previous)).toBe(false);
  expect(readdirSync(paths.versions)).toEqual([A]);
  for (const name of ['vibench', 'vibench-dispatcher'])
    expect(readFileSync(join(paths.bin, `${name}.version`), 'utf8')).toBe(`${A}\n`);
  expect(readFileSync(paths.dispatcherBin, 'utf8')).toContain(`# ${A}\n`);
  expect(readDb(host.home)).toEqual(before.db);
  expect(readStore(host.home)).toEqual(before.store);
  expect(existsSync(paths.upgrade)).toBe(false);
  expect(existsSync(paths.lock)).toBe(false);
  // Both services of the old version are up, and no copy of the store is left behind.
  expect([...host.services.running].sort()).toEqual(['dispatcher', 'server']);
  const kept = existsSync(paths.backups) ? readdirSync(paths.backups, { recursive: true }) : [];
  expect(kept.filter((name) => String(name).endsWith('device-store'))).toEqual([]);
}

describe.each(migrating.map((what, i) => ({ ...what, b: packages[i]! })))(
  'the new version migrates the database: $server, the device store: $store',
  ({ server, store, b }) => {
    test.each(PLACES)('killed in %s, then recovered', async (place) => {
      const host = await cutShort(b, place);
      try {
        // What this is about: the new version had really migrated what it migrates.
        if (place === 'starting') {
          expect(readDb(host.home).migrations).toBe(server ? 3 : 2);
          expect(readStore(host.home).migrations).toBe(store ? 5 : 4);
        }
        host.ctx.hooks = undefined;
        await recover(host.ctx);
        expectWholeOldVersion(host);
        // The one the new version had migrated is kept aside.
        const aside = readdirSync(join(storePath(host.home), '..')).filter((name) => name.includes('.failed-'));
        expect(aside).toHaveLength(place === 'starting' && store ? 1 : 0);
      } finally {
        host.services.stopAll();
      }
    });

    test.each(PHASES.flatMap((place) => UNDOING.map((again) => [place, again] as const)))(
      'killed in %s and again in %s, then recovered',
      async (place, again) => {
        const host = await cutShort(b, place);
        try {
          host.ctx.hooks = { phase: (at) => (at === again ? 'crash' : undefined) };
          await expect(recover(host.ctx)).rejects.toThrow(`interrupted at ${again}`);
          host.ctx.hooks = undefined;
          await recover(host.ctx);
          expectWholeOldVersion(host);
        } finally {
          host.services.stopAll();
        }
      },
    );
  },
);
