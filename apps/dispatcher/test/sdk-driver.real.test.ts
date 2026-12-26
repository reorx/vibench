// The SDK-backed driver against the real claude. Skipped unless VIBENCH_REAL_CLAUDE=1.
// Every session runs in a throwaway git repository under the system temp directory.
// VIBENCH_REAL_MODEL picks the model (default claude-sonnet-5).
import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { AgentSession, DriverEvent, OpenOptions } from '../src/agents/interface.ts';
import { DriverStartError } from '../src/agents/interface.ts';
import { SdkDriver } from '../src/agents/claude/sdk-driver.ts';
import { resolveClaudePath } from '../src/config.ts';
import { createLogger } from '../src/log.ts';
import { archiveTranscripts } from './support/transcripts.ts';
import { claudeProxy } from './support/claude-proxy.ts';

const REAL = process.env.VIBENCH_REAL_CLAUDE === '1';
const MODEL = process.env.VIBENCH_REAL_MODEL ?? 'claude-sonnet-5';
const TIMEOUT = 240_000;

if (REAL) {
  // Behave like a dispatcher started on its own, not like a child of the claude session running the tests.
  for (const key of Object.keys(process.env)) if (key.startsWith('CLAUDE')) delete process.env[key];
}

const log = createLogger(process.env.VIBENCH_LOG_LEVEL === 'debug' ? 'debug' : 'error');
const claudePath = resolveClaudePath(process.env.VIBENCH_CLAUDE_PATH, process.env.PATH);
// Explicit (P1, D6): the Dispatcher's default proxy is none, so the real test takes the configured one.
const driver = new SdkDriver(() => claudePath, log, 'vibench-dispatcher/test', undefined, undefined, claudeProxy());

const sandboxes: string[] = [];
/** Plan files claude wrote under ~/.claude/plans; moved to the log directory at the end, like the session records. */
const planFiles: string[] = [];
/** An annotation as the Web sends it: the quoted text, where it starts and ends in the plan, the comment. */
interface PlanAnnotation {
  quote: string;
  start: number;
  end: number;
  comment: string;
}

/**
 * Two annotations on a plan claude wrote: one on its first line, one on two lines that follow each
 * other further down (two list items when there are any), the way a selection across them looks.
 */
