import { startedBy } from './support/engine.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { byEngine, deviceOnly } from './support/differences.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { type TestServer, createIssue, getItems, startSession, startTestServer, waitFor } from './support/harness.ts';
import {
  PLAN_REQUEST_ID,
  emitPlan,
  exitPlanMode,
  getIssueItems,
  planVersion,
  planVersionPath,
  versionPath,
} from './support/plans.ts';
import { REQUEST_ID, emitQuestion, livePlanQuestion } from './support/questions.ts';
import { openStream } from './support/stream.ts';

// Issue 的 item（kb/plans/2026-09-30-plan-as-issue-item.md「两边共同遵守的约定」）：每个 Issue 的 plan 是一个
// item，每次带着 plan 的 ExitPlanMode 请求是它的一个版本。版本怎么来、怎么读、请求的状态怎么带动它。

const ISO = expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
const PLAN_FILE = '/Users/me/.claude/plans/sample-issue-planning-notes.md';

const ANNOTATION = {
  id: 'ann_1',
  quote: '看板视图',
  start: 10,
  end: 14,
  comment: ' 先不做拖拽 ',
  createdAt: '2026-09-30T04:00:00.000Z',
  updatedAt: '2026-09-30T04:00:00.000Z',
};

interface Planning {
  server: TestServer;
  dispatcher: FakeDispatcher;
  issue: any;
  sessionId: string;
}

/** A running plan mode session that has not asked to leave plan mode yet: seq 1. */
async function planning(): Promise<Planning> {
  const server = await startTestServer();
  const { dispatcher, issue, sessionId } = await startSession(server, { planMode: true });
  return { server, dispatcher, issue, sessionId };
}

/** claude asks to leave plan mode with a plan of its own text: the nth request of the session. */
function submit(dispatcher: FakeDispatcher, sessionId: string, n: number, plan = `# 第 ${n} 版\n`): string {
  const requestId = `req_plan_${n}`;
  emitPlan(dispatcher, sessionId, {
    requestId,
    toolUseId: `toolu_plan_${n}`,
    input: { plan, planFilePath: PLAN_FILE },
  });
  return requestId;
}

function cancel(dispatcher: FakeDispatcher, sessionId: string, requestId: string, reason = 'interrupted'): void {
  dispatcher.emit('event.session.request_cancelled', { sessionId, payload: { requestId, reason } } as never);
}

async function requestItem(server: TestServer, sessionId: string, requestId: string): Promise<any> {
  return (await getItems(server, sessionId)).find((item) => item.kind === 'request' && item.requestId === requestId);
}

/** Answers session.stop like the real dispatcher: the pending request is withdrawn and session.ended goes out before the result. */
function stopLikeTheDispatcher(dispatcher: FakeDispatcher, sessionId: string, requestId: string): void {
  dispatcher.on('session.stop', () => {
    cancel(dispatcher, sessionId, requestId, 'stopped');
    dispatcher.emit('event.session.ended.stopped', { sessionId });
    return { kind: 'result', name: 'session.stop', ok: true, payload: {} };
  });
}

