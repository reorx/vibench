import { nextPosition } from '../src/domain/issues/timeline.ts';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from '@vibench/test-kit';
import { issueRunActivities, issueAttentionSpans, issueRuns, sessions, type AttentionAction, type AttentionReason } from '../src/db/schema.ts';
import { clearAttention, raiseAttention } from '../src/domain/issue-sessions/attention.ts';
import { runOf } from '../src/domain/issue-sessions/runs.ts';
import { latestActivity, planTitle, recordActivity } from '../src/domain/issue-sessions/activities.ts';
import { createIssue, createProject, getIssue, getItems, startSession, startTestServer, waitFor, type TestServer } from './support/harness.ts';
import { emitQuestion, livePlanQuestion, REQUEST_ID } from './support/questions.ts';
import { emitPlan, planVersionPath } from './support/plans.ts';
import { sleep } from './support/wait.ts';
import { byEngine } from './support/differences.ts';
import { Limits } from './support/issue-bench.ts';
import { issueService, replicated, runEngine, settlesThere, startedBy } from './support/engine.ts';
import { restartDispatcher } from './support/restart.ts';
import { loadFixture } from './support/fixtures.ts';
import type { SessionEvent } from '@vibench/sessions';

function activities(server: TestServer, issueId: string) {
  return server.runtime.db.select().from(issueRunActivities)
    .leftJoin(issueAttentionSpans, eq(issueAttentionSpans.activityId, issueRunActivities.id))
    .where(eq(issueRunActivities.issueId, issueId)).orderBy(issueRunActivities.position).all()
    .map(({ issue_run_activities: row, issue_attention_spans: span }) => ({
      ...row, attentionSince: span?.since ?? null, attentionUntil: span?.until ?? null, attentionOutcome: span?.outcome ?? null,
    }));
}

async function asked(limits?: Limits) {
  const server = await startTestServer({}, undefined, limits ? { issueSessions: { timers: limits } } : {});
  server.clock.freeze();
  const running = await startSession(server, { planMode: true });
  emitQuestion(running.dispatcher, running.sessionId, livePlanQuestion());
  await running.dispatcher.waitForAck(running.sessionId, 2);
  return { server, ...running };
}

/**
 * A Codex session and the thread its native messages name. The old way's rows were changed to Codex after the start;
 * on the device engine a session reads its messages as the Agent it was opened with, so it starts as Codex.
 */
async function codexSession(server: TestServer, input: Record<string, unknown> = {}) {
  const codex = { agent: 'codex', model: 'gpt-6.1-sol' } as const;
  const run = await startSession(server, { ...codex, ...input });
  const thread: string = (await server.api.get(`/api/sessions/${run.sessionId}`)).body.session.agentSessionId;
  return { ...run, thread };
}

/** A turn's end and the session settling (the device writes settled in its tick, I28; the old way settles on its own). */
async function turnOver(dispatcher: Awaited<ReturnType<typeof startSession>>['dispatcher'], sessionId: string, fixture = 'event.session.message.result') {
  await dispatcher.waitForAck(sessionId, dispatcher.emit(fixture, { sessionId }).seq);
  settlesThere(dispatcher);
  await replicated(dispatcher, sessionId);
}

/** The request under way has come to its wait on the device, whose time limit then runs out. */
async function runsOut(limits: Limits) {
  await waitFor(() => limits.waiting > 0, 'the wait on the device');
  limits.expire();
}

const answer = { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] };
const clears: [AttentionReason, AttentionAction[]][] = [
  ['question', ['answer']], ['plan', ['revise', 'execute']], ['error', ['retry', 'resume', 'message']],
  ['turn_end', ['message']], ['interrupted', ['message', 'resume']], ['resume_needed', ['resume']], ['reopened', ['message', 'resume']],
];

