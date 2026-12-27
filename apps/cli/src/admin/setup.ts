// `vibench setup` (spec PRD「vibench setup」, 逻辑变动 setup): after install.sh, what has to be done in a terminal:
// account, relay, the host's own Dispatcher, the background services. Before them, unseen, config.toml and the
// Server's LaunchAgent (every later step needs a running Server). The system's permissions, the Agents and the
// phone are the setup guide's, which it opens in the browser at the end. Running it again skips what is done: an
// account, a joined relay, a paired Dispatcher.
import { CLI } from '../display-command.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import {
  DEFAULT_PORTLESS_NAME,
  fillDefaults,
  initialConfig,
  readConfig,
  readDispatcherToml,
  serializeConfig,
  setValue,
  settings,
  updateDispatcherToml,
  writeConfig,
  type HostConfig,
} from './config.ts';
import { requireMacos, type AdminContext } from './context.ts';
import { ensureHomeDir } from './home.ts';
import { installApp } from './app.ts';
import { confirm } from './io.ts';
import { LABELS, plistPath } from './launchd.ts';
import { relayStatus } from './node-admin.ts';
import { APPLY_CODE, askPassword, askRelayCode, currentUser, relayJoin, REVOKED, setUser } from './ops.ts';
import { openInBrowser } from './open.ts';
import { pairCode, serverStatus } from './owner.ts';
import { nameState, portlessRoutes, runWithSystem } from './portless.ts';
import { dispatcherConfigured, dispatcherOnline, logOf, pathSnapshot, serverHealthy, waitFor } from './services.ts';

export interface SetupOptions {
  /** The default answer to every yes/no question. */
  yes: boolean;
  /** dispatcher.toml's claude_proxy: `none` or an HTTP(S) proxy; asked when not given and not set. */
  claudeProxy?: string;
  /** Pair the host's Dispatcher again, keeping this device id (live's switch, P3b), with `pair --replace`. */
  adoptDevice?: string;
}

/** run/setup.json: what setup did that it cannot ask the Server about. */
export interface SetupRecord {
  /** The answer about Portless, once asked. */
  portless?: 'registered' | 'declined';
}

function recordPath(ctx: AdminContext): string {
  return join(ctx.paths.run, 'setup.json');
}

function readRecord(ctx: AdminContext): SetupRecord {
  const file = recordPath(ctx);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as SetupRecord) : {};
}

function writeRecord(ctx: AdminContext, record: SetupRecord): void {
  mkdirSync(ctx.paths.run, { recursive: true, mode: 0o700 });
  writeFileSync(recordPath(ctx), JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
}

/** Whether something already listens on 127.0.0.1:`port`. */
function portTaken(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(true));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(false)));
  });
}

const PROXY = /^https?:\/\/[^\s/]+(:\d+)?\/?$/;

function heading(ctx: AdminContext, text: string): void {
  ctx.io.out(`\n${text}\n`);
}

export async function setup(ctx: AdminContext, options: SetupOptions): Promise<void> {
  requireMacos(ctx.system);
  const record = readRecord(ctx);
  let config = await prepare(ctx, options, record);
  await account(ctx);
  config = await relayStep(ctx, config);
  await dispatcherStep(ctx, options, config);
  heading(ctx, '4. 后台服务');
  ctx.io.out(
    `Server 和 Dispatcher 都已注册成 LaunchAgent，登录后自动启动（${plistPath(ctx.osHome, LABELS.server)}、${plistPath(ctx.osHome, LABELS.dispatcher)}）。\n` +
      `无人值守还要满足的条件（自动登录、不睡眠）见 ${CLI} status。\n`,
  );
  openGuide(ctx, config);
}

/**
 * Before step 1: the home, config.toml (missing keys filled in, the agent key generated once), Portless
 * (portlessStep), free ports, and the Server's LaunchAgent started and healthy.
 */
