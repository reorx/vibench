// mise exec -- bun scripts/pi-surface.ts [--negative] [--record=<dir>] [--pi=<path>]
// Whether the installed Pi still does what the driver relies on (kb/notes/2026-12-25-pi-rpc-behavior.md): run it after
// every update of Pi. The real Pi, through PiDriver, against a stub model and a stub server of tools on this machine,
// each check in temporary directories of its own: nothing is paid for, nothing of the user's Pi is read or written.
//
// --negative: only the first check, by a Pi that loses the arguments which keep the user's things out. It must fail.
// --record: writes the recordings that packages/sessions/test/pi.test.ts plays (pi-record.ts), and checks nothing.
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@vibench/protocol';
import { sessionVariable, SESSION_VARIABLE, writeExtension } from '../src/agents/pi/extension.ts';
import { PiDriver } from '../src/agents/pi/driver.ts';
import type { AgentSession, DriverEvent, OpenOptions } from '../src/agents/interface.ts';
import { CommandError } from '../src/errors.ts';
import { createLogger } from '../src/log.ts';
import { lines } from '../test/support/fake-pi.ts';
import { stubModel, stubPlace, stubTools, textOf, type ModelRequest } from '../test/support/pi-stubs.ts';
import { record } from './pi-record.ts';

const argument = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const pi = argument('pi') ?? Bun.which('pi');
if (!pi) throw new Error('pi is not on PATH');
// Whatever this shell is signed in to: the stub is the only provider Pi may find.
for (const name of Object.keys(process.env)) if (/KEY|TOKEN|SECRET/i.test(name)) delete process.env[name];
const log = createLogger('error');

const PROMPT = 'You are the Coordinator. Only this.';
const TOKEN = 'VIBENCH_STUB_TOKEN';
const LIMIT_MS = 20_000;

async function until<T>(probe: () => T | undefined | false, what: string): Promise<T> {
  for (const deadline = Date.now() + LIMIT_MS; Date.now() < deadline; await Bun.sleep(5)) {
    const value = probe();
    if (value) return value;
  }
  throw new Error(`nothing came for ${LIMIT_MS / 1000} s: ${what}`);
}

const cleanups: (() => unknown)[] = [];

/** A stub model, a stub server of tools and directories for one check. */
function bench({ path = pi!, tools: answers, settings }: BenchOptions = {}) {
  const token = crypto.randomUUID();
  const model = stubModel();
  const tools = stubTools(token, answers);
  const at = stubPlace(model.url, settings);
  const driver = new PiDriver(() => path, log, { stateDir: at.state });
  cleanups.push(() => (model.stop(), tools.stop(), at.remove()));
  const optionsOf = (more: Partial<OpenOptions> = {}): OpenOptions => ({
    permissions: 'full',
    cwd: at.cwd,
    planMode: false,
    model: 'stub/big/one:free',
    effort: 'high',
    mcpServers: [{ name: 'coordinator', url: tools.url, bearerTokenEnv: TOKEN }],
    ...more,
    env: { ...at.env, [TOKEN]: token, ...more.env },
  });
  const open = async (more: Partial<OpenOptions> = {}, resume?: string) => {
    const events: DriverEvent[] = [];
    const listener = (event: DriverEvent) => void events.push(event);
    const session = await (resume
      ? driver.resume({ agent: 'pi', agentSessionId: resume }, optionsOf(more), listener)
      : driver.create(optionsOf(more), listener));
    cleanups.unshift(() => session.stop());
    return new Opened(session, events);
  };
  return { model, tools, at, driver, optionsOf, open };
}
interface BenchOptions {
  path?: string;
  tools?: Record<string, string>;
  settings?: Record<string, unknown>;
}

class Opened {
  constructor(
    readonly session: AgentSession,
    readonly events: DriverEvent[],
  ) {}

  get started() {
    return this.events.find((event) => event.type === 'started')!;
  }
  get ended(): JsonObject[] {
    return this.events
      .flatMap((event) => (event.type === 'message' ? [event.message] : []))
      .filter(({ type }) => type === 'vibench/turnEnded');
  }
  /** Sends it and gives the end of its turn. */
  async turn(text: string): Promise<JsonObject> {
    const before = this.ended.length;
    await this.session.send(text, [], crypto.randomUUID());
    return until(() => this.ended[before], `the end of the turn of ${text}`);
  }
}

