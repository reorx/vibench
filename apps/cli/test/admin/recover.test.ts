// `vibench upgrade --recover` beyond putting the old version back (interrupt.test.ts): an upgrade that was in fact done,
// a recovery that fails or is killed again and again, and what is asked of the person after one failed
// (kb/plans/2026-12-23-in-app-update/transaction.md T8, T9, T9a, T9b).
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LABELS, plistContent, plistPath, writePlist } from '../../src/admin/launchd.ts';
import { realRecovery } from '../../src/admin/recovery.ts';
import { readMarker, readState, writeMarker } from '../../src/admin/state.ts';
import { recover, rollback } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { buildPackage, readDb, readStore, storePath, writeDb } from './support/fake-package.ts';
import { installedOnce, instantHost } from './support/instant.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-rec-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

const A = '0.16.0-local.202611130001';
const B = '0.16.0-local.202611130002';
const installed = installedOnce(
  join(work.path, 'installed'),
  buildPackage(join(work.path, 'a'), { version: A, migrations: 2, deviceMigrations: 4 }),
);
const b = buildPackage(join(work.path, 'b'), { version: B, migrations: 3, deviceMigrations: 5 });
const before = { db: { migrations: 2, rows: ['a', 'b'] }, store: { migrations: 4, rows: ['s'] } };

type Host = Awaited<ReturnType<typeof instantHost>>;
const crashAt = (host: Host, place: string | undefined) =>
  void (host.ctx.hooks = place === undefined ? undefined : { phase: (at) => (at === place ? 'crash' : undefined) });

/** The upgrade to B dies at `place`; by then launchd had both new services up. */
async function cutShort(place: string, answers: string[] = [], options: { interactive?: boolean } = {}): Promise<Host> {
  const host = await instantHost(root(), installed, before, { answers, ...options });
  crashAt(host, place);
  await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(place);
  await host.services.start('server');
  await host.services.start('dispatcher');
  crashAt(host, undefined);
  return host;
}

/** The database's snapshot is away, so going back cannot succeed until it is there again. */
const hideSnapshot = (host: Host) => {
  const path = join(host.home, readMarker(host.ctx.paths)!.snapshot!, 'vibench.sqlite');
  renameSync(path, `${path}.away`);
  return () => renameSync(`${path}.away`, path);
};
const running = (host: Host) => [...host.services.running].sort();

/** The updater has tests of its own (updater.test.ts). */
const noUpdater = async () => false;

describe('an upgrade that was done but for its marker', () => {
  test('only the marker goes: the new version stays, with what was written since', async () => {
    const host = await cutShort('recorded');
    try {
      const { paths } = host.ctx;
      writeDb(host.home, { migrations: 3, rows: ['a', 'b', 'c'] });
      await recover(host.ctx);
      expect(readlinkSync(paths.current)).toBe(`versions/${B}`);
      expect(readDb(host.home)).toEqual({ migrations: 3, rows: ['a', 'b', 'c'] });
      expect(readStore(host.home).migrations).toBe(5);
      expect(existsSync(paths.upgrade)).toBe(false);
      expect(readState(paths)).toMatchObject({ current: B, previous: A });
      expect(readState(paths).history).toHaveLength(1);
      expect(running(host)).toEqual(['dispatcher', 'server']);
      expect(host.io.stdout).toContain(`上次的升级（${A} → ${B}）已经完成，只差清掉标记；现在是 ${B}`);
    } finally {
      host.services.stopAll();
    }
  });

  test('an earlier upgrade to the same version does not count as this one', async () => {
    const host = await cutShort('recorded');
    try {
      await recover(host.ctx);
      const again = () => upgrade(host.ctx, { from: b.archive, yes: true, force: true });
      await again();
      crashAt(host, 'starting');
      await expect(again()).rejects.toThrow('starting');
      crashAt(host, undefined);
      await recover(host.ctx);
      expect(host.io.stderr).toContain(`已回到 ${B}，服务正常`);
      expect(readState(host.ctx.paths).history.at(-1)).toMatchObject({ from: B, to: B, recovered: true });
    } finally {
      host.services.stopAll();
    }
  });
});

