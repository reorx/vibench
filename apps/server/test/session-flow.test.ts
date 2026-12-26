import { BUILT_IN_CLAUDE_RUNTIME } from '../src/domain/claude-runtime.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { and, eq, gt, max } from 'drizzle-orm';
import { asReplicaItems } from '@vibench/sessions';
import { sessionItems } from '../src/db/schema.ts';
import type { ItemData } from '@vibench/sessions';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import {
  createIssue,
  createProject,
  getIssue,
  getItems,
  agentEnvOf,
  sessionNoteOf,
  startSession,
  startTestServer,
  type TestServer,
  waitFor,
} from './support/harness.ts';
import {
  firstGiven,
  given,
  givenTexts,
  issueService,
  lastGiven,
  runEngine,
  saysStarted,
  startedBy,
  startedThere,
  startPayloadOf,
} from './support/engine.ts';
import { Limits } from './support/issue-bench.ts';
import { restartDispatcher } from './support/restart.ts';
import { stopsSessions, turnEnds } from './support/queue.ts';
import { byEngine } from './support/differences.ts';

const CLAUDE_SESSION_ID = '2017d63b-280b-49a1-85d9-1d572a218838';

/** The session's turn ends and its user stops it: ended on both ways (an end nobody asked for is recovered on the device). */
async function stoppedByUser(server: TestServer, dispatcher: FakeDispatcher, sessionId: string): Promise<void> {
  stopsSessions(dispatcher);
  await turnEnds(dispatcher, sessionId);
  await issueService(server).stopSession(sessionId);
}

function kinds(items: any[]): string[] {
  return items.map((item) => item.kind);
}

describe('会话全过程：不启动真实的 Dispatcher', () => {
  it('创建 Issue → 启动 → 收到事件 → 追加消息 → 打断', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    const project = await createProject(server);

    // 创建并启动（新路的启动等设备说 started 才回答）
    const issue = await startedBy(server, createIssue(server, project.id, { description: '给项目加上登录接口', start: true }));
    const sessionId: string = issue.run.session.id;
    expect(issue.run.status).toBe('running');
    await dispatcher.waitForCommand('session.start');
    expect(startPayloadOf(dispatcher).prompt).toBe('给项目加上登录接口');

    // 收到事件
    saysStarted(dispatcher, sessionId);
    dispatcher.emit('event.session.message.assistant', { sessionId });
    dispatcher.emitMessage(sessionId, {
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: 'export function login() {}' }],
      },
    });
    dispatcher.emit('event.session.message.result', { sessionId });
    await dispatcher.waitForAck(sessionId, 4);

    let current = await getIssue(server, issue.id);
    expect(current.run.status).toBe('running');
    expect(current.run.session).toMatchObject({
      status: 'running',
      busy: false,
      agentSessionId: CLAUDE_SESSION_ID,
      lastSeq: 4,
    });
    let items = await getItems(server, sessionId);
    expect(kinds(items)).toEqual(['user_message', 'session_started', 'assistant_text', 'tool_call', 'turn_end']);
    expect(items[0]).toMatchObject({ text: '给项目加上登录接口', delivery: 'delivered' });
    expect(items[3]).toMatchObject({ name: 'Read', summary: '/Users/me/Code/demo/src/auth.ts', state: 'done' });

    // 追加消息
    const sent = await server.api.post(`/api/sessions/${sessionId}/messages`, { text: '再加上退出接口' });
    expect(sent.status).toBe(201);
    expect(sent.body.item).toMatchObject({
      kind: 'user_message',
      text: '再加上退出接口',
      delivery: byEngine('unknown-delivery-no-toast', { legacy: 'delivered', device: 'pending' }),
    });
    await waitFor(() => lastGiven(dispatcher)?.text === '再加上退出接口' || undefined, 'the message given');
    expect((await getIssue(server, issue.id)).run.session.busy).toBe(true);

    // 打断
    dispatcher.emit('event.session.message.assistant', { sessionId });
    await dispatcher.waitForAck(sessionId, 5);
    const interrupted = await server.api.post(`/api/sessions/${sessionId}/interrupt`);
    expect(interrupted.status).toBe(200);
    expect((await dispatcher.waitForCommand('session.interrupt')).payload).toMatchObject({ sessionId });
    dispatcher.emitMessage(sessionId, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      num_turns: 1,
      duration_ms: 1200,
    });
    await dispatcher.waitForAck(sessionId, 6);

    current = await getIssue(server, issue.id);
    expect(current.run).toMatchObject({ status: 'running', errorText: null });
    expect(current.run.session).toMatchObject({ status: 'running', busy: false });
    items = await getItems(server, sessionId);
    expect(kinds(items).slice(5)).toEqual(['user_message', 'assistant_text', 'tool_call', 'interrupt', 'turn_end']);
    expect(items.at(-1)).toMatchObject({ kind: 'turn_end', outcome: 'interrupted' });
  });
});

