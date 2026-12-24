// `vibench uninstall` (spec C4): by default it removes the services and the programs and keeps the data and
// the host's identity (a copy of config.toml, with the agent key, goes to backups/); --purge-data --yes removes
// the home. It asks before ending the sessions and refuses a folder that is not a Vibench home. The
// LaunchAgents go through the real launchdServices and a fake launchctl.
import { afterAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  unlinkSync,
  rmSync,
  lstatSync,
  realpathSync,
} from 'node:fs';
import { withLock } from '../../src/admin/state.ts';
import { scriptedIO } from '../../src/admin/io.ts';
import { join } from 'node:path';
import { LABELS, plistPath, UPDATER_LABEL, updaterPlistContent } from '../../src/admin/launchd.ts';
import { launchdServices } from '../../src/admin/services.ts';
import { uninstall } from '../../src/admin/uninstall.ts';
import { testContext } from './support/context.ts';
import { installedHost } from './support/host.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-uninstall-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(realpathSync.native(work.path), String(++count));

/** An installed host whose services are LaunchAgents of a fake launchctl, both started. */
async function launchdHost(answers: string[] = [], interactive = true) {
  const host = await installedHost(root(), { running: false, answers, interactive });
  const { ctx } = host;
  ctx.services = launchdServices({
    home: ctx.home,
    osHome: ctx.osHome,
    launchctl: ctx.launchctl,
    path: '/usr/bin:/bin',
    binary: ctx.runtime.binary,
  });
  await ctx.services.start('server');
  await ctx.services.start('dispatcher');
  const log = () => readFileSync(join(host.launchctlDir, 'launchctl.log'), 'utf8');
  return { ...host, log };
}

describe.concurrent('vibench uninstall', () => {
  test('keeps the data and the identity, removes the services and the programs', async () => {
    const host = await launchdHost();
    const { ctx } = host;
    mkdirSync(ctx.paths.worktrees, { recursive: true });
    // Programs too, of this version for the devices of another platform.
    mkdirSync(join(ctx.paths.deviceBinaries, host.a.version, 'linux-x64'), { recursive: true });
    const config = readFileSync(ctx.paths.config, 'utf8');
    await uninstall(ctx, { purgeData: false, yes: true });
    for (const service of ['server', 'dispatcher'] as const) {
      expect(existsSync(plistPath(ctx.osHome, LABELS[service]))).toBe(false);
      expect(ctx.services.loaded(service)).toBe(false);
    }
    // The Dispatcher stops first.
    const log = host.log();
    expect(log.indexOf('bootout gui/501/com.vibench.dispatcher')).toBeLessThan(
      log.indexOf('bootout gui/501/com.vibench.server'),
    );
    expect(log).toContain('disable gui/501/com.vibench.server');
    expect(readdirSync(ctx.home).sort()).toEqual(['backups', 'data', 'dispatcher.toml', 'logs', 'worktrees']);
    const [saved] = readdirSync(ctx.paths.backups).filter((name) => name.startsWith('uninstall-'));
    expect(readFileSync(join(ctx.paths.backups, saved!, 'config.toml'), 'utf8')).toBe(config);
    expect(host.io.stdout).toContain('保留了');
    expect(host.io.stdout).toContain(`export PATH="${ctx.home}/bin:$PATH" 没有删`);
  }, 30_000);

  test('--purge-data --yes removes the home and says the identity is gone', async () => {
    const host = await launchdHost();
    await uninstall(host.ctx, { purgeData: true, yes: true });
    expect(existsSync(host.ctx.home)).toBe(false);
    expect(host.io.stdout).toContain('名额不会释放。这台 Mac 可以用原准入码重新加入');
  }, 30_000);

  test('asks first; refuses --purge-data without --yes, and a folder that is not a Vibench home', async () => {
    const no = await launchdHost(['n']);
    await expect(uninstall(no.ctx, { purgeData: false, yes: false })).rejects.toThrow('没有确认，什么都没有改');
    expect(no.ctx.services.loaded('dispatcher')).toBe(true);
    expect(existsSync(no.ctx.paths.current)).toBe(true);
    const script = await launchdHost([], false);
    await expect(uninstall(script.ctx, { purgeData: false, yes: false })).rejects.toThrow('要继续就加 --yes');
    await expect(uninstall(script.ctx, { purgeData: true, yes: false })).rejects.toThrow('--purge-data 会删掉整个目录');
    expect(existsSync(script.ctx.paths.current)).toBe(true);
    const elsewhere = join(root(), 'documents');
    mkdirSync(join(elsewhere, 'notes'), { recursive: true });
    const { ctx } = testContext(elsewhere);
    await expect(uninstall(ctx, { purgeData: true, yes: true })).rejects.toThrow('不像 Vibench 的目录');
    expect(existsSync(join(elsewhere, 'notes'))).toBe(true);
  }, 30_000);
});

