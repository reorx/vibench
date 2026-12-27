import { describe, expect, it } from '@vibench/test-kit';
import type { LocalCommandPayload } from '@vibench/sessions';
import { claude } from '@vibench/sessions/testing';
import midTurn from '../../sessions/test/fixtures/claude-mid-turn.json';
import { mcpServer } from '@vibench/sessions';
import { updateCoordinator } from '../src/store.ts';
import type { EntryRow } from '../src/schema.ts';
import { setAutoRetries } from '../src/store.ts';
import { isBuiltinCall, type RouterBuiltinCallContent } from '../src/types.ts';
import { RUNTIME, type Seam, seam, type WorldOptions } from './support/world.ts';

// S7 of kb/plans/coordinator/clocks-and-recovery.md: the Router's mode. coordinator-interactions.md
// 「改名和换模式」(setRouterMode, the three ways a Router session's mode is set) and「`in-project` 的 Router」
// (its start, its built-in tool calls recorded in the Thread at the three moments, attributed once, a turn of
// its own holding the next batch), and case 2's sentence on changing the mode (clocks-and-recovery.md).

const MINUTE = 60_000;
/** The session settles (free) settleMs after its turn. */
const SETTLE = 4_000;
const RESEND = 'Commands may already have run in an earlier attempt of this batch.';

async function opened(mode: 'isolated' | 'in-project', options: WorldOptions = {}) {
  const w = await seam(options);
  const id = w.create({ routerMode: mode });
  w.say(id, 'look at the readme');
  await w.settle();
  await w.started(id);
  return { w, id, first: w.current(id), input: w.inputs(id)[0]!.inputId };
}

/** The Router answered and is idle, its session free. */
async function idle(mode: 'isolated' | 'in-project') {
  const world = await opened(mode);
  await world.w.turn(world.id, { reply: 'hi' });
  await world.w.tick(SETTLE);
  expect(world.w.coordinator(world.id).routerState).toBe('idle');
  return world;
}

const builtins = (w: Seam, id: string) =>
  w.thread(id).filter((entry) => entry.kind === 'router.call' && isBuiltinCall(entry.content));

const content = (entry: EntryRow) => entry.content as unknown as RouterBuiltinCallContent;

/** Each built-in call as what it says and where it is credited. */
const credited = (w: Seam, id: string) =>
  builtins(w, id).map((entry) => ({
    tool: content(entry).tool,
    args: content(entry).args,
    turn: entry.turn,
    batch: entry.byBatch,
    attempt: entry.byAttempt,
  }));

const start = (w: Seam, sessionId: string) =>
  w.runner.of('start', sessionId)[0]!.payload as LocalCommandPayload<'session.start'>;

const switchRouter = (w: Seam, id: string) => w.coordinators.switchRouterSession(id, 'user-1').switched;

function usage(w: Seam, sessionId: string, used: number) {
  w.client.prepare('UPDATE as_sessions SET context_usage = ? WHERE id = ?').run(
    JSON.stringify({
      usedTokens: used,
      windowTokens: 1_000_000,
      model: 'claude-opus-5-5',
      at: new Date(w.clock.at - MINUTE).toISOString(),
      cacheTtlMinutes: 60,
    }),
    sessionId,
  );
}

async function sayAndSettle(w: Seam, id: string, text: string) {
  w.say(id, text);
  await w.settle();
}

describe('the start of an in-project Router', () => {
  it("opens in the coordinator's directory with read-only tools and Bash, the settings loaded, its own section of the prompt; never asks for the Router's directory", async () => {
    const { w, id, first } = await opened('in-project', { noRouterDir: true });
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['in-project']);
    const payload = start(w, first);
    expect(payload).toMatchObject({
      cwd: '/work/app',
      builtinTools: 'read_bash',
      loadSettings: true,
      interactive: false,
      mcpStrict: true,
      claudeRuntime: RUNTIME,
      claudeTools: { search: true },
      mcpServers: [{ name: 'coordinator', url: `http://127.0.0.1:4620/mcp/${id}/router` }],
    });
    expect(payload.ensureCwd).toBeFalsy();
    await expect(payload.systemPrompt).toMatchFileSnapshot('./messages/router-system-prompt-in-project.txt');
    const isolated = await opened('isolated');
    const isolatedPrompt = start(isolated.w, isolated.first).systemPrompt!;
    // The same whole prompt, one section more.
    const [sections, isolatedSections] = [payload.systemPrompt!, isolatedPrompt].map((text) => text.split('\n\n'));
    expect(sections!.filter((section) => isolatedSections!.includes(section))).toEqual(isolatedSections!);
    expect(sections).toHaveLength(isolatedSections!.length + 1);
    expect(w.coordinator(id).routerState).toBe('processing');
  });
});

