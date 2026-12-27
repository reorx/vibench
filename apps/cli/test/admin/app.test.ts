import { afterAll, expect, test } from 'bun:test';
import { cpSync, existsSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { LABELS, plistContent, plistPath, SERVICES, writePlist } from '../../src/admin/launchd.ts';
import { launchdServices, plistPathValue, plistValue } from '../../src/admin/services.ts';
import { unattended } from '../../src/admin/unattended.ts';
import { uninstall } from '../../src/admin/uninstall.ts';
import { rollback } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { tempDir } from '../support/run.ts';
import { instantInstalled } from './support/instant.ts';

const work = tempDir('vb-app-');
afterAll(() => work.remove());
const program = 'Vibench.app/Contents/MacOS/Vibench';

for (const legacy of [false, true]) {
  test('Dispatcher registration and unattended agree after upgrade, legacy plist: ' + legacy, async () => {
    const host = await instantInstalled(join(realpathSync.native(work.path), String(legacy)), {
      running: false,
      db: null,
    });
    const { ctx, home, osHome } = host;
    const file = plistPath(osHome, LABELS.dispatcher);
    const path = '/usr/bin:/bin';
    const old = plistContent({ service: 'dispatcher', home, osHome, path });
    if (legacy) writePlist(file, old);
    const b = host.build({ version: '0.17.0', appVersion: '1' });
    try {
      await upgrade(ctx, { from: b.archive, yes: true, force: false });
    } finally {
      await host.services.stopAll();
    }
    expect(existsSync(join(home, program))).toBe(true);
    ctx.services = launchdServices({ home, osHome, launchctl: ctx.launchctl, path, binary: ctx.runtime.binary });
    await ctx.services.start('server');
    await ctx.services.start('dispatcher');
    await ctx.services.start('dispatcher', { freshPath: true });
    const report = unattended(ctx);
    expect(report.services.dispatcher.matches).toBe(true);
    expect(report.services.server.matches).toBe(true);
    expect(readFileSync(report.services.server.plist, 'utf8')).not.toContain('Vibench.app');
    const content = readFileSync(file, 'utf8');
    if (legacy) expect(content).toBe(old);
    else {
      expect(content).toContain(join(home, program) + '</string><string>dispatcher</string>');
      expect(content).toContain('AssociatedBundleIdentifiers');
      expect(content).toContain('dev.vibench.host');
    }
    await uninstall(ctx, { yes: true, purgeData: false });
    expect(existsSync(join(home, 'Vibench.app'))).toBe(false);
    expect(host.io.stdout).toContain('tccutil reset All dev.vibench.host');
  });
}

test('a plist of a version before ProcessType is reported, and a restart rewrites it', async () => {
  const host = await instantInstalled(join(realpathSync.native(work.path), 'before-process-type'), {
    running: false,
    db: null,
  });
  const { ctx, home, osHome } = host;
  const path = '/opt/tools:/usr/bin:/bin';
  ctx.services = launchdServices({ home, osHome, launchctl: ctx.launchctl, path: '/usr/bin:/bin', binary: ctx.runtime.binary });
  // An upgrade is run by the version it replaces, so the first one to this version leaves that version's plists.
  for (const service of SERVICES)
    writePlist(
      plistPath(osHome, LABELS[service]),
      plistContent({ service, home, osHome, path }).replace(/.*<key>ProcessType<.*\n/, '').replace(/<key>VIBENCH_PROCESS_TYPE<\/key><string>Interactive<\/string>/, ''),
    );
  const before = unattended(ctx);
  expect(SERVICES.map((service) => before.services[service].matches)).toEqual([false, false]);
  for (const service of SERVICES)
    expect(before.problems.join('\n')).toContain(
      `${service} 的 plist 和这个版本写的不一样：运行 ~/.vibench/bin/vibench service restart ${service} 重写并重启`,
    );
  for (const service of SERVICES) await ctx.services.start(service);
  const after = unattended(ctx);
  for (const service of SERVICES) {
    expect(after.services[service].matches).toBe(true);
    expect(plistValue(after.services[service].plist, 'ProcessType')).toBe('Interactive');
    expect(plistPathValue(after.services[service].plist)).toBe(path);
  }
  expect(after.problems.join('\n')).not.toContain('的 plist 和这个版本写的不一样');
});

test('app version follows upgrade, failure recovery and rollback, skipping an unchanged bundle', async () => {
  const host = await instantInstalled(join(work.path, 'versions'), { running: false, db: null });
  const { ctx, home } = host;
  try {
    const exe = join(home, program);
    const change = (version: string, appVersion: string) =>
      upgrade(ctx, { from: host.build({ version, appVersion }).archive, yes: true, force: false });
    await change('0.17.0', '1');
    expect(readFileSync(exe, 'utf8')).toBe('1');
    const first = statSync(exe).ino;
    await change('0.18.0', '1');
    expect(statSync(exe).ino).toBe(first);
    let during = '';
    ctx.hooks = {
      phase: (phase) => {
        if (phase === 'starting') {
          during = readFileSync(exe, 'utf8');
          throw new Error('fail after replacing the app');
        }
      },
    };
    await expect(change('0.19.0', '2')).rejects.toThrow('fail after replacing the app');
    expect(during).toBe('2');
    expect(readFileSync(exe, 'utf8')).toBe('1');
    delete ctx.hooks;
    await change('0.20.0', '3');
    expect(readFileSync(exe, 'utf8')).toBe('3');
    await rollback(ctx, { yes: true });
    expect(readFileSync(exe, 'utf8')).toBe('1');
  } finally {
    await host.services.stopAll();
  }
});

test('upgrade refuses an invalid App before changing files', async () => {
  const host = await instantInstalled(join(work.path, 'sign'), { running: false, db: null });
  const { ctx } = host;
  const read = ctx.system.signature;
  ctx.system.signature = (file) => (file.endsWith('Vibench.app') ? { ...read(file), invalid: 'tampered' } : read(file));
  const b = host.build({ version: '0.17.0', appVersion: '1' });
  await expect(upgrade(ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow('tampered');
  expect(existsSync(join(host.home, program))).toBe(false);
  // A previous install may already have this version. Check the copy switchTo will actually use.
  const retained = join(ctx.paths.versions, b.version);
  cpSync(b.dir, retained, { recursive: true });
  ctx.system.signature = (file) =>
    file === join(retained, 'app/Vibench.app') ? { ...read(file), invalid: 'retained App corrupt' } : read(file);
  try {
    await expect(upgrade(ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow('retained App corrupt');
  } finally {
    await host.services.stopAll();
  }
});