test('going back is noted once, for status; a rollback does not take it for an upgrade', async () => {
  const host = await cutShort('starting');
  try {
    crashAt(host, 'noted');
    await expect(recover(host.ctx)).rejects.toThrow('noted');
    crashAt(host, undefined);
    await recover(host.ctx);
    const { history, current } = readState(host.ctx.paths);
    expect(current).toBe(A);
    expect(history).toEqual([
      { kind: 'upgrade', from: A, to: B, snapshot: null, recovered: true, at: expect.any(String) },
    ]);
    await expect(rollback(host.ctx, { yes: true })).rejects.toThrow('没有上一个版本可以回去');
  } finally {
    host.services.stopAll();
  }
});

describe('a recovery that does not succeed', () => {
  test('fails: noted with the reason, both services run on the version whose program is there', async () => {
    const host = await cutShort('starting');
    try {
      const putBack = hideSnapshot(host);
      await expect(recover(host.ctx)).rejects.toThrow(/退回 .* 没有成功.*vibench upgrade --recover/s);
      const { paths } = host.ctx;
      expect(readMarker(paths)!.recovery).toEqual({
        attempts: 1,
        failedAt: expect.any(String),
        reason: expect.stringContaining('vibench.sqlite'),
      });
      expect(running(host)).toEqual(['dispatcher', 'server']);
      // Device store, database, programs: what stays knows both databases.
      expect(readlinkSync(paths.current)).toBe(`versions/${B}`);
      expect(readDb(host.home).migrations).toBe(3);
      putBack();
    } finally {
      host.services.stopAll();
    }
  });

  test('the same when it is the upgrade itself that fails and cannot go back', async () => {
    const host = await instantHost(root(), installed, before);
    try {
      const broken = buildPackage(join(work.path, `broken-${count}`), {
        version: '0.16.0-local.202611130009',
        migrations: 3,
        deviceMigrations: 5,
        start: 'migrate-then-exit',
      });
      host.ctx.hooks = { phase: (at) => (at === 'reverting' ? void hideSnapshot(host) : undefined) };
      await expect(upgrade(host.ctx, { from: broken.archive, yes: true, force: false })).rejects.toThrow(
        /升级失败，退回 .* 时也出错/,
      );
      expect(readMarker(host.ctx.paths)!.recovery).toMatchObject({ failedAt: expect.any(String) });
      expect(running(host)).toEqual(['dispatcher', 'server']);
    } finally {
      host.services.stopAll();
    }
  });

  test('killed three times: not tried a fourth, noted as failed; the services run', async () => {
    const host = await cutShort('starting');
    try {
      crashAt(host, 'reverting');
      for (let attempt = 1; attempt <= 3; attempt++) {
        await expect(recover(host.ctx)).rejects.toThrow('interrupted at reverting');
        expect(readMarker(host.ctx.paths)!.recovery).toEqual({ attempts: attempt });
      }
      await expect(recover(host.ctx)).rejects.toThrow('恢复了 3 次都没做完就中断了');
      expect(readMarker(host.ctx.paths)!.recovery).toMatchObject({ failedAt: expect.any(String) });
      expect(running(host)).toEqual(['dispatcher', 'server']);
    } finally {
      host.services.stopAll();
    }
  });
});

