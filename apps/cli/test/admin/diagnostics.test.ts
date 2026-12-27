import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAdmin } from '../../src/admin/cli.ts';
import { SESSION_REFUSAL } from '../../src/admin/commands.ts';
import { diagnostics } from '../../src/admin/diagnostics.ts';
import { LABELS, UPDATER_LABEL } from '../../src/admin/launchd.ts';
import { installedHost } from './support/host.ts';
import { testContext } from './support/context.ts';
import { run, tempDir } from '../support/run.ts';

const work = tempDir('vb-diag-');
afterAll(() => work.remove());
let n = 0;
const root = () => join(work.path, String(++n));
const secret = 'PRIVATE-888';
const now = Date.parse('2026-12-20T16:00:00.000Z');
const stamp = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const server = (minutes: number, message = 'dispatcher connection timed out', data = {}) =>
  stamp(minutes) + ' ERR ' + JSON.stringify({ ts: stamp(minutes), level: 'warn', message, ...data }) + '\n';
const device = (minutes: number, message = 'disconnected') =>
  stamp(minutes) + ' ERR ' + stamp(minutes) + ' WARN ' + message + '\n';

test('outside sessions only, strict usage, no installation or argument details on stderr', async () => {
  const env = { HOME: work.path, VIBENCH_HOME: join(root(), secret), VIBENCH_LAUNCHCTL: '/usr/bin/false' };
  const help = await run(['diagnostics', '--help'], env);
  expect(help.stdout).toContain('~/.vibench/bin/vibench diagnostics [--events]');
  for (const args of [[], ['--events']]) {
    expect(await run(['diagnostics', ...args], { ...env, VIBENCH_DEVICE_HOME: '' })).toEqual({
      code: 1,
      stdout: '',
      stderr: 'vibench：' + SESSION_REFUSAL + '\n',
    });
  }
  for (const args of [['--events', '--events'], ['--json'], ['--' + secret], [secret]]) {
    expect(await run(['diagnostics', ...args], env)).toEqual({
      code: 1,
      stdout: '',
      stderr: '用法：~/.vibench/bin/vibench diagnostics [--events]\n',
    });
  }
  const result = await run(['diagnostics'], env);
  expect(result.code).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain('未取得');
  expect(result.stderr).not.toContain(secret);
  expect(existsSync(env.VIBENCH_HOME)).toBe(false);
});

test('stopped host, interrupted upgrade and absent socket still give a bounded summary without accessing logs', async () => {
  const { home, ctx, io } = await installedHost(root(), { running: false });
  mkdirSync(ctx.paths.restart, { recursive: true });
  writeFileSync(join(ctx.paths.restart, 'server'), 'auto_restarts=2\n');
  writeFileSync(ctx.paths.upgrade, JSON.stringify({ kind: 'upgrade', phase: 'switching', from: secret }));
  ctx.launchctl.print = (label) => (label === LABELS.server ? { state: 'not running', pid: 12555 } : undefined);
  let logs = 0;
  Object.defineProperty(ctx.paths, 'logs', {
    get() {
      logs++;
      throw new Error(secret);
    },
  });
  const sources = { osHome: ctx.osHome, env: { VIBENCH_HOME: home }, compiled: false, execPath: process.execPath };
  expect(await runAdmin(['diagnostics'], sources, () => ctx)).toBe(0);
  expect(logs).toBe(0);
  expect(io.stderr).toBe('');
  expect(io.stdout).toContain('----- 诊断摘要开始 -----\nVibench 诊断 v1 · Mac · 仅供私下排查');
  expect(io.stdout).toContain('安装版本 0.16.0 · 升级未完成（切换版本）');
  expect(io.stdout).toContain('主服务　已加载 · 未运行 · 重启 2 次');
  expect(io.stdout).toContain('设备服务　未加载');
  expect(io.stdout).toContain('主服务不可达 · 监听状态未取得');
  expect(io.stdout).toContain('未选取主机事件，未读取日志。\n----- 诊断摘要结束 -----');
  expect(io.stdout).not.toMatch(/PRIVATE|12555|local\.|20261113/);
  expect(existsSync(ctx.paths.lock)).toBe(false);
});

test('malformed markers and missing current never hide a reachable owner socket', async () => {
  const { ctx, services, home } = await installedHost(root());
  try {
    writeFileSync(ctx.paths.upgrade, '{' + secret);
    renameSync(ctx.paths.current, join(home, 'broken'));
    const result = await run(['diagnostics'], { ...ctx.env, VIBENCH_HOME: home });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('安装版本未知 · 升级标记无法读取');
    expect(result.stdout).toContain('主服务可达');
    expect(result.stdout).toContain('本机设备在线 · 已就绪 · 其他设备在线 0 台');
    expect(result.stdout).not.toMatch(/PRIVATE|dsp_host|127\.0\.0\.1/);
  } finally {
    await services.stopAll();
  }
});