describe('legacy rows and the mode of each Router session (the three ways)', () => {
  it('changes the setting only: the current session keeps its mode; a switch the user asks for takes the new one (10a case 2, second sentence)', async () => {
    const { w, id, first } = await idle('isolated');
    updateCoordinator(w.db, id, { routerMode: 'in-project' });
    expect(w.coordinator(id).routerMode).toBe('in-project');
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['isolated']);
    expect(w.runner.of('stop', first)).toEqual([]);
    expect(switchRouter(w, id)).toBe('next');
    await sayAndSettle(w, id, 'go on');
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['isolated', 'in-project']);
    expect(start(w, w.current(id))).toMatchObject({ cwd: '/work/app', builtinTools: 'read_bash', loadSettings: true });
    // And back.
    await w.started(id);
    await w.turn(id, { reply: 'ok' });
    await w.tick(SETTLE);
    updateCoordinator(w.db, id, { routerMode: 'isolated' });
    expect(switchRouter(w, id)).toBe('next');
    await sayAndSettle(w, id, 'and again');
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['isolated', 'in-project', 'isolated']);
    expect(start(w, w.current(id))).toMatchObject({
      cwd: `/vb/coordinators/${id}/router`,
      builtinTools: 'none',
      loadSettings: false,
      ensureCwd: true,
    });
  });

  it("a switch of the package's own (the tokens) keeps the replaced session's mode, not the new setting", async () => {
    const { w, id, first } = await idle('in-project');
    updateCoordinator(w.db, id, { routerMode: 'isolated' });
    usage(w, first, 300_001);
    await sayAndSettle(w, id, 'more');
    expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['in-project', 'in-project']);
    expect(start(w, w.current(id)).cwd).toBe('/work/app');
  });

  it('the first session takes the setting of that moment', async () => {
    const w = await seam();
    const id = w.create();
    updateCoordinator(w.db, id, { routerMode: 'in-project' });
    await sayAndSettle(w, id, 'hello');
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['in-project']);
  });

  it('applies read_project on the next automatic replacement for a configured Coordinator', async () => {
    const { w, id, first } = await idle('in-project');
    const result = await w.coordinators.callToolAsync({ coordinatorId: id, sessionId: first }, 'set_preference', {
      router: { read_project: false },
    });
    expect(result.ok).toBe(true);
    usage(w, first, 300_001);
    await sayAndSettle(w, id, 'more');
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['in-project', 'isolated']);
  });
});

