// The management commands that hand the work to the Server's own scripts in the current version
// (its bin/vibench __server-cli, node-admin.ts, with the Server's environment from config.toml), and the small
// ones around the services: `user`, `pair-link`, `relay …`, `logs`, `service …`, `dir`, and the author's
// operations (import-issues, stop-session, remove-verification, import-dev, sync-dev)
// with the same arguments. Their output is collected and printed through the terminal (AdminIO), so a
// pairing link's QR code is printed for the terminal.
import { CLI } from '../display-command.ts';
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { AdminContext } from './context.ts';
import { leaveWithDirectCleanup } from './direct.ts';
import { confirm, confirmStop } from './io.ts';
import { SERVICES, type ServiceName } from './launchd.ts';
import { scriptFailure, serverScript, type Ran, type RelayStatus } from './node-admin.ts';
import { dispatcherConfigured, logOf, stopAll } from './services.ts';
import { useAppCommand } from './use-app.ts';

/** Prints what a script printed; throws with its error when it failed. */
function printed(ctx: AdminContext, ran: Ran, what: string): void {
  if (ran.stdout) ctx.io.out(ran.stdout);
  if (ran.code !== 0) throw new Error(`${what}失败：${scriptFailure(ran)}`);
  if (ran.stderr) ctx.io.err(ran.stderr);
}

export const APPLY_CODE = '没有准入码？填写调查获取 https://vibench.dev/survey';
export const REVOKED =
  `这台 Mac 的中转登记已失效。可能是维护者撤销了资格，也可能是这台 Mac 已用同一枚码重新加入。若要恢复这份安装，请运行 ${CLI} relay leave --yes，再用原准入码加入。这会取代上一次登记。仍被拒绝或要换机，请联系维护者。`;

export function askRelayCode(ctx: AdminContext) {
  return ctx.io.ask('粘贴准入码（输入不显示）：', { secret: true });
}

/** relay.mjs join: the invite goes through standard input, never argv. */
export function relayJoin(ctx: AdminContext, invite: string, url?: string): RelayStatus {
  const ran = serverScript(ctx, 'relay', ['join', '--invite-stdin', ...(url ? ['--url', url] : [])], {
    input: invite.trim(),
    timeoutMs: 60_000,
  });
  if (ran.code !== 0) throw new Error(`加入中转失败：${scriptFailure(ran)}`);
  return JSON.parse(ran.stdout) as RelayStatus;
}

/** The phone's pairing link and its QR code (relay.mjs pair-link). */
export function pairLink(ctx: AdminContext): void {
  printed(ctx, serverScript(ctx, 'relay', ['pair-link'], { timeoutMs: 30_000 }), '生成配对链接');
}

/** set-user.mjs --show: the name of this Mac's account, as the database has it now; null when there is none. */
export function currentUser(ctx: AdminContext): string | null {
  const ran = serverScript(ctx, 'set-user', ['--show'], { timeoutMs: 30_000 });
  if (ran.code !== 0) throw new Error(`读不到这台 Mac 的账号：${scriptFailure(ran)}`);
  return (JSON.parse(ran.stdout) as { username: string | null }).username;
}

/**
 * set-user.mjs: the password on standard input. False when another user already exists (one account per host),
 * unless `rename` gives that one this name.
 */
export function setUser(ctx: AdminContext, name: string, password: string, options: { rename?: boolean } = {}): boolean {
  const ran = serverScript(ctx, 'set-user', [name, ...(options.rename ? ['--rename'] : [])], {
    input: `${password}\n`,
    timeoutMs: 30_000,
  });
  if (ran.code === 0) return true;
  if (scriptFailure(ran) === 'user_exists') return false;
  throw new Error(`设置账号失败：${scriptFailure(ran)}`);
}

export async function askPassword(ctx: AdminContext): Promise<string> {
  const first = await ctx.io.ask('密码（至少 8 个字符，输入不显示）：', { secret: true });
  const second = await ctx.io.ask('再输一次（输入不显示）：', { secret: true });
  if (first !== second) throw new Error('两次输入的密码不一样，什么都没有改');
  if (first.length < 8) throw new Error('密码至少要 8 个字符，什么都没有改');
  return first;
}

/**
 * `vibench user [<name>]`: without a name, shows the account's; with one, creates the account, sets a new password,
 * or, for another name than the account's, renames it once confirmed. A change signs every login out.
 */
