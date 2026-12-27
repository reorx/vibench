// `vibench setup` (spec C4): after install.sh, its steps with scripted answers against a fake package's
// Server, relay script and Dispatcher, as real service-run processes, then the browser on the setup guide. Running
// it again skips what is done and asks nothing; skipped steps are asked again; a missing name, an existing account,
// a taken port and the adoption of live's device each say what to do.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  initialConfig,
  readConfig,
  readDispatcherToml,
  setValue,
  unsetValue,
  writeConfig,
} from '../../src/admin/config.ts';
import { pathSnapshot } from '../../src/admin/services.ts';
import { portlessStep, setup, type SetupRecord } from '../../src/admin/setup.ts';
import { fixedSystem, SW_VERS, testContext } from './support/context.ts';
import { buildPackage, freePorts, installFake, writeTestConfig } from './support/fake-package.ts';
import { failureOf } from './support/host.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-setup-');
afterAll(() => work.remove());
let count = 0;

/** The Claude proxy of these tests, a port that only listens: the launcher waits for it before the Dispatcher starts. */
const proxy = createServer((socket) => socket.destroy());
let claudeProxy: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  claudeProxy = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
});
afterAll(() => void proxy.close());

/** `portless list` as setup runs it (NO_COLOR=1), with nothing registered. */
const LIST = '/usr/bin/env NO_COLOR=1 /opt/portless list';
const LIST_EMPTY = { [LIST]: { code: 0, stdout: 'No active routes.\nStart an app with: portless <name> <command>\n' } };

/** A fresh install: package A under the home, config.toml with free ports, nothing else. */
async function freshHost(
  options: { answers?: string[]; which?: Record<string, string>; env?: Record<string, string> } = {},
) {
  const root = join(work.path, String(++count));
  const home = join(root, 'h');
  mkdirSync(join(root, 'p'), { recursive: true });
  installFake(
    home,
    buildPackage(join(root, 'p'), { version: '0.16.0-local.202611130001', migrations: 2, appVersion: '1' }),
  );
  const ports = await freePorts();
  writeTestConfig(home, ports);
  const system = fixedSystem({
    which: options.which,
    runs: { ...LIST_EMPTY, [`/usr/bin/open http://127.0.0.1:${ports[1]}/welcome`]: { code: 0 } },
  });
  // Not the SSH session the tests themselves may run in.
  const env = { SSH_CONNECTION: undefined, SSH_TTY: undefined, SSH_CLIENT: undefined, ...options.env };
  const made = testContext(home, { answers: options.answers, system, env });
  return { ...made, home, ports, system, root };
}

