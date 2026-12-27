// The commands around the services and the Server's scripts (spec C4 ops.ts): `service …` against the real
// launchdServices and a fake launchctl (order, confirmation, a fresh PATH on enable), `user` and `relay join`
// (secrets through standard input, never argv), and the author's operations with `vibench`'s arguments
// pointed at this host's database.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LABELS, plistContent, plistPath, writePlist } from '../../src/admin/launchd.ts';
import { relayStatus } from '../../src/admin/node-admin.ts';
import { REVOKED, opsCommand, relayCommand, serviceCommand, userCommand, logsCommand } from '../../src/admin/ops.ts';
import { launchdServices, plistPathValue } from '../../src/admin/services.ts';
import { hostStatus, renderStatus } from '../../src/admin/status.ts';
import { installedHost } from './support/host.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-ops-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

async function launchdHost(options: { answers?: string[]; interactive?: boolean } = {}) {
  const host = await installedHost(root(), { running: false, ...options });
  const { ctx } = host;
  ctx.services = launchdServices({
    home: ctx.home,
    osHome: ctx.osHome,
    launchctl: ctx.launchctl,
    path: '/opt/new/bin:/usr/bin:/bin',
    binary: ctx.runtime.binary,
  });
  const log = () =>
    readFileSync(join(host.launchctlDir, 'launchctl.log'), 'utf8')
      .trim()
      .split('\n')
      .filter((line) => /bootstrap|bootout/.test(line))
      .map((line) => line.replace(/^launchctl (\w+) .*com\.vibench\.(\w+).*$/, '$1 $2'));
  return { ...host, log };
}

const ops = (home: string) =>
  readFileSync(join(home, 'run', 'fake-ops.log'), 'utf8')
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as {
          program: string;
          script: string;
          args: string[];
          stdin: string;
          db: string;
          agentKey: boolean;
        },
    );