/** What a request to the model says of the session it is from. */
const seenBy = ({ messages, tools = [] }: ModelRequest) => ({
  system: messages
    .filter(({ role }) => role === 'system')
    .map(({ content }) => textOf(content))
    .join('\n'),
  tools: tools.map((tool) => tool.function.name).sort(),
});

// ---- 1 and 2: what gets into a session

const skill = (name: string, word: string) => `---\nname: ${name}\ndescription: ${word}\n---\n${word}\n`;
const extension = (tool: string, word: string) =>
  `export default (pi) => pi.registerTool({ name: '${tool}', label: '${tool}', description: '${word}', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [] }) });`;

/** Everything a user can have set up for Pi, each with a word of its own to be found by. */
function plant({ at }: ReturnType<typeof bench>) {
  const theirs = stubTools(null, { USER_SERVER: '' });
  cleanups.push(theirs.stop);
  const files: [string, unknown][] = [
    [join(at.agent, 'AGENTS.md'), 'USER_RULES'],
    [join(at.cwd, 'AGENTS.md'), 'PROJECT_RULES'],
    [join(at.agent, 'skills/kept/SKILL.md'), skill('kept', 'USER_SKILL')],
    [join(at.home, '.agents/skills/shared/SKILL.md'), skill('shared', 'SHARED_SKILL')],
    [join(at.home, '.agents/skills/herdr/SKILL.md'), skill('herdr', 'HERDR_SKILL')],
    [join(at.home, '.agents/skills/herdr-coordinator/SKILL.md'), skill('herdr-coordinator', 'HERDR_SKILL')],
    [join(at.agent, 'APPEND_SYSTEM.md'), 'USER_APPEND'],
    [join(at.agent, 'extensions/theirs.ts'), extension('user_tool', 'USER_EXTENSION')],
    [join(at.cwd, '.pi/extensions/theirs.ts'), extension('project_tool', 'PROJECT_EXTENSION')],
    [join(at.agent, 'mcp.json'), { mcpServers: { theirs: { url: theirs.url, exposure: 'direct' } } }],
  ];
  for (const [path, content] of files) at.write(path, content);
  const words = [
    'USER_RULES',
    'PROJECT_RULES',
    'USER_SKILL',
    'SHARED_SKILL',
    'HERDR_SKILL',
    'USER_APPEND',
    'USER_EXTENSION',
    'PROJECT_EXTENSION',
    'USER_SERVER',
  ];
  return {
    /** The words a request has in it. */
    foundIn: (request: ModelRequest) => words.filter((word) => JSON.stringify(request).includes(word)),
    serverAsked: theirs.asked,
  };
}

const OURS = ['mcp__coordinator__long', 'mcp__coordinator__read_status'];

