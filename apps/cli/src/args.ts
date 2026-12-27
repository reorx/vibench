// The command line's arguments. Nothing here talks to the server or reads a file, so a mistyped
// command fails (exit 2) before anything is asked.
import type { AgentReportManifest, AgentTreeType, Workspace } from '@vibench/http';
import { READ_COMMANDS, READ_OTHER_ISSUE } from '@vibench/prompts';
import { basename, resolve } from 'node:path';
import { CliError } from './client.ts';
import { SESSION_CLI as CLI } from './display-command.ts';

/** A report, evidence file or standalone artifact handed in by a write command. */
export interface HandedIn {
  /** The path as the command was given it, for messages. */
  given: string;
  /** Absolute: the file name it is uploaded under, which the server keeps as where it came from. */
  path: string;
  /** The artifact it becomes: its file name, unless --name says otherwise. */
  name: string;
}

export type Command =
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'issues'; json: boolean }
  | { kind: 'issue'; issue: number | null; json: boolean }
  | { kind: 'sessions'; issue: number | null; json: boolean }
  | { kind: 'session'; issue: number | null; index: number; messages: number | null; transcript: Transcript | null; json: boolean }
  | { kind: 'plan'; mode: 'overview' | 'show' | 'download'; force: boolean; issue: number | null; version: number | null; json: boolean }
  | { kind: 'submission'; submissionKind: 'verification' | 'review'; issue: number | null; number: number | null; json: boolean }
  | { kind: 'artifacts'; issue: number | null; json: boolean }
  | { kind: 'artifact'; name: string; issue: number | null; version: number | null; json: boolean }
  | { kind: 'activity'; issue: number | null; last: number; json: boolean }
  /** The issue's materials; full lists each submission's files, type keeps one kind. */
  | { kind: 'tree'; issue: number | null; full: boolean; type: AgentTreeType | null; json: boolean }
  | { kind: 'comments'; issue: number | null; json: boolean }
  | { kind: 'comment'; issue: number; text: string; json: boolean }
  | { kind: 'retired' }
  | CreateCommand
  | ReportCommand;

/** `session <n> --transcript`: the turns asked for (null: all; `to` null: up to the last) and whether every tool call is listed. */
export interface Transcript {
  turns: { from: number; to: number | null } | null;
  tools: boolean;
}

export interface CreateCommand {
  kind: 'issue-create';
  title: string;
  description?: string;
  descriptionFile?: string;
  attach: string[];
  workspace: Workspace;
  requirements?: string;
  dependsOn: number[];
  project?: string;
  start: boolean;
  json: boolean;
}

export interface ReportCommand {
  kind: 'report';
  json: boolean;
  manifest: Omit<AgentReportManifest, 'report' | 'reviewReport' | 'plan' | 'evidence' | 'artifacts'>;
  report?: HandedIn;
  reviewReport?: HandedIn;
  plan?: HandedIn;
  evidence: HandedIn[];
  artifacts: HandedIn[];
}

/** The most messages the server gives at once (`?last=N`). */
export const MAX_MESSAGES = 200;

/** How wide --help is: the read commands' descriptions wrap to it. */
const HELP_WIDTH = 110;

