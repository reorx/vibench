// Entry point of `vibench`, the command line an agent runs inside a Vibench session to read the
// issues in its project and, as Reporter, stage a report for its subject session. Usage in args.ts; the
// server side in kb/docs/server-api.md (/agent/v1). The same binary holds the Server's programs (entries.ts).
//
// First, before anything else is evaluated: the Server's passkeys (@simplewebauthn/server → @peculiar/x509 → tsyringe)
// need the Reflect polyfill, and in one bundle with the command line it would otherwise come too late
// (kb/plans/2026-12-07-runtime-layering/server-on-bun.md M12).
import { CLI } from './display-command.ts';
import 'reflect-metadata';
import type {
  AgentSubmission,
  AgentArtifact,
  AgentActivity,
  AgentComment,
  AgentReportResult,
  AgentIssue,
  AgentIssueListItem,
  AgentIssueTree,
  AgentMessage,
  AgentPlan,
  AgentSessionDetail,
  AgentSessionSummary,
  AgentTurn,
} from '@vibench/http';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { homedir } from 'node:os';
import {
  allowedInSession,
  asksForHelp,
  inSession,
  isAdminCommand,
  isHiddenEntry,
  SESSION_REFUSAL,
} from './admin/commands.ts';
import { hostRefusal } from './host-refusal.ts';
import { parseArgs, USAGE, type Command, type Transcript } from './args.ts';
import {
  bypassProxy,
  CliError,
  field,
  missingRoute,
  refusal,
  send,
  sessionAccess,
  SESSION_VARIABLES,
  UPLOAD_TIMEOUT_MS,
  VERSION_CHECK_TIMEOUT_MS,
  type Access,
  type Method,
} from './client.ts';
import { fromRecord, legacyRecordPath, withSubmissionTitle, type LegacyRecord } from './legacy.ts';
import {
  renderSubmission,
  renderArtifacts,
  renderArtifact,
  renderActivity,
  renderComments,
  renderIssue,
  renderIssues,
  issueHeading,
  renderMessages,
  renderPlan,
  renderPlanText,
  renderSession,
  renderSessions,
  renderTranscript,
} from './render.ts';
import { CLIENT_USAGE, parseClientArgs, type ClientArgs, type ClientCommand } from './client-args.ts';
import { renderSkill } from './skill.ts';
import { renderIssueTree } from '@vibench/prompts';
import { vibenchPaths } from '@vibench/home';
import { reportForm } from './report-form.ts';
import { DEVICE_HOME_VARIABLE, differs, installUpdate, ownership } from './update.ts';
import { COMPILED, VERSION } from './version.ts';

type Query = Exclude<Command, { kind: 'issue-create' } | { kind: 'help' } | { kind: 'version' } | { kind: 'retired' }>;

interface Route {
  method: Method;
  path: string;
  /** The key the answer has the data under. */
  key: string;
  /** The answer is the data itself, not wrapped: `key` only checks that it is there. */
  whole?: true;
  timeoutMs?: number;
  /** Turns the data into today's shape, for a server from before submissions. */
  adapt?: (data: unknown) => unknown;
  /** Where a server from before submissions has it, asked when this route is missing (legacy.ts). */
  legacy?: { path: string; key: string; adapt: (data: unknown) => unknown };
}

/**
 * The turns `--turns` asks for, numbered as the server numbered them: an end past the last turn is the
 * last turn, a start past it is an error that says how many there are. Everything when none is asked for.
 */
function selectTurns(turns: AgentTurn[], range: Transcript['turns'], session: number): AgentTurn[] {
  if (!range) return turns;
  if (range.from > turns.length)
    throw new CliError(`--turns 从第 ${range.from} 个回合开始，但会话 #${session} 一共 ${turns.length} 个回合`);
  return turns.filter((turn) => turn.index >= range.from && (range.to === null || turn.index <= range.to));
}