describe('追加消息（PRD 5.2）', () => {
  it.each(['turn', 'process'])('错误事件先于发送成功回执到达时保留新的 %s 错误', async (failure) => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.emitMessage(sessionId, { type: 'result', subtype: 'success', is_error: true, result: 'old error' });
    await dispatcher.waitForAck(sessionId, 2);
    dispatcher.ignore('session.send');
    const sending = server.api.post(`/api/sessions/${sessionId}/messages`, { text: '再试一次' });
    const command = await dispatcher.waitForCommand('session.send');
    dispatcher.emit('event.session.message.assistant', { sessionId });
    await dispatcher.waitForAck(sessionId, 3);
    expect((await getIssue(server, issue.id)).run).toMatchObject({ status: 'running', errorText: null });
    if (failure === 'turn') {
      dispatcher.emitMessage(sessionId, { type: 'result', subtype: 'success', is_error: true, result: 'new error' });
    } else {
      dispatcher.emit('event.session.ended.failed', { sessionId });
    }
    await dispatcher.waitForAck(sessionId, 4);
    const failed = await getIssue(server, issue.id);
    expect(failed.run.status).toBe('error');
    dispatcher.send({ kind: 'result', name: 'session.send', id: command.id, ok: true, payload: {} });
    expect((await sending).status).toBe(201);
    expect((await getIssue(server, issue.id)).run).toMatchObject({ status: 'error', errorText: failed.run.errorText });
  });

  it('消息原样发送，不裁剪首尾空白；空消息被拒绝；运行中的会话不能恢复', async () => {
    const server = await startTestServer();
    const { dispatcher, sessionId } = await startSession(server);
    const text = '  第一行\n\n第二行\t\n';
    const before = given(dispatcher, sessionId).length;

    await server.api.post(`/api/sessions/${sessionId}/messages`, { text });

    expect((await waitFor(() => given(dispatcher, sessionId)[before], 'the message given')).text).toBe(text);
    expect((await getItems(server, sessionId)).at(-1)).toMatchObject({ kind: 'user_message', text });

    const count = given(dispatcher, sessionId).length;
    const refused = await server.api.post(`/api/sessions/${sessionId}/messages`, { text: '' });

    expect(refused.status).toBe(400);
    expect(given(dispatcher, sessionId)).toHaveLength(count);

    const response = await server.api.post(`/api/sessions/${sessionId}/resume`);

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('session_not_resumable');
  });

  it('会话正常结束不算出错；结束后不能发消息（提示先恢复），也不能打断', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    await stoppedByUser(server, dispatcher, sessionId);
    const current = await getIssue(server, issue.id);
    expect(current.run).toMatchObject({ status: 'running', errorText: null });
    expect(current.run.session).toMatchObject({ status: 'ended', endReason: 'stopped', exitCode: 0 });

    const before = given(dispatcher, sessionId).length;

    const response = await server.api.post(`/api/sessions/${sessionId}/messages`, { text: '继续' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('session_not_running');
    expect(given(dispatcher, sessionId)).toHaveLength(before);

    const interrupted = await server.api.post(`/api/sessions/${sessionId}/interrupt`);

    expect(interrupted.status).toBe(409);
    expect(interrupted.body.error.code).toBe('session_not_running');
  });

  it('Dispatcher 不在线时发送失败，不留下消息记录', async () => {
    const server = await startTestServer();
    const { dispatcher, sessionId } = await startSession(server);
    await dispatcher.close();
    const before = await getItems(server, sessionId);

    const response = await server.api.post(`/api/sessions/${sessionId}/messages`, { text: '继续' });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('dispatcher_offline');
    expect(await getItems(server, sessionId)).toEqual(before);
  });

  it('Dispatcher 答复会话不存在时，消息标记为未送达，会话标记为已中断', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.replyWith('session.send', 'result.session.send.error');

    const response = await server.api.post(`/api/sessions/${sessionId}/messages`, { text: '继续' });

    // The send answers before the device does: its failure shows on the message.
    expect(response.status).toBe(byEngine('unknown-delivery-no-toast', { legacy: 409, device: 201 }));
    const message = () => getItems(server, sessionId).then((items) => items.findLast((item) => item.kind === 'user_message'));
    await waitFor(async () => (await message())?.delivery === 'failed' || undefined, 'the message failed');
    expect(await message()).toMatchObject({ kind: 'user_message', text: '继续', delivery: 'failed' });
    // On the device the vanished process is the runner's own news, and it comes back once (restart-lost-twice).
  });
});

describe('打断（PRD 5.2）', () => {

  it('用户打断造成的那条 result 不算出错，打断之后下一个回合出的错仍然算出错', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    await server.api.post(`/api/sessions/${sessionId}/interrupt`);
    const interruptedTurn = { type: 'result', subtype: 'error_during_execution', is_error: true };
    dispatcher.emitMessage(sessionId, interruptedTurn);
    await dispatcher.waitForAck(sessionId, 2);
    expect((await getIssue(server, issue.id)).run).toMatchObject({ status: 'running', errorText: null });
    await server.api.post(`/api/sessions/${sessionId}/messages`, { text: '继续' });

    dispatcher.emitMessage(sessionId, { ...interruptedTurn, errors: ['boom'] });
    await dispatcher.waitForAck(sessionId, 3);

    const turnEnds = (await getItems(server, sessionId)).filter((item) => item.kind === 'turn_end');
    expect(turnEnds.map((item) => item.outcome)).toEqual(['interrupted', 'error']);
  });

  it('等待中的请求在打断后显示为已作废', async () => {
    const server = await startTestServer();
    const { dispatcher, sessionId } = await startSession(server);
    dispatcher.emit('event.session.request.question', { sessionId });
    await dispatcher.waitForAck(sessionId, 2);
    expect((await getItems(server, sessionId)).at(-1)).toMatchObject({ kind: 'request', state: 'pending' });

    await server.api.post(`/api/sessions/${sessionId}/interrupt`);
    dispatcher.emit('event.session.request_cancelled', { sessionId });
    await dispatcher.waitForAck(sessionId, 3);

    const request = (await getItems(server, sessionId)).find((item) => item.kind === 'request');
    expect(request).toMatchObject({ requestId: 'req_01', state: 'cancelled' });
  });
});

describe('会话是否在忙', () => {
  it('还有后台任务就在忙，清空就空闲；claude 自己开始下一个回合又忙；ambient 的后台任务（例如监视器）不算在工作', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    const busyAfter = async (seq: number) => {
      await dispatcher.waitForAck(sessionId, seq);
      return (await getIssue(server, issue.id)).run.session.busy;
    };
    const tasks = (tasks: object[]) => dispatcher.emitMessage(sessionId, { type: 'system', subtype: 'background_tasks_changed', tasks }).seq;

    dispatcher.emit('event.session.message.background-tasks', { sessionId, seq: 2 });
    expect(await busyAfter(dispatcher.emit('event.session.message.result', { sessionId, seq: 3 }).seq)).toBe(true);
    expect(await busyAfter(tasks([]))).toBe(false);
    expect(await busyAfter(dispatcher.emit('event.session.message.assistant', { sessionId }).seq)).toBe(true);
    tasks([{ task_id: 'w1', task_type: 'monitor', description: 'watch the build', ambient: true }]);
    expect(await busyAfter(dispatcher.emit('event.session.message.result', { sessionId }).seq)).toBe(false);
  });
});