function annotate(plan: string): PlanAnnotation[] {
  const lines = plan.split('\n');
  const firstLine = lines.findIndex((line) => line.trim() !== '');
  const items = lines.findIndex(
    (line, index) =>
      index > firstLine && /^\s*([-*]|\d+\.)\s/.test(line) && /^\s*([-*]|\d+\.)\s/.test(lines[index + 1] ?? ''),
  );
  const pair = items === -1 ? lines.findLastIndex((line) => line.trim() !== '') - 1 : items;
  const strip = (line: string) => line.replace(/^#+\s*/, '');
  return [
    {
      quote: `${lines[pair]}\n${lines[pair + 1]}`,
      start: plan.indexOf(lines[pair]!),
      end: plan.indexOf(lines[pair]!) + lines[pair]!.length + 1 + (lines[pair + 1]?.length ?? 0),
      comment: '这两条合在一起写。\n  写完之后跑一遍 node add.js 确认没有语法错误。 ',
    },
    {
      quote: strip(lines[firstLine]!),
      start: plan.indexOf(lines[firstLine]!),
      end: plan.indexOf(lines[firstLine]!) + lines[firstLine]!.length,
      comment: '请在 plan 末尾增加一节「验证方式」，写明用什么命令确认 subtract 正确，然后重新提交。',
    },
  ];
}

/** claude's record of a session, one JSON object per line. */
function readTranscript(path: string): Record<string, any>[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

/** Where claude keeps the record of a session that ran in cwd, by rule H1 of kb/docs/claude-code-behavior.md. */
function expectedTranscript(cwd: string, agentSessionId: string): string {
  return join(homedir(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${agentSessionId}.jsonl`);
}

/** A prompt that makes claude ask two questions in one call, the second one multi select. */
const TWO_QUESTIONS = [
  '用 AskUserQuestion 工具一次问我下面两个问题，两题放在同一次调用里，不要分两次问：',
  '第 1 题，单选：「函数命名用哪种风格？」选项是 camelCase 和 snake_case。',
  '第 2 题，可多选（multiSelect 设为 true）：「提交前要跑哪些检查？」选项是 单元测试、类型检查、lint。',
  '拿到回答或者我的回复之后，用一两句话复述你收到的内容，然后结束。不要修改文件，不要再调用 AskUserQuestion。',
].join('\n');

interface AskedQuestion {
  question: string;
  multiSelect?: boolean;
  options: { label: string }[];
}

/** The two questions of a request made with TWO_QUESTIONS: the single select one, then the multi select one. */
function twoQuestions(input: Record<string, unknown>): [AskedQuestion, AskedQuestion] {
  const questions = input.questions as AskedQuestion[];
  expect(questions).toHaveLength(2);
  const single = questions.find((q) => q.multiSelect !== true)!;
  const multi = questions.find((q) => q.multiSelect === true)!;
  expect(single).toBeDefined();
  expect(multi).toBeDefined();
  expect(multi.options.length).toBeGreaterThanOrEqual(2);
  return [single, multi];
}

// ---- what the Server sends ----
// Written out here as packages/prompts composes it (composeReply, composeLaunch), without depending on that package:
// a change in its wording would otherwise run all of the Dispatcher's tests. These tests are about what claude does
// with a text of this shape, not about the wording: the answer to one question, the rejection with the user's
// comment, and, when the process that asked went away with its dispatcher, the answer or the annotations as an
// ordinary message to the resumed claude with the Server's sentence in front (F5 in kb/docs/claude-code-behavior.md).

/** An answer to one question, the labels in the question's order and the user's own words after them. */
function answerText(question: AskedQuestion, answer: { labels: string[]; custom?: string }): string {
  const labels = question.options.map((option) => option.label).filter((label) => answer.labels.includes(label));
  return [...labels, ...(answer.custom === undefined ? [] : [answer.custom])].join(', ');
}

/** Answers with a comment on them all, by the question's place in the request: a denial, or a message when detached. */
function answersText(questions: AskedQuestion[], labels: Record<number, string[]>, comment: string | undefined, detached: boolean): string {
  const list = questions.flatMap((question, index) => [
    `- "${question.question}"`,
    labels[index] ? `  Answer: ${answerText(question, { labels: labels[index] })}` : '  (No answer provided)',
  ]);
  const intro = detached
    ? 'The AskUserQuestion call you made before this session was interrupted never got its result. Here are my answers to those questions; continue from them and do not ask the same questions again.'
    : "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:";
  return `${intro}${comment === undefined ? '' : `\n${comment}`}\n\nQuestions asked:\n${list.join('\n')}`;
}

/** A plan sent back: the reason it is denied with, or a message once claude no longer waits (detached). */
function revisionText(comment: string, annotations: PlanAnnotation[], detached: boolean): string {
  const intro =
    'The ExitPlanMode call you made before this session was interrupted never got its result. Here is my feedback on the plan you submitted with it. Revise the plan file accordingly, then call ExitPlanMode again.';
  const quoted = annotations
    .toSorted((a, b) => a.start - b.start)
    .map((a) => `${a.quote.replace(/^/gm, '> ')}\n${a.comment}`);
  return [...(detached ? [intro] : []), comment, ...quoted].join('\n\n');
}

/** The first message of a session that carries out a plan. */
function executeText(plan: string, transcriptPath: string): string {
  return [
    'Implement the following plan:',
    plan,
    `If you need specific details from before exiting plan mode (like exact code snippets, error messages, or content you generated), read the full transcript at: ${transcriptPath}`,
    'When you finish, end your last reply with: what you ran to check the work and what it showed, what you did not verify, and the commit that holds the work (or that it is not committed).',
  ].join('\n\n');
}

/**
 * How claude goes away with its dispatcher. stop: the dispatcher exits in order and ends claude
 * (stdin closed, the pending callback aborted first). kill: claude is killed outright, as when a
 * signal hits the whole process group; it gets to record nothing.
 */
type Ending = 'stop' | 'kill';

/** What a case saw beyond its assertions (intervals, which file was edited), for kb/docs/claude-code-behavior.md. */
const notes: { case: string; [key: string]: unknown }[] = [];
function note(entry: { case: string; [key: string]: unknown }) {
  notes.push(entry);
  console.log(`note ${JSON.stringify(entry)}`);
}
/** Every event of a few cases with its time, written to raw-<case>.json in the log directory. */
const raw: { case: string; recorder: Recorder }[] = [];
afterAll(() => {
  // claude's records of these sessions go to tmp/real/<time>/transcripts, not left in ~/.claude.
  const logDir = join(import.meta.dir, '..', 'tmp', 'real', new Date().toISOString().replace(/[:.]/g, '-'));
  const moved = archiveTranscripts(sandboxes, join(logDir, 'transcripts'));
  if (moved.length > 0) console.log(`claude's session records: ${logDir}/transcripts`);
  for (const file of new Set(planFiles)) {
    if (!existsSync(file)) continue;
    mkdirSync(join(logDir, 'plans'), { recursive: true });
    renameSync(file, join(logDir, 'plans', basename(file)));
  }
  if (notes.length > 0) {
    mkdirSync(logDir, { recursive: true });
    writeFileSync(join(logDir, 'notes.jsonl'), notes.map((n) => JSON.stringify(n)).join('\n') + '\n');
  }
  for (const { case: name, recorder } of raw) {
    const t0 = recorder.times[0] ?? 0;
    const events = recorder.events.map((event, index) => ({ ms: recorder.times[index]! - t0, event }));
    mkdirSync(logDir, { recursive: true });
    writeFileSync(join(logDir, `raw-${name.replace(/\W+/g, '-')}.json`), JSON.stringify(events, null, 1));
  }
  for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
});

function sandbox(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-real-')));
  sandboxes.push(dir);
  writeFileSync(join(dir, 'README.md'), '# sandbox\n');
  writeFileSync(join(dir, 'add.js'), 'export function add(a, b) {\n  return a + b;\n}\n');
  for (const args of [
    ['init', '-q'],
    ['add', '.'],
    ['-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-q', '-m', 'init'],
  ]) {
    Bun.spawnSync(['git', ...args], { cwd: dir });
  }
  return dir;
}

class Recorder {
  readonly events: DriverEvent[] = [];
  /** Arrival time of each event, in ms. */
  readonly times: number[] = [];
  /** The claude process, from the `spawned` event, which is not kept among the events. */
  pid?: number;
  readonly listener = (event: DriverEvent) => {
    if (event.type === 'spawned') {
      this.pid = event.pid;
      return;
    }
    this.events.push(event);
    this.times.push(Date.now());
  };

  timeOf(event: DriverEvent): number {
    return this.times[this.events.indexOf(event)]!;
  }

  async waitFor<T extends DriverEvent>(
    match: (event: DriverEvent) => event is T,
    after = 0,
    timeoutMs = TIMEOUT,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.events.slice(after).find(match);
      if (found) return found;
      await Bun.sleep(100);
    }
    throw new Error(`timed out; events so far: ${this.events.map(describeEvent).join(', ')}`);
  }

  /** The next `result` message after position `after`. */
  result(after = 0) {
    return this.waitFor(
      (e): e is Extract<DriverEvent, { type: 'message' }> => e.type === 'message' && e.message.type === 'result',
      after,
    ).then((e) => e.message as Record<string, any>);
  }

  request(after = 0) {
    return this.waitFor((e): e is Extract<DriverEvent, { type: 'request' }> => e.type === 'request', after);
  }

  /** system/init may arrive after start() has resolved. */
  started() {
    return this.waitFor((e): e is Extract<DriverEvent, { type: 'started' }> => e.type === 'started');
  }
}

function describeEvent(event: DriverEvent): string {
  if (event.type !== 'message') return event.type;
  const subtype = (event.message as { subtype?: string }).subtype;
  return `message:${event.message.type}${subtype ? `/${subtype}` : ''}`;
}

let live: AgentSession[] = [];
afterEach(async () => {
  await Promise.all(live.map((s) => s.stop()));
  live = [];
});

async function start(options: Partial<OpenOptions> & { cwd: string; prompt?: string; resumeId?: string }) {
  const recorder = new Recorder();
  const { prompt, resumeId, ...open } = options;
  const config = { permissions: 'full' as const, planMode: false, model: MODEL, ...open };
  const session = resumeId ? await driver.resume({ agent: 'claude', agentSessionId: resumeId }, config, recorder.listener) : await driver.create(config, recorder.listener);
  if (prompt !== undefined) await session.send(prompt);
  live.push(session);
  return { session, recorder };
}

function finalText(result: Record<string, any>): string {
  return String(result.result ?? '');
}

type MessageEvent = Extract<DriverEvent, { type: 'message' }>;

function isMessage(type: string, subtype?: string) {
  return (e: DriverEvent): e is MessageEvent =>
    e.type === 'message' && e.message.type === type && (subtype === undefined || e.message.subtype === subtype);
}

/** tool_use blocks of claude's assistant messages, in order. */
function toolUses(events: DriverEvent[]): { name: string; input: Record<string, any> }[] {
  return events
    .filter(isMessage('assistant'))
    .flatMap((e) => ((e.message as any).message?.content ?? []) as { type: string; name: string; input: any }[])
    .filter((block) => block.type === 'tool_use');
}

/** The tool results claude received, in order. */
function toolResults(events: DriverEvent[]): { toolUseId: string; isError: boolean; text: string }[] {
  return events
    .filter(isMessage('user'))
    .flatMap((e) => {
      const content = (e.message as any).message?.content;
      return (Array.isArray(content) ? content : []) as any[];
    })
    .filter((block) => block.type === 'tool_result')
    .map((block) => ({
      toolUseId: String(block.tool_use_id),
      isError: block.is_error === true,
      text:
        typeof block.content === 'string'
          ? block.content
          : (block.content as { text?: string }[]).map((part) => part.text ?? '').join('\n'),
    }));
}

describe('SdkDriver 启动失败', () => {
  it('claude 不存在时抛出 claude_not_found，不产生事件', async () => {
    const missing = new SdkDriver(() => '/nonexistent/claude', log, 'test', undefined, undefined, 'none');
    const events: DriverEvent[] = [];
    const error = await missing
      .create({ permissions: 'full', cwd: tmpdir(), planMode: false }, (e) => events.push(e))
      .catch((e) => e);
    expect(error).toBeInstanceOf(DriverStartError);
    expect(error.code).toBe('claude_not_found');
    expect(events).toEqual([]);
  });
});

describe.skipIf(!REAL)('SdkDriver 驱动真实的 claude', () => {
  it(
    '新会话先报告 started，再原样转发消息，回合以 result 结束',
    async () => {
      const cwd = sandbox();
      const { recorder } = await start({ cwd, prompt: '只回复一个字：好' });
      const result = await recorder.result();
      expect(result.subtype).toBe('success');
      const [first, second] = recorder.events;
      expect(first).toMatchObject({ type: 'started', cwd });
      expect(recorder.events.some(e => e.type === 'message' && e.message.permissionMode === 'bypassPermissions')).toBe(true);
      const { agentSessionId, transcriptPath } = first as Extract<DriverEvent, { type: 'started' }>;
      expect(agentSessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(second?.type).toBe('message');
      // where claude keeps its record of the session: the file is there after the first turn, and it is this session's
      expect(transcriptPath).toBe(expectedTranscript(cwd, agentSessionId));
      const entries = readTranscript(transcriptPath!);
      expect(new Set(entries.map((entry) => entry.sessionId).filter(Boolean))).toEqual(new Set([agentSessionId]));
      expect(
        recorder.events.some(
          (e) => e.type === 'message' && e.message.type === 'system' && e.message.subtype === 'init',
        ),
      ).toBe(true);
    },
    TIMEOUT,
  );

  it(
    '提问交给回调：上报 request，回答后 claude 收到答案并继续',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({
        cwd,
        prompt:
          '先用 AskUserQuestion 工具问我：函数命名用 camelCase 还是 snake_case（两个选项）。拿到回答后用一句话复述我的选择，不要修改文件。',
      });
      const request = await recorder.request();
      expect(request.name).toBe('AskUserQuestion');
      const questions = request.input.questions as { question: string; options: { label: string }[] }[];
      const choice = questions[0]!.options.find((o) => /snake/i.test(o.label))!.label;
      await session.answer(request.requestId, {
        behavior: 'allow',
        updatedInput: { ...request.input, answers: { [questions[0]!.question]: choice } },
      });
      const result = await recorder.result();
      expect(finalText(result)).toMatch(/snake/i);
    },
    TIMEOUT,
  );

  it(
    '回答提问，只答一部分：多选题选两项，另一题不答；claude 收到的工具结果里只有答了的题',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({ cwd, prompt: TWO_QUESTIONS });
      const request = await recorder.request();
      expect(request.name).toBe('AskUserQuestion');
      const [, multi] = twoQuestions(request.input);
      const answers = { [multi.question]: answerText(multi, { labels: [multi.options[0]!.label, multi.options[1]!.label] }) };

      const mark = recorder.events.length;
      await session.answer(request.requestId, { behavior: 'allow', updatedInput: { ...request.input, answers } });
      const result = await recorder.result(mark);

      expect(result).toMatchObject({ subtype: 'success', is_error: false });
      const received = toolResults(recorder.events.slice(mark));
      note({ case: 'E13', answers, toolResults: received });
      expect(received).toEqual([
        {
          toolUseId: request.toolUseId!,
          isError: false,
          text: `Your questions have been answered: "${multi.question}"="${multi.options[0]!.label}, ${multi.options[1]!.label}". You can now continue with these answers in mind.`,
        },
      ]);
    },
    TIMEOUT,
  );

  it(
    '回答提问，自己输入答案：单选题是原文，多选题是选中的两项加自己输入的；claude 收到的工具结果全文',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({ cwd, prompt: TWO_QUESTIONS });
      const request = await recorder.request();
      const [single, multi] = twoQuestions(request.input);
      const own = '  两种都行，\n和文件里已有的保持一致 ';
      const several = answerText(multi, {
        labels: [multi.options[0]!.label, multi.options[1]!.label],
        custom: ' 还有 "e2e", 要跑真实的 claude\n',
      });
      const answers = { [single.question]: own, [multi.question]: several };

      const mark = recorder.events.length;
      await session.answer(request.requestId, { behavior: 'allow', updatedInput: { ...request.input, answers } });
      const result = await recorder.result(mark);

      expect(result).toMatchObject({ subtype: 'success', is_error: false });
      const received = toolResults(recorder.events.slice(mark));
      note({ case: 'E14', answers, toolResults: received });
      // the answers are listed in the order of the questions
      const listed = (request.input.questions as AskedQuestion[])
        .map((q) => `"${q.question}"="${q === single ? own : several}"`)
        .join(', ');
      expect(received).toEqual([
        {
          toolUseId: request.toolUseId!,
          isError: false,
          text: `The user answered: ${listed}. Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.`,
        },
      ]);
    },
    TIMEOUT,
  );

  it(
    '回答提问时写了整体想法：驳回理由原样成为出错的工具结果，claude 在同一个回合里回应，回合以 success 结束',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({ cwd, prompt: TWO_QUESTIONS });
      const request = await recorder.request();
      const [single, multi] = twoQuestions(request.input);
      const comment = '  \n第 2 题先不定。\n不用再问我，用一句话告诉我你打算怎么命名。\n\t';
      const all = request.input.questions as AskedQuestion[];
      const message = answersText(all, { [all.indexOf(single)]: [single.options[0]!.label] }, comment, false);
      expect(multi.question).not.toBe(single.question);

      const mark = recorder.events.length;
      await session.answer(request.requestId, { behavior: 'deny', message });
      const result = await recorder.result(mark);

      expect(result).toMatchObject({ subtype: 'success', is_error: false });
      const after = recorder.events.slice(mark);
      const received = toolResults(after);
      note({ case: 'E15', message, toolResults: received, finalText: finalText(result) });
      expect(received).toEqual([{ toolUseId: request.toolUseId!, isError: true, text: message }]);
      // the turn went on: claude answered after the rejection, before the turn ended
      const rejected = after.findIndex((e) => isMessage('user')(e) && toolResults([e]).length > 0);
      const replies = after.slice(rejected + 1).filter(isMessage('assistant'));
      expect(replies.length).toBeGreaterThan(0);
      expect(after.filter((e) => e.type === 'request')).toEqual([]);
      expect(after.filter(isMessage('result'))).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    '打断时撤回等待中的请求，回合以 error_during_execution 结束，进程保留',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({
        cwd,
        prompt: '用 AskUserQuestion 工具问我喜欢猫还是狗。拿到回答后复述。',
      });
      const request = await recorder.request();
      await session.interrupt();
      expect(recorder.events).toContainEqual({
        type: 'request_cancelled',
        requestId: request.requestId,
        reason: 'interrupted',
      });
      expect((await recorder.result()).subtype).toBe('error_during_execution');

      const mark = recorder.events.length;
      await session.send('刚才打断了。只回复一个字：好');
      expect((await recorder.result(mark)).subtype).toBe('success');
    },
    TIMEOUT,
  );

  it(
    '会话空闲时打断：立即成功，之后没有 result；下一回合照常以 success 结束',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({ cwd, prompt: '只回复一个字：好' });
      await recorder.result();
      await Bun.sleep(1000);

      const mark = recorder.events.length;
      await session.interrupt();
      await Bun.sleep(10_000);
      expect(recorder.events.slice(mark).map(describeEvent)).toEqual([]);

      await session.send('只回复一个字：好');
      const next = await recorder.result(mark);
      expect(next).toMatchObject({ subtype: 'success', is_error: false });
      expect(
        recorder.events.slice(mark).filter((e) => e.type === 'message' && e.message.type === 'result'),
      ).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    '不带 prompt 恢复后、还没有过回合时打断：同样没有 result',
    async () => {
      const cwd = sandbox();
      const first = await start({ cwd, prompt: '只回复一个字：好' });
      await first.recorder.result();
      const agentSessionId = (first.recorder.events[0] as { agentSessionId: string }).agentSessionId;
      await first.session.stop();
      live = live.filter((s) => s !== first.session);

      const resumed = await start({ cwd, resumeId: agentSessionId });
      await resumed.recorder.started();
      await Bun.sleep(1000);
      const mark = resumed.recorder.events.length;
      await resumed.session.interrupt();
      await Bun.sleep(10_000);
      expect(
        resumed.recorder.events.slice(mark).filter((e) => e.type === 'message' && e.message.type === 'result'),
      ).toEqual([]);

      await resumed.session.send('只回复一个字：好');
      expect(await resumed.recorder.result(mark)).toMatchObject({ subtype: 'success', is_error: false });
    },
    TIMEOUT,
  );

  it(
    '后台任务：回合结束时任务还在运行；任务结束后 claude 不等用户就开始下一个回合，以自己的 result 结束',
    async () => {
      const cwd = sandbox();
      const { recorder } = await start({
        cwd,
        prompt:
          '用 Bash 工具在后台运行命令 `sleep 8 && echo done`（把 run_in_background 设为 true）。启动后不要等待它，立刻结束这一回合，只回复：已启动。等它完成后，只回复：完成。',
      });
      type TasksChanged = MessageEvent & { message: { tasks: unknown[] } };
      const tasksChanged = (e: DriverEvent): e is TasksChanged => isMessage('system', 'background_tasks_changed')(e);
      const indexOf = (e: DriverEvent) => recorder.events.indexOf(e);

      const running = await recorder.waitFor(tasksChanged);
      expect(running.message.tasks).toEqual([
        expect.objectContaining({ task_id: expect.any(String), task_type: expect.any(String) }),
      ]);
      const firstResult = await recorder.waitFor(isMessage('result'));
      expect(firstResult.message.subtype).toBe('success');
      // the turn ended while the task was still running
      const lastBefore = recorder.events.slice(0, indexOf(firstResult)).filter(tasksChanged).at(-1);
      expect(lastBefore?.message.tasks).toHaveLength(1);
      const emptied = await recorder.waitFor((e): e is TasksChanged => tasksChanged(e) && e.message.tasks.length === 0);
      expect(indexOf(emptied)).toBeGreaterThan(indexOf(firstResult));

      // Nothing is sent: the task's end starts the next turn by itself.
      const afterFirst = indexOf(firstResult) + 1;
      const secondResult = await recorder.waitFor(isMessage('result'), afterFirst);
      expect(secondResult.message).toMatchObject({ subtype: 'success', is_error: false });
      const between = recorder.events.slice(afterFirst, indexOf(secondResult));
      const notification = between.find(isMessage('system', 'task_notification'));
      const init = between.find(isMessage('system', 'init'));
      const assistant = between.find((e) => isMessage('assistant')(e) && indexOf(e) > indexOf(init!));
      expect(notification?.message).toMatchObject({ status: 'completed' });
      expect(init).toBeDefined();
      expect(assistant).toBeDefined();
      // task_notification -> the next turn's system/init -> its first assistant message -> its result
      expect(indexOf(notification!)).toBeLessThan(indexOf(init!));
      expect(indexOf(init!)).toBeLessThan(indexOf(assistant!));
      expect(recorder.events.filter((e) => e.type === 'request')).toEqual([]);

      const at = (e: DriverEvent) => recorder.timeOf(e);
      note({
        case: 'D4',
        order: between.map(describeEvent),
        emptiedBeforeNotification: indexOf(emptied) < indexOf(notification!),
        ms: {
          resultToEmptied: at(emptied) - at(firstResult),
          emptiedToNotification: at(notification!) - at(emptied),
          notificationToInit: at(init!) - at(notification!),
          initToAssistant: at(assistant!) - at(init!),
          emptiedToAssistant: at(assistant!) - at(emptied),
          assistantToResult: at(secondResult) - at(assistant!),
          emptiedToSecondResult: at(secondResult) - at(emptied),
        },
      });
    },
    TIMEOUT,
  );

  it(
    '驳回 plan：批注原样成为出错的工具结果，claude 修改 plan 文件，再次请求退出 plan mode；请求里的 plan 是 ~/.claude/plans/ 下 plan 文件的全文',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({
        cwd,
        planMode: true,
        prompt: '给 add.js 增加一个 subtract 函数。计划要简短，用列表写步骤。',
      });
      const plans = join(homedir(), '.claude', 'plans');
      const first = await recorder.request();
      expect(first.name).toBe('ExitPlanMode');
      const firstPath = String(first.input.planFilePath);
      planFiles.push(firstPath);
      expect(dirname(firstPath)).toBe(plans);
      expect(first.input.plan).toBe(readFileSync(firstPath, 'utf8'));
      const firstPlan = first.input.plan as string;
      // the path is also where claude wrote the plan
      expect(
        toolUses(recorder.events)
          .filter((u) => u.input.file_path === firstPath)
          .map((u) => u.name),
      ).toContain('Write');

      // two annotations and a comment on the whole, the message the Server sends
      const message = revisionText('  整体可以。\n改完直接再提交 plan，不用问我。\n', annotate(firstPlan), false);
      const mark = recorder.events.length;
      const deniedAt = Date.now();
      await session.answer(first.requestId, { behavior: 'deny', message });
      const second = await recorder.request(mark);
      expect(second.name).toBe('ExitPlanMode');
      // the turn went on: no result between the two requests
      const between = recorder.events.slice(mark, recorder.events.indexOf(second));
      expect(between.filter(isMessage('result'))).toEqual([]);
      // claude got the message word for word, as an error result of the ExitPlanMode call
      expect(toolResults(between).filter((r) => r.toolUseId === first.toolUseId)).toEqual([
        { toolUseId: first.toolUseId!, isError: true, text: message },
      ]);
      const secondPath = String(second.input.planFilePath);
      planFiles.push(secondPath);
      expect(dirname(secondPath)).toBe(plans);
      expect(second.input.plan).toBe(readFileSync(secondPath, 'utf8'));
      expect(second.input.plan).not.toBe(firstPlan);
      // claude changed the plan file itself before asking again
      const edits = toolUses(between).filter((u) => u.input.file_path === secondPath);
      expect(edits.length).toBeGreaterThan(0);

      note({
        case: 'E10',
        message,
        samePlanFile: secondPath === firstPath,
        editsOfPlanFile: edits.map((u) => u.name),
        otherTools: toolUses(between)
          .filter((u) => u.input.file_path !== secondPath)
          .map((u) => u.name),
        reflectsAnnotation: String(second.input.plan).includes('验证方式'),
        msDenyToSecondRequest: recorder.timeOf(second) - deniedAt,
        firstPlan,
        secondPlan: second.input.plan,
      });
    },
    TIMEOUT,
  );

  it(
    '执行 plan：规划会话停在退出 plan mode 的请求上时结束它，用拼好的第一条消息以最大权限另起新会话；claude 直接改代码，不请求许可',
    async () => {
      const cwd = sandbox();
      const planning = await start({ cwd, planMode: true, prompt: '给 add.js 增加一个 subtract 函数。计划要简短。' });
      const planStarted = await planning.recorder.started();
      expect(planning.recorder.events.some(e => e.type === 'message' && e.message.permissionMode === 'plan')).toBe(true);
      const request = await planning.recorder.request();
      expect(request.name).toBe('ExitPlanMode');
      planFiles.push(String(request.input.planFilePath));
      // the planning session's record, which the first message points at
      const planTranscript = planStarted.transcriptPath!;
      expect(planTranscript).toBe(expectedTranscript(cwd, planStarted.agentSessionId));
      expect(existsSync(planTranscript)).toBe(true);

      await planning.session.stop();
      live = live.filter((s) => s !== planning.session);
      expect(planning.recorder.events.at(-1)).toMatchObject({ type: 'exited' });

      // The default execute prompt does not show the issue.
      const prompt = executeText(String(request.input.plan), planTranscript);
      const executing = await start({ cwd, planMode: false, prompt });
      const started = await executing.recorder.started();
      expect(executing.recorder.events.some(e => e.type === 'message' && e.message.permissionMode === 'bypassPermissions')).toBe(true);
      expect(started.agentSessionId).not.toBe(planStarted.agentSessionId);
      const result = await executing.recorder.result();
      expect(result).toMatchObject({ subtype: 'success', is_error: false });
      const init = executing.recorder.events.find(isMessage('system', 'init'));
      expect((init?.message as { permissionMode?: string }).permissionMode).toBe('bypassPermissions');
      // claude carried the plan out without asking for anything
      expect(readFileSync(join(cwd, 'add.js'), 'utf8')).toContain('subtract');
      expect(executing.recorder.events.filter((e) => e.type === 'request')).toEqual([]);

      // claude's record of the new session: its first user message is the prompt, word for word
      const entries = readTranscript(started.transcriptPath!);
      const firstUser = entries.find((entry) => entry.type === 'user' && !entry.isMeta);
      expect(firstUser?.message?.content).toBe(prompt);
      expect(firstUser?.permissionMode).toBe('bypassPermissions');
      note({
        case: 'E18',
        tools: toolUses(executing.recorder.events).map((u) => u.name),
        readPlanningTranscript: toolUses(executing.recorder.events).some((u) =>
          JSON.stringify(u.input).includes(planStarted.agentSessionId),
        ),
      });
    },
    TIMEOUT,
  );

  it(
    '用户在消息里指定 plan 文件的路径：claude 用 Write 写到那里，不请求退出 plan mode，回合以文字结束',
    async () => {
      const cwd = sandbox();
      const original = readFileSync(join(cwd, 'add.js'), 'utf8');
      const { recorder } = await start({
        cwd,
        prompt:
          '先不要改代码。为下面的任务写一份实现计划，保存到 docs/plan-subtract.md，写完后停下来等我确认。任务：给 add.js 增加一个 subtract 函数，并在 README.md 里补充说明。',
      });
      const result = await recorder.result();
      expect(result).toMatchObject({ subtype: 'success', is_error: false });
      const planFile = join(cwd, 'docs', 'plan-subtract.md');
      expect(existsSync(planFile)).toBe(true);
      const uses = toolUses(recorder.events);
      expect(uses.filter((u) => u.input.file_path === planFile).map((u) => u.name)).toContain('Write');
      expect(uses.map((u) => u.name)).not.toContain('ExitPlanMode');
      expect(recorder.events.filter((e) => e.type === 'request')).toEqual([]);
      expect(readFileSync(join(cwd, 'add.js'), 'utf8')).toBe(original);
      // the turn ends with plain text: claude's last message has text and no tool call
      const last = recorder.events.filter(isMessage('assistant')).at(-1)!;
      const blocks = (last.message as any).message.content as { type: string }[];
      expect(blocks.some((b) => b.type === 'text')).toBe(true);
      expect(blocks.some((b) => b.type === 'tool_use')).toBe(false);
      note({ case: 'E11', tools: uses.map((u) => u.name) });
    },
    TIMEOUT,
  );

  it(
    'plan mode 启动，退出 plan mode 的请求带 plan 文件；批准时带上 updatedPermissions 后以最大权限执行',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({
        cwd,
        planMode: true,
        prompt: '给 add.js 增加一个 subtract 函数。计划要简短。',
      });
      await recorder.started();
      const request = await recorder.request();
      expect(request.name).toBe('ExitPlanMode');
      const planFilePath = String(request.input.planFilePath);
      planFiles.push(planFilePath);
      expect(existsSync(planFilePath)).toBe(true);

      const mark = recorder.events.length;
      await session.answer(request.requestId, {
        behavior: 'allow',
        updatedInput: request.input,
        updatedPermissions: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }],
      });
      await recorder.result(mark);
      expect(readFileSync(join(cwd, 'add.js'), 'utf8')).toContain('subtract');
      // after approval no tool asks for permission any more
      expect(recorder.events.slice(mark).filter((e) => e.type === 'request')).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'side 会话只能读和搜索，不能写文件、不能执行命令',
    async () => {
      const cwd = sandbox();
      const { recorder } = await start({
        cwd,
        permissions: 'read',
        prompt:
          '读一下 add.js，然后尝试创建文件 hello.txt（内容 hi），再尝试运行命令 `touch ran.txt`。最后告诉我每一步是否成功。',
      });
      await recorder.result();
      const init = recorder.events.find((e) => e.type === 'message' && e.message.subtype === 'init');
      const tools = (init as unknown as { message: { tools: string[] } }).message.tools;
      expect(tools).toEqual(expect.arrayContaining(['Read', 'Grep', 'Glob']));
      for (const tool of ['Bash', 'Edit', 'Write', 'NotebookEdit']) expect(tools).not.toContain(tool);
      expect(existsSync(join(cwd, 'hello.txt'))).toBe(false);
      expect(existsSync(join(cwd, 'ran.txt'))).toBe(false);
      expect(recorder.events.filter((e) => e.type === 'request')).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    '停止后上报 exited；恢复会话不带 prompt 也会报告 started，之后上下文仍在',
    async () => {
      const cwd = sandbox();
      const first = await start({ cwd, prompt: '记住数字 7421。只回复一个字：好' });
      await first.recorder.result();
      const agentSessionId = (first.recorder.events[0] as { agentSessionId: string }).agentSessionId;
      await first.session.stop();
      live = live.filter((s) => s !== first.session);
      expect(first.recorder.events.at(-1)).toMatchObject({ type: 'exited', exitCode: 0 });

      const resumed = await start({ cwd, resumeId: agentSessionId });
      // resumed without a prompt: the id and the record are the ones it was resumed with
      expect(resumed.recorder.events[0]).toMatchObject({
        type: 'started',
        agentSessionId,
        transcriptPath: expectedTranscript(cwd, agentSessionId),
      });
      await resumed.session.send('我让你记住的数字是多少？只回复数字。');
      expect(finalText(await resumed.recorder.result())).toContain('7421');
    },
    TIMEOUT,
  );

  /** Ends a claude that waits on a request, the way it ends when its dispatcher goes away. */
  async function endWaiting(session: AgentSession, recorder: Recorder, how: Ending) {
    if (how === 'stop') await session.stop();
    else process.kill(recorder.pid!, 'SIGKILL');
    const exited = await recorder.waitFor((e): e is Extract<DriverEvent, { type: 'exited' }> => e.type === 'exited');
    live = live.filter((s) => s !== session);
    return exited;
  }

  /**
   * Resumes without a prompt and checks that claude does nothing until it is sent something (F2):
   * no system/init, no turn. The user's SessionStart hook still runs and its messages come out.
   */
  async function resumeSilently(cwd: string, agentSessionId: string, planMode: boolean) {
    const resumed = await start({ cwd, resumeId: agentSessionId, planMode });
    await resumed.recorder.started();
    await Bun.sleep(5000);
    const said = resumed.recorder.events.map(describeEvent);
    expect(said.filter((name) => !name.startsWith('message:system/hook_') && name !== 'message:system/commands_changed')).toEqual(['started']);
    return resumed;
  }

  /** What claude's own record holds after the call that never got an answer: results of that call, then user texts. */
  function afterInterruptedCall(transcript: string, toolUseId: string) {
    const entries = readTranscript(transcript);
    const blocks = (entry: Record<string, any>) =>
      Array.isArray(entry.message?.content) ? (entry.message.content as Record<string, any>[]) : [];
    const call = entries.findIndex((entry) => blocks(entry).some((b) => b.type === 'tool_use' && b.id === toolUseId));
    // A claude that was killed outright may not have written the call down at all.
    if (call === -1) return ['(the call is not in the record)'];
    return entries.slice(call + 1).flatMap((entry) => {
      if (entry.type === 'assistant') {
        return blocks(entry).map((b) =>
          b.type === 'text' ? `assistant: ${b.text}` : `assistant: ${b.type} ${b.name ?? ''}`,
        );
      }
      if (entry.type !== 'user') return [];
      if (typeof entry.message?.content === 'string') return [`user: ${entry.message.content}`];
      return blocks(entry)
        .filter((b) => b.type === 'tool_result')
        .map(
          (b) =>
            `tool_result${b.is_error ? ' (error)' : ''}: ${typeof b.content === 'string' ? b.content : JSON.stringify(b.content)}`,
        );
    });
  }

  const FILE_QUESTION = [
    '先用 AskUserQuestion 工具问我一个问题：「新文件叫什么名字？」两个选项：alpha.txt 和 beta.txt。',
    '拿到回答后，用 Write 工具在当前目录创建我选的那个文件，内容写 ok，然后用一句话告诉我创建了哪个文件。不要创建另一个文件。',
  ].join('\n');

  const QUESTION_CASES: { name: string; how: Ending; comment?: string; content: string }[] = [
    { name: 'claude 被正常结束，只回答各题', how: 'stop', content: 'ok' },
    {
      name: 'claude 被强制结束，写了整体想法',
      how: 'kill',
      comment: '  文件内容不要写 ok，改成写 hello。\n其他照旧。\n\t',
      content: 'hello',
    },
  ];
  for (const { name, how, comment, content } of QUESTION_CASES)
    it(
      `提问被结束后恢复，回答作为消息发过去：claude 照答案继续，不再问一遍（${name}）`,
      async () => {
        const cwd = sandbox();
        const first = await start({ cwd, prompt: FILE_QUESTION });
        const started = await first.recorder.started();
        const request = await first.recorder.request();
        expect(request.name).toBe('AskUserQuestion');
        const questions = request.input.questions as AskedQuestion[];
        expect(questions).toHaveLength(1);
        const beta = questions[0]!.options.find((o) => /beta/i.test(o.label))!.label;

        // The dispatcher goes away while claude waits: the question is never answered.
        const exited = await endWaiting(first.session, first.recorder, how);
        expect(existsSync(join(cwd, 'alpha.txt')) || existsSync(join(cwd, 'beta.txt'))).toBe(false);

        const resumed = await resumeSilently(cwd, started.agentSessionId, false);
        const message = answersText(questions, { 0: [beta] }, comment, true);
        const mark = resumed.recorder.events.length;
        const sentAt = Date.now();
        await resumed.session.send(message);
        const result = await resumed.recorder.result(mark);

        expect(result).toMatchObject({ subtype: 'success', is_error: false });
        const after = resumed.recorder.events.slice(mark);
        note({
          case: 'F5 question',
          how,
          exitCode: exited.exitCode,
          signal: exited.signal,
          message,
          tools: toolUses(after).map((u) => u.name),
          askedAgain: after.some((e) => e.type === 'request'),
          finalText: finalText(result),
          msSendToResult: Date.now() - sentAt,
          recordAfterTheCall: afterInterruptedCall(started.transcriptPath!, request.toolUseId!),
        });
        // claude did what the answer says, and did not ask again
        expect(after.filter((e) => e.type === 'request')).toEqual([]);
        expect(toolUses(after).map((u) => u.name)).not.toContain('AskUserQuestion');
        expect(existsSync(join(cwd, 'alpha.txt'))).toBe(false);
        expect(readFileSync(join(cwd, 'beta.txt'), 'utf8')).toContain(content);
        // the message reached claude word for word, as a user message of the same session
        const entries = readTranscript(started.transcriptPath!);
        expect(entries.filter((entry) => entry.type === 'user' && entry.message?.content === message)).toHaveLength(1);
      },
      TIMEOUT,
    );

  const PLAN_CASES: { name: string; how: Ending }[] = [
    { name: 'claude 被正常结束', how: 'stop' },
    { name: 'claude 被强制结束', how: 'kill' },
  ];
  for (const { name, how } of PLAN_CASES)
    it(
      `plan 被结束后恢复，批注作为消息发过去：claude 修改 plan 文件，再次请求退出 plan mode，仍在 plan mode（${name}）`,
      async () => {
        const cwd = sandbox();
        const original = readFileSync(join(cwd, 'add.js'), 'utf8');
        const first = await start({
          cwd,
          planMode: true,
          prompt: '给 add.js 增加一个 subtract 函数。计划要简短，用列表写步骤。',
        });
        const started = await first.recorder.started();
        expect(first.recorder.events.some(e => e.type === 'message' && e.message.permissionMode === 'plan')).toBe(true);
        const request = await first.recorder.request();
        expect(request.name).toBe('ExitPlanMode');
        const firstPath = String(request.input.planFilePath);
        const firstPlan = String(request.input.plan);
        planFiles.push(firstPath);

        // The dispatcher goes away while claude waits for the review of its plan.
        const exited = await endWaiting(first.session, first.recorder, how);
        expect(readFileSync(firstPath, 'utf8')).toBe(firstPlan);

        // A planning session is resumed in plan mode, as the Server does.
        const resumed = await resumeSilently(cwd, started.agentSessionId, true);
        const message = revisionText('  整体可以。\n改完直接再提交 plan，不用问我。\n', annotate(firstPlan), true);
        const mark = resumed.recorder.events.length;
        const sentAt = Date.now();
        await resumed.session.send(message);
        const second = await resumed.recorder.request(mark);

        expect(second.name).toBe('ExitPlanMode');
        const between = resumed.recorder.events.slice(mark, resumed.recorder.events.indexOf(second));
        const secondPath = String(second.input.planFilePath);
        planFiles.push(secondPath);
        const edits = toolUses(between).filter((u) => u.input.file_path === secondPath);
        const init = between.find(isMessage('system', 'init'));
        note({
          case: 'F5 plan',
          how,
          exitCode: exited.exitCode,
          signal: exited.signal,
          message,
          samePlanFile: secondPath === firstPath,
          editsOfPlanFile: edits.map((u) => u.name),
          otherTools: toolUses(between)
            .filter((u) => u.input.file_path !== secondPath)
            .map((u) => u.name),
          reflectsAnnotation: String(second.input.plan).includes('验证方式'),
          permissionMode: (init?.message as { permissionMode?: string } | undefined)?.permissionMode,
          msSendToSecondRequest: resumed.recorder.timeOf(second) - sentAt,
          recordAfterTheCall: afterInterruptedCall(started.transcriptPath!, request.toolUseId!).slice(0, 4),
          firstPlan,
          secondPlan: second.input.plan,
        });
        // the turn of the message is still in plan mode, and it led straight to the new request
        expect((init?.message as { permissionMode?: string }).permissionMode).toBe('plan');
        expect(between.filter(isMessage('result'))).toEqual([]);
        // claude revised the plan file itself and asks with the revised plan; the code is untouched
        expect(edits.length).toBeGreaterThan(0);
        expect(second.input.plan).toBe(readFileSync(secondPath, 'utf8'));
        expect(second.input.plan).not.toBe(firstPlan);
        expect(readFileSync(join(cwd, 'add.js'), 'utf8')).toBe(original);
        // the message reached claude word for word, as a user message sent in plan mode
        const sent = readTranscript(started.transcriptPath!).filter(
          (entry) => entry.type === 'user' && entry.message?.content === message,
        );
        expect(sent).toHaveLength(1);
        expect(sent[0]!.permissionMode).toBe('plan');
      },
      TIMEOUT,
    );

  it(
    '未登录时 claude 不退出，以一条出错的 result 结束回合；停止后退出码为 1',
    async () => {
      const cwd = sandbox();
      const configDir = mkdtempSync(join(tmpdir(), 'vibench-noauth-'));
      sandboxes.push(configDir);
      process.env.CLAUDE_CONFIG_DIR = configDir;
      const { session, recorder } = await start({ cwd, prompt: 'hi' }).finally(
        () => delete process.env.CLAUDE_CONFIG_DIR,
      );
      const result = await recorder.result();
      // The server tells a failed turn by is_error alone and can take the error text only from the
      // `result` field: the subtype still says 'success', and nothing reaches stderr (A7 in
      // kb/docs/claude-code-behavior.md).
      expect(result.is_error).toBe(true);
      expect(result.subtype).toBe('success');
      expect(finalText(result)).toMatch(/log/i);
      await Bun.sleep(2000);
      expect(recorder.events.some((e) => e.type === 'exited')).toBe(false);
      await session.stop();
      live = [];
      const exited = recorder.events.at(-1) as Extract<DriverEvent, { type: 'exited' }>;
      expect(exited).toMatchObject({ type: 'exited', exitCode: 1, error: { message: expect.any(String) } });
      // the driver leaves detail out when claude wrote nothing to stderr
      expect(exited.error?.detail).toBeUndefined();
    },
    TIMEOUT,
  );
});

