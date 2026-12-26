import { expect, it } from '@vibench/test-kit';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { composeReply } from '@vibench/prompts';
import { asReplicaSessions } from '@vibench/sessions';
import { sessions } from '../src/db/schema.ts';
import { withFacts } from '../src/domain/issue-sessions/facts.ts';
import { byEngine } from './support/differences.ts';
import { checkUsageLimits, givenTexts, runEngine, startedBy, startsWhenOnDevice } from './support/engine.ts';
import fixture from './fixtures/usage-limit-hit.json';
import { startTestServer, startSession, getIssue, getItems, waitFor, type TestServer, removeAfter } from './support/harness.ts';
const PROMPT = composeReply({ kind: 'usage_limit_continue' });
async function setup(input = {}, overrides = {}) {
  const server = await startTestServer(overrides, undefined, { usageLimit: { random: () => 0.5 } });
  server.clock.freeze();
  const run = await startSession(server, input);
  // The session's first words are a session.send too on the device engine: what is counted starts after them.
  return { server, ...run, base: run.dispatcher.commandsNamed('session.send').length };
}
/** The session.send commands after the session's first words. */
const sent = (s: Setup) => s.dispatcher.commandsNamed('session.send').slice(s.base);
type Setup = Awaited<ReturnType<typeof setup>>;
async function emit(s: Setup, message: Record<string, unknown>) {
  const event = s.dispatcher.emitMessage(s.sessionId, message);
  await s.dispatcher.waitForAck(s.sessionId, event.seq);
}
async function hit(s: Setup, resetMs = 300_000, observe = true) {
  if (observe) await emit(s, { ...fixture['85'], rate_limit_info: { ...fixture['85'].rate_limit_info, resetsAt: (s.server.clock.now().getTime() + resetMs) / 1000 } });
  await emit(s, fixture['94']);
  await emit(s, fixture['95']);
  return getIssue(s.server, s.issue.id);
}
/** Time passes with the dispatcher pinging as it does every 20 seconds. */
async function tick(s: Setup, ms = 400_000) { s.server.clock.advance(ms); if (!s.dispatcher.closed) await s.dispatcher.heartbeat(); await checkUsageLimits(s.server, s.dispatcher); }
async function ended(s: Setup) {
  // A Dispatcher that said it is leaving gets nothing more on the device engine until it is back: the process is lost there.
  const e = s.dispatcher.emit('event.session.ended.lost', { sessionId: s.sessionId });
  await s.dispatcher.waitForAck(s.sessionId, e.seq);
}
async function guard(s: Setup, state: 'halted' | 'clear') {
  s.dispatcher.send({ kind: 'claude.guard', guard: { state, reason: state, changedAt: s.server.clock.now().toISOString() } });
  await waitFor(async () => (await s.server.api.get('/api/devices')).body.devices[0].claudeGuard.state === state);
}
const postContinue = (s: Setup) => s.server.api.post(`/api/sessions/${s.sessionId}/continue`);
const row = (s: Setup) => withFacts(s.server.runtime.db, s.server.runtime.db.select().from(sessions).where(eq(sessions.id, s.sessionId)).get()!);
async function activities(s: Setup) { return (await s.server.api.get(`/api/issues/${s.issue.id}/activities`)).body.activities as any[]; }
const starts = (s: Setup) => s.dispatcher.commandsNamed('session.start');
/** What a tick or an answer set going on the device reaches the server a moment later: waits for the Issue to read so. */
async function becomes(s: Setup, ok: (issue: any) => boolean, what: string) {
  return waitFor(async () => { const issue = await getIssue(s.server, s.issue.id); return ok(issue) ? issue : undefined; }, what);
}