const opsLog = (home: string) =>
  existsSync(join(home, 'run', 'fake-ops.log'))
    ? readFileSync(join(home, 'run', 'fake-ops.log'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { script: string; args: string[]; stdin: string })
    : [];
/** The accounts setup made: the set-user calls that are not `--show`, which only reads the name. */
const accounts = (home: string) => opsLog(home).filter((op) => op.script === 'set-user' && op.args[0] !== '--show');
const pairCodes = (home: string) =>
  existsSync(join(home, 'run', 'fake-pair-codes.log'))
    ? readFileSync(join(home, 'run', 'fake-pair-codes.log'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];

describe.concurrent('vibench setup', () => {
  test('below macOS 15, or when the version cannot be read: refused before anything is asked or written', async () => {
    const host = await freshHost();
    try {
      const tree = () => readdirSync(host.home, { recursive: true }).sort();
      const before = tree();
      for (const [answer, message] of [
        ['14.8.3', 'Vibench 需要 macOS 15 或更新版本，这台是 macOS 14.8.3'],
        [null, '读不出这台 Mac 的系统版本（sw_vers -productVersion 输出「」），Vibench 需要 macOS 15 或更新版本'],
      ] as const) {
        host.ctx.system = fixedSystem({ outputs: { [SW_VERS]: answer } });
        expect((await failureOf(setup(host.ctx, { yes: false }))).message).toBe(message);
      }
      expect(tree()).toEqual(before);
      expect(host.io.stdout).toBe('');
      expect(host.ctx.services.loaded('server')).toBe(false);
    } finally {
      await host.services.stopAll();
    }
  });

  test('the first run does every step and opens the guide; the second skips what is done and asks nothing', async () => {
    const invite = 'vb_2x4y6z8a0b1c2d3e4f5g6h7j8k';
    const host = await freshHost({
      which: { portless: '/opt/portless' },
      // Portless: yes; account; password twice; Vibench's relay; invite; no Claude proxy.
      answers: ['', 'me', 'password1', 'password1', '1', '  ' + invite + '  ', ''],
    });
    try {
      // config.toml without the agent key: setup fills in what is missing.
      writeConfig(host.ctx.paths.config, unsetValue(readConfig(host.ctx.paths.config).config, 'secrets.agent_key'));
      await setup(host.ctx, { yes: false });
      expect(readFileSync(join(host.home, 'Vibench.app/Contents/MacOS/Vibench'), 'utf8')).toBe('1');
      const { paths } = host.ctx;
      const config = readConfig(paths.config).config.values;
      expect(config['portless.name']).toBe('vibench');
      expect(host.io.asked[0]).toContain('找到了 Portless：登记 https://vibench.localhost 作为本机的浏览器入口吗？');
      expect(config['server.secure_cookie']).toBe(true);
      expect(String(config['secrets.agent_key'])).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const ops = opsLog(host.home);
      expect(accounts(host.home)).toMatchObject([{ args: ['me'], stdin: 'password1\n' }]);
      // Whose name and password these are, said once and before the name is asked for.
      const local = '这组用户名和密码只保存在这台 Mac 上，只用来登录这台 Mac 的 Vibench 网页，和别的 Mac 无关。\n';
      expect(host.io.stdout.split(local)).toHaveLength(2);
      expect(host.io.stdout.split(local)[0]).not.toContain('账号 me 已设置');
      expect(ops.find((op) => op.args[0] === 'join')).toMatchObject({
        args: ['join', '--invite-stdin'],
        stdin: invite,
      });
      expect(pairCodes(host.home)).toEqual([{ command: 'pair_code', name: 'test-mac' }]);
      expect(readDispatcherToml(paths.dispatcherToml)).toMatchObject({
        server_url: `http://127.0.0.1:${host.ports[0]}`,
        token: 'tok_CODE-1234',
        claude_proxy: 'none',
      });
      // The pairing goes to 127.0.0.1 past any proxy.
      expect(readFileSync(join(host.home, 'run', 'fake-pair.log'), 'utf8')).toContain('no_proxy=*');
      expect(host.services.loaded('server') && host.services.loaded('dispatcher')).toBe(true);
      const out = host.io.stdout;
      expect(out).not.toContain(invite);
      // The Agents and the phone are the guide's: nothing of them here.
      expect(out).not.toMatch(/claude 2|codex|手机配对|fake-link/i);
      // Said before the Dispatcher starts: its first steps may already raise the system's dialogs.
      expect(out.indexOf('先别急着点')).toBeGreaterThan(-1);
      expect(out.indexOf('先别急着点')).toBeLessThan(out.indexOf('在线。'));
      expect(out).toContain('https://vibench.localhost/welcome');
      expect(host.system.ran.filter((command) => command.startsWith('/usr/bin/open'))).toEqual([
        '/usr/bin/open https://vibench.localhost/welcome',
      ]);

      const again = testContext(host.home, {
        osHome: host.osHome,
        services: host.services,
        system: host.system,
        answers: [],
        env: { SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' },
      });
      const opened = host.system.ran.length;
      await setup(again.ctx, { yes: false });
      expect(again.io.asked).toEqual([]);
      expect(again.io.stdout).toContain('这台 Mac 已经有账号，用户名：me。重设密码：~/.vibench/bin/vibench user me\n');
      expect(again.io.stdout).not.toContain('这组用户名和密码');
      expect(again.io.stdout).toContain('已经加入了');
      expect(again.io.stdout).toContain('已经配对过了');
      // Over SSH the browser would open on a screen nobody is at: the address alone.
      expect(again.io.stdout).toContain('https://vibench.localhost/welcome');
      expect(host.system.ran.slice(opened).some((command) => command.startsWith('/usr/bin/open'))).toBe(false);
      expect(accounts(host.home)).toHaveLength(1);
      expect(pairCodes(host.home)).toHaveLength(1);
      // Nothing changed: neither service was started again.
      expect(host.services.starts).toEqual({ server: 1, dispatcher: 1 });
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('the account is asked for until there is a name; a skipped relay is asked again', async () => {
    const host = await freshHost({ answers: ['', ' ', 'me', 'password1', 'password1', '3'] });
    try {
      await setup(host.ctx, { yes: false, claudeProxy });
      expect(host.io.asked.filter((question) => question.includes('用户名'))).toHaveLength(3);
      expect(host.io.stdout).toContain('没有账号就登不进网页');
      expect(accounts(host.home)).toMatchObject([{ args: ['me'] }]);
      expect(host.io.stdout).toContain('跳过了。以后用 ~/.vibench/bin/vibench relay join 加入');
      expect(host.io.stdout).toContain(`http://127.0.0.1:${host.ports[1]}/welcome`);
      expect(readDispatcherToml(host.ctx.paths.dispatcherToml)?.claude_proxy).toBe(claudeProxy);
      const again = testContext(host.home, {
        osHome: host.osHome,
        services: host.services,
        system: host.system,
        answers: ['3'],
      });
      await setup(again.ctx, { yes: false });
      expect(again.io.asked).toHaveLength(1);
      expect(again.io.asked[0]).toContain('1) 粘贴准入码');
      expect(host.io.stdout).toContain('https://vibench.dev/survey');
      expect(host.io.stdout).toContain('账号 → 连接新设备');
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('a refused invite stops setup with the whole message; running it again asks for the invite again', async () => {
    const host = await freshHost({ answers: ['', 'me', 'password1', 'password1', '1', 'REFUSED-FULL'] });
    try {
      const failure = await setup(host.ctx, { yes: false, claudeProxy }).catch((e: Error) => e);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain('加入中转失败：中转已满，这次没有用掉准入码。你已排队，轮到你时会发邮件。');
      expect((failure as Error).message).toContain('查看申请  https://vibench.dev/survey#status');
      expect(JSON.stringify(opsLog(host.home))).toContain('REFUSED-FULL');
      expect(host.io.stdout + (failure as Error).message).not.toContain('REFUSED-FULL');
      const again = testContext(host.home, {
        osHome: host.osHome,
        services: host.services,
        system: host.system,
        answers: ['1', 'INVITE-OK'],
      });
      await setup(again.ctx, { yes: false, claudeProxy });
      expect(again.io.asked.filter((question) => question.includes('准入码'))).toHaveLength(2);
      expect(again.io.stdout).toContain('已加入');
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('with nobody answering it stops at the account instead of asking for ever', async () => {
    const host = await freshHost({ answers: [] });
    try {
      expect((await failureOf(setup(host.ctx, { yes: false }))).message).toContain('没有设置账号');
      expect(host.services.starts.dispatcher).toBe(0);
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('a host that already has an account keeps it: shows the name it has now, not the one setup once wrote down', async () => {
    const host = await freshHost({ answers: ['3', ''] });
    try {
      mkdirSync(join(host.home, 'run'), { recursive: true });
      writeFileSync(join(host.home, 'run', 'fake-user'), 'bob');
      writeFileSync(join(host.home, 'run', 'setup.json'), JSON.stringify({ user: 'alice' }));
      await setup(host.ctx, { yes: false });
      expect(host.io.stdout).toContain('这台 Mac 已经有账号，用户名：bob。重设密码：~/.vibench/bin/vibench user bob\n');
      expect(host.io.stdout).not.toContain('alice');
      expect(host.io.asked.filter((question) => /用户名|密码/.test(question))).toEqual([]);
      expect(accounts(host.home)).toEqual([]);
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('a taken port: says which key to change, starts nothing', async () => {
    const host = await freshHost();
    const taken = createServer().listen(host.ports[1], '127.0.0.1');
    try {
      await new Promise((resolve) => taken.once('listening', resolve));
      expect((await failureOf(setup(host.ctx, { yes: false }))).message).toContain(
        `端口 ${host.ports[1]} 已经被占用：换一个（~/.vibench/bin/vibench config set server.web_port <端口>）`,
      );
      expect(host.services.starts).toEqual({ server: 0, dispatcher: 0 });
    } finally {
      taken.close();
      await host.services.stopAll();
    }
  }, 30_000);

  test('removed device: replace only local credentials', async () => {
    for (const local of [true, false]) {
      const host = await freshHost({ answers: ['me', 'password1', 'password1', '3'] });
      try {
        const file = host.ctx.paths.dispatcherToml;
        const url = local ? `http://127.0.0.1:${host.ports[0]}` : 'http://other:4631';
        const original = `server_url = "${url}"\ntoken = "old"\ndispatcher_id = "dsp_removed"\nclaude_proxy = "${claudeProxy}"\n`;
        writeFileSync(file, original);
        if (local) {
          await setup(host.ctx, { yes: false });
          expect(host.io.stdout).toContain('之前的配对已经失效');
          expect(readDispatcherToml(file)).toMatchObject({ dispatcher_id: 'dsp_host', claude_proxy: claudeProxy });
        } else {
          expect((await failureOf(setup(host.ctx, { yes: false }))).message).toContain('没有连上 Server');
          expect(readFileSync(file, 'utf8')).toBe(original);
          expect(pairCodes(host.home)).toEqual([]);
        }
      } finally {
        await host.services.stopAll();
      }
    }
  }, 30_000);

  test('--adopt-device pairs live again under its device id, keeping the rest of dispatcher.toml', async () => {
    const host = await freshHost({ answers: ['me', 'password1', 'password1', '3'] });
    try {
      writeFileSync(
        host.ctx.paths.dispatcherToml,
        `server_url = "http://127.0.0.1:4630"\ntoken = "shared-secret"\ndispatcher_id = "dsp_live"\nherdr = true\nclaude_proxy = "${claudeProxy}"\n`,
        { mode: 0o600 },
      );
      await setup(host.ctx, { yes: false, adoptDevice: 'dsp_live' });
      expect(pairCodes(host.home)).toEqual([{ command: 'pair_code', name: 'test-mac', adoptDeviceId: 'dsp_live' }]);
      expect(readFileSync(join(host.home, 'run', 'fake-pair.log'), 'utf8')).toContain('replace=yes');
      expect(readDispatcherToml(host.ctx.paths.dispatcherToml)).toMatchObject({
        token: 'tok_CODE-1234',
        herdr: true,
        claude_proxy: claudeProxy,
      });
      expect(host.io.stdout).toContain('已重新配对，沿用设备 dsp_live');
      // claude_proxy was set: not asked.
      expect(host.io.asked.some((question) => question.includes('代理'))).toBe(false);
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);
});

/** The Portless question alone (S7): a context with no services started, `portless list` answered by `listed`. */
function portlessHost(listed: { code: number | null; stdout: string } | undefined, answers: string[] = []) {
  const home = join(work.path, String(++count), 'h');
  mkdirSync(home, { recursive: true });
  const system = fixedSystem({ which: { portless: '/opt/portless' }, runs: listed ? { [LIST]: listed } : {} });
  const made = testContext(home, { answers, system });
  const config = setValue(initialConfig({ agentKey: 'k'.repeat(43) }), 'server.web_port', '4638');
  const record: SetupRecord = {};
  return { ...made, config, record, system };
}
const routes = (...lines: string[]) => ({
  code: 0,
  stdout: `\nActive routes:\n\n${lines.map((line) => `  ${line}\n`).join('')}\n`,
});

describe('setup and Portless (P20)', () => {
  test('nothing registered: asks about https://vibench.localhost; yes sets the name and the Secure cookie', async () => {
    const h = portlessHost(LIST_EMPTY[LIST], ['']);
    const config = await portlessStep(h.ctx, false, h.config, h.record);
    expect(h.io.asked).toEqual(['找到了 Portless：登记 https://vibench.localhost 作为本机的浏览器入口吗？ [Y/n] ']);
    expect(config.values['portless.name']).toBe('vibench');
    expect(config.values['server.secure_cookie']).toBe(true);
    expect(h.record.portless).toBe('registered');
  });

  test('already pointing at this host’s web port: the same question', async () => {
    const h = portlessHost(routes('https://vibench.localhost  ->  localhost:4638  (alias)'), ['y']);
    const config = await portlessStep(h.ctx, false, h.config, h.record);
    expect(h.io.asked[0]).toContain('登记 https://vibench.localhost');
    expect(config.values['portless.name']).toBe('vibench');
  });

  test('held by another port: not overwritten; asks for another name, which is checked too', async () => {
    const h = portlessHost(
      routes(
        'https://vibench.localhost  ->  localhost:4621  (alias)',
        'https://taken.localhost  ->  localhost:9000  (pid 12)',
      ),
      ['Bad_Name', 'my-mac'],
    );
    const config = await portlessStep(h.ctx, false, h.config, h.record);
    expect(h.io.stdout).toContain(
      'https://vibench.localhost 已经指向 localhost:4621（这台 Mac 上别的程序在用），不覆盖它。',
    );
    expect(h.io.asked[0]).toBe('换个名字登记吗？输入名字（小写字母、数字和连字符），直接回车跳过：');
    expect(h.io.asked).toHaveLength(2);
    expect(config.values['portless.name']).toBe('my-mac');
    expect(config.values['server.secure_cookie']).toBe(true);
    expect(h.record.portless).toBe('registered');

    const taken = portlessHost(
      routes(
        'https://vibench.localhost  ->  localhost:4621  (alias)',
        'https://taken.localhost  ->  localhost:9000  (pid 12)',
      ),
      ['taken'],
    );
    const unchanged = await portlessStep(taken.ctx, false, taken.config, taken.record);
    expect(taken.io.stdout).toContain('https://taken.localhost 也已经指向 localhost:9000');
    expect(unchanged.values['portless.name']).toBeUndefined();
    expect(taken.record.portless).toBe('declined');

    const blank = portlessHost(routes('https://vibench.localhost  ->  localhost:4621  (alias)'), ['']);
    expect((await portlessStep(blank.ctx, false, blank.config, blank.record)).values['portless.name']).toBeUndefined();
    expect(blank.io.stdout).toContain('~/.vibench/bin/vibench config set portless.name <名字>');
    expect(blank.record.portless).toBe('declined');
  });

  test('held by another port with --yes: skipped without a question, and how to set a name later', async () => {
    const h = portlessHost(routes('https://vibench.localhost  ->  localhost:4621  (alias)'));
    const config = await portlessStep(h.ctx, true, h.config, h.record);
    expect(h.io.asked).toEqual([]);
    expect(h.io.stdout).toContain('不覆盖它');
    expect(h.io.stdout).toContain('以后可以 ~/.vibench/bin/vibench config set portless.name <名字>');
    // Nothing in config.toml changes, server.secure_cookie included.
    expect(config).toBe(h.config);
    expect(h.record.portless).toBe('declined');
  });

  test('nothing registered with --yes: registered without a question', async () => {
    const h = portlessHost(LIST_EMPTY[LIST]);
    expect((await portlessStep(h.ctx, true, h.config, h.record)).values['portless.name']).toBe('vibench');
    expect(h.io.asked).toEqual([]);
  });

  test('the routes cannot be read: says why, skips, not asked again', async () => {
    for (const listed of [{ code: 1, stdout: '' }, { code: 0, stdout: 'Something new\n' }, undefined]) {
      const h = portlessHost(listed, ['y']);
      const config = await portlessStep(h.ctx, false, h.config, h.record);
      expect(h.io.asked).toEqual([]);
      expect(h.io.stdout).toMatch(/Portless：查不了已有的路由（portless list .+），这次不登记/);
      expect(config.values['portless.name']).toBeUndefined();
      expect(h.record.portless).toBe('declined');
    }
  });

  test('asked once: a recorded answer, a name already set or no portless on PATH asks nothing', async () => {
    const answered = portlessHost(LIST_EMPTY[LIST]);
    answered.record.portless = 'declined';
    expect(await portlessStep(answered.ctx, false, answered.config, answered.record)).toBe(answered.config);
    const named = portlessHost(LIST_EMPTY[LIST]);
    const config = setValue(named.config, 'portless.name', 'vibench-live');
    expect(await portlessStep(named.ctx, false, config, named.record)).toBe(config);
    const none = portlessHost(LIST_EMPTY[LIST]);
    const bare = testContext(join(none.ctx.home, '..', 'h2'), { system: fixedSystem() });
    expect(await portlessStep(bare.ctx, false, none.config, none.record)).toBe(none.config);
    for (const h of [answered, named, none]) expect(h.system.ran).toEqual([]);
  });
});

describe('the PATH of the services', () => {
  const HOME = '/Users/me';
  const OURS = [`${HOME}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin'];

  test('keeps the terminal’s order and adds where Agents are installed, present or not', () => {
    expect(pathSnapshot('/opt/homebrew/bin:/usr/bin:/me/tools', HOME).split(':')).toEqual([
      '/opt/homebrew/bin',
      '/usr/bin',
      '/me/tools',
      `${HOME}/.local/bin`,
      '/usr/local/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
    ]);
    expect(pathSnapshot(undefined, HOME).split(':').slice(0, 3)).toEqual(OURS);
  });

  test('for any PATH: nothing twice, every directory of ours in it, the rest in the order it had', () => {
    const pool = [...OURS, '/usr/bin', '/bin', '/a', '/b', 'relative', '', '/x/node_modules/.bin', '/y/node-gyp-bin'];
    let seed = 20261217;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 300; i++) {
      const given = Array.from({ length: Math.floor(random() * 9) }, () => pool[Math.floor(random() * pool.length)]!);
      const made = pathSnapshot(given.join(':'), HOME).split(':');
      expect(new Set(made).size).toBe(made.length);
      for (const dir of OURS) expect(made).toContain(dir);
      const kept = [...new Set(given)].filter(
        (dir) => dir.startsWith('/') && !dir.includes('/node_modules/') && !dir.endsWith('/node-gyp-bin'),
      );
      expect(made.slice(0, kept.length)).toEqual(kept);
    }
  });
});
