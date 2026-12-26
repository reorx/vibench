import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import type { SessionEvent } from '@vibench/sessions';
import { ATTENTION_REASONS, issueWorktrees, sessions } from '../src/db/schema.ts';
import { clearAttention, raiseAttention } from '../src/domain/issue-sessions/attention.ts';
import { runOf } from '../src/domain/issue-sessions/runs.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { loadFixture } from './support/fixtures.ts';
import {
  type TestServer,
  createIssue,
  createProject,
  getIssue,
  getItems,
  startSession,
  startTestServer,
  waitFor,
} from './support/harness.ts';
import { Limits } from './support/issue-bench.ts';
import { byEngine } from './support/differences.ts';
import { givenTexts, lastGiven, saysStarted, settles, startedBy } from './support/engine.ts';
import { holdFirstPreflight } from './support/preflight.ts';
import { emitQuestion, livePlanQuestion } from './support/questions.ts';

// Adding a session to a started issue with 「+」 (kb/plans/2026-10-23-session-naming-and-acceptance/session-naming.md,
// 新建会话; PRD 验收标准 7, 8): it takes over as the main session, where the main session runs,
// its first message exactly as the user wrote it. A main session at work is stopped only when the
// user agreed to it; whatever the issue waited for ends with the new session's start.

const SELECTION = { agent: 'claude', model: 'claude-opus-5-5' };
const STARTED = loadFixture<SessionEvent & { payload: Record<string, unknown> }>('event.session.started');

/** Stops like the dispatcher: the process ends, then the command answers. */
function stopsSessions(dispatcher: FakeDispatcher): void {
  dispatcher.on('session.stop', (c) => {
    dispatcher.emit('event.session.ended.stopped', { sessionId: c.payload.sessionId });
    return { kind: 'result', name: c.name, ok: true, payload: {} };
  });
}

async function finishTurn(dispatcher: FakeDispatcher, sessionId: string): Promise<void> {
  const end = dispatcher.emit('event.session.message.result', { sessionId });
  await dispatcher.waitForAck(sessionId, end.seq);
}

/** A started issue whose main session has had its first turn: there and idle. */
async function idle(input: Parameters<typeof startSession>[1] = {}) {
  const server = await startTestServer();
  const started = await startSession(server, input);
  stopsSessions(started.dispatcher);
  await finishTurn(started.dispatcher, started.sessionId);
  return { server, ...started, db: server.runtime.db };
}

/** Adds a session; one that opens is started by the device beside the request (startedBy). */
function create(server: TestServer, issueId: string, body: Record<string, unknown>) {
  return startedBy(server, server.api.post(`/api/issues/${issueId}/sessions`, body));
}

const REWORK = {
  name: 'rework',
  goal: '修正登录失败的返回码',
  templateId: 'blank',
  prompt: '  登录失败时应该返回 401，现在是 500。\n先找原因。\n ',
  ...SELECTION,
};

function sessionsOf(server: TestServer, issueId: string) {
  return server.runtime.db.select().from(sessions).where(and(eq(sessions.issueId, issueId), eq(sessions.role, 'coding'))).all();
}