export const USAGE = `vibench <command> [--json]

  ${CLI} perf [slow [编号] | compare [版本 [版本]] | errors | report [--open]] [--json]  查看本机性能

Reads any issue in this Vibench project. With no issue number, reads this session’s issue. Only Reporter can write a report, using report; it stages a report until Reporter ends its turn normally. Coding sessions can also write comments on any issue, using comment.

${readUsage()}

${wrap(READ_OTHER_ISSUE, HELP_WIDTH - 2)
  .map((line) => `  ${line}`)
  .join('\n')}
  report always acts on this session’s issue and rejects --issue; comment is the exception and needs it.

  vibench issue create --title <title> (--description <text> | --description-file <path>)
          [--attach <image>]... [--workspace main|worktree] [--requirements <text>] [--depends-on N]...
                                       Working sessions only. Creates a draft in this project (up to 10 per session).
                                       Place images with ![[name]] in the description. PNG, JPEG, GIF or WebP,
                                       up to 20 images, 16 MiB each. Repeat names get -2, -3 before the extension.
  vibench comment --issue <N> --text <text>
                                       Coding sessions only; leaves a comment on issue N, which may be this one.
                                       Not blank, at most 8192 characters, kept exactly as written.
                                       Text starting with -- is given as --text=<text>.
  vibench report [--development done|unfinished|none] --verification done|none --conclusion <text>
          [--verdict pass|fail|needs_user] [--confirm <item>]...
          [--report <file.md>] [--review-report <file.md>] [--plan <file.md>] [--evidence <path>]...
          [--artifact <path>]... [--title <title>] [--summary <path>]
          [--session-title <title>] [--name <path>=<name>]...
                                       Reporter only; working sessions require --development, review/verification omit it.
                                       Verification done requires a verdict and report or evidence; needs_user requires --confirm.
                                       --review-report is for Code Review; artifacts require --title.
                                       --plan is for an initial or new session without plan mode, not for execution, Code Review, verification or merge.
                                       --name renames evidence/artifacts only; reports have fixed names.
                                       Paths are relative to the current directory. Summary is a path only.
                                       Reports and plans: markdown up to 1 MiB; evidence/artifacts: up to 20 each, 50 MiB per file.
                                       Any file extension is allowed for evidence and artifacts.
                                       Files <= 1 MiB include bytes; larger files send metadata only.

  --json      print the data as JSON instead of text
  --version   print the version of this command
  --help      print this text

It works only in a session Vibench started, which gives it VIBENCH_URL, VIBENCH_SESSION and
VIBENCH_SESSION_AUTH.
`;

/**
 * The read commands as --help lists them, including options omitted from the session skill.
 */
function readUsage(): string {
  const commands = READ_COMMANDS.map((command) => command.help ?? command);
  const column = Math.max(...commands.map((command) => command.usage.length)) + 2;
  const indent = ' '.repeat('  vibench '.length + column);
  return commands.map((command) =>
    wrap(command.description, HELP_WIDTH - indent.length)
      .map((line, index) => (index === 0 ? `  vibench ${command.usage.padEnd(column)}` : indent) + line)
      .join('\n'),
  ).join('\n');
}

/** The words of text in lines of at most width characters; a longer word takes a line of its own. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line];
}

function usage(message: string): CliError {
  return new CliError(`${message}\n运行 ${CLI} --help 查看用法。`, 2);
}

/** Where an option that takes a value belongs, what to say when it is used elsewhere, and whether it can be repeated. */
interface FlagHome {
  commands: readonly string[];
  misplaced: string;
  repeatable?: true;
}

const TURNS_MISPLACED = `--turns 只能和 ${CLI} session <n> --transcript 一起用`;
const reportFlag = (flag: string, repeatable?: true): FlagHome => ({ commands: ['report'], misplaced: `${flag} 只能用在 ${CLI} report 后面`, repeatable });
const createFlag = (flag: string, repeatable?: true): FlagHome => ({ commands: ['issue create'], misplaced: `${flag} 只能用在 ${CLI} issue create 后面`, repeatable });
const VALUE_FLAGS = {
  '--description': createFlag('--description'),
  '--description-file': createFlag('--description-file'),
  '--workspace': createFlag('--workspace'),
  '--requirements': createFlag('--requirements'),
  '--attach': createFlag('--attach', true),
  '--depends-on': createFlag('--depends-on', true),
  '--project': createFlag('--project'),
  '--issue': { commands: ['sessions', 'session', 'plan', 'submission', 'record', 'artifacts', 'artifact', 'tree', 'activity', 'comments', 'comment'], misplaced: '--issue 只能用于 sessions、session、plan、submission、artifacts、artifact、tree、activity、comments 或 comment；report 只作用于自己的 Issue' },
  '--type': { commands: ['tree'], misplaced: `--type 只能用在 ${CLI} tree 后面` },
  '--text': { commands: ['comment'], misplaced: `--text 只能用在 ${CLI} comment 后面` },
  '--last': { commands: ['activity'], misplaced: `--last 只能用在 ${CLI} activity 后面` },
  '--messages': { commands: ['session'], misplaced: `--messages 只能用在 ${CLI} session <n> 后面` },
  '--turns': { commands: ['session'], misplaced: TURNS_MISPLACED },
  // record is the hidden alias of submission from 0.11, where --version meant --number.
  '--version': { commands: ['plan', 'artifact', 'record'], misplaced: `--version 后面带版本号时只能用在 ${CLI} plan 或 artifact 后面；第几次验证或 Code Review 用 ${CLI} submission verification|review --number <N>` },
  '--number': { commands: ['submission'], misplaced: `--number 只能用在 ${CLI} submission verification|review 后面；plan 和产物用 --version` },
  '--development': reportFlag('--development'),
  '--verification': reportFlag('--verification'),
  '--verdict': reportFlag('--verdict'),
  '--confirm': reportFlag('--confirm', true),
  '--conclusion': reportFlag('--conclusion'),
  '--title': { commands: ['report', 'issue create'], misplaced: '--title 只能用在 report 或 issue create 后面' },
  '--session-title': reportFlag('--session-title'),
  '--summary': reportFlag('--summary'),
  '--report': reportFlag('--report'),
  '--review-report': reportFlag('--review-report'),
  '--plan': reportFlag('--plan'),
  '--evidence': reportFlag('--evidence', true),
  '--artifact': reportFlag('--artifact', true),
  '--name': reportFlag('--name', true),
} satisfies Record<string, FlagHome>;
type ValueFlag = keyof typeof VALUE_FLAGS;

