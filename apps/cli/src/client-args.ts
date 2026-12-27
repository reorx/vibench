// The client adds options around the same issue reads that a session parses in args.ts.
import { CLI } from './display-command.ts';
import { hostname } from 'node:os';
import { parseArgs, splitAtDashes, type Command } from './args.ts';
import { CliError } from './client.ts';

export type ClientCommand = Command
  | { kind: 'login'; name: string; wait: number; fresh: boolean }
  | { kind: 'logout' }
  | { kind: 'whoami'; json: boolean }
  | { kind: 'overview'; json: boolean }
  | { kind: 'projects'; json: boolean };

export interface ClientArgs {
  command: ClientCommand;
  server?: string;
  project?: string;
  statuses?: string[];
  all: boolean;
}

export const CLIENT_USAGE = `
命令行客户端：让你自己终端里的 Agent 或脚本读写 Vibench。
先运行 ${CLI} login，再到 Vibench 网页上批准。它不是网页登录，只用网页和手机时不需要它。
  ${CLI} login [--name <名字>] [--server <地址>] [--wait <秒>] [--new]
  ${CLI} logout
  ${CLI} whoami
  ${CLI} overview
  ${CLI} projects
  ${CLI} issues [--project P] [--all | --status s1,s2]
  ${CLI} issue N [--project P]
  ${CLI} issue create --title T (--description TEXT | --description-file FILE) [--attach FILE]...
          [--workspace main|worktree] [--requirements TEXT] [--depends-on N]... [--start] [--project P]
  ${CLI} comment --issue N --text TEXT [--project P]
  ${CLI} skill
可用 --server <地址> 或 VIBENCH_SERVER 指定 Server。其他设备可用 --server http://<主机 tailnet 地址>:4631 连接子设备入口。
客户端可用 plan show --issue N 读 plan 全文。其余 Issue 读命令带 --issue N。--project 接受项目 id 或名字；省略时按当前目录选择。
`;

const bad = (message: string) => new CliError(message + `\n运行 ${CLI} --help 查看用法。`, 2);

/** The client's own options come before a `--`, like the read's; what follows it is passed on as names. */
export function parseClientArgs(argv: string[]): ClientArgs {
  const { options, names } = splitAtDashes(argv);
  const remaining: string[] = [];
  const values = new Map<string, string>();
  let all = false;
  let fresh = false;
  for (let i = 0; i < options.length; i++) {
    const arg = options[i]!;
    const equals = arg.indexOf('=');
    const flag = equals < 0 ? arg : arg.slice(0, equals);
    const inline = equals < 0 ? undefined : arg.slice(equals + 1);
    if (arg === '--new') { fresh = true; continue; }
    if (arg === '--all') { all = true; continue; }
    if (!['--server', '--project', '--status', '--name', '--wait'].includes(flag)) {
      remaining.push(arg);
      continue;
    }
    if (values.has(flag)) throw bad(`${flag} 只能给一次`);
    const value = inline ?? options[++i];
    if (!value?.trim() || (inline === undefined && value.startsWith('--'))) throw bad(`${flag} 后面要跟一个值`);
    values.set(flag, value);
  }
  const words = [...remaining.filter(arg => arg !== '--json'), ...names];
  const [kind, extra] = words;
  const json = remaining.includes('--json');
  const server = values.get('--server');
  const project = values.get('--project');
  const statuses = values.get('--status')?.split(',').map(s => s.trim());
  if (statuses?.includes('') || (all && statuses)) throw bad('用 --all 列出全部，或用 --status s1,s2 指定状态');
  if ((all || statuses) && kind !== 'issues') throw bad('--all 和 --status 用在 issues 后面');
  if (fresh && kind !== 'login') throw bad('--new 只能用在 login 后面');
  if ((values.has('--wait') || values.has('--name')) && kind !== 'login') throw bad('--wait 和客户端名字用在 login 后面');
  if (project && ['login', 'logout', 'whoami', 'overview', 'projects'].includes(kind ?? '')) throw bad('--project 用来选择要读写的项目');
  let command: ClientCommand;
  if (kind === 'whoami' || kind === 'overview' || kind === 'projects' || kind === 'logout' || kind === 'login') {
    if (extra !== undefined) throw bad(`多余的参数 ${extra}`);
    if (kind === 'login') {
      const seconds = values.get('--wait') ?? '60';
      if (!/^\d+$/.test(seconds) || !Number.isSafeInteger(Number(seconds) * 1000)) throw bad('--wait 后面要跟非负整数秒');
      command = { kind, name: values.get('--name') ?? hostname().slice(0, 60), wait: Number(seconds), fresh };
    } else if (kind === 'logout') command = { kind };
    else command = { kind, json };
  } else {
    command = parseArgs(options.length < argv.length ? [...remaining, '--', ...names] : remaining);
    if (command.kind === 'plan' && command.mode === 'download')
      throw new CliError(`命令行客户端只能读取 plan，请用 ${CLI} plan show --issue N 读全文`);
    if (command.kind === 'report') throw new CliError('这个写命令只能在 Vibench 启动的会话里使用');
  }
  return { command, server, project, statuses, all };
}
