import { SESSION_CLI as CLI } from '../src/display-command.ts';
import { expect, test } from 'bun:test';
import { READ_COMMANDS, READ_OTHER_ISSUE, composeLaunch, composeSessionNote } from '@vibench/prompts';
import { MAX_MESSAGES, parseArgs, USAGE } from '../src/args.ts';

const base = ['report', '--development', 'none', '--verification', 'none', '--conclusion', ' ready '];

test('plan download prompts omit --force while help retains it and usage errors point to help', () => {
  const issue = { id: 'iss_1', number: 1, title: 'Plan', description: '', extraRequirements: null };
  const session = { name: 'default', title: null, prompt: '', deviceId: 'd', cwd: '/repo', transcriptPath: null };
  const note = composeSessionNote({
    issue,
    project: { name: 'repo' },
    session,
    earlier: [],
    cli: '/bin/vibench',
    usage: { latestPlan: { version: 1, state: 'pending' } },
  });
  const reporter = composeLaunch({
    message: {
      kind: 'reporter',
      issue,
      planVersion: 1,
      projectPath: '/repo',
      cli: '/bin/vibench',
      session: {
        ...session,
        source: 'start',
        purpose: null,
        canSubmitPlan: true,
        turn: {
          messages: [],
          replies: [],
          tools: [],
          toolCount: 0,
          transcript: { session: 1, turn: 1 },
          timeWindow: null,
        },
      },
    },
  }).text;
  expect(note).toContain('run /bin/vibench plan download,');
  for (const prompt of [note, reporter]) {
    expect(prompt).not.toContain('/bin/vibench plan download [--version <N>]');
    expect(prompt).not.toContain('--force');
  }
  expect(USAGE).toContain('plan download [--version <N>] [--force]');
  expect(USAGE).toContain('unless --force is given');
  expect(() => parseArgs(['plan', 'download', 'unexpected'])).toThrow(`运行 ${CLI} --help 查看用法。`);
});

test.each([['--plan', './plans/design.md'], ['--plan=./plans/design.md']].map(flags => [flags] as const))('parses one plan path: %p', flags => {
  const command = parseArgs([...base, ...flags], '/project');
  expect(command).toMatchObject({ kind: 'report', plan: { given: './plans/design.md', path: '/project/plans/design.md', name: 'design.md' } });
});

test.each([['--plan'], ['--plan', ' '], ['--plan', 'a.md', '--plan', 'b.md'], ['--plan', 'a.md', '--name', 'a.md=renamed.md']].map(flags => [flags] as const))('rejects invalid plan arguments: %p', flags => {
  expect(() => parseArgs([...base, ...flags])).toThrow();
});

test('plan flag belongs only to report and help explains its session restriction', () => {
  expect(() => parseArgs(['issue', '--plan', 'a.md'])).toThrow(`--plan 只能用在 ${CLI} report 后面`);
  expect(USAGE).toContain('--plan is for an initial or new session without plan mode, not for execution, Code Review, verification or merge.');
});

test('help uses READ_COMMANDS with its explicit help overrides', () => {
  // The columns and line breaks are the help's own; the words are the table's.
  const flat = USAGE.replace(/\s+/g, ' ');
  for (const entry of READ_COMMANDS) {
    const command = entry.help ?? entry;
    expect(flat).toContain(` vibench ${command.usage} ${command.description} `);
  }
  expect(flat).toContain(READ_OTHER_ISSUE);
  expect(READ_COMMANDS.find((command) => command.usage.includes('--messages'))!.description).toContain(`up to ${MAX_MESSAGES}`);
  for (const line of USAGE.split('\n').filter((line) => line.startsWith('  vibench ') && !line.startsWith('  vibench report'))) expect(line.length).toBeLessThanOrEqual(110);
});