async function prepare(ctx: AdminContext, options: SetupOptions, record: SetupRecord): Promise<HostConfig> {
  const { paths, io } = ctx;
  if (!existsSync(paths.current)) throw new Error(`${paths.current} 不存在：先用 install.sh 安装`);
  ensureHomeDir(ctx.home);
  installApp(ctx);
  const before = existsSync(paths.config) ? readConfig(paths.config).config : undefined;
  let config = before ? fillDefaults(before).config : initialConfig();
  config = await portlessStep(ctx, options.yes, config, record);
  const changed = !before || serializeConfig(before) !== serializeConfig(config);
  if (changed) writeConfig(paths.config, config);
  writeRecord(ctx, record);
  const s = settings(config);
  if (!ctx.services.loaded('server')) {
    for (const port of [s.server.port, s.server.webPort])
      if (await portTaken(port))
        throw new Error(
          `端口 ${port} 已经被占用：换一个（${CLI} config set ${port === s.server.port ? 'server.port' : 'server.web_port'} <端口>）再运行 ${CLI} setup`,
        );
  } else if (changed) await ctx.services.stop('server');
  await ctx.services.start('server', { freshPath: true });
  if (!(await waitFor(() => serverHealthy(s), s.service.healthSeconds)))
    throw new Error(`Server ${s.service.healthSeconds} 秒内没有起来：看 ${logOf(ctx, 'server')}`);
  io.out(`准备：${paths.config} 和 Server 的后台服务已就绪。\n`);
  return config;
}

/**
 * Portless (S7), asked once (the answer goes in run/setup.json) when portless is on PATH and `portless.name`
 * is not set: `https://vibench.localhost` when no other port holds it (`portless list`), else another name the
 * person types, or nothing. Never a name another port holds: `portless alias` would take it over silently. When
 * the routes cannot be read, says why and skips. A name set means the Secure login cookie too (Portless serves
 * HTTPS, T13).
 */
export async function portlessStep(
  ctx: AdminContext,
  yes: boolean,
  config: HostConfig,
  record: SetupRecord,
): Promise<HostConfig> {
  const { io } = ctx;
  if (record.portless || config.values['portless.name'] !== undefined) return config;
  const bin = ctx.system.which('portless', pathSnapshot(ctx.env.PATH, ctx.osHome));
  if (!bin) return config;
  const later = `以后可以 ${CLI} config set portless.name <名字>`;
  const skip = (why: string) => {
    io.out(`${why}${later}\n`);
    record.portless = 'declined';
    return config;
  };
  const listed = await portlessRoutes(runWithSystem(ctx.system.run, bin));
  if ('problem' in listed) return skip(`Portless：查不了已有的路由（${listed.problem}），这次不登记。`);
  const port = settings(config).server.webPort;
  const register = (name: string) => {
    record.portless = 'registered';
    // Portless serves HTTPS: the login cookie may be Secure (T13).
    return setValue(setValue(config, 'portless.name', name), 'server.secure_cookie', 'true');
  };
  const held = nameState(listed.routes, DEFAULT_PORTLESS_NAME, port);
  if (held.kind !== 'taken') {
    const agreed =
      yes ||
      (await confirm(
        io,
        `找到了 Portless：登记 https://${DEFAULT_PORTLESS_NAME}.localhost 作为本机的浏览器入口吗？`,
        true,
      ));
    if (agreed) return register(DEFAULT_PORTLESS_NAME);
    record.portless = 'declined';
    return config;
  }
  io.out(
    `https://${DEFAULT_PORTLESS_NAME}.localhost 已经指向 localhost:${held.port}（这台 Mac 上别的程序在用），不覆盖它。\n`,
  );
  if (yes) return skip('跳过了。');
  for (;;) {
    const name = (await io.ask('换个名字登记吗？输入名字（小写字母、数字和连字符），直接回车跳过：')).trim();
    if (!name) return skip('跳过了。');
    try {
      setValue(config, 'portless.name', name);
    } catch (error) {
      io.out(`${(error as Error).message}\n`);
      continue;
    }
    const state = nameState(listed.routes, name, port);
    if (state.kind === 'taken') return skip(`https://${name}.localhost 也已经指向 localhost:${state.port}，跳过了。`);
    return register(name);
  }
}