describe('the built-in tool calls of an in-project Router in the Thread', () => {
  it('each one recorded with its tool, key arguments, time and item, before the turn’s end, credited to the attempt; the MCP ones not', async () => {
    const { w, id, first } = await opened('in-project');
    await w.turn(id, {
      tools: [
        { id: 't1', name: 'Read', input: { file_path: '/work/app/README.md', limit: 40 }, result: 'the readme' },
        {
          id: 't2',
          name: 'Grep',
          input: { pattern: 'TODO', path: 'src', output_mode: 'files_with_matches' },
          result: '',
        },
        { id: 't3', name: 'Bash', input: { command: 'git log -3', description: 'recent commits' }, result: 'abc' },
        { id: 't4', name: 'mcp__coordinator__read_status', input: {}, result: '{}' },
      ],
      reply: 'read it',
    });
    expect(credited(w, id)).toEqual([
      { tool: 'Read', args: { file_path: '/work/app/README.md' }, turn: 1, batch: 1, attempt: 1 },
      { tool: 'Grep', args: { pattern: 'TODO', path: 'src' }, turn: 1, batch: 1, attempt: 1 },
      { tool: 'Bash', args: { command: 'git log -3' }, turn: 1, batch: 1, attempt: 1 },
    ]);
    const [read] = builtins(w, id);
    expect(read).toMatchObject({ from: 'router', to: null, expects: null, sessionId: first, rejected: false });
    const item = w.sessions.item(first, content(read!).item)!;
    expect(item).toMatchObject({ kind: 'tool_call', name: 'Read' });
    expect(content(read!).at).toBe(item.createdAt);
    const kinds = w.thread(id).map((entry) => entry.kind);
    expect(kinds.lastIndexOf('router.call')).toBeLessThan(kinds.indexOf('router.turn_end'));
    expect(w.coordinator(id).routerState).toBe('idle');
  });

  it('a long argument is cut to the host’s limit', async () => {
    const w = await seam({ truncateLimit: 100 });
    const id = w.create({ routerMode: 'in-project' });
    await sayAndSettle(w, id, 'go');
    await w.started(id);
    const command = `echo ${'x'.repeat(500)}`;
    await w.turn(id, { tools: [{ id: 't1', name: 'Bash', input: { command }, result: '' }], reply: 'ok' });
    const args = content(builtins(w, id)[0]!).args;
    expect(Array.from(args.command!).length).toBeLessThan(200);
    expect(args.command!.startsWith('echo xxx')).toBe(true);
  });

  it('while the turn runs (onChange) they are there, not credited yet; its end credits them; none twice', async () => {
    const { w, id, first, input } = await opened('in-project');
    w.device.emitAll(first, [...claude.taken(input), claude.toolCall('t1', 'Read', { file_path: 'a.md' })]);
    await w.settle();
    expect(credited(w, id)).toEqual([
      { tool: 'Read', args: { file_path: 'a.md' }, turn: 1, batch: null, attempt: null },
    ]);
    w.device.emitAll(first, [claude.toolResult('t1', 'text'), claude.toolCall('t2', 'Bash', { command: 'ls' })]);
    await w.settle();
    expect(builtins(w, id)).toHaveLength(2);
    w.device.emitAll(first, [
      claude.toolResult('t2', ''),
      claude.text('done'),
      claude.result({ inputs: [input], reply: 'done' }),
    ]);
    await w.settle();
    expect(credited(w, id).map((c) => [c.tool, c.batch, c.attempt])).toEqual([
      ['Read', 1, 1],
      ['Bash', 1, 1],
    ]);
    // A change told late (another item of the session) reads nothing new.
    w.device.emit(first, claude.background(0));
    await w.settle();
    expect(builtins(w, id)).toHaveLength(2);
  });

  it('a change missed (its reading failed) is made up by the turn’s end', async () => {
    const { w, id, first, input } = await opened('in-project');
    w.breakWrites();
    w.device.emitAll(first, [...claude.taken(input), claude.toolCall('t1', 'Read', { file_path: 'a.md' })]);
    await w.settle();
    w.fixWrites();
    expect(builtins(w, id)).toEqual([]);
    w.device.emitAll(first, [
      claude.toolResult('t1', 'text'),
      claude.text('done'),
      claude.result({ inputs: [input], reply: 'done' }),
    ]);
    await w.settle();
    expect(credited(w, id)).toEqual([{ tool: 'Read', args: { file_path: 'a.md' }, turn: 1, batch: 1, attempt: 1 }]);
  });

  it('two turns’ ends coming together: each read only up to its own turn, each credited as its own (the second a turn of its own: none)', async () => {
    const { w, id, first, input } = await opened('in-project');
    w.hold();
    w.device.emitAll(
      first,
      claude.turn({
        inputs: [input],
        tools: [{ id: 't1', name: 'Read', input: { file_path: 'a.md' }, result: 'a' }],
        reply: 'one',
      }),
    );
    w.device.emitAll(
      first,
      claude.turn({ tools: [{ id: 't2', name: 'Read', input: { file_path: 'b.md' }, result: 'b' }], reply: 'two' }),
    );
    await w.settle();
    // The changes read no further than the turn after the last one handled.
    expect(credited(w, id).map((c) => c.args.file_path)).toEqual(['a.md']);
    await w.release();
    expect(credited(w, id)).toEqual([
      { tool: 'Read', args: { file_path: 'a.md' }, turn: 1, batch: 1, attempt: 1 },
      { tool: 'Read', args: { file_path: 'b.md' }, turn: 2, batch: null, attempt: null },
    ]);
    expect(w.routerSessions(id)[0]!.lastTurn).toBe(2);
  });

  it('a turn’s end reads the next turn’s calls stored so far, without waiting for its end', async () => {
    const { w, id, first, input } = await opened('in-project');
    w.hold();
    w.device.emitAll(first, claude.turn({ inputs: [input], reply: 'one' }));
    w.device.emitAll(first, [claude.toolCall('t2', 'Read', { file_path: 'b.md' })]);
    await w.settle();
    expect(builtins(w, id)).toEqual([]);
    await w.release();
    expect(credited(w, id)).toEqual([
      { tool: 'Read', args: { file_path: 'b.md' }, turn: 2, batch: null, attempt: null },
    ]);
  });

  it('the process lost with no end of its turn: the last calls are made up when the session ends, credited to the attempt', async () => {
    const { w, id, first, input } = await opened('in-project');
    // Every change's reading fails, and the end's handling too the first time: it comes again.
    w.breakWrites();
    w.device.emitAll(first, [...claude.taken(input), claude.toolCall('t1', 'Bash', { command: 'cat a' })]);
    w.device.crash();
    w.device.connect(w.sessions);
    await w.settle();
    w.fixWrites();
    expect(builtins(w, id)).toEqual([]);
    expect(w.attempts(id)[0]).toMatchObject({ outcome: null });
    await w.tick(1_000);
    expect(w.attempts(id)[0]).toMatchObject({ outcome: 'failed', reason: 'session_lost' });
    expect(credited(w, id)).toEqual([{ tool: 'Bash', args: { command: 'cat a' }, turn: 1, batch: 1, attempt: 1 }]);
  });

  it('an errored turn’s calls are credited to its attempt and stay so; the retry’s to the retry; none among the calls already made, the resend says commands may have run', async () => {
    const { w, id } = await opened('in-project');
    await w.turn(id, { tools: [{ id: 't1', name: 'Read', input: { file_path: 'a.md' }, result: 'a' }], end: 'error' });
    expect(w.attempts(id)[0]).toMatchObject({ outcome: 'failed', reason: 'turn_error' });
    await w.tick(1_000);
    const [, retry] = w.attempts(id);
    expect(retry).toMatchObject({ n: 2, via: 'deliver', routerSession: 1 });
    const text = w.inputs(id).at(-1)!.text;
    expect(text).toContain(RESEND);
    expect(text).not.toContain('a.md');
    await w.turn(id, { tools: [{ id: 't2', name: 'Read', input: { file_path: 'b.md' }, result: 'b' }], reply: 'ok' });
    expect(credited(w, id).map((c) => [c.args.file_path, c.turn, c.batch, c.attempt])).toEqual([
      ['a.md', 1, 1, 1],
      ['b.md', 2, 1, 2],
    ]);
  });

  it('more than a page (100) of calls in one turn read at its end: all recorded', async () => {
    const { w, id, first, input } = await opened('in-project');
    // Every change's reading fails: the turn's end reads them all, page after page.
    w.breakWrites();
    w.device.emitAll(
      first,
      claude.turn({
        inputs: [input],
        tools: Array.from({ length: 150 }, (_, n) => ({
          id: `t${n}`,
          name: 'Bash',
          input: { command: `echo ${n}` },
          result: 'ok',
        })),
        reply: 'done',
      }),
    );
    await w.settle();
    w.fixWrites();
    expect(builtins(w, id)).toEqual([]);
    await w.tick(1_000);
    const calls = credited(w, id);
    expect(calls).toHaveLength(150);
    expect(calls.map((c) => c.args.command)).toEqual(Array.from({ length: 150 }, (_, n) => `echo ${n}`));
    expect(calls.every((c) => c.batch === 1 && c.attempt === 1 && c.turn === 1)).toBe(true);
    // All of them read by the turn's end, before its record.
    const end = w.thread(id).find((entry) => entry.kind === 'router.turn_end')!;
    expect(builtins(w, id).every((entry) => entry.seq < end.seq)).toBe(true);
  });

  it('an isolated Router’s session is not read', async () => {
    const { w, id } = await opened('isolated');
    await w.turn(id, { tools: [{ id: 't1', name: 'Bash', input: { command: 'ls' }, result: '' }], reply: 'ok' });
    expect(builtins(w, id)).toEqual([]);
    expect(w.routerSessions(id)[0]).toMatchObject({ itemsCursor: null, lastTurn: null });
  });

  it('after close() a change reads nothing', async () => {
    const { w, id, first, input } = await opened('in-project');
    const sessions = w.host.sessions!;
    const items = sessions.items;
    let reads = 0;
    sessions.items = (...args) => {
      reads++;
      return items(...args);
    };
    w.device.emitAll(first, [...claude.taken(input), claude.toolCall('t1', 'Read', { file_path: 'a.md' })]);
    await w.settle();
    expect(reads).toBeGreaterThan(0);
    expect(builtins(w, id)).toHaveLength(1);
    w.coordinators.close();
    reads = 0;
    w.device.emit(first, claude.toolCall('t2', 'Read', { file_path: 'b.md' }));
    await w.settle();
    expect(reads).toBe(0);
    expect(builtins(w, id)).toHaveLength(1);
  });

  it('the names as claude gives them (a recorded session): its own tools are built-in, the MCP ones are not', () => {
    // What it called (tool_use) and what it was given (the init message's tools).
    const called: string[] = [];
    const given: string[] = [];
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(walk);
      if (typeof value !== 'object' || value === null) return;
      const object = value as Record<string, unknown>;
      if (object.type === 'tool_use' && typeof object.name === 'string') called.push(object.name);
      if (Array.isArray(object.tools)) given.push(...object.tools.filter((name) => typeof name === 'string'));
      Object.values(object).forEach(walk);
    };
    walk(midTurn);
    expect(called).toContain('Bash');
    expect(mcpServer('claude', { name: 'Bash' })).toBeUndefined();
    const mcp = given.filter((name) => name.startsWith('mcp__'));
    expect(mcp.length).toBeGreaterThan(0);
    for (const name of mcp) {
      expect(name).toMatch(/^mcp__coordinator__\w+$/);
      expect(mcpServer('claude', { name })).toBe('coordinator');
    }
    // This recording's claude lists no Grep or Glob of its own: Read and Bash are what read_bash gives it.
    for (const name of ['Read', 'Bash']) {
      expect(given).toContain(name);
      expect(mcpServer('claude', { name })).toBeUndefined();
    }
  });
});

