import { describe, expect, it } from '@vibench/test-kit';
import { asc, eq } from 'drizzle-orm';
import fc from 'fast-check';
import { asItems, type ItemData, mcpServer, piTurnReader, piViewAdapter, type ViewContext } from '../src/index.ts';
import { fileTraces } from '../src/adapters/pi/index.ts';
import { MAX_SUMMARY_CHARS, MAX_TOOL_RESULT_CHARS } from '../src/items.ts';
import type { SessionEvent } from '../src/runner.ts';
import { toContextUsageView } from '../src/store.ts';
import { type FixtureName, fixtureEvents, loadFixture } from './support/fixtures.ts';
import { type Rig, rig } from './support/host.ts';
import { play, turnsOf } from './support/play.ts';

// Pi's adapter (kb/plans/2026-12-25-pi-support/device-session.md): what the driver passed on of real sessions with a
// stub model (apps/dispatcher/scripts/pi-record.ts), as the timeline shows it; then each rule on messages by hand.

const context: ViewContext = { agentSessionId: 'a', interruptPending: false, resumed: false };
const message = (value: Record<string, unknown>): SessionEvent => ({
  kind: 'event',
  name: 'session.message',
  sessionId: 'as_pi',
  seq: 1,
  ts: '2026-12-25T10:00:00.000Z',
  payload: { message: value },
});
const derive = (value: Record<string, unknown>, over: Partial<ViewContext> = {}) =>
  piViewAdapter.deriveView(message(value), { ...context, ...over });
/** An answer of the model. */
const said = (content: unknown, more: Record<string, unknown> = {}, around: Record<string, unknown> = {}) => ({
  type: 'message_end',
  message: { role: 'assistant', content, provider: 'p', model: 'm/1', stopReason: 'stop', ...more },
  ...around,
});
const text = (value: string) => ({ type: 'text', text: value });
const toolCall = (name: string, args: unknown) => ({ type: 'toolCall', id: 'c', name, arguments: args });

/** The session's lines as the timeline has them, the inputs left out. */
async function timeline(name: FixtureName) {
  const r = await rig();
  const { sessionId, inputs } = await play(r, name, { policy: { statusItems: true } });
  const items = itemsOf(r, sessionId);
  const lines = items.map((item) => item.data).filter((data) => data.kind !== 'user_message');
  const details = items.flatMap((item) => (item.data.kind === 'tool_call' ? [item.detail] : []));
  return { r, sessionId, inputs, lines, details };
}
const itemsOf = (r: Rig, sessionId: string) =>
  r.db.select().from(asItems).where(eq(asItems.sessionId, sessionId)).orderBy(asc(asItems.id)).all();

const started = { kind: 'session_started', resumed: false, model: 'stub/big/one:free' };
const completed = { kind: 'turn_end', outcome: 'completed', subtype: 'completed' };
const onIt = { kind: 'assistant_text', text: 'On it.' };
const reply = (words: string) => ({ kind: 'assistant_text', text: words });
const call = (toolUseId: string, name: string, summary: string, state: string) =>
  ({ kind: 'tool_call', toolUseId, name, summary, state }) as ItemData;

