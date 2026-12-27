import { expect, it } from '@vibench/test-kit';
import fc from 'fast-check';
import { contextMakeup, inspectEvents } from '../src/index.ts';
import { running } from './support/flow.ts';
import { DEVICE, rig, sendInput } from './support/host.ts';

type Message = Record<string, unknown>;
const assistant = (id: string, input_tokens: number, ...content: Message[]) => ({
  type: 'assistant',
  message: { id, model: 'sonnet', usage: { input_tokens }, content },
});
const user = (content: unknown) => ({ type: 'user', message: { content } });
const call = (id: string, name: string, input: Message = {}) => ({ type: 'tool_use', id, name, input });
const result = (tool_use_id: string, content: unknown) => ({ type: 'tool_result', tool_use_id, content });
const compact = { type: 'system', subtype: 'compact_boundary' };
const clear = { type: 'conversation_reset' };
const start = {
  name: 'session.context_start' as const,
  payload: {
    parts: [
      { name: 'system_prompt', kind: 'system', tokens: 900, loaded: true },
      { name: 'mcp__host__lookup', kind: 'tools', tokens: 300, loaded: false },
      { name: 'mcp__host__unused', kind: 'tools', tokens: 400, loaded: false },
    ],
  },
};

async function sample(agent: 'claude' | 'agy' | 'codex' = 'claude') {
  const r = await rig();
  const id = await running(r, { agent }, 'main');
  const device = r.runner.device(DEVICE);
  const emit = (...messages: Message[]) => {
    for (const message of messages) device.emit(id, { name: 'session.message', payload: { message } });
  };
  const read = () => contextMakeup(r.db, DEVICE, id, r.clock.at);
  const details = async () => {
    const answer = await read();
    if (answer.state !== 'available') throw Error(answer.state);
    return answer;
  };
  return { r, id, device, emit, read, details };
}

it('freezes the requested cursor, yields each page, and distinguishes an expired log from an unknown agent', async () => {
  const { r, id, emit, read } = await sample();
  emit(assistant('a', 1000), ...Array(128).fill({ type: 'stream_event' }));
  let pauses = 0;
  const answer = await contextMakeup(r.db, DEVICE, id, r.clock.at, async () => {
    if (++pauses === 1) emit(assistant('b', 2000));
  });
  expect(pauses).toBe(2);
  expect(answer.usedTokens).toBe(1000);
  expect((await read()).usedTokens).toBe(2000);
  r.client.exec("UPDATE as_sessions SET agent='future'");
  expect(await read()).toEqual({ state: 'unsupported', usedTokens: 2000, windowTokens: null });
  r.client.exec("UPDATE as_sessions SET agent='claude',ended_at='2026-01-01T00:00:00.000Z'; DELETE FROM as_events");
  expect((await read()).state).toBe('expired');
  expect((await contextMakeup(r.db, 'another', id, r.clock.at)).state).toBe('missing');
});

it('Claude splits parallel results, counts a loaded schema once and keeps the local estimate off both timelines', async () => {
  const { r, id, emit, device, details } = await sample();
  emit(user('hi'), assistant('a', 1000, call('1', 'ToolSearch', { query: 'lookup' })));
  const before = r.sessions.items(id);
  const n = r.taken.length;
  const event = device.emit(id, start);
  expect(r.sessions.items(id)).toEqual(before);
  expect(r.taken).toHaveLength(n);
  expect(inspectEvents(r.db, DEVICE, { sessionId: id, from: event.seq, to: event.seq }, r.clock.at).rows).toEqual([]);
  emit(
    assistant('a', 1000, call('2', 'read', { token: 'SECRET' })),
    { ...assistant('child', 2000, call('3', 'child')), parent_tool_use_id: '2' },
    user([result('1', [{ type: 'tool_reference', tool_name: 'mcp__host__lookup' }]), result('2', [{ type: 'image' }])]),
    assistant('b', 4600),
    user([result('2', 'not yet in the window')]),
  );
  const answer = await details();
  expect(answer).toMatchObject({ usedTokens: 4600, input: 21, start: { tokens: 979 }, output: 300 });
  expect(answer.start.parts.filter((p) => p.loaded).reduce((n, p) => n + p.tokens, 0)).toBe(979);
  expect(answer.start.parts.filter((p) => !p.loaded)).toEqual(start.payload.parts.slice(1));
  expect(answer.tools.map((t) => [t.name, t.calls, t.tokens])).toEqual([
    ['read', 1, 3000],
    ['ToolSearch', 1, 300],
  ]);
  expect(JSON.stringify(answer)).not.toContain('SECRET');
  r.restart();
  expect((await details()).tools).toEqual(answer.tools);
});

it('attributes a newly referenced built-in tool once when only a deferred total is known', async () => {
  const { emit, details } = await sample();
  for (const [index, total] of [1000, 1600, 1800].entries()) {
    const id = String(index);
    emit(
      assistant(id, total, call(id, 'ToolSearch')),
      user([result(id, [{ type: 'tool_reference', tool_name: 'Builtin' }])]),
    );
  }
  const tool = (await details()).tools[0]!;
  expect(tool.tokens).toBeGreaterThan(0);
  expect(tool.largest[1]!.tokens).toBe(0);
});

it('leaves room for a long visible tool argument even when the result alone would fill the step', async () => {
  const { emit, details } = await sample();
  emit(
    assistant('a', 1000, call('one', 'Bash', { command: 'x'.repeat(2200) })),
    user([result('one', 'y'.repeat(4400))]),
    assistant('b', 3000),
  );
  const { output, tools } = await details();
  expect(output).toBeGreaterThan(950);
  expect(tools[0]!.tokens).toBeGreaterThan(850);
});