describe('a turn of its own holds the next batch (in-project)', () => {
  it('the user’s words wait for that turn to end, then go to the same session; a Coordinator tool called in it belongs to no batch', async () => {
    const { w, id, first } = await idle('in-project');
    w.device.emit(first, claude.toolCall('t9', 'Read', { file_path: 'x.md' }));
    await w.settle();
    expect(w.sessions.get(first)!.inTurn).toBe(true);
    await sayAndSettle(w, id, 'while it reads');
    await w.tick(1_000);
    expect(w.batches(id)).toHaveLength(1);
    expect(w.coordinator(id).routerState).toBe('idle');
    expect(w.call(id, 'record_decision', { chose: 'A', why: 'own turn' }).ok).toBe(true);
    const decision = w.thread(id).filter((entry) => entry.kind === 'router.call' && !isBuiltinCall(entry.content));
    expect(decision.at(-1)).toMatchObject({ byBatch: null, byAttempt: null });
    w.device.emitAll(first, [claude.toolResult('t9', 'x'), claude.text('own'), claude.result({ reply: 'own' })]);
    await w.settle();
    expect(w.batches(id)).toHaveLength(2);
    expect(w.attempts(id)[1]).toMatchObject({ batch: 2, via: 'deliver', routerSession: 1 });
    expect(credited(w, id)).toEqual([
      { tool: 'Read', args: { file_path: 'x.md' }, turn: 2, batch: null, attempt: null },
    ]);
  });

  it('the user asked for a new session: not waited for, replaced at once', async () => {
    const { w, id, first } = await idle('in-project');
    w.device.emit(first, claude.text('a turn that does not end'));
    await w.settle();
    expect(switchRouter(w, id)).toBe('next');
    await sayAndSettle(w, id, 'next');
    expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
    expect(w.runner.of('stop', first)).toHaveLength(1);
  });

  it('only background tasks running (not in a turn): the batch goes', async () => {
    const { w, id, first } = await opened('in-project');
    await w.turn(id, { reply: 'started something', background: 1 });
    expect(w.coordinator(id).routerState).toBe('idle');
    expect(w.sessions.get(first)!.inTurn).toBe(false);
    await sayAndSettle(w, id, 'next');
    expect(w.attempts(id)[1]).toMatchObject({ batch: 2, via: 'deliver', routerSession: 1 });
  });

  it('an isolated Router is not held (no turn of its own to wait for)', async () => {
    const { w, id, first } = await idle('isolated');
    w.device.emit(first, claude.text('thinking on my own'));
    await w.settle();
    await sayAndSettle(w, id, 'next');
    expect(w.batches(id)).toHaveLength(2);
  });
});