const full = { full: true, purgeData: false, yes: false };
const fresh = (answers: string[] = []) => installedHost(root(), { running: false, answers });

test('preview and cancellation never lock, stop or edit. The final word must match exactly', async () => {
  const { ctx, io } = await fresh(['uninstall ']);
  mkdirSync(ctx.paths.worktrees);
  writeFileSync(join(ctx.paths.worktrees, 'draft'), 'work');
  await uninstall(ctx, { ...full, dryRun: true });
  expect(io.stdout).toContain('未检查是否已提交');
  expect(io.asked).toEqual([]);
  await expect(uninstall(ctx, full)).rejects.toThrow('没有确认');
  expect(existsSync(ctx.paths.run)).toBe(false);
  expect(existsSync(ctx.paths.database)).toBe(true);
  ctx.io = scriptedIO(['uninstall'], { interactive: false });
  await expect(uninstall(ctx, full)).rejects.toThrow('终端');
});

test('a changed plist or a different loaded executable blocks both services before any write', async () => {
  const { ctx, log } = await launchdHost(['uninstall']);
  const original = ctx.launchctl.print;
  ctx.launchctl.print = (label) =>
    label === LABELS.server ? { ...original(label)!, program: '/other' } : original(label);
  await expect(uninstall(ctx, full)).rejects.toThrow('归属');
  ctx.launchctl.print = original;
  const file = plistPath(ctx.osHome, LABELS.server);
  writeFileSync(file, readFileSync(file, 'utf8').replace('service-run', 'another'));
  await expect(uninstall(ctx, { purgeData: true, yes: true })).rejects.toThrow('归属');
  expect(log()).not.toContain('bootout');
});

/** What an update leaves: a job that is done and still loaded. */
function updaterOf(host: Awaited<ReturnType<typeof launchdHost>>, program = [`${host.ctx.paths.versions}/1.3.1/bin/vibench`, '__update']) {
  const { ctx } = host;
  const plist = join(ctx.paths.run, 'updater.plist');
  mkdirSync(ctx.paths.run, { recursive: true });
  const env = { HOME: ctx.osHome, VIBENCH_HOME: ctx.home };
  const args = [...program, 'run', 'restart', 'a1'];
  writeFileSync(plist, updaterPlistContent({ program: args, home: ctx.home, env, log: join(ctx.paths.logs, 'upgrade-a1.log') }));
  ctx.launchctl.bootstrap(plist);
  return plist;
}

test('the updater is stopped before the services it would start again, and leaves nothing', async () => {
  const host = await launchdHost();
  const plist = updaterOf(host);
  await uninstall(host.ctx, { purgeData: false, yes: true });
  const log = host.log();
  const stopped = [UPDATER_LABEL, LABELS.dispatcher, LABELS.server].map((label) => log.indexOf(`bootout gui/501/${label}`));
  expect(stopped).toEqual(stopped.toSorted((a, b) => a - b));
  expect(stopped[0]).toBeGreaterThan(0);
  expect(host.ctx.launchctl.print(UPDATER_LABEL)).toBeUndefined();
  expect(existsSync(plist)).toBe(false);
});