describe('the recordings on the timeline', () => {
  it('reads, edits, writes, a command that exits 3, then the reply', async () => {
    const { r, lines, details } = await timeline('pi-tools');
    const last = 'The tool said: hello\n\n\nCommand exited with code 3';
    expect(lines).toEqual([
      started,
      onIt,
      call('call_1_0', 'read', 'a.txt', 'done'),
      onIt,
      call('call_2_0', 'edit', 'a.txt +2 −1', 'done'),
      onIt,
      call('call_3_0', 'write', 'b.txt', 'done'),
      onIt,
      call('call_4_0', 'bash', 'cat b.txt; exit 3', 'error'),
      reply(last),
      completed,
    ]);
    expect(details[0]).toEqual({
      input: { path: 'a.txt' },
      result: { text: 'one\ntwo\nthree\n', truncated: false },
    });
    expect(details[3]?.result).toEqual({ text: 'hello\n\n\nCommand exited with code 3', truncated: false });
    expect(turnsOf(r.taken).map((turn) => turn.reply)).toEqual([last]);
  });

  it('an input sent while a turn runs belongs to that turn, for certain', async () => {
    const { r, inputs } = await timeline('pi-mid-turn');
    expect(
      turnsOf(r.taken).map(({ inputs, inferred, unattributed, reply }) => [inputs, inferred, unattributed, reply]),
    ).toEqual([
      [[inputs.a], [], [], 'You said: Hello'],
      [[inputs.b, inputs.c], [], [], 'You said: And this one'],
    ]);
  });

  it('an interrupted turn ends interrupted, its command unfinished; what waited is a turn of its own', async () => {
    const { r, inputs, lines } = await timeline('pi-interrupt');
    expect(lines).toEqual([
      started,
      onIt,
      call('call_1_0', 'bash', 'sleep 47; echo never', 'unfinished'),
      { kind: 'interrupt' },
      { kind: 'turn_end', outcome: 'interrupted', subtype: 'interrupted' },
      reply('You said: Go on'),
      completed,
    ]);
    expect(turnsOf(r.taken).map(({ outcome, inputs }) => [outcome, inputs])).toEqual([
      ['interrupted', [inputs.a]],
      ['completed', [inputs.b]],
    ]);
  });

  it('a compaction asked for is a line and no turn of work; one of its own is within the turn', async () => {
    const { r, sessionId, lines } = await timeline('pi-compact');
    const compaction = (trigger: string, preTokens: number, postTokens: number) =>
      ({ kind: 'compaction', state: 'done', trigger, preTokens, postTokens, durationMs: null }) as ItemData;
    expect(lines.slice(5)).toEqual([
      compaction('manual', 1020, 1458),
      completed,
      reply('You said: @tokens 190000'),
      compaction('auto', 190020, 1441),
      completed,
      reply('You said: What is left?'),
      completed,
    ]);
    const usages = fixtureEvents(loadFixture('pi-compact')).flatMap((event) => {
      const usage = piViewAdapter.deriveView(event, context).contextUsage;
      return usage ? [usage.usedTokens] : [];
    });
    expect(usages).toEqual([1020, 1020, null, 190020, null, 1020]);
    expect(r.sessions.get(sessionId)?.contextUsage).toMatchObject({ usedTokens: 1020, windowTokens: 200_000 });
  });

  it('a call of our tools has its server', async () => {
    const { lines, details } = await timeline('pi-mcp');
    const [, , tool] = lines;
    expect(tool).toEqual(call('call_1_0', 'mcp__vibench__slow_echo', 'hey', 'done'));
    expect(details[0]?.result).toEqual({ text: 'echo:hey', truncated: false });
    expect(mcpServer('pi', { ...tool })).toBe('vibench');
    expect(mcpServer('pi', { name: 'bash' })).toBeUndefined();
  });

  it('half an answer that Pi asks for again is not shown; one that fails for good ends the turn', async () => {
    const { r, lines } = await timeline('pi-retry');
    const errorText = '401: {"message":"The stub refuses"}';
    expect(lines).toEqual([
      started,
      reply('You said: @cut'),
      completed,
      reply('You said: @fail 429'),
      completed,
      { kind: 'turn_end', outcome: 'error', subtype: 'error', errorText },
    ]);
    expect(turnsOf(r.taken).map(({ outcome, reply }) => [outcome, reply])).toEqual([
      ['completed', 'You said: @cut'],
      ['completed', 'You said: @fail 429'],
      ['error', ''],
    ]);
  });
});