describe('the built-in calls and the mode around a session put aside (review B)', () => {
  it('a turn of its own calling a Coordinator tool first: its built-in calls still belong to no batch (B3)', async () => {
    const { w, id, first } = await opened('in-project');
    expect(w.call(id, 'read_status').ok).toBe(true);
    w.device.emitAll(
      first,
      claude.turn({
        inputs: [],
        reply: 'own turn',
        tools: [{ id: 't1', name: 'Read', input: { file_path: 'a' }, result: 'ok' }],
      }),
    );
    await w.settle();
    expect(w.thread(id).find((e) => e.kind === 'router.turn_end')?.byBatch).toBeNull();
    expect(builtins(w, id).map((e) => [e.byBatch, e.byAttempt])).toEqual([[null, null]]);
  });

  it('the turn timed out: the calls it made before stay its attempt’s; the old session’s later ones are not read (B4)', async () => {
    const { w, id, first, input } = await opened('in-project');
    w.device.emitAll(first, [...claude.taken(input), claude.toolCall('t1', 'Bash', { command: 'pwd' })]);
    await w.settle();
    expect(builtins(w, id)).toHaveLength(1);
    await w.tick(31 * MINUTE);
    expect(w.attempts(id)[0]).toMatchObject({ outcome: 'failed', reason: 'turn_timeout' });
    expect(w.current(id)).not.toBe(first);
    w.device.emitAll(first, [claude.toolCall('t2', 'Bash', { command: 'ls' })]);
    await w.settle();
    expect(credited(w, id)).toEqual([{ tool: 'Bash', args: { command: 'pwd' }, turn: 1, batch: 1, attempt: 1 }]);
    expect(builtins(w, id)).toHaveLength(1);
  });

  it('the turn timed out with no retry left: given up, its calls still its attempt’s (B4)', async () => {
    const { w, id, first, input } = await opened('in-project');
    setAutoRetries(w.db, id, 1, 2);
    w.device.emitAll(first, [...claude.taken(input), claude.toolCall('t1', 'Bash', { command: 'pwd' })]);
    await w.settle();
    await w.tick(31 * MINUTE);
    expect(w.coordinator(id).routerReason).toMatchObject({ code: 'turn_timeout', final: true });
    expect(credited(w, id)).toEqual([{ tool: 'Bash', args: { command: 'pwd' }, turn: 1, batch: 1, attempt: 1 }]);
  });

  it('the user asked for isolated, then the session was lost: the retry’s new session is the one asked for (B2)', async () => {
    const { w, id, first, input } = await opened('in-project');
    w.device.emitAll(first, claude.taken(input));
    await w.settle();
    updateCoordinator(w.db, id, { routerMode: 'isolated' });
    expect(w.coordinators.switchRouterSession(id, 'user').switched).toBe('next');
    w.device.crash();
    w.device.connect(w.sessions);
    await w.settle();
    await w.tick(1_000);
    expect(w.attempts(id).map((a) => a.via)).toEqual(['deliver', 'replace']);
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['in-project', 'isolated']);
    expect(w.coordinator(id).routerSwitch).toBe(false);
    expect(
      w
        .thread(id)
        .filter((e) => e.kind === 'system.event' && e.content.event === 'session_switched')
        .map((e) => e.content),
    ).toEqual([{ event: 'session_switched', who: 'router', reason: 'requested', from: 1, to: 2 }]);
  });

  it('the isolated session asked for cannot be opened (no directory): the request stays, its retries never go back in-project (B2, recheck)', async () => {
    const { w, id } = await opened('in-project', { noRouterDir: true });
    updateCoordinator(w.db, id, { routerMode: 'isolated' });
    expect(switchRouter(w, id)).toBe('next');
    await w.turn(id, { reply: 'done' });
    await w.tick(SETTLE);
    await sayAndSettle(w, id, 'next');
    expect(w.coordinator(id).routerReason?.code).toBe('start_failed');
    expect(w.coordinator(id).routerSwitch).toBe(true);
    await w.tick(1_000);
    await w.tick(1_000);
    expect(w.attempts(id).map((a) => a.reason)).toEqual([null, 'start_failed', 'start_failed', 'start_failed']);
    expect(w.coordinator(id).routerReason).toMatchObject({ code: 'start_failed', final: true });
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['in-project']);
    expect(w.coordinator(id).routerSwitch).toBe(true);
  });

  it('a stopped Router switches now: a failed isolated open survives restart and retries stay isolated (B2)', async () => {
    const options = { noRouterDir: true };
    const { w, id, first } = await opened('in-project', options);
    await w.turn(id, { end: 'error' });
    expect(w.coordinator(id).routerState).toBe('stopped');

    updateCoordinator(w.db, id, { routerMode: 'isolated' });
    expect(switchRouter(w, id)).toBe('now');
    expect(w.coordinator(id).routerReason?.code).toBe('start_failed');

    w.restart();
    await w.tick(1_000);
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['in-project']);
    expect(w.inputs(id, first)).toHaveLength(1);
    expect(w.attempts(id).at(-1)).toMatchObject({ via: 'replace', reason: 'start_failed' });
    expect(w.coordinator(id).routerSwitch).toBe(true);
    expect(w.thread(id).filter((e) => e.content.event === 'session_switched')).toEqual([]);

    options.noRouterDir = false;
    await w.tick(1_000);
    expect(w.routerSessions(id).map((s) => s.mode)).toEqual(['in-project', 'isolated']);
    expect(w.coordinator(id).routerSwitch).toBe(false);
    expect(start(w, w.current(id))).toMatchObject({ builtinTools: 'none', loadSettings: false });
    await w.started(id);
    expect(w.inputs(id).map((input) => input.text)).toEqual([expect.stringContaining('look at the readme')]);
    expect(
      w
        .thread(id)
        .filter((e) => e.content.event === 'session_switched')
        .map((e) => e.content),
    ).toEqual([{ event: 'session_switched', who: 'router', reason: 'requested', from: 1, to: 2 }]);
  });

  it('timed out while an ended turn of its own still waits for its event: the running turn’s calls are the attempt’s, the ended one’s nobody’s (B4, recheck)', async () => {
    const { w, id, first } = await opened('in-project');
    await w.turn(id, { reply: 'done' });
    w.hold();
    w.device.emitAll(
      first,
      claude.turn({
        inputs: [],
        reply: 'own turn',
        tools: [{ id: 'o', name: 'Read', input: { file_path: 'a' }, result: 'ok' }],
      }),
    );
    await w.settle();
    await sayAndSettle(w, id, 'second batch');
    const input = w.inputs(id)[1]!.inputId;
    expect(w.sessions.get(first)?.turnCount).toBe(2);
    w.device.emitAll(first, [...claude.taken(input), claude.toolCall('p', 'Bash', { command: 'pwd' })]);
    await w.settle();
    await w.tick(31 * MINUTE);
    expect(w.attempts(id)[1]).toMatchObject({ batch: 2, reason: 'turn_timeout' });
    await w.release();
    expect(credited(w, id).map(({ tool, turn, batch, attempt }) => ({ tool, turn, batch, attempt }))).toEqual([
      { tool: 'Read', turn: 2, batch: null, attempt: null },
      { tool: 'Bash', turn: 3, batch: 2, attempt: 1 },
    ]);
  });
});

for (const mode of ['isolated', 'in-project'] as const) {
  it('snapshots the host background once per Router session: ' + mode, async () => {
    let calls = 0;
    const { w, id, first } = await opened(mode, { background: (_, who) => '@' + who + ++calls });
    w.restart();
    await w.settle();
    expect(w.current(id)).toBe(first);
    expect(calls).toBe(1);
    expect(start(w, first).systemPrompt!.match(/@router\d/g)).toEqual(['@router1']);
    await w.turn(id, { reply: 'hi' });
    await w.tick(SETTLE);
    switchRouter(w, id);
    await sayAndSettle(w, id, 'go');
    await w.started(id);
    expect(start(w, w.current(id)).systemPrompt!.match(/@router\d/g)).toEqual(['@router2']);
    expect(calls).toBe(2);
  });
}
