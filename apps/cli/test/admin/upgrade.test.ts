// `vibench upgrade` (spec C3): the transaction on fake packages. Success, a package whose Server does not start, one that
// migrates and then fails, a preflight that fails, the downgrade guard, test packages and the same version. The first two
// also with the real service-run starting the fake Server and Dispatcher; the others in this process (support/instant.ts).
import { afterAll, describe, expect, test } from 'bun:test';
import { writeFileSync, existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { FileSignature } from '../../src/admin/signature.ts';
import { readState } from '../../src/admin/state.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { fixedSystem, SW_VERS } from './support/context.ts';
import { readDb, serverStarts, testRuntime } from './support/fake-package.ts';
import { failureOf, healthy, installedHost } from './support/host.ts';
import { instantInstalled, type InstantOptions } from './support/instant.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-up-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

const B = '0.16.0-local.202611130002';

test('stable pointer checks, refuses an incomplete download, upgrades and stops checking at the current version', async () => {
  let manifest: Record<string, unknown> = {};
  let data = new Uint8Array(0);
  let downloads = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === '/release.json') return Response.json(manifest);
      downloads++;
      return new Response(data);
    },
  });
  const host = await instantInstalled(root(), {
    env: { http_proxy: 'http://127.0.0.1:1', NO_PROXY: '', no_proxy: '' },
    config: { 'update.manifest_url': server.url.href + 'release.json' },
    system: {
      ...fixedSystem({
        signature(file) {
          const identifier = file.endsWith('.app')
            ? 'dev.vibench.host'
            : file.endsWith('dispatcher')
              ? 'dev.vibench.dispatcher'
              : 'dev.vibench.cli';
          return {
            invalid: null,
            unreadable: null,
            signature: { teamId: 'YU3FMV36N2', authority: 'Developer ID Application: T', identifier },
          };
        },
      }),
      run: () => ({ code: 0, stdout: '' }),
    },
  });
  try {
    const signing = { teamId: 'YU3FMV36N2', identity: 'Developer ID Application: T' };
    const b = host.build({ version: '1.2.3', signing, appVersion: '2' });
    manifest = {
      ...JSON.parse(readFileSync(b.release, 'utf8')),
      channel: 'stable',
      apiVersion: 45,
      tunnelVersion: 1,
      notes: 'a\u001bb',
    };
    const options = { yes: true, force: false };
    await upgrade(host.ctx, { ...options, check: true, json: true });
    expect(JSON.parse(host.io.stdout)).toEqual({
      current: host.a.version,
      latest: '1.2.3',
      available: true,
      affectsPhone: true,
      waiting: null,
    });
    manifest.minUpgradeFrom = '1.0.0';
    await expect(upgrade(host.ctx, options)).rejects.toThrow('1.0.0');
    delete manifest.minUpgradeFrom;
    expect(downloads).toBe(0);
    await expect(upgrade(host.ctx, options)).rejects.toThrow();
    expect(readdirSync(host.ctx.paths.run).filter((p) => p.startsWith('download-'))).toEqual([]);
    expect(host.services.starts.server).toBe(1);
    const withoutApp = host.build({ version: '1.2.2', signing });
    const good = manifest;
    manifest = { ...JSON.parse(readFileSync(withoutApp.release, 'utf8')), channel: 'stable' };
    data = new Uint8Array(readFileSync(withoutApp.archive));
    await expect(upgrade(host.ctx, options)).rejects.toThrow('缺少 Vibench.app');
    manifest = good;
    data = new Uint8Array(readFileSync(b.archive));
    data[0] = data[0]! ^ 1;
    await expect(upgrade(host.ctx, options)).rejects.toThrow('SHA-256');
    data[0] = data[0]! ^ 1;
    const original = host.ctx.system.run;
    host.ctx.system.run = (args) => ({ code: args.at(-1)?.endsWith('.app') ? 1 : 0, stdout: '' });
    await expect(upgrade(host.ctx, options)).rejects.toThrow('Vibench.app 签名');
    host.ctx.system.run = original;
    expect(host.services.starts.server).toBe(1);
    expect(host.io.stderr).not.toContain('会停掉 Dispatcher');
    await upgrade(host.ctx, options);
    expect(host.io.stdout).toContain('ab');
    expect(host.io.stdout).not.toContain('\u001b');
    await upgrade(host.ctx, options);
    // The empty answer at the start was asked for once more (support/context.ts `waits`).
    expect(downloads).toBe(6);
    expect(host.io.stderr).not.toContain('条会话在工作');
    expect(host.services.starts.server).toBe(2);
    expect(readState(host.ctx.paths).current).toBe('1.2.3');
  } finally {
    server.stop(true);
    await host.services.stopAll();
  }
});

