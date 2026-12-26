import { nextPosition } from '../src/domain/issues/timeline.ts';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { issueActivities, issueRunActivities, sessionItems } from '../src/db/schema.ts';
import { createIssue, createProject, getIssue, getItems, startSession, startTestServer, type TestServer } from './support/harness.ts';
import { emitQuestion, livePlanQuestion, REQUEST_ID } from './support/questions.ts';
import { emitPlan, getIssueItems, planVersionPath } from './support/plans.ts';
import { openStream } from './support/stream.ts';
import { restartDispatcher } from './support/restart.ts';
import { issueService, settles, startedBy, startedThere, startsWhenOnDevice } from './support/engine.ts';
import { waitFor } from './support/wait.ts';
import { Limits } from './support/issue-bench.ts';
import { deviceOnly } from './support/differences.ts';

async function history(s: TestServer, id: string): Promise<any[]> {
  const r = await s.api.get(`/api/issues/${id}/activities`);
  expect(r.status).toBe(200);
  return r.body.activities;
}

describe('Issue 活动完整读取与推送', () => {
  // 审阅组 7 S4: the send outlived the command time limit and returned pending; the activity finds its message once
  // the device has it, and says how it went from then on.
  deviceOnly('stop-ack-later')('消息过了命令时限才到设备：活动之后指向这条消息，读出送达情况', async () => {
    const limits = new Limits();
    const s = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
    const { dispatcher, issue, sessionId } = await startSession(s);
    const release = dispatcher.hold('sessions.send');
    const sending = s.api.post(`/api/sessions/${sessionId}/messages`, { text: '晚到的话' });
    await waitFor(() => limits.waiting > 0, 'the answer to wait for the device');
    limits.expire();
    const sent = await sending;
    expect(sent.body.pending).toBe(true);
    release();
    const message = async () => (await history(s, issue.id)).find(a => a.kind === 'user_message' && a.data.excerpt === '晚到的话');
    expect(await waitFor(async () => ((await message())?.subject.delivery === 'delivered' ? message() : undefined), 'the message delivered')).toMatchObject({ subject: { delivery: 'delivered' } });
  });

  it.each(['', '收到'])('提问带着前文，答完只记新的回合回复（%s）', async after => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s);
    const say = (text: string) => dispatcher.emitMessage(sessionId, { type: 'assistant', message: { content: [{ type: 'text', text }] } });
    const words = '结论'.repeat(175);
    say(words);
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await dispatcher.waitForAck(sessionId, 3);
    const answer = await s.api.post(`/api/sessions/${sessionId}/requests/${REQUEST_ID}/answer`, { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] });
    expect(answer.status).toBe(200);
    if (after) say(after);
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, after ? 5 : 4);
    const all = await history(s, issue.id);
    const source = (await getItems(s, sessionId)).find(i => i.kind === 'assistant_text' && i.text === words)!;
    expect(all.filter(a => a.kind === 'agent_reply').map(a => a.data.excerpt)).toEqual(after ? [after] : []);
    expect(all.find(a => a.kind === 'question').subject.reply).toEqual({ itemId: source.id, excerpt: words.slice(0, 300), length: 350 });
  });

  it('上一回合的文字不出现在提问里', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s);
    dispatcher.emitMessage(sessionId, { type: 'assistant', message: { content: [{ type: 'text', text: '上回合' }] } });
    dispatcher.emit('event.session.message.result', { sessionId });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await dispatcher.waitForAck(sessionId, 4);
    expect((await history(s, issue.id)).find(a => a.kind === 'question').subject).not.toHaveProperty('reply');
  });

  it('plan 前的文字照旧留在回合回复', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    dispatcher.emitMessage(sessionId, { type: 'assistant', message: { content: [{ type: 'text', text: '计划说明' }] } });
    emitPlan(dispatcher, sessionId);
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 4);
    expect((await history(s, issue.id)).filter(a => a.kind === 'agent_reply')).toMatchObject([{ data: { excerpt: '计划说明' } }]);
  });

  it('detached 回答消息失败时 question 的 viaMessage 仍主动推送，保留等待和原关注区间', async () => {
    const s = await startTestServer({ autoResume: false });
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await dispatcher.waitForAck(sessionId, 2);
    expect((await history(s, issue.id)).find(a => a.kind === 'question').subject).not.toHaveProperty('reply');
    // The process is gone with its Dispatcher: the question waits on, detached; the answer goes as a message, which
    // brings the session back, and that start fails.
    const back = await restartDispatcher(s, dispatcher);
    await waitFor(async () => (await getItems(s, sessionId)).find(i => i.requestId === REQUEST_ID)?.detached === true, 'detached');
    const before = await getIssue(s, issue.id);
    const events: any[] = [];
    const unsubscribe = s.runtime.bus.subscribe(e => events.push(e));
    back.replyWith('session.start', 'result.session.start.error');
    try {
      expect((await s.api.post(`/api/sessions/${sessionId}/requests/${REQUEST_ID}/answer`, { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] })).status).toBe(422);
      expect(events).toContainEqual(expect.objectContaining({ type: 'issue.activity.updated', activity: expect.objectContaining({ kind: 'question', subject: expect.objectContaining({ state: 'pending', viaMessage: true }) }) }));
      expect((await getIssue(s, issue.id)).run.attention).toEqual(before.run.attention);
    } finally { unsubscribe(); }
  });

  it('进程带着在途用户消息没了：消息改为 unknown 时也推完整活动', async () => {
    const s = await startTestServer({ autoResume: false });
    const { dispatcher, issue, sessionId } = await startSession(s);
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 2);
    const events: any[] = [];
    const unsubscribe = s.runtime.bus.subscribe(e => events.push(e));
    const stream = await openStream(s);
    const release = dispatcher.hold('session.send');
    const sends = dispatcher.commandsNamed('session.send').length;
    const pending = s.api.post(`/api/sessions/${sessionId}/messages`, { text: '消息' });
    try {
      await dispatcher.waitForCommand('session.send', sends);
      // The message was handed to the process, which went with its Dispatcher before it said whether it got it.
      // (What the send answers meanwhile is unknown-delivery-no-toast's; not asked here.)
      await restartDispatcher(s, dispatcher);
      await stream.waitForEvent('issue.activity.updated', e => e.activity.kind === 'user_message' && e.activity.subject.delivery === 'unknown');
      expect(events).toContainEqual(expect.objectContaining({ type: 'issue.activity.updated', activity: expect.objectContaining({ kind: 'user_message', subject: { delivery: 'unknown' } }) }));
      expect((await history(s, issue.id)).find(a => a.kind === 'user_message').subject.delivery).toBe('unknown');
    } finally { unsubscribe(); await stream.close(); release(); await pending; }
  });

  it('detached 回答作为恢复消息只更新 question 主体；viaMessage=true 且不另记 user_message', async () => {
    const s = await startTestServer({ autoResume: false });
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await dispatcher.waitForAck(sessionId, 2);
    // The process is gone with its Dispatcher: the question waits on, detached.
    const back = await restartDispatcher(s, dispatcher);
    await waitFor(async () => (await getItems(s, sessionId)).find(i => i.requestId === REQUEST_ID)?.detached === true, 'detached');
    const stream = await openStream(s);
    try {
      const answering = s.api.post(`/api/sessions/${sessionId}/requests/${REQUEST_ID}/answer`, { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }], comment: ' 原文 ' });
      const result = await startedBy(s, answering, back);
      expect(result.status).toBe(200);
      await stream.waitForEvent('issue.activity.updated', e => e.activity.kind === 'question' && e.activity.subject.state === 'answered' && e.activity.subject.viaMessage);
      const all = await history(s, issue.id);
      expect(all.find(a => a.kind === 'question').subject).toMatchObject({ comment: ' 原文 ', viaMessage: true });
      expect(all.some(a => a.kind === 'user_message')).toBe(false);
    } finally { await stream.close(); }
  });

  it('已搁置请求作废也推完整 question 主体，不依赖清除关注的推送；plan 仍等你审阅', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    emitPlan(dispatcher, sessionId);
    await dispatcher.waitForAck(sessionId, 3);
    await s.api.post(`/api/issues/${issue.id}/shelve`);
    const stream = await openStream(s);
    try {
      expect((await s.api.post(`/api/issues/${issue.id}/cancel`, { interrupt: true })).status).toBe(200);
      await stream.waitForEvent('issue.activity.updated', e => e.activity.kind === 'question' && e.activity.subject.state === 'cancelled');
      expect((await history(s, issue.id)).find(a => a.kind === 'question').attention.outcome).toBe('shelved');
      // The plan is the issue's (kb/plans/2026-11-11-plan-as-issue-data.md): ending the issue leaves it waiting.
      expect((await history(s, issue.id)).find(a => a.kind === 'plan_version').subject.state).toBe('pending');
    } finally { await stream.close(); }
  });

  it('重试记 trigger=retry；自动继续记 auto_resume/continued，不另记用户消息', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s);
    dispatcher.emit('event.session.message.result-error', { sessionId });
    await dispatcher.waitForAck(sessionId, 2);
    dispatcher.on('session.stop', () => { dispatcher.emit('event.session.ended.stopped', { sessionId }); return { kind: 'result', name: 'session.stop', ok: true, payload: {} }; });
    expect((await startedBy(s, s.api.post(`/api/issues/${issue.id}/start`), dispatcher)).status).toBe(200);
    await startedThere(dispatcher, sessionId);
    // The process goes with its Dispatcher while it works: it comes back by itself.
    const next = await restartDispatcher(s, dispatcher);
    await next.waitForCommand('session.start');
    await startsWhenOnDevice(s, next, sessionId);
    const all = await history(s, issue.id);
    expect(all.filter(a => a.kind === 'session_started').map(a => a.data.trigger)).toEqual(['start', 'retry', 'auto_resume']);
    expect(all.at(-1)).toMatchObject({ kind: 'session_started', data: { continued: true } });
    expect(all.some(a => a.kind === 'user_message')).toBe(false);
  });

  it('创建快照保留原文；一次草稿保存只记一条 edited，无变化/类别移动不记', async () => {
    const s = await startTestServer();
    await s.connectDispatcher();
    const p = await createProject(s);
    const dep = await createIssue(s, p.id, { title: '依赖原名' });
    const issue = await createIssue(s, p.id, { description: ' 原文\n', extraRequirements: ' 验证 ', dependsOn: [dep.id] });
    expect((await history(s, issue.id))[0]).toMatchObject({ kind: 'created', data: { title: issue.title, description: ' 原文\n', extraRequirements: ' 验证 ' } });
    await s.api.patchCurrentIssue(`/api/issues/${issue.id}`, { title: '新标题', agent: 'codex', model: 'gpt-6.1-sol' });
    const edited = (await history(s, issue.id)).at(-1);
    expect(edited.kind).toBe('edited');
    expect(edited.data.changes.map((c: any) => c.field)).toEqual(['title', 'agent', 'model']);
    await s.api.patchCurrentIssue(`/api/issues/${issue.id}`, { title: '新标题', dependsOn: [dep.id, dep.id] });
    const cats = (await s.api.get(`/api/projects/${p.id}/categories`)).body.categories;
    await s.api.post(`/api/issues/${issue.id}/move`, { categoryId: cats.find((c: any) => c.type === 'todo').id });
    expect(await history(s, issue.id)).toHaveLength(2);
    await s.api.patchCurrentIssue(`/api/issues/${issue.id}`, { dependsOn: [], description: '新描述' });
    expect((await history(s, issue.id)).at(-1).data.changes).toContainEqual({ field: 'dependsOn', before: [{ id: dep.id, number: dep.number, title: '依赖原名' }], after: [] });
  });

  it('活动按同毫秒写入顺序读取，不补历史，未知 Issue 和未登录不能读取', async () => {
    const s = await startTestServer();
    const { issue } = await startSession(s);
    const at = s.clock.now().toISOString();
    s.runtime.db.insert(issueActivities).values([
      { position: nextPosition(s.runtime.db), id: 'act_zzz', issueId: issue.id, kind: 'accepted', data: {}, createdAt: at, updatedAt: at },
      { position: nextPosition(s.runtime.db), id: 'act_aaa', issueId: issue.id, kind: 'reopened', data: {}, createdAt: at, updatedAt: at },
    ]).run();
    expect((await history(s, issue.id)).slice(-2).map(a => a.id)).toEqual(['act_zzz', 'act_aaa']);
    s.runtime.db.delete(issueRunActivities).where(eq(issueRunActivities.issueId, issue.id)).run();
    s.runtime.db.delete(issueActivities).where(eq(issueActivities.issueId, issue.id)).run();
    expect(await history(s, issue.id)).toEqual([]);
    expect((await s.api.get('/api/issues/missing/activities')).status).toBe(404);
    expect((await s.anonymous().get(`/api/issues/${issue.id}/activities`)).status).toBe(401);
  });

  it('启动和带文字恢复各记 session_started，执行 plan 只记 plan_executed', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    expect((await history(s, issue.id)).filter(a => a.kind === 'session_started')).toMatchObject([{ sessionId, data: { trigger: 'start', name: 'planning', agent: 'claude' } }]);
    dispatcher.on('session.stop', (c) => { dispatcher.emit('event.session.ended.stopped', { sessionId: c.payload.sessionId }); return { kind: 'result', name: 'session.stop', ok: true, payload: {} }; });
    // Its turn over, the user stops it, then resumes it with words.
    const ended = dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, ended.seq);
    await issueService(s).stopSession(sessionId);
    await startedBy(s, s.api.post(`/api/sessions/${sessionId}/resume`, { text: 'x'.repeat(350) }), dispatcher);
    let all = await history(s, issue.id);
    expect(all.at(-1)).toMatchObject({ kind: 'session_started', data: { trigger: 'resume', text: 'x'.repeat(300) } });
    expect(all.at(-1).sessionItemId).toBeTruthy();
    await startedThere(dispatcher, sessionId);
    emitPlan(dispatcher, sessionId);
    await waitFor(async () => (await getIssueItems(s, issue.id)).some(i => i.type === 'plan') || undefined, 'the plan');
    const path = await planVersionPath(s, issue.id);
    const executed = await startedBy(s, s.api.post(`${path}/execute`), dispatcher);
    expect(executed.status).toBe(200);
    all = await history(s, issue.id);
    expect(all.filter(a => a.kind === 'session_started')).toHaveLength(2);
    expect(all.find(a => a.kind === 'plan_executed')).toMatchObject({ sessionId: executed.body.issue.run.session.id, data: { version: 1, agent: 'claude' } });
  });

  it('question 主体回答与 plan 草稿/批注主动推完整活动，不另造消息活动', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s, { planMode: true });
    const stream = await openStream(s);
    try {
      emitQuestion(dispatcher, sessionId, livePlanQuestion());
      await dispatcher.waitForAck(sessionId, 2);
      await s.api.post(`/api/sessions/${sessionId}/requests/${REQUEST_ID}/answer`, { answers: [{ question: 0, labels: ['先只做映射（推荐）'] }] });
      const q = await stream.waitForEvent('issue.activity.updated', e => e.activity.kind === 'question' && e.activity.subject.state === 'answered');
      expect(q.activity.subject.questions[0].answer.labels).toEqual(['先只做映射（推荐）']);
      emitPlan(dispatcher, sessionId);
      await dispatcher.waitForAck(sessionId, 3);
      const path = await planVersionPath(s, issue.id);
      const annotations = [{ id: 'a', quote: '计划', start: 0, end: 2, comment: '修改', createdAt: s.clock.now().toISOString(), updatedAt: s.clock.now().toISOString() }];
      await s.api.put(`${path}/review`, { annotations, comment: '草稿' });
      await stream.waitForEvent('issue.activity.updated', e => e.activity.kind === 'plan_version' && e.activity.subject.comment === '草稿');
      await s.api.post(`${path}/revise`, { annotations, comment: '整体意见' });
      const plan = await stream.waitForEvent('issue.activity.updated', e => e.activity.kind === 'plan_version' && e.activity.subject.state === 'revised');
      expect(plan.activity.subject).toMatchObject({ annotationCount: 1, comment: '整体意见' });
      expect((await history(s, issue.id)).some(a => a.kind === 'user_message')).toBe(false);
    } finally { await stream.close(); }
  });

  it('user_message 主体送达 delivered、failed、unknown 都推送且 updatedAt 单调推进', async () => {
    const s = await startTestServer();
    s.clock.freeze();
    const { dispatcher, issue, sessionId } = await startSession(s);
    const stream = await openStream(s);
    try {
      for (const delivery of ['delivered', 'failed', 'unknown']) {
        if (delivery !== 'delivered') dispatcher.on('session.send', () => ({ kind: 'result', name: 'session.send', ok: false, error: { code: delivery === 'unknown' ? 'send_unknown' : 'send_failed', message: '原始错误' } }));
        await s.api.post(`/api/sessions/${sessionId}/messages`, { text: 'm'.repeat(350) });
        const final = await stream.waitForEvent('issue.activity.updated', e => e.activity.kind === 'user_message' && e.activity.subject.delivery === delivery);
        const first = stream.events.find(e => e.type === 'issue.activity.updated' && e.activity.id === final.activity.id && e.activity.subject.delivery === 'pending');
        expect(final.activity.updatedAt > first.activity.updatedAt, delivery).toBe(true);
        expect(final.activity.data, delivery).toEqual({ excerpt: 'm'.repeat(300), length: 350 });
        expect((await history(s, issue.id)).find(a => a.id === final.activity.id), delivery).toEqual(final.activity);
      }
    } finally { await stream.close(); }
  });

  it('回合只记最后一段文字，错误/打断/无文字回合不记回复，工具与中间文字只留会话', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s);
    dispatcher.emitMessage(sessionId, { type: 'assistant', message: { content: [{ type: 'text', text: '中间' }] } });
    dispatcher.emitMessage(sessionId, { type: 'assistant', message: { content: [{ type: 'text', text: '结论' }] } });
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 4);
    expect((await history(s, issue.id)).filter(a => a.kind === 'agent_reply')).toMatchObject([{ data: { excerpt: '结论', length: 2 } }]);
    dispatcher.emit('event.session.message.result', { sessionId });
    dispatcher.emit('event.session.message.result-error', { sessionId });
    await dispatcher.waitForAck(sessionId, 6);
    expect((await history(s, issue.id)).filter(a => a.kind === 'agent_reply')).toHaveLength(1);
    const reply = (await history(s, issue.id)).find(a => a.kind === 'agent_reply');
    expect((await getItems(s, sessionId)).find(i => i.id === reply.sessionItemId)?.text).toBe('结论');
  });

  it('搁置、验证、重开活动带关注区间并全局推送', async () => {
    const s = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(s);
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 2);
    settles(s, dispatcher);
    await waitFor(async () => (await getIssue(s, issue.id)).run.attention?.reason === 'turn_end' || undefined, 'turn_end');
    expect((await s.api.post(`/api/issues/${issue.id}/shelve`)).status).toBe(200);
    await s.api.post(`/api/issues/${issue.id}/accept`);
    const stream = await openStream(s);
    try {
      await s.api.post(`/api/issues/${issue.id}/reopen`);
      await stream.waitForEvent('issue.activity.updated', e => e.activity.kind === 'reopened' && e.activity.attention !== null);
      expect((await history(s, issue.id)).slice(-3).map(a => a.kind)).toEqual(['shelved', 'accepted', 'reopened']);
      expect((await getIssue(s, issue.id)).run.attention.reason).toBe('reopened');
    } finally { await stream.close(); }
  });
});
