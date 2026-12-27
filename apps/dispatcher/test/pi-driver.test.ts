// The Pi driver (kb/plans/2026-12-25-pi-support/device-session.md) against a stand-in that runs as a real process and
// writes the lines the real one was seen to write. Which input belongs to which turn is pi-turns.property.test.ts.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PiDriver } from '../src/agents/pi/driver.ts';
import { changeIn } from '../src/agents/pi/updates.ts';
import type { AgentSession, DriverEvent, OpenOptions } from '../src/agents/interface.ts';
import { createLogger } from '../src/log.ts';
import { processRecorder, readAgentProcesses } from '../src/orphans.ts';
import { framesOf, lines, piProgram, startedOf, type FakePiScript, type Step } from './support/fake-pi.ts';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-pi-')));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cwd = join(dir, 'project');
const state = join(dir, 'state');
mkdirSync(cwd);

const logged: string[] = [];
const log = createLogger('debug', (line) => logged.push(line));
const running: AgentSession[] = [];
beforeEach(() => void logged.splice(0));
afterEach(async () => {
  for (const session of running.splice(0)) await session.stop();
});

const TOKEN = 'example-token-of-the-session';
const worker: OpenOptions = {
  sessionId: 'as_0123456789abcdef',
  permissions: 'full',
  cwd,
  planMode: false,
  model: 'stub/opus-5-5',
  effort: 'high',
  systemAppend: 'Words for a worker.',
  mcpServers: [{ name: 'board', url: 'http://127.0.0.1:1/mcp', bearerTokenEnv: 'VIBENCH_BOARD' }],
  env: { VIBENCH_BOARD: TOKEN },
};
const alone: OpenOptions = {
  ...worker,
  systemAppend: undefined,
  systemPrompt: 'You coordinate.\u2028Nothing else.',
  mcpStrict: true,
  builtinTools: 'none',
  loadSettings: false,
};
const project: OpenOptions = { ...alone, builtinTools: 'read_bash', loadSettings: true };

function driverOf(script: FakePiScript = {}, more: { proxy?: string; exitGraceMs?: number } = {}): PiDriver {
  const path = piProgram(dir, script);
  return new PiDriver(() => path, log, { stateDir: state, record: processRecorder(state, log), ...more });
}

async function open(
  script: FakePiScript = {},
  options: OpenOptions = worker,
  { resume, driver = driverOf(script) }: { resume?: string; driver?: PiDriver } = {},
) {
  const events: DriverEvent[] = [];
  const listener = (event: DriverEvent) => void events.push(event);
  const session = resume
    ? await driver.resume({ agent: 'pi', agentSessionId: resume }, options, listener)
    : await driver.create(options, listener);
  running.push(session);
  return { session, events };
}

/** The code an open fails with, its message, and what was reported on the way. */
async function failure(script: FakePiScript, options: OpenOptions = worker, resume?: string) {
  const events: DriverEvent[] = [];
  const listener = (event: DriverEvent) => void events.push(event);
  const driver = driverOf(script);
  const opening = resume
    ? driver.resume({ agent: 'pi', agentSessionId: resume }, options, listener)
    : driver.create(options, listener);
  const error = await opening.then(
    () => undefined,
    (reason) => reason,
  );
  return { code: error?.code, message: String(error?.message), types: events.map(({ type }) => type) };
}

const steps = (...list: Step[]) => JSON.stringify(list);
const messages = (events: DriverEvent[]) =>
  events.flatMap((event) => (event.type === 'message' ? [event.message] : []));
const ended = (events: DriverEvent[]) => messages(events).filter(({ type }) => type === 'vibench/turnEnded');
const prompts = () => framesOf(dir).filter(({ type }) => type === 'prompt');

async function until(what: () => boolean): Promise<void> {
  const limit = Date.now() + 5000;
  while (!what()) {
    if (Date.now() > limit) throw new Error('it did not come to pass');
    await Bun.sleep(5);
  }
}