/** What a command asks the server, and where the data is in the answer. */
function route(command: Query): Route {
  const prefix = 'issue' in command && command.issue !== null ? `/agent/v1/issues/${command.issue}` : '/agent/v1';
  switch (command.kind) {
    case 'issues':
      return { method: 'GET', path: '/agent/v1/issues', key: 'issues' };
    case 'issue':
      return { method: 'GET', path: command.issue === null ? '/agent/v1/issue' : prefix, key: 'issue' };
    case 'sessions':
      return { method: 'GET', path: `${prefix}/sessions`, key: 'sessions' };
    case 'session': {
      const { transcript } = command;
      if (transcript)
        return {
          method: 'GET',
          path: `${prefix}/sessions/${command.index}/transcript`,
          key: 'turns',
          adapt: (data) => selectTurns(data as AgentTurn[], transcript.turns, command.index),
        };
      return command.messages === null
        ? { method: 'GET', path: `${prefix}/sessions/${command.index}`, key: 'session' }
        : {
            method: 'GET',
            path: `${prefix}/sessions/${command.index}/messages?last=${command.messages}`,
            key: 'messages',
          };
    }
    case 'plan':
      return {
        method: 'GET',
        path: `${prefix}/plan` + (command.version === null ? '' : `?version=${command.version}`),
        key: 'plan',
      };
    case 'submission':
      return {
        method: 'GET',
        path:
          `${prefix}/submissions/${command.submissionKind}` +
          (command.number === null ? '' : `?number=${command.number}`),
        key: 'submission',
        legacy: {
          path: legacyRecordPath(prefix, command.submissionKind, command.number),
          key: 'record',
          adapt: (data) => fromRecord(data as LegacyRecord | null),
        },
      };
    case 'artifacts':
      return {
        method: 'GET',
        path: `${prefix}/artifacts`,
        key: 'artifacts',
        adapt: (data) => (data as AgentArtifact[]).map(withSubmissionTitle),
      };
    case 'artifact':
      return {
        method: 'GET',
        path:
          `${prefix}/artifacts/${encodeURIComponent(command.name)}` +
          (command.version === null ? '' : `?version=${command.version}`),
        key: 'artifact',
        adapt: (data) => withSubmissionTitle(data as AgentArtifact | null),
      };
    case 'activity':
      return { method: 'GET', path: `${prefix}/activity?last=${command.last}`, key: 'activity' };
    case 'tree': {
      const query = new URLSearchParams();
      if (command.full) query.set('full', '1');
      if (command.type) query.set('type', command.type);
      return { method: 'GET', path: `${prefix}/tree` + (query.size ? `?${query}` : ''), key: 'tree' };
    }
    case 'comments':
      return { method: 'GET', path: `${prefix}/comments`, key: 'comments' };
    case 'comment':
      return { method: 'POST', path: `${prefix}/comments`, key: 'comment' };
    case 'report':
      return { method: 'POST', path: '/agent/v1/reports', key: 'report', whole: true, timeoutMs: UPLOAD_TIMEOUT_MS };
  }
}