describe.concurrent('vibench service', () => {
  test('unpaired: reject explicit Dispatcher before confirmation, start only Server otherwise', async () => {
    const host = await launchdHost({ interactive: false });
    const { ctx } = host;
    writeFileSync(ctx.paths.dispatcherToml, 'claude_proxy = "none"');
    for (const action of ['start', 'enable', 'restart'])
      await expect(serviceCommand(ctx, action, 'dispatcher', false)).rejects.toThrow('运行 ~/.vibench/bin/vibench setup');
    expect(existsSync(join(host.launchctlDir, 'launchctl.log'))).toBe(false);
    await serviceCommand(ctx, 'start', 'server', false);
    expect(host.io.stdout).toBe('已启动。\n');
    await ctx.services.start('dispatcher');
    await serviceCommand(ctx, 'restart', undefined, true);
    expect(host.log()).toEqual([
      'bootstrap server',
      'bootstrap dispatcher',
      'bootout dispatcher',
      'bootout server',
      'bootstrap server',
    ]);
    expect(host.io.stdout).toContain('server 已重启。\n没有启动 dispatcher');
    for (const action of ['start', 'enable']) {
      await serviceCommand(ctx, 'stop', undefined, true);
      await serviceCommand(ctx, action, undefined, false);
      expect(host.log().slice(-2)).toEqual(['bootout server', 'bootstrap server']);
      expect(host.io.stdout).toEndWith(
        'server 已启动。\n没有启动 dispatcher：这台 Mac 还没有设置完。运行 ~/.vibench/bin/vibench setup，做过的步骤会自动跳过。\n',
      );
    }
    await serviceCommand(ctx, 'disable', undefined, true);
    expect(host.log().at(-1)).toBe('bootout server');
  });

  test('start and restart: the Server first up, the Dispatcher first down; restart asks first', async () => {
    const host = await launchdHost({ interactive: false });
    const { ctx } = host;
    expect(existsSync(ctx.paths.logs)).toBe(false);
    await serviceCommand(ctx, 'start', undefined, false);
    // The plists log to logs/launchd-*.log: launchd needs the folder, install.sh does not make it.
    expect(existsSync(ctx.paths.logs)).toBe(true);
    await expect(serviceCommand(ctx, 'restart', undefined, false)).rejects.toThrow('会停掉 Dispatcher');
    await serviceCommand(ctx, 'restart', undefined, true);
    // Only the Server: the sessions go on, nothing to confirm.
    await serviceCommand(ctx, 'stop', 'server', false);
    expect(host.log()).toEqual([
      'bootstrap server',
      'bootstrap dispatcher',
      'bootout dispatcher',
      'bootout server',
      'bootstrap server',
      'bootstrap dispatcher',
      'bootout server',
    ]);
    await serviceCommand(ctx, 'status', undefined, false);
    expect(host.io.stdout).toContain('server：没有运行\ndispatcher：运行中（pid 4242）\n');
  }, 30_000);

  test('status does not take the services of another installation for ours, and says how to get the name back', async () => {
    const host = await launchdHost();
    const { ctx } = host;
    const osHome = join(ctx.osHome, '..', 'other-user');
    const file = plistPath(osHome, LABELS.server);
    writePlist(file, plistContent({ service: 'server', home: join(osHome, '.vibench'), osHome, path: '/bin' }));
    ctx.launchctl.bootstrap(file);
    const line =
      `server：没有运行。launchd 里的 com.vibench.server 属于另一份安装（${file}），没有动它。` +
      `确认那一份不用了，先运行 launchctl bootout gui/${process.getuid!()}/com.vibench.server，再启动这一份`;
    const status = await hostStatus(ctx);
    expect(status.services.server).toMatchObject({ loaded: false, state: null, pid: null, foreign: file });
    expect(status.services.dispatcher).toMatchObject({ loaded: false, foreign: null });
    expect(renderStatus(status)).toContain(`${line}\ndispatcher：没有运行\n`);
    await serviceCommand(ctx, 'status', undefined, false);
    expect(host.io.stdout).toContain(`${line}\ndispatcher：没有运行\n`);
  }, 30_000);

  test('enable writes the plist with the terminal’s PATH; start keeps the one it has; disable removes it', async () => {
    const host = await launchdHost();
    const { ctx } = host;
    const plist = plistPath(ctx.osHome, LABELS.server);
    mkdirSync(join(plist, '..'), { recursive: true });
    await serviceCommand(ctx, 'start', 'server', false);
    expect(plistPathValue(plist)).toBe('/opt/new/bin:/usr/bin:/bin');
    writeFileSync(plist, readFileSync(plist, 'utf8').replace('/opt/new/bin:', '/opt/old/bin:'));
    await serviceCommand(ctx, 'stop', 'server', false);
    await serviceCommand(ctx, 'start', 'server', false);
    expect(plistPathValue(plist)).toBe('/opt/old/bin:/usr/bin:/bin');
    await serviceCommand(ctx, 'enable', 'server', false);
    expect(plistPathValue(plist)).toBe('/opt/new/bin:/usr/bin:/bin');
    await serviceCommand(ctx, 'disable', 'server', false);
    expect(Bun.file(plist).size).toBe(0);
    expect(readFileSync(join(host.launchctlDir, 'launchctl.log'), 'utf8')).toContain(
      'disable gui/501/com.vibench.server',
    );
    await expect(serviceCommand(ctx, 'reload', undefined, false)).rejects.toThrow('用法：~/.vibench/bin/vibench service');
  }, 30_000);
});

/** The set-user calls that change something: `--show` only reads. */
const changes = (home: string) => ops(home).filter((op) => op.script === 'set-user' && op.args[0] !== '--show');

