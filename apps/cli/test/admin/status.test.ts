// `vibench status` (spec C4): what the installed host reports and the fixes it suggests when the Mac is not
// set up for unattended use : LaunchAgents missing, rewritten or
// disabled, tools missing from their PATH, no automatic login, sleep. Not restarting after a power cut is no
// problem (Atlas stays off on purpose). --json carries the top-level build deploy_all.sh reads.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateRun } from '@vibench/http';
import { updatePaths } from '@vibench/home';
import { LABELS, plistContent, plistPath, writePlist } from '../../src/admin/launchd.ts';
import { serviceCommand } from '../../src/admin/ops.ts';
import { pathSnapshot } from '../../src/admin/services.ts';
import { clearMarker, readState, writeMarker, writeState, type Marker } from '../../src/admin/state.ts';
import { hostStatus, repeatedlyExiting as failing, renderStatus, updateLines } from '../../src/admin/status.ts';
import { powerValue } from '../../src/admin/unattended.ts';
import { fixedSystem } from './support/context.ts';
import { writeDb } from './support/fake-package.ts';
import { installedHost } from './support/host.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-status-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

// pmset -g custom on a Mac mini: one section.
const DESKTOP = 'AC Power:\n Sleep On Power Button 1\n autorestart          0\n sleep                10\n';
const LAPTOP = 'Battery Power:\n sleep 1\n displaysleep 2\nAC Power:\n sleep 0\n displaysleep 10\n womp 1\n';

/** What launchctl print-disabled says (fake-tool). */
const DISABLED = {
  FAKE_LAUNCHCTL_DISABLED:
    'disabled services = {\n\t"com.vibench.server" => enabled\n\t"com.vibench.dispatcher" => disabled\n}',
};

function unattendedMac(power: string, autoLogin: string | null) {
  return fixedSystem({
    outputs: {
      '/usr/bin/pmset -g custom': power,
      '/usr/bin/defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser': autoLogin,
    },
    username: 'someone',
  });
}

test('unpaired, proxy-only and unreadable configurations', async () => {
  const { ctx } = await installedHost(root(), { running: false });
  rmSync(ctx.paths.dispatcherToml);
  for (const content of [null, 'claude_proxy = "none"', '[invalid']) {
    if (content) writeFileSync(ctx.paths.dispatcherToml, content);
    const status = await hostStatus(ctx);
    expect(status.services.dispatcher.paired).toBe(content === '[invalid');
    if (!status.services.dispatcher.paired) {
      expect(renderStatus(status)).toContain('dispatcher：没有运行，这台 Mac 还没有设置完。运行 ~/.vibench/bin/vibench setup');
      expect(status.unattended.problems).toContain('这台 Mac 还没有设置完：运行 ~/.vibench/bin/vibench setup');
      expect(status.unattended.problems.join()).not.toContain('dispatcher');
    }
  }
});

test('both status commands notice removed local credentials', async () => {
  const { ctx, io, services } = await installedHost(root());
  try {
    const file = ctx.paths.dispatcherToml;
    writeFileSync(file, (await Bun.file(file).text()).replace('dsp_host', 'dsp_removed'));
    const status = await hostStatus(ctx);
    expect(status.services.dispatcher).toMatchObject({ paired: false, loaded: true });
    await serviceCommand(ctx, 'status', 'dispatcher', false);
    expect(io.stdout).toContain('dispatcher：没有运行，这台 Mac 还没有设置完。运行 ~/.vibench/bin/vibench setup');
  } finally {
    await services.stopAll();
  }
});

test('restart streak expires only after a stable start', () => {
  expect(failing(6, 100, null, 220)).toBe(true);
  expect(failing(2, 100, true, 110)).toBe(true);
  expect(failing(2, 100, true, 160)).toBe(false);
  expect(failing(2, 100, true, 220)).toBe(false);
  expect(failing(1, 100, null, 110)).toBe(false);
});

test('loaded watchdog does not hide repeated exits', async () => {
  const { ctx, services } = await installedHost(root());
  try {
    for (const name of ['server', 'dispatcher']) {
      writeFileSync(
        join(ctx.paths.restart, name),
        'last_start=100\nstreak=6\nauto_restarts=6\nlast_auto_restart=100\n',
      );
      writeFileSync(join(ctx.paths.boot, name + '.json'), '{"ok":null}');
    }
    const status = await hostStatus(ctx);
    for (const name of ['server', 'dispatcher'] as const) {
      expect(status.services[name]).toMatchObject({ loaded: true, failing: true });
      expect(renderStatus(status)).toContain(name + '：反复退出，没有正常运行（已自动重启 6 次');
      expect(status.unattended.problems.join()).toContain('~/.vibench/bin/vibench logs ' + name);
    }
  } finally {
    await services.stopAll();
  }
});