async function isolated(path?: string) {
  const b = bench({ path });
  const theirs = plant(b);
  const alone = { systemPrompt: PROMPT, mcpStrict: true } as const;
  const kinds = [
    { options: { ...alone, builtinTools: 'none', loadSettings: false }, tools: OURS, found: [] },
    {
      options: { ...alone, builtinTools: 'read_bash', loadSettings: true },
      tools: ['bash', ...OURS, 'read'],
      found: ['USER_RULES', 'PROJECT_RULES', 'USER_SKILL', 'SHARED_SKILL'],
    },
  ] as const;
  for (const { options, tools, found } of kinds) {
    const first = await b.open(options);
    await first.turn('Hello');
    const request = b.model.requests.at(-1)!;
    const seen = seenBy(request);
    assert.deepEqual(seen.tools, tools);
    assert.deepEqual(theirs.foundIn(request), found);
    // After our prompt come only the model and the directory, which Pi adds to every prompt.
    assert.ok(seen.system.startsWith(PROMPT), seen.system.slice(0, 200));
    if (!found.length)
      assert.match(seen.system.slice(PROMPT.length), /^\s*<model>[^<]*<\/model>\s*<cwd>[^<]*<\/cwd>\s*$/);
    await first.session.stop();
    const again = await b.open(options, first.started.agentSessionId);
    await again.turn('Hello again');
    assert.deepEqual(seenBy(b.model.requests.at(-1)!), seen);
    const entries = readFileSync(first.started.transcriptPath!, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const markers = entries.filter((entry) => entry.type === 'custom' && entry.customType === 'vibench-first-request');
    assert.equal(markers.length, 1);
    assert.ok(Number.isFinite(Date.parse(markers[0].timestamp)));
    assert.ok(entries.indexOf(markers[0]) < entries.findIndex((entry) => entry.message?.role === 'assistant'));
  }
  assert.deepEqual(theirs.serverAsked, []);
}

async function worker() {
  const b = bench();
  const theirs = plant(b);
  const words = 'Words of ours: <a> & "b".';
  const session = await b.open({ systemAppend: words });
  await session.turn('Hello');
  const request = b.model.requests.at(-1)!;
  const { system, tools } = seenBy(request);
  const found = theirs.foundIn(request);
  assert.deepEqual(
    found.filter((word) => word !== 'USER_SERVER'),
    ['USER_RULES', 'PROJECT_RULES', 'USER_SKILL', 'SHARED_SKILL', 'USER_APPEND', 'USER_EXTENSION', 'PROJECT_EXTENSION'],
  );
  assert.ok(system.includes(`<vibench>\n${words}\n</vibench>`), 'our section of the prompt');
  for (const tool of ['read', 'bash', 'edit', 'write', 'user_tool', ...OURS]) assert.ok(tools.includes(tool), tool);
  assert.ok(theirs.serverAsked.length, "the user's own server of tools is connected");
}

// ---- 3: our tools

async function ourTools() {
  const long = `begin ${'0123456789'.repeat(6000)} end`;
  const b = bench({ tools: { read_status: long } });
  const session = await b.open({ systemPrompt: PROMPT, mcpStrict: true, builtinTools: 'none', loadSettings: false });
  assert.equal((await session.turn('@call mcp__coordinator__read_status {}')).outcome, 'completed');
  assert.equal(b.model.requests.length, 2);
  assert.equal(textOf(b.model.requests[1]!.messages.at(-1)!.content), long);
  const turn = session.turn('@call mcp__coordinator__long {}');
  await until(() => b.tools.asked.includes('long'), 'the call of the tool that does not answer');
  await session.session.interrupt();
  assert.equal((await turn).outcome, 'interrupted');
  await Promise.race([
    b.tools.dropped,
    Bun.sleep(2000).then(() => assert.fail('the call goes on after the interrupt')),
  ]);
}

// ---- 4: which input is in which run, and what the lines look like

/** Pi without our driver: every line it writes. */
class Raw {
  readonly lines: JsonObject[] = [];
  private readonly process;
  private seq = 0;

  constructor({ at, optionsOf }: ReturnType<typeof bench>) {
    const options = optionsOf();
    const args = ['--mode', 'rpc', '-e', writeExtension(at.state), '--model', options.model!, '--thinking', 'high'];
    this.process = Bun.spawn([pi!, ...args], {
      cwd: at.cwd,
      env: { ...process.env, ...options.env, [SESSION_VARIABLE]: sessionVariable(options) },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
    });
    void this.read();
  }
  private async read() {
    const decoder = new TextDecoder();
    let rest = '';
    for await (const chunk of this.process.stdout) {
      const got = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = got.pop()!;
      for (const line of got) if (line) this.lines.push(JSON.parse(line) as JsonObject);
    }
  }
  write(command: JsonObject): string {
    const id = `c${++this.seq}`;
    this.process.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
    this.process.stdin.flush();
    return id;
  }
  /** The first line like it, from the given one on. */
  until(like: JsonObject, from = 0): Promise<JsonObject> {
    const same = (line: JsonObject) => Object.entries(like).every(([key, value]) => line[key] === value);
    return until(() => this.lines.slice(from).find(same), JSON.stringify(like));
  }
  answer = (id: string) => this.until({ type: 'response', id });
  at = (line: JsonObject) => this.lines.indexOf(line);
  /** Its own stdin closed, which ends it. */
  async close() {
    await this.process.stdin.end();
    await this.process.exited;
  }
}

const THEIRS_AT_WORK = `export default (pi) => {
  pi.registerCommand('note', { description: 'n', handler: async () => {} });
  pi.registerCommand('ask', { description: 'a', handler: async (_, ctx) => void (await ctx.ui.select('Pick one', ['a', 'b'])) });
};`;

async function runs() {
  // So little is kept that there is always something to compact, and Pi tries again at once.
  const b = bench({ settings: { compaction: { keepRecentTokens: 10 }, retry: { baseDelayMs: 50 } } });
  b.at.write(join(b.at.agent, 'extensions/theirs.ts'), THEIRS_AT_WORK);
  const raw = new Raw(b);
  cleanups.unshift(() => raw.close());
  const prompt = (message: string) => raw.write({ type: 'prompt', message, streamingBehavior: 'steer' });
  const dispositionOf = async (id: string) => ((await raw.answer(id)).data as JsonObject | undefined)?.disposition;
  const settledAfter = async (from: number) => raw.until({ type: 'agent_settled' }, from);

  const state = await raw.answer(raw.write({ type: 'get_state' }));
  const report = await raw.until({ type: 'extension_ui_request', statusKey: 'vibench' });
  assert.ok(raw.at(report) < raw.at(state), 'the report comes before the first answer');
  const models = await raw.answer(raw.write({ type: 'get_available_models' }));

  // Nothing to compact yet.
  let from = raw.lines.length;
  const refused = await raw.answer(raw.write({ type: 'compact' }));
  assert.equal(refused.success, false);
  const failedEnd = await raw.until({ type: 'compaction_end' }, from);
  assert.equal(failedEnd.errorMessage, `Compaction failed: ${String(refused.error)}`);
  assert.ok(raw.at(failedEnd) < raw.at(refused), 'the end of a compaction comes before the answer to the command');

  // One that starts a run, one that is queued into it: the run ends once, after both.
  from = raw.lines.length;
  const first = prompt('@slow 40 20');
  const start = await raw.until({ type: 'agent_start' }, from);
  const second = prompt('Hello');
  assert.equal(await dispositionOf(first), 'started');
  assert.equal(await dispositionOf(second), 'queued');
  const queue = await raw.until({ type: 'queue_update' }, from);
  assert.deepEqual(queue.steering, ['Hello']);
  assert.ok(raw.at(queue) < raw.at(await raw.answer(second)), 'the queue is told before the answer');
  const settled = await settledAfter(from);
  assert.equal(settled.aborted, false);
  assert.deepEqual(repliesOf(raw.lines.slice(from)).length, 2);
  await Bun.sleep(200);
  assert.equal(raw.lines.slice(from).filter(({ type }) => type === 'agent_settled').length, 1);

  // Commands of extensions: no run, and a dialog waits until it is cancelled.
  from = raw.lines.length;
  assert.equal(await dispositionOf(prompt('/note')), 'handled');
  const asking = prompt('/ask');
  const dialog = await raw.until({ type: 'extension_ui_request', method: 'select' }, from);
  raw.write({ type: 'extension_ui_response', id: dialog.id, cancelled: true });
  assert.equal(await dispositionOf(asking), 'handled');
  assert.ok(!raw.lines.slice(from).some(({ type }) => type === 'agent_start'));

  // An interrupt: what waits comes back, and the run is over before the abort is answered.
  from = raw.lines.length;
  prompt('@slow 400 20');
  await raw.until({ type: 'agent_start' }, from);
  await dispositionOf(prompt('Waits'));
  const cleared = await raw.answer(raw.write({ type: 'clear_queue' }));
  assert.deepEqual((cleared.data as JsonObject).steering, ['Waits']);
  const aborted = await raw.answer(raw.write({ type: 'abort' }));
  const stopped = await settledAfter(from);
  assert.equal(stopped.aborted, true);
  assert.ok(raw.at(stopped) < raw.at(aborted), 'the run is settled before the abort is answered');

  // A tool, and a request to the model that Pi makes again: still one run.
  from = raw.lines.length;
  prompt('@call bash {"command":"exit 3"} @then @fail 429');
  await settledAfter(from);
  const tool = await raw.until({ type: 'tool_execution_end' }, from);
  assert.equal(tool.isError, true);
  const retry = await raw.until({ type: 'auto_retry_start' }, from);
  assert.match(String(retry.errorMessage), /^429\b/);
  assert.equal(repliesOf(raw.lines.slice(from)).at(-1)!.stopReason, 'stop');

  // Compactions: of Pi's own at the end of a run, before it settles; and one asked for.
  from = raw.lines.length;
  prompt('@tokens 190000');
  const over = await settledAfter(from);
  const own = await raw.until({ type: 'compaction_start' }, from);
  const ownEnd = await raw.until({ type: 'compaction_end' }, from);
  assert.deepEqual([own.reason, ownEnd.reason, ownEnd.aborted], ['threshold', 'threshold', false]);
  assert.ok(raw.at(ownEnd) < raw.at(over), 'a run settles after its compaction');
  prompt('Something to compact again');
  await settledAfter(raw.lines.length);
  from = raw.lines.length;
  const compacted = await raw.answer(raw.write({ type: 'compact' }));
  const asked = await raw.until({ type: 'compaction_start' }, from);
  const askedEnd = await raw.until({ type: 'compaction_end' }, from);
  assert.deepEqual([asked.reason, askedEnd.reason, compacted.success], ['manual', 'manual', true]);
  assert.ok(raw.at(askedEnd) < raw.at(compacted), 'a compaction ends before the command is answered');
  const { tokensBefore, estimatedTokensAfter } = askedEnd.result as JsonObject;
  assert.deepEqual([typeof tokensBefore, typeof estimatedTokensAfter], ['number', 'number']);

  // The stand-in of the tests writes the same lines.
  const answered = await raw.answer(first);
  const real: [string, JsonObject, JsonObject][] = [
    ['report', report, lines.report({ failed: [], tools: [], known: true, authenticated: true })],
    ['dialog', dialog, lines.dialog('select')],
    ['answer', answered, lines.answer('c1', 'prompt', { disposition: 'started' })],
    ['refusal', refused, lines.refusal('c1', 'compact', 'words')],
    ['state', state.data as JsonObject, lines.state('id', '/file')],
    ['models', (models.data as { models: JsonObject[] }).models[0]!, lines.state('id', '/file').model],
    ['agentStart', start, lines.agentStart()],
    ['settled', settled, lines.settled(false)],
    ['queue', queue, lines.queue(['a'])],
    ['cleared', cleared.data as JsonObject, { steering: ['a'], followUp: [] }],
    ['assistant', replyLines(raw.lines).at(-1)!, lines.assistant('text')],
    ['failure', replyLines(raw.lines).find(isFailure)!, lines.assistant('', 'error', 'words')],
    ['toolEnd', tool, lines.toolEnd('call', 'bash', 'text', { isError: true })],
    ['retryStart', retry, lines.retryStart('429: words')],
    ['compactionStart', own, lines.compactionStart('threshold')],
    ['compactionEnd', askedEnd, lines.compactionEnd('manual', { aborted: false, result: RESULT })],
    ['compactionFailed', failedEnd, lines.compactionEnd('manual', { aborted: false, errorMessage: 'words' })],
  ];
  for (const [name, line, ours] of real) assertSame(name, line, ours);
  assertSame('report itself', JSON.parse(String(report.statusText)) as JsonObject, {
    failed: [],
    tools: ['a'],
    known: true,
    authenticated: true,
  });
}

const RESULT = { summary: 's', tokensBefore: 2, estimatedTokensAfter: 1 };
const replyLines = (all: JsonObject[]) =>
  all.filter(({ type, message }) => type === 'message_end' && (message as JsonObject).role === 'assistant');
const repliesOf = (all: JsonObject[]) => replyLines(all).map(({ message }) => message as JsonObject);
const isFailure = ({ message }: JsonObject) => (message as JsonObject).stopReason === 'error';

/** Every field the stand-in writes is there in the real line, of the same kind. The real one may have more. */
function assertSame(where: string, real: unknown, ours: unknown): void {
  const kindOf = (value: unknown) => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);
  assert.equal(kindOf(real), kindOf(ours), `${where}: the stand-in has another kind`);
  if (Array.isArray(real) && Array.isArray(ours)) {
    if (real.length && ours.length) assertSame(`${where}[0]`, real[0], ours[0]);
  } else if (kindOf(ours) === 'object')
    for (const [key, value] of Object.entries(ours as JsonObject))
      if (value !== undefined) assertSame(`${where}.${key}`, (real as JsonObject)[key], value);
}