describe('版本的产生', () => {
  it('还没有 plan 时 items 是空的；claude 第一次请求退出 plan mode：Issue 有了一个 plan item 和它的第一版，等你审阅；真实的那份 plan 原样存着，时间线上的请求指向它，仍带着 claude 的原始输入', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    const none = await server.api.get(`/api/issues/${issue.id}/items`);
    expect(none.status).toBe(200);
    expect(none.body).toEqual({ items: [] });

    emitPlan(dispatcher, sessionId);
    await dispatcher.waitForAck(sessionId, 2);

    expect(await getIssueItems(server, issue.id)).toEqual([
      {
        id: expect.stringMatching(/^ii_[0-9A-Z]{26}$/),
        issueId: issue.id,
        type: 'plan',
        name: null,
        createdAt: ISO,
        updatedAt: ISO,
        versions: [
          {
            id: expect.stringMatching(/^iiv_[0-9A-Z]{26}$/),
            issueItemId: expect.stringMatching(/^ii_/),
            version: 1,
            filePath: exitPlanMode().input.planFilePath,
            sessionId,
            requestId: PLAN_REQUEST_ID,
            sessionReadOnly: false,
            file: null,
            state: 'pending',
            annotations: [],
            decision: null,
            decidedAt: null,
            executionSessionId: null,
            artifactVersions: {},
            createdAt: ISO,
            updatedAt: ISO,
          },
        ],
      },
    ]);
    const [item] = await getIssueItems(server, issue.id);
    expect(item.versions[0].issueItemId).toBe(item.id);

    const { version } = (await server.api.get(await planVersionPath(server, issue.id))).body;
    expect(version.content).toBe(exitPlanMode().input.plan);
    expect(version.content).toHaveLength(8650);

    const request = await requestItem(server, sessionId, PLAN_REQUEST_ID);
    expect(request).toMatchObject({
      kind: 'request',
      toolName: 'ExitPlanMode',
      state: 'pending',
      input: exitPlanMode().input,
      issueItemVersionId: version.id,
    });
    expect(request).not.toHaveProperty('review');
    expect(request).not.toHaveProperty('answer');
    expect((await server.api.get(`/api/sessions/${sessionId}/requests/${PLAN_REQUEST_ID}`)).body.item).toEqual(request);
  });

  it('读一版：列表里的这一版加上全文，全文与请求里的 input.plan 逐字相同', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    const plan = '  # 计划\r\n\n"引号" \\反斜杠\\ \u2028 🧭\t结尾有空白 \n\n';
    submit(dispatcher, sessionId, 1, plan);
    await dispatcher.waitForAck(sessionId, 2);

    const response = await server.api.get(await planVersionPath(server, issue.id));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ version: { ...(await planVersion(server, issue.id)), content: plan } });
    expect(response.body.version.content).toBe(plan);
  });

  it('批注发回之后 claude 再次请求：同一个 item 的第二版，第一版是已发回', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    submit(dispatcher, sessionId, 1);
    await dispatcher.waitForAck(sessionId, 2);
    const path = await planVersionPath(server, issue.id);
    await server.api.post(`${path}/revise`, { annotations: [ANNOTATION] });

    const second = submit(dispatcher, sessionId, 2);
    await dispatcher.waitForAck(sessionId, 3);

    const items = await getIssueItems(server, issue.id);
    expect(items).toHaveLength(1);
    expect(items[0].versions.map((version: any) => [version.version, version.state, version.requestId])).toEqual([
      [1, 'revised', 'req_plan_1'],
      [2, 'pending', second],
    ]);
    expect((await server.api.get(versionPath(issue.id, items[0].id, 2))).body.version.content).toBe('# 第 2 版\n');
    expect((await server.api.get(versionPath(issue.id, items[0].id, 1))).body.version.content).toBe('# 第 1 版\n');
  });

  it('作废的一版也占号：之后再来的是下一个号，编了号不再变；内容相同的重新提交也是新的一版', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    submit(dispatcher, sessionId, 1);
    cancel(dispatcher, sessionId, 'req_plan_1');
    submit(dispatcher, sessionId, 2);
    cancel(dispatcher, sessionId, 'req_plan_2');
    submit(dispatcher, sessionId, 3, '# 第 2 版\n');
    await dispatcher.waitForAck(sessionId, 6);

    const [item] = await getIssueItems(server, issue.id);

    expect(item.versions.map((version: any) => [version.version, version.state, version.requestId])).toEqual([
      [1, 'cancelled', 'req_plan_1'],
      [2, 'cancelled', 'req_plan_2'],
      [3, 'pending', 'req_plan_3'],
    ]);
  });

  it('执行之后，执行会话里又请求退出 plan mode：接着编号，记在执行会话名下', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    submit(dispatcher, sessionId, 1);
    await dispatcher.waitForAck(sessionId, 2);
    stopLikeTheDispatcher(dispatcher, sessionId, 'req_plan_1');
    const executed = await startedBy(server, server.api.post(`${await planVersionPath(server, issue.id)}/execute`));
    const executionId: string = executed.body.version.executionSessionId;

    submit(dispatcher, executionId, 2);
    await dispatcher.waitForAck(executionId, 2);

    const items = await getIssueItems(server, issue.id);
    expect(items).toHaveLength(1);
    expect(items[0].versions.map((version: any) => [version.version, version.state, version.sessionId])).toEqual([
      [1, 'executed', sessionId],
      [2, 'pending', executionId],
    ]);
  });

  it('读不出的 plan（input.plan 不是字符串，或没有）：不建版本，条目不指向任何版本，请求的内容原样在条目上；不占号，之后读得出的一版是 V1；没有 planFilePath 的 filePath 是 null', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    const input = { plan: 42, planFilePath: PLAN_FILE };

    emitPlan(dispatcher, sessionId, { input: input as never });
    await dispatcher.waitForAck(sessionId, 2);

    expect(await getIssueItems(server, issue.id)).toEqual([]);
    expect(await requestItem(server, sessionId, PLAN_REQUEST_ID)).toMatchObject({
      toolName: 'ExitPlanMode',
      state: 'pending',
      input,
      issueItemVersionId: null,
    });

    emitPlan(dispatcher, sessionId, { requestId: 'req_unreadable', input: {} as never });
    emitPlan(dispatcher, sessionId, { requestId: 'req_plan_1', input: { plan: '# 没有路径\n' } as never });
    await dispatcher.waitForAck(sessionId, 4);
    expect(await planVersion(server, issue.id)).toMatchObject({ version: 1, requestId: 'req_plan_1', filePath: null });
  });

  it('提问不建 item；时间线上别的条目都带着 issueItemVersionId: null', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server, { planMode: true });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await dispatcher.waitForAck(sessionId, 2);

    expect(await getIssueItems(server, issue.id)).toEqual([]);
    const items = await getItems(server, sessionId);
    expect(items.map((item) => [item.kind, item.issueItemVersionId])).toEqual([
      ['user_message', null],
      ['session_started', null],
      ['request', null],
    ]);
    expect(items[2].requestId).toBe(REQUEST_ID);
  });

  it('重发的事件不会多出版本', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    submit(dispatcher, sessionId, 1);
    await dispatcher.waitForAck(sessionId, 2);

    // The same event again, as a dispatcher resends what it has not seen acknowledged.
    const payload = {
      requestId: 'req_plan_1',
      name: 'ExitPlanMode',
      toolUseId: 'toolu_plan_1',
      input: { plan: '# 第 1 版\n', planFilePath: PLAN_FILE },
    };
    dispatcher.emit('event.session.request.exit-plan', { sessionId, seq: 2, payload } as never);
    dispatcher.emitMessage(sessionId, { type: 'assistant', message: { content: [{ type: 'text', text: '好了' }] } });
    await dispatcher.waitForAck(sessionId, 3);

    const [item] = await getIssueItems(server, issue.id);
    expect(item.versions.map((version: any) => version.version)).toEqual([1]);
    expect((await getItems(server, sessionId)).filter((entry) => entry.kind === 'request')).toHaveLength(1);
  });

  it('两个 Issue 各有自己的 item，各自从 1 开始', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    const other = await startedBy(server, createIssue(server, issue.projectId, { planMode: true, start: true }));
    const otherSessionId: string = other.run.session.id;
    submit(dispatcher, sessionId, 1);
    submit(dispatcher, otherSessionId, 1, '# 另一个 Issue\n');
    submit(dispatcher, otherSessionId, 2, '# 另一个 Issue，第二版\n');
    await dispatcher.waitForAck(sessionId, 2);
    await dispatcher.waitForAck(otherSessionId, 3);

    const [mine] = await getIssueItems(server, issue.id);
    const [theirs] = await getIssueItems(server, other.id);

    expect(mine.id).not.toBe(theirs.id);
    expect(mine.versions.map((version: any) => version.version)).toEqual([1]);
    expect(theirs.versions.map((version: any) => version.version)).toEqual([1, 2]);
    expect(theirs).toMatchObject({ issueId: other.id });
  });
});

