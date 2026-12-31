// The management commands' entry (spec 逻辑变动 apps/cli): main.ts imports this only for a command in
// commands.ts, after the in-session refusal. It reads the arguments, finds the installed home, builds the real
// context and runs the command; errors print as `vibench：<reason>` with exit code 1. A change while an upgrade
// or a rollback was cut short is refused with how to recover; reading commands only warn.
import { CLI } from '../display-command.ts';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { bypassProxy } from '../client.ts';
import { ADMIN_COMMANDS, inSession, OPS_COMMANDS, SESSION_MARKERS, sessionUpgradeSource } from './commands.ts';
import { configCommand } from './config-command.ts';
import { realContext, type AdminContext } from './context.ts';
import { diagnostics } from './diagnostics.ts';
import { directCommand } from './direct.ts';
import { adminHome, adminPaths, installedHome, type HomeSources } from './home.ts';
import { serviceRunCommand } from './launcher.ts';
import { SERVICES, type ServiceName } from './launchd.ts';
import { realRecovery } from './recovery.ts';
import { logsCommand, opsCommand, pairLink, relayCommand, serviceCommand, userCommand } from './ops.ts';
import { scanWorktrees, renderScan } from './owner.ts';
import { openCommand } from './open.ts';
import { setup } from './setup.ts';
import { interruptedNotice, lockHeld, readMarker, withLock, type Marker } from './state.ts';
import { hostStatus, renderStatus } from './status.ts';
import { uninstall, uninstallOptions, verifyCaller, printable } from './uninstall.ts';
import { recover, rollback } from './upgrade.ts';
import { FOREGROUND_VARIABLE, upgrade, upgradeFromSession } from './upgrade-command.ts';
import { recoverInBackground } from './updater.ts';

export const ADMIN_USAGE = `管理这台 Mac 上安装的 Vibench（~/.vibench，VIBENCH_HOME 可改）：

  ${CLI} setup [--claude-proxy none|<地址>] [--adopt-device <设备 id>] [--yes]
                                                         初始化：账号、中转、本机 Dispatcher、后台服务，最后在浏览器里打开设置向导；可以重复运行
  ${CLI} worktree scan [--json]         检查所有设备上登记的 Coordinator worktree，列出可删除的目录
  ${CLI} worktree scan --apply [--json] 重新检查并删除所有符合自动回收条件的目录和分支，只保留 tmp/
  ${CLI} status [--json]                版本、服务、中转、设备、快照、无人值守的条件
  ${CLI} open                           按端口在浏览器里打开这台 Mac 的网页，并显示地址
  ${CLI} diagnostics [--events]         在会话外生成私下排查摘要。仅加 --events 时读取最近 10 分钟的主机事件
  ${CLI} upgrade [--from <包>] [--yes] [--force]
                                                         升级到最新稳定版，或用 --from 指定 .tar.gz 或包目录
  ${CLI} upgrade --check [--json]       只检查稳定版，不下载包
  ${CLI} upgrade --recover              收拾被中断的升级或回滚
  ${CLI} rollback [--yes]               回到上一个版本
  ${CLI} pair-link                      手机的配对链接和二维码
  ${CLI} user [<用户名>] [--yes]        查看登录网页用的用户名；带上用户名可建账号、重设密码或改名（--yes 跳过改名的确认）
  ${CLI} relay join [--url <中转>] | status | on | off | leave --yes | pair-link
  ${CLI} direct on | off | status       经 Tailscale 直连主机
  ${CLI} logs [server|dispatcher] [-f] [-n <行数>]
  ${CLI} service start|stop|restart|status|enable|disable [server|dispatcher] [--yes]
  ${CLI} service use-app [--undo]       将本机 Dispatcher 切换到 Vibench.app 身份（或 --undo 撤回）
  ${CLI} config get <键> | set <键> <值> [--allow-any] [--yes] | unset <键> | list [--reveal]
                 | import-live-env <文件>
  ${CLI} uninstall [--yes]              移除服务和程序，保留数据、主机身份和配置备份
  ${CLI} uninstall --purge-data --yes   移除服务并删除安装根目录
  ${CLI} uninstall --full --dry-run     只读预览彻底卸载清单
  ${CLI} uninstall --full               彻底卸载，逐项选择共享设置，在终端输入 uninstall 确认
  ${CLI} dir                            打印 Vibench 目录

会停掉 Dispatcher 的命令（upgrade、rollback、service stop|restart|disable、uninstall）会结束进行中的会话，
要确认或加 --yes（--full 不接受 --yes）。会话内只开放 status 和经用户明确同意、单独确认结束会话的发布包升级。
`;