describe('after a recovery failed Vibench may have been used for days: the person decides', () => {
  /** Failed, repaired since, and used: a row more. */
  async function used(answers: string[], options: { interactive?: boolean } = {}): Promise<Host> {
    const host = await cutShort('starting', answers, options);
    const putBack = hideSnapshot(host);
    await expect(recover(host.ctx)).rejects.toThrow();
    putBack();
    writeDb(host.home, { migrations: 3, rows: ['a', 'b', 'later'] });
    return host;
  }

  test.each([
    ['--recover', recover],
    ['rollback', (ctx: Host['ctx']) => rollback(ctx, { yes: true })],
  ] as const)('%s without a terminal: refused, nothing touched', async (_what, run) => {
    const host = await used([], { interactive: false });
    try {
      const marker = readMarker(host.ctx.paths);
      await expect(run(host.ctx)).rejects.toThrow('要在终端里选');
      expect(readDb(host.home).rows).toEqual(['a', 'b', 'later']);
      expect(readMarker(host.ctx.paths)).toEqual(marker);
      expect(running(host)).toEqual(['dispatcher', 'server']);
    } finally {
      host.services.stopAll();
    }
  });

  test('neither 1 nor 2: nothing touched', async () => {
    const host = await used(['']);
    try {
      await expect(recover(host.ctx)).rejects.toThrow('没有选，什么都没有改');
      expect(readDb(host.home).rows).toEqual(['a', 'b', 'later']);
      expect(host.io.stderr).toContain('之后写入的数据（Issue、会话、配置变更）会丢');
    } finally {
      host.services.stopAll();
    }
  });

  test('1: back to the old version; what was written since is kept aside', async () => {
    const host = await used(['1']);
    try {
      await recover(host.ctx);
      const { paths } = host.ctx;
      expect(readlinkSync(paths.current)).toBe(`versions/${A}`);
      expect(readDb(host.home)).toEqual(before.db);
      expect(readStore(host.home)).toEqual(before.store);
      const aside = readdirSync(paths.data).find((name) => name.startsWith('failed-'))!;
      expect(JSON.parse(readFileSync(join(paths.data, aside, 'vibench.sqlite'), 'utf8')).rows).toContain('later');
      expect(existsSync(paths.upgrade)).toBe(false);
    } finally {
      host.services.stopAll();
    }
  });

  test('2: the new version stays as if the upgrade had gone through, and can still be rolled back', async () => {
    const host = await used(['2']);
    try {
      const { paths } = host.ctx;
      const { snapshot, deviceStores } = readMarker(paths)!;
      await recover(host.ctx);
      expect(readDb(host.home).rows).toEqual(['a', 'b', 'later']);
      expect(readState(paths)).toEqual({
        current: B,
        previous: A,
        history: [{ kind: 'upgrade', from: A, to: B, snapshot, deviceStores, at: expect.any(String) }],
      });
      expect(existsSync(paths.upgrade)).toBe(false);
      await rollback(host.ctx, { yes: true });
      expect(readlinkSync(paths.current)).toBe(`versions/${A}`);
      expect(readDb(host.home)).toEqual(before.db);
      expect(readStore(host.home)).toEqual(before.store);
    } finally {
      host.services.stopAll();
    }
  });

  test('staying is not offered while the new version does not run', async () => {
    const host = await used(['n']);
    try {
      await host.services.stop('dispatcher');
      await expect(recover(host.ctx)).rejects.toThrow('没有选，什么都没有改');
      expect(host.io.stderr).not.toContain(`2) 留在 ${B}`);
      expect(host.io.asked.at(-1)).toContain('[y/N]');
    } finally {
      host.services.stopAll();
    }
  });

  test('gone back to a second time and failed again: noted again, not lost', async () => {
    const host = await used(['1']);
    try {
      const marker = readMarker(host.ctx.paths)!;
      hideSnapshot(host);
      await expect(recover(host.ctx)).rejects.toThrow('没有成功');
      const again = readMarker(host.ctx.paths)!;
      expect(again.recovery).toMatchObject({ attempts: 1, failedAt: expect.any(String) });
      expect({ ...again, recovery: undefined, phase: undefined }).toEqual({
        ...marker,
        recovery: undefined,
        phase: undefined,
      });
    } finally {
      host.services.stopAll();
    }
  });
});

describe('launchd runs another installation under our label', () => {
  const foreign = (host: Host) => {
    const osHome = join(host.home, '..', 'other-user');
    const file = plistPath(osHome, LABELS.server);
    const home = join(osHome, '.vibench');
    writePlist(file, plistContent({ service: 'server', home, osHome, path: '/bin' }));
    host.ctx.launchctl.bootstrap(file);
    return `${LABELS.server} 属于另一份安装（${file}）`;
  };

  test('an upgrade and a rollback do not begin', async () => {
    const host = await instantHost(root(), installed, before);
    try {
      const { ctx } = host;
      await upgrade(ctx, { from: b.archive, yes: true, force: false });
      const said = foreign(host);
      const now = [readFileSync(ctx.paths.state, 'utf8'), readDb(host.home), readStore(host.home), running(host)];
      await expect(upgrade(ctx, { from: b.archive, yes: true, force: true })).rejects.toThrow(said);
      await expect(rollback(ctx, { yes: true })).rejects.toThrow(said);
      expect(readMarker(ctx.paths)).toBeUndefined();
      expect([readFileSync(ctx.paths.state, 'utf8'), readDb(host.home), readStore(host.home), running(host)]).toEqual(now);
    } finally {
      host.services.stopAll();
    }
  });

  test('a recovery puts nothing back under a Server it cannot stop', async () => {
    const host = await cutShort('starting');
    try {
      const said = foreign(host);
      const now = [readMarker(host.ctx.paths), readDb(host.home), readStore(host.home), running(host)];
      await expect(recover(host.ctx)).rejects.toThrow(said);
      expect([readMarker(host.ctx.paths), readDb(host.home), readStore(host.home), running(host)]).toEqual(now);
      host.ctx.launchctl.bootout(LABELS.server);
      await recover(host.ctx);
      expect(readDb(host.home)).toEqual(before.db);
    } finally {
      host.services.stopAll();
    }
  });
});