test('powerValue reads the AC section of a laptop and the only one of a desktop', () => {
  expect(powerValue(DESKTOP, 'autorestart')).toBe(0);
  expect(powerValue(DESKTOP, 'sleep')).toBe(10);
  expect(powerValue(LAPTOP, 'sleep')).toBe(0);
  expect(powerValue(LAPTOP, 'autorestart')).toBeNull();
  expect(powerValue(null, 'sleep')).toBeNull();
});

const update: UpdateRun = {
  id: 'a1',
  kind: 'upgrade',
  from: '1.3.1',
  to: '1.4.0',
  notes: null,
  skipped: [],
  log: '/h/logs/upgrade-a1.log',
  state: 'running',
  step: 'restarting',
  download: null,
  startedAt: 0,
  finishedAt: null,
  restartLimitMs: 0,
  failure: null,
};

test('one line says which version and step, then what waits for the restart or how the last one ended', () => {
  const lines = (run: Partial<UpdateRun> | null, ready: string | null = null) =>
    updateLines({ run: run && { ...update, ...run }, ready });
  const download = { received: 3 * 1024 * 1024, size: 100 * 1024 * 1024 };
  expect(lines({ kind: 'download', step: 'downloading', download })).toEqual(['更新：正在下载 1.4.0（3.0 MB，共 100.0 MB）']);
  expect(lines({}, '1.4.0')).toEqual(['更新：正在重启到 1.4.0']);
  expect(lines({ step: 'reverting' })).toEqual(['更新：1.4.0 没有成功，正在换回 1.3.1']);
  const waiting = '更新：1.4.0 已下载，等重启（运行 ~/.vibench/bin/vibench upgrade，或在网页上点「重启更新」）';
  const done = { state: 'succeeded', finishedAt: 1000 } as const;
  expect(lines({ ...done, kind: 'download' }, '1.4.0')).toEqual([waiting]);
  expect(lines({ ...done, kind: 'download' })).toEqual([]);
  expect(lines(null)).toEqual([]);
  const log = '日志 /h/logs/upgrade-a1.log';
  expect(lines(done)).toEqual([`上次更新到 1.4.0（1970-01-01T00:00:01.000Z）：成功。${log}`]);
  const failure = { code: 'disk', message: '还差 1 GB。', outcome: 'unchanged' } as const;
  expect(lines({ ...done, state: 'failed', failure }, '1.4.0')).toEqual([
    `上次更新到 1.4.0（1970-01-01T00:00:01.000Z）：没有成功。还差 1 GB。${log}`,
    waiting,
  ]);
  expect(lines({ ...done, kind: 'rollback', state: 'cancelled', log: null })).toEqual([
    '上次回滚到 1.4.0（1970-01-01T00:00:01.000Z）：已取消。',
  ]);
});