test.each(['overview', 'show', 'download'] as const)('plan mode %s accepts issue, version and JSON', mode => {
  expect(parseArgs(['plan', ...(mode === 'overview' ? [] : [mode]), '--issue=2', '--version=3', '--json'])).toEqual({ kind: 'plan', mode, issue: 2, version: 3, json: true, force: false });
});
test('force belongs only to plan download', () => {
  expect(parseArgs(['plan', 'download', '--force'])).toMatchObject({ mode: 'download', force: true });
  for (const args of [['plan'], ['plan', 'show'], ['issue'], ['report']])
    expect(() => parseArgs([...args, '--force'])).toThrow(`--force 只能用在 ${CLI} plan download 后面`);
  for (const args of [['plan', 'unknown'], ['plan', 'show', 'extra'], ['plan', 'download', '--force=true']]) expect(() => parseArgs(args)).toThrow();
});

test('comments takes an optional issue; comment needs --issue and a non-blank --text, checked before anything is sent', () => {
  expect(parseArgs(['comments'])).toEqual({ kind: 'comments', issue: null, json: false });
  expect(parseArgs(['comments', '--issue', '#2', '--json'])).toEqual({ kind: 'comments', issue: 2, json: true });
  expect(parseArgs(['comment', '--issue', '2', '--text', ' hi '])).toEqual({ kind: 'comment', issue: 2, text: ' hi ', json: false });
  expect(parseArgs(['comment', '--text=--dashes', '--issue=2'])).toMatchObject({ text: '--dashes' });
  for (const args of [['comment', '--text', 'x'], ['comment', '--issue', '2'], ['comment', '--issue', '2', '--text', ' \n'],
    ['comment', '--issue', '2', '--text', '--dashes'], ['comment', '--issue', '0', '--text', 'x'], ['comment', '--issue', '2', '--text', 'a', '--text', 'b']]) {
    try { parseArgs(args); throw new Error(`accepted ${args.join(' ')}`); } catch (error) { expect((error as { exitCode?: number }).exitCode).toBe(2); }
  }
  expect(() => parseArgs(['issue', '--text', 'x'])).toThrow(`--text 只能用在 ${CLI} comment 后面`);
  expect(() => parseArgs(['issues', '--issue', '2'])).toThrow('report 只作用于自己的 Issue');
  expect(USAGE).toContain('vibench comment --issue <N> --text <text>');
});

test('客户端参数在读文件前检查', async () => {
  const { parseClientArgs } = await import('../src/client-args.ts');
  expect(parseClientArgs(['login', '--name', 'My CLI', '--server=http://localhost:42', '--wait=0'])).toMatchObject({
    command: { kind: 'login', name: 'My CLI', wait: 0 }, server: 'http://localhost:42',
  });
  expect(parseClientArgs(['issues', '--project=a', '--status', 'done,cancelled', '--json'])).toMatchObject({
    command: { kind: 'issues', json: true }, project: 'a', statuses: ['done', 'cancelled'],
  });
  for (const args of [['login', '--wait', '-1'], ['login', '--wait'], ['projects', '--all'], ['issues', '--status='],
    ['issues', '--project', '--json'], ['plan', '--issue=1', '--status=done'], ['login', '--name=x', '--name=y']])
    expect(() => parseClientArgs(args)).toThrow();
});

test('issue create 接受两种描述来源、重复附件和依赖，拒绝歧义参数', async () => {
  const { parseClientArgs } = await import('../src/client-args.ts');
  const cmd = ['issue', 'create', '--title', '单独处理'];
  expect(parseClientArgs([...cmd, '--description=  原文  ', '--attach=a.png', '--attach', 'b.jpg',
    '--workspace', 'worktree', '--depends-on', '1', '--depends-on=#2', '--requirements', '  约定  ', '--start', '--project', 'p'])).toMatchObject({
      project: 'p', command: { description: '  原文  ', attach: ['a.png', 'b.jpg'], dependsOn: [1, 2],
        workspace: 'worktree', requirements: '  约定  ', start: true },
    });
  expect(parseArgs([...cmd, '--description-file', 'body.md'])).toMatchObject({ descriptionFile: 'body.md' });
  for (const args of [[], ['--description'], ['--description-file', ''], ['--description', 'x', '--description-file', 'y'],
    ['--description', 'x', '--workspace', 'other'], ['--description', 'x', '--depends-on', '0'],
    ['--description', 'x', '--attach'], ['--description', 'x', '--title', 'two']])
    expect(() => parseArgs([...cmd, ...args])).toThrow();
  expect(() => parseArgs(['issue', 'create', '--description', 'x'])).toThrow('--title');
  expect(USAGE).toContain('vibench issue create');
  expect(USAGE).toContain('![[name]]');
});