function isValueFlag(flag: string): flag is ValueFlag {
  return Object.hasOwn(VALUE_FLAGS, flag);
}

const TREE_TYPES: readonly AgentTreeType[] = ['attachment', 'plan', 'artifact', 'verification', 'review'];

function treeType(raw: string | undefined): AgentTreeType {
  if (!TREE_TYPES.includes(raw as AgentTreeType))
    throw usage(`--type 要是 attachment、plan、artifact、verification 或 review：${raw || '没有给出'}`);
  return raw as AgentTreeType;
}

function count(raw: string | undefined, max: number, problem: string): number {
  if (raw === undefined || !/^[1-9]\d*$/.test(raw) || Number(raw) > max)
    throw usage(`${problem}：${raw ?? '没有给出'}`);
  return Number(raw);
}

/** `--turns N`, `N-M` or `N-`: from turn 1, M not before N. */
function turnRange(raw: string | undefined): { from: number; to: number | null } {
  const match = /^([1-9]\d{0,8})(-([1-9]\d{0,8})?)?$/.exec(raw ?? '');
  const problem = `--turns 要写成 N、N-M 或 N-，从 1 开始，M 不小于 N：${raw ?? '没有给出'}`;
  if (!match) throw usage(problem);
  const from = Number(match[1]);
  const to = match[2] === undefined ? from : match[3] === undefined ? null : Number(match[3]);
  if (to !== null && to < from) throw usage(problem);
  return { from, to };
}