it('counts synthetic instructions added between requests as input', async () => {
  const { emit, details } = await sample();
  emit(assistant('a', 1000), { ...user('x'.repeat(220)), isSynthetic: true }, assistant('b', 1300));
  expect(await details()).toMatchObject({ input: 120, output: 180 });
});

it('uses the first request as a baseline after compaction, discards the summary on clear', async () => {
  const { emit, read, details } = await sample();
  expect((await read()).state).toBe('empty');
  emit(assistant('a', 1000), compact);
  expect((await read()).state).toBe('compacted');
  emit({ ...user('summary'), isSynthetic: true }, assistant('b', 1500));
  expect(await details()).toMatchObject({ start: { tokens: 1000, parts: [] }, summary: 500, input: 0 });
  emit(clear);
  expect((await read()).state).toBe('empty');
  emit(assistant('c', 600));
  expect(await details()).toMatchObject({ summary: 0, start: { tokens: 600 } });
});

const usage = (inputTokens: number, outputTokens: number, totalTokens = inputTokens + outputTokens) => ({
  method: 'thread/tokenUsage/updated',
  params: {
    threadId: 'main',
    tokenUsage: {
      modelContextWindow: 8000,
      total: { totalTokens },
      last: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens || 150 },
    },
  },
});
const item = (type: string, fields: Message = {}) => ({
  method: 'item/completed',
  params: { item: { type, id: 'i', ...fields } },
});

it('Codex uses the reported output, ignores a replay and a child, resets on estimates and completed compaction', async () => {
  const { emit, read, details } = await sample('codex');
  emit(
    usage(1000, 100),
    item('commandExecution', { command: 'pwd', aggregatedOutput: 'result' }),
    usage(1000, 100),
    usage(1300, 40),
    { method: 'thread/tokenUsage/updated', params: { ...usage(9000, 0).params, threadId: 'child' } },
  );
  expect(await details()).toMatchObject({
    usedTokens: 1340,
    windowTokens: 8000,
    output: 140,
    tools: [{ tokens: 200, calls: 1 }],
  });
  emit(item('contextCompaction'));
  expect((await read()).state).toBe('compacted');
  emit(usage(1230, 10), usage(0, 0, 777));
  expect((await read()).state).toBe('compacted');
  emit(usage(1120, 10), usage(1110, 5));
  expect(await details()).toMatchObject({
    usedTokens: 1115,
    summary: 119,
    tools: [],
    output: 0,
    start: { tokens: 996 },
  });
});

it('agy attributes input before the end of the current turn', async () => {
  const { r, id, emit, details } = await sample('agy');
  sendInput(r, id, 'x'.repeat(265));
  await r.settle();
  emit(
    { method: 'vibench/turnStarted', params: { turnId: 'one' } },
    { method: 'session/update', params: { update: { sessionUpdate: 'usage_update', used: 500, size: 10000 } } },
  );
  expect((await details()).input).toBe(120);
});

it('agy counts one completion, ignores the resumed zero, and waits for a real measurement after compaction', async () => {
  const { emit, details, read } = await sample('agy');
  const update = (sessionUpdate: string, fields: Message) => ({
    method: 'session/update',
    params: { update: { sessionUpdate, ...fields } },
  });
  const used = (used: number) => update('usage_update', { used, size: 10000 });
  const call = { name: 'read_file', toolCallId: 'r', rawInput: { Path: '/home/example.txt' }, status: 'completed' };
  emit(
    used(100),
    update('tool_call', call),
    update('tool_call_update', { ...call, rawOutput: 'x'.repeat(265) }),
    used(250),
    used(0),
  );
  expect(await details()).toMatchObject({
    usedTokens: 250,
    start: { tokens: 100, parts: [] },
    tools: [{ calls: 1, tokens: 120, largest: [{ text: 'example.txt' }] }],
  });
  emit({ method: 'vibench/compacted', params: { turnId: 'one' } });
  expect((await read()).state).toBe('compacted');
});

it('conserves every token across arbitrary growth, shrinkage and boundaries (seed 268)', async () => {
  const { emit, details } = await sample();
  let seq = 0;
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.integer({ min: 1, max: 8000 }), { minLength: 1, maxLength: 15 }),
      fc.boolean(),
      async (steps, reset) => {
        emit(
          assistant(String(++seq), 300, call('old', 'old')),
          user([result('old', 'before')]),
          assistant(String(++seq), 450),
          reset ? clear : compact,
        );
        for (const n of steps) {
          const id = String(++seq);
          emit(user('new'), assistant(id, n, call(id, 'read')), user([result(id, 'x'.repeat(n))]));
        }
        const a = await details();
        expect(
          a.tools.every(
            (t) =>
              t.name === 'read' &&
              t.largest.length <= 3 &&
              t.largest.every((c) => c.tokens >= 0 && c.tokens <= t.tokens),
          ),
        ).toBe(true);
        const categories = [a.start.tokens, a.input, a.output, a.summary, ...a.tools.map((t) => t.tokens)];
        expect(Math.min(...categories)).toBeGreaterThanOrEqual(0);
        expect(categories.reduce((x, y) => x + y, 0)).toBe(steps.at(-1)!);
      },
    ),
    { seed: 268, numRuns: 24 },
  );
});