describe.concurrent('vibench status', () => {
  test('an update that nobody is doing any more has stopped; what the command line keeps for itself is not shown', async () => {
    const { ctx } = await installedHost(root(), { running: false });
    const { progress } = updatePaths(ctx.home);
    mkdirSync(ctx.paths.run, { recursive: true });
    const request = { by: 'terminal', env: { HTTPS_PROXY: 'http://user:secret@proxy' } };
    writeFileSync(progress, JSON.stringify({ schema: 1, ...update, step: 'checking', request, pid: 1 }));
    expect((await hostStatus(ctx)).update.run?.state).toBe('running');
    const at = new Date(Date.now() - 16_000);
    utimesSync(progress, at, at);
    const status = await hostStatus(ctx);
    expect(status.update.run).toMatchObject({ state: 'failed', failure: { code: 'crashed', outcome: 'unchanged' } });
    expect(renderStatus(status)).toContain('没有成功。更新程序意外停止');
    expect(JSON.stringify(status)).not.toContain('secret');
    writeFileSync(ctx.paths.lock, `${process.pid}\n`);
    expect((await hostStatus(ctx)).update.run?.state).toBe('running');
  });

  test('a running host: version, build, services, relay, devices; the fixes for a desktop Mac', async () => {
    const host = await installedHost(root(), { system: unattendedMac(DESKTOP, 'someone'), env: DISABLED });
    try {
      const { ctx } = host;
      // The Server's LaunchAgent as this version writes it, with a PATH that has git but no claude; the
      // Dispatcher's is not there.
      writePlist(
        plistPath(ctx.osHome, LABELS.server),
        plistContent({ service: 'server', home: ctx.home, osHome: ctx.osHome, path: '/usr/bin:/bin' }),
      );
      writePlist(
        plistPath(ctx.osHome, LABELS.dispatcher),
        plistContent({ service: 'dispatcher', home: ctx.home, osHome: ctx.osHome, path: '/usr/bin:/bin' }).replace(
          '<integer>15</integer>',
          '<integer>99</integer>',
        ),
      );
      mkdirSync(join(ctx.paths.backups, '20261113T120000.000Z-0.15.0'), { recursive: true });
      writeFileSync(
        join(ctx.paths.backups, '20261113T120000.000Z-0.15.0', 'backup.json'),
        '{"at":"2026-11-13T12:00:00.000Z"}',
      );
      mkdirSync(join(ctx.paths.data, 'failed-20261113T130000.000Z'), { recursive: true });
      const status = await hostStatus(ctx);
      expect(status).toMatchObject({ version: host.a.version, build: host.a.build, channel: 'local', previous: null });
      expect(status.services.server.loaded && status.services.dispatcher.loaded).toBe(true);
      expect(status.relay).toMatchObject({ membership: 'unjoined' });
      expect('error' in status.server ? status.server.error : status.server.devices).toEqual([
        expect.objectContaining({ id: 'dsp_host', online: true, loopback: true }),
      ]);
      expect(status.snapshot).toMatchObject({ at: '2026-11-13T12:00:00.000Z' });
      expect(status.storage.failed).toHaveLength(1);
      const problems = status.unattended.problems.join('\n');
      expect(problems).toContain('dispatcher 的 plist 和这个版本写的不一样：运行 ~/.vibench/bin/vibench service restart dispatcher');
      expect(problems).toContain('dispatcher 被 launchctl disable 了');
      expect(problems).toContain('dispatcher 的 PATH 里没有 claude');
      expect(problems).not.toContain('server 的 PATH');
      // autorestart 0 on a desktop: not a problem, nothing about it.
      expect(problems).not.toContain('autorestart');
      expect(problems).not.toContain('停电');
      expect(problems).toContain('系统空闲 10 分钟后会睡眠：在终端运行 sudo pmset -a sleep 0');
      expect(problems).not.toContain('自动登录');
      const text = renderStatus(status);
      expect(text).toContain(`Vibench ${host.a.version}（local通道，构建 ${host.a.build.slice(0, 12)}）`);
      expect(text).toContain('中转：没有加入');
      expect(text).toContain('host（dsp_host，本机）：在线');
      expect(text).toContain('子设备入口：没有开');
      expect(text).toContain('要处理：');
      expect(JSON.parse(JSON.stringify(status)).build).toBe(host.a.build);

      // A device that is not ready, with the reasons as the Server sends them (DeviceReadiness).
      if ('error' in status.server) throw new Error(status.server.error);
      expect(text).toContain('局域网入口：没有开（~/.vibench/bin/vibench config set server.web_bind <IP>）');
      const lan = { host: '10.0.0.3', port: 4638, listening: true, error: null };
      status.server.listeners.lan = lan;
      expect(renderStatus(status)).toContain('局域网入口：监听 http://10.0.0.3:4638');
      status.server.listeners.lan = { ...lan, listening: false, error: 'EADDRNOTAVAIL' };
      expect(renderStatus(status)).toContain('局域网入口：没有监听上 10.0.0.3:4638（EADDRNOTAVAIL）');
      expect(status.permissionHolder).toBeNull();
      const holder = { name: 'Test Terminal', path: '/Terminal.app', bundleId: null };
      const local = {
        ...status.server.devices[0]!,
        permissions: {
          holder,
          screenLocked: false,
          checkedAt: 'now',
          items: [
            { id: 'accessibility', status: 'granted' },
            { id: 'screen_recording', status: 'not_determined' },
          ],
        },
      };
      const permissions = renderStatus({
        ...status,
        permissionHolder: holder,
        server: { ...status.server, devices: [local] },
      });
      expect(permissions).toContain('授权记在 Test Terminal 名下');
      expect(permissions).toContain('屏幕录制');
      const update = {
        current: '1.0.0',
        latest: { version: '1.1.0', notes: '', skipped: [], affectsPhone: true },
        waiting: null,
        checkedAt: 1000,
        error: '检查超时',
      };
      const report = renderStatus({ ...status, server: { ...status.server, update } });
      expect(report).toContain('1.1.0');
      expect(report).toContain('~/.vibench/bin/vibench upgrade');
      expect(report).toContain('检查超时');
      expect(report).toContain('1970-01-01');
      const waiting = { version: '1.1.0', platforms: ['linux-x64'], devices: ['pi'] };
      const held = { ...update, latest: null, waiting, error: null };
      expect(renderStatus({ ...status, server: { ...status.server, update: held } })).toContain(
        '1.1.0 已发布，正在等 Linux 设备的程序',
      );
      const blocked = renderStatus({
        ...status,
        server: {
          ...status.server,
          devices: [
            {
              id: 'dsp_mini',
              name: 'mini',
              online: true,
              loopback: false,
              version: '0.18.0',
              readiness: {
                state: 'blocked',
                reasons: [
                  { id: 'agent', message: '没有可用的 Agent' },
                  { id: 'git', message: '没有找到 git' },
                ],
              },
            },
          ],
        },
      });
      expect(blocked).toContain('mini（dsp_mini）：在线，0.18.0，blocked：没有可用的 Agent；没有找到 git');
      expect(blocked).not.toContain('[object Object]');
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('a laptop, nothing registered, nothing running, an upgrade cut short', async () => {
    const host = await installedHost(root(), { running: false, system: unattendedMac(LAPTOP, null), env: DISABLED });
    const { ctx } = host;
    const marker: Marker = {
      kind: 'upgrade',
      from: host.a.version,
      to: '0.16.0-local.202611130002',
      previous: null,
      phase: 'switching',
      snapshot: null,
      snapshotMigrations: null,
      createdVersion: true,
      startedAt: '2026-11-13T12:00:00.000Z',
    };
    writeMarker(ctx.paths, marker);
    const status = await hostStatus(ctx);
    expect(status.services.server.loaded).toBe(false);
    expect('error' in status.server).toBe(true);
    expect(status.unattended.laptop).toBe(true);
    const problems = status.unattended.problems.join('\n');
    expect(problems).toContain('server 没有注册成后台服务：运行 ~/.vibench/bin/vibench setup');
    expect(problems).not.toContain('停电');
    expect(problems).not.toContain('睡眠');
    expect(problems).toContain('没有开自动登录');
    const text = renderStatus(status);
    const change = `升级（${host.a.version} → ${marker.to}）`;
    expect(text).toContain(`！上次的${change}在「switching」阶段中断了`);
    expect(text).toContain('先运行 ~/.vibench/bin/vibench upgrade --recover');
    expect(text).toContain('server：没有运行');
    expect(text).toContain('设备：读不到');

    // Someone is working on it: this process, for one.
    writeFileSync(ctx.paths.lock, `${process.pid}\n`);
    expect(renderStatus(await hostStatus(ctx))).toContain(`！${change}正在进行`);
    writeMarker(ctx.paths, { ...marker, phase: 'reverting', recovery: { attempts: 1 } });
    expect(renderStatus(await hostStatus(ctx))).toContain(`！上次的${change}没有成功，正在退回 ${host.a.version}`);
    rmSync(ctx.paths.lock);

    // Given up, on a database that the program there does not know.
    writeDb(ctx.home, { migrations: 9, rows: [] });
    writeMarker(ctx.paths, { ...marker, recovery: { attempts: 1, failedAt: marker.startedAt, reason: 'ENOSPC' } });
    const failed = renderStatus(await hostStatus(ctx));
    expect(failed).toContain(`！上次的${change}中断后没能退回 ${host.a.version}（ENOSPC）`);
    expect(failed).toContain('！库有 9 条迁移');

    clearMarker(ctx.paths);
    const at = '2026-11-13T12:05:00.000Z';
    const { kind, from, to } = marker;
    writeState(ctx.paths, { ...readState(ctx.paths), history: [{ kind, from, to, snapshot: null, recovered: true, at }] });
    expect(renderStatus(await hostStatus(ctx))).toContain(`上次的${change}中断了，已在 ${at} 退回 ${host.a.version}`);
  }, 30_000);

  test('a host set up for unattended use has nothing to fix', async () => {
    const host = await installedHost(root(), {
      system: fixedSystem({
        outputs: {
          // No autorestart line (it could not be read): still nothing to fix.
          '/usr/bin/pmset -g custom': 'AC Power:\n sleep 0\n',
          '/usr/bin/defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser': 'someone',
        },
        username: 'someone',
      }),
      env: { FAKE_LAUNCHCTL_DISABLED: 'disabled services = {\n}' },
    });
    try {
      const { ctx } = host;
      const path = pathSnapshot(process.env.PATH, ctx.osHome);
      for (const service of ['server', 'dispatcher'] as const)
        writePlist(
          plistPath(ctx.osHome, LABELS[service]),
          plistContent({ service, home: ctx.home, osHome: ctx.osHome, path }),
        );
      // claude on that PATH, or named in dispatcher.toml.
      writeFileSync(
        ctx.paths.dispatcherToml,
        `${await Bun.file(ctx.paths.dispatcherToml).text()}claude_path = "/opt/claude"\n`,
      );
      const status = await hostStatus(ctx);
      expect(status.unattended.problems).toEqual([]);
      expect(renderStatus(status)).toContain('无人值守的条件都满足。');
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);
});
