import limit from './fixtures/usage-limit-hit.json';
import { fullOverview } from './support/overview.ts';
import { startTestServer } from './support/harness.ts';
import { openStream } from './support/stream.ts';
import { crdCoordinators, crdRouterSessions } from '@vibench/coordinator';
import { claude, type NativeEvent } from '@vibench/sessions/testing';
import { expect, it, onTestFinished } from '@vibench/test-kit';
import { and, eq } from 'drizzle-orm';
import { coordinatorProject, started } from './support/coordinator.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';

// router.session beyond what it was opened with (API 122, kb/plans/2026-12-16-title-menu-config/index.md): the effort
// the Agent runs at, its context, since when it is there, and when anything last happened on it.

async function play(dispatcher: FakeDispatcher, sessionId: string, events: NativeEvent[]) {
  for (const event of events) {
    const fixture = event.name === 'session.ended' ? 'event.session.ended.stopped' : 'event.session.message.assistant';
    const sent = dispatcher.emit(fixture, { sessionId, name: event.name, payload: event.payload } as never);
    await dispatcher.waitForAck(sessionId, sent.seq);
  }
}

it('hands the original request to the next configured model on a real proxy usage-limit event', async () => {
  const { server, project, dispatcher, host, user } = await coordinatorProject();
  dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
    bytes: new TextEncoder().encode('coordinator: {models: [opus, sonnet, sol:high]}\nworker: {models: [sonnet]}'),
    modifiedAt: new Date().toISOString(),
  });
  const fromModel = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' } as const;
  const toModel = { agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' } as const;
  const id = await host.create(project.id, user, 'subscription', { routerModel: fromModel });
  const path = `/api/coordinators/${id}`;
  expect((await server.api.post(path + '/messages', { text: '整理未完成的工作' })).status).toBe(201);
  const { sessionId } = (await dispatcher.waitForCommand('session.start')).payload;
  await started(dispatcher, sessionId);
  const { inputId } = (await dispatcher.waitForCommand('session.send')).payload;
  await play(dispatcher, sessionId, [
    ...claude.taken(inputId!),
    { name: 'session.message', payload: { message: limit['94'] } },
    {
      name: 'session.message',
      payload: { message: { ...limit['95'], user_message_uuid: inputId, user_message_uuids: [inputId] } },
    },
  ]);
  const next = (await dispatcher.waitForCommand('session.start', 1)).payload;
  expect(next).toMatchObject(toModel);
  await started(dispatcher, next.sessionId);
  const sent = (await dispatcher.waitForCommand('session.send', 1)).payload;
  expect(sent.text.split('整理未完成的工作')).toHaveLength(2);
  const { body } = await fullOverview(server.api, path);
  expect(body).toMatchObject({
    router: { state: 'processing', needsUser: false, session: { choice: toModel } },
    meta: {
      defaults: { router: fromModel },
      preference: { router: { fileModels: [{ text: 'opus' }, { text: 'sonnet' }, { text: 'sol:high' }] } },
    },
    summary: { attention: [] },
  });
  expect(host.coordinators.thread(id).filter((e) => e.content.event === 'session_switched')).toMatchObject([
    { expects: null, content: { who: 'router', reason: 'usage_limit', from: 1, to: 2, fromModel, toModel } },
  ]);
});