export const OPS_USAGE = `运维（只操作这台主机的库）：

  ${CLI} import-issues <目录> [--project <项目>]
  ${CLI} stop-session <会话 id>
  ${CLI} remove-verification <Issue id> --number <n> [--apply]
  ${CLI} import-dev [<项目>] --from <开发库> …
  ${CLI} sync-dev <项目> --from <开发库> …
`;

/** Commands that only read: they run while an upgrade is cut short, with a warning. */
function readsOnly(command: string, positionals: string[]): boolean {
  if (['status', 'open', 'logs', 'dir', 'pair-link'].includes(command)) return true;
  if (command === 'user') return !positionals[0];
  if (command === 'config') return ['get', 'list'].includes(positionals[0] ?? '');
  if (command === 'relay') return ['status', 'pair-link'].includes(positionals[0] ?? '');
  if (command === 'service' || command === 'direct') return positionals[0] === 'status';
  return false;
}

function service(name: string | undefined): ServiceName | undefined {
  if (name === undefined) return undefined;
  if (!(SERVICES as readonly string[]).includes(name)) throw new Error(`没有这个服务：${name}（server 或 dispatcher）`);
  return name as ServiceName;
}

type Values = Record<string, string | boolean | undefined>;

const OPTIONS: Record<string, ParseArgsOptionsConfig> = {
  setup: { yes: { type: 'boolean' }, 'claude-proxy': { type: 'string' }, 'adopt-device': { type: 'string' } },
  worktree: { apply: { type: 'boolean' }, json: { type: 'boolean' } },
  status: { json: { type: 'boolean' } },
  open: {},
  upgrade: {
    from: { type: 'string' },
    yes: { type: 'boolean' },
    force: { type: 'boolean' },
    recover: { type: 'boolean' },
    check: { type: 'boolean' },
    json: { type: 'boolean' },
  },
  rollback: { yes: { type: 'boolean' } },
  'pair-link': {},
  user: { yes: { type: 'boolean' } },
  relay: { url: { type: 'string' }, yes: { type: 'boolean' } },
  direct: {},
  logs: { follow: { type: 'boolean', short: 'f' }, lines: { type: 'string', short: 'n' } },
  service: { yes: { type: 'boolean' }, undo: { type: 'boolean' } },
  config: { 'allow-any': { type: 'boolean' }, yes: { type: 'boolean' }, reveal: { type: 'boolean' } },
  dir: {},
};

/** The positionals each command takes, at most. */
const POSITIONALS: Record<string, number> = {
  setup: 0,
  status: 0,
  worktree: 1,
  open: 0,
  upgrade: 0,
  rollback: 0,
  'pair-link': 0,
  user: 1,
  relay: 1,
  direct: 1,
  logs: 1,
  service: 2,
  config: 3,
  dir: 0,
};