describe('新建会话', () => {
  it('仓库消失后拒绝新会话，恢复后可再次创建', async () => {
    const { server, dispatcher, project, issue } = await idle();
    let gitRoot: string | null = null;
    dispatcher.on('repo.validate', () => ({
      kind: 'result', name: 'repo.validate', ok: true, payload: { dir: project.path, gitRoot, currentBranch: null },
    }));
    const blocked = await create(server, issue.id, REWORK);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('project_not_git');
    expect(sessionsOf(server, issue.id)).toHaveLength(1);
    expect((await server.api.get('/api/projects')).body.projects[0].git).toBe(false);
    gitRoot = project.path;
    expect((await create(server, issue.id, REWORK)).status).toBe(200);
    expect((await server.api.get('/api/projects')).body.projects[0].git).toBe(true);
  });
  it('自定义模板用 Issue 标题渲染，新会话收到原样的提示词', async () => {
    const { server, dispatcher, issue } = await idle();
    const saved = await server.api.post('/api/session-templates', {
      title: '补测试', sessionName: 'tests', content: '  Write tests for {{issueTitle}}.\n',
    });
    expect(saved.status).toBe(201);
    const templateId = saved.body.template.id;
    const draft = await server.api.post(`/api/issues/${issue.id}/session-templates/${templateId}/render`);
    expect(draft.status).toBe(200);
    expect(draft.body).toMatchObject({ name: 'tests', text: `  Write tests for ${issue.title}.\n` });
    const result = await create(server, issue.id, {
      ...SELECTION, goal: '补测试', templateId, name: draft.body.name, prompt: draft.body.text,
    });
    expect(result.status).toBe(200);
    expect(result.body.startError).toBeNull();
    expect(lastGiven(dispatcher)?.text).toBe(draft.body.text);
  });

  it('手动 verification、review：使用 kind 作为 source，改名不影响类型，第一条消息原样且无 origin；配 planMode true 是 422，不停主会话', async () => {
    const { server, dispatcher, issue, sessionId } = await idle();
    let main = sessionId;
    for (const kind of ['verification', 'review'] as const) {
      const before = [dispatcher.commandsNamed('session.stop').length, sessionsOf(server, issue.id).map((s) => s.id)];
      const refused = await create(server, issue.id, { ...REWORK, templateId: kind, kind, planMode: true });
      expect([refused.status, refused.body.error.code], kind).toEqual([422, 'invalid_request']);
      expect([dispatcher.commandsNamed('session.stop').length, sessionsOf(server, issue.id).map((s) => s.id)], kind).toEqual(before);

      const planMode = kind === 'verification' ? {} : { planMode: false };
      const result = await create(server, issue.id, { ...REWORK, name: '自己改的名字', templateId: kind, kind, ...planMode });
      expect(result.status).toBe(200);
      expect(result.body.startError).toBeNull();
      expect(result.body.issue.run.session).toMatchObject({ name: '自己改的名字', source: kind, previousSessionId: main, planMode: false });
      expect(lastGiven(dispatcher)?.text).toBe(REWORK.prompt);
      main = result.body.issue.run.session.id;
      const messages = (await getItems(server, main)).filter((item) => item.kind === 'user_message');
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ text: REWORK.prompt });
      expect(messages[0]).not.toHaveProperty('origin');
      await finishTurn(dispatcher, main);
    }
  });

  it('主会话空闲：停掉它的进程，新会话接替为主会话，第一条消息原样发出、算作用户写的', async () => {
    const { server, dispatcher, issue, sessionId, project } = await idle();

    const result = await create(server, issue.id, REWORK);
    expect(result.status).toBe(200);
    expect(result.body.startError).toBeNull();

    expect(dispatcher.commandsNamed('session.stop').map((c) => c.payload.sessionId)).toEqual([sessionId]);
    const names = dispatcher.commands.map((c) => c.name);
    expect(names.lastIndexOf('session.stop')).toBeLessThan(names.lastIndexOf('session.start'));
    const starts = dispatcher.commandsNamed('session.start');
    expect(starts).toHaveLength(2);
    const start = starts[1]!;
    expect(start.payload).toMatchObject({
      agent: 'claude',
      model: 'claude-opus-5-5',
      cwd: project.path,
      planMode: false,
    });
    expect(givenTexts(dispatcher, start.payload.sessionId)).toEqual([REWORK.prompt]);
    expect(start.payload).not.toHaveProperty('resume');
    expect(start.payload.sessionId).not.toBe(sessionId);

    const after = result.body.issue;
    expect(after.run.status).toBe('running');
    expect(after.run.sessions.map((s: any) => [s.name, s.source])).toEqual([
      ['default', 'start'],
      ['rework', 'manual'],
    ]);
    expect(after.run.session).toMatchObject({
      id: start.payload.sessionId,
      name: 'rework',
      title: null,
      goal: '修正登录失败的返回码',
      source: 'manual',
      previousSessionId: sessionId,
      planMode: false,
      deviceId: project.deviceId,
      agent: 'claude',
      model: 'claude-opus-5-5',
    });

    const items = (await getItems(server, start.payload.sessionId)).filter((item) => item.kind !== 'session_started');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'user_message', text: REWORK.prompt, delivery: 'delivered' });
    expect(items[0]).not.toHaveProperty('origin');

    const { activities } = (await server.api.get(`/api/issues/${issue.id}/activities`)).body;
    const started = activities.filter((a: any) => a.kind === 'session_started');
    expect(started.at(-1)).toMatchObject({
      sessionId: start.payload.sessionId,
      data: { name: 'rework', trigger: 'start', agent: 'claude', model: 'claude-opus-5-5' },
    });
    expect(activities.some((a: any) => a.kind === 'user_message' && a.sessionId === start.payload.sessionId)).toBe(
      false,
    );
  });

  it('title 已弃用：不带、null、只有空白、填了，都不存，Title 留给 Reporter 按 Goal 写', async () => {
    const { server, dispatcher, issue } = await idle();
    for (const title of [undefined, null, '  \t ', ' 先 跑 测试 ']) {
      const body: Record<string, unknown> = { name: 'tests', goal: '跑测试', templateId: 'blank', prompt: '跑一遍测试', ...SELECTION };
      if (title !== undefined) body.title = title;
      const result = await create(server, issue.id, body);
      expect(result.body.startError).toBeNull();
      expect(result.body.issue.run.session).toMatchObject({ title: null, goal: '跑测试' });
      await finishTurn(dispatcher, result.body.issue.run.session.id);
    }
  });

  it('选了 effort 就用它；选了 plan mode 就以 plan mode 启动，会话的 planMode 为 true', async () => {
    const { server, dispatcher, issue } = await idle();
    const low = await create(server, issue.id, { ...REWORK, effort: 'low' });
    expect(low.body.startError).toBeNull();
    expect(dispatcher.commandsNamed('session.start').at(-1)!.payload).toMatchObject({ effort: 'low' });
    expect(low.body.issue.run.session).toMatchObject({ effort: 'low' });
    await finishTurn(dispatcher, low.body.issue.run.session.id);

    const result = await create(server, issue.id, { ...REWORK, name: 'planning', planMode: true });
    expect(result.body.startError).toBeNull();
    expect(dispatcher.commandsNamed('session.start').at(-1)!.payload.planMode).toBe(true);
    expect(result.body.issue.run.session).toMatchObject({ name: 'planning', source: 'manual', planMode: true });
  });

  it('主会话的进程已经不在：不发 session.stop，直接新开', async () => {
    const { server, dispatcher, issue, sessionId } = await idle();
    const ended = dispatcher.emit('event.session.ended.stopped', { sessionId });
    await dispatcher.waitForAck(sessionId, ended.seq);

    const result = await create(server, issue.id, REWORK);
    expect(result.body.startError).toBeNull();
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(result.body.issue.run.session).toMatchObject({ name: 'rework', previousSessionId: sessionId });
  });

  it('新会话在主会话所在的目录运行：worktree Issue 的新会话在 worktree 里', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    stopsSessions(dispatcher);
    dispatcher.on('worktree.create', (c) => ({
      kind: 'result',
      name: c.name,
      ok: true,
      payload: {
        path: `/Users/me/.vibench/worktrees/demo/${c.payload.branch.replaceAll('/', '-')}`,
        branch: c.payload.branch,
        target: 'main',
        baseCommit: 'c'.repeat(40),
        createdBranch: true,
      },
    }));
    const project = await createProject(server);
    const issue = await startedBy(server, createIssue(server, project.id, { workspace: 'worktree', start: true }));
    const main = issue.run.session;
    saysStarted(dispatcher, main.id);
    await finishTurn(dispatcher, main.id);

    const result = await create(server, issue.id, REWORK);
    expect(result.body.startError).toBeNull();
    const [first, start] = dispatcher.commandsNamed('session.start');
    expect(start!.payload.cwd).toBe(first!.payload.cwd);
    expect(start!.payload.cwd).toBe(issue.run.worktree.path);
    expect(result.body.issue.run.session).toMatchObject({ systemAppend: main.systemAppend, deviceId: main.deviceId });
    expect(main.systemAppend).toContain('You are working in a git worktree');
    const stored = server.runtime.db.select().from(sessions).where(eq(sessions.id, start!.payload.sessionId)).get()!;
    expect(stored).toMatchObject({ cwd: issue.run.worktree.path, systemAppend: main.systemAppend });
    expect(dispatcher.commandsNamed('worktree.create')).toHaveLength(1);
  });

  it('可以接着再新建：新会话接替上一条新建的会话', async () => {
    const { server, dispatcher, issue } = await idle();
    const first = await create(server, issue.id, REWORK);
    const firstId: string = first.body.issue.run.session.id;
    await finishTurn(dispatcher, firstId);
    const second = await create(server, issue.id, { ...REWORK, name: 'tests' });
    expect(second.body.startError).toBeNull();
    expect(second.body.issue.run.sessions.map((s: any) => s.name)).toEqual(['default', 'rework', 'tests']);
    expect(second.body.issue.run.session.previousSessionId).toBe(firstId);
    expect(dispatcher.commandsNamed('session.stop').at(-1)!.payload.sessionId).toBe(firstId);
  });
});