describe('推送 issue.item.updated', () => {
  it('新的 plan 请求到达：整个 item 连同全部版本，不带全文；在时间线条目的消息之前', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    const stream = await openStream(server, `?sessionId=${sessionId}`);

    emitPlan(dispatcher, sessionId);
    await stream.waitForEvent('session.item.created', (event) => event.item.kind === 'request');
    await stream.waitForEvent('session.updated', (event) => event.session.waitingForUser === 'plan');
    // The last one expected: each event is a chunk of its own, and the transport may hand them over one at a time.
    await stream.waitForEvent('issue.activity.updated', (event) => event.activity.attention !== null);
    // On the device engine the timeline's request has no version yet: the item's push and the request's with its
    // version come after it (plan-version-later).
    const versionLater = byEngine('plan-version-later', { legacy: false, device: true });
    if (versionLater)
      await stream.waitForEvent('session.item.updated', (event) => event.item.kind === 'request' && event.item.issueItemVersionId != null);
    await stream.close();

    const pushed = stream.events.filter((event) => event.type !== 'ready' && event.type !== 'ping');
    expect(pushed.map((event) => event.type)).toEqual(
      versionLater
        ? ['session.item.created', 'session.updated', 'issue.item.updated', 'issue.activity.updated', 'issue.updated', 'issue.activity.updated', 'session.item.updated']
        : ['issue.item.updated', 'session.item.created', 'session.updated', 'issue.activity.updated', 'issue.updated', 'issue.activity.updated'],
    );
    expect(pushed[3]).toMatchObject({ type: 'issue.activity.updated', issueId: issue.id, activity: { kind: 'plan_version', attention: null, subject: { state: 'pending' } } });
    expect(pushed[4].issue.run.attention).toMatchObject({ reason: 'plan' });
    expect(pushed[5].activity.attention).toMatchObject({ since: pushed[4].issue.run.attention.since, until: null, outcome: null });
    const [item] = await getIssueItems(server, issue.id);
    const itemPush = pushed.find((event) => event.type === 'issue.item.updated');
    expect(itemPush).toEqual({ type: 'issue.item.updated', issueId: issue.id, item });
    expect(JSON.stringify(itemPush)).not.toContain('content');
    // The timeline's request as last pushed points at its version.
    const request = pushed.findLast((event) => event.type.startsWith('session.item.') && event.item.kind === 'request');
    expect(request.item.issueItemVersionId).toBe(item.versions[0].id);
    expect(pushed.find((event) => event.type === 'session.updated').session).toMatchObject({ id: sessionId, waitingForUser: 'plan' });
  });

  it('没有订阅这条会话的连接也收到；多了一版：推送的 item 带着两版', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    const first = await openStream(server);
    submit(dispatcher, sessionId, 1);
    expect((await first.waitForEvent('issue.item.updated')).issueId).toBe(issue.id);
    await first.close();
    expect(first.events.filter((event) => event.type.startsWith('session.item.'))).toEqual([]);

    cancel(dispatcher, sessionId, 'req_plan_1');
    await dispatcher.waitForAck(sessionId, 3);
    const stream = await openStream(server);
    submit(dispatcher, sessionId, 2);
    const pushed = await stream.waitForEvent('issue.item.updated');
    await stream.close();
    expect(pushed.item.versions.map((version: any) => [version.version, version.state])).toEqual([
      [1, 'cancelled'],
      [2, 'pending'],
    ]);
  });

  it('item 的 updatedAt 每次变化都更晚，同一毫秒里的几次变化也各不相同', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    server.clock.freeze();
    const seen: string[] = [];
    const record = async () => {
      const [item] = await getIssueItems(server, issue.id);
      seen.push(item.updatedAt);
      return item;
    };

    submit(dispatcher, sessionId, 1);
    await dispatcher.waitForAck(sessionId, 2);
    const created = await record();
    await server.api.put(`${versionPath(issue.id, created.id, 1)}/review`, { annotations: [ANNOTATION] });
    await record();
    await server.api.put(`${versionPath(issue.id, created.id, 1)}/review`, { annotations: [], comment: '再想想' });
    await record();
    submit(dispatcher, sessionId, 2);
    await dispatcher.waitForAck(sessionId, 3);
    const last = await record();

    expect([...seen].sort()).toEqual(seen);
    expect(new Set(seen).size).toBe(4);
    expect(last.createdAt).toBe(created.createdAt);
  });
});