describe('how it is started', () => {
  const extension = join(state, 'pi', 'vibench.ts');
  const common = ['--mode', 'rpc', '-e', extension, '--model', 'stub/opus-5-5', '--thinking', 'high'];
  const promptFile = join(state, 'pi', 'prompts', 'as_0123456789abcdef.md');

  it('a worker gets the Pi of the user with our tools', async () => {
    await open();
    expect(startedOf(dir)[0]).toMatchObject({ args: [...common, '--name', 'vibench-89abcdef', '--approve'], cwd });
    expect(readFileSync(extension, 'utf8')).toContain('export default async function vibench');
  });

  it('a session of only our tools loads nothing of the user', async () => {
    await open({}, alone);
    const [started] = startedOf(dir);
    expect(started!.args).toEqual([
      ...common,
      ...['--name', 'vibench-89abcdef'],
      ...[
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-themes',
        '--no-context-files',
        '--no-approve',
      ],
      ...['--tools', 'mcp__board__*', '--system-prompt', promptFile, '--append-system-prompt', ''],
    ]);
    expect(started!.prompt).toEqual({ text: alone.systemPrompt!, mode: 0o600 });
    expect(existsSync(promptFile)).toBe(false);
  });

  it('one that may read the project, resumed', async () => {
    await open({}, project, { resume: 'ses-7' });
    expect(JSON.parse(startedOf(dir)[0]!.env.VIBENCH_PI_SESSION!).resumed).toBe(true);
    expect(startedOf(dir)[0]!.args).toEqual([
      ...common,
      ...['--session', 'ses-7', '--no-extensions', '--no-prompt-templates', '--no-themes', '--approve'],
      ...['--tools', 'read,bash,mcp__board__*', '--system-prompt', promptFile, '--append-system-prompt', ''],
    ]);
  });

  it('says what the session is to have in one variable, and only names the credentials there', async () => {
    await open();
    const { env, args } = startedOf(dir)[0]!;
    expect(JSON.parse(env.VIBENCH_PI_SESSION!)).toEqual({
      resumed: false,
      model: 'stub/opus-5-5',
      servers: worker.mcpServers,
      callTimeoutMs: 60_000,
      words: 'Words for a worker.',
      hiddenSkills: ['herdr', 'herdr-coordinator'],
    });
    expect(env.VIBENCH_BOARD).toBe(TOKEN);
    const written = readdirSync(state, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'));
    for (const text of [args.join(' '), env.VIBENCH_PI_SESSION, ...logged, ...written])
      expect(text).not.toContain(TOKEN);
  });

  it('goes without the proxy of the dispatcher, or with the one set for Pi', async () => {
    const before = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = 'http://127.0.0.1:9';
    try {
      await open();
      const { env } = startedOf(dir)[0]!;
      expect(Object.keys(env).filter((name) => /proxy/i.test(name))).toEqual([]);
      const proxy = 'http://127.0.0.1:7890';
      await open({}, worker, { driver: driverOf({}, { proxy }) });
      expect(startedOf(dir)[0]!.env).toMatchObject({
        HTTP_PROXY: proxy,
        HTTPS_PROXY: proxy,
        NO_PROXY: 'localhost,127.0.0.1,::1',
      });
    } finally {
      if (before === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = before;
    }
  });

  it.each([
    ['read permissions', { ...worker, permissions: 'read' }],
    ['a command line of its own', { ...worker, cli: '/bin/vibench' }],
    ['plan mode', { ...worker, planMode: true }],
    ['a system prompt alone', { ...worker, systemPrompt: 'x' }],
    ['strict servers alone', { ...worker, mcpStrict: true }],
    ['no builtin tools alone', { ...worker, builtinTools: 'none' }],
    ['no settings alone', { ...worker, loadSettings: false }],
    ['only our tools, with the settings', { ...alone, loadSettings: true }],
    ['the project, without the settings', { ...project, loadSettings: false }],
  ] as [string, OpenOptions][])('refuses %s, before anything is started', async (_name, options) => {
    expect(await failure({}, options)).toMatchObject({ code: 'capability_unavailable', types: [] });
    expect(startedOf(dir)).toEqual([]);
  });

  it('removes the prompts a dispatcher left that was killed', () => {
    mkdirSync(join(state, 'pi', 'prompts'), { recursive: true });
    writeFileSync(promptFile, 'left');
    driverOf();
    expect(existsSync(promptFile)).toBe(false);
  });
});

describe('opening', () => {
  it('reports spawned, then started, then what Pi said before that', async () => {
    const { events, session } = await open({
      early: [{ type: 'agent_start' }, { type: 'agent_settled', aborted: false }],
    });
    expect(events.map((event) => (event.type === 'message' ? event.message.type : event.type))).toEqual([
      'spawned',
      'started',
      'vibench/turnStarted',
      'vibench/turnEnded',
    ]);
    expect(events[1]).toEqual({
      type: 'started',
      agentSessionId: 'ses-1',
      cwd,
      model: 'stub/opus-5-5',
      effort: 'high',
      transcriptPath: '/sessions/ses-1.jsonl',
    });
    const { pid } = events[0] as { pid: number };
    expect(readAgentProcesses(state).groups.map(({ record }) => record.pid)).toContain(pid);
    await session.stop();
    expect(events.at(-1)).toEqual({ type: 'exited', exitCode: 0, signal: null });
  });

  it('a model that does not think has no effort', async () => {
    const model = { provider: 'stub', id: 'opus-5-5', reasoning: false };
    const { events } = await open({ state: { model, thinkingLevel: 'off' } }, { ...worker, effort: undefined });
    expect(events[1]).not.toHaveProperty('effort');
  });

  const cases: [string, FakePiScript, string, string][] = [
    ['not signed in', { report: { authenticated: false, known: false } }, 'agent_not_authenticated', 'stub/opus-5-5'],
    [
      'a server that cannot be reached',
      { report: { failed: [{ name: 'board', error: 'HTTP 401' }] } },
      'mcp_not_connected',
      'board (HTTP 401)',
    ],
    ['a model Pi does not know', { report: { known: false } }, 'model_unavailable', 'stub/opus-5-5'],
    [
      'another model',
      { state: { model: { provider: 'stub', id: 'plain-1' } } },
      'model_unavailable',
      'stub/plain-1 instead of stub/opus-5-5',
    ],
    ['another effort', { state: { thinkingLevel: 'low' } }, 'effort_unsupported', 'high'],
    ['no report', { report: null }, 'agent_protocol_error', 'Pi 1.10.0'],
    ['tools that are not there', { report: { tools: ['read'] } }, 'agent_protocol_error', 'the tools of board'],
    ['no session file', { state: { sessionFile: null } }, 'agent_protocol_error', 'missing sessionFile'],
    ['no level', { state: { thinkingLevel: null } }, 'agent_protocol_error', 'missing thinkingLevel'],
    [
      'a provider it does not know',
      { startExit: { code: 1, stderr: 'Unknown provider "stubb"\n' } },
      'agent_disconnected',
      'Unknown provider "stubb"',
    ],
    [
      'no node',
      { startExit: { code: 127, stderr: 'env: node: No such file or directory\n' } },
      'agent_not_found',
      'node',
    ],
  ];
  it.each(cases)('fails for %s, with nothing sent', async (_name, script, code, words) => {
    const failed = await failure(script);
    expect([failed.code, failed.types]).toEqual([code, ['spawned', 'exited']]);
    expect(failed.message).toContain(words);
    expect(prompts()).toEqual([]);
  });

  it('fails to resume a session that is not there, or another one', async () => {
    const gone = { startExit: { code: 1, stderr: "No session found matching 'ses-9'\n" } };
    expect(await failure(gone, worker, 'ses-9')).toMatchObject({ code: 'invalid_command' });
    expect((await failure(gone, worker, 'ses-9')).message).toContain("No session found matching 'ses-9'");
    expect(await failure({ state: { sessionId: 'ses-8' } }, worker, 'ses-9')).toMatchObject({
      code: 'agent_protocol_error',
    });
  });

  it('fails without a Pi', async () => {
    const events: DriverEvent[] = [];
    for (const path of [undefined, join(dir, 'not-there')]) {
      const driver = new PiDriver(() => path, log, { stateDir: state });
      await expect(driver.create(worker, (event) => void events.push(event))).rejects.toMatchObject({
        code: 'agent_not_found',
      });
    }
    expect(events.map(({ type }) => type)).toEqual(['exited']);
  });

  it('a start that is given up ends the process and takes the prompt away', async () => {
    const events: DriverEvent[] = [];
    const controller = new AbortController();
    const opening = driverOf({ silent: true }).create(
      { ...alone, signal: controller.signal },
      (event) => void events.push(event),
    );
    await until(() => startedOf(dir).length > 0);
    controller.abort();
    await expect(opening).rejects.toMatchObject({ code: 'agent_timeout' });
    expect(events.map(({ type }) => type)).toEqual(['spawned', 'exited']);
    expect(readdirSync(join(state, 'pi', 'prompts'))).toEqual([]);
  });
});

describe('at work', () => {
  it('the second input is queued before the first has its answer: one turn', async () => {
    const { session, events } = await open();
    const first = steps({ compactFirst: true }, { say: 'done' });
    await session.send(first, [], 'in_1');
    await session.send('two', [], 'in_2');
    await until(() => ended(events).length === 1);
    expect(ended(events)).toMatchObject([{ inputIds: ['in_1', 'in_2'], outcome: 'completed' }]);
    expect(messages(events).map(({ type }) => type)).toEqual([
      'vibench/turnStarted',
      'compaction_start',
      'compaction_end',
      'vibench/inputsRecorded',
      'message_end',
      'vibench/inputsRecorded',
      'message_end',
      'vibench/turnEnded',
    ]);
  });

  it('what an interrupt left in the queue goes out again in the words of the user, with its pictures', async () => {
    const { session, events } = await open({ expand: { '/skill:review': '<skill>…</skill>' } });
    const picture = join(dir, 'p.png');
    writeFileSync(picture, 'png');
    await session.send(steps({ until: 'abort' }), [], 'in_1');
    await session.send('/skill:review', [{ path: picture, mime: 'image/png' }], 'in_2');
    await session.interrupt();
    await session.send('three', [], 'in_3');
    await until(() => ended(events).length >= 2 && ended(events).flatMap(({ inputIds }) => inputIds).length === 3);
    expect(ended(events)[0]).toMatchObject({ inputIds: ['in_1'], outcome: 'interrupted' });
    const images = [{ type: 'image', data: Buffer.from('png').toString('base64'), mimeType: 'image/png' }];
    expect(prompts().slice(1)).toMatchObject([
      { message: '/skill:review', images, streamingBehavior: 'steer' },
      { message: '/skill:review', images, streamingBehavior: 'steer' },
      { message: 'three' },
    ]);
  });

  it('a picture that is not there fails its input, and nothing goes out', async () => {
    const { session } = await open();
    const sending = session.send('look', [{ path: join(dir, 'none.png'), mime: 'image/png' }]);
    await expect(sending).rejects.toMatchObject({ code: 'path_not_found' });
    expect(prompts()).toEqual([]);
  });

  it('a compaction: refused with the words of Pi, or a turn that holds the inputs back and can be stopped', async () => {
    const refused = await open({ compact: 'refused' });
    await expect(refused.session.compact()).rejects.toThrow('Nothing to compact');
    expect(messages(refused.events)).toEqual([]);

    const { session, events } = await open({ compact: 'held' });
    await session.compact();
    const sending = session.send('after', [], 'in_1');
    await Bun.sleep(20);
    expect(prompts()).toEqual([]);
    await session.interrupt();
    await sending;
    await until(() => ended(events).length === 2);
    expect(ended(events)).toMatchObject([
      { inputIds: [], outcome: 'interrupted' },
      { inputIds: ['in_1'], outcome: 'completed' },
    ]);
  });

  it('cancels the dialogs of extensions, and logs no more than what kind they are', async () => {
    const { session, events } = await open();
    await session.send(steps({ dialog: 'select' }), [], 'in_1');
    await until(() => framesOf(dir).some(({ type }) => type === 'extension_ui_response'));
    expect(framesOf(dir).at(-1)).toEqual({ type: 'extension_ui_response', id: 'u1', cancelled: true });
    await until(() => ended(events).length === 1);
    expect(logged.join('\n')).toContain('select');
    expect(logged.join('\n')).not.toContain('Pick one');
  });

  it('a line separator inside a text ends no line', async () => {
    const { session, events } = await open();
    await session.send(steps({ say: 'one\u2028two\u2029three' }), [], 'in_1');
    await until(() => ended(events).length === 1);
    expect(JSON.stringify(messages(events))).toContain('one\u2028two\u2029three');
  });

  it('passes on what is read, without thoughts and pictures, long results cut', async () => {
    const { session, events } = await open();
    const long = 'x'.repeat(65_536);
    await session.send(
      steps(
        { line: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'a' } } },
        {
          line: {
            type: 'message_end',
            message: {
              role: 'assistant',
              provider: 'stub',
              model: 'opus-5-5',
              stopReason: 'toolUse',
              usage: { input: 10, totalTokens: 12, cost: { total: 1 } },
              content: [
                { type: 'thinking', thinking: 'hm', thinkingSignature: 's' },
                { type: 'text', text: 'I read.' },
                { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a.txt' } },
              ],
            },
          },
        },
        { line: { type: 'message_end', message: { role: 'user', content: 'not read' } } },
        { line: { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'read', args: {} } },
        {
          line: {
            type: 'tool_execution_end',
            toolCallId: 'c1',
            toolName: 'read',
            isError: false,
            durationMs: 5,
            result: {
              content: [
                { type: 'text', text: `${long}y` },
                { type: 'image', data: 'AAAA', mimeType: 'image/png' },
              ],
              structuredContent: { again: long },
            },
          },
        },
        {
          line: lines.toolEnd('c2', 'edit', 'Replaced', {
            details: { diff: '…', patch: '--- a\n+++ a\n@@ -1,3 +1,3 @@\n one\n--- two\n+2\n+2b\n three\n' },
          }),
        },
        { line: lines.retryStart('429: later') },
        { line: lines.compactionEnd('overflow', { aborted: false, result: { summary: 's', tokensBefore: 9 } }) },
      ),
    );
    await until(() => ended(events).length === 1);
    expect(messages(events).slice(1, -1)).toEqual([
      {
        type: 'message_end',
        contextWindow: 200_000,
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'I read.' },
            { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a.txt' } },
          ],
          provider: 'stub',
          model: 'opus-5-5',
          stopReason: 'toolUse',
          usage: { input: 10, totalTokens: 12 },
        },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'c1',
        toolName: 'read',
        isError: false,
        durationMs: 5,
        content: [
          { type: 'text', text: long },
          { type: 'image', mimeType: 'image/png' },
        ],
        truncated: true,
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'c2',
        toolName: 'edit',
        isError: false,
        durationMs: 5,
        content: [{ type: 'text', text: 'Replaced' }],
        changed: { path: 'a', added: 2, removed: 1 },
      },
      lines.retryStart('429: later'),
      { type: 'compaction_end', reason: 'overflow', willRetry: false, aborted: false, tokensBefore: 9 },
    ]);
  });

  it('a process that goes leaves its turn without an end', async () => {
    const { session, events } = await open();
    await session.send(steps({ say: 'so far' }, { exit: 3 }), [], 'in_1');
    await until(() => events.at(-1)?.type === 'exited');
    expect(events.at(-1)).toMatchObject({ type: 'exited', exitCode: 3 });
    expect(ended(events)).toEqual([]);
    await expect(session.send('more')).rejects.toMatchObject({ code: 'session_not_found' });
    await session.interrupt();
  });

  it('one that does not end when its stdin is closed is ended with its group', async () => {
    const { session, events } = await open({ stubborn: true }, worker, {
      driver: driverOf({ stubborn: true }, { exitGraceMs: 50 }),
    });
    await Promise.all([session.stop(), session.stop()]);
    expect(events.filter(({ type }) => type === 'exited')).toEqual([
      { type: 'exited', exitCode: null, signal: 'SIGTERM' },
    ]);
  });

  it('has nothing to answer and no task to stop', async () => {
    const { session } = await open();
    await expect(session.answer('r', {})).rejects.toMatchObject({ code: 'request_not_found' });
    await expect(session.stopTask('t')).rejects.toMatchObject({ code: 'capability_unavailable' });
  });
});