describe('an answer of the model', () => {
  it('its texts and calls, in their order; all of its text is the reply', () => {
    const answer = said([text('one'), toolCall('bash', { command: 'ls' }), text(''), text('two')]);
    expect(derive(answer).items).toEqual([
      { data: { kind: 'assistant_text', text: 'one' } },
      {
        toolUseId: 'c',
        data: { kind: 'tool_call', toolUseId: 'c', name: 'bash', summary: 'ls', state: 'running' },
        detail: { input: { command: 'ls' } },
      },
      { data: { kind: 'assistant_text', text: 'two' } },
    ]);
    expect(piTurnReader.reply(message(answer))).toEqual({ text: 'one\n\ntwo', final: false });
    expect(piTurnReader.reply(message(said([toolCall('bash', {})])))).toBeUndefined();
  });

  it.each([
    ['stop', ['text', 'call']],
    ['length', ['text', 'call']],
    ['error', []],
    // Pi does not run the calls of an answer that was broken off.
    ['aborted', ['text']],
  ])('ended with %s: %j', (stopReason, shown) => {
    const answer = said([text('words'), toolCall('bash', { command: 'ls' })], { stopReason });
    expect(derive(answer).items.map(({ data }) => (data.kind === 'tool_call' ? 'call' : 'text'))).toEqual(shown);
    expect(piTurnReader.reply(message(answer)) !== undefined).toBe(shown.includes('text'));
  });

  it('tells which model gave it: an extension can choose another', () => {
    expect(derive(said([text('x')])).observedModel).toBe('p/m/1');
    expect(derive(said([], { stopReason: 'error' })).observedModel).toBeUndefined();
    expect(derive(said([], { model: undefined })).observedModel).toBeUndefined();
  });
});

describe("a turn's end", () => {
  it.each([
    ['completed', undefined],
    ['interrupted', undefined],
    ['error', 'The answer reached the limit'],
    ['later_word', undefined],
  ])('%s', (outcome, errorText) => {
    const view = derive({
      type: 'vibench/turnEnded',
      turnId: 't',
      inputIds: [],
      outcome,
      ...(errorText && { error: { message: errorText } }),
    });
    const shown = outcome === 'later_word' ? 'error' : outcome;
    expect(view).toMatchObject({
      turnActive: false,
      completedTurn: { id: 't', successful: shown === 'completed' },
      items: [{ data: { kind: 'turn_end', outcome: shown, subtype: outcome, ...(errorText && { errorText }) } }],
    });
  });

  it('lists the inputs it handled, which Pi has then taken', () => {
    const ended = message({ type: 'vibench/turnEnded', turnId: 't', inputIds: ['a', 'b'], outcome: 'completed' });
    expect(piTurnReader.inputIds(ended)).toEqual({ mentioned: ['a', 'b'], inHistory: [], handled: ['a', 'b'] });
    expect(piTurnReader.inputIds(message(said([])))).toEqual({ mentioned: [], inHistory: [] });
    const recorded = message({ type: 'vibench/inputsRecorded', turnId: 't', inputIds: ['a'] });
    expect(piTurnReader.inputIds(recorded)).toEqual({ mentioned: ['a'], inHistory: ['a'] });
    expect(piTurnReader.mcpServers(ended)).toBeUndefined();
    expect(derive({ type: 'vibench/turnStarted', turnId: 't' })).toMatchObject({ turnActive: true, items: [] });
  });
});