export async function userCommand(ctx: AdminContext, name?: string, options: { yes?: boolean } = {}): Promise<void> {
  const current = currentUser(ctx);
  if (!name) {
    ctx.io.out(
      current === null
        ? `这台 Mac 还没有设置账号。运行 ${CLI} setup 完成设置。\n`
        : `这台 Mac 上 Vibench 的用户名：${current}\n重设密码：${CLI} user ${current}\n`,
    );
    return;
  }
  const rename = current !== null && current !== name;
  if (rename && !options.yes) await confirmRename(ctx, current, name);
  const password = await askPassword(ctx);
  // Only when an account was made since the name was read.
  if (!setUser(ctx, name, password, { rename }))
    throw new Error(`这台 Mac 已经有另一个账号了，什么都没有改。运行 ${CLI} user 查看用户名`);
  ctx.io.out(
    rename
      ? `账号已改名为 ${name} 并设了新密码，原来的登录都已退出。\n`
      : `已为 ${name} 设置密码，原来的登录都已退出。\n`,
  );
}

/** Before the password is asked for: a mistyped name must not become the account's. */
async function confirmRename(ctx: AdminContext, current: string, name: string): Promise<void> {
  const account = `这台 Mac 已经有账号 ${current}（一台 Mac 只有一个账号）。`;
  if (!ctx.io.interactive) throw new Error(`${account}没有终端可以确认改名为 ${name}，要继续就加 --yes`);
  if (!(await confirm(ctx.io, `${account}把它改名为 ${name} 并设新密码吗？原来的登录都会退出。`)))
    throw new Error('没有确认，什么都没有改');
}

/** `vibench relay join|status|on|off|leave|pair-link`. */
export async function relayCommand(
  ctx: AdminContext,
  args: string[],
  options: { url?: string; yes: boolean },
): Promise<void> {
  const [command] = args;
  if (command === 'join') {
    if (!options.url) ctx.io.out(APPLY_CODE + '\n');
    const invite = (await askRelayCode(ctx)).trim();
    if (!invite) throw new Error('没有输入准入码，什么都没有改');
    const status = relayJoin(ctx, invite, options.url);
    ctx.io.out(`已加入中转 ${status.relayUrl ?? ''}。用 ${CLI} relay pair-link 生成手机配对链接。\n`);
    return;
  }
  if (command === 'pair-link') return pairLink(ctx);
  if (!command || !['status', 'on', 'off', 'leave'].includes(command))
    throw new Error(`用法：${CLI} relay join [--url <中转>] | status | on | off | leave --yes | pair-link`);
  const confirmedLeave = command === 'leave' && options.yes;
  const run = () =>
    printed(
      ctx,
      serverScript(ctx, 'relay', [command, ...(confirmedLeave ? ['--yes'] : [])], { timeoutMs: 60_000 }),
      `relay ${command} `,
    );
  if (command === 'leave') {
    leaveWithDirectCleanup(ctx, run);
    if (confirmedLeave) ctx.io.err('只清除了本机登记。官方中转名额不会释放。这台 Mac 可以用原准入码重新加入，换一台 Mac 请联系维护者。\n');
  } else run();
}