async function dispatch(
  ctx: AdminContext,
  command: string,
  values: Values,
  positionals: string[],
  cwd: string,
): Promise<number> {
  const yes = values.yes === true;
  switch (command) {
    case 'setup':
      await setup(ctx, {
        yes,
        claudeProxy: values['claude-proxy'] as string | undefined,
        adoptDevice: values['adopt-device'] as string | undefined,
      });
      return 0;
    case 'worktree': {
      if (positionals[0] !== 'scan') throw new Error(`用法：${CLI} worktree scan [--apply] [--json]`);
      const apply = values.apply === true;
      const rows = await scanWorktrees(ctx.paths.relay, apply);
      ctx.io.out(values.json ? JSON.stringify(rows, null, 2) + '\n' : renderScan(rows, apply));
      return rows.some((row) => row.state === 'unknown') ? 1 : 0;
    }
    case 'status': {
      const status = await hostStatus(ctx);
      ctx.io.out(values.json ? JSON.stringify(status, null, 2) + '\n' : renderStatus(status));
      return 0;
    }
    case 'open':
      await openCommand(ctx);
      return 0;
    case 'upgrade':
      if (values.json && !values.check) throw new Error('--json 需要 --check');
      if (values.check && (values.recover || values.from !== undefined || yes || values.force))
        throw new Error('--check 只能和 --json 一起用');
      if (values.recover) {
        if (values.from) throw new Error('--recover 不和 --from 一起用');
        await recover(ctx);
        return 0;
      }
      if (values.from === '') throw new Error('--from 需要包路径');
      await upgrade(ctx, {
        from: values.from as string | undefined,
        yes,
        force: values.force === true,
        check: values.check === true,
        json: values.json === true,
      });
      return 0;
    case 'rollback':
      await rollback(ctx, { yes });
      return 0;
    case 'pair-link':
      pairLink(ctx);
      return 0;
    case 'user':
      await userCommand(ctx, positionals[0], { yes });
      return 0;
    case 'relay':
      await relayCommand(ctx, positionals, { url: values.url as string | undefined, yes });
      return 0;
    case 'direct':
      await directCommand(ctx, positionals[0]);
      return 0;
    case 'logs': {
      const lines = values.lines === undefined ? 200 : Number(values.lines);
      if (!Number.isInteger(lines) || lines <= 0) throw new Error('-n 要一个正整数');
      return logsCommand(ctx, service(positionals[0]) ?? 'server', { follow: values.follow === true, lines });
    }
    case 'service':
      if (!positionals[0])
        throw new Error(
          `用法：${CLI} service start|stop|restart|status|enable|disable [server|dispatcher] | use-app [--undo]`,
        );
      if (positionals[0] === 'use-app' && positionals[1] !== undefined)
        throw new Error(`${CLI} service use-app 不接受服务名（只切换本机 dispatcher）`);
      await serviceCommand(ctx, positionals[0], service(positionals[1]), yes, { undo: values.undo === true });
      return 0;
    case 'config':
      await configCommand(ctx, positionals, {
        allowAny: values['allow-any'] === true,
        yes,
        reveal: values.reveal === true,
        cwd,
      });
      return 0;
    case 'dir':
      ctx.io.out(`${ctx.home}\n`);
      return 0;
    default:
      opsCommand(ctx, command, positionals, cwd);
      return 0;
  }
}

/** Stopping the Dispatcher can kill this caller: the updater does it, from the download on. */
async function sessionUpgrade(sources: HomeSources, from: string | null): Promise<number> {
  const home = installedHome(sources);
  const env = { ...sources.env };
  for (const marker of SESSION_MARKERS) delete env[marker];
  if (env[FOREGROUND_VARIABLE] !== '1') {
    bypassProxy();
    if (await upgradeFromSession(realContext(home, sources.osHome, env), from)) return 0;
  }
  return detachedUpgrade(sources, from);
}

/** Without the updater: the ordinary upgrade in a process of its own. */
function detachedUpgrade(sources: HomeSources, from: string | null): Promise<number> {
  const dir = adminPaths(installedHome(sources)).logs;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = join(dir, 'upgrade-' + crypto.randomUUID() + '.log');
  const env: HomeSources['env'] = { ...sources.env, [FOREGROUND_VARIABLE]: '1' };
  for (const marker of SESSION_MARKERS) delete (env as Record<string, unknown>)[marker];
  const cli = sources.compiled ? [sources.execPath] : [sources.execPath, process.argv[1]!];
  const runner = '"$@"; code=$?; echo "DONE $code"; exit "$code"';
  const fd = openSync(log, 'wx', 0o600);
  try {
    const child = Bun.spawn(
      ['/bin/sh', '-c', runner, 'upgrade', ...cli, 'upgrade', ...(from ? ['--from', from] : []), '--yes'],
      {
        detached: true,
        env,
        stdin: 'ignore',
        stdout: fd,
        stderr: fd,
      },
    );
    process.stderr.write(`升级会结束所有正在进行的会话。升级进程已独立启动，日志：${log}\n`);
    return child.exited;
  } finally {
    closeSync(fd);
  }
}