describe('a tool call', () => {
  const summary = (name: string, args: unknown) =>
    (derive(said([toolCall(name, args)])).items[0]!.data as { summary: string }).summary;
  const result = (value: Record<string, unknown>, over: Partial<ViewContext> = {}) =>
    derive(
      { type: 'tool_execution_end', toolCallId: 'c', toolName: 'bash', isError: false, content: [], ...value },
      over,
    ).toolResults;

  it.each([
    ['bash', { command: 'cd /tmp/a\npnpm test &&\n  git diff', timeout: 5 }, 'cd /tmp/a ; pnpm test && git diff'],
    ['read', { offset: 3, path: '/tmp/a/b c.txt' }, 'b c.txt'],
    ['edit', { path: 'b.ts', edits: [] }, 'b.ts'],
    ['write', { content: 'words', path: 'src/b.ts' }, 'b.ts'],
    ['grep', { pattern: 'a.*b', path: 'src' }, 'a.*b'],
    ['Agent', { description: 'look\ninto it', prompt: 'long' }, 'look into it'],
    ['read', {}, ''],
    ['bash', { command: 7 }, ''],
    ['later', 'words', ''],
  ])('%s %j', (name, args, expected) => {
    expect(summary(name, args)).toBe(expected);
  });

  it.each([
    ['done', { content: [text('ok')] }, 'done', 'ok'],
    ['failed', { isError: true, content: [text('why')] }, 'error', 'why'],
    ['with a picture', { content: [text('a'), { type: 'image', mimeType: 'image/png' }] }, 'done', 'a\n[image]'],
    ['with nothing', { content: undefined }, 'done', ''],
  ])('%s', (_case, value, state, words) => {
    expect(result(value)).toEqual([
      { toolUseId: 'c', state: state as 'done', result: { text: words, truncated: false } },
    ]);
  });

  it('one that fails because the user interrupted is unfinished, not failed; one that was done is done', () => {
    expect(result({ isError: true }, { interruptPending: true })[0]?.state).toBe('unfinished');
    expect(result({}, { interruptPending: true })[0]?.state).toBe('done');
  });

  it('an edit that was done says the lines it changed, a failed one does not', () => {
    const changed = { path: '/w/src/a b.ts', added: 12, removed: 0 };
    expect(result({ toolName: 'edit', changed })[0]?.summary).toBe('a b.ts +12 −0');
    expect(result({ toolName: 'edit', changed: { ...changed, added: 'x' } })[0]).not.toHaveProperty('summary');
    expect(result({ toolName: 'edit', isError: true })[0]).not.toHaveProperty('summary');
  });

  it('says when the output was cut, here or by the driver', () => {
    const long = 'x'.repeat(MAX_TOOL_RESULT_CHARS + 1);
    expect(result({ content: [text(long)] })[0]?.result).toEqual({ text: long.slice(1), truncated: true });
    expect(result({ content: [text('short')], truncated: true })[0]?.result).toEqual({
      text: 'short',
      truncated: true,
    });
  });

  it('names the files it changed, the commands it ran and the files it opened', () => {
    const none = { paths: [], commands: [], opened: [] };
    expect(fileTraces('edit', { path: '/a', edits: [] })).toEqual({ ...none, paths: ['/a'] });
    expect(fileTraces('write', { path: 'b', content: '' })).toEqual({ ...none, paths: ['b'] });
    expect(fileTraces('read', { path: '/c' })).toEqual({ ...none, opened: ['/c'] });
    expect(fileTraces('bash', { command: 'ls' })).toEqual({ ...none, commands: ['ls'] });
    for (const name of ['bash', 'read', 'edit', 'ls']) expect(fileTraces(name, { path: 7 })).toEqual(none);
  });
});

describe('the context', () => {
  const usage = (totalTokens: unknown, contextWindow?: unknown) =>
    derive(said([], { usage: { totalTokens } }, { contextWindow })).contextUsage;

  it('is what the last request took; an answer that failed tells nothing', () => {
    expect(usage(10214, 200_000)).toEqual({ usedTokens: 10214, windowTokens: 200_000 });
    // Another model than the session's answered: how much it takes is not known.
    expect(usage(10214)).toEqual({ usedTokens: 10214 });
    expect(usage(0, 200_000)).toBeUndefined();
    expect(usage('1', 2)).toBeUndefined();
    expect(derive(said([])).contextUsage).toBeUndefined();
  });

  it('is shown as used / size, with no word on the prompt cache: how long it is kept is the provider’s affair', () => {
    const seen = { usedTokens: 250, windowTokens: 1000, model: null, at: '2026-12-25T10:00:00.000Z' };
    expect(toContextUsageView('pi', seen)).toMatchObject({ percent: 25, promptCacheExpiresAt: null });
  });
});

describe('a compaction', () => {
  const ended = (value: Record<string, unknown>) =>
    derive({ type: 'compaction_end', reason: 'threshold', aborted: false, willRetry: false, ...value });

  it('runs, and is done with what it was and what is left', () => {
    expect(derive({ type: 'compaction_start', reason: 'overflow' }).compaction).toEqual({
      state: 'running',
      trigger: 'auto',
    });
    expect(derive({ type: 'compaction_start', reason: 'manual' }).compaction).toMatchObject({ trigger: 'manual' });
    const done = ended({ tokensBefore: 9000 });
    expect(done.compaction).toEqual({ state: 'done', trigger: 'auto', preTokens: 9000, postTokens: null });
    expect(done.contextUsage).toEqual({ usedTokens: null });
  });

  it('that failed says why and leaves the context as it was; one broken off is left to the end of its turn', () => {
    const failed = ended({ errorMessage: 'Compaction failed: no answer' });
    expect(failed.compaction).toEqual({ state: 'failed', trigger: 'auto', error: 'Compaction failed: no answer' });
    expect(failed.contextUsage).toBeUndefined();
    const aborted = ended({ aborted: true });
    expect([aborted.compaction, aborted.contextUsage]).toEqual([undefined, undefined]);
  });
});