test('a job of that name that is not our updater stops everything before the first step', async () => {
  const host = await launchdHost();
  const other = join(root(), 'versions', '1.3.1', 'bin', 'vibench');
  updaterOf(host, [other, '__update']);
  await expect(uninstall(host.ctx, { purgeData: false, yes: true })).rejects.toThrow('归属');
  expect(host.log()).not.toContain('bootout');
});

test('timeout leaves the CLI and database intact, late exit alone cannot resume removal', async () => {
  const { ctx, log } = await launchdHost(['uninstall', 'uninstall']);
  const stop = ctx.launchctl.stop;
  ctx.launchctl.stop = async () => ({ wasLoaded: true, gone: false });
  await expect(uninstall(ctx, full)).rejects.toThrow('没有退出');
  expect(log()).not.toContain('disable');
  ctx.launchctl.stop = stop;
  await stop(LABELS.dispatcher);
  expect(existsSync(ctx.paths.database)).toBe(true);
  expect(existsSync(ctx.paths.cli)).toBe(true);
  await uninstall(ctx, full);
  expect(existsSync(ctx.home)).toBe(false);
});

test('refuses ambiguous roots, interrupted upgrade, redirected run, unknown purge entries and replaced lock', async () => {
  const { ctx } = await fresh();
  const purge = { yes: true, purgeData: true };
  writeFileSync(join(ctx.home, 'other'), 'keep');
  await expect(uninstall(ctx, purge)).rejects.toThrow('other');
  symlinkSync(ctx.osHome, ctx.paths.run);
  await expect(uninstall(ctx, full)).rejects.toThrow('run');
  unlinkSync(ctx.paths.run);
  await withLock(ctx.paths, async () => {
    await expect(uninstall(ctx, { yes: true, purgeData: false })).rejects.toThrow('正在运行');
    unlinkSync(ctx.paths.lock);
    writeFileSync(ctx.paths.lock, 'replacement');
  });
  expect(readFileSync(ctx.paths.lock, 'utf8')).toBe('replacement');
  unlinkSync(ctx.paths.lock);
  writeFileSync(ctx.paths.upgrade, '{}');
  await expect(uninstall(ctx, full)).rejects.toThrow('upgrade --recover');
  unlinkSync(ctx.paths.upgrade);
  unlinkSync(ctx.paths.current);
  await expect(uninstall(ctx, purge)).rejects.toThrow('安装');
});

test('dotfiles link and all-host credentials default to keep; only exact SSH grants removed', async () => {
  const { ctx, io } = await fresh(['', '', 'uninstall']);
  const link = join(ctx.osHome, '.zprofile'),
    target = join(ctx.osHome, 'dotfiles');
  const block = `# Vibench\nexport PATH="${ctx.home}/bin:$PATH"\n`;
  writeFileSync(target, block);
  symlinkSync(target, link);
  const cred = join(ctx.osHome, '.config/vibench');
  mkdirSync(cred, { recursive: true });
  const file = join(cred, 'credentials.json');
  const tokens = '{"one":{"token":"hidden"},"two":{"token":"secret"}}';
  writeFileSync(file, tokens);
  mkdirSync(join(ctx.osHome, '.ssh'));
  const keys = join(ctx.osHome, '.ssh/authorized_keys');
  const line = `restrict,command="'${ctx.paths.dispatcherBin}' ssh-gate --device abc --vibench-home '${ctx.home}'" ssh-ed25519 YWJj vibench:abc\n`;
  const keep =
    'ssh-ed25519 YWJj vibench:abc\n' + line.replace('device abc', 'device other') + line.replace(ctx.home, '/other');
  writeFileSync(keys, line + keep, { mode: 0o600 });
  writeFileSync(join(ctx.home, 'other'), 'sentinel');
  symlinkSync(ctx.osHome, ctx.paths.backups);
  await uninstall(ctx, full);
  expect(readdirSync(ctx.home)).toEqual(['other']);
  expect(readFileSync(keys, 'utf8')).toBe(keep);
  expect(lstatSync(keys).mode & 0o777).toBe(0o600);
  expect(readFileSync(target, 'utf8')).toBe(block);
  expect(io.stdout).toContain(target);
  expect(io.stdout + io.stderr).not.toMatch(/secret|hidden|YWJj/);
  expect(readFileSync(file, 'utf8')).toBe(tokens);
});