describe('关注规则：事务内置位和清除', () => {
  it('Issue 映射总是包含三个字段，事务回滚不留下活动或关注；同一时间的活动按写入顺序找最近一条，不能按随机 ID 排序；turn_end → error → plan → question 只升级原因，不重置区间；draft、done、cancelled 不置位', async () => {
    const server = await startTestServer();
    const { issue, sessionId } = await startSession(server);
    expect(await getIssue(server, issue.id)).toMatchObject({ endedAt: null, run: { attention: null, shelf: null } });
    const before = activities(server, issue.id);
    expect(() => server.runtime.db.transaction(tx => {
      const activity = recordActivity(tx, { issueId: issue.id, kind: 'error', data: { text: 'rollback' } }, server.clock.now().toISOString());
      raiseAttention(tx, issue.id, 'error', { activityId: activity.id }, server.clock.now().toISOString());
      throw new Error('rollback');
    })).toThrow('rollback');
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
    expect(activities(server, issue.id)).toEqual(before);

    const now = server.clock.now().toISOString();
    server.runtime.db.insert(issueRunActivities).values([
      { position: nextPosition(server.runtime.db), id: 'act_zzz', issueId: issue.id, sessionId, kind: 'interrupt', data: {}, createdAt: now, updatedAt: now },
      { position: nextPosition(server.runtime.db), id: 'act_aaa', issueId: issue.id, sessionId, kind: 'interrupt', data: {}, createdAt: now, updatedAt: now },
    ]).run();
    expect(latestActivity(server.runtime.db, sessionId, 'interrupt')?.id).toBe('act_aaa');

    server.clock.freeze();
    const since = server.clock.now().toISOString();
    server.runtime.db.transaction(tx => raiseAttention(tx, issue.id, 'turn_end', {}, since));
    for (const reason of ['error', 'plan', 'question'] as const) {
      server.clock.advance(1000);
      server.runtime.db.transaction(tx => {
        // Keep the old high-priority reason valid while testing an upgrade.
        tx.update(issueRuns).set({ status: 'error' }).where(eq(issueRuns.issueId, issue.id)).run();
        raiseAttention(tx, issue.id, reason, {}, server.clock.now().toISOString());
      });
      expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason, since });
    }

    server.runtime.db.transaction(tx => clearAttention(tx, issue.id, { by: 'ended' }, server.clock.now().toISOString()));
    for (const status of ['draft', 'done', 'cancelled'] as const) {
      server.runtime.db.transaction(tx => {
        tx.update(issueRuns).set({ status }).where(eq(issueRuns.issueId, issue.id)).run();
        expect(raiseAttention(tx, issue.id, 'error', {}, server.clock.now().toISOString()), status).toEqual([]);
      });
      expect((await getIssue(server, issue.id)).run.attention, status).toBeNull();
    }
  });

  // Rules in one transaction each: one Server and one Issue, its attention cleared between the rows.
  it('每种原因：自己的操作成功后清除并结束活动关注区间，无关操作不清除', async () => {
    const server = await startTestServer();
    const { issue, sessionId } = await startSession(server);
    const all: AttentionAction[] = ['answer', 'revise', 'execute', 'retry', 'resume', 'message'];
    for (const [reason, allowed] of clears) {
      for (const action of allowed) {
        const timestamp = server.clock.now().toISOString();
        let id = '';
        server.runtime.db.transaction(tx => {
          const activity = recordActivity(tx, { issueId: issue.id, sessionId, kind: 'agent_reply', data: { excerpt: '完成', length: 2 } }, timestamp);
          id = activity.id;
          raiseAttention(tx, issue.id, reason, { activityId: id }, timestamp);
          expect(runOf(tx, issue.id).attentionReason).toBe(reason);
          clearAttention(tx, issue.id, { by: 'user', actions: [action] }, timestamp);
        });
        expect((await getIssue(server, issue.id)).run.attention, `${reason} ${action}`).toBeNull();
        expect(activities(server, issue.id).find(row => row.id === id), `${reason} ${action}`).toMatchObject({ kind: 'agent_reply', attentionSince: timestamp, attentionUntil: timestamp, attentionOutcome: 'handled' });
      }
      const timestamp = server.clock.now().toISOString();
      server.runtime.db.transaction(tx => {
        raiseAttention(tx, issue.id, reason, {}, timestamp);
        clearAttention(tx, issue.id, { by: 'user', actions: all.filter(action => !allowed.includes(action)) }, timestamp);
      });
      expect((await getIssue(server, issue.id)).run.attention, reason).toMatchObject({ reason, since: timestamp });
      server.runtime.db.transaction(tx => clearAttention(tx, issue.id, { by: 'ended' }, timestamp));
      expect((await getIssue(server, issue.id)).run.attention, reason).toBeNull();
    }
  });

  it('高优先级升级保留第一次 since 和活动锚点；相同原因和较低优先级不修改', async () => {
    const { server, dispatcher, issue, sessionId } = await asked();
    const before = await getIssue(server, issue.id);
    const anchor = activities(server, issue.id).find(row => row.kind === 'question')!;
    server.clock.advance(1000);
    dispatcher.emit('event.session.message.result-error', { sessionId });
    await dispatcher.waitForAck(sessionId, 3);
    expect((await getIssue(server, issue.id)).run.attention).toEqual(before.run.attention);
    server.runtime.db.transaction(tx => raiseAttention(tx, issue.id, 'question', {}, server.clock.now().toISOString()));
    expect(activities(server, issue.id).find(row => row.id === anchor.id)?.attentionSince).toBe(before.run.attention.since);
  });

  it('旧请求已不在等待时允许降级，保留 since', async () => {
    const { server, issue } = await asked();
    const before = await getIssue(server, issue.id);
    await server.api.post(`/api/sessions/${issue.run.session.id}/requests/${REQUEST_ID}/answer`, answer);
    server.runtime.db.transaction(tx => {
      raiseAttention(tx, issue.id, 'question', {}, before.run.attention.since);
      raiseAttention(tx, issue.id, 'turn_end', {}, server.clock.now().toISOString());
    });
    expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason: 'turn_end', since: before.run.attention.since });
  });

  it('搁置保留状态类别、记录 shelved 区间；Agent 工作保留标签，成功用户操作、新停止事件和结束去掉标签', async () => {
    const { server, issue, sessionId } = await asked();
    const before = await getIssue(server, issue.id);
    const now = server.clock.now().toISOString();
    server.runtime.db.transaction(tx => clearAttention(tx, issue.id, { by: 'shelved' }, now));
    expect(await getIssue(server, issue.id)).toMatchObject({ board: { categoryId: before.board.categoryId }, run: { status: before.run.status, attention: null, shelf: { reason: 'question', at: now } } });
    expect(activities(server, issue.id).find(row => row.kind === 'question')).toMatchObject({ attentionOutcome: 'shelved', attentionUntil: now });
    server.runtime.db.transaction(tx => clearAttention(tx, issue.id, { by: 'agent' }, now));
    expect((await getIssue(server, issue.id)).run.shelf).not.toBeNull();
    await issueService(server).sendMessage(sessionId, '继续');
    await waitFor(async () => (await getIssue(server, issue.id)).run.shelf === null || undefined, 'the shelf emptied');

    // A new stop ends the shelf too, and the time starts again; so does the issue's end.
    server.runtime.db.transaction(tx => raiseAttention(tx, issue.id, 'question', {}, now));
    expect((await getIssue(server, issue.id)).run.attention).not.toBeNull();
    server.runtime.db.transaction(tx => {
      clearAttention(tx, issue.id, { by: 'shelved' }, now);
      raiseAttention(tx, issue.id, 'turn_end', {}, now);
    });
    expect((await getIssue(server, issue.id)).run).toMatchObject({ shelf: null, attention: { reason: 'turn_end' } });
    server.runtime.db.transaction(tx => clearAttention(tx, issue.id, { by: 'ended' }, now));
    expect((await getIssue(server, issue.id)).run).toMatchObject({ attention: null, shelf: null });
  });
});