describe('a request to the model that is made again', () => {
  it.each([
    ['429: {"message":"slow down"}', 'error'],
    ['500 connection error', 'error'],
    ['529 {"type":"error"}', 'overloaded'],
    ['503: later', 'overloaded'],
    ['{"type":"error","error":{"type":"overloaded_error"}}', 'overloaded'],
    ['Stream ended without finish_reason', 'unreachable'],
    ['Connection error.', 'unreachable'],
    ['fetch failed', 'unreachable'],
    ['read ECONNRESET', 'unreachable'],
    ['Request timed out.', 'unreachable'],
    ['Provider returned error', 'error'],
    [undefined, 'error'],
  ])('%s: %s', (errorMessage, cause) => {
    expect(derive({ type: 'auto_retry_start', attempt: 1, errorMessage }).retry).toEqual({ cause: cause as 'error' });
  });

  it('is over with an answer, or when Pi gives up', () => {
    expect(derive(said([text('x')])).retry).toBeNull();
    expect(derive({ type: 'auto_retry_end', success: false }).retry).toBeNull();
    expect(derive(said([], { stopReason: 'error' })).retry).toBeUndefined();
    expect(derive({ type: 'tool_execution_end', toolCallId: 'c', content: [] }).retry).toBeUndefined();
  });
});

it('takes any message: never throws, a summary is one line and not too long', () => {
  const words = fc.string({ maxLength: 300, unit: fc.constantFrom('a', '\n', '/', ' ', ';', '\u{1f600}') });
  const any = fc.oneof(fc.jsonValue(), words);
  const args = fc.dictionary(fc.constantFrom('path', 'command', 'pattern', 'edits'), any);
  const part = fc.oneof(
    any,
    fc.record({ type: fc.constantFrom('text', 'image'), text: any }),
    fc.record({
      type: fc.constant('toolCall'),
      id: fc.oneof(fc.constant('c'), any),
      name: fc.constantFrom('bash', 'read', 'edit', 'write', 'ls', 'mcp__a__b'),
      arguments: fc.oneof(args, any),
    }),
  );
  const parts = fc.oneof(fc.array(part, { maxLength: 4 }), any);
  const type = fc.constantFrom(
    'message_end',
    'tool_execution_end',
    'compaction_start',
    'compaction_end',
    'auto_retry_start',
    'vibench/turnStarted',
    'vibench/turnEnded',
    'vibench/inputsRecorded',
    'other',
  );
  const event = fc.record({
    type,
    message: fc.oneof(any, fc.record({ role: fc.constant('assistant'), content: parts, usage: any, stopReason: any })),
    toolCallId: fc.oneof(fc.constant('c'), any),
    content: parts,
    changed: fc.oneof(any, fc.record({ path: any, added: fc.nat(), removed: fc.nat() })),
    errorMessage: any,
    error: any,
    inputIds: any,
    outcome: any,
  });
  fc.assert(
    fc.property(event, (value) => {
      const view = derive(value);
      piTurnReader.inputIds(message(value));
      piTurnReader.reply(message(value));
      const summaries = [
        ...view.items.flatMap(({ data }) => (data.kind === 'tool_call' ? [data.summary] : [])),
        ...view.toolResults.flatMap((patch) => (patch.summary === undefined ? [] : [patch.summary])),
      ];
      for (const line of summaries) {
        expect(line.length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
        expect(line).not.toMatch(/[\r\n]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      }
    }),
    { seed: 1225, numRuns: 2000 },
  );
});