test('link changed after consent blocks deletion. Retry edits one real target once and preserves links', async () => {
  const { ctx, io } = await fresh(['y', 'uninstall']);
  const link = join(ctx.osHome, '.zprofile'),
    target = join(ctx.osHome, 'dotfiles');
  writeFileSync(target, `before\n# Vibench\nexport PATH="${ctx.home}/bin:$PATH"\nafter\n`);
  symlinkSync(target, link);
  symlinkSync(target, join(ctx.osHome, '.bash_profile'));
  const replacement = join(ctx.osHome, 'different-dotfiles');
  writeFileSync(replacement, readFileSync(target));
  const ask = io.ask;
  io.ask = async (q) => {
    const a = await ask(q);
    if (a === 'uninstall') {
      unlinkSync(link);
      symlinkSync(replacement, link);
    }
    return a;
  };
  await expect(uninstall(ctx, full)).rejects.toThrow('变化');
  expect(readFileSync(replacement, 'utf8')).toBe(readFileSync(target, 'utf8'));
  expect(existsSync(ctx.paths.database)).toBe(true);
  unlinkSync(link);
  symlinkSync(target, link);
  ctx.io = scriptedIO(['y', 'uninstall']);
  await uninstall(ctx, full);
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(readFileSync(target, 'utf8')).toBe('before\nafter\n');
});

test('independent device only removes its own dispatcher and leaves shell setup untouched', async () => {
  const { ctx, io } = await fresh(['uninstall']);
  unlinkSync(ctx.paths.current);
  rmSync(ctx.paths.versions, { recursive: true });
  unlinkSync(ctx.paths.config);
  rmSync(ctx.paths.data, { recursive: true });
  const file = plistPath(ctx.osHome, LABELS.dispatcher);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      Label: LABELS.dispatcher,
      ProgramArguments: [ctx.paths.dispatcherBin],
      EnvironmentVariables: { HOME: ctx.osHome, VIBENCH_HOME: ctx.home },
    }),
  );
  const profile = join(ctx.osHome, '.zprofile');
  ctx.launchctl.disable = () => {
    throw new Error('the independent installer only bootstraps, never enables');
  };
  writeFileSync(profile, `# Vibench\nexport PATH="${ctx.home}/bin:$PATH"\n`);
  await uninstall(ctx, full);
  expect(io.stdout).toContain('子设备');
  expect(existsSync(file)).toBe(false);
  expect(existsSync(ctx.home)).toBe(false);
  expect(readFileSync(profile, 'utf8')).toContain('PATH');
});

test('a replaced lock after stopping protects the new owner and prevents any deletion', async () => {
  const { ctx } = await launchdHost(['uninstall']);
  const stop = ctx.services.stop;
  ctx.services.stop = async (service) => {
    await stop(service);
    if (service === 'server') {
      unlinkSync(ctx.paths.lock);
      writeFileSync(ctx.paths.lock, 'replacement');
    }
  };
  await expect(uninstall(ctx, full)).rejects.toThrow('管理锁');
  expect(existsSync(ctx.paths.database)).toBe(true);
  expect(readFileSync(ctx.paths.lock, 'utf8')).toBe('replacement');
});