describe.concurrent('vibench user', () => {
  /** A host whose account is `alice`, or without one. */
  async function userHost(options: { account?: string; answers?: string[]; interactive?: boolean } = {}) {
    const host = await installedHost(root(), { running: false, ...options });
    mkdirSync(host.ctx.paths.run, { recursive: true });
    const file = join(host.ctx.paths.run, 'fake-user');
    if (options.account) writeFileSync(file, options.account);
    return { ...host, account: () => (existsSync(file) ? readFileSync(file, 'utf8') : null) };
  }

  test('without a name: this Mac’s user name and how to set its password, or that there is none; asks and changes nothing', async () => {
    const alice = await userHost({ account: 'alice', interactive: false });
    await userCommand(alice.ctx);
    expect(alice.io.stdout).toBe('这台 Mac 上 Vibench 的用户名：alice\n重设密码：~/.vibench/bin/vibench user alice\n');
    const none = await userHost({ interactive: false });
    await userCommand(none.ctx);
    expect(none.io.stdout).toBe('这台 Mac 还没有设置账号。运行 ~/.vibench/bin/vibench setup 完成设置。\n');
    for (const host of [alice, none]) {
      expect(host.io.asked).toEqual([]);
      expect(ops(host.home)).toMatchObject([{ script: 'set-user', args: ['--show'], stdin: '' }]);
    }
  }, 30_000);

  test('a first account, then a new password for it: the password twice, through standard input', async () => {
    const host = await userHost({ answers: ['password1', 'password1', 'password2', 'password2', 'a', 'b'] });
    const { ctx } = host;
    await userCommand(ctx, 'me');
    expect(host.io.stdout).toContain('已为 me 设置密码');
    expect(changes(host.home)).toMatchObject([{ args: ['me'], stdin: 'password1\n', agentKey: true }]);
    await userCommand(ctx, 'me');
    expect(changes(host.home)[1]).toMatchObject({ args: ['me'], stdin: 'password2\n' });
    expect(host.io.asked.every((question) => question.includes('输入不显示'))).toBe(true);
    await expect(userCommand(ctx, 'me')).rejects.toThrow('两次输入的密码不一样');
  }, 30_000);

  test('another name: asks before the password whether to rename; no leaves everything as it was', async () => {
    const host = await userHost({ account: 'alice', answers: ['n', 'y', 'password1', 'password1'] });
    const { ctx } = host;
    const question =
      '这台 Mac 已经有账号 alice（一台 Mac 只有一个账号）。把它改名为 bob 并设新密码吗？原来的登录都会退出。 [y/N] ';
    await expect(userCommand(ctx, 'bob')).rejects.toThrow('没有确认，什么都没有改');
    expect(host.io.asked).toEqual([question]);
    expect(changes(host.home)).toEqual([]);
    expect(host.account()).toBe('alice');
    await userCommand(ctx, 'bob');
    expect(host.io.asked.slice(1)).toEqual([question, expect.stringContaining('密码'), expect.stringContaining('再输一次')]);
    expect(changes(host.home)).toMatchObject([{ args: ['bob', '--rename'], stdin: 'password1\n' }]);
    expect(host.account()).toBe('bob');
    expect(host.io.stdout).toBe('账号已改名为 bob 并设了新密码，原来的登录都已退出。\n');
  }, 30_000);

  test('another name with nobody to confirm: refused with --yes named; --yes goes straight to the password', async () => {
    const silent = await userHost({ account: 'alice', interactive: false });
    await expect(userCommand(silent.ctx, 'bob')).rejects.toThrow(/已经有账号 alice.*--yes/);
    expect(silent.io.asked).toEqual([]);
    expect(changes(silent.home)).toEqual([]);
    const sure = await userHost({ account: 'alice', answers: ['password1', 'password1'] });
    await userCommand(sure.ctx, 'bob', { yes: true });
    expect(sure.io.asked).toHaveLength(2);
    expect(changes(sure.home)).toMatchObject([{ args: ['bob', '--rename'] }]);
  }, 30_000);
});