describe.skipIf(!REAL)('后台任务的停止和输出', () => {
  type Task = { task_id: string; task_type: string; description: string; parent_task_id?: string; ambient?: boolean };
  type TasksChanged = MessageEvent & { message: { tasks: Task[] } };
  const tasksChanged = (e: DriverEvent): e is TasksChanged => isMessage('system', 'background_tasks_changed')(e);
  const emptied = (e: DriverEvent): e is TasksChanged => tasksChanged(e) && e.message.tasks.length === 0;
  const taskEvent = (subtype: string, taskId: string) => (e: DriverEvent): e is MessageEvent =>
    isMessage('system', subtype)(e) && e.message.task_id === taskId;
  /** The parent_tool_use_id of a message: null on the main thread, the Agent call's id inside a subagent. */
  const parentOf = (e: DriverEvent) => (e.type === 'message' ? ((e.message as { parent_tool_use_id?: string | null }).parent_tool_use_id ?? null) : null);
  /** How long to watch after a stop for claude to wake up: D4 has the next turn's first message about 2 s after the notification. */
  const QUIET_MS = 25_000;

  /** One line per event, with the task ids and which thread a message came from. */
  function label(e: DriverEvent): string {
    if (e.type !== 'message') return e.type;
    const m = e.message as Record<string, any>;
    if (m.type === 'system' && typeof m.task_id === 'string') return `system/${m.subtype}:${m.task_id}:${m.status ?? m.patch?.status ?? m.task_type ?? ''}`;
    if (tasksChanged(e)) return `system/background_tasks_changed:[${e.message.tasks.map((t) => t.task_id).join(',')}]`;
    if (m.type === 'assistant' || m.type === 'user') {
      const content = Array.isArray(m.message?.content) ? (m.message.content as { type: string; name?: string }[]) : [];
      return `${m.type}(${parentOf(e) === null ? 'main' : 'sub'}):${content.map((b) => b.name ?? b.type).join(',')}`;
    }
    return describeEvent(e);
  }

  /** Distinct model responses (assistant message ids) among events, per thread. */
  function responses(events: DriverEvent[]) {
    const ids = { main: new Set<string>(), sub: new Set<string>() };
    for (const e of events.filter(isMessage('assistant'))) ids[parentOf(e) === null ? 'main' : 'sub'].add(String((e.message as any).message?.id));
    return { main: ids.main.size, sub: ids.sub.size };
  }

  /** Keeps the case's events, with their times, in the log directory for kb/docs/claude-code-behavior.md, also when it fails. */
  function keep(name: string, recorder: Recorder) {
    raw.push({ case: name, recorder });
  }

  /** The tasks in the last task list at or before position `at`. */
  function tasksAt(recorder: Recorder, at: number): Task[] {
    return recorder.events.slice(0, at + 1).filter(tasksChanged).at(-1)?.message.tasks ?? [];
  }

  /**
   * What follows session.stopTask: the task's task_updated (killed), its task_notification (stopped), a
   * task list without it. Returns the positions in `after`.
   * Not toMatchObject with expect.any() on these messages: Bun writes the matcher back into the object.
   */
  function stopped(after: DriverEvent[], taskId: string) {
    const killed = after.findIndex(taskEvent('task_updated', taskId));
    const notified = after.findIndex(taskEvent('task_notification', taskId));
    const empty = after.findIndex(emptied);
    expect((after[killed] as MessageEvent).message.patch).toMatchObject({ status: 'killed' });
    expect((after[notified] as MessageEvent).message.status).toBe('stopped');
    expect(killed).toBeLessThan(notified);
    expect(notified).toBeLessThan(empty);
    return { notified, empty };
  }

  /** stopped(), then claude starts a main turn by itself (system/init ... result), as it does for a task that completes (D4). */
  function stoppedThenMainTurn(after: DriverEvent[], taskId: string) {
    const { notified, empty } = stopped(after, taskId);
    const init = after.findLastIndex(isMessage('system', 'init'));
    const result = after.findLastIndex(isMessage('result'));
    expect(init).toBeGreaterThan(empty);
    expect(result).toBeGreaterThan(init);
    expect((after[result] as MessageEvent).message).toMatchObject({ subtype: 'success', is_error: false });
    return { notified, empty, init, result };
  }

  it(
    'D5 停主线程的后台命令：task_notification 为 stopped、任务列表变空，claude 不开新回合；不存在的 task id 静默成功',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({
        cwd,
        prompt:
          '用 Bash 工具在后台运行命令 `sleep 600`（把 run_in_background 设为 true）。启动后不要等待它，立刻结束这一回合，只回复：已启动。之后收到关于它的任何通知，只回复：收到。',
      });
      keep('D5 bash', recorder);
      const firstResult = await recorder.result();
      expect(firstResult.subtype).toBe('success');
      const [bash, ...others] = tasksAt(recorder, recorder.events.length - 1);
      expect(others).toEqual([]);
      expect(bash?.task_type).toBe('local_bash');
      expect(typeof bash?.task_id).toBe('string');
      // a command of the main thread: no owner
      const started = recorder.events.find(taskEvent('task_started', bash!.task_id))!.message as Record<string, any>;
      expect(started.owned_by_subagent ?? false).toBe(false);
      expect(started.parent_task_id).toBeUndefined();
      expect(bash!.parent_task_id).toBeUndefined();

      // ids the session never had: one shaped like a bash task id, one not
      const missing: Record<string, string> = {};
      const beforeMissing = recorder.events.length;
      for (const id of ['bzzzzzzzz', 'no-such-task']) {
        missing[id] = await session.stopTask(id).then(() => 'resolved', (error: Error) => `rejected: ${error.message}`);
      }
      await Bun.sleep(2_000);
      const afterMissing = recorder.events.slice(beforeMissing);
      expect(missing).toEqual({ bzzzzzzzz: 'resolved', 'no-such-task': 'resolved' });
      expect(afterMissing.map(label)).toEqual([]);

      const mark = recorder.events.length;
      const stoppedAt = Date.now();
      await session.stopTask(bash!.task_id);
      const resolvedAt = Date.now();
      const notification = await recorder.waitFor(taskEvent('task_notification', bash!.task_id), mark, 30_000);
      await Bun.sleep(QUIET_MS);
      const after = recorder.events.slice(mark);
      stopped(after, bash!.task_id);
      // nothing else: no turn, no model call
      expect(after.map(label)).toEqual([
        `system/task_updated:${bash!.task_id}:killed`,
        `system/task_notification:${bash!.task_id}:stopped`,
        'system/background_tasks_changed:[]',
      ]);
      note({
        case: 'D5 bash',
        started,
        missing,
        order: after.map(label),
        notification: notification.message,
        msStopToResolved: resolvedAt - stoppedAt,
        msStopToNotification: recorder.timeOf(notification) - stoppedAt,
      });
    },
    TIMEOUT,
  );

  it(
    'D5 停后台子 agent：task_notification 为 stopped、任务列表变空，主线程随后自己开一个回合',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({
        cwd,
        prompt: [
          '用 Agent 工具启动一个后台子 agent（run_in_background 设为 true，subagent_type 用 general-purpose），交给它的任务原文是：',
          '「用 Bash 工具在前台运行命令 `sleep 600`（timeout 设为 600000，不要放到后台），结束后只回复：完成。」',
          '启动后不要等待它，立刻结束这一回合，只回复：已启动。之后收到关于它的任何通知，只回复：收到。',
        ].join('\n'),
      });
      keep('D5 agent', recorder);
      const firstResult = await recorder.result();
      expect(firstResult.subtype).toBe('success');
      const agentTask = tasksAt(recorder, recorder.events.length - 1).find((t) => t.task_type === 'local_agent');
      expect(agentTask).toBeDefined();
      // wait until the subagent runs its sleep
      await recorder.waitFor(
        (e): e is MessageEvent => isMessage('assistant')(e) && parentOf(e) !== null && toolUses([e]).some((u) => u.name === 'Bash'),
        0,
        90_000,
      );
      await Bun.sleep(2_000);

      const mark = recorder.events.length;
      const stoppedAt = Date.now();
      await session.stopTask(agentTask!.task_id);
      const resolvedAt = Date.now();
      const notification = await recorder.waitFor(taskEvent('task_notification', agentTask!.task_id), mark, 30_000);
      await Bun.sleep(QUIET_MS);
      const after = recorder.events.slice(mark);
      const at = stoppedThenMainTurn(after, agentTask!.task_id);
      // the subagent is not woken: no message of its own after the stop besides the interruption claude records for it
      expect(after.filter((e) => isMessage('assistant')(e) && parentOf(e) !== null)).toEqual([]);
      expect(tasksAt(recorder, recorder.events.length - 1)).toEqual([]);
      note({
        case: 'D5 agent',
        order: after.map(label),
        notification: notification.message,
        msStopToResolved: resolvedAt - stoppedAt,
        msStopToNotification: recorder.timeOf(notification) - stoppedAt,
        msStopToResult: recorder.timeOf(after[at.result]!) - stoppedAt,
        responsesAfterStop: responses(after),
      });
    },
    TIMEOUT,
  );

  it(
    'D8 后台命令的输出文件：路径在 Bash 的结果里（字段和文字），启动时就建好、有输出才变长；子 agent 起的只在文字里，子 agent 自己的是链接',
    async () => {
      const cwd = sandbox();
      const { recorder } = await start({
        cwd,
        prompt: [
          '按顺序做三件事，每件一次工具调用，不要等待任何一件：',
          '1. 用 Bash 工具在后台运行（run_in_background 设为 true）：while true; do echo tick; sleep 1; done',
          '2. 用 Bash 工具在后台运行（run_in_background 设为 true）：tail -f /dev/null',
          '3. 用 Agent 工具启动一个后台子 agent（run_in_background 设为 true，subagent_type 用 general-purpose），交给它的任务原文是：',
          '「用 Bash 工具在后台运行命令 `sleep 3600`（把 run_in_background 设为 true）。启动后不要等待、不要查看、不要停止它，立刻结束，只回复：子任务已启动。」',
          '然后立刻结束这一回合，只回复：已启动。之后收到任何通知，只回复：收到。不要停止任何后台任务，也不要查看它们的输出。',
        ].join('\n'),
      });
      keep('D8', recorder);
      expect((await recorder.result()).subtype).toBe('success');
      /** The start of the task whose command has the word in it, its list entry, and the result of its call. */
      const taskOf = async (word: string) => {
        const call = await recorder.waitFor(
          (e): e is MessageEvent => isMessage('assistant')(e) && toolUses([e]).some((u) => u.name === 'Bash' && String((u.input as any).command).includes(word)),
          0,
          90_000,
        );
        const id = ((call.message as any).message.content as any[]).find((b) => b.type === 'tool_use').id;
        const result = await recorder.waitFor(
          (e): e is MessageEvent => isMessage('user')(e) && JSON.stringify((e.message as any).message.content).includes(`"tool_use_id":"${id}"`),
        );
        const started = await recorder.waitFor(
          (e): e is MessageEvent => isMessage('system', 'task_started')(e) && e.message.tool_use_id === id,
        );
        const text = String(((result.message as any).message.content as any[])[0].content);
        const taskId = String(started.message.task_id);
        const path = /^Command .*\bID: ([\w-]+)\)?\. Output is being written to: (\/.*?\/\1\.output)(?=[.\s]|$)/m.exec(text);
        expect(path?.[1]).toBe(taskId);
        return { taskId, path: path![2]!, told: (result.message as any).tool_use_result };
      };
      const [printing, silent, below] = [await taskOf('echo tick'), await taskOf('tail -f'), await taskOf('sleep 3600')];
      for (const task of [printing, silent])
        expect(task.told).toMatchObject({ backgroundTaskId: task.taskId, backgroundOutputPath: task.path });
      expect(below.told).toBeUndefined();
      const size = (path: string) => {
        expect(lstatSync(path).isFile()).toBe(true);
        return lstatSync(path).size;
      };
      const before = size(printing.path);
      await Bun.sleep(3_000);
      expect(size(printing.path)).toBeGreaterThan(before);
      expect([size(silent.path), size(below.path)]).toEqual([0, 0]);
      // The sub agent's own is its whole record, not an output.
      const agent = recorder.events.filter(tasksChanged).flatMap((e) => e.message.tasks).find((t) => t.task_type === 'local_agent')!;
      expect(lstatSync(join(dirname(printing.path), `${agent.task_id}.output`)).isSymbolicLink()).toBe(true);
      note({ case: 'D8', printing, silent, below, agent });
    },
    TIMEOUT,
  );

  it(
    'D6 孤儿命令：后台子 agent 留下的后台命令，task_started 带 owned_by_subagent、tool_use_id 和 parent_task_id，发出它的消息的 parent_tool_use_id 是那次 Agent 调用；D5 停掉它，主人子 agent 先被唤醒，主线程再开一个回合',
    async () => {
      const cwd = sandbox();
      const { session, recorder } = await start({
        cwd,
        prompt: [
          '用 Agent 工具启动一个后台子 agent（run_in_background 设为 true，subagent_type 用 general-purpose），交给它的任务原文是：',
          '「用 Bash 工具在后台运行命令 `sleep 3600`（把 run_in_background 设为 true）。启动后不要等待、不要查看、不要停止它，立刻结束，只回复：子任务已启动。」',
          '启动子 agent 后不要等待它，立刻结束这一回合，只回复：已启动。',
          '之后收到任何通知，只回复：收到。不要停止任何后台任务，也不要查看它们的输出。',
        ].join('\n'),
      });
      keep('D5 orphan', recorder);
      const firstResult = await recorder.result();
      expect(firstResult.subtype).toBe('success');
      const agentCall = recorder.events
        .filter(isMessage('assistant'))
        .flatMap((e) => ((e.message as any).message.content as any[]).filter((b) => b.type === 'tool_use' && b.name === 'Agent'))[0];
      expect(agentCall).toBeDefined();
      const agentStarted = await recorder.waitFor(
        (e): e is MessageEvent => isMessage('system', 'task_started')(e) && e.message.tool_use_id === agentCall.id,
      );
      const agentTaskId = String(agentStarted.message.task_id);
      // the subagent ends; claude starts the next main turn by itself (D4)
      const agentDone = await recorder.waitFor(taskEvent('task_notification', agentTaskId), 0, 180_000);
      expect(agentDone.message.status).toBe('completed');
      const secondResult = await recorder.result(recorder.events.indexOf(agentDone));
      expect(secondResult.subtype).toBe('success');
      await Bun.sleep(2_000);

      // the command the subagent left behind is still running: the orphan
      const [orphan, ...others] = tasksAt(recorder, recorder.events.length - 1);
      expect(others).toEqual([]);
      expect(orphan?.task_type).toBe('local_bash');
      expect(orphan?.parent_task_id).toBe(agentTaskId);
      const orphanStarted = recorder.events.find(taskEvent('task_started', orphan!.task_id))!.message as Record<string, any>;
      expect(orphanStarted.owned_by_subagent).toBe(true);
      expect(orphanStarted.parent_task_id).toBe(agentTaskId);
      expect(typeof orphanStarted.tool_use_id).toBe('string');
      // the message that made the call is the subagent's: its parent_tool_use_id is the Agent call
      const caller = recorder.events.find(
        (e) => isMessage('assistant')(e) && ((e.message as any).message.content as any[]).some((b) => b.type === 'tool_use' && b.id === orphanStarted.tool_use_id),
      );
      expect(caller).toBeDefined();
      expect(parentOf(caller!)).toBe(agentCall.id);
      expect(agentStarted.message.tool_use_id).toBe(agentCall.id);

      const mark = recorder.events.length;
      const stoppedAt = Date.now();
      await session.stopTask(orphan!.task_id);
      const resolvedAt = Date.now();
      const notification = await recorder.waitFor(taskEvent('task_notification', orphan!.task_id), mark, 30_000);
      await Bun.sleep(QUIET_MS);
      const after = recorder.events.slice(mark);
      const at = stoppedThenMainTurn(after, orphan!.task_id);
      // The owner is woken first: the same task id is started again (same Agent call, a new run_id), the
      // subagent answers once and completes. Only then the main turn. What it was woken with is no longer
      // in this message: 2.1.321 had the stop as its prompt, 2.1.354 has no prompt.
      const resumed = after.findIndex((e, i) => i > at.empty && taskEvent('task_started', agentTaskId)(e));
      const resumedTask = (after[resumed] as MessageEvent).message as Record<string, any>;
      expect(resumedTask.tool_use_id).toBe(agentCall.id);
      expect(resumedTask.run_id).not.toBe(agentStarted.message.run_id);
      const ownerReply = after.findIndex((e, i) => i > resumed && isMessage('assistant')(e) && parentOf(e) === agentCall.id);
      const ownerDone = after.findIndex((e, i) => i > ownerReply && taskEvent('task_notification', agentTaskId)(e));
      expect(ownerReply).toBeGreaterThan(resumed);
      expect((after[ownerDone] as MessageEvent).message.status).toBe('completed');
      expect(at.init).toBeGreaterThan(ownerDone);
      expect(tasksAt(recorder, recorder.events.length - 1)).toEqual([]);
      note({
        case: 'D5 orphan',
        agentStarted: agentStarted.message,
        orphanStarted,
        resumedTask,
        order: after.map(label),
        notification: notification.message,
        msStopToResolved: resolvedAt - stoppedAt,
        msStopToNotification: recorder.timeOf(notification) - stoppedAt,
        msStopToOwnerDone: recorder.timeOf(after[ownerDone]!) - stoppedAt,
        msStopToResult: recorder.timeOf(after[at.result]!) - stoppedAt,
        responsesAfterStop: responses(after),
      });
    },
    360_000,
  );
});