/** `answered` is the data as the server gave it, before the route's adapt: a transcript says how many turns there were in all. */
function render(command: Query, value: unknown, projectName?: string, answered?: unknown): string {
  switch (command.kind) {
    case 'issues':
      return renderIssues(value as AgentIssueListItem[]);
    case 'issue':
      return renderIssue(value as AgentIssue);
    case 'sessions':
      return renderSessions(value as AgentSessionSummary[]);
    case 'session':
      if (command.transcript)
        return renderTranscript(
          command.index,
          value as AgentTurn[],
          (answered as AgentTurn[]).length,
          command.transcript.tools,
        );
      return command.messages === null
        ? renderSession(value as AgentSessionDetail)
        : renderMessages(command.index, value as AgentMessage[]);
    case 'plan':
      return command.mode === 'show'
        ? renderPlanText(value as AgentPlan)
        : renderPlan(value as AgentPlan, projectName !== undefined ? command.issue : null);
    case 'submission':
      return renderSubmission(value as AgentSubmission | null);
    case 'artifacts':
      return renderArtifacts(value as AgentArtifact[]);
    case 'artifact':
      return renderArtifact(value as AgentArtifact | null);
    case 'activity':
      return renderActivity(value as AgentActivity[]);
    // The same text as the tree in a session note (renderIssueTree, @vibench/prompts).
    case 'tree':
      return renderIssueTree(value as AgentIssueTree) + '\n';
    case 'comments':
      return renderComments(value as AgentComment[]);
    case 'comment': {
      const { author } = value as AgentComment;
      if (projectName !== undefined && author.type === 'client')
        return `已在 ${projectName} #${command.issue} 留言（客户端「${author.name}」）。\n`;
      return `Comment added to #${command.issue}.\n`;
    }
    case 'report': {
      const { message } = value as AgentReportResult;
      return message.endsWith('\n') ? message : message + '\n';
    }
  }
}

/**
 * When the server hands out another version than this one (newer or older: the host's, spec T2), replace
 * this binary and, when `rerun`, run the command again with it; this process ends there. A failed upgrade
 * does not stop the command: it goes on with this version and says why on stderr. From source nothing is
 * replaced, and neither is a binary that is not the command line of the session's own device (KI-94): one
 * of another Vibench home says so on stderr and goes on; without VIBENCH_DEVICE_HOME it goes on silently.
 */
async function upgrade(advertised: string, serverUrl: string, argv: string[], rerun: boolean): Promise<void> {
  if (!COMPILED || !differs(advertised, VERSION)) return;
  const owner = ownership(process.execPath, process.env);
  if (owner === 'foreign')
    process.stderr.write(
      `vibench：${process.execPath} 不是这个会话所在设备的命令行（${vibenchPaths(process.env[DEVICE_HOME_VARIABLE]!).cli}），` +
        `不替换它（Server 的版本是 ${advertised}）；请用会话说明里的路径\n`,
    );
  if (owner !== 'own') return;
  const outcome = await installUpdate(advertised, { current: VERSION, executable: process.execPath, serverUrl }).catch(
    (error: Error) => {
      process.stderr.write(`vibench：没能升级到 ${advertised}，这次仍用 ${VERSION}：${error.message}\n`);
      return 'failed' as const;
    },
  );
  // Bun has process.execve (checked on 1.4.2, compiled); its types say it may be missing.
  if (outcome === 'installed' && rerun) process.execve!(process.execPath, [process.execPath, ...argv], process.env);
}

/**
 * Asked only for its X-Vibench-Cli-Version, which every /agent/v1 answer has, refusals and missing
 * routes included; listing the issues reads the database and changes nothing.
 */
const VERSION_CHECK_PATH = '/agent/v1/issues';

/**
 * The arguments, as this version reads them. When it cannot, they may be a newer version's (a new
 * command or option): the binary asks the server which version it hands out and, when that is
 * another one, replaces itself and runs the same arguments with it, ending this process. Nothing has
 * been sent yet, so a write goes once all the same. Otherwise the usage error stands as it is: from
 * source, outside a session, for a binary that may not replace itself (ownership), when the server
 * has the same version or does not answer within VERSION_CHECK_TIMEOUT_MS. The new version asks again
 * if it cannot read them either; it has the server's version, so it runs only once.
 */
async function readArguments(argv: string[]): Promise<Command> {
  try {
    return parseArgs(argv);
  } catch (error) {
    if (
      error instanceof CliError &&
      error.exitCode === 2 &&
      COMPILED &&
      SESSION_VARIABLES.every((name) => process.env[name]) &&
      ownership(process.execPath, process.env) === 'own'
    ) {
      const access = sessionAccess(process.env);
      bypassProxy();
      const reply = await send(access, {
        method: 'GET',
        path: VERSION_CHECK_PATH,
        timeoutMs: VERSION_CHECK_TIMEOUT_MS,
      }).catch(() => null);
      if (reply?.cliVersion) await upgrade(reply.cliVersion, access.url, argv, true);
    }
    throw error;
  }
}

