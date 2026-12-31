import { workerState } from '../src/workers/state.ts';
import { it, expect } from '@vibench/test-kit';
import { fail, claude, codex } from '@vibench/sessions/testing';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam } from './support/world.ts';
import { testCtx, workerInput } from './support/worker.ts';
import { openWorker, archiveWorker, messageWorker } from '../src/workers/registry.ts';
import { insertEntry, recordWorkerInput, updateCoordinator } from '../src/store.ts';
import type { EntryKind } from '../src/types.ts';
import { crdWorkerSessions } from '../src/schema.ts';

async function setup(
  router: ScriptedRouter | null = new ScriptedRouter(),
  agent: 'codex' | 'claude' = 'claude',
  holdStart = false,
  idleTimeoutMs = 0,
) {
  const w = await seam({ idleTimeoutMs }, router ?? undefined),
    id = w.create(),
    at = w.clock.now().toISOString();
  function append(
    kind: EntryKind = 'router.call',
    sessionId: string | null = null,
    turn: number | null = null,
    links: string[] = [],
    rejected = false,
  ) {
    return insertEntry(w.db, id, {
      kind,
      sessionId,
      turn,
      links,
      rejected,
      at,
      from: kind === 'worker.call' ? 'builder' : 'router',
      to: null,
      expects: null,
      content: { tool: 'drop_task' },
      source: null,
      byBatch: null,
      byAttempt: null,
    });
  }
  if (holdStart) w.runner.hold('start');
  const first = append();
  const { sessionId, inputId: item } = w.db.transaction((tx) =>
    openWorker(testCtx(w), tx, id, { name: 'builder', message: 'go', agent }, first, workerInput),
  );
  await w.settle();
  const inject = (kind: string, payload: Record<string, unknown> = {}) => w.inject(sessionId, kind, { at, ...payload });
  const records = () => w.thread(id).filter((e) => ['worker.turn_end', 'system.event'].includes(e.kind));
  return { w, id, at, first, sessionId, item, inject, records, append };
}
const end = {
  outcome: 'completed',
  turn: 1,
  inputs: [],
  unattributed: [],
  inferred: [],
  reply: 'entire reply',
  contextUsage: { percent: 4 },
  backgroundTasks: 2,
  git: { branch: 'main', head: 'abc', dirty: 1, headChanged: null },
};
const lastEnd = { stopRequested: false, failed: [], queued: [], handed: [], wasWorking: true };
for (const reason of ['lost', 'halted']) {
  it.each([0, 1, 2])('%s confirmed inputs on ' + reason, async (confirmed) => {
    const { w, id, sessionId, first, item, append, inject, records } = await setup();
    const second = append();
    recordWorkerInput(w.db, id, second, sessionId, 'input-2');
    const handed = [item, 'input-2'];
    await inject('ended', { reason, lastEnd: { ...lastEnd, handed, inHistory: handed.slice(0, confirmed) } });
    const missing = [first, second].slice(confirmed).map((seq) => 'E:' + seq);
    expect(records().map((row) => [row.expects, row.links])).toEqual(
      missing.length ? [['act', ['builder', ...missing]]] : [],
    );
    await inject('recovered', { lostTasks: 0 });
    expect(records().at(-1)).toMatchObject({ expects: 'info', content: { event: 'recovered' } });
    expect(w.batches(id)).toHaveLength(missing.length ? 1 : 0);
  });
}
it('reports failed delivery, confirmed history and possible loss in one failed exit', async () => {
  const { w, id, sessionId, item, append, inject, records } = await setup();
  recordWorkerInput(w.db, id, append(), sessionId, 'input-2');
  recordWorkerInput(w.db, id, append(), sessionId, 'input-3');
  await inject('ended', {
    reason: 'failed',
    error: { message: 'exit 137' },
    lastEnd: { ...lastEnd, handed: [item, 'input-2'], inHistory: [item], failed: ['input-3'] },
  });
  expect(records()).toHaveLength(1);
  expect(records()[0]!.links.toSorted()).toEqual(['E:1', 'E:2', 'E:3', 'builder']);
  const batches = w.batches(id);
  expect(batches).toHaveLength(1);
  expect(batches[0]!.text).toContain('Undelivered: E:3.');
  expect(batches[0]!.text).toContain('Already in the conversation history: E:1. Send a new message to continue');
  expect(batches[0]!.text).toContain('probably not see E:2.');
  expect(batches[0]!.text).toContain('exit 137');
});
it('resumes an echoed instruction once and wakes the Router only for the finished reply', async () => {
  const { w, id, sessionId, records } = await setup();
  await w.started(id, { sessionId });
  const [original] = w.inputs(id, sessionId);
  w.device.emitAll(sessionId, [...claude.taken(original!.inputId), claude.text('working')]);
  await w.settle();
  w.device.crash();
  w.device.connect(w.sessions);
  await w.settle();
  await w.started(id, { sessionId });
  expect(records().map((row) => row.content.event)).toEqual(['recovered']);
  expect(w.batches(id)).toHaveLength(0);
  expect(w.inputs(id, sessionId).map((input) => input.text)).toEqual([original!.text, 'resume']);
  await w.turn(id, { sessionId, reply: 'finished' });
  expect(records().at(-1)).toMatchObject({ expects: 'reply', content: { reply: 'finished' } });
  expect(w.batches(id)).toHaveLength(1);
});
it.each(['interrupted', 'error'] as const)(
  'uses the native %s result to decide whether to wake the Router',
  async (end) => {
    const { w, id, sessionId, records, at } = await setup();
    await w.started(id, { sessionId });
    if (end === 'interrupted') {
      const input = w.inputs(id, sessionId)[0]!.inputId;
      w.device.emitAll(sessionId, claude.taken(input));
      await w.settle();
      expect(w.db.transaction((tx) => w.sessions.interrupt(tx, sessionId))).toBe('turn');
      await w.settle();
      w.device.emit(sessionId, claude.result({ inputs: [input], end }));
      await w.settle();
    } else {
      await w.turn(id, { sessionId, end, errorText: 'service unavailable' });
    }
    expect(records()).toMatchObject([{ expects: end === 'error' ? 'act' : 'info', content: { outcome: end } }]);
    if (end === 'error') expect(JSON.stringify(records()[0]!.content.error)).toContain('service unavailable');
    expect(w.batches(id)).toHaveLength(end === 'error' ? 1 : 0);
    await w.tick(6000);
    expect(workerState(w.sessions.get(sessionId)!, at).state).toBe('idle');
  },
);
it.each(['lost', 'released'])(
  'preserves the idle time when the process is %s and brings it back quietly',
  async (end) => {
    const { w, id, sessionId, records, at, append } = await setup(new ScriptedRouter(), 'claude', false, 60000);
    await w.started(id, { sessionId });
    await w.turn(id, { sessionId });
    await w.tick(6000);
    const before = records(),
      idle = workerState(w.sessions.get(sessionId)!, at);
    expect(idle.state).toBe('idle');
    if (end === 'lost') {
      w.device.crash();
      w.device.connect(w.sessions);
    } else {
      await w.tick(61000);
      expect(w.runner.of('stop', sessionId)).toHaveLength(1);
      w.device.emit(sessionId, claude.ended('stopped'));
    }
    await w.settle();
    expect(workerState(w.sessions.get(sessionId)!, at)).toEqual(idle);
    expect(records()).toEqual(before);
    if (end === 'lost') return;
    w.db.transaction((tx) =>
      messageWorker(testCtx(w), tx, id, { name: 'builder', message: 'again' }, append(), workerInput.message),
    );
    await w.settle();
    await w.started(id, { sessionId });
    expect(w.runner.of('start', sessionId)).toHaveLength(2);
    expect(records()).toEqual(before);
  },
);
it('links only the undelivered instruction on process failure and starts again on input', async () => {
  const { w, id, sessionId, records, at, append } = await setup();
  await w.started(id, { sessionId });
  const first = w.inputs(id, sessionId)[0]!;
  w.device.emitAll(sessionId, [...claude.taken(first.inputId), claude.text('working')]);
  await w.settle();
  let blocked = true;
  w.sessionsHost.claudeBlocked = () => blocked;
  const send = (entry: number) =>
    w.db.transaction((tx) =>
      messageWorker(testCtx(w), tx, id, { name: 'builder', message: 'again' }, entry, workerInput.message),
    );
  const entry = append();
  send(entry);
  await w.settle();
  w.device.fail(sessionId);
  blocked = false;
  await w.tick();
  expect(records()).toMatchObject([
    { expects: 'act', content: { event: 'ended', failed: ['E:' + entry], returnsOnMessage: true } },
  ]);
  expect(workerState(w.sessions.get(sessionId)!, at).state).toBe('error');
  send(append());
  await w.settle();
  await w.started(id, { sessionId });
  expect(workerState(w.sessions.get(sessionId)!, at).state).toBe('working');
  expect(w.runner.of('start', sessionId)).toHaveLength(2);
});
// FIRST stands for the Worker's first input (the setup's), OTHER for an input no entry is for.
const FIRST = '<first input>';
const OTHER = 'input-of-nobody';
const cases: [string, Record<string, unknown>, string | null][] = [
  ['started', {}, null],
  ['settled', {}, null],
  ['start_failed', { failed: [FIRST, OTHER], error: { code: 'server' } }, 'act'],
  ...['completed', 'interrupted', 'error'].map(
    (outcome, i) =>
      [
        'turn_ended',
        { ...end, outcome, error: outcome === 'error' ? 'broken' : null },
        ['reply', 'info', 'act'][i],
      ] as [string, Record<string, unknown>, string],
  ),
  ...[null, 'beyond_horizon', 'reset_unknown', 'rearm_cap'].map(
    (reason) =>
      [
        'turn_ended',
        {
          ...end,
          outcome: 'usage_limit',
          limit: { manual: !!reason, manualReason: reason, resetsAt: 'reset', continueAt: 'resume' },
        },
        reason ? 'act' : 'info',
      ] as [string, Record<string, unknown>, string],
  ),
  ['ended', { reason: 'failed', lastEnd: { ...lastEnd, stopRequested: true, handed: [FIRST] } }, null],
  ...['released', 'lost', 'halted', 'stopped'].map(
    (reason) =>
      ['ended', { reason, lastEnd: { ...lastEnd, handed: [OTHER] } }, null] as [string, Record<string, unknown>, null],
  ),
  ...['lost', 'halted', 'failed'].map(
    (reason) =>
      [
        'ended',
        { reason, lastEnd: { ...lastEnd, handed: [FIRST, OTHER], failed: [FIRST] }, error: { exitCode: 137 } },
        'act',
      ] as [string, Record<string, unknown>, string],
  ),
  ['recovered', { lostTasks: 2 }, 'info'],
  // One that cannot be retried switches the session instead (worker-switch.test.ts).
  ['recovery_failed', { retryable: true, inputs: [FIRST], reason: 'start_failed', error: { code: 'no' } }, 'act'],
  ['waiting', { wait: 'device_offline', waitSeq: 1, since: 'before', inputs: [FIRST] }, 'info'],
  ['resumed', { wait: 'usage_limit' }, 'info'],
  ...['input_unknown', 'input_failed'].flatMap((kind) =>
    [FIRST, OTHER].map(
      (input) => [kind, { input, error: { message: 'failure' } }, 'act'] as [string, Record<string, unknown>, string],
    ),
  ),
  ['future_event', {}, null],
];
it.each(cases)('%s %j -> %s', async (kind, written, expects) => {
  const { w, id, item, inject, records } = await setup();
  const payload = JSON.parse(JSON.stringify(written).replaceAll(JSON.stringify(FIRST), JSON.stringify(item)));
  w.twice = true;
  await inject(kind, payload);
  expect(records()).toHaveLength(expects ? 1 : 0);
  expect(w.batches(id)).toHaveLength(expects === 'reply' || expects === 'act' ? 1 : 0);
  if (kind === 'future_event') expect(w.logs.some((l) => l.fields?.kind === kind)).toBe(true);
  if (!expects) return;
  const record = records()[0]!;
  expect(record.expects).toBe(expects);
  if (kind === 'turn_ended')
    expect(record.content).toMatchObject({
      outcome: payload.outcome,
      reply: end.reply,
      contextUsage: end.contextUsage,
      git: end.git,
      backgroundTasks: 2,
      sessionNumber: 1,
      ...(payload.limit ? { limit: payload.limit } : {}),
      ...(payload.error ? { error: payload.error } : {}),
    });
  else {
    expect(record.content.event).toBe(kind);
    if (['input_unknown', 'input_failed'].includes(kind)) expect(record.content.automatic).toBe(payload.input === OTHER);
    if (kind === 'recovery_failed')
      expect(record.content).toMatchObject({ retryable: payload.retryable, error: payload.error });
    if (kind === 'ended')
      expect(record.content).toMatchObject({
        handed: ['E:1'],
        error: payload.error,
        resendHanded: true,
        returnsOnMessage: payload.reason === 'failed',
      });
    if (kind === 'waiting')
      expect(record.content).toMatchObject({ wait: payload.wait, since: payload.since, waitSeq: payload.waitSeq });
    if (kind === 'recovered') expect(record.content.lostTasks).toBe(2);
    if (kind === 'start_failed') expect(record.content).toMatchObject({ error: payload.error, sessionUnusable: true });
    const linked = ['ended', 'waiting', 'recovery_failed', 'start_failed'].includes(kind) || payload.input === item;
    expect(record.links.filter((s) => s.startsWith('E:'))).toEqual(linked ? ['E:1'] : []);
  }
});
it('joins all entries of the input, inferred links and only successful Task calls in this turn', async () => {
  const { w, id, sessionId, item, inject, records, append } = await setup();
  const second = append();
  recordWorkerInput(w.db, id, second, sessionId, item);
  append('worker.call', sessionId, 1, ['builder', 'T3', 'T5']);
  append('worker.call', sessionId, 2, ['T9']);
  append('worker.call', sessionId, 1, ['T10'], true);
  await inject('turn_ended', { ...end, inputs: [item, OTHER], inferred: [item] });
  expect(records()[0]).toMatchObject({
    turn: 1,
    sessionId,
    content: { tasks: [{ action: 'drop_task', ids: ['T3', 'T5'] }], inferred: ['E:1', 'E:2'], unattributed: false },
  });
  expect(records()[0]?.links).toEqual(expect.arrayContaining(['E:1', 'E:2', 'builder', 'T3', 'T5']));
  await inject('turn_ended', { ...end, turn: 2, inputs: [item], unattributed: [item] });
  expect(records()[1]?.links.filter((l) => l.startsWith('E:'))).toEqual([]);
  expect(records()[1]?.content).toMatchObject({ tasks: [{ action: 'drop_task', ids: ['T9'] }], unattributed: true });
});
it('matches the resumed wait by session and wait sequence after restart', async () => {
  const { w, id, sessionId, records, inject } = await setup();
  await inject('waiting', { wait: 'device_offline', waitSeq: 1, inputs: [], since: 'a' });
  await inject('waiting', { wait: 'claude_halted', waitSeq: 2, inputs: [], since: 'a' });
  w.restart();
  await inject('resumed', { wait: 'claude_halted', waitSeq: 2 });
  expect(records().at(-1)?.links).toContain('E:' + records()[1]?.seq);
  expect(w.batches(id)).toHaveLength(0);
});
it.each(['archived', 'replaced', 'ended'])('ignores events when %s', async (status) => {
  const { w, id, inject, records, at } = await setup();
  if (status === 'archived') archiveWorker(w.host, w.db, id, 'builder');
  if (status === 'replaced') w.db.update(crdWorkerSessions).set({ endedAt: at }).run();
  if (status === 'ended') updateCoordinator(w.db, id, { status: 'ended' });
  await inject('turn_ended', end);
  expect(records()).toEqual([]);
});
it.each(['rejected', 'process failed'])(
  'records a real recovery input with no coordinator entry: %s',
  async (which) => {
    const { w, id, sessionId, records } = await setup(null);
    await w.started(id, { sessionId });
    w.device.emitAll(sessionId, claude.turn({ reply: 'work' }).slice(0, 1));
    await w.settle();
    w.device.crash();
    w.device.connect(w.sessions);
    await w.settle();
    w.runner.next('send', fail(which === 'rejected' ? 'invalid_input' : 'dispatcher_offline'));
    await w.started(id, { sessionId });
    expect(w.inputs(id, sessionId).at(-1)?.text).toBe('resume');
    if (which === 'process failed') {
      w.device.fail(sessionId);
      await w.settle();
      const ended = w.handled.findLast((e) => e.kind === 'ended' && e.sessionId === sessionId && e.reason === 'failed');
      if (ended?.kind !== 'ended') throw new Error('missing failed end');
      expect(ended.lastEnd.handed).toEqual([]);
      expect(ended.lastEnd.failed).toHaveLength(1);
      expect(w.sessions.input(sessionId, ended.lastEnd.failed[0]!)).toMatchObject({
        origin: 'auto_resume',
        delivery: 'failed',
      });
    }
    const last = records().at(-1)!;
    expect(last.content.event).toBe(which === 'rejected' ? 'input_failed' : 'ended');
    expect(last.expects).toBe('act');
    expect(last.links.filter((l) => l.startsWith('E:'))).toEqual([]);
    if (which === 'rejected') expect(last.content.automatic).toBe(true);
  },
);
it.each([true, false])('keeps the failed instruction independently of handed inputs (%s)', async (handed) => {
  const { w, id, sessionId, item, append, inject, records } = await setup();
  const second = append();
  recordWorkerInput(w.db, id, second, sessionId, 'input-2');
  await inject('ended', {
    reason: 'failed',
    error: { message: 'exit 137' },
    lastEnd: { ...lastEnd, failed: ['input-2'], handed: handed ? [item] : [] },
  });
  const refs = handed ? ['E:1'] : [];
  expect(records()[0]).toMatchObject({
    expects: 'act',
    links: ['builder', 'E:2', ...refs],
    content: {
      failed: ['E:2'],
      handed: refs,
      error: { message: 'exit 137' },
      returnsOnMessage: true,
      resendHanded: handed,
    },
  });
});
it.each([1, 30001])('a working Claude session pauses for %i ms and resumes itself', async (ms) => {
  const { w, id, sessionId, records } = await setup();
  await w.started(id, { sessionId });
  await w.turn(id, { sessionId, reply: 'working in background', background: 2 });
  const before = records().length,
    batches = w.batches(id).length;
  await w.settle();
  w.device.halt();
  await w.settle();
  await w.tick(ms);
  expect(workerState(w.sessions.get(sessionId)!, w.clock.now().toISOString()).state).toBe(
    ms > 30000 ? 'waiting_system' : 'working',
  );
  if (ms > 30000)
    expect(records().at(-1)?.content).toMatchObject({
      event: 'waiting',
      wait: 'claude_halted',
      since: expect.any(String),
    });
  w.device.unhalt();
  await w.tick();
  await w.started(id, { sessionId });
  expect(
    records()
      .slice(before)
      .map((e) => e.content.event),
  ).toEqual(ms > 30000 ? ['waiting', 'resumed', 'recovered'] : ['recovered']);
  expect(w.batches(id)).toHaveLength(batches);
  expect(workerState(w.sessions.get(sessionId)!, w.clock.now().toISOString()).state).toBe('working');
});
it.each([
  ['started', false],
  ['completed', true],
] as const)('after a device crash, request only missing Codex inputs (steer %s)', async (_, recorded) => {
  const { w, id, sessionId, append, records } = await setup(new ScriptedRouter(), 'codex');
  w.device.emit(sessionId, codex.started());
  await w.settle();
  w.device.emit(sessionId, codex.turnStarted());
  const echo = (method: string, index: number) => {
    const { inputId: clientId, text } = w.inputs(id, sessionId)[index]!;
    const item = { type: 'userMessage', id: 'item-' + index, clientId, content: [{ type: 'text', text }] };
    const params = { threadId: 'codex-thread', turnId: 'turn-1', item };
    w.device.emit(sessionId, { name: 'session.message', payload: { message: { method, params } } });
  };
  echo('item/started', 0);
  echo('item/completed', 0);
  await w.settle();
  const second = append();
  w.db.transaction((tx) =>
    messageWorker(testCtx(w), tx, id, { name: 'builder', message: 'and this' }, second, workerInput.message),
  );
  await w.settle();
  echo('item/started', 1);
  if (recorded) echo('item/completed', 1);
  await w.settle();
  w.device.crash();
  w.device.connect(w.sessions);
  await w.settle();
  w.device.emit(sessionId, codex.started());
  await w.settle();
  expect(
    records()
      .filter((row) => row.expects === 'act')
      .map((row) => row.links),
  ).toEqual(recorded ? [] : [['builder', 'E:' + second]]);
  expect(w.batches(id)).toHaveLength(recorded ? 0 : 1);
  expect(w.inputs(id, sessionId).map((input) => input.text)).toEqual(['go', 'and this', 'resume']);
});
it('attributes neither Codex instruction when the second arrives mid-turn', async () => {
  const { w, id, sessionId, append, records } = await setup(new ScriptedRouter(), 'codex');
  w.device.emit(sessionId, codex.started());
  await w.settle();
  w.device.emit(sessionId, codex.turnStarted());
  await w.settle();
  w.db.transaction((tx) =>
    messageWorker(testCtx(w), tx, id, { name: 'builder', message: 'and this' }, append(), workerInput.message),
  );
  await w.settle();
  w.device.emitAll(sessionId, [codex.agentMessage('both', 'final_answer'), codex.turnCompleted()]);
  await w.settle();
  expect(records()[0]).toMatchObject({
    expects: 'reply',
    links: ['builder'],
    content: { reply: 'both', unattributed: true },
  });
  expect(w.batches(id)).toHaveLength(1);
});
it('a failed start accounts for both queued inputs in one action and leaves the worker unusable', async () => {
  const { w, id, at, sessionId, append, records } = await setup(new ScriptedRouter(), 'claude', true);
  w.db.transaction((tx) =>
    messageWorker(testCtx(w), tx, id, { name: 'builder', message: 'another' }, append(), workerInput.message),
  );
  w.runner.pending('start')[0]!.resolve(fail('cwd_not_found', 'gone'));
  await w.settle();
  expect(records()).toMatchObject([
    {
      expects: 'act',
      links: ['builder', 'E:1', 'E:2'],
      content: { event: 'start_failed', error: { message: 'gone' }, sessionUnusable: true },
    },
  ]);
  expect(workerState(w.sessions.get(sessionId)!, at).state).toBe('error');
  expect(w.batches(id)).toHaveLength(1);
});
it.each([1, 26])('uses the quota observation with a reset %i hours away', async (hours) => {
  const { w, id, at, sessionId, records } = await setup();
  await w.started(id, { sessionId });
  const resets = new Date(Date.parse(at) + hours * 3600000);
  w.device.emit(sessionId, claude.rateLimit(resets));
  await w.turn(id, { sessionId, end: 'usage_limit' });
  expect(records()[0]).toMatchObject({
    expects: hours === 1 ? 'info' : 'act',
    content: {
      limit: {
        manual: hours !== 1,
        resetsAt: resets.toISOString(),
        manualReason: hours === 1 ? null : 'beyond_horizon',
      },
    },
  });
  expect(workerState(w.sessions.get(sessionId)!, at).state).toBe('waiting_system');
  expect(w.batches(id)).toHaveLength(hours === 1 ? 0 : 1);
  if (hours === 1) {
    await w.tick(3660000);
    expect(records().at(-1)).toMatchObject({ expects: 'info', content: { event: 'resumed', wait: 'usage_limit' } });
    expect(workerState(w.sessions.get(sessionId)!, at).state).toBe('working');
  }
});
it.each(['dead', 'recent'])('recovers lost background work or reports why it could not: %s', async (which) => {
  const { w, id, sessionId, records, at, append } = await setup();
  await w.started(id, { sessionId });
  await w.turn(id, { sessionId, background: 2 });
  const before = records().length;
  const state = () => workerState(w.sessions.get(sessionId)!, at).state;
  if (which === 'dead') w.runner.next('start', fail('cwd_not_found', 'gone'));
  w.device.crash();
  w.device.connect(w.sessions);
  await w.settle();
  const send = () =>
    w.db.transaction((tx) =>
      messageWorker(testCtx(w), tx, id, { name: 'builder', message: 'again' }, append(), workerInput.message),
    );
  if (which === 'dead') {
    // It cannot come back: a new session takes its place, for the Router to know (10a).
    expect(records().slice(before)).toMatchObject([
      { expects: 'info', content: { event: 'session_switched', reason: 'dead', error: { message: 'gone' } } },
    ]);
    expect(state()).toBe('error');
    send();
    expect(w.runner.of('send', sessionId)).toHaveLength(1);
    return;
  }
  expect(state()).toBe('working');
  await w.started(id, { sessionId });
  expect(records().slice(before)).toMatchObject([{ expects: 'info', content: { event: 'recovered', lostTasks: 2 } }]);
  const input = w.inputs(id, sessionId).at(-1)!;
  w.device.emitAll(sessionId, [...claude.taken(input.inputId), claude.text('again')]);
  await w.settle();
  w.device.crash();
  w.device.connect(w.sessions);
  await w.settle();
  expect(records().at(-1)).toMatchObject({
    expects: 'act',
    content: { event: 'recovery_failed', reason: 'resumed_recently', returnsOnMessage: true },
  });
  expect(state()).toBe('idle');
  send();
  await w.settle();
  await w.started(id, { sessionId });
  expect(state()).toBe('working');
});
it.each(['device_offline', 'claude_halted'])(
  'keeps an instruction sent to an idle worker waiting for %s',
  async (reason) => {
    const { w, id, sessionId, records, at, append } = await setup();
    await w.started(id, { sessionId });
    await w.turn(id, { sessionId });
    await w.tick(6000);
    const before = records().length;
    const state = () => workerState(w.sessions.get(sessionId)!, at);
    if (reason === 'device_offline') w.device.disconnect();
    else w.device.halt();
    await w.settle();
    expect(state().state).toBe('idle');
    const entry = append();
    w.db.transaction((tx) =>
      messageWorker(testCtx(w), tx, id, { name: 'builder', message: 'again' }, entry, workerInput.message),
    );
    await w.settle();
    await w.tick(100);
    expect(state().state).not.toBe('waiting_system');
    expect(records()).toHaveLength(before);
    await w.tick(30001);
    expect(state().state).toBe('waiting_system');
    const wait = records().at(-1)!;
    expect(wait).toMatchObject({
      expects: 'info',
      links: ['builder', 'E:' + entry],
      content: { event: 'waiting', wait: reason },
    });
    if (reason === 'device_offline') w.device.connect(w.sessions);
    else w.device.unhalt();
    await w.tick();
    if (reason === 'claude_halted') await w.started(id, { sessionId });
    expect(records().slice(before)).toContainEqual(
      expect.objectContaining({
        links: ['builder', 'E:' + wait.seq],
        content: expect.objectContaining({ event: 'resumed', wait: reason }),
      }),
    );
    expect(w.inputs(id, sessionId).map((i) => i.text)).toEqual(['go', 'again']);
  },
);

// issue-on-sessions.md「对外接口」: an onEvent user claims the kinds it does not know instead of throwing. The
// request events (A3a) only come from sessions that ask about their requests, which a coordinator's never are.
it.each(['request', 'request_closed', 'input_delivered'])('a %s event is claimed and logged, nothing recorded', async (kind) => {
  const { w, inject, records, sessionId } = await setup();
  const before = records().length;
  await inject(kind, { request: 'req', input: 'input-x' });
  expect(records()).toHaveLength(before);
  expect(w.logs).toContainEqual(
    expect.objectContaining({ level: 'warn', message: 'unknown worker session event', fields: { kind, sessionId } }),
  );
  expect(w.client.prepare("SELECT count(*) AS n FROM as_outbox WHERE kind = ? AND state = 'ready'").get(kind)).toEqual({ n: 0 });
});