function fixture() {
  const host = testContext(join(root(), 'h'));
  const { paths, home } = host.ctx;
  mkdirSync(paths.current, { recursive: true });
  mkdirSync(paths.logs);
  host.ctx.launchctl.print = () => ({ state: 'running' });
  return { ...host, paths, home, log: (name: string) => join(paths.logs, name + '.log') };
}

test('one line of the updater, in words of its own', async () => {
  const { ctx, paths } = fixture();
  const line = async () => (await diagnostics(ctx, false, now))?.split('\n').find((text) => text.startsWith('更新程序'));
  ctx.launchctl.print = (label) => (label === UPDATER_LABEL ? { state: 'not running' } : undefined);
  expect(await line()).toBe('更新程序　已加载 · 未运行 · 没有更新记录');
  mkdirSync(paths.run, { recursive: true });
  const write = (more: object) =>
    writeFileSync(
      join(paths.run, 'update.json'),
      JSON.stringify({
        ...{ schema: 1, id: secret, kind: 'upgrade', from: secret, to: secret, notes: secret, log: secret },
        ...{ state: 'running', step: 'confirming', download: null, startedAt: now, finishedAt: null, restartLimitMs: 0 },
        ...{ failure: null, ...more },
      }),
    );
  writeFileSync(paths.lock, `${process.pid}\n`);
  write({});
  expect(await line()).toBe('更新程序　已加载 · 未运行 · 正在升级（确认）');
  const failed = (code: string) => ({ state: 'failed', failure: { code, message: secret, outcome: 'reverted' } });
  write(failed('start_server'));
  expect(await line()).toBe('更新程序　已加载 · 未运行 · 上次升级失败（主服务没有起来）');
  for (const code of [secret, 'constructor']) {
    write(failed(code));
    expect(await line()).toBe('更新程序　已加载 · 未运行 · 上次升级失败（原因未知）');
  }
  write({ state: 'cancelled', kind: 'download' });
  expect(await line()).toEndWith('上次下载已取消');
  writeFileSync(join(paths.run, 'update.json'), secret);
  expect(await line()).toEndWith('没有更新记录');
});

test('no usable probes, then one valid restart record even with the installation link missing', async () => {
  const { ctx, paths, home } = fixture();
  ctx.launchctl.print = () => {
    throw new Error(secret);
  };
  writeFileSync(paths.release, JSON.stringify({ version: '1.2.3\\n' + secret }));
  expect(await diagnostics(ctx, false, now)).toBeUndefined();
  renameSync(paths.current, join(home, 'broken'));
  mkdirSync(paths.restart, { recursive: true });
  writeFileSync(join(paths.restart, 'server'), 'auto_restarts=3\n');
  const text = await diagnostics(ctx, false, now);
  expect(text).toContain('安装版本未知');
  expect(text).toContain('重启 3 次');
  expect(text).not.toContain(secret);
});

test('a service of another installation under our label is not reported as running', async () => {
  const { ctx } = fixture();
  ctx.launchctl.print = () => ({ state: 'running', path: `/tmp/${secret}/com.vibench.server.plist` });
  const text = await diagnostics(ctx, false, now);
  expect(text).toContain('主服务　未加载 · 后台任务的名字被另一份安装占用');
  expect(text).not.toContain('正在运行');
  expect(text).not.toContain(secret);
});

test('only complete warn records, grouped by outer minute and service, with explicit partial coverage', async () => {
  const { ctx, log } = fixture();
  const dropped = 'result dropped, the connection is gone';
  const handshake = 'no welcome from the server, reconnecting';
  writeFileSync(
    log('server'),
    server(10) +
      server(4) +
      server(4.2) +
      server(2, 'result without a pending command') +
      server(-1) +
      server(3, undefined, { level: 'error' }) +
      server(2, 'unknown', { nested: server(2) }) +
      server(5, undefined, { data: secret.repeat(4000) }) +
      server(3).replace('16:', '25:').replace('15:', '25:') +
      server(3).trimEnd(),
  );
  writeFileSync(
    log('dispatcher'),
    device(4, handshake) +
      device(2, dropped + ' {"id":"PRIVATE"}') +
      device(1, 'disconnected {}') +
      device(1, 'disconnected fake') +
      device(0, 'disconnected {') +
      device(0).replace('WARN', 'INFO') +
      device(3).replace(' ERR ', ' ERR ' + secret) +
      device(0).replace(stamp(0), stamp(2)),
  );
  const text = await diagnostics(ctx, true, now);
  expect(text).toContain('主机事件 · 最近 10 分钟 · 可能涉及其他项目');
  expect(text).toContain('设备服务仅覆盖最近 4 分钟');
  expect(text!.split('\n').filter((line) => line.includes(' × '))).toEqual([
    '约 4 分钟前　主服务 · 设备连接超时 × 2',
    '约 4 分钟前　设备服务 · 设备握手超时 × 1',
    '约 2 分钟前　主服务 · 收到无对应请求的结果 × 1',
    '约 2 分钟前　设备服务 · 连接已断，结果未送出 × 1',
    '约 2 分钟前　设备服务 · 设备连接断开 × 1',
    '约 1 分钟前　设备服务 · 设备连接断开 × 1',
  ]);
  expect(text).not.toContain(secret);
});