describe('主会话正在工作', () => {
  it('没带 interrupt：409 issue_busy，什么都不发，不新开会话；回合结束但后台任务在跑也算在工作', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    stopsSessions(dispatcher);

    const result = await create(server, issue.id, REWORK);
    expect([result.status, result.body.error.code]).toEqual([409, 'issue_busy']);
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
    expect(sessionsOf(server, issue.id).map((s) => s.id)).toEqual([sessionId]);

    await finishTurn(dispatcher, sessionId);
    expect((await getIssue(server, issue.id)).run.session.busy).toBe(false);
    const tasks = dispatcher.emit('event.session.message.background-tasks', { sessionId });
    await dispatcher.waitForAck(sessionId, tasks.seq);
    expect((await getIssue(server, issue.id)).run.session.busy).toBe(true);
    const tasking = await create(server, issue.id, REWORK);
    expect([tasking.status, tasking.body.error.code]).toEqual([409, 'issue_busy']);
  });

  it('带 interrupt：先停掉主会话，正在进行的回合算作打断，新会话成为主会话', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.on('session.stop', (c) => {
      dispatcher.emitMessage(c.payload.sessionId, {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
      });
      dispatcher.emit('event.session.ended.stopped', { sessionId: c.payload.sessionId });
      return { kind: 'result', name: c.name, ok: true, payload: {} };
    });

    const result = await create(server, issue.id, { ...REWORK, interrupt: true });
    expect(result.status).toBe(200);
    expect(result.body.startError).toBeNull();
    expect(dispatcher.commandsNamed('session.stop').map((c) => c.payload.sessionId)).toEqual([sessionId]);
    expect(result.body.issue.run.status).toBe('running');
    expect(result.body.issue.run.session).toMatchObject({ name: 'rework', previousSessionId: sessionId });

    await expect
      .poll(async () => (await getItems(server, sessionId)).find((item) => item.kind === 'turn_end')?.outcome)
      .toBe('interrupted');
  });

  it('停不下来：返回原来的错误，不新开会话', async () => {
    const limits = new Limits();
    const server = await startTestServer({}, undefined, { issueSessions: { timers: limits } });
    const { dispatcher, issue, sessionId } = await startSession(server);
    dispatcher.on('session.stop', (c) => ({
      kind: 'result',
      name: c.name,
      ok: false,
      error: { code: 'stop_failed', message: 'could not stop' },
    }));

    const refused = create(server, issue.id, { ...REWORK, interrupt: true });
    await waitFor(() => limits.waiting > 0, 'the wait for its end');
    limits.expire();
    const result = await refused;
    expect([result.status, result.body.error.code]).toEqual(
      byEngine('stop-waits-for-end', { legacy: [422, 'stop_failed'], device: [409, 'issue_busy'] }),
    );
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
    expect(sessionsOf(server, issue.id).map((s) => s.id)).toEqual([sessionId]);
  });
});