/** Runs one management command; resolves to the exit code. `context` replaces the real one (tests). */
export async function runAdmin(
  argv: string[],
  sources: HomeSources,
  context?: (home: string) => AdminContext,
): Promise<number> {
  const [command, ...rest] = argv;
  if (!command) throw new Error('no command');
  if (command === 'service-run')
    return serviceRunCommand(rest, sources, (home) => {
      const ctx = realContext(home, sources.osHome, { ...sources.env });
      return realRecovery(ctx, () => recoverInBackground(ctx));
    });
  const ops = (OPS_COMMANDS as readonly string[]).includes(command);
  if (rest.includes('--help') || rest.includes('-h')) {
    process.stdout.write(ops ? OPS_USAGE : ADMIN_USAGE);
    return 0;
  }
  const env = { ...sources.env };
  try {
    // Do not echo rejected arguments, home paths, raw exceptions or the usual interrupted-upgrade warning.
    if (command === 'diagnostics') {
      if (rest.length && (rest.length !== 1 || rest[0] !== '--events')) {
        process.stderr.write(`用法：${CLI} diagnostics [--events]\n`);
        return 1;
      }
      const home = adminHome(sources);
      bypassProxy();
      const ctx = context ? context(home) : realContext(home, sources.osHome, env);
      const summary = await diagnostics(ctx, rest.length === 1);
      if (!summary) throw new Error();
      ctx.io.out(summary);
      return 0;
    }
    const from = inSession(env) ? sessionUpgradeSource(argv) : undefined;
    if (from !== undefined) return await sessionUpgrade(sources, from);
    // Uninstall plans, confirms, then takes the lock itself. Even reading a marker would traverse run/.
    if (command === 'uninstall') {
      const options = uninstallOptions(rest);
      const home = adminHome(sources);
      verifyCaller(sources, home);
      await uninstall(context ? context(home) : realContext(home, sources.osHome, env), options);
      return 0;
    }
    let values: Values = {};
    let positionals = rest;
    if (!ops) {
      if (!(ADMIN_COMMANDS as readonly string[]).includes(command)) throw new Error(`不认识的命令：${command}`);
      ({ values, positionals } = parseArgs({
        args: rest,
        options: OPTIONS[command],
        allowPositionals: true,
        strict: true,
      }) as {
        values: Values;
        positionals: string[];
      });
      if (positionals.length > POSITIONALS[command]!)
        throw new Error(`多余的参数：${positionals.slice(POSITIONALS[command]).join(' ')}\n${ADMIN_USAGE}`);
    }
    const home = command === 'dir' ? adminHome(sources) : installedHome(sources);
    // Every request goes to this Mac: no proxy (Bun's fetch would use HTTP(S)_PROXY even for 127.0.0.1).
    bypassProxy();
    const ctx = context ? context(home) : realContext(home, sources.osHome, env);
    const pending = command === 'dir' ? undefined : readMarker(ctx.paths);
    const notice = (marker: Marker) => interruptedNotice(marker, lockHeld(ctx.paths));
    const preview = command === 'worktree' && !values.apply;
    if (pending && !['upgrade', 'rollback'].includes(command)) {
      if (!preview && !readsOnly(command, positionals)) throw new Error(notice(pending));
      ctx.io.err(`注意：${notice(pending)}\n`);
    }
    const run = () => dispatch(ctx, command, values, positionals, process.cwd());
    if (preview || readsOnly(command, positionals) || ['upgrade', 'rollback', 'logs'].includes(command))
      return await run();
    return await withLock(ctx.paths, run);
  } catch (error) {
    process.stderr.write(
      command === 'diagnostics'
        ? 'vibench：未取得可用的本机诊断信息。请检查安装，或手动描述问题。\n'
        : `vibench：${command === 'uninstall' ? printable((error as Error).message) : (error as Error).message}\n`,
    );
    return 1;
  }
}