function issueNumber(raw: string | undefined): number {
  return count(raw?.replace(/^#/, ''), Number.MAX_SAFE_INTEGER, 'Issue 序号必须是从 1 开始的整数');
}

function path(raw: string | undefined, problem: string): string {
  if (!raw) throw usage(problem);
  return raw;
}

/** `--name <path>=<name>`, split at the last `=`. */
function artifactName(raw: string | undefined): { target: string; name: string } {
  const split = raw?.lastIndexOf('=') ?? -1;
  const name = raw?.slice(split + 1) ?? '';
  if (raw === undefined || split < 1 || !name.trim())
    throw usage(`--name 的写法是 --name <路径>=<名字>：${raw ?? '没有给出'}`);
  if (/[\r\n]/.test(name)) throw usage(`文件名不能有换行：${JSON.stringify(name)}`);
  // As the server: a URL takes them for path segments, so the artifact could not be read back by name.
  if (name === '.' || name === '..') throw usage(`文件名不能是 . 或 ..：${name}`);
  return { target: raw.slice(0, split), name };
}

/** Resolve every path before applying names, so equivalent relative paths match. */
function reportFiles(given: Map<ValueFlag, Array<string | undefined>>, cwd: string) {
  const files = (flag: ValueFlag) => (given.get(flag) ?? []).map(raw => {
    const value = path(raw, `${flag} 后面要跟文件路径`);
    if (!value.trim()) throw usage(`${flag} 后面要跟非空路径`);
    return { given: value, path: resolve(cwd, value), name: basename(value) };
  });
  const report = files('--report')[0];
  const reviewReport = files('--review-report')[0];
  const plan = files('--plan')[0];
  if (report) report.name = 'verification-report.md';
  if (reviewReport) reviewReport.name = 'review-report.md';
  const evidence = files('--evidence');
  const artifacts = files('--artifact');
  const named = new Set<string>();
  for (const { target, name } of (given.get('--name') ?? []).map(artifactName)) {
    const targetPath = resolve(cwd, target);
    if ([report, reviewReport].some(file => file?.path === targetPath)) throw usage('--name 不能改报告的固定名');
    const matching = [...evidence, ...artifacts].filter(file => file.path === targetPath);
    if (!matching.length) throw usage(`--name 给的 ${target} 不是 --evidence 或 --artifact 交的文件`);
    if (named.has(targetPath)) throw usage(`${target} 用 --name 起了不止一个名字`);
    named.add(targetPath);
    for (const file of matching) file.name = name;
  }
  return { ...(report ? { report } : {}), ...(reviewReport ? { reviewReport } : {}), ...(plan ? { plan } : {}), evidence, artifacts };
}

function parseReport(given: Map<ValueFlag, Array<string | undefined>>, json: boolean, cwd: string): ReportCommand {
  const value = (flag: ValueFlag) => given.get(flag)?.[0];
  const required = (flag: ValueFlag): string => {
    const text = value(flag);
    if (text === undefined || !text.trim()) throw usage(`${flag} 后面要跟非空内容`);
    return text;
  };
  for (const flag of given.keys()) required(flag);
  const verification = required('--verification');
  if (verification !== 'done' && verification !== 'none') throw usage('--verification 要是 done 或 none');
  const development = value('--development');
  if (development !== undefined && !['done', 'unfinished', 'none'].includes(development)) throw usage('--development 要是 done、unfinished 或 none');
  const verdict = value('--verdict');
  if (verdict !== undefined && !['pass', 'fail', 'needs_user'].includes(verdict)) throw usage('--verdict 要是 pass、fail 或 needs_user');
  const confirmItems = (given.get('--confirm') ?? []).map(raw => {
    if (raw === undefined || !raw.trim()) throw usage('--confirm 后面要跟非空内容');
    return raw;
  });
  const files = reportFiles(given, cwd);
  if (verification === 'done' && (!verdict || (!files.report && !files.evidence.length))) throw usage('做了验证时必须给出 --verdict 和报告或证据');
  if (verification === 'none' && (verdict !== undefined || files.report)) throw usage('没有做验证不能交验证结论或报告');
  if (verdict === 'needs_user' ? !confirmItems.length : confirmItems.length > 0) throw usage('只有 needs_user 接受且必须给出 --confirm');
  if (files.evidence.length && verification !== 'done' && !files.reviewReport) throw usage('证据必须跟着验证或 Code Review 报告');
  if (files.artifacts.length) required('--title');
  const manifest: ReportCommand['manifest'] = { verification, conclusion: required('--conclusion') };
  if (development !== undefined) manifest.development = development as AgentReportManifest['development'];
  if (verdict !== undefined) manifest.verdict = verdict as AgentReportManifest['verdict'];
  if (confirmItems.length) manifest.confirmItems = confirmItems;
  if (given.has('--title')) manifest.title = required('--title');
  if (given.has('--session-title')) manifest.sessionTitle = required('--session-title');
  if (given.has('--summary')) manifest.summary = resolve(cwd, required('--summary'));
  return { kind: 'report', json, manifest, ...files };
}

/** The arguments before the first `--`, and those after it, which are all names. */
export function splitAtDashes(argv: readonly string[]): { options: string[]; names: string[] } {
  const at = argv.indexOf('--');
  return at < 0 ? { options: [...argv], names: [] } : { options: argv.slice(0, at), names: argv.slice(at + 1) };
}

/** `--issue` and `--text` are both required, and the text is not blank; checked here so nothing is sent otherwise. */
function parseComment(given: Map<ValueFlag, Array<string | undefined>>, json: boolean): Command {
  if (!given.has('--issue')) throw usage(`${CLI} comment 要带 --issue <N>，写自己的 Issue 也要写出序号`);
  const text = given.get('--text')?.[0];
  if (text === undefined || !text.trim()) throw usage(`${CLI} comment 要带非空的 --text <内容>；以 -- 开头的内容写成 --text=<内容>`);
  return { kind: 'comment', issue: issueNumber(given.get('--issue')![0]), text, json };
}

function parseCreate(given: Map<ValueFlag, Array<string | undefined>>, start: boolean, json: boolean): CreateCommand {
  const value = (flag: ValueFlag) => given.get(flag)?.[0];
  for (const [flag, values] of given)
    if (values.some(v => v === undefined || (flag !== '--description' && !v.trim())))
      throw usage(`${flag} 后面要跟一个值`);
  const title = value('--title');
  if (!title) throw usage('issue create 要带 --title <标题>');
  if (given.has('--description') === given.has('--description-file'))
    throw usage('用 --description 或 --description-file 提供描述，两者选一个');
  const workspace = value('--workspace') ?? 'main';
  if (workspace !== 'main' && workspace !== 'worktree') throw usage('--workspace 要是 main 或 worktree');
  return { kind: 'issue-create', title, description: value('--description'), descriptionFile: value('--description-file'),
    workspace, requirements: value('--requirements'), project: value('--project'), attach: (given.get('--attach') ?? []).map(v => v!),
    dependsOn: (given.get('--depends-on') ?? []).map(issueNumber), start, json };
}

/**
 * Relative paths are taken from `cwd`. Everything after a `--` is an argument, not an option: a name
 * the tree lists may start with - or be a word a command means (`artifact --version 1 -- upload`).
 */
export function parseArgs(argv: string[], cwd = process.cwd()): Command {
  const { options, names } = splitAtDashes(argv);
  const words = options.filter(arg => arg !== '--json');
  if (words[0] === 'handoff' ||
      (words[0] === 'review' && words[1] === 'submit') ||
      (words[0] === 'artifact' && words[1] === 'upload')) return { kind: 'retired' };
  if (argv.length === 0 || argv[0] === 'help' || options.includes('--help') || options.includes('-h'))
    return { kind: 'help' };
  if (argv.length === 1 && argv[0] === '--version') return { kind: 'version' };
  argv = options;

  const positional: string[] = [];
  let json = false;
  let force = false;
  let start = false;
  let transcript = false;
  let tools = false;
  let full = false;
  // Each option given, with the values it was given; undefined where its value is missing.
  const given = new Map<ValueFlag, Array<string | undefined>>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const [flag, inline] =
      arg.startsWith('--') && arg.includes('=')
        ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
        : [arg, undefined];
    if (flag === '--force' && inline === undefined) force = true;
    else if (flag === '--start' && inline === undefined) start = true;
    else if (flag === '--transcript' && inline === undefined) transcript = true;
    else if (flag === '--tools' && inline === undefined) tools = true;
    else if (flag === '--full' && inline === undefined) full = true;
    else if (flag === '--json') json = true;
    else if (isValueFlag(flag)) {
      // The next option is not this one's value: `--report --evidence x.png` lacks the report.
      const value = inline ?? (argv[i + 1]?.startsWith('--') ? undefined : argv[++i]);
      given.set(flag, [...(given.get(flag) ?? []), value]);
    } else if (flag.startsWith('-')) throw usage(`不认识的选项 ${arg}`);
    else positional.push(arg);
  }
  positional.push(...names);

  const [command, ...rest] = positional;
  const creating = command === 'issue' && rest[0] === 'create';
  if (start && !creating) throw usage(`--start 只能用在 ${CLI} issue create 后面`);
  if (force && (command !== 'plan' || rest[0] !== 'download')) throw usage(`--force 只能用在 ${CLI} plan download 后面`);
  if (transcript && command !== 'session') throw usage(`--transcript 只能用在 ${CLI} session <n> 后面`);
  if (tools && !transcript) throw usage(`--tools 只能和 ${CLI} session <n> --transcript 一起用`);
  if (full && command !== 'tree') throw usage(`--full 只能用在 ${CLI} tree 后面`);
  if (given.has('--turns') && !transcript) throw usage(TURNS_MISPLACED);
  for (const [flag, values] of given) {
    const home: FlagHome = VALUE_FLAGS[flag];
    if (!home.commands.includes(creating ? 'issue create' : command ?? '')) throw usage(home.misplaced);
    if (values.length > 1 && !home.repeatable) throw usage(`${flag} 只能给一次`);
  }
  const [target, ...extra] = rest;
  const unexpected = ['issue', 'session', 'submission', 'record', 'artifact', 'plan'].includes(command ?? '') ? extra[0] : target;
  if (unexpected !== undefined)
    throw usage(`多余的参数 ${unexpected}` + (names.includes(unexpected) && unexpected.startsWith('-') ? '；选项要写在 -- 之前' : ''));
  const value = (flag: ValueFlag) => given.get(flag)?.[0];
  if (creating) return parseCreate(given, start, json);
  switch (command) {
    case 'issues':
      return { kind: command, json };
    case 'issue':
      return { kind: command, issue: target === undefined ? null : issueNumber(target), json };
    case 'sessions':
      return { kind: command, issue: given.has('--issue') ? issueNumber(value('--issue')) : null, json };
    case 'session':
      if (target === undefined) throw usage(`${CLI} session 要带会话的序号，例如 ${CLI} session 2`);
      if (transcript && given.has('--messages')) throw usage('--transcript 和 --messages 不能一起用');
      return {
        kind: 'session',
        issue: given.has('--issue') ? issueNumber(value('--issue')) : null,
        index: count(target, Number.MAX_SAFE_INTEGER, '会话的序号是从 1 开始的整数'),
        messages: given.has('--messages')
          ? count(value('--messages'), MAX_MESSAGES, `--messages 后面要跟 1 到 ${MAX_MESSAGES} 之间的整数`)
          : null,
        transcript: transcript ? { turns: given.has('--turns') ? turnRange(value('--turns')) : null, tools } : null,
        json,
      };
    case 'plan':
      if (target !== undefined && target !== 'show' && target !== 'download') throw usage(`多余的参数 ${target}`);
      return {
        kind: 'plan',
        mode: target ?? 'overview',
        force,
        issue: given.has('--issue') ? issueNumber(value('--issue')) : null,
        version: given.has('--version')
          ? count(value('--version'), Number.MAX_SAFE_INTEGER, '--version 后面要跟从 1 开始的 plan 版本号')
          : null,
        json,
      };
    case 'submission':
    case 'record': {
      if (target !== 'verification' && target !== 'review') throw usage(`${CLI} ${command} 要带 verification 或 review`);
      const flag = command === 'record' ? '--version' : '--number';
      return { kind: 'submission', submissionKind: target, issue: given.has('--issue') ? issueNumber(value('--issue')) : null,
        number: given.has(flag) ? count(value(flag), Number.MAX_SAFE_INTEGER, `${flag} 要是正整数`) : null, json };
    }
    case 'artifact':
      if (target === undefined || !target.trim()) throw usage(`${CLI} artifact 要带产物名字`);
      return { kind: command, name: target, issue: given.has('--issue') ? issueNumber(value('--issue')) : null,
        version: given.has('--version') ? count(value('--version'), Number.MAX_SAFE_INTEGER, '--version 要是正整数') : null, json };
    case 'artifacts':
      return { kind: command, issue: given.has('--issue') ? issueNumber(value('--issue')) : null, json };
    case 'tree':
      return { kind: command, issue: given.has('--issue') ? issueNumber(value('--issue')) : null, full,
        type: given.has('--type') ? treeType(value('--type')) : null, json };
    case 'activity':
      return { kind: command, issue: given.has('--issue') ? issueNumber(value('--issue')) : null,
        last: given.has('--last') ? count(value('--last'), 200, '--last 要是 1 到 200 的整数') : 50, json };
    case 'comments':
      return { kind: command, issue: given.has('--issue') ? issueNumber(value('--issue')) : null, json };
    case 'comment':
      return parseComment(given, json);
    case 'report':
      return parseReport(given, json, cwd);
    default:
      throw usage(command === undefined ? '没有给出命令' : `不认识的命令 ${command}`);
  }
}