describe('出错（S12）', () => {
  it('claude 启动不了时，Issue 变为出错，保存 Dispatcher 给的原始错误文本；没有会话 ID，不能恢复', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    dispatcher.replyWith('session.start', 'result.session.start.error');
    const project = await createProject(server);

    const response = await server.api.post(`/api/projects/${project.id}/issues`, {
      title: '登录接口',
      description: '给项目加上登录接口',
      workspace: 'main',
      start: true,
    });

    expect(response.status).toBe(201);
    expect(response.body.startError).toEqual({
      code: 'claude_not_found',
      message: 'failed to start claude',
      detail: 'exec: "claude": executable file not found in $PATH',
    });
    expect(response.body.issue.run).toMatchObject({
      status: 'error',
      errorText: 'exec: "claude": executable file not found in $PATH',
    });
    expect(response.body.issue.run.session).toMatchObject({ status: 'failed', busy: false, canResume: false });

    // Claude never reported a session ID: there is nothing to resume.
    const resumed = await server.api.post(`/api/sessions/${response.body.issue.run.session.id}/resume`);
    expect(resumed.status).toBe(409);
    expect(resumed.body.error.code).toBe('session_not_resumable');
  });

  it('claude 进程异常退出时，Issue 变为出错，显示原始错误文本；恢复后回到运行中；没有原始文本时用 Dispatcher 的错误说明', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);

    dispatcher.emit('event.session.ended.failed', { sessionId });
    await dispatcher.waitForAck(sessionId, 2);

    const current = await getIssue(server, issue.id);
    expect(current.run).toMatchObject({ status: 'error', errorText: 'Invalid API key · Please run /login' });
    expect(current.run.session).toMatchObject({
      status: 'failed',
      busy: false,
      endReason: 'failed',
      exitCode: 1,
      errorMessage: 'claude exited with code 1',
      errorDetail: 'Invalid API key · Please run /login',
    });
    expect((await getItems(server, sessionId)).at(-1)).toMatchObject({
      kind: 'session_ended',
      reason: 'failed',
      errorText: 'Invalid API key · Please run /login',
    });

    expect((await getIssue(server, issue.id)).run.session.canResume).toBe(true);

    // With words: without them the device engine refuses (resume-without-text).
    const response = await startedBy(server, server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' }), dispatcher);

    expect(response.body.issue.run).toMatchObject({ status: 'running', errorText: null });
    expect((await dispatcher.waitForCommand('session.start', 1)).payload).toMatchObject({
      resume: { agent: 'claude', agentSessionId: CLAUDE_SESSION_ID },
      firstSeq: 3,
    });

    // An end without the raw text.
    const again = dispatcher.emit('event.session.ended.failed', {
      sessionId,
      payload: { reason: 'failed', exitCode: null, error: { message: 'claude was killed' } },
    } as never);
    await dispatcher.waitForAck(sessionId, again.seq);

    expect((await getIssue(server, issue.id)).run.errorText).toBe('claude was killed');
  });

  it('等不到 Dispatcher 对启动的答复时，Issue 变为出错；之后会话报告启动成功，Issue 回到运行中', async () => {
    const limits = new Limits();
    const server = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
    const dispatcher = await server.connectDispatcher();
    dispatcher.timeOut('session.start');
    const project = await createProject(server);

    const starting = createIssue(server, project.id, { start: true });
    await dispatcher.waitForCommand('session.start');
    await waitFor(() => limits.waiting > 0, 'the wait for the start');
    limits.expire();
    const issue = await starting;
    // In between: on the device the start goes on, its answer still to come.
    expect(issue.run.status).toBe(byEngine('stop-ack-later', { legacy: 'error', device: 'running' }));
    expect(issue.run.session.status).toBe(byEngine('stop-ack-later', { legacy: 'failed', device: 'starting' }));

    const started = dispatcher.emit('event.session.started', { sessionId: issue.run.session.id });
    await dispatcher.waitForAck(issue.run.session.id, started.seq);

    const current = await getIssue(server, issue.id);
    expect(current.run).toMatchObject({ status: 'running', errorText: null });
    expect(current.run.session.status).toBe('running');
  });
});