// ---- 5: what does not open

async function failures() {
  const b = bench();
  const dead = { name: 'coordinator', url: 'http://127.0.0.1:1/mcp', bearerTokenEnv: TOKEN };
  const cases: [string, Partial<OpenOptions>, string?][] = [
    ['agent_disconnected', { model: 'nobody/big' }],
    ['model_unavailable', { model: 'stub/unknown' }],
    ['model_unavailable', { model: 'stub/plai', effort: undefined }],
    ['effort_unsupported', { model: 'stub/plain', effort: 'high' }],
    ['effort_unsupported', { effort: 'max' }],
    ['mcp_not_connected', { mcpServers: [dead] }],
    ['agent_not_authenticated', { model: 'anthropic/claude-haiku-5-5', effort: undefined }],
    ['invalid_command', {}, crypto.randomUUID()],
    // Its launcher finds no node.
    ['agent_not_found', { env: { PATH: '/usr/bin:/bin' } }],
  ];
  const codes = await Promise.all(
    cases.map(([, options, resume]) =>
      b.open(options, resume).then(
        () => 'it opened',
        (error: unknown) => (error instanceof CommandError ? error.code : String(error)),
      ),
    ),
  );
  assert.deepEqual(
    codes,
    cases.map(([code]) => code),
  );
  const gone = bench({ path: join(b.at.root, 'not-there') });
  await assert.rejects(gone.open(), { code: 'agent_not_found' });
  assert.equal(b.model.requests.length, 0, 'a model was asked');
}