describe('读 item 和版本：对象不存在', () => {
  it('Issue、item、版本号不存在，版本号不是正整数，item 属于另一个 Issue：都是 404 not_found；没有登录：401', async () => {
    const { server, dispatcher, issue, sessionId } = await planning();
    expect((await server.anonymous().get(`/api/issues/${issue.id}/items`)).status).toBe(401);
    const other = await startedBy(server, createIssue(server, issue.projectId, { planMode: true, start: true }));
    submit(dispatcher, sessionId, 1);
    submit(dispatcher, other.run.session.id, 1);
    await dispatcher.waitForAck(sessionId, 2);
    await dispatcher.waitForAck(other.run.session.id, 2);
    const [mine] = await getIssueItems(server, issue.id);
    const [theirs] = await getIssueItems(server, other.id);

    for (const path of [
      '/api/issues/iss_missing/items',
      versionPath('iss_missing', mine.id, 1),
      versionPath(issue.id, 'ii_missing', 1),
      versionPath(issue.id, mine.id, 2),
      versionPath(issue.id, mine.id, 0),
      versionPath(issue.id, mine.id, '1.5'),
      versionPath(issue.id, mine.id, 'latest'),
      versionPath(issue.id, theirs.id, 1),
      versionPath(other.id, mine.id, 1),
    ]) {
      const response = await server.api.get(path);
      expect(response.status, path).toBe(404);
      expect(response.body.error.code, path).toBe('not_found');
    }
    expect((await server.api.get(versionPath(issue.id, mine.id, 1))).status).toBe(200);
  });
});

