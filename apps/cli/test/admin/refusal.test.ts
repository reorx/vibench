// In-session guard and the two exceptions for the installed host. Use a fake launchctl and temporary homes.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  ADMIN_COMMANDS,
  OPS_COMMANDS,
  allowedInSession,
  SESSION_MARKERS,
  SESSION_REFUSAL,
} from '../../src/admin/commands.ts';
import { runAdmin } from '../../src/admin/cli.ts';
import { writeMarker } from '../../src/admin/state.ts';
import { fakeLaunchctlEnv, testContext } from './support/context.ts';
import { buildPackage, installFake, writeTestConfig } from './support/fake-package.ts';
import { fakeServer } from '../support/fake-server.ts';
import { run, sessionEnv, tempDir } from '../support/run.ts';

const work = tempDir('vb-refusal-');
let server: ReturnType<typeof fakeServer>;
beforeAll(() => {
  server = fakeServer();
});
afterAll(() => {
  server.stop();
  work.remove();
});
let count = 0;
const fresh = () => {
  const dir = join(work.path, String(++count));
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** What a run left in HOME; Bun's transpiler cache is off (apps/cli/AGENTS.md), so nothing is expected. */
const written = (home: string) => readdirSync(home);

/** What a person would type, so that the arguments themselves are fine. */
const TYPED: Record<string, string[]> = {
  upgrade: ['--from', '/tmp/vibench.tar.gz', '--yes'],
  rollback: ['--yes'],
  user: ['me'],
  relay: ['leave', '--yes'],
  direct: ['on'],
  logs: ['server'],
  service: ['restart', '--yes'],
  config: ['set', 'devices.bind', '0.0.0.0', '--allow-any', '--yes'],
  uninstall: ['--purge-data', '--yes'],
  'service-run': ['dispatcher'],
  'import-issues': ['export'],
  'stop-session': ['ses_1'],
  'remove-verification': ['iss_1', '--number', '1', '--apply'],
  'import-dev': ['--from', 'dev.sqlite'],
  'sync-dev': ['app', '--from', 'dev.sqlite'],
};

describe('inside a session', () => {
  test('every management command except status: exit 1, the reason, nothing read, nothing sent', async () => {
    const commands = [...ADMIN_COMMANDS, ...OPS_COMMANDS].filter((name) => name !== 'status');
    const results = await Promise.all(
      commands.map(async (command) => {
        const home = fresh();
        const r = await run([command, ...(TYPED[command] ?? [])], {
          ...sessionEnv(server.url),
          HOME: home,
          VIBENCH_HOME: join(home, 'vibench'),
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        });
        return { command, ...r, left: written(home) };
      }),
    );
    for (const r of results) {
      expect({ command: r.command, code: r.code, stdout: r.stdout, left: r.left }).toEqual({
        command: r.command,
        code: 1,
        stdout: '',
        left: [],
      });
      expect(r.stderr).toBe(`vibench：${SESSION_REFUSAL}\n`);
    }
    expect(server.requests).toEqual([]);
  }, 30_000);

  test('status and status --json read the installed version with a session marker present', async () => {
    const root = fresh();
    const home = join(root, 'h');
    const pkg = buildPackage(join(root, 'p'), { version: '0.16.0-local.202611130001', migrations: 1 });
    installFake(home, pkg);
    writeTestConfig(home, [4999, 4998]);
    const env = { HOME: root, VIBENCH_HOME: home, VIBENCH_DEVICE_HOME: '', ...sessionEnv(server.url) };
    for (const args of [['status'], ['status', '--json']]) {
      // The real entry passes the guard. Inject the Mac facts for the installed home (no system launchctl).
      const uninstalled = await run(args, { ...env, VIBENCH_HOME: join(root, 'empty') });
      expect(uninstalled.stderr).toContain('不是安装版的目录');
      const { ctx, io } = testContext(home, { env });
      const sources = { env, osHome: root, execPath: process.execPath, compiled: false };
      expect(await runAdmin(args, sources, () => ctx)).toBe(0);
      if (args.includes('--json'))
        expect(JSON.parse(io.stdout)).toMatchObject({ version: pkg.version, build: pkg.build });
      else expect(io.stdout).toContain(pkg.version);
    }
    expect(server.requests).toEqual([]);
  });

  const allow = '--allow-stopping-all-sessions';
  test('only the exact status forms and confirmed package upgrades pass the session guard', () => {
    expect(allowedInSession(['upgrade', '--yes', allow])).toBe(true);
    expect(allowedInSession(['upgrade', allow, '--yes'])).toBe(true);
    let seed = 20261215;
    const pick = (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
    const options = ['--force', '--recover', '--', '--reveal', '--yes', allow, 'extra', '--from', '--json'];
    for (let i = 0; i < 100; i++) {
      const path = 'pkg ' + pick(1000);
      const args = [['--from', path], ['--yes'], [allow]];
      const valid = ['upgrade', ...args.splice(pick(3), 1).flat(), ...args.flat()];
      expect(allowedInSession(valid)).toBe(true);
      for (const argv of [valid, ['status'], ['status', '--json']]) {
        const extra = options[pick(options.length)]!;
        argv.splice(1 + pick(argv.length), 0, extra);
        expect(allowedInSession(argv)).toBe(argv.length === 2 && extra === '--json');
      }
    }
  });

  test('pairing, secrets, other read commands and incomplete or misplaced confirmation stay blocked', async () => {
    const home = fresh();
    const env = { HOME: home, VIBENCH_HOME: join(home, 'h'), VIBENCH_DEVICE_HOME: '' };
    const attempts = [
      ['pair-link'],
      ['relay', 'pair-link'],
      ['config', 'list', '--reveal'],
      ['config', 'get', 'key'],
      ['service', 'status'],
      ['status', '--reveal'],
      ['rollback', '--yes', allow],
      ['upgrade', '--recover', '--yes', allow],
      ['upgrade', '--from', 'pkg', allow],
      ['upgrade', '--from', 'pkg', '--yes', '--', allow],
      ['upgrade', '--from', allow, '--yes'],
      ['upgrade', '--from', 'pkg', '--yes', '--force', allow],
    ];
    for (const args of attempts) {
      expect(await run(args, env)).toEqual({ code: 1, stdout: '', stderr: 'vibench：' + SESSION_REFUSAL + '\n' });
    }
    expect(written(home)).toEqual([]);
  });

  test('explicit session upgrade: a package that is not there is said at once; without the updater a separate process checks it', async () => {
    const root = fresh();
    const home = join(root, 'h');
    installFake(home, buildPackage(join(root, 'p'), { version: '0.16.0-local.202611130001', migrations: 1 }));
    const session = sessionEnv(server.url);
    const env = { HOME: root, VIBENCH_HOME: home, ...session, ...fakeLaunchctlEnv(root) };
    const path = join(root, 'missing $package.tar.gz');
    expect(await run(['upgrade', '--from', path, '--yes', allow], env)).toEqual({
      code: 1,
      stdout: '',
      stderr: `vibench：没有这个文件或目录：${path}\n`,
    });
    expect(existsSync(join(root, 'launchctl.log'))).toBe(false);
    const foreground = { ...env, VIBENCH_UPGRADE_FOREGROUND: '1' };
    const result = await run(['upgrade', '--from', path, '--yes', allow], foreground);
    expect(result.code).toBe(1);
    const log = result.stderr.match(/日志：(.+)\n/)?.[1];
    expect(log).toBeDefined();
    expect(statSync(log!).mode & 0o077).toBe(0);
    const output = readFileSync(log!, 'utf8');
    expect(output).toContain('没有这个文件或目录：' + path);
    expect(output).toEndWith('DONE 1\n');
    expect(output).not.toContain(session.VIBENCH_SESSION_AUTH!);
    // It asked whose services these are, and touched none.
    const asked = readFileSync(join(root, 'launchctl.log'), 'utf8').trim().split('\n');
    expect(asked.map((line) => line.split(' ')[1])).toEqual(['print', 'print']);
    expect(server.requests).toEqual([]);
  });

  test.each(SESSION_MARKERS.map((marker) => [marker]))('%s alone is a session', async (marker) => {
    const home = fresh();
    const r = await run(['upgrade', '--from', 'x.tar.gz'], {
      HOME: home,
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      [marker]: marker === 'VIBENCH_DEVICE_HOME' ? home : 'x',
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(SESSION_REFUSAL);
    expect(written(home)).toEqual([]);
  });

  test('help lists status without advertising the upgrade override or client commands', async () => {
    const usage = await run(['upgrade', '--help'], sessionEnv(server.url));
    expect(usage.code).toBe(0);
    expect(usage.stdout).toContain('vibench upgrade [--from <包>]');
    const help = await run(['--help'], sessionEnv(server.url));
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('vibench issue');
    expect(help.stdout).not.toContain('help --all');
    expect(help.stdout).not.toContain('vibench setup');
    expect(help.stdout).toContain('vibench status [--json]');
    expect(help.stdout).not.toContain(allow);
    expect(usage.stdout).not.toContain(allow);
    expect(server.requests).toEqual([]);
  });
});

describe.concurrent('outside a session', () => {
  test('invalid uninstall combinations rejected before touching the installation. Even preview is session restricted', async () => {
    const home = fresh();
    const env = { HOME: home, VIBENCH_HOME: join(home, 'root') };
    for (const flags of [['--dry-run'], ['--full', '--yes'], ['--purge-data', '--full'], ['--full', '--full']]) {
      const r = await run(['uninstall', ...flags], env);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('用法：~/.vibench/bin/vibench uninstall');
    }
    const preview = await run(['uninstall', '--full', '--dry-run'], { ...env, VIBENCH_DEVICE_HOME: '' });
    expect(preview.stderr).toContain(SESSION_REFUSAL);
    expect(written(home)).toEqual([]);
  });
  /** The parts that name their readers, in the order the help gives them. */
  const parts = (text: string, order: string[]) => order.map((part) => text.indexOf(part));
  const ascending = (places: number[]) => places.every((at, i) => at > (places[i - 1] ?? -1));

  test('--help starts with this Mac (setup, status, open, user), then the client, then the commands of a session', async () => {
    const help = await run(['--help'], {});
    expect(help.stdout).toStartWith('管理这台 Mac 上的 Vibench：\n');
    const order = ['vibench setup', 'vibench status', 'vibench open', 'vibench user [<用户名>]', 'vibench help --all'];
    order.push('命令行客户端：让你自己终端里的 Agent 或脚本读写 Vibench。', '它不是网页登录', 'vibench login [--name');
    order.push('Vibench 启动的会话里，Agent 使用的命令：', 'vibench issue [N]', 'vibench licenses', '工作报告');
    expect({ order, ascending: ascending(parts(help.stdout, order)) }).toEqual({ order, ascending: true });
    // Commands that stop the host are named there, their usage is only in the full help.
    for (const usage of ['vibench upgrade', 'vibench rollback', 'vibench uninstall'])
      expect(help.stdout).not.toContain(usage);
  });

  test('help --all lists every management command first, then what --help has, and the operations last', async () => {
    const all = await run(['help', '--all'], {});
    expect(all.code).toBe(0);
    const order = ['vibench setup [--claude-proxy', 'vibench user [<用户名>] [--yes]', '命令行客户端：', '会话里，Agent'];
    order.push('vibench licenses', '工作报告', 'vibench import-issues <目录>');
    expect({ order, ascending: ascending(parts(all.stdout, order)) }).toEqual({ order, ascending: true });
    for (const line of [
      'vibench issue',
      'vibench setup',
      'vibench upgrade --recover',
      'vibench uninstall --full --dry-run',
      'vibench rollback',
      'vibench import-issues <目录>',
    ])
      expect(all.stdout).toContain(line);
  });

  test('dir works without an installation; the others need one; bad arguments say so', async () => {
    const home = fresh();
    const env = { HOME: home, VIBENCH_HOME: join(home, 'vh') };
    expect(await run(['dir'], env)).toEqual({ code: 0, stdout: `${join(home, 'vh')}\n`, stderr: '' });
    const status = await run(['status'], env);
    expect(status.code).toBe(1);
    expect(status.stderr).toStartWith('vibench：');
    expect(status.stderr).toContain('不是安装版的目录');
    const bad = await run(['status', '--bogus'], env);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("vibench：Unknown option '--bogus'");
    const extra = await run(['rollback', 'now'], env);
    expect(extra.stderr).toContain('多余的参数：now');
  });

  test('an upgrade cut short: changes are refused with how to recover; reads go on with a warning', async () => {
    const root = fresh();
    const home = join(root, 'h');
    installFake(home, buildPackage(join(root, 'p'), { version: '0.16.0-local.202611130001', migrations: 1 }));
    writeTestConfig(home, [4999, 4998]);
    writeMarker((await import('../../src/admin/home.ts')).adminPaths(home), {
      kind: 'upgrade',
      from: '0.16.0-local.202611130001',
      to: '0.16.0-local.202611130002',
      previous: null,
      phase: 'switching',
      snapshot: null,
      snapshotMigrations: null,
      createdVersion: true,
      startedAt: '2026-11-13T12:00:00.000Z',
    });
    const ctl = join(root, 'ctl');
    mkdirSync(ctl);
    const env = { HOME: join(root, 'user'), VIBENCH_HOME: home, ...fakeLaunchctlEnv(ctl) };
    const start = await run(['service', 'start'], env);
    expect(start.code).toBe(1);
    expect(start.stderr).toContain('在「switching」阶段中断了');
    expect(start.stderr).toContain('vibench upgrade --recover');
    expect(existsSync(join(ctl, 'launchctl.log'))).toBe(false);
    const get = await run(['config', 'get', 'server.port'], env);
    expect(get).toMatchObject({ code: 0, stdout: '4999\n' });
    expect(get.stderr).toContain('注意：上次的升级');
    // `user` alone reads the name; with one it changes the account.
    const { ctx, io } = testContext(home, { env });
    const sources = { env, osHome: env.HOME, execPath: process.execPath, compiled: false };
    expect(await runAdmin(['user'], sources, () => ctx)).toBe(0);
    expect(io.stdout).toContain('这台 Mac 还没有设置账号');
    expect(io.stderr).toContain('注意：上次的升级');
    const change = await run(['user', 'me'], env);
    expect(change.code).toBe(1);
    expect(change.stderr).toContain('vibench upgrade --recover');
  });
});