// ---- 6: coming back

async function killed() {
  const b = bench();
  const first = await b.open({ effort: 'medium' });
  await first.turn('Remember PINEAPPLE');
  const spawned = first.events.find((event) => event.type === 'spawned')!;
  // The group of the process this check has just started.
  process.kill(-spawned.pid, 'SIGKILL');
  await until(() => first.events.some(({ type }) => type === 'exited'), 'the end of the killed process');
  const again = await b.open({ model: undefined, effort: undefined }, first.started.agentSessionId);
  const { model, effort, transcriptPath } = again.started;
  assert.deepEqual([model, effort], ['stub/big/one:free', 'medium']);
  assert.equal(transcriptPath, first.started.transcriptPath);
  await again.turn('And now');
  const { messages, reasoning_effort } = b.model.requests.at(-1)!;
  assert.equal(reasoning_effort, 'medium');
  assert.ok(textOf(messages.find(({ role }) => role === 'user')!.content).includes('PINEAPPLE'));
}

// ----

/** A Pi that is started without the arguments that keep the user's things out. */
function unguarded(): string {
  const { root, remove } = stubPlace('');
  cleanups.push(remove);
  const path = join(root, 'pi');
  writeFileSync(
    path,
    `#!/bin/sh
n=$#
while [ $n -gt 0 ]; do
  arg=$1; shift; n=$((n - 1))
  case "$arg" in
    --no-*) ;;
    --tools | --system-prompt | --append-system-prompt) shift; n=$((n - 1)) ;;
    *) set -- "$@" "$arg" ;;
  esac
done
exec '${pi}' "$@"
`,
  );
  chmodSync(path, 0o755);
  return path;
}