test('current regular logs only, no partial first or last line, distinguish empty, unreadable and rotated', async () => {
  const { ctx, paths, log } = fixture();
  writeFileSync(log('server') + '.1', server(1));
  writeFileSync(log('server'), server(1) + 'x'.repeat(256 * 1024 - server(2).length) + server(2));
  symlinkSync(log('server') + '.1', log('dispatcher'));
  const partial = await diagnostics(ctx, true, now);
  expect(partial).toContain('主服务未识别到已知事件');
  expect(partial).toContain('覆盖不全');
  expect(partial).toContain('设备服务日志无法读取');
  expect(partial).not.toContain(' × ');
  renameSync(paths.logs, paths.logs + '-old');
  symlinkSync(paths.logs + '-old', paths.logs);
  expect(await diagnostics(ctx, true, now)).toContain('主服务日志无法读取');
  const next = fixture();
  mkdirSync(next.log('server'));
  expect(Bun.spawnSync(['mkfifo', next.log('dispatcher')]).exitCode).toBe(0);
  const failed = await diagnostics(next.ctx, true, now);
  expect(failed).toContain('主服务日志无法读取');
  expect(failed).toContain('设备服务日志无法读取');
});

test('keeps the latest 20 groups across services with an omission notice', async () => {
  const { ctx, log } = fixture();
  const minutes = Array.from({ length: 10 }, (_, i) => 9 - i);
  writeFileSync(log('server'), minutes.map((m) => server(m) + server(m, 'result without a pending command')).join(''));
  writeFileSync(log('dispatcher'), minutes.map((m) => device(m)).join(''));
  const text = await diagnostics(ctx, true, now);
  expect(text!.match(/ × /g)).toHaveLength(20);
  expect(text).not.toContain('约 7 分钟前');
  expect(text).toContain('不到 1 分钟前');
  expect(text).toContain('仅列出最近 20 组');
  expect(Buffer.byteLength(text!)).toBeLessThanOrEqual(8192);
});

test('seeded: private fields, unknown enums, malformed lines and fake nested logs cannot change the output', async () => {
  const { ctx, paths, log } = fixture();
  mkdirSync(paths.restart, { recursive: true });
  let seed = 20261220;
  let expected;
  for (let i = 0; i < 60; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const key = ['constructor', '__proto__', secret, 'toString'][seed % 4]!;
    const value = secret + seed + '\n\x1b[31m/Users/person https://private.test/?token=FAKE';
    const extra = { [key]: value, nested: { message: device(1) + value, cookie: value } };
    writeFileSync(paths.release, JSON.stringify({ ...extra, version: '1.2.3-private.' + seed }));
    writeFileSync(paths.upgrade, JSON.stringify({ ...extra, kind: 'rollback', phase: key }));
    writeFileSync(join(paths.restart, 'server'), 'auto_restarts=' + (seed + 1e9));
    ctx.launchctl.print = (label) => {
      if (label === LABELS.server) throw new Error(value);
      return { state: key, path: value, pid: seed };
    };
    writeFileSync(log('server'), server(1, undefined, extra) + server(1, value, extra));
    writeFileSync(log('dispatcher'), device(1, 'disconnected ' + JSON.stringify(extra)) + device(1, value));
    const local = {
      id: value,
      name: value,
      loopback: true,
      online: true,
      readiness: { state: key },
      permissions: {
        holder: extra,
        items: [
          { id: key, status: 'denied' },
          { id: 'accessibility', status: 'denied' },
          { id: 'screen_recording', status: key },
        ],
      },
    };
    const listener = { host: value, error: value, port: seed, listening: false };
    const owner = async () => ({
      ...extra,
      devices: [local, { loopback: false, online: true, name: value }],
      listeners: { server: { listening: true }, web: listener, devices: null },
    });
    const text = await diagnostics(ctx, true, now, owner);
    expect(text).toContain('安装版本 1.2.3');
    expect(text).toContain('网页入口监听失败');
    expect(text).toContain('辅助功能');
    expect(text).toContain('其他设备在线 1 台');
    expect(text).not.toMatch(/PRIVATE|constructor|__proto__|toString|https|FAKE|cookie|Users/);
    expect(Buffer.byteLength(text!)).toBeLessThanOrEqual(8192);
    expected ??= text;
    expect(text).toBe(expected);
  }
});