test('session --transcript: the whole conversation, with --turns and --tools only beside it', () => {
  expect(parseArgs(['session', '2'])).toEqual({ kind: 'session', issue: null, index: 2, messages: null, transcript: null, json: false });
  expect(parseArgs(['session', '2', '--transcript'])).toMatchObject({ messages: null, transcript: { turns: null, tools: false } });
  expect(parseArgs(['session', '2', '--transcript', '--tools', '--issue', '3', '--json'])).toEqual({
    kind: 'session', issue: 3, index: 2, messages: null, transcript: { turns: null, tools: true }, json: true,
  });
  for (const [flag, turns] of [['2', { from: 2, to: 2 }], ['2-3', { from: 2, to: 3 }], ['2-', { from: 2, to: null }], ['4-4', { from: 4, to: 4 }]] as const) {
    expect(parseArgs(['session', '1', '--transcript', '--turns', flag])).toMatchObject({ transcript: { turns, tools: false } });
    expect(parseArgs(['session', '1', `--turns=${flag}`, '--transcript'])).toMatchObject({ transcript: { turns, tools: false } });
  }
});

test.each([
  [['session', '2', '--tools'], `--tools 只能和 ${CLI} session <n> --transcript 一起用`],
  [['session', '2', '--turns', '2'], `--turns 只能和 ${CLI} session <n> --transcript 一起用`],
  [['session', '2', '--transcript', '--messages', '3'], '--transcript 和 --messages 不能一起用'],
  [['issue', '--transcript'], `--transcript 只能用在 ${CLI} session <n> 后面`],
  [['sessions', '--transcript'], `--transcript 只能用在 ${CLI} session <n> 后面`],
  [['issue', '--tools'], `--tools 只能和 ${CLI} session <n> --transcript 一起用`],
  [['plan', '--turns', '1'], `--turns 只能和 ${CLI} session <n> --transcript 一起用`],
  [['session', '2', '--transcript', '--turns', '0'], '--turns'],
  [['session', '2', '--transcript', '--turns', '3-2'], '--turns'],
  [['session', '2', '--transcript', '--turns', '0-3'], '--turns'],
  [['session', '2', '--transcript', '--turns', 'x'], '--turns'],
  [['session', '2', '--transcript', '--turns', '1-2-3'], '--turns'],
  [['session', '2', '--transcript', '--turns', '-2'], '--turns'],
  [['session', '2', '--transcript', '--turns'], '--turns'],
  [['session', '2', '--transcript', '--turns', '1', '--turns', '2'], '--turns 只能给一次'],
  [['session', '2', '--transcript=yes'], '不认识的选项'],
  [['session', '2', '--tools=yes', '--transcript'], '不认识的选项'],
])('session %p is a usage error (exit 2) that says what is wrong', (args, message) => {
  try {
    parseArgs(args);
    throw new Error(`accepted ${args.join(' ')}`);
  } catch (error) {
    expect((error as { exitCode?: number }).exitCode).toBe(2);
    expect((error as Error).message).toContain(message);
    expect((error as Error).message).toContain(`运行 ${CLI} --help 查看用法。`);
  }
});

test('help lists the whole conversation with its range and tools', () => {
  const flat = USAGE.replace(/\s+/g, ' ');
  expect(flat).toContain(' vibench session <n> --transcript [--turns <range>] [--tools] the whole conversation by turn:');
  expect(flat).toContain("session n: its first message, last turn (the user's message and the agent's reply), number of turns,");
  expect(flat).toContain('--turns takes N, N-M or N-');
});