describe('关注接线：真实 HTTP + 假 Dispatcher', () => {
  it('活动摘要前 300 个字符，长度和会话条目保留全文：agent_reply 和 user_message', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    const text = '长回复内容'.repeat(80) + '结尾';
    dispatcher.emitMessage(sessionId, { type: 'assistant', message: { content: [{ type: 'text', text }] } });
    const end = dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, end.seq);
    const reply = activities(server, issue.id).find(row => row.kind === 'agent_reply')!;
    expect(reply.data).toEqual({ excerpt: text.slice(0, 300), length: text.length });
    expect((await getItems(server, sessionId)).find(item => item.id === reply.sessionItemId)).toMatchObject({ kind: 'assistant_text', text });

    const words = '长消息内容'.repeat(80) + '结尾';
    const { item } = await issueService(server).sendMessage(sessionId, words);
    if (!item) throw new Error('expected delivered input');
    const message = activities(server, issue.id).find(row => row.kind === 'user_message')!;
    expect(message.data).toEqual({ excerpt: words.slice(0, 300), length: words.length });
    expect(message.sessionItemId).toBe(item.id);
    expect((await getItems(server, sessionId)).find(row => row.id === item.id)).toMatchObject({ kind: 'user_message', text: words });
  });

  it('新回合结束抢在消息成功回执前到达时，不清除新停止的关注', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    const sends = dispatcher.commandsNamed('session.send').length;
    const release = dispatcher.hold('session.send');
    const sent = issueService(server).sendMessage(sessionId, '继续');
    await dispatcher.waitForCommand('session.send', sends);
    const end = dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, end.seq);
    settlesThere(dispatcher);
    await replicated(dispatcher, sessionId);
    const before = (await getIssue(server, issue.id)).run.attention;
    expect(before?.reason ?? null).toBe(byEngine('input-in-flight-not-settled', { legacy: 'turn_end', device: null }));
    release({ kind: 'result', name: 'session.send', ok: true, payload: {} });
    await sent;
    // The device returns the message at its item: the receipt comes after (message-at-item).
    await waitFor(
      async () => (await getItems(server, sessionId)).findLast((item) => item.kind === 'user_message')?.delivery === 'delivered' || undefined,
      'the message delivered',
    );
    expect((await getIssue(server, issue.id)).run.attention).toEqual(before);
  });

  it('消息失败不清除关注或搁置，成功之后才清除；记录消息送达状态', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    await dispatcher.waitForAck(sessionId, dispatcher.emit('event.session.message.result', { sessionId }).seq);
    settlesThere(dispatcher);
    await replicated(dispatcher, sessionId);
    const before = (await getIssue(server, issue.id)).run.attention;
    dispatcher.timeOut('session.send');
    // The old way's send fails at once; the device returns the message at its item and the failure comes after (message-at-item).
    const sendFails = async (text: string) => {
      const sent = issueService(server).sendMessage(sessionId, text);
      if (byEngine('message-at-item', { legacy: true, device: false })) await expect(sent).rejects.toThrow();
      else {
        await sent;
        await waitFor(
          async () => (await getItems(server, sessionId)).findLast(item => item.kind === 'user_message')?.delivery === 'unknown' || undefined,
          'the message not delivered',
        );
      }
    };
    await sendFails('失败消息');
    expect((await getIssue(server, issue.id)).run.attention).toEqual(before);
    server.runtime.db.transaction(tx => clearAttention(tx, issue.id, { by: 'shelved' }, server.clock.now().toISOString()));
    await sendFails('再失败');
    expect((await getIssue(server, issue.id)).run.shelf?.reason).toBe('turn_end');
    dispatcher.on('session.send', command => ({ kind: 'result', name: command.name, ok: true, payload: {} }));
    await issueService(server).sendMessage(sessionId, '成功消息');
    await waitFor(async () => { const i = await getIssue(server, issue.id); return (i.run.attention === null && i.run.shelf === null) || undefined; }, 'the attention and the shelf cleared');
    const messages = activities(server, issue.id).filter(row => row.kind === 'user_message');
    expect(messages.map(row => row.data)).toEqual([
      { excerpt: '失败消息', length: 4 }, { excerpt: '再失败', length: 3 }, { excerpt: '成功消息', length: 4 },
    ]);
  });

  it('自动恢复失败记 error，活动锚点与原始错误一同写入', async () => {
    const server = await startTestServer();
    const { dispatcher, issue } = await startSession(server);
    await restartDispatcher(server, dispatcher, next => next.replyWith('session.start', 'result.session.start.error'));
    await waitFor(() => server.runtime.db.select().from(issueRuns).where(eq(issueRuns.issueId, issue.id)).get()?.attentionReason === 'error', 'auto resume failure');
    expect(activities(server, issue.id).find(row => row.kind === 'error')).toMatchObject({ attentionSince: (await getIssue(server, issue.id)).run.attention.since });
  });


  it('兜底前的新回合或新事件取消旧检查；自己再次结束按新时间置位', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.emit('event.session.message.background-tasks', { sessionId });
    dispatcher.emit('event.session.message.result', { sessionId });
    dispatcher.emitMessage(sessionId, { type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    dispatcher.emit('event.session.message.assistant', { sessionId });
    await dispatcher.waitForAck(sessionId, 5);
    await sleep(60);
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
    await turnOver(dispatcher, sessionId);
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('turn_end');
    const replies = activities(server, issue.id).filter(row => row.kind === 'agent_reply');
    expect(replies).toHaveLength(1);
    expect(replies[0]?.sessionItemId).not.toBeNull();
  });

  it('非阻塞提问只记活动；没有正文的 plan 等待仍然置位但没有活动锚点', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await codexSession(server, { planMode: true });
    dispatcher.emit('event.session.request.codex-question', { sessionId, payload: {
      requestId: 'nonblocking', name: 'item/tool/requestUserInput', input: { isBlocking: false, questions: [{ id: 'q', question: '问一下', isOther: true }] },
    } } as never);
    await dispatcher.waitForAck(sessionId, 2);
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
    expect(activities(server, issue.id).some(row => row.kind === 'question')).toBe(true);
    // Claude's unreadable ExitPlanMode request has no version: a session of Claude's own.
    const other = await startTestServer();
    const claude = await startSession(other, { planMode: true });
    claude.dispatcher.emit('event.session.request.exit-plan', { sessionId: claude.sessionId, payload: { requestId: 'unreadable', name: 'ExitPlanMode', input: {} } } as never);
    await claude.dispatcher.waitForAck(claude.sessionId, 2);
    expect((await getIssue(other, claude.issue.id)).run.attention?.reason).toBe('plan');
    expect(other.runtime.db.select().from(issueRuns).where(eq(issueRuns.issueId, claude.issue.id)).get()?.attentionActivityId).toBeNull();
  });

  it('历史阻塞提问没有关注时，新非阻塞提问不能替它回填关注', async () => {
    const { server, dispatcher, issue, sessionId } = await asked();
    server.runtime.db.transaction(tx => {
      clearAttention(tx, issue.id, { by: 'ended' }, server.clock.now().toISOString());
      tx.update(sessions).set({ agent: 'codex', agentSessionId: 'root' }).where(eq(sessions.id, sessionId)).run();
    });
    dispatcher.emit('event.session.request.codex-question', { sessionId, payload: {
      requestId: 'optional-later', name: 'item/tool/requestUserInput', input: { isBlocking: false, questions: [{ id: 'optional', question: '可选提问', isOther: true }] },
    } } as never);
    await dispatcher.waitForAck(sessionId, 3);
    expect((await getIssue(server, issue.id)).run.session.waitingForUser).toBe('question');
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
  });

  it('Codex 完成回合带 plan 按 plan 优先；新回合不作废 plan，关注留着；删掉 plan 后普通结束置 turn_end', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId, thread } = await codexSession(server, { planMode: true });
    const emit = async (method: string, params: Record<string, unknown>) => {
      const event = dispatcher.emitMessage(sessionId, { method, params: { threadId: thread, ...params } });
      await dispatcher.waitForAck(sessionId, event.seq);
    };
    await emit('turn/started', { turn: { id: 't1' } });
    await emit('item/completed', { turnId: 't1', item: { id: 'p', type: 'plan', text: '# Codex Plan' } });
    await emit('turn/completed', { turn: { id: 't1', status: 'completed' } });
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('plan');
    expect(activities(server, issue.id).find(row => row.kind === 'plan_version')?.data).toMatchObject({ title: 'Codex Plan', version: 1 });
    expect(activities(server, issue.id).find(row => row.kind === 'plan_version')?.attentionSince).toBe((await getIssue(server, issue.id)).run.attention.since);
    // Only a newer version cancels a plan (kb/plans/2026-11-11-plan-as-issue-data.md).
    await emit('turn/started', { turn: { id: 't2' } });
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('plan');
    await emit('turn/completed', { turn: { id: 't2', status: 'completed' } });
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('plan');
    const itemId = (activities(server, issue.id).find(row => row.kind === 'plan_version')!.data as { itemId: string }).itemId;
    expect((await server.api.delete(`/api/issues/${issue.id}/items/${itemId}`)).status).toBe(200);
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
    await emit('turn/started', { turn: { id: 't3' } });
    await emit('turn/completed', { turn: { id: 't3', status: 'completed' } });
    settlesThere(dispatcher);
    await replicated(dispatcher, sessionId);
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('turn_end');
  });
  it('提问及活动一起写入，回答送达才清除；推送包含活动变化', async () => {
    const { server, dispatcher, issue, sessionId } = await asked();
    expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason: 'question', since: server.clock.now().toISOString() });
    expect(activities(server, issue.id).find(row => row.kind === 'question')).toMatchObject({ data: { requestId: REQUEST_ID, count: 4 }, attentionSince: server.clock.now().toISOString() });
    const pushes: string[] = [];
    const unsubscribe = server.runtime.bus.subscribe(event => pushes.push(event.type));
    const response = await server.api.post(`/api/sessions/${sessionId}/requests/${REQUEST_ID}/answer`, answer);
    // Delivered is what the device's rows say: the answer's result can come before they reach the server.
    await replicated(dispatcher, sessionId);
    unsubscribe();
    expect(response.status).toBe(200);
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
    expect(pushes).toContain('issue.activity.updated');
  });

  it('回答超时不清除，since 和活动 outcome 不变', async () => {
    const limits = new Limits();
    const { server, dispatcher, issue, sessionId } = await asked(limits);
    const before = (await getIssue(server, issue.id)).run.attention;
    dispatcher.timeOut('session.answer');
    // A command that outlives its time limit goes on at the device and is answered as sent (stop-ack-later).
    const answered = server.api.post(`/api/sessions/${sessionId}/requests/${REQUEST_ID}/answer`, answer);
    await runsOut(limits);
    expect((await answered).status).toBe(byEngine('stop-ack-later', { legacy: 504, device: 200 }));
    expect((await getIssue(server, issue.id)).run.attention).toEqual(before);
    expect(activities(server, issue.id).find(row => row.kind === 'question')?.attentionOutcome).toBeNull();
  });

  it('plan 批注成功清除；V2 重新计时；执行它：停止失败保留关注，启动成功清除', async () => {
    const limits = new Limits();
    const server = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
    server.clock.freeze();
    const { dispatcher, issue, sessionId } = await startSession(server, { planMode: true });
    emitPlan(dispatcher, sessionId);
    await dispatcher.waitForAck(sessionId, 2);
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('plan');
    const path = await planVersionPath(server, issue.id);
    expect((await server.api.post(`${path}/revise`, { annotations: [], comment: '修改' })).status).toBe(200);
    await waitFor(async () => (await getIssue(server, issue.id)).run.attention === null || undefined, 'the attention cleared');
    server.clock.advance(1000);
    emitPlan(dispatcher, sessionId, { requestId: 'plan-v2' });
    await dispatcher.waitForAck(sessionId, 3);
    expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason: 'plan', since: server.clock.now().toISOString() });

    const before = (await getIssue(server, issue.id)).run.attention;
    const second = path.replace(/1$/, '2');
    dispatcher.timeOut('session.stop');
    const refused = server.api.post(`${second}/execute`);
    await runsOut(limits);
    expect((await refused).status).toBe(byEngine('stop-waits-for-end', { legacy: 504, device: 409 }));
    expect((await getIssue(server, issue.id)).run.attention).toEqual(before);
    dispatcher.on('session.stop', command => {
      dispatcher.emit('event.session.ended.stopped', { sessionId });
      return { kind: 'result', name: command.name, ok: true, payload: {} };
    });
    expect((await startedBy(server, server.api.post(`${second}/execute`), dispatcher)).status).toBe(200);
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
    // Superseded plan events remain history, but cannot resurrect planning attention.
    emitPlan(dispatcher, sessionId, { requestId: 'late-plan' });
    await dispatcher.waitForAck(sessionId, 5);
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
  });

  it('plan 批注失败保留关注', async () => {
    const limits = new Limits();
    const server = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
    const { dispatcher, issue, sessionId } = await startSession(server, { planMode: true });
    emitPlan(dispatcher, sessionId);
    await dispatcher.waitForAck(sessionId, 2);
    const path = await planVersionPath(server, issue.id);
    dispatcher.timeOut('session.answer');
    // A command that outlives its time limit goes on at the device and is answered as sent (stop-ack-later).
    const revised = server.api.post(`${path}/revise`, { annotations: [], comment: '修改' });
    await runsOut(limits);
    expect((await revised).status).toBe(byEngine('stop-ack-later', { legacy: 504, device: 200 }));
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('plan');
    // The old way's version is still waiting and can be sent back again; the device's is on its way.
  });

  it('错误回合需要关注，重试失败不重置 since，重试成功清除', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.emitMessage(sessionId, { type: 'result', subtype: 'error_during_execution', is_error: true });
    await dispatcher.waitForAck(sessionId, 2);
    const before = (await getIssue(server, issue.id)).run.attention;
    expect(before?.reason).toBe('error');
    dispatcher.on('session.stop', command => {
      dispatcher.emit('event.session.ended.stopped', { sessionId });
      return { kind: 'result', name: command.name, ok: true, payload: {} };
    });
    dispatcher.replyWith('session.start', 'result.session.start.error');
    await server.api.post(`/api/issues/${issue.id}/start`);
    expect((await getIssue(server, issue.id)).run.attention).toEqual(before);
    dispatcher.replyWith('session.start', 'result.session.start.ok');
    await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`), dispatcher);
    await waitFor(async () => (await getIssue(server, issue.id)).run.attention === null || undefined, 'the attention cleared');
  });

  it('后台任务清空兜底使用清空时刻；无关事件和历史闲置不回填关注', async () => {
    const server = await startTestServer();
    server.clock.freeze();
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.emit('event.session.message.background-tasks', { sessionId });
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 3);
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
    server.clock.advance(1000);
    dispatcher.emitMessage(sessionId, { type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    await dispatcher.waitForAck(sessionId, 4);
    settlesThere(dispatcher);
    await waitFor(() => server.runtime.db.select().from(issueRuns).where(eq(issueRuns.issueId, issue.id)).get()?.attentionReason === 'turn_end', 'idle fallback', 12_000);
    expect((await getIssue(server, issue.id)).run.attention?.since).toBe(server.clock.now().toISOString());
    server.runtime.db.transaction(tx => clearAttention(tx, issue.id, { by: 'ended' }, server.clock.now().toISOString()));
    dispatcher.emitMessage(sessionId, { type: 'system', subtype: 'unrelated' });
    await dispatcher.waitForAck(sessionId, 5);
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
  }, 15_000);

  it('打断后置位，消息成功清除；消息先到时合并打断而不再置位', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    await issueService(server).interrupt(sessionId);
    dispatcher.emitMessage(sessionId, { type: 'result', subtype: 'error_during_execution', is_error: true });
    await dispatcher.waitForAck(sessionId, 2);
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('interrupted');
    expect(activities(server, issue.id).find(row => row.kind === 'interrupt')?.attentionSince).not.toBeNull();
    await issueService(server).sendMessage(sessionId, '继续');
    // The message returns at its item; its delivery clears the attention (message-at-item).
    await waitFor(async () => (await getIssue(server, issue.id)).run.attention === null || undefined, 'the attention cleared');
    await issueService(server).interrupt(sessionId);
    await issueService(server).sendMessage(sessionId, '先收到消息');
    dispatcher.emitMessage(sessionId, { type: 'result', subtype: 'error_during_execution', is_error: true });
    await dispatcher.waitForAck(sessionId, 3);
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
  });

  it('进程 failed、exited、stopped 的关注规则', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    for (const reason of ['failed', 'exited', 'stopped'] as const) {
      const project = await createProject(server, `/Users/me/Code/${reason}`);
      const issue = await startedBy(server, createIssue(server, project.id, { start: true }), dispatcher);
      const sessionId: string = issue.run.session.id;
      await dispatcher.waitForAck(sessionId, 1);
      const event = dispatcher.emit('event.session.ended.failed', { sessionId, payload: { reason } } as never);
      await dispatcher.waitForAck(sessionId, event.seq);
      // A process that exits at work is brought back by the device, once (restart-lost-twice): the turn did not end.
      const exited = byEngine('restart-lost-twice', { legacy: 'turn_end', device: null });
      expect((await getIssue(server, issue.id)).run.attention?.reason ?? null, reason).toBe(reason === 'failed' ? 'error' : reason === 'exited' ? exited : null);
    }
  });

  it('Issue 正在结束时（quiet）仍写活动但不置位，旧会话的事件不能改当前关注', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    const ending = vi.spyOn(server.runtime.issueSessions, 'isEnding').mockReturnValue(true);
    const failed = dispatcher.emit('event.session.message.result-error', { sessionId });
    await dispatcher.waitForAck(sessionId, failed.seq);
    await waitFor(() => activities(server, issue.id).some(row => row.kind === 'error') || undefined, 'the error activity');
    expect((await getIssue(server, issue.id)).run.attention).toBeNull();
    ending.mockRestore();
    const original = server.runtime.db.select().from(sessions).where(eq(sessions.id, sessionId)).get()!;
    server.runtime.db
      .insert(sessions)
      .values({ ...original, id: 'ses_newer', previousSessionId: sessionId, createdAt: server.clock.now().toISOString() })
      .run();
    server.runtime.db.transaction(tx => raiseAttention(tx, issue.id, 'reopened', {}, server.clock.now().toISOString()));
    const again = dispatcher.emit('event.session.message.result-error', { sessionId });
    await dispatcher.waitForAck(sessionId, again.seq);
    await replicated(dispatcher, sessionId);
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('reopened');
  });

  it.each(['auto_resume_off', 'recently_resumed'] as const)('Dispatcher 重启不恢复时 note=%s，用户恢复成功清除', async note => {
    const server = await startTestServer({ autoResume: note !== 'auto_resume_off' });
    const started = await startSession(server);
    const { issue, sessionId } = started;
    let dispatcher = started.dispatcher;
    if (note === 'recently_resumed') {
      // The old way keeps when it resumed the session; the device has resumed it by itself once before it is lost again.
      dispatcher = await restartDispatcher(server, dispatcher);
      await dispatcher.waitForAck(sessionId, dispatcher.emit('event.session.started', { sessionId }).seq);
    }
    const next = await restartDispatcher(server, dispatcher);
    await waitFor(() => server.runtime.db.select().from(issueRuns).where(eq(issueRuns.issueId, issue.id)).get()?.attentionReason === 'resume_needed', 'resume attention');
    expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason: 'resume_needed', note });
    expect(activities(server, issue.id).findLast(row => row.kind === 'session_interrupted')?.data).toEqual({ notResumed: note });
    expect(next.commandsNamed('session.start')).toHaveLength(0);
    const resumed = await startedBy(
      server,
      issueService(server).resume(sessionId, byEngine('resume-without-text', { legacy: undefined, device: '继续' })),
      next,
    );
    expect(resumed.startError).toBeNull();
    await waitFor(async () => (await getIssue(server, issue.id)).run.attention === null || undefined, 'the attention cleared');
  });

  it('session_not_found 置位 session_lost，恢复失败保留第一次 since', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.on('session.send', command => ({ kind: 'result', name: command.name, ok: false, error: { code: 'session_not_found', message: 'gone' } }));
    // The device returns the message at its item and the process refuses it after (message-at-item).
    const sent = issueService(server).sendMessage(sessionId, '继续');
    if (byEngine('message-at-item', { legacy: true, device: false })) await expect(sent).rejects.toThrow();
    else await sent;
    await waitFor(async () => (await getIssue(server, issue.id)).run.attention?.reason === 'resume_needed' || undefined, 'resume_needed');
    const before = (await getIssue(server, issue.id)).run.attention;
    expect(before).toMatchObject({ reason: 'resume_needed', note: 'session_lost' });
    dispatcher.replyWith('session.start', 'result.session.start.error');
    await issueService(server).resume(sessionId, byEngine('resume-without-text', { legacy: undefined, device: '继续' }));
    expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason: 'error', since: before.since });
  });
});

// The first four cases also guard Web's planTitle in apps/web/test/plan-review.test.ts.
describe('Server plan 标题沿用 Web 的共同用例', () => {
  it.each([
    ['先说明一下。\n\n## 登录接口 `POST /login`\n\n# 后面的一级标题\n', '登录接口 POST /login'],
    ['# **重构**会话列表 #\n', '重构会话列表'],
    ['```md\n# 代码块里的不算\n```\n\n## 真正的标题\n', '真正的标题'],
    ['只有一段话。\n', undefined],
    ['~~~markdown\n# 跳过\n~~~\n### __标题__', '标题'],
  ])('%s', (text, expected) => {
    expect(planTitle(text!)).toBe(expected);
  });
});
