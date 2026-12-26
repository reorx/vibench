// `vibench rollback` and the recovery of an upgrade cut short (spec C3): with the tables unchanged the
// database stays as it is; with them changed the upgrade's snapshot comes back and the loss is spelled out;
// an upgrade that died in a phase is undone by `upgrade --recover` (or rollback), also after the new Server
// has migrated. Fake packages, their services in this process (support/instant.ts); one that died also with the real
// service-run.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readState } from '../../src/admin/state.ts';
import { recover, rollback } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { fixedSystem } from './support/context.ts';
import { readDb } from './support/fake-package.ts';
import { failureOf, healthy, installedHost } from './support/host.ts';
import { instantInstalled } from './support/instant.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-rb-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

const B = '0.16.0-local.202611130002';

/** The fake Server keeps its data in memory only at start: rows written now are "written since the upgrade". */
function addRow(home: string, row: string): void {
  const file = join(home, 'data', 'vibench.sqlite');
  const db = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...db, rows: [...db.rows, row] }));
}

describe('rollback', () => {
  test('back to a version signed by someone else: not refused, one line says so (P19)', async () => {
    const A = '0.16.0-local.202611130001';
    // A's own copy is signed by a team; what bin/ holds and the new package are ad-hoc.
    const system = fixedSystem({
      signature: (file) => ({
        signature: file.includes(`/versions/${A}/`)
          ? { identifier: 'dev.vibench.cli', authority: 'Developer ID Application: Someone (ABCDE12345)', teamId: 'ABCDE12345' }
          : { identifier: 'vibench-55aa', authority: 'adhoc', teamId: null },
        unreadable: null,
        invalid: null,
      }),
    });
    const host = await instantInstalled(root(), { system });
    try {
      await upgrade(host.ctx, { from: host.build({ version: B, migrations: 2 }).archive, yes: true, force: false });
      expect(host.io.stderr).toContain('新旧都没签名：每次升级后隐私授权都要重新点。');
      await rollback(host.ctx, { yes: true });
      expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${A}`);
      expect(host.io.stderr).toContain(
        `注意：${A} 的程序是团队 ABCDE12345 签名的，现在的是 ad-hoc：回去之后 macOS 的隐私授权（文稿、桌面、iCloud 云盘等位置的访问）可能要在这台 Mac 前重新给。`,
      );
    } finally {
      await host.services.stopAll();
    }
  });

  test('the tables did not change: back to the previous version, the database as it is now', async () => {
    const host = await instantInstalled(root());
    try {
      await upgrade(host.ctx, { from: host.build({ version: B, migrations: 2 }).archive, yes: true, force: false });
      addRow(host.home, 'c');
      await rollback(host.ctx, { yes: true });
      const { paths } = host.ctx;
      expect(readlinkSync(paths.current)).toBe(`versions/${host.a.version}`);
      expect(readlinkSync(paths.previous)).toBe(`versions/${B}`);
      expect(readFileSync(join(paths.bin, 'vibench.version'), 'utf8')).toBe(`${host.a.version}\n`);
      expect(readDb(host.home)).toEqual({ migrations: 2, rows: ['a', 'b', 'c'] });
      expect(host.io.stdout).toContain('表结构没变，库没有动');
      const before = readdirSync(paths.backups).filter((name) => name.startsWith('before-rollback-'));
      expect(before).toHaveLength(1);
      expect(
        readState(paths).history.map((entry) => [entry.kind, entry.from, entry.to, entry.restored ?? null]),
      ).toEqual([
        ['upgrade', host.a.version, B, null],
        ['rollback', B, host.a.version, null],
      ]);
      expect(await healthy(host.ctx)).toBe(true);
    } finally {
      await host.services.stopAll();
    }
  });

  test('the tables changed: the upgrade snapshot comes back, the loss is said and the database it leaves kept', async () => {
    const host = await instantInstalled(root());
    try {
      await upgrade(host.ctx, { from: host.build({ version: B, migrations: 3 }).archive, yes: true, force: false });
      addRow(host.home, 'written after the upgrade');
      await rollback(host.ctx, { yes: true });
      const { paths } = host.ctx;
      expect(readlinkSync(paths.current)).toBe(`versions/${host.a.version}`);
      expect(readDb(host.home)).toEqual({ migrations: 2, rows: ['a', 'b'] });
      const [snapshot] = readdirSync(paths.backups).filter((name) => /^\d{8}T/.test(name));
      const at = JSON.parse(readFileSync(join(paths.backups, snapshot!, 'backup.json'), 'utf8')).at;
      const [before] = readdirSync(paths.backups).filter((name) => name.startsWith('before-rollback-'));
      expect(host.io.stderr).toContain(`要把库恢复成升级到 ${B} 之前的快照（${at}）`);
      expect(host.io.stderr).toContain('快照之后写入的数据（Issue、会话、配置变更）会丢');
      expect(host.io.stderr).toContain(`丢失的库留在 ${join(paths.backups, before!)}`);
      expect(JSON.parse(readFileSync(join(paths.backups, before!, 'vibench.sqlite'), 'utf8'))).toEqual({
        migrations: 3,
        rows: ['a', 'b', 'written after the upgrade'],
      });
      expect(readState(paths).history.at(-1)).toMatchObject({ kind: 'rollback', restored: `backups/${snapshot}` });
      expect(await healthy(host.ctx)).toBe(true);
    } finally {
      await host.services.stopAll();
    }
  });

  test('nothing to go back to: no previous version, or its folder is gone', async () => {
    const host = await instantInstalled(root(), { running: false });
    await expect(rollback(host.ctx, { yes: true })).rejects.toThrow('没有上一个版本可以回去');
    const { symlinkSync } = await import('node:fs');
    symlinkSync('versions/0.15.0', host.ctx.paths.previous);
    await expect(rollback(host.ctx, { yes: true })).rejects.toThrow('上一个版本 0.15.0 的目录');
  });
});

describe('an upgrade cut short', () => {
  test('in switching: other commands refuse and say how; recover goes back to the old version', async () => {
    let crash = true;
    const host = await instantInstalled(root(), {
      hooks: { phase: (phase) => (crash && phase === 'switching' ? 'crash' : undefined) },
    });
    try {
      const b = host.build({ version: B, migrations: 3 });
      await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
        'interrupted at switching',
      );
      crash = false;
      const { paths } = host.ctx;
      expect(JSON.parse(readFileSync(paths.upgrade, 'utf8'))).toMatchObject({ kind: 'upgrade', phase: 'switching' });
      await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
        /上次的升级（.* → .*）在「switching」阶段中断了.*vibench upgrade --recover/,
      );
      await recover(host.ctx);
      expect(readlinkSync(paths.current)).toBe(`versions/${host.a.version}`);
      expect(readdirSync(paths.versions)).toEqual([host.a.version]);
      expect(readDb(host.home)).toEqual({ migrations: 2, rows: ['a', 'b'] });
      expect(existsSync(paths.upgrade)).toBe(false);
      expect(await healthy(host.ctx)).toBe(true);
      // And then the upgrade goes through.
      await upgrade(host.ctx, { from: b.archive, yes: true, force: false });
      expect(readlinkSync(paths.current)).toBe(`versions/${B}`);
    } finally {
      await host.services.stopAll();
    }
  });

  test('recover with nothing to recover says so', async () => {
    const host = await instantInstalled(root(), { running: false });
    await recover(host.ctx);
    expect(host.io.stdout).toContain('没有中断的升级或回滚');
  });
});

/** What the stand-in is measured by: these run on both. */
const HOSTS = [
  ['in processes', installedHost],
  ['in this process', instantInstalled],
] as const;

describe.concurrent.each(HOSTS)('an upgrade cut short, the services %s', (_where, hostOf) => {
  test('in starting, after the new Server migrated: rollback recovers, the snapshot comes back', async () => {
    const host = await hostOf(root(), {
      hooks: { phase: (phase) => (phase === 'starting' ? 'crash' : undefined) },
    });
    try {
      const b = host.build({ version: B, migrations: 3 });
      const failure = await failureOf(upgrade(host.ctx, { from: b.archive, yes: true, force: false }));
      expect(failure.message).toContain('interrupted at starting');
      // launchd had started the new Server before vibench died, which had the lock until then: it migrates, without
      // a copy of its own.
      writeFileSync(host.ctx.paths.lock, `${process.pid}\n`);
      await host.services.start('server');
      for (let i = 0; i < 100 && readDb(host.home).migrations !== 3; i++) await Bun.sleep(20);
      expect(readDb(host.home).migrations).toBe(3);
      rmSync(host.ctx.paths.lock);
      host.ctx.hooks = undefined;
      await rollback(host.ctx, { yes: true });
      const { paths } = host.ctx;
      expect(host.io.stderr).toContain(`现在回到 ${host.a.version}`);
      expect(readlinkSync(paths.current)).toBe(`versions/${host.a.version}`);
      expect(readDb(host.home)).toEqual({ migrations: 2, rows: ['a', 'b'] });
      expect(readdirSync(paths.data).filter((name) => name.startsWith('failed-'))).toHaveLength(1);
      expect(readdirSync(paths.data).filter((name) => name.includes('.bak'))).toEqual([]);
      expect(await healthy(host.ctx)).toBe(true);
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);
});