/**
 * What a person at this Mac looks for first. Only the full management help (ADMIN_USAGE, admin/cli.ts) gives the
 * usage of commands that can stop the host; here they are named. It stays in this file: importing admin/cli.ts
 * for it would slow every read command down.
 */
const HOST_USAGE = `管理这台 Mac 上的 Vibench：
  ${CLI} setup             第一次设置，或补完没做完的步骤（账号、中转、后台服务）
  ${CLI} status            版本、后台服务和设备是否正常
  ${CLI} open              在浏览器里打开这台 Mac 的网页，并显示地址（忘了端口时用）
  ${CLI} user [<用户名>]   查看登录网页用的用户名；带上用户名可重设密码或改名
  升级、回滚、卸载、日志、配置等全部命令：${CLI} help --all
`;

const LICENSES_USAGE = `
${CLI} licenses    Show licenses and corresponding source.
`;

/**
 * A management command (src/admin/, spec C5): inside a Vibench session check the allowlist before anything is read
 * or sent; otherwise src/admin/ is loaded only now, so the read commands start as fast as before.
 */
async function admin(argv: string[]): Promise<void> {
  if (inSession(process.env) && !allowedInSession(argv)) throw new CliError(SESSION_REFUSAL);
  const { runAdmin } = await import('./admin/cli.ts');
  process.exitCode = await runAdmin(argv, {
    env: process.env,
    osHome: homedir(),
    execPath: process.execPath,
    compiled: COMPILED,
  });
}

/**
 * A hidden entry (commands.ts HIDDEN_ENTRIES): the Server's programs in this binary, mostly, loaded only now.
 * Refused in a session like service-run, --help or not: it would start a second Server or open the database.
 */
async function entry(argv: string[]): Promise<void> {
  if (inSession(process.env)) throw new CliError(SESSION_REFUSAL);
  const { runEntry } = await import('./entries.ts');
  await runEntry(argv);
}

async function usage(argv: string[]): Promise<string> {
  const report = (await import('./work-report.ts')).REPORT_USAGE;
  // On a device that cannot be the host, the commands it refuses are left out.
  const deviceOnly = hostRefusal('setup');
  if (deviceOnly)
    return inSession(process.env)
      ? `${USAGE}\n${report}`
      : `${deviceOnly}\n\n${CLIENT_USAGE}\nVibench 启动的会话里，Agent 使用的命令：\n${USAGE}${LICENSES_USAGE}${report}`;
  const full = argv.includes('--all') ? await import('./admin/cli.ts') : undefined;
  if (inSession(process.env)) {
    const base = `${USAGE}\n  vibench status [--json]    Read the status of the installed host.\n${report}`;
    return full ? `${base}\n${full.ADMIN_USAGE}\n${full.OPS_USAGE}` : base;
  }
  const rest = `${CLIENT_USAGE}\nVibench 启动的会话里，Agent 使用的命令：\n${USAGE}${LICENSES_USAGE}${report}`;
  return full ? `${full.ADMIN_USAGE}${rest}\n${full.OPS_USAGE}` : HOST_USAGE + rest;
}

/** Save only over a known submitted version, unless the caller explicitly discards local edits. */
async function downloadPlan(
  plan: AgentPlan,
  force: boolean,
): Promise<{ path: string; version: number; written: boolean }> {
  const path = plan.downloadPath;
  if (!path) throw new CliError('这台设备没有上报 Vibench 根目录，不能下载；用 vibench plan show 读全文');
  const wanted = createHash('sha256').update(plan.content).digest('hex');
  if (existsSync(path)) {
    const hash = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
    if (hash === wanted) return { path, version: plan.version, written: false };
    if (!force && !plan.versions.some((version) => version.sha256 === hash))
      throw new CliError(`${path} 里有还没交成版本的改动，没有覆盖；要丢掉这些改动就加 --force`);
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, plan.content);
  return { path, version: plan.version, written: true };
}