describe('what service-run has for it', () => {
  test('begins it in a process group of its own, with nothing of the service’s environment but the usual', async () => {
    const host = await cutShort('starting');
    try {
      const { ctx } = host;
      const said = join(host.home, 'said');
      rmSync(join(ctx.paths.bin, 'vibench'));
      writeFileSync(
        join(ctx.paths.bin, 'vibench'),
        `#!/bin/sh\necho to the log\n{ echo "$@"; [ $$ = $(ps -o pgid= -p $$) ] && echo own group; env; } > '${said}.tmp'\nmv '${said}.tmp' '${said}'\n`,
        { mode: 0o755 },
      );
      const { VIBENCH_LAUNCHCTL } = ctx.env;
      const env = { ...ctx.env, HOME: ctx.osHome, PATH: '/usr/bin:/bin', VIBENCH_HOME: host.home, CLAUDECODE: '1' };
      await realRecovery({ ...ctx, env }, noUpdater).begin();
      // A program run for the first time is scanned by macOS, a second or more on a busy machine.
      for (const until = Date.now() + 4500; !existsSync(said) && Date.now() < until; ) await Bun.sleep(10);
      const [args, group, ...vars] = readFileSync(said, 'utf8').trim().split('\n');
      expect([args, group]).toEqual(['upgrade --recover', 'own group']);
      expect(vars).toContain(`VIBENCH_HOME=${host.home}`);
      // Without it the recovery of a host in a temporary HOME would not know which launchd is its own.
      expect(VIBENCH_LAUNCHCTL).toBeTruthy();
      expect(vars).toContain(`VIBENCH_LAUNCHCTL=${VIBENCH_LAUNCHCTL}`);
      expect(vars.join('\n')).not.toContain('CLAUDECODE');
      expect(readFileSync(join(ctx.paths.logs, 'recover.log'), 'utf8')).toBe('to the log\n');
    } finally {
      host.services.stopAll();
    }
  });

  test('gives up on the record, but not over what a recovery noted itself, nor without a marker', async () => {
    const host = await cutShort('starting');
    try {
      const { paths } = host.ctx;
      const recovery = realRecovery(host.ctx, noUpdater);
      await recovery.giveUp('first');
      expect(readMarker(paths)!.recovery).toEqual({ attempts: 0, failedAt: expect.any(String), reason: 'first' });
      await recovery.giveUp('second');
      expect(readMarker(paths)!.recovery!.reason).toBe('first');
      expect(existsSync(paths.lock)).toBe(false);
      rmSync(paths.upgrade);
      await recovery.giveUp('third');
      expect(existsSync(paths.upgrade)).toBe(false);
    } finally {
      host.services.stopAll();
    }
  });

  test('says what must not be started: a database or a store that is gone, a database newer than the program', async () => {
    const host = await cutShort('starting');
    try {
      const { paths } = host.ctx;
      const { problem } = realRecovery(host.ctx, noUpdater);
      expect([problem('server'), problem('dispatcher')]).toEqual([undefined, undefined]);
      writeDb(host.home, { migrations: 9, rows: [] });
      expect(problem('server')).toContain(`库有 9 条迁移，现在的版本 ${B} 只认识 3 条`);
      rmSync(paths.database);
      expect(problem('server')).toContain('不见了');
      rmSync(storePath(host.home));
      expect(problem('dispatcher')).toContain('不见了');
    } finally {
      host.services.stopAll();
    }
  });
});

test('a marker written by an upgrade from before the store was copied: programs and database go back, and it says what did not', async () => {
  const host = await cutShort('starting');
  try {
    const { sessionsBefore: _, deviceStores: __, ...old } = readMarker(host.ctx.paths)!;
    writeMarker(host.ctx.paths, old);
    await expect(recover(host.ctx)).rejects.toThrow('本机的会话数据不能用（store_ahead）');
    expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${A}`);
    expect(readDb(host.home)).toEqual(before.db);
    expect(existsSync(host.ctx.paths.upgrade)).toBe(false);
  } finally {
    host.services.stopAll();
  }
});