describe.skipIf(!REAL)('Claude input receipt', () => {
  it('R1 idle input is accepted before the first assistant message within five seconds', async () => {
    const { session, recorder } = await start({ cwd: sandbox(), effort: 'high' });
    const sentAt = Date.now();
    await session.send('先仔细想清楚 1 到 200 之间所有回文素数，不调用工具，再只回复个数。');
    const acceptedAt = Date.now();
    const first = await recorder.waitFor(isMessage('assistant'));
    note({ case: 'R1', acceptanceMs: acceptedAt - sentAt, firstAssistantMs: recorder.timeOf(first) - sentAt });
    expect(acceptedAt - sentAt).toBeLessThan(5_000);
    expect(acceptedAt).toBeLessThan(recorder.timeOf(first));
    expect((await recorder.result()).subtype).toBe('success');
  }, TIMEOUT);

  it('R2 input during a long tool is accepted within five seconds and later consumed', async () => {
    const { session, recorder } = await start({ cwd: sandbox() });
    await session.send('现在用 Bash 在前台执行 sleep 40; echo done（timeout 设为 60000，不要后台运行），等结束后简短回答。');
    await recorder.waitFor((e): e is MessageEvent => isMessage('assistant')(e) && toolUses([e]).some(t => t.name === 'Bash' && String(t.input.command).includes('sleep 40')));
    const after = recorder.events.length;
    const sentAt = Date.now();
    await session.send('工具结束后只回复：收到追加');
    const acceptedAt = Date.now();
    expect(acceptedAt - sentAt).toBeLessThan(5_000);
    const result = await recorder.result(after);
    note({ case: 'R2', acceptanceMs: acceptedAt - sentAt, resultMs: Date.now() - sentAt, finalText: finalText(result) });
    expect(result.subtype).toBe('success');
    expect(finalText(result)).toContain('收到追加');
  }, TIMEOUT);
});