type LocalCommand = Extract<Command, { kind: 'help' | 'version' | 'retired' }>;

function isLocal(command: ClientCommand): command is LocalCommand {
  return command.kind === 'help' || command.kind === 'version' || command.kind === 'retired';
}

async function runLocal(command: LocalCommand, argv: string[]): Promise<void> {
  if (command.kind === 'help') return void process.stdout.write(await usage(argv));
  if (command.kind === 'version') return void process.stdout.write(VERSION + '\n');
  throw new CliError('这条命令已停用，直接结束回合，Vibench 会整理这一回合的结果');
}

async function main(argv: string[]): Promise<void> {
  if (argv.length === 1 && argv[0] === 'licenses')
    return void process.stdout.write((await import('./licenses.ts')).default);
  const refused = hostRefusal(argv[0]);
  if (refused) throw new CliError(refused);
  if (isHiddenEntry(argv[0])) return entry(argv);
  if (argv[0] === 'perf') {
    const { perf } = await import('./perf/index.ts');
    return perf(argv.slice(1));
  }
  if (isAdminCommand(argv[0])) return admin(argv);
  if (argv[0] === 'work-report') {
    const { workReport, REPORT_USAGE } = await import('./work-report.ts');
    if (asksForHelp(argv)) return void process.stdout.write(REPORT_USAGE);
    bypassProxy();
    return workReport(argv.slice(1), inSession(process.env));
  }
  if (argv.length === 1 && argv[0] === 'skill')
    return void process.stdout.write(renderSkill(COMPILED ? process.execPath : 'vibench', inSession(process.env)));
  if (inSession(process.env)) {
    if (['login', 'logout', 'whoami', 'projects', 'overview'].includes(argv[0] ?? ''))
      throw new CliError('这是命令行客户端的命令，不能在 Vibench 会话里使用。请按会话说明操作。');
    const command = await readArguments(argv);
    if (isLocal(command)) return runLocal(command, argv);
    if (command.kind === 'issue-create') {
      if (command.project !== undefined || command.start)
        throw new CliError('会话只能在本项目建草稿，不能指定 --project 或 --start', 2);
      bypassProxy();
      const { createIssue } = await import('./create-issue.ts');
      return createIssue(command, sessionAccess(process.env));
    }
    return runQuery(command, sessionAccess(process.env), argv);
  }
  if (!argv.length || argv[0] === 'help' || asksForHelp(argv)) return void process.stdout.write(await usage(argv));
  return runClient(parseClientArgs(argv), argv);
}

