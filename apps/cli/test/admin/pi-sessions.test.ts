// Going back to a version from before Pi: the device store stays, and that version's Dispatcher opens no session at all
// when one of Pi is down as running in it, as after a crash (kb/plans/2026-12-25-pi-support/coordinator.md「回滚演练」).
// What is done to the store is tested with db-tools (apps/server); here when, and that it cannot make a change fail.
import { afterAll, afterEach, expect, test } from 'bun:test';
import { readdirSync, readlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { recover, rollback } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { tempDir } from '../support/run.ts';
import { buildPackage, readStore, storePath, writeStore, type FakePackage } from './support/fake-package.ts';
import { installedOnce, instantHost } from './support/instant.ts';

const work = tempDir('vb-pi-sessions-');
afterAll(() => work.remove());

const A = '1.5.0-local.202612250001';
const B = '1.6.0-local.202612250002';
const C = '1.6.0-local.202612250003';
const old = buildPackage(join(work.path, 'a'), { version: A, migrations: 2, deviceMigrations: 4 });
const withPi = buildPackage(join(work.path, 'b'), { version: B, migrations: 3, deviceMigrations: 4, colon: true });
const later = buildPackage(join(work.path, 'c'), { version: C, migrations: 3, deviceMigrations: 4, colon: true });

type Host = Awaited<ReturnType<typeof instantHost>>;
const hosts: Host[] = [];
afterEach(() => {
  for (const { services } of hosts.splice(0)) services.stopAll();
});

/** `next` over `first`; asked: who was asked to end sessions, of what, with what running and which version in place. */
async function updated(first: FakePackage, next: FakePackage, end = (rows: string[]) => rows.map(() => 'ended')) {
  const name = `${first.version}-${next.version}-${hosts.length}-${Math.random()}`;
  const db = { migrations: first === old ? 2 : 3, rows: ['a'] };
  const installed = installedOnce(join(work.path, `with-${name}`), first);
  const host = await instantHost(join(work.path, name), installed, { db, store: { migrations: 4, rows: ['running'] } });
  hosts.push(host);
  const asked: unknown[] = [];
  const { dbTools } = host.ctx.runtime;
  host.ctx.runtime.dbTools = (dir) => ({
    ...dbTools!(dir),
    endDeviceSessions(store, agent) {
      asked.push([
        dir.split('/').at(-1),
        store,
        agent,
        [...host.services.running],
        readlinkSync(host.ctx.paths.current),
      ]);
      const { rows, ...rest } = readStore(host.home);
      const after = end(rows);
      writeStore(host.home, { ...rest, rows: after });
      return { ended: after.filter((row, i) => row !== rows[i]).length };
    },
  });
  await upgrade(host.ctx, { from: next.archive, yes: true, force: false });
  expect(asked).toEqual([]);
  return { host, asked };
}
const crashAt = (host: Host, place: string | undefined) =>
  void (host.ctx.hooks = place === undefined ? undefined : { phase: (at) => (at === place ? 'crash' : undefined) });
/** By the program of the version with Pi, with nothing running, before the old one is in place. */
const once = (host: Host) => [[B, storePath(host.home), 'pi', [], `versions/${B}`]];

test('back to a version from before Pi: its sessions are ended first', async () => {
  const { host, asked } = await updated(old, withPi);
  await rollback(host.ctx, { yes: true });
  expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${A}`);
  expect(asked).toEqual(once(host));
  expect(readStore(host.home).rows).toEqual(['ended']);
});

test('back to one that has Pi: they are left to it', async () => {
  const { host, asked } = await updated(withPi, later);
  await rollback(host.ctx, { yes: true });
  expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${B}`);
  expect(asked).toEqual([]);
});

test('a store that cannot be read does not keep one from going back', async () => {
  const { host } = await updated(old, withPi, () => {
    throw new Error('file is not a database');
  });
  await rollback(host.ctx, { yes: true });
  expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${A}`);
  expect(host.io.stderr).toContain('file is not a database');
});

test('an update undone does the same: the new version may have been in use', async () => {
  const { host, asked } = await updated(old, withPi);
  await rollback(host.ctx, { yes: true });
  asked.length = 0;
  crashAt(host, 'starting');
  await expect(upgrade(host.ctx, { from: withPi.archive, yes: true, force: false })).rejects.toThrow(
    'interrupted at starting',
  );
  crashAt(host, undefined);
  await recover(host.ctx);
  expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${A}`);
  expect(asked).toEqual(once(host));
});

test.each([
  ['there were some: they are as they were', (rows: string[]) => rows.map(() => 'ended'), 1],
  ['there were none: the store stays in its place', (rows: string[]) => rows, 0],
])('a rollback undone goes back to the version with Pi. %s', async (_, end, replaced) => {
  const { host, asked } = await updated(old, withPi, end);
  crashAt(host, 'starting');
  await expect(rollback(host.ctx, { yes: true })).rejects.toThrow('interrupted at starting');
  crashAt(host, undefined);
  await recover(host.ctx);
  expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${B}`);
  expect(asked).toEqual(once(host));
  expect(readStore(host.home).rows).toEqual(['running']);
  const store = storePath(host.home);
  const aside = readdirSync(dirname(store)).filter((name) => name.startsWith('sessions.sqlite.failed-'));
  expect(aside).toHaveLength(replaced);
});
