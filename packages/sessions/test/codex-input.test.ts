import { expect, it } from '@vibench/test-kit';
import { codex } from '../src/testing.ts';
import { codexTurnReader } from '../src/adapters/codex/turns.ts';
import { DEVICE, openSession, rig, sendInput } from './support/host.ts';
import { turnsOf } from './support/play.ts';

function note(method: string, params: Record<string, unknown>) {
  return { name: 'session.message' as const, payload: { message: { method, params } } };
}

it('Codex 0.178 echoes clientId on both item notifications, including steer and interrupted turns', async () => {
  const r = await rig();
  const id = openSession(r, { agent: 'codex', observeGit: false });
  await r.settle();
  const device = r.runner.device(DEVICE);
  device.emit(id, codex.started());
  await r.settle();
  let seed = 171217;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const expected: string[][] = [];
  for (let i = 0; i < 12; i++) {
    const turnId = 'turn-' + i;
    const inputs: string[] = [];
    device.emit(id, codex.turnStarted(undefined, turnId));
    const n = 1 + (random() % 4);
    for (let j = 0; j < n; j++) {
      const text = i + '-' + j;
      inputs.push(sendInput(r, id, text));
      await r.settle();
      const clientId = r.runner.inputId(id, text);
      for (const method of ['item/started', 'item/completed']) {
        const item = { type: 'userMessage', id: text, clientId, content: [{ type: 'text', text, text_elements: [] }] };
        const child = device.emit(id, note(method, { item, threadId: 'child', turnId }));
        expect(codexTurnReader.inputIds(child)).toEqual({ mentioned: [], inHistory: [] });
        const event = device.emit(id, note(method, { item, threadId: 'codex-thread', turnId }));
        expect(codexTurnReader.inputIds(event)).toEqual({
          mentioned: [clientId],
          inHistory: method === 'item/completed' ? [clientId] : [],
        });
      }
    }
    expected.push(inputs);
    device.emit(id, codex.turnCompleted(undefined, turnId, random() % 3 ? 'completed' : 'interrupted'));
    await r.settle();
  }
  const turns = turnsOf(r.taken);
  expect(turns.map((t) => t.inputs)).toEqual(expected);
  expect(turns.flatMap((t) => t.inferred)).toEqual([]);
  expect(new Set(turns.flatMap((t) => t.inputs)).size).toBe(expected.flat().length);
});

it('does not confirm incomplete userMessage echoes or use the item ID as the input ID', async () => {
  const r = await rig();
  const id = openSession(r, { agent: 'codex', observeGit: false });
  await r.settle();
  const device = r.runner.device(DEVICE);
  device.emit(id, codex.started());
  await r.settle();
  const input = sendInput(r, id, 'hello');
  await r.settle();
  for (const [turnId, clientId] of [
    ['turn-1', null],
    ['turn-1', ''],
    ['turn-1', 1],
    [null, input],
    ['', input],
  ]) {
    const item = { type: 'userMessage', id: input, clientId };
    const event = device.emit(id, note('item/completed', { item, threadId: 'codex-thread', turnId }));
    expect(codexTurnReader.inputIds(event).inHistory).toEqual([]);
  }
});

it('identifies the MCP server from tool detail only', () => {
  expect(
    codexTurnReader.mcpServer?.({
      name: 'mcpToolCall',
      detail: { input: { type: 'mcpToolCall', server: 'test', tool: 'read' } },
    }),
  ).toBe('test');
  expect(
    codexTurnReader.mcpServer?.({ name: 'commandExecution', detail: { input: { server: 'test' } } }),
  ).toBeUndefined();
});

// The messages as codex 0.179.0 sends them when chatgpt.com refuses or never answers (2026-12-22).
for (const message of ['workspace routing discovery failed', 'workspace routing discovery timed out']) {
  it(`a turn that ended with "${message}" says what to do, and the next input goes out`, async () => {
    const r = await rig();
    const id = openSession(r, { agent: 'codex', observeGit: false });
    await r.settle();
    const device = r.runner.device(DEVICE);
    device.emit(id, codex.started());
    await r.settle();
    const first = sendInput(r, id, 'first');
    await r.settle();
    device.emit(id, codex.turnStarted(undefined, 'turn-1'));
    const error = { message, codexErrorInfo: 'other', additionalDetails: null };
    const retrying = { ...error, message: 'Reconnecting... 2/5', additionalDetails: message };
    device.emit(id, note('error', { error: retrying, willRetry: true, threadId: 'codex-thread', turnId: 'turn-1' }));
    device.emit(id, note('turn/completed', { threadId: 'codex-thread', turn: { id: 'turn-1', status: 'failed', error } }));
    await r.settle();
    expect(turnsOf(r.taken)).toMatchObject([
      {
        inputs: [first],
        outcome: 'error',
        error: `Codex 连不上 ChatGPT，这一轮没有完成。网络恢复后再发一条消息，它会接着处理。（${message}）`,
      },
    ]);
    const second = sendInput(r, id, 'second');
    await r.settle();
    device.emit(id, codex.turnStarted(undefined, 'turn-2'));
    device.emit(id, codex.turnCompleted(undefined, 'turn-2', 'completed'));
    await r.settle();
    expect(turnsOf(r.taken)[1]).toMatchObject({ inputs: [second], outcome: 'completed' });
  });
}

// Constructed from Codex app-server generated types, not a recording.
for (const [hours, manualReason] of [
  [1, null],
  [2, null], // nullable limitId and windowDurationMins still carry a usable reset
  [null, 'reset_unknown'],
  [25, 'beyond_horizon'],
] as const) {
  it('usageLimitExceeded, hours to reset ' + hours, async () => {
    const r = await rig();
    const id = openSession(r, { agent: 'codex', observeGit: false });
    await r.settle();
    const device = r.runner.device(DEVICE);
    device.emit(id, codex.started());
    await r.settle();
    sendInput(r, id, 'hello');
    await r.settle();
    const resetsAt = hours === null ? null : Date.parse('2026-12-01T10:00:00Z') / 1000 + hours * 3600;
    device.emit(id, codex.turnStarted());
    device.emit(
      id,
      note('account/rateLimits/updated', {
        rateLimits: {
          limitId: hours === 2 ? null : 'codex',
          primary: { usedPercent: 45, windowDurationMins: 300, resetsAt: 123 },
          secondary: { usedPercent: 100, windowDurationMins: hours === 2 ? null : 10080, resetsAt },
        },
      }),
    );
    device.emit(
      id,
      note('turn/completed', {
        threadId: 'codex-thread',
        turn: { id: 'turn-1', status: 'failed', error: { message: 'limit', codexErrorInfo: 'usageLimitExceeded' } },
      }),
    );
    await r.settle();
    expect(turnsOf(r.taken)[0]).toMatchObject({
      outcome: 'usage_limit',
      limit: {
        manualReason,
        manual: !!manualReason,
        resetsAt: resetsAt ? new Date(resetsAt * 1000).toISOString() : null,
      },
    });
  });
}