describe('请求的状态带动版本', () => {
  /** A plan that waits with a draft on it, and a push channel that is not subscribed to the session. */
  async function waitingWithDraft() {
    const started = await planning();
    const { server, dispatcher, issue, sessionId } = started;
    dispatcher.emitMessage(sessionId, {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: exitPlanMode().toolUseId, name: 'ExitPlanMode', input: {} }] },
    });
    emitPlan(dispatcher, sessionId);
    await dispatcher.waitForAck(sessionId, 3);
    const path = await planVersionPath(server, issue.id);
    await server.api.put(`${path}/review`, { annotations: [ANNOTATION], comment: '整体意见\n' });
    const [before] = await getIssueItems(server, issue.id);
    const stream = await openStream(server);
    return { ...started, path, before, stream };
  }

  // Only a newer version cancels one (kb/plans/2026-11-11-plan-as-issue-data.md).
  it('回合被打断：请求 detached，版本仍等你审阅，草稿还在', async () => {
    const { server, dispatcher, issue, sessionId, before, stream } = await waitingWithDraft();

    cancel(dispatcher, sessionId, PLAN_REQUEST_ID);
    await dispatcher.waitForAck(sessionId, 4);
    await stream.close();

    const [item] = await getIssueItems(server, issue.id);
    expect(item.versions[0]).toMatchObject({
      state: 'pending',
      decision: null,
      annotations: [ANNOTATION],
      comment: '整体意见\n',
    });
    expect(item.versions[0].updatedAt).toBe(before.versions[0].updatedAt);
    expect(await requestItem(server, sessionId, PLAN_REQUEST_ID)).toMatchObject({ state: 'pending', detached: true });
  });

  deviceOnly('gone-request-as-message')('发送批注时进程那边已经没有这个请求：改发消息，版本记为已发回，请求经消息回答', async () => {
    const { server, dispatcher, issue, path, stream, sessionId } = await waitingWithDraft();
    dispatcher.on('session.answer', (command) => ({
      kind: 'result',
      name: command.name,
      ok: false,
      error: { code: 'request_not_found', message: 'no pending request' },
    }));
    const sends = dispatcher.commandsNamed('session.send').length;

    const response = await server.api.post(`${path}/revise`, { annotations: [ANNOTATION] });
    await stream.close();

    expect(response.status).toBe(200);
    await waitFor(async () => (await requestItem(server, sessionId, PLAN_REQUEST_ID)).state === 'answered' || undefined, 'answered');
    expect(await planVersion(server, issue.id)).toMatchObject({ state: 'revised', annotations: [ANNOTATION] });
    expect(dispatcher.commandsNamed('session.send')).toHaveLength(sends + 1);
  });


  it('工具结果到了而 Server 没有记下回答（例如正在重启）：请求记为已回答，版本是 closed', async () => {
    const { server, dispatcher, issue, sessionId, before, stream } = await waitingWithDraft();

    dispatcher.emitMessage(sessionId, {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: exitPlanMode().toolUseId, is_error: true, content: 'rejected' }],
      },
    });
    const pushed = await stream.waitForEvent('issue.item.updated');
    await stream.close();

    expect(pushed.item.versions[0]).toMatchObject({ state: 'closed', decision: null });
    const [item] = await getIssueItems(server, issue.id);
    expect(item.versions[0]).toMatchObject({ state: 'closed', annotations: [ANNOTATION] });
    expect(item.updatedAt > before.updatedAt).toBe(true);
    const request = await requestItem(server, sessionId, PLAN_REQUEST_ID);
    expect(request).toMatchObject({ state: 'answered' });
    expect(request).not.toHaveProperty('answer');
  });

  it('已发回的版本，之后请求被撤回：仍是 revised，不再推送', async () => {
    const { server, dispatcher, issue, sessionId, path, stream } = await waitingWithDraft();
    await server.api.post(`${path}/revise`, { annotations: [ANNOTATION] });
    await stream.waitForEvent('issue.item.updated');
    const pushedBefore = stream.events.filter((event) => event.type === 'issue.item.updated').length;

    cancel(dispatcher, sessionId, PLAN_REQUEST_ID);
    await dispatcher.waitForAck(sessionId, 4);
    await stream.close();

    expect(await planVersion(server, issue.id)).toMatchObject({ state: 'revised', decision: 'revise' });
    expect(stream.events.filter((event) => event.type === 'issue.item.updated')).toHaveLength(pushedBefore);
  });

  it('提问的状态变化不推送 issue.item.updated', async () => {
    const server = await startTestServer();
    const { dispatcher, sessionId } = await startSession(server, { planMode: true });
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await dispatcher.waitForAck(sessionId, 2);
    const stream = await openStream(server, `?sessionId=${sessionId}`);

    cancel(dispatcher, sessionId, REQUEST_ID);
    await stream.waitForEvent('session.item.updated');
    await stream.close();

    expect(stream.events.filter((event) => event.type === 'issue.item.updated')).toEqual([]);
  });
});