/** 1. The account: once, and not to be skipped (the web takes no one without it); a host that already has one keeps it. */
async function account(ctx: AdminContext): Promise<void> {
  heading(ctx, '1. 账号');
  const current = currentUser(ctx);
  if (current !== null) {
    ctx.io.out(`这台 Mac 已经有账号，用户名：${current}。重设密码：${CLI} user ${current}\n`);
    return;
  }
  ctx.io.out('这组用户名和密码只保存在这台 Mac 上，只用来登录这台 Mac 的 Vibench 网页，和别的 Mac 无关。\n');
  const name = await askUsername(ctx);
  const password = await askPassword(ctx);
  // Only when an account was made since the name was read.
  if (!setUser(ctx, name, password)) throw new Error(`这台 Mac 已经有另一个账号了，什么都没有改。再运行一次 ${CLI} setup`);
  ctx.io.out(`账号 ${name} 已设置。\n`);
}

/** Asks again for an empty name, but not for ever: piped answers that ran out are empty too. */
async function askUsername(ctx: AdminContext): Promise<string> {
  for (let asked = 0; asked < 3; asked++) {
    const name = (await ctx.io.ask('用户名（登录网页用）：')).trim();
    if (name) return name;
    ctx.io.out('没有账号就登不进网页，起一个名字。\n');
  }
  throw new Error(`没有设置账号。想好名字后再运行 ${CLI} setup，做过的步骤会跳过`);
}

/** 2. The relay: Vibench's with an invite, one of the person's own, or later. */
async function relayStep(ctx: AdminContext, config: HostConfig): Promise<HostConfig> {
  heading(ctx, '2. 中转');
  const status = relayStatus(ctx, 10_000);
  if ('error' in status) throw new Error(`读不到中转的状态：${status.error}`);
  if (status.membership === 'joined') {
    ctx.io.out(`已经加入了 ${status.relayUrl ?? ''}。\n`);
    return config;
  }
  if (status.membership === 'revoked') {
    ctx.io.out(REVOKED + '\n');
    return config;
  }
  ctx.io.out(APPLY_CODE + '\n');
  const choice = (
    await ctx.io.ask('手机经中转连这台 Mac：1) 粘贴准入码加入 Vibench 的中转  2) 自建的中转  3) 先跳过  [1]：')
  ).trim();
  if (choice === '3') {
    ctx.io.out(`跳过了。以后用 ${CLI} relay join 加入，或在本机网页的「账号 → 连接新设备」继续。\n`);
    return config;
  }
  let url: string | undefined;
  if (choice === '2') {
    url = (await ctx.io.ask('中转的地址（wss://…）：')).trim();
    if (!/^wss?:\/\/\S+$/.test(url)) throw new Error('中转的地址要以 wss:// 开头');
    const origin = (await ctx.io.ask('托管网页的地址（https://…）：')).trim();
    config = setValue(config, 'server.web_origin', origin);
    writeConfig(ctx.paths.config, config);
    // The Server reads the hosted site's address at start.
    await ctx.services.stop('server');
    await ctx.services.start('server');
    const s = settings(config);
    if (!(await waitFor(() => serverHealthy(s), s.service.healthSeconds)))
      throw new Error(`Server 换了托管网页的地址之后没有起来：看 ${logOf(ctx, 'server')}`);
  } else if (choice && choice !== '1') throw new Error(`没有这个选项：${choice}`);
  const invite = (await askRelayCode(ctx)).trim();
  if (!invite) {
    ctx.io.out(`没有输入准入码，跳过了。以后可重新运行 ${CLI} setup 加入。\n`);
    return config;
  }
  const joined = relayJoin(ctx, invite, url);
  ctx.io.out(`已加入 ${joined.relayUrl ?? ''}。\n`);
  return config;
}

/**
 * 3. The host's own Dispatcher pairs like a sub-device (no shared secret, T10): a one-time code from the
 * owner socket, `vibench-dispatcher pair` against 127.0.0.1, an explicit claude_proxy (asked when missing,
 * `none` on a bare Enter; without the key the Dispatcher goes direct too, written so `config list` shows
 * the choice), its LaunchAgent, and online in the Server's status.
 */