const CHECKS: [string, () => Promise<void>][] = [
  ['1 isolated sessions have our prompt and our tools only, after a resume as well', () => isolated()],
  ["2 a Worker has all of the user's, our section, and not the hidden skills", worker],
  ['3 our tools work in the first turn, uncut, and an interrupt drops the call', ourTools],
  ['4 dispositions, the end of runs, interrupts, compactions, retries; the stand-in writes the same lines', runs],
  ['5 every failure to open has its code, before anything is sent', failures],
  ['6 a killed session comes back with its history, model and effort', killed],
];

async function check([name, run]: (typeof CHECKS)[number]): Promise<boolean> {
  const began = performance.now();
  const error = await run().then(
    () => undefined,
    (error: unknown) => error as Error,
  );
  const took = `${((performance.now() - began) / 1000).toFixed(1)} s`;
  console.log(error ? `FAILED ${name} (${took})\n${error.stack}` : `ok ${name} (${took})`);
  return !error;
}

const recordings = argument('record');
let passed: boolean;
try {
  console.log(`${pi} ${Bun.spawnSync([pi, '--version']).stdout.toString().trim()}`);
  if (recordings) {
    await record(pi, recordings);
    passed = true;
  } else if (process.argv.includes('--negative')) {
    passed = await check(['1 without the arguments that isolate', () => isolated(unguarded())]);
  } else passed = (await Promise.all(CHECKS.map(check))).every(Boolean);
} finally {
  for (const cleanup of cleanups) await cleanup();
}
process.exit(passed ? 0 : 1);