describe('what is on the device', () => {
  const signal = () => AbortSignal.timeout(20_000);
  const models = [
    {
      provider: 'stub',
      id: 'opus-5-5',
      name: 'Opus',
      reasoning: true,
      thinkingLevelMap: { minimal: null, xhigh: 'xhigh' },
    },
    { provider: 'stub', id: 'plain-1', name: 'Plain', reasoning: false },
    { provider: 'router', id: 'maker/some:free', reasoning: true, thinkingLevelMap: { high: null, off: null } },
  ];

  it('the version, the providers signed in and their models, from a Pi that loads nothing', async () => {
    expect(await driverOf({ models }).inspect(signal())).toEqual({
      agent: 'pi',
      installed: true,
      version: '1.10.0',
      account: { label: 'stub, router' },
      authenticated: true,
      models: [
        {
          id: 'stub/opus-5-5',
          displayName: 'Opus',
          isDefault: true,
          efforts: ['off', 'low', 'medium', 'high', 'xhigh'],
          defaultEffort: 'high',
        },
        { id: 'stub/plain-1', displayName: 'Plain', isDefault: false, efforts: [] },
        {
          id: 'router/maker/some:free',
          displayName: 'maker/some:free',
          isDefault: false,
          efforts: ['minimal', 'low', 'medium'],
          defaultEffort: 'medium',
        },
      ],
    });
    expect(
      startedOf(dir)
        .map(({ args }) => args)
        .sort(),
    ).toEqual([
      [
        '--mode',
        'rpc',
        '--no-session',
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-themes',
        '--no-context-files',
        '--no-approve',
      ],
      ['--version'],
      ['update', '--models'],
    ]);
  });

  it('is signed in to nothing when it has no model', async () => {
    const found = await driverOf({ models: [] }).inspect(signal());
    expect(found).toMatchObject({
      installed: true,
      account: null,
      authenticated: false,
      models: [],
      error: { code: 'agent_not_authenticated' },
    });
  });

  it('starts nothing when it is not installed', async () => {
    for (const path of [undefined, join(dir, 'not-there')]) {
      const driver = new PiDriver(() => path, log, { stateDir: state });
      expect(await driver.inspect(signal())).toMatchObject({ installed: false, error: { code: 'agent_not_found' } });
    }
  });
});

it('the lines a patch changes are those of its hunks, whatever they say', () => {
  expect(
    changeIn(
      '--- d/a b\n+++ d/a b\n@@ -1 +1,2 @@\n-one\n+++ one\n+two\n\\ No newline at end of file\n@@ -9 +10 @@\n--- x\n',
    ),
  ).toEqual({ path: 'd/a b', added: 2, removed: 2 });
  expect(changeIn('')).toEqual({ path: '', added: 0, removed: 0 });
});