it('A1/A2/A3: real hit creates quota outcome, attention, snapshot and persisted schedule; empty results do not end it', async () => {
  const s = await setup();
  // An empty turn of claude's own handles nothing: the first words still wait for theirs.
  await emit(s, fixture['98']);
  expect((await getIssue(s.server, s.issue.id)).run.session.busy).toBe(true);
  await emit(s, { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'done' });
  await emit(s, fixture['94']);
  expect((await getIssue(s.server, s.issue.id)).run.session.busy).toBe(false);
  const issue = await hit(s);
  expect(issue.run).toMatchObject({ status: 'usage_limited', errorText: fixture['95'].result, attention: { reason: 'usage_limit' } });
  expect(issue.run.session.usageLimit).toMatchObject({ phase: 'waiting', window: 'five_hour', continueAt: new Date(s.server.clock.now().getTime() + 360_000).toISOString() });
  expect(issue.run.session.usageLimit).not.toHaveProperty('rearms');
  expect((await getItems(s.server, s.sessionId)).at(-1)).toMatchObject({ kind: 'turn_end', outcome: 'usage_limit', errorText: fixture['95'].result, limit: { window: 'five_hour', resetsAt: issue.run.session.usageLimit.resetsAt } });
  expect((await activities(s)).some(a => a.kind === 'usage_limit' && a.data.continueAt === issue.run.session.usageLimit.continueAt)).toBe(true);
  await emit(s, fixture['98']);
  expect((await getIssue(s.server, s.issue.id)).run.session.usageLimit).toEqual(issue.run.session.usageLimit);
  expect((await getIssue(s.server, s.issue.id)).run.attention.reason).toBe('usage_limit');
});
it('A1: fallback classification by the text of the result', async () => {
  const s = await setup();
  for (const [text, outcome, status] of [
    ['ordinary failure', 'error', 'error'],
    ['Your organization has run out of credits', 'error', 'error'],
    ["You've hit your session limit", 'usage_limit', 'usage_limited'],
    ["You've reached your weekly limit", 'usage_limit', 'usage_limited'],
  ] as const) {
    await emit(s, { type: 'result', subtype: 'success', is_error: true, result: text });
    expect((await getItems(s.server, s.sessionId)).at(-1).outcome, text).toBe(outcome);
    expect((await getIssue(s.server, s.issue.id)).run.status, text).toBe(status);
    expect((await s.server.api.post(`/api/sessions/${s.sessionId}/messages`, { text: 'again' })).status).toBe(201);
    await becomes(s, i => i.run.status === 'running', 'the next turn');
  }
});
it('A2: a pending question outranks quota attention', async () => {
  const s = await setup();
  const e = s.dispatcher.emit('event.session.request.question', { sessionId: s.sessionId });
  await s.dispatcher.waitForAck(s.sessionId, e.seq);
  expect((await hit(s)).run.attention.reason).toBe('question');
});
it('A4: a reset beyond the horizon, or none known, waits for a person; the latest observation counts, not an older rejection', async () => {
  const s = await setup();
  expect((await hit(s, 25 * 3600_000)).run.session.usageLimit).toMatchObject({ continueAt: null, manualReason: 'beyond_horizon' });
  await tick(s, 30 * 3600_000);
  expect(sent(s)).toHaveLength(0);
  await emit(s, { ...fixture['85'], rate_limit_info: { ...fixture['85'].rate_limit_info, status: 'allowed' } });
  await emit(s, fixture['95']);
  expect(row(s).usageLimit).toMatchObject({ resetsAt: null, continueAt: null, manualReason: 'reset_unknown' });
  expect((await getIssue(s.server, s.issue.id)).run.session.usageLimit).toMatchObject({ continueAt: null, manualReason: 'reset_unknown' });
  await tick(s, 30 * 3600_000);
  expect(sent(s)).toHaveLength(0);
});
it('A5/A12: automatic send only after due time, with exact prompt, provenance and activity; shelving only clears attention, a new hit restores it', async () => {
  const s = await setup(); await hit(s);
  await tick(s, 359_999); expect(sent(s)).toHaveLength(0);
  await tick(s, 1);
  expect((await waitFor(() => sent(s)[0], 'the continue')).payload.text).toBe(PROMPT);
  expect((await becomes(s, i => i.run.status === 'running' && i.run.attention === null, 'the issue running')).run).toMatchObject({ session: { usageLimit: { phase: 'continuing' } } });
  await waitFor(async () => (await getItems(s.server, s.sessionId)).at(-1)?.delivery === 'delivered', 'delivered');
  expect((await getItems(s.server, s.sessionId)).at(-1)).toMatchObject({ text: PROMPT, origin: 'usage_limit_auto', delivery: 'delivered' });
  await waitFor(async () => (await activities(s)).some(a => a.kind === 'usage_limit_continued' && a.data.by === 'auto' && !a.data.resumed) || undefined, 'the activity');
  const before = (await hit(s)).run;
  expect(before.attention.reason).toBe('usage_limit');
  expect((await s.server.api.post(`/api/issues/${s.issue.id}/shelve`)).status).toBe(200);
  expect((await getIssue(s.server, s.issue.id)).run).toMatchObject({ attention: null, session: { usageLimit: before.session.usageLimit } });
  await tick(s); expect(sent(s)).toHaveLength(2);
  expect((await hit(s)).run.attention.reason).toBe('usage_limit');
});
it('A6: shutdown retains wait, avoids idle recovery, resumes with exact prompt when due', async () => {
  const s = await setup(); await hit(s); await ended(s);
  expect(s.dispatcher.commandsNamed('session.start')).toHaveLength(1);
  expect((await activities(s)).filter(a => a.kind === 'session_interrupted').every(a => !a.data.notResumed)).toBe(true);
  await tick(s);
  const resumed = await waitFor(() => starts(s)[1], 'the resume');
  // The old way starts with the continue as its first words; on the device they go as the input after the start.
  expect(resumed.payload).toMatchObject({ resume: { agent: 'claude', agentSessionId: row(s).agentSessionId } });
  await startsWhenOnDevice(s.server, s.dispatcher, s.sessionId);
  await waitFor(() => givenTexts(s.dispatcher, s.sessionId).at(-1) === PROMPT || undefined, 'the continue as the first words');
});
it('A7/A15: offline, a manual continue is refused and leaves issue and wait intact; reconnect and overdue wakeup keep quota schedule', async () => {
  const s = await setup(); const { status, session: { usageLimit: before } } = (await hit(s)).run;
  await s.dispatcher.close();
  expect((await postContinue(s)).body.error.code).toBe('dispatcher_offline');
  await tick(s, 3 * 3600_000);
  expect((await getIssue(s.server, s.issue.id)).run).toMatchObject({ status, session: { usageLimit: before } });
  // The Dispatcher is a new process: what ran there is gone.
  s.dispatcher = await s.server.connectDispatcher({ restarted: true });
  expect(starts(s)).toHaveLength(0);
  await tick(s, 0); await waitFor(() => starts(s).length === 1 || undefined, 'the resume');
});
it('A7: server restart persists wait and sends on first overdue check', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-limit-')); removeAfter(dir);
  const s = await setup({}, { dbPath: join(dir, 'db.sqlite') });
  const before = (await hit(s)).run.session.usageLimit;
  await s.dispatcher.close();
  await s.server.runtime.close();
  s.server.runtime.close = async () => {}; // harness cleanup is already satisfied.
  const next = await startTestServer({ dbPath: join(dir, 'db.sqlite') }, undefined, { usageLimit: { random: () => 0.5 } });
  expect((await getIssue(next, s.issue.id)).run.session.usageLimit).toEqual(before);
  const dispatcher = await next.connectDispatcher({ restarted: true });
  next.clock.advance(3600_000); await dispatcher.heartbeat(); await checkUsageLimits(next, dispatcher);
  await waitFor(() => dispatcher.commandsNamed('session.start')[0], 'the resume');
  await startsWhenOnDevice(next, dispatcher, s.sessionId);
  await waitFor(() => givenTexts(dispatcher, s.sessionId).at(-1) === PROMPT || undefined, 'the continue as the first words');
});
it('A8: auto continuation rearms twice with lower bounds, then stops', async () => {
  const s = await setup(); await hit(s);
  for (let i = 1; i <= 3; i++) {
    await tick(s, 400_000);
    const issue = await hit(s, -100_000);
    expect(row(s).usageLimit?.rearms).toBe(i);
    if (i < 3) expect(Date.parse(issue.run.session.usageLimit.continueAt) - s.server.clock.now().getTime()).toBe(i === 1 ? 60_000 : 300_000);
    else expect(issue.run.session.usageLimit).toMatchObject({ continueAt: null, manualReason: 'rearm_cap' });
  }
  await tick(s); expect(sent(s)).toHaveLength(3);
});
it('A9/A10: manual continue before reset resets rearm count; cancel is one-way for this wait and pushes a newer issue, manual continue remains available; bodies are empty and strict', async () => {
  const s = await setup(); await hit(s);
  const path = `/api/sessions/${s.sessionId}/auto-continue/cancel`;
  for (const refused of [path, `/api/sessions/${s.sessionId}/continue`]) expect((await s.server.api.post(refused, { text: 'injected' })).status).toBe(400);
  const result = await postContinue(s); expect(result.status).toBe(200); expect(result.body.issue.run.session.usageLimit).toBeNull();
  expect(givenTexts(s.dispatcher, s.sessionId).at(-1)).toBe(PROMPT);
  expect(sent(s)).toHaveLength(1);
  expect((await getItems(s.server, s.sessionId)).findLast((item: any) => item.kind === 'user_message')).toMatchObject({ origin: 'usage_limit_manual' });
  const before = await hit(s); expect(row(s).usageLimit?.rearms).toBe(0);
  const cancelled = (await s.server.api.post(path)).body.issue;
  expect(cancelled.run.session.usageLimit).toMatchObject({ continueAt: null, manualReason: 'cancelled' });
  expect(cancelled.revision > before.revision).toBe(true);
  expect((await s.server.api.post(path)).body.error.code).toBe('no_auto_continue');
  await tick(s); expect(sent(s)).toHaveLength(1);
  expect((await postContinue(s)).status).toBe(200);
});
// B9 C-gap: no Agent session to resume (as the old rows could have it; the device's copy says it here).
it('A9: with the process gone, a manual continue needs a recoverable context, resumes it and resets rearm count', async () => {
  const s = await setup(); await hit(s); await ended(s);
  await waitFor(() => row(s).status === 'interrupted' || undefined, 'the session interrupted');
  const { agentSessionId } = row(s);
  const copy = (id: string | null) => s.server.runtime.db.update(asReplicaSessions).set({ agentSessionId: id }).where(eq(asReplicaSessions.id, s.sessionId)).run();
  copy(null);
  expect((await postContinue(s)).body.error.code).toBe('session_not_running');
  expect(row(s).usageLimit?.phase).toBe('waiting');
  copy(agentSessionId);
  const result = await startedBy(s.server, postContinue(s), s.dispatcher); expect(result.status).toBe(200); expect(result.body.issue.run.session.usageLimit).toBeNull();
  // A resume's first words are an input after the start.
  expect(givenTexts(s.dispatcher, s.sessionId).at(-1)).toBe(PROMPT);
  expect(starts(s)).toHaveLength(2);
  expect((await getItems(s.server, s.sessionId)).findLast((item: any) => item.kind === 'user_message')).toMatchObject({ origin: 'usage_limit_manual' });
  await hit(s); expect(row(s).usageLimit?.rearms).toBe(0);
});
for (const actions of [['message', 'accept'], ['retry'], ['resume', 'cancel']]) {
  it(`A11: ${actions.join(', ')} ends wait`, async () => {
    const s = await setup();
    s.dispatcher.on('session.stop', () => { s.dispatcher.emit('event.session.ended.stopped', { sessionId: s.sessionId }); return { kind: 'result', name: 'session.stop', ok: true, payload: {} }; });
    const text = '  user input\n';
    for (const action of actions) {
      expect((await hit(s)).run.session.usageLimit, action).not.toBeNull();
      expect(row(s).usageLimit?.rearms, action).toBe(0);
      let response;
      if (action === 'message') response = await s.server.api.post(`/api/sessions/${s.sessionId}/messages`, { text });
      if (action === 'retry') response = await startedBy(s.server, s.server.api.post(`/api/issues/${s.issue.id}/start`), s.dispatcher);
      // A session starts again with the user's words (resume-without-text).
      if (action === 'resume') { await ended(s); response = await startedBy(s.server, s.server.api.post(`/api/sessions/${s.sessionId}/resume`, { text }), s.dispatcher); }
      if (action === 'accept' || action === 'cancel') response = await s.server.api.post(`/api/issues/${s.issue.id}/${action}`);
      expect(response!.status, action).toBeLessThan(300);
      expect((await getIssue(s.server, s.issue.id)).run.session.usageLimit, action).toBeNull();
      const count = s.dispatcher.commands.length; await tick(s); expect(s.dispatcher.commands, action).toHaveLength(count);
      if (action === 'message') expect(sent(s)[0]?.payload.text).toBe(text);
    }
  });
}
it('A13: halt cancels auto wait permanently; manual blocked until clear', async () => {
  const s = await setup(); await hit(s); await guard(s, 'halted');
  // The old way makes the wait one for a person; the device keeps it, and goes on once Claude is back.
  expect((await getIssue(s.server, s.issue.id)).run.session.usageLimit).toMatchObject(byEngine('claude-halt-resumes', { legacy: { continueAt: null, manualReason: 'halted' }, device: { phase: 'waiting', manualReason: null } }));
  expect((await postContinue(s)).body.error.code).toBe('claude_halted');
  await guard(s, 'clear'); await tick(s);
  const continues = byEngine('claude-halt-resumes', { legacy: 0, device: 1 });
  await waitFor(() => sent(s).length === continues || undefined, `${continues} continues`);
  // Paused already when it hits: the same.
  await guard(s, 'halted');
  expect((await hit(s)).run.session.usageLimit).toMatchObject({ phase: 'waiting', manualReason: null });
  await tick(s, 30 * 3600_000); expect(sent(s)).toHaveLength(continues);
});
for (const by of ['auto', 'manual']) for (const failure of ['send', 'timeout', 'resume']) {
  it(`A15: ${by} ${failure} failure becomes error and never retries`, async () => {
    const s = await setup(); await hit(s);
    const name = failure === 'resume' ? 'session.start' : 'session.send';
    if (failure === 'resume') await ended(s);
    if (failure === 'timeout') s.dispatcher.timeOut(name);
    // A code whose detail is raw text (claude's stderr): internal_error has none since ri-tcc-back.
    else s.dispatcher.on(name, () => ({ kind: 'result', name, ok: false, error: { code: 'spawn_failed', message: 'failed', detail: ' original failure\n' } }));
    const response = by === 'auto' ? (await tick(s), undefined) : await postContinue(s);
    const issue = await becomes(s, i => i.run.status === 'error', 'the issue in error');
    expect(issue.run).toMatchObject({ status: 'error', attention: { reason: 'error' }, session: { usageLimit: null } });
    expect(issue.run.errorText).toBeTruthy();
    if (failure !== 'timeout') expect(issue.run.errorText).toBe(' original failure\n');
    // A message is answered once its item is there, and what happens to it later is pushed (message-at-item).
    if (response) { if (failure === 'resume') expect(response.body.startError.detail).toBe(' original failure\n'); else if (byEngine('message-at-item', { legacy: true, device: false })) expect(response.status).toBeGreaterThanOrEqual(400); else expect(response.status).toBe(200); }
    const count = s.dispatcher.commands.length; await tick(s); expect(s.dispatcher.commands).toHaveLength(count);
  });
}
it('A16: Codex errors never create Claude quota waits', async () => {
  const s = await setup({ agent: 'codex', model: 'gpt-6.1-sol' });
  await emit(s, { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'failed', error: { message: fixture['95'].result } } } });
  expect((await getIssue(s.server, s.issue.id)).run.session.usageLimit).toBeNull();
});
it('a manual continue is refused while the automatic one is on its way; ordinary running issue is refused', async () => {
  const s = await setup(); expect((await postContinue(s)).body.error.code).toBe('not_usage_limited');
  await hit(s); const release = s.dispatcher.hold('session.send');
  s.server.clock.advance(400_000); await s.dispatcher.heartbeat(); const auto = checkUsageLimits(s.server, s.dispatcher);
  await s.dispatcher.waitForCommand('session.send', s.base);
  // The device continues on its own and tells the server after. A manual one in between is taken as well (server-api.md).
  await waitFor(() => row(s).usageLimit?.phase === 'continuing' || undefined, 'the server to know of the continue');
  expect((await postContinue(s)).body.error.code).toBe('continue_in_progress');
  release(); await auto; expect(sent(s)).toHaveLength(1);
});