describe.concurrent('the Server’s scripts', () => {

  test.each([
    ['REFUSED-FULL', ['你已排队，轮到你时会发邮件。', '查看申请  https://vibench.dev/survey#status']],
    ['REFUSED-UNKNOWN', ['加入结果未确认。请再提交一次同一枚准入码。']],
  ])('relay join: a refusal prints the Server’s whole message, on its own lines, without the invite (%s)', async (invite, lines) => {
    const host = await installedHost(root(), { running: false, answers: [invite] });
    const failure = await relayCommand(host.ctx, ['join'], { yes: false }).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toMatch(/^加入中转失败：/);
    for (const line of lines) expect(message).toContain(line);
    expect(message + host.io.stdout).not.toContain(invite);
  });

  test.each(['ri_A-z_' + '9'.repeat(39), 'vb_2x4y6z8a0b1c2d3e4f5g6h7j8k'])(
    'relay join: the invite through standard input; a bad one says why',
    async (invite) => {
      const host = await installedHost(root(), { running: false, answers: ['WRONG', '  ' + invite + '  '] });
      const { ctx } = host;
      await expect(relayCommand(ctx, ['join'], { yes: false })).rejects.toThrow('加入中转失败：邀请码无效');
      expect(host.io.stdout).toContain('https://vibench.dev/survey');
      expect(host.io.asked[0]).toContain('准入码');
      await relayCommand(ctx, ['join'], { url: 'wss://relay.example', yes: false });
      expect(host.io.stdout.match(/vibench\.dev\/survey/g)).toHaveLength(1);
      expect(host.io.stdout).not.toContain(invite);
      expect(ops(host.home).at(-1)).toMatchObject({
        args: ['join', '--invite-stdin', '--url', 'wss://relay.example'],
        stdin: invite,
      });
      expect(ops(host.home).every((op) => !op.args.join(' ').includes(invite))).toBe(true);
      expect(REVOKED).toMatch(/维护者撤销.*这台 Mac.*重新加入.*vibench relay leave --yes.*原准入码.*联系维护者/);
      const beforeLeave = host.io.stdout;
      await relayCommand(ctx, ['leave'], { yes: true });
      expect(() => JSON.parse(host.io.stdout.slice(beforeLeave.length))).not.toThrow();
      expect(host.io.stderr).toContain('名额不会释放。这台 Mac 可以用原准入码重新加入');
      expect(ops(host.home).at(-1)?.args).toEqual(['leave', '--yes']);
      await relayCommand(ctx, ['pair-link'], { yes: false });
      expect(host.io.stdout).toContain('https://app.vibench.dev/pair#fake-link');
    },
    30_000,
  );

  test('the author’s operations: vibench’s arguments, on this host’s database', async () => {
    const host = await installedHost(root(), { running: false });
    const { ctx } = host;
    const cwd = root();
    mkdirSync(join(cwd, 'export'), { recursive: true });
    await expect(Promise.resolve().then(() => opsCommand(ctx, 'import-issues', ['export'], cwd))).rejects.toThrow(
      '里没有 project.json',
    );
    writeFileSync(join(cwd, 'export', 'project.json'), '{}');
    opsCommand(ctx, 'import-issues', ['export', '--project', 'app'], cwd);
    opsCommand(ctx, 'stop-session', ['ses_1'], cwd);
    opsCommand(ctx, 'remove-verification', ['iss_1', '--number', '2', '--apply'], cwd);
    expect(() => opsCommand(ctx, 'sync-dev', ['app'], cwd)).toThrow('vibench sync-dev 要 --from <开发库的路径>');
    opsCommand(ctx, 'sync-dev', ['app', '--from', 'dev.sqlite'], cwd);
    const db = ctx.paths.database;
    expect(ops(host.home).map((op) => [op.script, op.args])).toEqual([
      ['dev-to-live', ['import-json', join(cwd, 'export'), '--project', 'app', '--to', db]],
      ['session-stop', ['ses_1', '--db', db]],
      ['verification-remove', ['iss_1', '--number', '2', '--apply', '--db', db]],
      ['dev-to-live', ['sync', 'app', '--from', join(cwd, 'dev.sqlite'), '--to', db]],
    ]);
    expect(() => logsCommand(ctx, 'server', { follow: false, lines: 10 })).toThrow('server 还没有在后台服务里运行过');
  }, 30_000);

  test('a version without node/: every script by the current version’s bin/vibench __server-cli, input and environment as before', async () => {
    const host = await installedHost(root(), {
      running: false,
      installed: { node: false },
      answers: ['password1', 'password1', 'INVITE-OK'],
    });
    const { ctx } = host;
    expect(existsSync(join(ctx.paths.current, 'node'))).toBe(false);
    await userCommand(ctx, 'me');
    await relayCommand(ctx, ['join'], { yes: false });
    expect(relayStatus(ctx)).toMatchObject({ membership: 'joined' });
    const cwd = root();
    mkdirSync(join(cwd, 'export'), { recursive: true });
    writeFileSync(join(cwd, 'export', 'project.json'), '{}');
    opsCommand(ctx, 'import-issues', ['export'], cwd);
    opsCommand(ctx, 'stop-session', ['ses_1'], cwd);
    opsCommand(ctx, 'remove-verification', ['iss_1', '--number', '2'], cwd);
    const db = ctx.paths.database;
    const program = join(ctx.paths.current, 'bin', 'vibench');
    expect(ops(host.home).map((op) => [op.program, op.script, op.args, op.stdin, op.db, op.agentKey])).toEqual([
      [program, 'set-user', ['--show'], '', db, true],
      [program, 'set-user', ['me'], 'password1\n', db, true],
      [program, 'relay', ['join', '--invite-stdin'], 'INVITE-OK', db, true],
      [program, 'relay', ['status'], '', db, true],
      [program, 'dev-to-live', ['import-json', join(cwd, 'export'), '--to', db], '', db, true],
      [program, 'session-stop', ['ses_1', '--db', db], '', db, true],
      [program, 'verification-remove', ['iss_1', '--number', '2', '--db', db], '', db, true],
    ]);
  }, 30_000);
});
