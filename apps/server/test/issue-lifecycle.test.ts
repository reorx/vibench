import { eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import type { WebEvent } from '../src/bus.ts';
import { issues, sessions } from '../src/db/schema.ts';
import { setRunStatus } from '../src/domain/issue-sessions/runs.ts';
import { createIssue, createProject, getIssue, startSession, startTestServer, waitFor } from './support/harness.ts';
import { emitQuestion, livePlanQuestion, REQUEST_ID } from './support/questions.ts';
import { emitPlan, planVersionPath } from './support/plans.ts';
import { stopsSessions, turnEnds } from './support/queue.ts';
import { Limits } from './support/issue-bench.ts';
import { byEngine } from './support/differences.ts';
import { issueService, startedBy, startPayloadOf, replicated } from './support/engine.ts';
import { factsOf } from '../src/domain/issue-sessions/facts.ts';

async function endedData(s: Awaited<ReturnType<typeof startTestServer>>, issueId: string, kind: string) {
  const activities = (await s.api.get(`/api/issues/${issueId}/activities`)).body.activities;
  return activities.filter((a: any) => a.kind === kind).map((a: any) => a.data);
}

describe('Issue 生命周期', () => {
  it('Codex 在结束后的合成 plan/started/shutdown 迟到只留历史，不恢复业务或请求', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s, {
      agent: 'codex',
      model: 'gpt-6.1-sol',
      planMode: true,
    });
    // Codex's thread is the session's agent session, as its started said.
    const root: string = (await s.api.get(`/api/sessions/${sessionId}`)).body.session.agentSessionId;
    const emit = async (method: string, params: Record<string, unknown>) => {
      const event = dispatcher.emitMessage(sessionId, { method, params: { threadId: root, ...params } });
      await dispatcher.waitForAck(sessionId, event.seq);
    };
    await emit('turn/started', { turn: { id: 't1' } });
    await emit('item/completed', { turnId: 't1', item: { id: 'p', type: 'plan', text: '# 迟到计划' } });
    expect((await s.api.post(`/api/issues/${issue.id}/accept`, { interrupt: true })).status).toBe(200);
    const before = (await getIssue(s, issue.id)).run.session;
    await emit('turn/completed', { turn: { id: 't1', status: 'completed' } });
    dispatcher.emit('event.session.started', { sessionId });
    const shutdown = dispatcher.emit('event.session.ended.shutdown', { sessionId });
    await dispatcher.waitForAck(sessionId, shutdown.seq);
    const current = await getIssue(s, issue.id);
    expect(current.run).toMatchObject({
      status: 'done',
      attention: null,
      session: { status: 'ended', canResume: false, endedAt: before.endedAt },
    });
    const items = (await s.api.get(`/api/issues/${issue.id}/items`)).body.items;
    expect(items.map((item: any) => item.versions.map((v: any) => v.state))).toEqual(
      byEngine('late-codex-plan', { legacy: [['cancelled']], device: [] }),
    );
    expect(s.runtime.db.select().from(sessions).where(eq(sessions.id, sessionId)).get()?.autoResume).toBeNull();
  });

  it('在途的消息、打断、回答、执行 plan 与结束互斥，结束中拒绝新输入', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    const refusedWhile = async (name: 'session.send' | 'session.interrupt' | 'session.answer' | 'session.stop', path: string, body: unknown) => {
      // A message is answered at its item, before the device has the command: nothing to wait for there.
      const before = name === 'session.send' ? 0 : dispatcher.commandsNamed(name).length;
      const release = dispatcher.hold(name);
      const input = s.api.post(path, body as never);
      await dispatcher.waitForCommand(name, before);
      expect((await s.api.post(`/api/issues/${issue.id}/accept`, { interrupt: true })).body.error.code, name).toBe(
        'issue_lifecycle_busy',
      );
      release();
      if (name === 'session.stop') await startedBy(s, input, dispatcher);
      else await input;
    };
    const waits = (reason: string) =>
      waitFor(async () => (await getIssue(s, issue.id)).run.attention?.reason === reason || undefined, reason);
    await refusedWhile('session.send', `/api/sessions/${sessionId}/messages`, { text: '继续' });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await waits('question');
    await refusedWhile('session.answer', `/api/sessions/${sessionId}/requests/${REQUEST_ID}/answer`, {
      answers: [{ question: 0, labels: ['先只做映射（推荐）'] }],
    });
    await refusedWhile('session.interrupt', `/api/sessions/${sessionId}/interrupt`, { text: '继续' });
    emitPlan(dispatcher, sessionId);
    await waits('plan');
    await refusedWhile('session.stop', `${await planVersionPath(s, issue.id)}/execute`, {});
  });

  it('启动的预检尚未完成时不能结束；停止期间拒绝所有会话输入，也不能再结束、重开或启动，不发送第二条停止命令', async () => {
    const s = await startTestServer();
    const d = await s.connectDispatcher();
    const p = await createProject(s);
    const issue = await createIssue(s, p.id);
    const releaseInspect = d.hold('agent.inspect');
    const start = startedBy(s, s.api.post(`/api/issues/${issue.id}/start`));
    await d.waitForCommand('agent.inspect');
    expect((await s.api.post(`/api/issues/${issue.id}/cancel`)).status).toBe(409);
    releaseInspect();
    const running = await start;
    const sessionId = running.body.issue.run.session.id;
    const releaseStop = d.hold('session.stop');
    const ending = s.api.post(`/api/issues/${issue.id}/cancel`, { interrupt: true });
    await d.waitForCommand('session.stop');
    for (const [suffix, payload] of [
      ['messages', { text: '继续' }],
      ['resume', {}],
      ['interrupt', {}],
    ] as const) {
      expect((await s.api.post(`/api/sessions/${sessionId}/${suffix}`, payload)).body.error.code).toBe(
        'issue_lifecycle_busy',
      );
    }
    for (const action of ['cancel', 'accept', 'reopen', 'start'])
      expect(
        (await s.api.post(`/api/issues/${issue.id}/${action}`, action === 'start' ? {} : { interrupt: true })).status,
        action,
      ).toBe(409);
    expect(d.commandsNamed('session.stop')).toHaveLength(1);
    releaseStop();
    await ending;
  });

  it('设备离线不能结束活会话；进程已不存在可结束；后台任务仍需确认', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s);
    // Its turn over with a background task still running.
    const task = { task_id: 'bbuild001', task_type: 'local_bash', description: 'pnpm build' };
    for (const message of [
      { type: 'system', subtype: 'task_started', ...task, tool_use_id: 'toolu_build', is_backgrounded: true },
      { type: 'system', subtype: 'background_tasks_changed', tasks: [task] },
    ]) {
      const event = dispatcher.emitMessage(sessionId, message as never);
      await dispatcher.waitForAck(sessionId, event.seq);
    }
    await turnEnds(dispatcher, sessionId);
    expect((await s.api.post(`/api/issues/${issue.id}/cancel`)).body.error.code).toBe('issue_busy');
    dispatcher.on('session.stop', () => ({
      kind: 'result',
      name: 'session.stop',
      ok: false,
      error: { code: 'session_not_found', message: '会话已经不在' },
    }));
    expect((await s.api.post(`/api/issues/${issue.id}/cancel`, { interrupt: true })).status).toBe(200);
    expect((await getIssue(s, issue.id)).run.session).toMatchObject({ status: 'ended', canResume: false });
    await s.api.post(`/api/issues/${issue.id}/reopen`);
    // With words: without them the device engine refuses (resume-without-text).
    await startedBy(s, s.api.post(`/api/sessions/${sessionId}/resume`, { text: '继续' }));
    await dispatcher.close();
    expect((await s.api.post(`/api/issues/${issue.id}/cancel`, { interrupt: true })).body.error.code).toBe(
      'dispatcher_offline',
    );
  });

  it('停止失败保留状态、关注与请求，解除保护后可再次操作', async () => {
    const limits = new Limits();
    const s = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await dispatcher.waitForAck(sessionId, 2);
    const before = await getIssue(s, issue.id);
    dispatcher.timeOut('session.stop');
    const refused = s.api.post(`/api/issues/${issue.id}/accept`, { interrupt: true });
    await waitFor(() => limits.waiting > 0 || undefined, 'the wait for the end');
    limits.expire();
    expect((await refused).status).toBe(
      byEngine('stop-waits-for-end', { legacy: 504, device: 409 }),
    );
    expect(await getIssue(s, issue.id)).toMatchObject({
      endedAt: null,
      run: { status: before.run.status, attention: before.run.attention },
    });
    const row = s.runtime.db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!;
    expect(factsOf(s.runtime.db, row).interruptPending).toBe(false);
    // The stop goes through this time: the process ends.
    stopsSessions(dispatcher);
    expect((await s.api.post(`/api/issues/${issue.id}/accept`, { interrupt: true })).status).toBe(200);
  });

  it('结束作废提问，plan 仍等你审阅（detached），清除自动恢复；已结束命令与迟到事件不能复活 Issue', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    emitPlan(dispatcher, sessionId);
    await dispatcher.waitForAck(sessionId, 3);
    const plan = await planVersionPath(s, issue.id);
    // A continue the server was to make by itself is gone with the end
    // (the state is the device's on the device engine, not a column to write here).
    expect((await s.api.post(`/api/issues/${issue.id}/accept`, { interrupt: true })).status).toBe(200);
    expect((await s.api.get(`/api/sessions/${sessionId}/requests/${REQUEST_ID}`)).body.item.state).toBe('cancelled');
    // The plan is the issue's (kb/plans/2026-11-11-plan-as-issue-data.md): it waits to be reviewed after a reopen.
    expect((await s.api.get(plan)).body.version.state).toBe('pending');
    expect((await s.api.get(`/api/sessions/${sessionId}/requests/req_plan`)).body.item).toMatchObject({ state: 'pending', detached: true });
    for (const [suffix, body] of [
      ['resume', {}],
      ['messages', { text: '继续' }],
      ['interrupt', {}],
    ] as const) {
      expect((await s.api.post(`/api/sessions/${sessionId}/${suffix}`, body)).body.error.code).toBe('issue_ended');
    }
    dispatcher.emit('event.session.started', { sessionId });
    dispatcher.emit('event.session.message.result-error', { sessionId });
    dispatcher.emit('event.session.ended.shutdown', { sessionId });
    await dispatcher.waitForAck(sessionId, 6);
    expect((await getIssue(s, issue.id)).run).toMatchObject({ status: 'done', attention: null });
    expect(s.runtime.db.select().from(sessions).where(eq(sessions.id, sessionId)).get()?.autoResume).toBeNull();
  });

  it.each(['accept', 'cancel'])('草稿可以 %s（完成记 direct），无会话的结束记录重新打开回 Backlog 且能编辑', async (action) => {
    const s = await startTestServer();
    const dispatcher = await s.connectDispatcher();
    const p = await createProject(s);
    const issue = await createIssue(s, p.id);
    await dispatcher.close();
    expect((await s.api.post(`/api/issues/${issue.id}/reopen`)).body.error.code).toBe('issue_not_reopenable');
    const ended = await s.api.post(`/api/issues/${issue.id}/${action}`);
    expect(ended.status).toBe(200);
    expect(ended.body.issue.run).toMatchObject({
      status: action === 'accept' ? 'done' : 'cancelled',
      session: null,
      sessions: [],
      attention: null,
      shelf: null,
    });
    expect(ended.body.issue.endedAt).toBeTruthy();
    const categories = (await s.api.get(`/api/projects/${p.id}/categories`)).body.categories;
    expect(ended.body.issue.board.categoryId).toBe(categories.find((c: any) => c.type === 'done').id);
    expect((await s.api.post(`/api/issues/${issue.id}/${action}`)).body.error.code).toBe('issue_not_endable');
    expect((await s.api.patchCurrentIssue(`/api/issues/${issue.id}`, { title: '结束后不能改' })).body.error.code).toBe(
      'issue_ended',
    );
    const reopened = await s.api.post(`/api/issues/${issue.id}/reopen`);
    expect(reopened.body.issue).toMatchObject({
      endedAt: null,
      board: { categoryId: categories.find((c: any) => c.type === 'backlog').id },
      run: { status: 'draft', session: null, attention: null },
    });
    expect((await s.api.patchCurrentIssue(`/api/issues/${issue.id}`, { title: '重新打开后能改' })).body.issue.title).toBe(
      '重新打开后能改',
    );
    const activities = (await s.api.get(`/api/issues/${issue.id}/activities`)).body.activities;
    expect(activities.map((a: any) => a.kind)).toEqual(
      expect.arrayContaining([action === 'accept' ? 'accepted' : 'cancelled', 'reopened']),
    );
    // Not a confirmed verdict: 完成 (see 结束时记的动态 below).
    if (action === 'accept') expect(await endedData(s, issue.id, 'accepted')).toEqual([{ direct: true }]);
    expect((await s.api.post('/api/issues/missing/accept')).status).toBe(404);
  });

  it.each(['accept', 'cancel'])(
    '%s 要求忙碌确认，停止后进入 Done 并清除关注；之后不能改设置：409 issue_ended，什么都不改、不推送；重新打开后又能改',
    async (action) => {
      const s = await startTestServer();
      const { dispatcher, issue, sessionId } = await startSession(s, { extraRequirements: '有测试' });
      const draft = await createIssue(s, issue.projectId);
      expect((await s.api.patchCurrentIssue(`/api/issues/${draft.id}`, { title: '草稿照旧' })).body.issue.title).toBe('草稿照旧');
      expect((await s.api.patchCurrentIssue(`/api/issues/${issue.id}`, { autoReview: true })).body.issue.run.autoReview).toBe(true);
      const path = `/api/issues/${issue.id}/${action}`;
      expect((await s.api.post(path)).body.error.code).toBe('issue_busy');
      expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
      dispatcher.on('session.stop', () => {
        dispatcher.emit('event.session.message.result-error', { sessionId });
        dispatcher.emit('event.session.ended.stopped', { sessionId });
        return { kind: 'result', name: 'session.stop', ok: true, payload: {} };
      });
      const result = await s.api.post(path, { interrupt: true });
      expect(result.status).toBe(200);
      expect(result.body.issue.run).toMatchObject({
        status: action === 'accept' ? 'done' : 'cancelled',
        attention: null,
        shelf: null,
      });
      expect(result.body.issue.endedAt).toBeTruthy();
      const categories = (await s.api.get(`/api/projects/${issue.projectId}/categories`)).body.categories;
      expect(categories.find((c: any) => c.id === result.body.issue.board.categoryId).type).toBe('done');
      expect((await s.api.post(path)).body.error.code).toBe('issue_not_endable');
      // Completed while running, not a confirmed verdict: direct (see 结束时记的动态 below).
      expect(await endedData(s, issue.id, action === 'accept' ? 'accepted' : 'cancelled')).toEqual([
        action === 'accept' ? { direct: true } : {},
      ]);
      // On the device engine the stopped session's last rows come up after the answer: the snapshot is taken after them.
      await replicated(dispatcher, sessionId);
      const ended = await getIssue(s, issue.id);
      const events: WebEvent[] = [];
      const unsubscribe = s.runtime.bus.subscribe((event) => events.push(event));
      for (const changes of [
        { extraRequirements: '再加一条' },
        { autoReview: false, reviewEffort: 'high' },
        { claudeRuntimeOverride: null },
        { title: '新标题' },
        {},
      ]) {
        const refused = await s.api.patchCurrentIssue(`/api/issues/${issue.id}`, changes);
        expect(refused.status).toBe(409);
        expect(refused.body.error).toMatchObject({ code: 'issue_ended', message: 'Issue 已结束，重新打开后才能修改' });
      }
      unsubscribe();
      expect(events).toEqual([]);
      expect(await getIssue(s, issue.id)).toEqual(ended);
      expect((await s.api.post(`/api/issues/${issue.id}/reopen`)).status).toBe(200);
      const reopened = await s.api.patchCurrentIssue(`/api/issues/${issue.id}`, {
        extraRequirements: '再加一条',
        autoReview: false,
      });
      expect(reopened.status).toBe(200);
      expect(reopened.body.issue.run).toMatchObject({ extraRequirements: '再加一条', autoReview: false });
    },
  );

  it('重新打开不启动进程，恢复原会话送达后清除 reopened', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s);
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 2);
    await s.api.post(`/api/issues/${issue.id}/cancel`);
    const count = dispatcher.commandsNamed('session.start').length;
    const reopened = await s.api.post(`/api/issues/${issue.id}/reopen`);
    expect(reopened.status).toBe(200);
    expect(reopened.body.issue).toMatchObject({ endedAt: null, run: { status: 'running', attention: { reason: 'reopened' } } });
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(count);
    const resumed = await startedBy(s, s.api.post(`/api/sessions/${sessionId}/resume`, { text: ' 保留原文 ' }), dispatcher);
    expect(resumed.status).toBe(200);
    expect(resumed.body.issue.run.attention).toBeNull();
    expect(startPayloadOf(dispatcher)).toMatchObject({
      resume: { agent: 'claude' },
      prompt: ' 保留原文 ',
    });
  });

  it('启动失败无 Agent 会话 ID，重开回到 error，保留 reopened 并允许重试', async () => {
    const s = await startTestServer();
    const d = await s.connectDispatcher();
    d.replyWith('session.start', 'result.session.start.error');
    const p = await createProject(s);
    const issue = await createIssue(s, p.id, { start: true });
    await s.api.post(`/api/issues/${issue.id}/accept`);
    const reopened = await s.api.post(`/api/issues/${issue.id}/reopen`);
    expect(reopened.body.issue.run).toMatchObject({
      status: 'error',
      errorText: issue.run.errorText,
      attention: { reason: 'reopened' },
    });
    d.replyWith('session.start', 'result.session.start.ok');
    // The retry's wait ends once it started (the device engine's start is answered then).
    expect((await startedBy(s, s.api.post(`/api/issues/${issue.id}/start`), d)).body.issue.run.attention).toBeNull();
  });

  it('搁置保持状态/类别/请求，重复搁置失败，回答成功清除标签', async () => {
    const limits = new Limits();
    const s = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await dispatcher.waitForAck(sessionId, 2);
    const before = await getIssue(s, issue.id);
    const shelved = await s.api.post(`/api/issues/${issue.id}/shelve`);
    expect(shelved.body.issue).toMatchObject({
      board: { categoryId: before.board.categoryId },
      run: { status: before.run.status, attention: null, shelf: { reason: 'question' } },
    });
    expect((await s.api.post(`/api/issues/${issue.id}/shelve`)).body.error.code).toBe('issue_not_waiting');
    const held = Promise.withResolvers<() => void>();
    dispatcher.machine!.device.dropUp = (frame) => {
      if (frame.kind !== 'sessions.event' || frame.sessionId !== sessionId || frame.event !== 'request_closed') return false;
      held.resolve(() => dispatcher.send(frame));
      return true;
    };
    const answer = s.api.post(`/api/sessions/${sessionId}/requests/${REQUEST_ID}/answer`, {
      answers: [{ question: 0, labels: ['先只做映射（推荐）'] }],
    });
    // The device sends the event only after the server acknowledges the answered item.
    const release = await held.promise;
    const stillWaiting = limits.waiting;
    release();
    const result = await answer;
    expect(stillWaiting).toBe(1);
    expect(result.status).toBe(200);
    expect(result.body.item.state).toBe('answered');
    expect((await getIssue(s, issue.id)).run.shelf).toBeNull();
  });

  it('启动预检/恢复期间不能结束；结束的 strict body 与认证有效', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s);
    expect((await s.api.post(`/api/issues/${issue.id}/accept`, { interrupt: 'yes' })).status).toBe(400);
    expect((await s.api.post(`/api/issues/${issue.id}/accept`, { unknown: true })).status).toBe(400);
    expect((await s.anonymous().post(`/api/issues/${issue.id}/accept`)).status).toBe(401);
    // Its turn over, the user stops it (a process that exits by itself comes back on the device engine).
    stopsSessions(dispatcher);
    await turnEnds(dispatcher, sessionId);
    await issueService(s).stopSession(sessionId);
    const release = dispatcher.hold('session.start');
    // With words: without them the device engine refuses (resume-without-text).
    const resuming = startedBy(s, s.api.post(`/api/sessions/${sessionId}/resume`, { text: '继续' }));
    await dispatcher.waitForCommand('session.start', 1);
    expect((await s.api.post(`/api/issues/${issue.id}/accept`, { interrupt: true })).status).toBe(409);
    release();
    await resuming;
  });
});

// 确认通过 is the user confirming a verification verdict (In Review); ending an issue from any other
// state is 完成, recorded as accepted with direct (kb/plans/2026-11-17-accept-vs-complete.md).
describe('结束时记的动态：确认通过还是完成', () => {
  it('主工作区 needs_attention 时结束为完成，accepted 记 direct；pending_acceptance 时是确认通过，不记', async () => {
    const s = await startTestServer();
    const { issue } = await startSession(s);
    const end = async (status: 'needs_attention' | 'pending_acceptance') => {
      s.runtime.db.transaction((tx) => setRunStatus(tx, issue.id, { status, errorText: null }, s.clock.now().toISOString()));
      const ended = await s.api.post(`/api/issues/${issue.id}/accept`, { interrupt: true });
      expect(ended.body.issue.run.status, status).toBe('done');
      return endedData(s, issue.id, 'accepted');
    };
    expect(await end('needs_attention')).toEqual([{ direct: true }]);
    expect((await s.api.post(`/api/issues/${issue.id}/reopen`)).status).toBe(200);
    const data = await end('pending_acceptance');
    expect(data).toHaveLength(2);
    expect(data).toEqual(expect.arrayContaining([{ direct: true }, {}]));
  });
});