it('A11: executing a plan clears the planning wait and superseded continues are refused', async () => {
  const { emitPlan, planVersionPath } = await import('./support/plans.ts');
  const s = await setup({ planMode: true });
  emitPlan(s.dispatcher, s.sessionId, { input: { plan: 'Test plan', planFilePath: '/tmp/plan.md' } });
  await s.dispatcher.waitForAck(s.sessionId, 2);
  expect((await hit(s)).run.attention.reason).toBe('plan');
  s.dispatcher.on('session.stop', () => { s.dispatcher.emit('event.session.ended.stopped', { sessionId: s.sessionId }); return { kind: 'result', name: 'session.stop', ok: true, payload: {} }; });
  const response = await startedBy(s.server, s.server.api.post(`${await planVersionPath(s.server, s.issue.id)}/execute`, {}), s.dispatcher);
  expect(response.status).toBe(200);
  expect(response.body.startError).toBeNull();
  expect(row(s).usageLimit).toBeNull();
  expect((await postContinue(s)).body.error.code).toBe('session_superseded');
  const count = s.dispatcher.commands.length; await tick(s); expect(s.dispatcher.commands).toHaveLength(count);
});
for (const by of ['manual']) {
  // Only the manual one: the automatic continue has no Server preflight, the device starts the session itself
  // (usage-continue-by-device).
  it(`A15: ${by} resume preflight failure preserves wait, next automatic round can retry`, async () => {
    const s = await setup(); const before = await hit(s); await ended(s);
    s.server.clock.advance(400_000); await s.dispatcher.heartbeat();
    s.dispatcher.on('agent.inspect', command => ({ kind: 'result', name: 'agent.inspect', ok: false, error: { code: 'model_unavailable', message: 'preflight unavailable' } }));
    // The older "yes" would let it go on (agent-known-answer.test.ts).
    const { id } = (await s.server.api.get('/api/devices')).body.devices[0];
    await s.server.api.get(`/api/devices/${id}/agents?refresh=1`);
    if (by === 'auto') await checkUsageLimits(s.server, s.dispatcher);
    else expect((await postContinue(s)).body.startError.code).toBe('model_unavailable');
    expect((await getIssue(s.server, s.issue.id)).run).toMatchObject({ status: before.run.status, session: { usageLimit: before.run.session.usageLimit } });
    expect(s.dispatcher.commandsNamed('session.start')).toHaveLength(1);
    s.dispatcher.on('agent.inspect', command => ({ kind: 'result', name: 'agent.inspect', ok: true, payload: { agent: command.payload.agent, installed: true, authenticated: true, models: [{ id: 'claude-opus-5-5', displayName: 'Test', isDefault: true, efforts: ['high'], defaultEffort: 'high' }] } }));
    await tick(s, 60_001); await waitFor(() => starts(s).length === 2 || undefined, 'the second resume');
  });
}
it('a quota result arriving before send receipt retains the new wait and attention', async () => {
  const s = await setup(); await hit(s);
  s.dispatcher.on('session.send', () => { s.dispatcher.emitMessage(s.sessionId, fixture['95']); return { kind: 'result', name: 'session.send', ok: true, payload: {} }; });
  await tick(s);
  await waitFor(() => row(s).usageLimit?.rearms === 1 || undefined, 'the second hit counted');
  expect((await getIssue(s.server, s.issue.id)).run).toMatchObject({ status: 'usage_limited', attention: { reason: 'usage_limit' }, session: { usageLimit: { phase: 'waiting' } } });
});
it('native working evidence ends a waiting period; empty interrupt leaves it intact', async () => {
  const s = await setup(); const before = await hit(s);
  expect((await s.server.api.post(`/api/sessions/${s.sessionId}/interrupt`)).status).toBe(200);
  expect(row(s).usageLimit?.continueAt).toBe(before.run.session.usageLimit.continueAt);
  await emit(s, { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'working' }] } });
  expect((await becomes(s, i => i.run.status === 'running' && i.run.attention === null, 'the issue running')).run).toMatchObject({ session: { usageLimit: null } });
  await tick(s); expect(sent(s)).toHaveLength(0);
});