async function dispatcherStep(ctx: AdminContext, options: SetupOptions, config: HostConfig): Promise<void> {
  heading(ctx, '3. 本机的 Dispatcher');
  const { paths } = ctx;
  const s = settings(config);
  const toml = readDispatcherToml(paths.dispatcherToml);
  const configured = !options.adoptDevice && dispatcherConfigured(ctx);
  const paired = configured && dispatcherConfigured(ctx, await serverStatus(paths.relay, 1500), s.server.port);
  if (configured && !paired) ctx.io.out('之前的配对已经失效（这台 Mac 在网页上移除过），重新配对。\n');
  if (paired) ctx.io.out('已经配对过了。\n');
  else {
    const name = s.host.name ?? ctx.system.hostname();
    const { code } = await pairCode(paths.relay, name, options.adoptDevice);
    const result = Bun.spawnSync(
      [
        ...ctx.runtime.binary(paths.dispatcherBin),
        'pair',
        '--server',
        `http://127.0.0.1:${s.server.port}`,
        '--code',
        code,
        '--name',
        name,
        ...(toml ? ['--replace'] : []),
      ],
      {
        cwd: ctx.home,
        env: {
          HOME: ctx.osHome,
          PATH: pathSnapshot(ctx.env.PATH, ctx.osHome),
          TMPDIR: ctx.env.TMPDIR ?? '/tmp',
          VIBENCH_HOME: ctx.home,
          // Bun's fetch goes through HTTP(S)_PROXY even to 127.0.0.1.
          NO_PROXY: '*',
          no_proxy: '*',
        },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 60_000,
      },
    );
    if (result.exitCode !== 0)
      throw new Error(`Dispatcher 配对失败：${result.stderr.toString().trim().split('\n').at(-1) ?? result.exitCode}`);
    ctx.io.out(options.adoptDevice ? `已重新配对，沿用设备 ${options.adoptDevice}。\n` : '已配对。\n');
  }
  const proxy = readDispatcherToml(paths.dispatcherToml)?.claude_proxy;
  if (options.claudeProxy !== undefined || typeof proxy !== 'string') {
    const answer =
      options.claudeProxy ??
      (await ctx.io.ask('Claude Code 要经代理访问 API 吗？填 HTTP(S) 代理地址，不用就直接回车：')).trim();
    const value = answer || 'none';
    if (value !== 'none' && !PROXY.test(value)) throw new Error('Claude 的代理要是 none 或 http(s)://主机:端口');
    updateDispatcherToml(paths.dispatcherToml, { claude_proxy: value });
    ctx.io.out(`Claude 的代理：${value}（改：${CLI} config set dispatcher.claude_proxy <值>）\n`);
  }
  if (!ctx.services.loaded('dispatcher'))
    ctx.io.out('接下来这台 Mac 上可能会弹出几个授权框，先别急着点，网页上会逐项说明。\n');
  if (!paired && ctx.services.loaded('dispatcher')) await ctx.services.stop('dispatcher');
  await ctx.services.start('dispatcher', { freshPath: true });
  if (!(await waitFor(() => dispatcherOnline(ctx), s.service.healthSeconds)))
    throw new Error(`Dispatcher ${s.service.healthSeconds} 秒内没有连上 Server：看 ${logOf(ctx, 'dispatcher')}`);
  ctx.io.out('在线。\n');
}

/**
 * The rest is the setup guide's, in the browser: opened on this Mac's own entrance (its Portless name when it has
 * one); only printed when no browser opens (over SSH).
 */
function openGuide(ctx: AdminContext, config: HostConfig): void {
  heading(ctx, '接着在浏览器里设置');
  const s = settings(config);
  const origin = s.portless.name ? `https://${s.portless.name}.localhost` : `http://127.0.0.1:${s.server.webPort}`;
  const url = `${origin}/welcome`;
  ctx.io.out(
    `${openInBrowser(ctx, url) ? '已经打开设置向导' : '在这台 Mac 的浏览器里打开设置向导'}：${url}\n` +
      '用刚才的账号登录，系统授权、Agent、手机和第一个 Project 都在那里设。\n',
  );
}