async function runClient(options: ClientArgs, argv: string[]): Promise<void> {
  const { command } = options;
  if (isLocal(command)) return runLocal(command, argv);
  bypassProxy();
  const {
    clientAccess,
    getClientIdentity,
    getProjects,
    readClientSummary,
    selectProject,
    serverAddress,
    SESSION_ENV_HINT,
  } = await import('./client-mode.ts');
  const { credentialsPath, login, loginNeeded, logout, readCredentials } = await import('./login.ts');
  const path = credentialsPath();
  const entries = readCredentials(path);
  const url = await serverAddress(options.server, Object.keys(entries));
  if (command.kind === 'login') return login(path, url, command.name, command.wait, command.fresh);
  if (command.kind === 'logout') return logout(path, url);
  const entry = entries[url];
  if (command.kind === 'issue' && command.issue === null) {
    // A bare "issue" identifies the current session. Keep the missing-session diagnostic for
    // agents whose environment was filtered, alongside the explicit client invocation.
    if (!entry || !('token' in entry))
      throw new CliError(
        `未登录，请运行 ${CLI} login，再用 ${CLI} issue N。省略序号时，这个命令只能在 Vibench 启动的会话里使用。` +
          SESSION_ENV_HINT,
      );
    throw new CliError(`请用 ${CLI} issue N 指定 Issue 序号。\n` + SESSION_ENV_HINT, 2);
  }
  if ('issue' in command && command.issue === null)
    throw new CliError('客户端读命令需要 --issue N 指定 Issue 序号。\n' + SESSION_ENV_HINT, 2);
  if (!entry || !('token' in entry)) throw loginNeeded();
  const access = clientAccess(url, entry.token);
  if (command.kind === 'whoami' || command.kind === 'overview' || command.kind === 'projects')
    return readClientSummary(access, command.kind, command.json);
  const selected = selectProject(await getProjects(access), options.project, process.cwd());
  const scoped = { ...access, project: selected.id };
  if (command.kind === 'issue-create') {
    const { createIssue } = await import('./create-issue.ts');
    const client = command.start || !command.json ? await getClientIdentity(access) : undefined;
    if (command.start && client?.permission !== 'start')
      throw new CliError('命令行客户端缺少启动权限，请到账号页修改客户端权限');
    return createIssue(command, scoped, selected, client?.name);
  }
  return runQuery(command, scoped, argv, { ...options, projectName: selected.name });
}

async function runQuery(
  command: Query,
  access: Access,
  argv: string[],
  options?: ClientArgs & { projectName: string },
): Promise<void> {
  const body =
    command.kind === 'report'
      ? await reportForm(command)
      : command.kind === 'comment'
        ? JSON.stringify({ text: command.text })
        : undefined;
  bypassProxy();
  const asked = route(command);
  const { method, path, whole, timeoutMs, legacy } = asked;
  let { key, adapt } = asked;
  let reply = await send(access, { method, path, body, timeoutMs });
  // A POST run again would request or submit a second time, so it keeps this answer; the new
  // binary answers from the next command on.
  if (!options && reply.cliVersion) await upgrade(reply.cliVersion, access.url, argv, method === 'GET');
  if (legacy && missingRoute(reply)) {
    reply = await send(access, { method, path: legacy.path });
    ({ key, adapt } = legacy);
  }
  if (reply.status < 200 || reply.status > 299) throw refusal(reply, !!options);
  const data = field(reply, key);
  let value = whole ? reply.body : adapt ? adapt(data) : data;
  if (options && command.kind === 'issues') {
    const { filterIssues } = await import('./client-mode.ts');
    value = filterIssues(value as AgentIssueListItem[], options);
  }
  if (command.kind === 'plan' && command.mode === 'download') {
    const plan = value as AgentPlan;
    const result = await downloadPlan(plan, command.force);
    process.stdout.write(
      command.json
        ? JSON.stringify(result, null, 2) + '\n'
        : `Plan version ${plan.version} (${plan.content.length} characters) → ${result.path}${result.written ? '' : ' (already there)'}\n`,
    );
    return;
  }
  let heading = '';
  if (!command.json && ['sessions', 'session', 'plan'].includes(command.kind)) {
    const issuePath =
      'issue' in command && command.issue !== null ? `/agent/v1/issues/${command.issue}` : '/agent/v1/issue';
    const detail = await send(access, { method: 'GET', path: issuePath });
    if (detail.status < 200 || detail.status > 299) throw refusal(detail, !!options);
    heading = issueHeading(field(detail, 'issue') as AgentIssue) + '\n\n';
  }
  process.stdout.write(
    command.json ? JSON.stringify(value, null, 2) + '\n' : heading + render(command, value, options?.projectName, data),
  );
}

main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof CliError) {
    process.stderr.write(`vibench：${error.message}\n`);
    process.exitCode = error.exitCode;
    return;
  }
  process.stderr.write(`vibench：${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exitCode = 1;
});