describe('Issue 的关注', () => {
  it('新会话启动成功后，原来的关注清除：回合结束', async () => {
    const server = await startTestServer();
    const started = await startSession(server);
    stopsSessions(started.dispatcher);
    await finishTurn(started.dispatcher, started.sessionId);
    settles(server, started.dispatcher);
    await expect.poll(async () => (await getIssue(server, started.issue.id)).run.attention?.reason).toBe('turn_end');

    const result = await create(server, started.issue.id, REWORK);
    expect(result.body.startError).toBeNull();
    expect(result.body.issue.run.attention).toBeNull();
  });

  it('新会话启动成功后，原来的关注清除：主会话在等回答的提问', async () => {
    const server = await startTestServer();
    const { dispatcher, issue, sessionId } = await startSession(server);
    stopsSessions(dispatcher);
    emitQuestion(dispatcher, sessionId, livePlanQuestion());
    await dispatcher.waitForAck(sessionId, 2);
    expect((await getIssue(server, issue.id)).run.attention?.reason).toBe('question');

    // Waiting for the answer is the middle of a turn: at work, as for a merge.
    expect((await create(server, issue.id, REWORK)).body.error.code).toBe('issue_busy');
    const result = await create(server, issue.id, { ...REWORK, interrupt: true });
    expect(result.body.startError).toBeNull();
    expect(result.body.issue.run.attention).toBeNull();
  });

  it('新建会话（append）清除每一种原因', async () => {
    const server = await startTestServer();
    const { issue } = await startSession(server);
    const timestamp = server.clock.now().toISOString();
    for (const reason of ATTENTION_REASONS) {
      server.runtime.db.transaction((tx) => {
        raiseAttention(tx, issue.id, reason, {}, timestamp);
        expect(runOf(tx, issue.id).attentionReason).toBe(reason);
        clearAttention(tx, issue.id, { by: 'user', actions: ['append'] }, timestamp);
      });
      expect((await getIssue(server, issue.id)).run.attention, reason).toBeNull();
    }
  });

  it('新会话启动失败：Issue 出错、关注为 error，可以重试；重试发出同一条第一条消息，仍是用户写的', async () => {
    const { server, dispatcher, issue } = await idle();
    dispatcher.replyWith('session.start', 'result.session.start.error');
    const failed = await server.api.post(`/api/issues/${issue.id}/sessions`, REWORK);
    expect(failed.status).toBe(200);
    expect(failed.body.startError).toMatchObject({ code: 'claude_not_found' });
    expect(failed.body.issue.run.status).toBe('error');
    expect(failed.body.issue.run.attention?.reason).toBe('error');
    const newId: string = failed.body.issue.run.session.id;
    expect(failed.body.issue.run.session).toMatchObject({ name: 'rework', source: 'manual', status: 'failed' });

    dispatcher.replyWith('session.start', 'result.session.start.ok');
    const retried = await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`));
    expect(retried.body.startError).toBeNull();
    const retry = dispatcher.commandsNamed('session.start').at(-1)!;
    expect(retry.payload).toMatchObject({ sessionId: newId });
    expect(givenTexts(dispatcher, newId).at(-1)).toBe(REWORK.prompt);
    expect(retried.body.issue.run.session).toMatchObject({
      id: newId,
      name: 'rework',
      title: null,
      goal: REWORK.goal,
      source: 'manual',
    });
    const messages = (await getItems(server, newId)).filter((item) => item.kind === 'user_message');
    expect(messages.map((m) => m.text)).toEqual([REWORK.prompt, REWORK.prompt]);
    expect(messages.every((m) => !('origin' in m))).toBe(true);
  });
});

describe('不能新建的情况', () => {
  it('草稿、已结束的 Issue、不存在的 Issue', async () => {
    const { server, project, issue } = await idle();
    const draft = await createIssue(server, project.id);
    const notStarted = await create(server, draft.id, REWORK);
    expect([notStarted.status, notStarted.body.error.code]).toEqual([409, 'issue_not_startable']);
    expect((await create(server, 'iss_nope', REWORK)).status).toBe(404);

    const accepted = await server.api.post(`/api/issues/${issue.id}/accept`, {});
    expect(accepted.status).toBe(200);
    const ended = await create(server, issue.id, REWORK);
    expect([ended.status, ended.body.error.code]).toEqual([409, 'issue_ended']);
  });

  it('所选的 Agent 配置不可用、Claude 处于保护暂停、设备离线：返回预检的错误，主会话不停，不新开会话', async () => {
    const { server, dispatcher, issue, sessionId } = await idle();
    const refused = async (body: Record<string, unknown>, ...expected: [number, string]) => {
      const result = await create(server, issue.id, body);
      expect([result.status, result.body.error.code]).toEqual(expected);
      expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
      expect(sessionsOf(server, issue.id).map((s) => s.id)).toEqual([sessionId]);
    };
    await refused({ ...REWORK, model: 'claude-nope' }, 422, 'model_unavailable');

    dispatcher.send({
      kind: 'claude.guard',
      guard: { state: 'halted', reason: 'pause', changedAt: new Date().toISOString() },
    });
    await expect
      .poll(async () => (await server.api.get('/api/devices')).body.devices[0].claudeGuard?.state)
      .toBe('halted');
    await refused(REWORK, 409, 'claude_halted');

    await dispatcher.close();
    await refused(REWORK, 503, 'dispatcher_offline');
  });

  it('worktree 的目录不在了：409 worktree_missing', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    stopsSessions(dispatcher);
    dispatcher.on('worktree.create', (c) => ({
      kind: 'result',
      name: c.name,
      ok: true,
      payload: {
        path: `/Users/me/.vibench/worktrees/demo/${c.payload.branch.replaceAll('/', '-')}`,
        branch: c.payload.branch,
        target: 'main',
        baseCommit: 'c'.repeat(40),
        createdBranch: true,
      },
    }));
    const project = await createProject(server);
    const issue = await startedBy(server, createIssue(server, project.id, { workspace: 'worktree', start: true }));
    await finishTurn(dispatcher, issue.run.session.id);
    server.runtime.db
      .update(issueWorktrees)
      .set({ recycledAt: server.clock.now().toISOString() })
      .where(eq(issueWorktrees.issueId, issue.id))
      .run();

    const result = await create(server, issue.id, REWORK);
    expect([result.status, result.body.error.code]).toEqual([409, 'worktree_missing']);
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(sessionsOf(server, issue.id)).toHaveLength(1);
  });

  it('同一个 Issue 正在新建、启动或合并时再来一次：409 issue_not_startable', async () => {
    const { server, dispatcher, issue } = await idle();
    const held = holdFirstPreflight();
    try {
      const first = create(server, issue.id, REWORK);
      await held.entered;
      const second = await create(server, issue.id, { ...REWORK, name: 'second' });
      expect([second.status, second.body.error.code]).toEqual([409, 'issue_not_startable']);
      const retry = await server.api.post(`/api/issues/${issue.id}/start`);
      expect([retry.status, retry.body.error.code]).toEqual([409, 'issue_not_startable']);
      held.release();
      expect((await first).body.startError).toBeNull();
    } finally {
      held.restore();
    }
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(2);
  });

  it('预检期间主会话开始工作：没带 interrupt 时 409 issue_busy，不停它', async () => {
    const { server, dispatcher, issue, sessionId } = await idle();
    const held = holdFirstPreflight();
    try {
      const pending = create(server, issue.id, REWORK);
      await held.entered;
      const working = dispatcher.emitMessage(sessionId, {
        type: 'assistant',
        message: { content: [{ type: 'text', text: '我自己接着做' }] },
      });
      await dispatcher.waitForAck(sessionId, working.seq);
      held.release();
      const result = await pending;
      expect([result.status, result.body.error.code]).toEqual([409, 'issue_busy']);
    } finally {
      held.restore();
    }
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(sessionsOf(server, issue.id)).toHaveLength(1);
  });
});

describe('请求内容', () => {
  it('name 不合要求：422 invalid_session_name，什么都不发；最多 24 个字符，按字符数，不是按 UTF-16 的长度，原样保存', async () => {
    const { server, dispatcher, issue } = await idle();
    const names: unknown[] = [
      '',
      '   ',
      '一二三四五六七八九十一二三四五六七八九十一二三四五',
      'two\nlines',
      'cr\rhere',
      null,
      3,
    ];
    // Left out is not among them: the server names the session.
    for (const name of names) {
      const body: Record<string, unknown> = { ...REWORK, name };
      const result = await create(server, issue.id, body);
      expect([result.status, result.body.error.code], JSON.stringify(name)).toEqual([422, 'invalid_session_name']);
    }
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);

    const name = ' 返工🛠️一二三四五六七八九十一二三四五六七八九';
    expect([...name]).toHaveLength(24);
    expect(name.length).toBeGreaterThan(24);
    const result = await create(server, issue.id, { ...REWORK, name });
    expect(result.body.startError).toBeNull();
    expect(result.body.issue.run.session.name).toBe(name);
    await finishTurn(dispatcher, result.body.issue.run.session.id);
  });

  it('其他字段不合要求：400 invalid_request', async () => {
    const { server, dispatcher, issue } = await idle();
    const bodies: Record<string, unknown>[] = [
      { ...REWORK, prompt: '' },
      { ...REWORK, prompt: ' \n\t' },
      { ...REWORK, title: 'two\nlines' },
      { ...REWORK, title: 'x'.repeat(201) },
      { ...REWORK, agent: 'gpt' },
      { name: 'rework', goal: 'g', templateId: 'blank', prompt: 'p', agent: 'claude' },
      { ...REWORK, extra: true },
      { ...REWORK, kind: 'manual' },
      { ...REWORK, kind: null },
      { ...REWORK, planMode: 'yes' },
    ];
    for (const body of bodies) {
      const result = await create(server, issue.id, body);
      expect([result.status, result.body.error.code], JSON.stringify(body)).toEqual([400, 'invalid_request']);
    }
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
    const longest = await create(server, issue.id, { ...REWORK, title: '题'.repeat(200) });
    expect(longest.body.startError).toBeNull();
  });
});

describe('原有的执行 plan 和合并不受影响', () => {
  it('新建的会话由 planMode 规划，交上 plan 之后照常执行，执行会话接替它', async () => {
    const { server, dispatcher, issue } = await idle();
    const created = await create(server, issue.id, { ...REWORK, name: 'replan', planMode: true });
    const planning: string = created.body.issue.run.session.id;
    dispatcher.emit('event.session.started', { sessionId: planning, payload: { ...STARTED.payload } } as never);
    const { emitPlan, planVersionPath } = await import('./support/plans.ts');
    emitPlan(dispatcher, planning, {
      input: { plan: '# 重新规划\n', planFilePath: '/Users/me/.claude/plans/replan.md' },
    });
    await dispatcher.waitForAck(planning, 2);
    const path = await planVersionPath(server, issue.id);
    const executed = await startedBy(server, server.api.post(`${path}/execute`));
    expect(executed.body.startError).toBeNull();
    expect(executed.body.issue.run.sessions.map((s: any) => [s.name, s.source])).toEqual([
      ['default', 'start'],
      ['replan', 'manual'],
      ['execution', 'execute'],
    ]);
    expect(executed.body.issue.run.session.previousSessionId).toBe(planning);
  });
});

describe('「设计」模板开出的会话', () => {
  const DESIGN = { ...REWORK, name: 'design', title: undefined, templateId: 'design', purpose: 'design' as const };
  /** The skills the dispatcher is told to start the session with, null for no Claude runtime. */
  const artifactOf = (dispatcher: FakeDispatcher) => dispatcher.commandsNamed('session.start').at(-1)!.payload.claudeRuntime?.artifact ?? null;

  it('带设计 skill 的 Claude：设计会话、手动来源，Artifact 从关提到只要设计 skill，第一条消息原样、没有 origin，Issue 的运行方式不变', async () => {
    const { server, dispatcher, issue, sessionId } = await idle();
    const result = await create(server, issue.id, { ...DESIGN, designSkills: true });
    expect(result.status).toBe(200);
    expect(result.body.startError).toBeNull();
    expect(result.body.issue.run.session).toMatchObject({ name: 'design', source: 'manual', purpose: 'design', planMode: false, previousSessionId: sessionId });
    expect(result.body.issue.run.session.claudeRuntime.artifact).toBe('design_skills');
    expect(artifactOf(dispatcher)).toBe('design_skills');
    expect(dispatcher.commandsNamed('session.start').at(-1)!.payload).toMatchObject({ planMode: false });
    expect(lastGiven(dispatcher)?.text).toBe(REWORK.prompt);
    const messages = (await getItems(server, result.body.issue.run.session.id)).filter((item) => item.kind === 'user_message');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ text: REWORK.prompt });
    expect(messages[0]).not.toHaveProperty('origin');
    expect(result.body.issue.run.claudeRuntimeOverride).toBeNull();
    expect((await server.api.get(`/api/issues/${issue.id}`)).body.issue.run.claudeRuntimeOverride).toBeNull();
  });

  it('快照的 Artifact：designSkills 为 false 不提档；之后用空白新建的回到按 Issue 合成；Issue 已经全开就保持全开；Codex 照收，没有这一项', async () => {
    const { server, dispatcher, issue } = await idle();
    const opens = async (body: Record<string, unknown>, artifact: string | null, session: Record<string, unknown>) => {
      const result = await create(server, issue.id, body);
      expect(result.status).toBe(200);
      expect(result.body.issue.run.session).toMatchObject(session);
      expect(result.body.issue.run.session.claudeRuntime?.artifact ?? null).toBe(artifact);
      expect(artifactOf(dispatcher)).toBe(artifact);
      return result.body.issue.run.session.id as string;
    };
    await finishTurn(dispatcher, await opens({ ...DESIGN, designSkills: false }, 'off', { purpose: 'design', agent: 'claude' }));
    await finishTurn(dispatcher, await opens({ ...DESIGN, designSkills: true }, 'design_skills', { purpose: 'design' }));
    await finishTurn(dispatcher, await opens({ ...REWORK, name: 'blank' }, 'off', { name: 'blank', purpose: null }));
    expect((await server.api.patchCurrentIssue(`/api/issues/${issue.id}`, { claudeRuntimeOverride: { artifact: 'on' } })).status).toBe(200);
    await finishTurn(dispatcher, await opens({ ...DESIGN, designSkills: true }, 'on', { purpose: 'design' }));
    await opens({ ...DESIGN, agent: 'codex', model: 'gpt-6.1-sol', designSkills: true }, null, { purpose: 'design', agent: 'codex' });
  });

  it.each([
    ['Issue 开着设计 skill', true, 'design_skills'],
    ['Issue 关着设计 skill', false, 'off'],
  ] as const)('没带 designSkills：按 Issue 的设计 skill 设置，%s', async (_name, designSkills, artifact) => {
    const { server, dispatcher, issue } = await idle({ designSkills });
    const result = await create(server, issue.id, DESIGN);
    expect(result.status).toBe(200);
    expect(artifactOf(dispatcher)).toBe(artifact);
  });

  it('请求不合要求：designSkills 只配 design 否则 400；design 配 plan mode 是 422；design 配 kind 是 400；都不停主会话', async () => {
    const { server, dispatcher, issue } = await idle();
    const bodies: [Record<string, unknown>, number, string][] = [
      [{ ...REWORK, designSkills: true }, 400, 'invalid_request'],
      [{ ...REWORK, name: 'planning', templateId: 'planning', purpose: 'planning', planMode: true, designSkills: false }, 400, 'invalid_request'],
      [{ ...DESIGN, designSkills: 'yes' }, 400, 'invalid_request'],
      [{ ...DESIGN, kind: 'review' }, 400, 'invalid_request'],
      [{ ...DESIGN, planMode: true }, 422, 'invalid_request'],
      [{ ...DESIGN, designSkills: true, planMode: true }, 422, 'invalid_request'],
      [{ ...DESIGN, purpose: 'default' }, 400, 'invalid_request'],
    ];
    for (const [body, status, code] of bodies) {
      const result = await create(server, issue.id, body);
      expect([result.status, result.body.error.code], JSON.stringify(body)).toEqual([status, code]);
    }
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
    const allowed = await create(server, issue.id, { ...DESIGN, planMode: false });
    expect(allowed.body.startError).toBeNull();
  });
});