/** `vibench logs [server|dispatcher] [-f] [-n N]`: tail of logs/<service>.log, the terminal's own. */
export function logsCommand(
  ctx: AdminContext,
  service: ServiceName,
  options: { follow: boolean; lines: number },
): number {
  const file = logOf(ctx, service);
  if (!existsSync(file)) throw new Error(`还没有 ${file}：${service} 还没有在后台服务里运行过`);
  const result = Bun.spawnSync(
    ['/usr/bin/tail', '-n', String(options.lines), ...(options.follow ? ['-F'] : []), file],
    { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
  );
  return result.exitCode ?? 0;
}

/** Which services a `service` command acts on, in the order it acts: starting the Server first, stopping it last. */
function targets(service: ServiceName | undefined, starting: boolean): ServiceName[] {
  if (service) return [service];
  return starting ? [...SERVICES] : [...SERVICES].reverse();
}

/** `vibench service start|stop|restart|status|enable|disable|use-app [server|dispatcher] [--yes|--undo]`. */
export async function serviceCommand(
  ctx: AdminContext,
  action: string,
  service: ServiceName | undefined,
  yes: boolean,
  options: { undo?: boolean } = {},
): Promise<void> {
  if (action === 'use-app') {
    if (service) throw new Error(`${CLI} service use-app 不接受服务名（只切换本机 dispatcher）`);
    if (yes) throw new Error(`${CLI} service use-app 不支持 --yes：需要在屏幕前确认授权和切换`);
    await useAppCommand(ctx, { undo: options.undo === true });
    return;
  }
  if (options.undo) throw new Error(`--undo 只能和 ${CLI} service use-app 一起用`);
  const skipDispatcher =
    service !== 'server' && ['start', 'enable', 'restart'].includes(action) && !dispatcherConfigured(ctx);
  const guidance = `没有启动 dispatcher：这台 Mac 还没有设置完。运行 ${CLI} setup，做过的步骤会自动跳过。`;
  if (skipDispatcher && service === 'dispatcher') throw new Error(guidance);
  const starts = targets(skipDispatcher ? 'server' : service, true);
  const stopsDispatcher = service !== 'server' && ['stop', 'restart', 'disable'].includes(action);
  switch (action) {
    case 'status': {
      const { serviceLine, serviceStatus, statusSource } = await import('./status.ts');
      const source = service === 'server' ? undefined : await statusSource(ctx);
      const server = source && !('error' in source.server) ? source.server : undefined;
      for (const name of starts) ctx.io.out(serviceLine(name, serviceStatus(ctx, name, server, source?.port)) + '\n');
      return;
    }
    case 'start':
    case 'enable':
      for (const name of starts) await ctx.services.start(name, { freshPath: action === 'enable' });
      ctx.io.out(
        skipDispatcher
          ? `server 已启动。\n${guidance}\n`
          : action === 'enable'
            ? '已注册并启动，登录后自动启动。\n'
            : '已启动。\n',
      );
      return;
    case 'stop':
    case 'restart':
    case 'disable':
      if (stopsDispatcher) await confirmStop(ctx.io, `${CLI} service ${action}`, yes);
      if (!service && action !== 'disable') await stopAll(ctx.services);
      else
        for (const name of targets(service, false))
          await (action === 'disable' ? ctx.services.disable(name) : ctx.services.stop(name));
      if (action === 'restart') for (const name of starts) await ctx.services.start(name);
      ctx.io.out(
        action === 'restart'
          ? skipDispatcher
            ? `server 已重启。\n${guidance}\n`
            : '已重启。\n'
          : action === 'stop'
            ? `已停止；下次登录仍会自动启动（不想要就 ${CLI} service disable）。\n`
            : `已停止，登录后不再自动启动（${CLI} service enable 恢复）。\n`,
      );
      return;
    default:
      throw new Error(
        `用法：${CLI} service start|stop|restart|status|enable|disable [server|dispatcher] [--yes] | use-app [--undo]`,
      );
  }
}

/** A folder named on the command line, from where the command was run. */
function fromHere(path: string, cwd: string): string {
  return isAbsolute(path) ? path : resolve(cwd, path);
}

/**
 * The author's operations on this
 * host's database. import-dev and sync-dev need --from: the development database is not guessed.
 */
export function opsCommand(ctx: AdminContext, command: string, args: string[], cwd: string): void {
  const db = ctx.paths.database;
  let script: string;
  let scriptArgs: string[];
  switch (command) {
    case 'import-issues': {
      const [folder, ...rest] = args;
      if (!folder) throw new Error(`用法：${CLI} import-issues <目录> [--project <项目>]`);
      const path = fromHere(folder, cwd);
      if (!existsSync(join(path, 'project.json'))) throw new Error(`${path} 里没有 project.json`);
      [script, scriptArgs] = ['dev-to-live', ['import-json', path, ...rest, '--to', db]];
      break;
    }
    case 'stop-session':
      [script, scriptArgs] = ['session-stop', [...args, '--db', db]];
      break;
    case 'remove-verification':
      [script, scriptArgs] = ['verification-remove', [...args, '--db', db]];
      break;
    case 'import-dev':
    case 'sync-dev': {
      const from = args.indexOf('--from');
      if (from < 0 || !args[from + 1]) throw new Error(`${CLI} ${command} 要 --from <开发库的路径>`);
      const rest = [...args];
      rest[from + 1] = fromHere(args[from + 1]!, cwd);
      [script, scriptArgs] = ['dev-to-live', [command === 'import-dev' ? 'import' : 'sync', ...rest, '--to', db]];
      break;
    }
    default:
      throw new Error(`不认识的运维命令：${command}`);
  }
  printed(ctx, serverScript(ctx, script, scriptArgs, { timeoutMs: 600_000 }), `${command} `);
}