/** What the stand-in is measured by: these run on both. */
const HOSTS = [
  ['in processes', installedHost],
  ['in this process', instantInstalled],
] as const;

describe.concurrent.each(HOSTS)('upgrade, the services %s', (_where, hostOf) => {
  test('success: stop, snapshot, switch, start with the new version; one copy of the database only', async () => {
    const host = await hostOf(root());
    try {
      const b = host.build({ version: B, migrations: 3 });
      await upgrade(host.ctx, { from: b.archive, yes: true, force: false });
      const { paths } = host.ctx;
      expect(readlinkSync(paths.current)).toBe(`versions/${B}`);
      expect(readlinkSync(paths.previous)).toBe(`versions/${host.a.version}`);
      expect(readFileSync(join(paths.bin, 'vibench.version'), 'utf8')).toBe(`${B}\n`);
      expect(readFileSync(join(paths.bin, 'vibench-dispatcher.version'), 'utf8')).toBe(`${B}\n`);
      expect(readFileSync(join(paths.bin, 'vibench'), 'utf8')).toContain(`fake vibench ${B}`);
      // Migrated by the new Server, no data lost, and no .bak of its own: the upgrade's snapshot is the copy.
      expect(readDb(host.home)).toEqual({ migrations: 3, rows: ['a', 'b'] });
      expect(readdirSync(paths.data).filter((name) => name.includes('.bak'))).toEqual([]);
      const starts = serverStarts(host.home);
      expect(starts.map((start) => start.version)).toEqual([host.a.version, B]);
      if (hostOf === installedHost) {
        // What a real service-run gives the Server.
        expect(starts.map((start) => start.migrationBackup)).toEqual([null, 'off']);
        // The installed host's Server has the agent key and no shared secret (T9).
        expect(starts.every((start) => start.agentKey && start.dispatcherSecret === null)).toBe(true);
      }
      const [snapshot] = readdirSync(paths.backups);
      expect(snapshot).toMatch(new RegExp(`^\\d{8}T\\d{6}\\.\\d{3}Z-${host.a.version.replaceAll('.', '\\.')}$`));
      expect(readdirSync(join(paths.backups, snapshot!)).sort()).toEqual([
        'backup.json',
        'config.toml',
        'device-store',
        'dispatcher.toml',
        'vibench.sqlite',
      ]);
      expect(JSON.parse(readFileSync(join(paths.backups, snapshot!, 'vibench.sqlite'), 'utf8')).migrations).toBe(2);
      expect(JSON.parse(readFileSync(join(paths.backups, snapshot!, 'backup.json'), 'utf8'))).toMatchObject({
        kind: 'upgrade',
        from: host.a.version,
        fromBuild: host.a.build,
        to: B,
        migrations: 2,
      });
      expect(readState(paths)).toMatchObject({
        current: B,
        previous: host.a.version,
        history: [{ kind: 'upgrade', from: host.a.version, to: B, snapshot: `backups/${snapshot}` }],
      });
      expect(existsSync(paths.upgrade)).toBe(false);
      expect(existsSync(paths.lock)).toBe(false);
      expect(readdirSync(paths.run).filter((name) => name.startsWith('precheck'))).toEqual([]);
      expect(readdirSync(paths.versions).sort()).toEqual([host.a.version, B]);
      expect(await healthy(host.ctx)).toBe(true);
      expect(host.io.stdout).toContain(`已升级到 ${B}`);
      expect(host.io.stderr).toContain('会停掉 Dispatcher，结束所有正在进行的会话');
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('a package whose Server does not start (--test-break): back to the old version, database untouched', async () => {
    const host = await hostOf(root(), {
      config: { 'service.health_seconds': '2' },
      env: { VIBENCH_ALLOW_TEST_PACKAGE: '1' },
    });
    try {
      const b = host.build({ version: B, migrations: 3, start: 'exit', testOnly: true });
      const failure = await failureOf(upgrade(host.ctx, { from: b.archive, yes: true, force: false }));
      expect(failure.message).toContain('升级没有成功（Server 2 秒内没有起来');
      const { paths } = host.ctx;
      expect(host.io.stderr).toContain('!!! 警告：');
      expect(host.io.stderr).toContain('VIBENCH_ALLOW_TEST_PACKAGE=1');
      expect(readlinkSync(paths.current)).toBe(`versions/${host.a.version}`);
      expect(existsSync(paths.previous)).toBe(false);
      expect(readFileSync(join(paths.bin, 'vibench.version'), 'utf8')).toBe(`${host.a.version}\n`);
      expect(readdirSync(paths.versions)).toEqual([host.a.version]);
      expect(readDb(host.home)).toEqual({ migrations: 2, rows: ['a', 'b'] });
      expect(readdirSync(paths.data)).toEqual(['vibench.sqlite']);
      expect(existsSync(paths.upgrade)).toBe(false);
      expect(host.io.stderr).toContain(`已回到 ${host.a.version}，服务正常`);
      expect(await healthy(host.ctx)).toBe(true);
      expect(serverStarts(host.home).map((start) => start.version)).toEqual([host.a.version, B, host.a.version]);
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);
});

describe('upgrade', () => {
  test('proxy alone does not require a Dispatcher to come online', async () => {
    const host = await instantInstalled(root(), { running: false });
    try {
      writeFileSync(host.ctx.paths.dispatcherToml, 'claude_proxy = "none"\n');
      const b = host.build({ version: B });
      await upgrade(host.ctx, { from: b.archive, yes: true, force: false });
      expect(readlinkSync(host.ctx.paths.current)).toContain(B);
      expect(host.services.loaded('dispatcher')).toBe(false);
    } finally {
      await host.services.stopAll();
    }
  });

  test('below macOS 15: refused before anything is downloaded, unpacked or stopped; --check still answers', async () => {
    let requests = 0;
    let manifest: unknown;
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => (requests++, Response.json(manifest)) });
    const host = await instantInstalled(root(), {
      system: fixedSystem({ outputs: { [SW_VERS]: '14.8.3' } }),
      config: { 'update.manifest_url': server.url.href + 'release.json' },
      running: false,
    });
    try {
      const b = host.build({ version: '1.2.3', migrations: 3 });
      manifest = { ...JSON.parse(readFileSync(b.release, 'utf8')), channel: 'stable' };
      const tree = () => readdirSync(host.home, { recursive: true }).sort();
      const before = tree();
      for (const from of [undefined, b.archive])
        for (const force of [false, true])
          await expect(upgrade(host.ctx, { from, yes: true, force })).rejects.toThrow(
            new Error('Vibench 需要 macOS 15 或更新版本，这台是 macOS 14.8.3'),
          );
      expect(requests).toBe(0);
      expect(tree()).toEqual(before);
      await upgrade(host.ctx, { check: true, json: true, yes: false, force: false });
      expect(JSON.parse(host.io.stdout)).toMatchObject({ latest: '1.2.3', available: true });
    } finally {
      server.stop(true);
    }
  });

  test('a Server that migrates and then fails: the snapshot goes back, the migrated database is kept aside', async () => {
    const host = await instantInstalled(root());
    try {
      const b = host.build({ version: B, migrations: 3, start: 'migrate-then-exit' });
      await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow('已退回');
      const { paths } = host.ctx;
      expect(readlinkSync(paths.current)).toBe(`versions/${host.a.version}`);
      expect(readDb(host.home)).toEqual({ migrations: 2, rows: ['a', 'b'] });
      const failed = readdirSync(paths.data).filter((name) => name.startsWith('failed-'));
      expect(failed).toHaveLength(1);
      expect(JSON.parse(readFileSync(join(paths.data, failed[0]!, 'vibench.sqlite'), 'utf8')).migrations).toBe(3);
      expect(host.io.stderr).toContain(`改动过的库留在 ${join(paths.data, failed[0]!)}`);
      expect(await healthy(host.ctx)).toBe(true);
    } finally {
      await host.services.stopAll();
    }
  });

  test('a preflight that fails (the new migrations fail on a copy): nothing stopped or changed, the copy removed', async () => {
    const host = await instantInstalled(root(), { ownDbTools: true });
    try {
      const b = host.build({ version: B, migrations: 3, brokenMigration: true });
      await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
        /在库的拷贝上演练新版本的迁移失败.*_broken: no such table/,
      );
      const { paths } = host.ctx;
      expect(readdirSync(paths.versions)).toEqual([host.a.version]);
      expect(readdirSync(paths.run).filter((name) => name.startsWith('precheck'))).toEqual([]);
      expect(existsSync(paths.upgrade)).toBe(false);
      expect(existsSync(paths.backups)).toBe(false);
      expect(serverStarts(host.home)).toHaveLength(1);
      expect(host.services.starts).toEqual({ server: 1, dispatcher: 1 });
      expect(host.io.stderr).not.toContain('会停掉 Dispatcher');
    } finally {
      await host.services.stopAll();
    }
  });
});

describe('upgrade refuses before changing anything', () => {
  test('a package with fewer migrations than the database has, --force or not', async () => {
    const host = await instantInstalled(root(), {
      installed: { migrations: 3 },
      db: { migrations: 3, rows: [] },
      running: false,
    });
    const b = host.build({ version: B, migrations: 2 });
    for (const force of [false, true])
      await expect(upgrade(host.ctx, { from: b.archive, yes: true, force })).rejects.toThrow(
        `${B} 比现在的库旧：库已经有 3 条迁移，${B} 只有 2 条`,
      );
    expect(readdirSync(host.ctx.paths.versions)).toEqual([host.a.version]);
  });

  test('a test package without VIBENCH_ALLOW_TEST_PACKAGE', async () => {
    const host = await instantInstalled(root(), { running: false });
    const b = host.build({ version: B, migrations: 2, start: 'exit', testOnly: true });
    await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
      'VIBENCH_ALLOW_TEST_PACKAGE=1',
    );
    expect(readdirSync(host.ctx.paths.versions)).toEqual([host.a.version]);
  });

  test('the version already current, unless --force; another package under the same version never', async () => {
    const host = await instantInstalled(root(), { running: false });
    await expect(upgrade(host.ctx, { from: host.a.archive, yes: true, force: false })).rejects.toThrow(
      `已经是 ${host.a.version} 了`,
    );
    const other = join(work.path, `other-${count}`);
    const { buildPackage } = await import('./support/fake-package.ts');
    const twin = buildPackage(other, { version: host.a.version, migrations: 3 });
    await expect(upgrade(host.ctx, { from: twin.archive, yes: true, force: true })).rejects.toThrow('已经有另一个也叫');
    expect(readdirSync(host.ctx.paths.versions)).toEqual([host.a.version]);
  });

  test('without --yes and nobody at a terminal to confirm', async () => {
    const host = await instantInstalled(root(), { interactive: false, running: false });
    const b = host.build({ version: B, migrations: 2 });
    await expect(upgrade(host.ctx, { from: b.archive, yes: false, force: false })).rejects.toThrow('要继续就加 --yes');
    expect(readdirSync(host.ctx.paths.versions)).toEqual([host.a.version]);
  });

  test('answered no at the terminal', async () => {
    const host = await instantInstalled(root(), { answers: ['n'], running: false });
    const b = host.build({ version: B, migrations: 2 });
    await expect(upgrade(host.ctx, { from: b.archive, yes: false, force: false })).rejects.toThrow(
      '没有确认，什么都没有改',
    );
    expect(readdirSync(host.ctx.paths.versions)).toEqual([host.a.version]);
  });
});

const T = 'ABCDE12345';
const U = 'ZZZZZ99999';
const signedBy =
  (teamId: string | null) =>
  (file: string): FileSignature => ({
    signature: teamId
      ? {
          identifier: file.endsWith('dispatcher') ? 'dev.vibench.dispatcher' : 'dev.vibench.cli',
          authority: `Developer ID Application: Someone (${teamId})`,
          teamId,
        }
      : { identifier: 'vibench-55aa', authority: 'adhoc', teamId: null },
    unreadable: null,
    invalid: null,
  });
const signing = (teamId: string) => ({ identity: `Developer ID Application: Someone (${teamId})`, teamId });

/**
 * codesign's answers: the installed bin/vibench by `current`, the unpacked new package (versions/.incoming-*) by
 * `incoming`. Records which files were asked about, and which programs of the new package ran.
 */
async function signedHost(
  current: string | null,
  incoming: (file: string) => FileSignature,
  more: InstantOptions = {},
) {
  const asked: string[] = [];
  const system = fixedSystem({
    signature: (file) => {
      asked.push(file);
      return file.includes('/versions/.incoming-') ? incoming(file) : signedBy(current)(file);
    },
  });
  const host = await instantInstalled(root(), { system, ...more });
  const ran: string[] = [];
  host.ctx.runtime = { ...host.ctx.runtime, binary: (path) => (ran.push(path), testRuntime.binary(path)) };
  return { ...host, asked, ran };
}

describe('upgrade checks who signed the new package (P19)', () => {
  test('another team: refused before the new bin/vibench runs; nothing stopped, switched or snapshotted', async () => {
    const host = await signedHost(T, signedBy(U));
    try {
      const b = host.build({ version: B, migrations: 3, signing: signing(U) });
      await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
        `没有升级：新包 ${B} 的程序由团队 ${U} 签名，现在装的是团队 ${T} 签名的。`,
      );
      const { paths } = host.ctx;
      // The installed bin/vibench and both new programs were asked about.
      expect(host.asked[0]).toBe(join(paths.bin, 'vibench'));
      expect(
        host.asked
          .slice(1)
          .map((file) => file.split('/').slice(-2).join('/'))
          .sort(),
      ).toEqual(['bin/vibench', 'bin/vibench-dispatcher']);
      expect(host.ran.filter((path) => path.includes('.incoming-'))).toEqual([]);
      expect(readdirSync(paths.versions)).toEqual([host.a.version]);
      expect(readlinkSync(paths.current)).toBe(`versions/${host.a.version}`);
      expect(readFileSync(join(paths.bin, 'vibench.version'), 'utf8')).toBe(`${host.a.version}\n`);
      expect(existsSync(paths.backups)).toBe(false);
      expect(existsSync(paths.upgrade)).toBe(false);
      expect(readDb(host.home)).toEqual({ migrations: 2, rows: ['a', 'b'] });
      expect(host.services.starts).toEqual({ server: 1, dispatcher: 1 });
      expect(host.io.stderr).not.toContain('会停掉 Dispatcher');
      expect(await healthy(host.ctx)).toBe(true);
    } finally {
      await host.services.stopAll();
    }
  });

  test('VIBENCH_ALLOW_SIGNER_CHANGE=1 lets it through with a warning; --force does not', async () => {
    const refused = await signedHost(T, signedBy(null), { running: false });
    const b = refused.build({ version: B, migrations: 2 });
    await expect(upgrade(refused.ctx, { from: b.archive, yes: true, force: true })).rejects.toThrow(
      `没有升级：新包 ${B} 的程序没有 Developer ID 签名（ad-hoc），现在装的是团队 ${T} 签名的。`,
    );
    expect(readdirSync(refused.ctx.paths.versions)).toEqual([refused.a.version]);

    const host = await signedHost(T, signedBy(null), { env: { VIBENCH_ALLOW_SIGNER_CHANGE: '1' } });
    try {
      await upgrade(host.ctx, { from: host.build({ version: B, migrations: 2 }).archive, yes: true, force: false });
      expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${B}`);
      expect(host.io.stderr).toContain(
        `!!! 警告：签名者变了（${T} → ad-hoc），因为设了 VIBENCH_ALLOW_SIGNER_CHANGE=1 才继续。`,
      );
    } finally {
      await host.services.stopAll();
    }
  });

  test('a broken signature is refused even with the variable; the same team passes without a word', async () => {
    const broken = await signedHost(T, (file) => ({ ...signedBy(T)(file), invalid: `${file}: invalid signature` }), {
      running: false,
      env: { VIBENCH_ALLOW_SIGNER_CHANGE: '1' },
    });
    const b = broken.build({ version: B, migrations: 2, signing: signing(T) });
    await expect(upgrade(broken.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
      /没有升级：新包的 bin\/vibench(-dispatcher)? 签名校验不过（codesign：.*invalid signature）：包被改过或损坏。/,
    );
    expect(readdirSync(broken.ctx.paths.versions)).toEqual([broken.a.version]);

    const same = await signedHost(T, signedBy(T));
    try {
      await upgrade(same.ctx, {
        from: same.build({ version: B, migrations: 2, signing: signing(T) }).archive,
        yes: true,
        force: false,
      });
      expect(readlinkSync(same.ctx.paths.current)).toBe(`versions/${B}`);
      expect(same.io.stderr).not.toContain('签名');
      expect(same.io.stderr).not.toContain('授权');
    } finally {
      await same.services.stopAll();
    }
  });
});