/** A turn that answers the input, with the context it used and the model's window. */
function answered(inputId: string, usedTokens: number, contextWindow: number): NativeEvent[] {
  const model = 'claude-sonnet-5-5';
  const usage = { input_tokens: usedTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const said = { model, content: [{ type: 'text', text: 'On it.' }], usage };
  const call = { type: 'assistant', parent_tool_use_id: null, message: said };
  const turn = claude.turn({ inputs: [inputId], reply: 'Done.' });
  const result = turn.pop()!.payload as { message: Record<string, unknown> };
  const modelUsage = { [model]: { contextWindow } };
  return [
    ...turn,
    { name: 'session.message', payload: { message: call } },
    { name: 'session.message', payload: { message: { ...result.message, modelUsage } } },
  ];
}

it('tells what the Router session runs at, and keeps its start over a new process', async () => {
  const { server, project, dispatcher, host, user } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const path = `/api/coordinators/${id}`;
  const say = async (text: string) => expect((await server.api.post(`${path}/messages`, { text })).status).toBe(201);
  const session = async () => (await fullOverview(server.api, path)).body.router.session;
  expect(await session()).toBeNull();

  await say('Start');
  const { sessionId } = (await dispatcher.waitForCommand('session.start')).payload;
  expect(await session()).toMatchObject({
    choice: { effort: null },
    observedEffort: null,
    contextUsage: null,
    contextSwitch: { defaultTokens: 300_000, overrideTokens: null, tokens: 300_000, measured: false },
  });
  await started(dispatcher, sessionId, { effort: 'medium' });
  const { inputId } = (await dispatcher.waitForCommand('session.send')).payload;
  const registered = () =>
    server.runtime.db
      .select({ at: crdRouterSessions.startedAt })
      .from(crdRouterSessions)
      .where(and(eq(crdRouterSessions.coordinatorId, id), eq(crdRouterSessions.sessionId, sessionId)))
      .get()!.at;
  const first = await session();
  expect(first).toMatchObject({ choice: { effort: null }, observedEffort: 'medium', startedAt: registered() });
  // It was handed the first message.
  expect(Date.parse(first!.lastActivityAt!)).toBeGreaterThanOrEqual(Date.parse(first!.startedAt));

  await play(dispatcher, sessionId, answered(inputId!, 48_731, 1_000_000));
  const after = await session();
  expect(after!.contextUsage).toMatchObject({ usedTokens: 48_731, windowTokens: 1_000_000, percent: 5 });
  expect(after!.contextSwitch.measured).toBe(true);
  const body = { sessionId, expectedOverrideTokens: null, windowTokens: 1_000_000, tokens: 200_000 };
  expect((await server.api.post(path + '/router/switch-threshold', body)).status).toBe(200);
  expect(Date.parse(after!.lastActivityAt!)).toBeGreaterThanOrEqual(Date.parse(first!.lastActivityAt!));

  // Its process goes and comes back for the next message: the same session, which says its effort anew.
  await play(dispatcher, sessionId, [claude.ended('stopped')]);
  await say('Go on');
  expect((await dispatcher.waitForCommand('session.start', 1)).payload).toMatchObject({ sessionId });
  await started(dispatcher, sessionId, { effort: 'high' });
  expect(await session()).toMatchObject({
    n: 1,
    startedAt: first!.startedAt,
    observedEffort: 'high',
    contextSwitch: { tokens: 200_000 },
  });
});

it('reports only the current Worker run’s effort, including a resume without a report', async () => {
  const { server, project, dispatcher, host, user, coordinators } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const path = '/api/coordinators/' + id;
  await server.api.post(path + '/messages', { text: 'Start' });
  const { sessionId } = (await dispatcher.waitForCommand('session.start')).payload;
  await started(dispatcher, sessionId);
  await dispatcher.waitForCommand('session.send');
  const router = { coordinatorId: id, sessionId };
  const name = 'builder';
  expect(
    coordinators.callTool(router, 'open_worker', {
      name,
      message: 'Begin',
      agent: 'claude',
      model: 'claude-sonnet-5-5',
    }).ok,
  ).toBe(true);
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  const before = (await server.api.get(path)).body;
  expect(before.parts.workers[0].effort).toBeNull();
  expect(before.parts.workers[0]).not.toHaveProperty('observedEffort');
  expect(before.parts.workerStates[0].observedEffort).toBeNull();
  const have = Object.entries(before.digests)
    .map(([key, value]) => key + '.' + value)
    .join(',');
  await started(dispatcher, worker, { effort: 'xhigh' });
  const change = (await server.api.get(path + '?have=' + have)).body;
  expect(change.parts.workers).toBeUndefined();
  expect(change.parts.workerStates).toMatchObject([{ name, observedEffort: 'xhigh' }]);

  for (const [index, report] of [{ effort: 'low' }, {}].entries()) {
    const { inputId } = (await dispatcher.waitForCommand('session.send', index + 1)).payload;
    await play(dispatcher, worker, [...claude.turn({ inputs: [inputId!], reply: 'Done.' }), claude.ended('stopped')]);
    expect(coordinators.callTool(router, 'message_worker', { name, message: 'Continue' }).ok).toBe(true);
    expect((await dispatcher.waitForCommand('session.start', index + 2)).payload.sessionId).toBe(worker);
    await started(dispatcher, worker, report);
    expect((await fullOverview(server.api, path)).body.workerStates[0]!.observedEffort).toBe(report.effort ?? null);
  }
});

it('keeps an estimated Codex count visible without claiming it was measured', async () => {
  const { server, dispatcher, project, host, user } = await coordinatorProject();
  const id = await host.create(project.id, user, 'subscription', {
    routerModel: { agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' },
  });
  const path = '/api/coordinators/' + id;
  await server.api.post(path + '/messages', { text: 'Start' });
  const { sessionId } = (await dispatcher.waitForCommand('session.start')).payload;
  await started(dispatcher, sessionId);
  await dispatcher.waitForCommand('session.send');
  const sent = dispatcher.emitMessage(sessionId, {
    method: 'thread/tokenUsage/updated',
    params: {
      tokenUsage: { modelContextWindow: 475_000, last: { totalTokens: 160_000, inputTokens: 0, outputTokens: 0 } },
    },
  });
  await dispatcher.waitForAck(sessionId, sent.seq);
  expect((await fullOverview(server.api, path)).body.router.session).toMatchObject({
    contextUsage: { usedTokens: 160_000 },
    contextSwitch: { measured: false },
  });
});

it('tells that a Codex session cannot reach the model, of the Router and of a Worker, until it answers', async () => {
  const { server, dispatcher, project, host, user, coordinators } = await coordinatorProject();
  const codexModel = { agent: 'codex' as const, model: 'gpt-6.1-sol', effort: 'high' };
  const id = await host.create(project.id, user, 'subscription', { routerModel: codexModel });
  const path = '/api/coordinators/' + id;
  const stream = await openStream(server);
  onTestFinished(() => stream.close());
  await server.api.post(path + '/messages', { text: 'Start' });
  const { sessionId } = (await dispatcher.waitForCommand('session.start')).payload;
  await started(dispatcher, sessionId);
  await dispatcher.waitForCommand('session.send');
  const name = 'builder';
  const opened = coordinators.callTool({ coordinatorId: id, sessionId }, 'open_worker', {
    name,
    message: 'Begin',
    ...codexModel,
  });
  expect(opened.ok).toBe(true);
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  await started(dispatcher, worker);
  await dispatcher.waitForCommand('session.send', 1);
  const say = async (to: string, method: string, params: Record<string, unknown> = {}) => {
    const sent = dispatcher.emitMessage(to, { method, params });
    await dispatcher.waitForAck(to, sent.seq);
  };
  const retry = (codexErrorInfo: unknown) => ({ error: { message: 'x', codexErrorInfo }, willRetry: true });
  const shown = async () => {
    const { router, workerStates } = (await fullOverview(server.api, path)).body;
    return { router: router.retrying, worker: workerStates[0]!.retrying };
  };
  for (const to of [sessionId, worker]) await say(to, 'turn/started', { turn: { id: 't' } });
  expect(await shown()).toEqual({ router: null, worker: null });

  const told = stream.events.length;
  await say(sessionId, 'error', retry({ responseStreamDisconnected: { httpStatusCode: null } }));
  await say(worker, 'error', retry('serverOverloaded'));
  const since = expect.stringMatching(/^2\d{3}-/);
  const both = { router: { cause: 'unreachable', since }, worker: { cause: 'overloaded', since } };
  expect(await shown()).toEqual(both);
  // The pages are told to read again.
  await stream.waitForEvent('coordinator.updated', (event) => stream.events.indexOf(event) >= told);

  await say(sessionId, 'item/started', { item: { id: 'r', type: 'reasoning' } });
  expect(await shown()).toEqual({ ...both, router: null });
  await say(worker, 'turn/completed', { turn: { id: 't', status: 'interrupted' } });
  expect(await shown()).toEqual({ router: null, worker: null });
});

it('saves against the session and window, notifying another reader even without a Thread entry', async () => {
  const pending = new Set<() => void>();
  const server = await startTestServer({ coordinatorLimits: { contextLimit: 90_500 } }, undefined, {
    coordinatorPushSchedule: (callback) => {
      pending.add(callback);
      return () => {
        pending.delete(callback);
      };
    },
  });
  const { project, dispatcher, host, user } = await coordinatorProject(server);
  const id = await host.create(project.id, user);
  const path = '/api/coordinators/' + id;
  const target = path + '/router/switch-threshold';
  await server.api.post(path + '/messages', { text: 'Start' });
  const { sessionId } = (await dispatcher.waitForCommand('session.start')).payload;
  const save = (patch: Record<string, unknown> = {}) =>
    server.api.post(target, {
      sessionId,
      expectedOverrideTokens: null,
      windowTokens: 128_000,
      tokens: 120_000,
      ...patch,
    });
  const conflict = { status: 409, body: { error: { code: 'router_threshold_changed' } } };
  expect(await save({ windowTokens: null })).toMatchObject(conflict);
  await started(dispatcher, sessionId);
  const { inputId } = (await dispatcher.waitForCommand('session.send')).payload;
  await play(dispatcher, sessionId, answered(inputId!, 48_731, 128_000));
  for (const tokens of [0, -1000, 120_001, 128_000, 130_000, 1000.1, '120000', Number.MAX_SAFE_INTEGER + 1]) {
    expect(await save({ tokens })).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
  }
  for (const patch of [{ extra: 1 }, { expectedOverrideTokens: undefined }, { sessionId: '' }, { windowTokens: -1 }])
    expect((await save(patch)).status).toBe(400);
  expect(await save({ sessionId: sessionId + 'old' })).toMatchObject(conflict);
  expect(await save({ windowTokens: 129_000 })).toMatchObject(conflict);
  for (const flush of pending) flush();
  pending.clear();
  const stream = await openStream(server);
  onTestFinished(() => stream.close());
  const before = (await server.api.get(path)).body;
  const have = Object.entries(before.digests)
    .map(([key, value]) => key + '.' + value)
    .join(',');
  const saved = await save();
  expect(saved.status).toBe(200);
  expect(saved.body).not.toHaveProperty('switched');
  expect(saved.body.router.session.contextSwitch).toEqual({
    tokens: 120_000,
    defaultTokens: 90_500,
    overrideTokens: 120_000,
    measured: true,
  });
  expect(pending.size).toBe(1);
  for (const flush of pending) flush();
  await stream.waitForEvent('coordinator.updated', (event) => event.rev > saved.body.rev);
  const after = (await server.api.get(path + '?have=' + have)).body;
  expect(after.lastSeq).toBe(before.lastSeq);
  expect(after.parts).toEqual({ router: saved.body.router });
  expect(await save()).toMatchObject(conflict);
  dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
    bytes: new TextEncoder().encode('coordinator: {context_limit: 80000}'),
    modifiedAt: new Date().toISOString(),
  });
  expect((await server.api.post(path + '/preference/reload', {})).status).toBe(200);
  const detail = (await server.api.get(path)).body.parts;
  expect(detail.meta.preference.router.contextLimit).toBe(80000);
  expect(detail.router.session.contextSwitch).toMatchObject({ defaultTokens: 80000, tokens: 120000 });
  const reset = await save({ expectedOverrideTokens: 120_000, windowTokens: null, tokens: null });
  expect(reset.body.router.session.contextSwitch).toEqual({
    tokens: 80000,
    defaultTokens: 80000,
    overrideTokens: null,
    measured: true,
  });
  const legacy = detail.meta.preference;
  delete legacy.router.contextLimit;
  server.runtime.db.update(crdCoordinators).set({ preference: legacy }).where(eq(crdCoordinators.id, id)).run();
  const old = (await server.api.get(path)).body.parts;
  expect(old.meta.preference.router.contextLimit).toBeNull();
  expect(old.router.session.contextSwitch.defaultTokens).toBe(90_500);
  await server.api.post(path + '/router/switch-session');
  expect(await save()).toMatchObject(conflict);
  await server.api.post(path + '/end');
  expect(await save()).toMatchObject({ status: 409, body: { error: { code: 'coordinator_ended' } } });
});