describe('出错但进程还在（例如未登录）', () => {
  async function erroredSession() {
    const limits = new Limits();
    const server = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
    const running = await startSession(server, { description: '给项目加上登录接口' });
    running.dispatcher.emit('event.session.message.result-error', { sessionId: running.sessionId, seq: 2 });
    await running.dispatcher.waitForAck(running.sessionId, 2);
    return { server, limits, ...running };
  }

  /** Answers session.stop like the real dispatcher: session.ended goes out before the result. */
  function stopLikeTheDispatcher(dispatcher: FakeDispatcher, sessionId: string) {
    dispatcher.on('session.stop', () => {
      dispatcher.emit('event.session.ended.stopped', { sessionId });
      return { kind: 'result', name: 'session.stop', ok: true, payload: {} };
    });
  }

  it('重试时先停掉进程，再用同一个会话重新启动，发送内容不变，事件序号接着之前的', async () => {
    const { server, limits, dispatcher, issue, sessionId } = await erroredSession();
    stopLikeTheDispatcher(dispatcher, sessionId);

    // Nothing says started: the start is answered once its time limit runs out.
    const retried = server.api.post(`/api/issues/${issue.id}/start`);
    await dispatcher.waitForCommand('session.start', 1);
    await waitFor(async () => (await getIssue(server, issue.id)).run.session.status === 'starting', 'the start at the server');
    limits.expire();
    const response = await retried;

    expect(response.status).toBe(200);
    expect(response.body.startError).toBeNull();
    expect(response.body.issue.run).toMatchObject({ status: 'running', errorText: null });
    expect(response.body.issue.run.session).toMatchObject({ id: sessionId, status: 'starting' });
    await dispatcher.waitForCommand('session.start', 1);
    const process = ['session.start', 'session.stop'];
    expect(dispatcher.commands.filter((command) => process.includes(command.name)).map((command) => command.name)).toEqual([
      'session.start',
      'session.stop',
      'session.start',
    ]);
    expect(startPayloadOf(dispatcher)).toEqual({
      sessionId,
      agent: 'claude',
      model: 'claude-opus-5-5', effort: 'high',
      permissions: 'full',
      cwd: '/Users/me/Code/demo',
      systemAppend: await sessionNoteOf(server, sessionId),
      env: agentEnvOf(server, sessionId),
      claudeRuntime: BUILT_IN_CLAUDE_RUNTIME,
      prompt: '给项目加上登录接口',
      planMode: false,
      firstSeq: 4,
    });
  });

  it('停止时 Dispatcher 说会话已经不在了，当作已经停了，继续重新启动', async () => {
    const { server, dispatcher, issue, sessionId } = await erroredSession();
    dispatcher.on('session.stop', () => ({
      kind: 'result',
      name: 'session.stop',
      ok: false,
      error: { code: 'session_not_found', message: `session ${sessionId} is not running on this dispatcher` },
    }));

    const response = await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`));

    expect(response.body.startError).toBeNull();
    expect(response.body.issue.run).toMatchObject({ status: 'running', errorText: null });
    expect((await dispatcher.waitForCommand('session.start', 1)).payload).toMatchObject({ sessionId, firstSeq: 3 });
  });

  it('停不掉进程时不重新启动，Issue 仍是出错，返回停止失败的原因', async () => {
    const { server, limits, dispatcher, issue } = await erroredSession();
    dispatcher.timeOut('session.stop');

    const refused = server.api.post(`/api/issues/${issue.id}/start`);
    await waitFor(() => limits.waiting > 0, 'the wait for its end');
    limits.expire();
    const response = await refused;

    expect(response.status).toBe(byEngine('stop-waits-for-end', { legacy: 200, device: 409 }));
    expect(response.body.error).toMatchObject({ code: 'issue_busy' });
    expect((await getIssue(server, issue.id)).run).toMatchObject({ status: 'error', errorText: 'Not logged in · Please run /login' });
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
  });

  it('未登录：Issue 出错，显示 claude 的原始文本，进程仍在所以不能恢复；发消息成功后回到运行中；没有错误文本的错误回合仍然出错', async () => {
    const { server, dispatcher, issue, sessionId } = await erroredSession();
    const current = await getIssue(server, issue.id);
    expect(current.run).toMatchObject({ status: 'error', errorText: 'Not logged in · Please run /login' });
    expect(current.run.session).toMatchObject({ status: 'running', busy: false, canResume: false });
    expect((await getItems(server, sessionId)).at(-1)).toMatchObject({
      kind: 'turn_end',
      outcome: 'error',
      subtype: 'success',
      errorText: 'Not logged in · Please run /login',
    });

    const resumed = await server.api.post(`/api/sessions/${sessionId}/resume`);

    expect(resumed.status).toBe(409);
    expect(resumed.body.error.code).toBe('session_not_resumable');

    const response = await server.api.post(`/api/sessions/${sessionId}/messages`, { text: '再试一次' });

    expect(response.status).toBe(201);
    await waitFor(() => givenTexts(dispatcher, sessionId).at(-1) === '再试一次' || undefined, 'the message given');
    // On the device the send answers before the device took it (unknown-delivery-no-toast).
    await waitFor(async () => (await getIssue(server, issue.id)).run.status === 'running' || undefined, 'the issue running');
    expect((await getIssue(server, issue.id)).run).toMatchObject({ status: 'running', errorText: null });

    const ended = dispatcher.emitMessage(sessionId, { type: 'result', subtype: 'error_max_turns', is_error: true });
    await dispatcher.waitForAck(sessionId, ended.seq);

    const after = await getIssue(server, issue.id);
    expect(after.run.status).toBe('error');
    expect(after.run.errorText).toContain('error_max_turns');
  });

  it('发送失败时 Issue 仍是出错', async () => {
    const { server, dispatcher, issue, sessionId } = await erroredSession();
    dispatcher.timeOut('session.send');

    const response = await server.api.post(`/api/sessions/${sessionId}/messages`, { text: '再试一次' });

    expect(response.status).toBe(byEngine('stop-ack-later', { legacy: 504, device: 201 }));
    await waitFor(async () => {
      const items = await getItems(server, sessionId);
      return items.findLast((item) => item.kind === 'user_message')?.delivery === 'unknown' || undefined;
    }, 'the message unknown');
    expect((await getIssue(server, issue.id)).run).toMatchObject({
      status: 'error',
      errorText: 'Not logged in · Please run /login',
    });
  });

});

// The user resumes a session with automatic recovery turned off.
describe('恢复会话（S13）', () => {
  async function interruptedSession() {
    const server = await startTestServer({ autoResume: false });
    const running = await startSession(server, { planMode: true });
    running.dispatcher.emit('event.session.message.assistant', { sessionId: running.sessionId });
    await running.dispatcher.waitForAck(running.sessionId, 2);
    const dispatcher = await restartDispatcher(server, running.dispatcher);
    // On the device the restarted Dispatcher finds the process gone itself.
    await dispatcher.waitForAck(running.sessionId, 0);
    return { server, dispatcher, issue: running.issue, sessionId: running.sessionId };
  }

  it('Dispatcher 重启后显示已中断，时间线上有一条记录；恢复时带的消息原样发送，新事件接着保存，会话回到运行中', async () => {
    const { server, dispatcher, issue, sessionId } = await interruptedSession();
    expect((await getIssue(server, issue.id)).run.session.status).toBe('interrupted');
    expect((await getItems(server, sessionId)).at(-1)).toMatchObject({ kind: 'session_interrupted' });

    const response = await startedBy(server, server.api.post(`/api/sessions/${sessionId}/resume`, { text: ' 接着做 ' }), dispatcher);

    expect(response.body.issue.run.session.busy).toBe(true);
    expect((await firstGiven(dispatcher, sessionId)).text).toBe(' 接着做 ');
    saysStarted(dispatcher, sessionId);
    await waitFor(async () => (await getItems(server, sessionId)).findLast((item) => item.kind === 'user_message')?.delivery === 'delivered' || undefined, 'delivered');
    expect((await getItems(server, sessionId)).findLast((item) => item.kind === 'user_message')).toMatchObject({
      kind: 'user_message',
      text: ' 接着做 ',
      delivery: 'delivered',
    });

    const event = dispatcher.emit('event.session.message.assistant', { sessionId });
    await dispatcher.waitForAck(sessionId, event.seq);

    expect((await getIssue(server, issue.id)).run.session).toMatchObject({ status: 'running' });
    const items = await getItems(server, sessionId);
    expect(kinds(items).filter((kind) => kind !== 'user_message').slice(-4)).toEqual([
      'session_interrupted',
      'session_started',
      'assistant_text',
      'tool_call',
    ]);
    expect(items.at(-3)).toMatchObject({ kind: 'session_started', resumed: true });
  });

  it('Claude 失败 → 恢复 → 第二次失败：API 与入库历史独立保留两次原因和诊断', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    const first = { message: '  Transport failed\n', detail: '  startup warning\n' };
    const second = { message: 'Second transport failure', detail: 'different startup warning' };
    // What is stored: the device's replica of the items.
    const failures = () => server.runtime.db.select().from(asReplicaItems)
      .where(eq(asReplicaItems.sessionId, sessionId)).all().filter((row) => row.kind === 'session_ended');

    dispatcher.emit('event.session.ended.failed', {
      sessionId, payload: { reason: 'failed', exitCode: 0, error: first },
    } as never);
    await dispatcher.waitForAck(sessionId, 2);
    expect((await getIssue(server, issue.id)).run.session).toMatchObject({
      status: 'failed', exitCode: 0, errorMessage: first.message, errorDetail: first.detail,
    });
    const firstItem = (await getItems(server, sessionId)).at(-1);
    expect(firstItem).toMatchObject({
      seq: 2, kind: 'session_ended', reason: 'failed', exitCode: 0,
      errorText: first.detail, errorMessage: first.message, errorDetail: first.detail,
    });
    const firstData = failures()[0]!.data;
    expect(firstData).toMatchObject({ errorMessage: first.message, errorDetail: first.detail });

    // With words: without them the device engine refuses (resume-without-text).
    const resumed = await startedBy(server, server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' }), dispatcher);
    expect(resumed.status).toBe(200);
    expect(resumed.body.startError).toBeNull();
    expect((await dispatcher.waitForCommand('session.start', 1)).payload).toMatchObject({
      resume: { agent: 'claude', agentSessionId: CLAUDE_SESSION_ID }, firstSeq: 3,
    });
    await startedThere(dispatcher, sessionId);
    expect((await getIssue(server, issue.id)).run.session).toMatchObject({
      status: 'running', errorMessage: null, errorDetail: null,
    });
    expect((await getItems(server, sessionId)).find((item) => item.id === firstItem.id)).toEqual(firstItem);
    expect(failures()[0]!.data).toEqual(firstData);

    dispatcher.emit('event.session.ended.failed', {
      sessionId, payload: { reason: 'failed', exitCode: 1, error: second },
    } as never);
    await dispatcher.waitForAck(sessionId, 4);
    expect((await getIssue(server, issue.id)).run.session).toMatchObject({
      status: 'failed', lastSeq: 4, errorMessage: second.message, errorDetail: second.detail,
    });
    const history = (await getItems(server, sessionId)).filter((item) => item.kind === 'session_ended');
    expect(history).toHaveLength(2);
    expect(history[0]).toEqual(firstItem);
    expect(history[1]).toMatchObject({
      seq: 4, errorText: second.detail, errorMessage: second.message, errorDetail: second.detail,
    });
    expect(failures().map((row) => row.data)).toEqual([
      firstData,
      { kind: 'session_ended', reason: 'failed', exitCode: 1,
        errorText: second.detail, errorMessage: second.message, errorDetail: second.detail },
    ]);
  });

  it('Dispatcher 不在线时恢复失败，会话仍是已中断', async () => {
    const { server, dispatcher, issue, sessionId } = await interruptedSession();
    await dispatcher.close();
    await waitFor(() => !server.runtime.gateway.isOnline('dsp_macmini'), 'offline');

    // With words: without them the device engine refuses (resume-without-text).
    const response = await server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' });

    expect(response.status).toBe(200);
    expect(response.body.startError).toMatchObject({ code: 'dispatcher_offline' });
    expect((await getIssue(server, issue.id)).run.session.status).toBe('interrupted');
  });

  it('恢复失败时，Issue 变为出错，保存原始错误文本', async () => {
    const { server, dispatcher, sessionId } = await interruptedSession();
    dispatcher.replyWith('session.start', 'result.session.start.error');

    // With words: without them the device engine refuses (resume-without-text).
    const response = await server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' });

    expect(response.body.startError).toMatchObject({ code: 'claude_not_found' });
    expect(response.body.issue.run).toMatchObject({
      status: 'error',
      errorText: 'exec: "claude": executable file not found in $PATH',
    });
    expect(response.body.issue.run.session).toMatchObject({ status: 'failed', canResume: true });
  });
});

describe('Dispatcher 正常退出（S13）', () => {
  /** The dispatcher shuts down: it withdraws the pending request, ends the session with shutdown, then goes away. */
  async function shutDownSession() {
    const server = await startTestServer({ autoResume: false });
    const running = await startSession(server, { planMode: true });
    const { dispatcher, sessionId } = running;
    dispatcher.emit('event.session.request.question', { sessionId, seq: 2 });
    dispatcher.emit('event.session.request_cancelled.shutdown', { sessionId, seq: 3 });
    dispatcher.emit('event.session.ended.shutdown', { sessionId, seq: 4 });
    await dispatcher.waitForAck(sessionId, 4);
    return { server, ...running };
  }

  it('shutdown 结束的会话记为已中断，Issue 不出错，等待中的请求仍在等；重新连上不重复记录；恢复时带会话 ID、事件序号和 plan mode', async () => {
    const { server, dispatcher, issue, sessionId } = await shutDownSession();

    const current = await getIssue(server, issue.id);
    expect(current.run).toMatchObject({ status: 'running', errorText: null });
    expect(current.run.session).toMatchObject({
      status: 'interrupted',
      endReason: 'shutdown',
      exitCode: 0,
      busy: false,
      canResume: true,
    });

    // One entry on the timeline; the pending request is not void: still waiting, detached.
    const items = await getItems(server, sessionId);
    expect(kinds(items).slice(-2)).toEqual(['request', 'session_interrupted']);
    expect(items.at(-2)).toMatchObject({ kind: 'request', state: 'pending', detached: true });

    const before = await getItems(server, sessionId);

    // The Dispatcher that shut down comes back as a new process.
    const reconnected = await restartDispatcher(server, dispatcher);

    expect((await server.api.get(`/api/sessions/${sessionId}`)).body.session.status).toBe('interrupted');
    expect(await getItems(server, sessionId)).toEqual(before);

    // The resume carries claude's session ID and the next event's number; the plan is not approved, so still in plan mode.
    // With words: without them the device engine refuses (resume-without-text).
    const response = await startedBy(server, server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' }), reconnected);

    expect(response.body.startError).toBeNull();
    await reconnected.waitForCommand('session.start');
    expect(startPayloadOf(reconnected)).toEqual({
      sessionId,
      agent: 'claude',
      model: 'claude-opus-5-5', effort: 'high',
      permissions: 'full',
      cwd: '/Users/me/Code/demo',
      systemAppend: await sessionNoteOf(server, sessionId),
      env: agentEnvOf(server, sessionId),
      claudeRuntime: BUILT_IN_CLAUDE_RUNTIME,
      planMode: true,
      resume: { agent: 'claude', agentSessionId: CLAUDE_SESSION_ID },
      prompt: '接着做',
      firstSeq: 5,
    });
  });

});

describe('会话视图的读取', () => {
  async function sessionWithItems(count: number) {
    const server = await startTestServer();
    const running = await startSession(server);
    for (let i = 0; i < count; i++) {
      running.dispatcher.emitMessage(running.sessionId, {
        type: 'assistant',
        parent_tool_use_id: null,
        message: { role: 'assistant', content: [{ type: 'text', text: `第 ${i + 1} 条` }] },
      });
    }
    await running.dispatcher.waitForAck(running.sessionId, count + 1);
    return { server, ...running };
  }

  it('默认返回最新的一页，按时间从旧到新排列；用 before 向前翻页直到没有更多；用 after 取某一条之后新增的内容', async () => {
    const { server, sessionId } = await sessionWithItems(5);

    const { body } = await server.api.get(`/api/sessions/${sessionId}/items?limit=3`);

    expect(body.items.map((item: any) => item.text)).toEqual(['第 3 条', '第 4 条', '第 5 条']);
    expect(body.hasMore).toBe(true);

    const older = (await server.api.get(`/api/sessions/${sessionId}/items?limit=10&before=${body.items[0].id}`)).body;

    expect(older.items.map((item: any) => item.kind)).toEqual([
      'user_message',
      'session_started',
      'assistant_text',
      'assistant_text',
    ]);
    expect(older.hasMore).toBe(false);

    const all = await getItems(server, sessionId);

    const { body: next } = await server.api.get(`/api/sessions/${sessionId}/items?limit=2&after=${all[3].id}`);

    expect(next.items.map((item: any) => item.text)).toEqual(['第 3 条', '第 4 条']);
    expect(next.hasMore).toBe(true);
  });

  /** What an item of each kind holds, as a session's view keeps it. */
  const STORED: Record<string, ItemData> = {
    user_message: { kind: 'user_message', text: '再看一下', delivery: 'delivered' },
    assistant_text: { kind: 'assistant_text', text: '好的' },
    tool_call: { kind: 'tool_call', toolUseId: 'toolu_x', name: 'Bash', summary: 'pnpm test', state: 'done' },
    interrupt: { kind: 'interrupt' },
    turn_end: { kind: 'turn_end', outcome: 'completed', subtype: 'success' },
    session_ended: { kind: 'session_ended', reason: 'failed', exitCode: 1 },
    session_started: { kind: 'session_started', resumed: true },
    session_interrupted: { kind: 'session_interrupted' },
    unrenderable_event: { kind: 'unrenderable_event' },
    context_cleared: { kind: 'context_cleared' },
    background_stopped: { kind: 'background_stopped', reason: 'orphan', tasks: [{ taskId: 'b1', description: 'sleep 3600' }] },
    request: {
      kind: 'request',
      requestId: 'req_x',
      request: { kind: 'question', native: true },
      toolName: 'AskUserQuestion',
      state: 'answered',
      input: {},
    },
  };

  /** Writes items of these kinds straight into a session's view, after what it holds. */
  function writeKinds(server: Awaited<ReturnType<typeof startTestServer>>, sessionId: string, kinds: string[]) {
    const now = new Date().toISOString();
    const db = server.runtime.db;
    for (const kind of kinds) {
      // On the device engine the session's view is its replica: the rows carry the device's numbers.
      const last = db.select({ id: max(asReplicaItems.id) }).from(asReplicaItems).where(eq(asReplicaItems.sessionId, sessionId)).get();
      db.insert(asReplicaItems)
        .values({ id: (last?.id ?? 0) + 1, sessionId, seq: null, kind, data: STORED[kind] as never, createdAt: now, updatedAt: now })
        .run();
    }
  }

  /**
   * A started session (its first message and session_started). holds: from then on it has items of these kinds after
   * those two; the ids of all its items, oldest first. Another session of the project ended three turns of its own,
   * whose items come in between: they count for nothing here.
   */
  async function session() {
    const server = await startTestServer();
    const { project, sessionId } = await startSession(server);
    // Planning: it starts beside the running issue, which holds the main branch.
    const other = await startedBy(server, createIssue(server, project.id, { description: '另一件事', start: true, planMode: true }));
    writeKinds(server, other.run.session.id, ['turn_end', 'session_ended', 'session_interrupted']);
    const first: number[] = (await getItems(server, sessionId)).map((item) => item.id);
    expect(first).toHaveLength(2);
    const holds = async (kinds: string[]) => {
      server.runtime.db.delete(asReplicaItems).where(and(eq(asReplicaItems.sessionId, sessionId), gt(asReplicaItems.id, first[1]!))).run();
      writeKinds(server, sessionId, kinds);
      const ids: number[] = (await getItems(server, sessionId, '?limit=200')).map((item) => item.id);
      expect(ids).toHaveLength(kinds.length + 2);
      return ids;
    };
    return { server, sessionId, holds };
  }

  /** After the session's first message (ids[0]) and session_started (ids[1]); the comments are positions in ids. */
  const TURNS = [
    'assistant_text', // 2
    'turn_end', // 3: the 1st turn ends
    'user_message', // 4
    'interrupt', // 5
    'turn_end', // 6: the 2nd
    'user_message', // 7
    'tool_call', // 8
    'session_ended', // 9: the 3rd
    'user_message', // 10
    'session_started', // 11
    'session_interrupted', // 12: the 4th
    'session_started', // 13
    'unrenderable_event', // 14
    'assistant_text', // 15
    'turn_end', // 16: the 5th
    'user_message', // 17
    'assistant_text', // 18
  ];

  /**
   * Blocks with neither a message nor a step: an end alone, or with the session getting ready or
   * an interrupt. The same history as the web's test (apps/web/test/turns.test.ts, 不算回合的块);
   * after the session's first message (ids[0]) and session_started (ids[1]).
   */
  const UNTURNED = [
    'assistant_text', // 2
    'turn_end', // 3: the 1st turn
    'turn_end', // 4: an end alone, as the usage limit leaves them: no turn
    'turn_end', // 5: nor this
    'user_message', // 6
    'tool_call', // 7
    'turn_end', // 8: the 2nd
    'session_ended', // 9: the process stopped once the issue was cancelled: no turn
    'session_started', // 10
    'session_interrupted', // 11: ready, then gone with its dispatcher: no turn
    'session_started', // 12
    'interrupt', // 13
    'session_ended', // 14: an interrupt begins no turn: no turn
    'session_started', // 15
    'unrenderable_event', // 16
    'session_interrupted', // 17: the 3rd: what the web cannot show is a step
    'user_message', // 18
    'assistant_text', // 19
  ];

  it('每一页第一条之前的回合数：turn_end、session_ended、session_interrupted 各结束一个，只数自己的，空页是 0', async () => {
    const { server, sessionId, holds } = await session();
    // 每一页带着它第一条之前结束了几个回合：不带参数、before、after 都有
    {
      const ids = await holds(TURNS);
      const page = async (query: string) => (await server.api.get(`/api/sessions/${sessionId}/items${query}`)).body;

      const latest = await page('?limit=2');
      expect(latest.items.map((item: any) => item.id)).toEqual(ids.slice(17));
      expect(latest.turnsBefore).toBe(5);

      // The turn_end at 16 is on the page, not before it.
      const older = await page(`?limit=4&before=${ids[17]}`);
      expect(older.items.map((item: any) => item.id)).toEqual(ids.slice(13, 17));
      expect(older.turnsBefore).toBe(4);

      const later = await page(`?limit=3&after=${ids[3]}`);
      expect(later.items.map((item: any) => item.id)).toEqual(ids.slice(4, 7));
      expect(later.turnsBefore).toBe(1);

      expect((await page(`?limit=10&before=${ids[3]}`)).turnsBefore).toBe(0);
    }

    // turn_end、session_ended、session_interrupted 都结束一个回合，其余的不算；只数这条会话自己的
    {
      // Another session's ends, which come between ids[1] and ids[2], count for nothing here.
      const ids = await holds(TURNS);
      const firstAfter = async (index: number) =>
        (await server.api.get(`/api/sessions/${sessionId}/items?limit=1&after=${ids[index - 1]}`)).body.turnsBefore;

      // A page that begins with what is left of a turn after its last message or step (an interrupt,
      // its end) shows nothing else of it: that turn is counted before the page.
      expect(await firstAfter(3)).toBe(1);
      expect(await firstAfter(4)).toBe(1);
      expect(await firstAfter(5)).toBe(2);
      expect(await firstAfter(6)).toBe(2);
      expect(await firstAfter(9)).toBe(3);
      expect(await firstAfter(12)).toBe(4);
      expect(await firstAfter(13)).toBe(4);
      // A message does not end a turn (else 7 would be one of its own), nor does an item the web
      // cannot show (else 14 would end one).
      expect(await firstAfter(10)).toBe(3);
      expect(await firstAfter(15)).toBe(4);
      expect(await firstAfter(17)).toBe(5);
    }

    // 空页的 turnsBefore 为 0
    {
      const ids = await holds(TURNS);

      const pastTheEnd = (await server.api.get(`/api/sessions/${sessionId}/items?after=${ids.at(-1)}`)).body;
      const beforeTheStart = (await server.api.get(`/api/sessions/${sessionId}/items?before=${ids[0]}`)).body;

      expect(pastTheEnd).toEqual({ items: [], hasMore: false, turnsBefore: 0 });
      expect(beforeTheStart).toEqual({ items: [], hasMore: false, turnsBefore: 0 });
    }
  });

  it('没有消息也没有步骤的块不算回合，页的边界落在它前后也接得上', async () => {
    const { server, sessionId, holds } = await session();
    // 没有消息也没有步骤的块不算回合：连着的空结束、取消后的进程停止、只有会话就绪或打断的块都不占号
    {
      const ids = await holds(UNTURNED);
      const firstAfter = async (index: number) =>
        (await server.api.get(`/api/sessions/${sessionId}/items?limit=1&after=${ids[index - 1]}`)).body.turnsBefore;

      expect(await firstAfter(4)).toBe(1);
      expect(await firstAfter(5)).toBe(1);
      expect(await firstAfter(6)).toBe(1);
      expect(await firstAfter(9)).toBe(2);
      expect(await firstAfter(10)).toBe(2);
      expect(await firstAfter(11)).toBe(2);
      expect(await firstAfter(12)).toBe(2);
      expect(await firstAfter(13)).toBe(2);
      expect(await firstAfter(14)).toBe(2);
      expect(await firstAfter(15)).toBe(2);
      expect(await firstAfter(16)).toBe(2);
      expect(await firstAfter(18)).toBe(3);
    }

    // 页的边界落在空块前后、落在一个回合只剩结束的尾巴上：前面的回合数都接得上
    {
      const ids = await holds(UNTURNED);
      const page = async (query: string) => (await server.api.get(`/api/sessions/${sessionId}/items${query}`)).body;

      const latest = await page('?limit=2');
      expect(latest.items.map((item: any) => item.id)).toEqual(ids.slice(18));
      expect(latest.turnsBefore).toBe(3);

      // Starting at the 1st turn's end, before the empty ends: the page holds nothing of that turn but
      // its end, so the turn is counted before the page, and the next one the page shows is the 2nd.
      const ends = await page(`?limit=3&before=${ids[6]}`);
      expect(ends.items.map((item: any) => item.id)).toEqual(ids.slice(3, 6));
      expect(ends.turnsBefore).toBe(1);
      // So with the 3rd turn's end.
      const third = await page(`?limit=2&before=${ids[19]}`);
      expect(third.items.map((item: any) => item.id)).toEqual(ids.slice(17, 19));
      expect(third.turnsBefore).toBe(3);

      // Starting at an empty end, and right after the empty ends.
      expect((await page(`?limit=2&before=${ids[11]}`)).turnsBefore).toBe(2);
      expect((await page(`?limit=3&after=${ids[5]}`)).turnsBefore).toBe(1);

      // Within an empty block: its start before the page does not make it a turn.
      const within = await page(`?limit=1&before=${ids[12]}`);
      expect(within.items.map((item: any) => item.id)).toEqual([ids[11]]);
      expect(within.turnsBefore).toBe(2);
    }
  });

  it('哪些条目不结束回合、哪些块算回合', async () => {
    const { server, sessionId, holds } = await session();
    // 打断、调用、文字、会话就绪都不结束回合：它们前后的内容是同一个回合
    {
      const ids = await holds([
        'tool_call',
        'interrupt',
        'assistant_text',
        'session_started',
        'tool_call',
        'turn_end',
        'user_message',
      ]);
      const latest = (await server.api.get(`/api/sessions/${sessionId}/items?limit=1`)).body;

      expect(latest.items.map((item: any) => item.id)).toEqual([ids[8]]);
      expect(latest.turnsBefore).toBe(1);
    }

    // /clear 的回合只剩「上下文已清空」和结束：页从这里开始，这个回合算在前面
    {
      const ids = await holds([
        'assistant_text', // 2
        'turn_end', // 3: the 1st turn
        'user_message', // 4: /clear
        'context_cleared', // 5
        'turn_end', // 6: the 2nd
        'user_message', // 7
      ]);
      const firstAfter = async (index: number) =>
        (await server.api.get(`/api/sessions/${sessionId}/items?limit=1&after=${ids[index - 1]}`)).body.turnsBefore;

      expect(await firstAfter(4)).toBe(1);
      expect(await firstAfter(5)).toBe(2);
      expect(await firstAfter(7)).toBe(2);
    }

    // Server 停掉后台任务的一行不算回合内容：空闲时写的孤儿那一行单独成块时不占号
    {
      // The orphan stopped after the 1st turn ended, then the dispatcher went down before claude woke.
      const ids = await holds(['assistant_text', 'turn_end', 'background_stopped', 'session_interrupted', 'session_started', 'user_message', 'assistant_text']);
      const firstAfter = async (index: number) =>
        (await server.api.get(`/api/sessions/${sessionId}/items?limit=1&after=${ids[index - 1]}`)).body.turnsBefore;

      expect(await firstAfter(4)).toBe(1);
      expect(await firstAfter(7)).toBe(1);
      expect((await server.api.get(`/api/sessions/${sessionId}/items?limit=2`)).body.turnsBefore).toBe(1);
    }

    // 只有 claude 的提问（没有那次调用）的块也算回合：拿不准的条目算内容
    {
      const ids = await holds(['turn_end', 'session_started', 'request', 'session_interrupted', 'user_message']);
      const latest = (await server.api.get(`/api/sessions/${sessionId}/items?limit=1`)).body;

      expect(latest.items.map((item: any) => item.id)).toEqual([ids[6]]);
      expect(latest.turnsBefore).toBe(2);
    }

    // 会话开头就结束：只有会话就绪和结束的第一块不算回合
    {
      const ids = await holds(['user_message', 'assistant_text', 'turn_end', 'user_message']);
      // The session's first two items, its message and session_started, become a start and an end.
      for (const [index, kind] of [[0, 'session_started'], [1, 'session_ended']] as const) {
        server.runtime.db.update(sessionItems).set({ kind, data: STORED[kind]! }).where(eq(sessionItems.id, ids[index]!)).run();
      }
      const firstAfter = async (index: number) =>
        (await server.api.get(`/api/sessions/${sessionId}/items?limit=1&after=${ids[index - 1]}`)).body.turnsBefore;

      expect(await firstAfter(2)).toBe(0);
      expect(await firstAfter(5)).toBe(1);
    }
  });

  it('展开工具调用时，得到完整的参数和结果', async () => {
    const server = await startTestServer();
    const { dispatcher, sessionId } = await startSession(server);
    dispatcher.emit('event.session.message.assistant', { sessionId });
    dispatcher.emitMessage(sessionId, {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: 'export function login() {}' }],
      },
    });
    await dispatcher.waitForAck(sessionId, 3);
    const toolCall = (await getItems(server, sessionId)).find((item) => item.kind === 'tool_call');
    expect(toolCall).not.toHaveProperty('detail');

    const { body } = await server.api.get(`/api/sessions/${sessionId}/items/${toolCall.id}`);

    expect(body.item).toMatchObject({
      id: toolCall.id,
      kind: 'tool_call',
      name: 'Read',
      state: 'done',
      detail: {
        input: { file_path: '/Users/me/Code/demo/src/auth.ts' },
        result: { text: 'export function login() {}', truncated: false },
      },
    });
  });

  it('会话不存在时得到 404', async () => {
    const server = await startTestServer();

    for (const path of ['', '/items', '/items/1']) {
      expect((await server.api.get(`/api/sessions/ses_missing${path}`)).status, path).toBe(404);
    }
  });
});
