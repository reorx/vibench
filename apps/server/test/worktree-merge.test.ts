import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import type { SessionEvent } from '@vibench/sessions';
import { issueWorktrees, sessions } from '../src/db/schema.ts';
import { CATALOG, type IssueFacts, composeLaunch, composePlacementNote, systemAppend } from '@vibench/prompts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { loadFixture } from './support/fixtures.ts';
import { type TestServer, createIssue, createProject, getIssue, getItems, startTestServer } from './support/harness.ts';
import { holdFirstPreflight } from './support/preflight.ts';
import { emitQuestion, livePlanQuestion } from './support/questions.ts';
import { givenTexts, issueService, runEngine, settles, startPayloadOf, startedBy } from './support/engine.ts';
import { byEngine } from './support/differences.ts';
import { factsOf } from '../src/domain/issue-sessions/facts.ts';
import { requireSession } from '../src/domain/queries.ts';

// Merging a worktree issue: the merge session appended to the issue with the merge prompt as its
// first message, and the prompts behind it (kb/plans/2026-10-22-worktree-issues.md, 测试与验证
// rows 9, 12 and 19).

const ROOT = '/Users/me/.vibench/worktrees/demo';
const BASE = 'c'.repeat(40);
const worktreePath = (branch: string) => `${ROOT}/${branch.replaceAll('/', '-')}`;
const STARTED = loadFixture<SessionEvent & { payload: Record<string, unknown> }>('event.session.started');
const TRANSCRIPT = STARTED.payload.transcriptPath as string;
const MERGE_PROMPT_DEFAULT = CATALOG.merge.content;

/** The default merge prompt (@vibench/prompts) for the issue's worktree at workdir on branch, into main. */
function mergeText(issue: IssueFacts, worktree: { path: string; branch: string }, projectPath: string, previousTranscript: string | null): string {
  return composeLaunch({ message: { kind: 'merge', issue, worktree: { ...worktree, target: 'main' }, projectPath, previousTranscript } }).text;
}
const SELECTION = { agent: 'claude', model: 'claude-opus-5-5' };
const VARIABLES = [
  'issueId',
  'issueNumber',
  'phase',
  'issueTitle',
  'issueDescription',
  'extraRequirements',
  'branch',
  'target',
  'workdir',
  'projectPath',
  'previousTranscript',
];

/** Answers worktree.create the way the dispatcher does: one directory per branch, off main. */
function makesWorktrees(dispatcher: FakeDispatcher): void {
  dispatcher.on('worktree.create', (c) => ({
    kind: 'result',
    name: c.name,
    ok: true,
    payload: {
      path: c.payload.path ?? worktreePath(c.payload.branch),
      branch: c.payload.branch,
      target: c.payload.base ?? 'main',
      baseCommit: BASE,
      createdBranch: true,
    },
  }));
}

/** Stops like the dispatcher: the process ends, then the command answers. */
function stopsSessions(dispatcher: FakeDispatcher, before?: (sessionId: string) => void): void {
  dispatcher.on('session.stop', (c) => {
    before?.(c.payload.sessionId);
    dispatcher.emit('event.session.ended.stopped', { sessionId: c.payload.sessionId });
    return { kind: 'result', name: c.name, ok: true, payload: {} };
  });
}

/** A worktree issue whose first session has started; its first turn is still going. */
async function setup(input: Record<string, unknown> = {}, options: Parameters<typeof startTestServer>[2] = {}) {
  const server = await startTestServer({}, undefined, options);
  const dispatcher = await server.connectDispatcher();
  makesWorktrees(dispatcher);
  stopsSessions(dispatcher);
  const project = await createProject(server);
  const created = await startedBy(
    server,
    server.api.post(`/api/projects/${project.id}/issues`, {
      title: '登录接口',
      description: '给项目加上登录接口',
      workspace: 'worktree',
      start: true,
      ...input,
    }),
    dispatcher,
    STARTED.payload,
  );
  expect(created.body.startError).toBeNull();
  const issue = created.body.issue;
  const sessionId: string = issue.run.session.id;
  await started(dispatcher, sessionId);
  return { server, dispatcher, project, issue, sessionId, db: server.runtime.db, branch: issue.run.taskBranch };
}

/** The same, with the first turn over: the session is there and idle. */
async function idle(input: Record<string, unknown> = {}) {
  const context = await setup(input);
  await finishTurn(context.server, context.dispatcher, context.sessionId);
  // The look after the worktree was made and the one after the turn: both sent before going on.
  await expect.poll(() => context.dispatcher.commandsNamed('worktree.status').length).toBe(2);
  return context;
}

/** The old way's started; on the device engine the start already said it (startedBy, with its transcript). */
async function started(dispatcher: FakeDispatcher, sessionId: string, transcriptPath = TRANSCRIPT): Promise<void> {
  return;
  const event = dispatcher.emit('event.session.started', {
    sessionId,
    payload: { ...STARTED.payload, transcriptPath },
  } as never);
  await dispatcher.waitForAck(sessionId, event.seq);
}

/** The turn ends and the session settles: what follows a quiet session (the look at the worktree) is sent. */
async function finishTurn(server: TestServer, dispatcher: FakeDispatcher, sessionId: string): Promise<void> {
  const end = dispatcher.emit('event.session.message.result', { sessionId });
  await dispatcher.waitForAck(sessionId, end.seq);
  settles(server, dispatcher);
}

function merge(server: TestServer, issueId: string, body: Record<string, unknown> = SELECTION, transcriptPath = TRANSCRIPT) {
  return startedBy(
    server,
    server.api.post(`/api/issues/${issueId}/merge`, body),
    server.dispatchers.at(-1),
    { ...STARTED.payload, transcriptPath },
  );
}

async function preview(server: TestServer, issueId: string) {
  const response = await server.api.get(`/api/issues/${issueId}/merge/preview`);
  expect(response.status).toBe(200);
  return response.body as { text: string; target: string };
}

async function activities(server: TestServer, issueId: string): Promise<any[]> {
  return (await server.api.get(`/api/issues/${issueId}/activities`)).body.activities;
}

describe('合并', () => {
  it('停掉当前会话，在 worktree 里新开一条名为 merge 的会话（source 也是 merge），第一条消息与预览一字不差', async () => {
    const { server, dispatcher, project, issue, sessionId, branch, db } = await idle();
    const shown = await preview(server, issue.id);
    expect(shown.target).toBe('main');

    const result = await merge(server, issue.id);
    expect(result.status).toBe(200);
    expect(result.body.startError).toBeNull();

    const names = dispatcher.commands.map((c) => c.name);
    expect(dispatcher.commandsNamed('session.stop').map((c) => c.payload.sessionId)).toEqual([sessionId]);
    expect(names.lastIndexOf('session.stop')).toBeLessThan(names.lastIndexOf('session.start'));
    const starts = dispatcher.commandsNamed('session.start');
    expect(starts).toHaveLength(2);
    const start = { payload: startPayloadOf(dispatcher) };
    expect(start.payload).toMatchObject({
      agent: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
      cwd: worktreePath(branch),
      systemAppend: systemAppend({
        placement: composePlacementNote({
          kind: 'worktree',
          path: worktreePath(branch),
          branch,
          target: 'main',
          projectPath: project.path,
        }),
        note: result.body.issue.run.session.sessionNote,
      }),
      prompt: shown.text,
      planMode: false,
    });
    expect(start.payload).not.toHaveProperty('resume');
    expect(dispatcher.commandsNamed('worktree.create')).toHaveLength(1);

    const merged = result.body.issue;
    expect(merged.run.status).toBe('running');
    expect(merged.run.sessions.map((s: any) => s.name)).toEqual(['planning', 'merge']);
    expect(merged.run.session).toMatchObject({
      id: start.payload.sessionId,
      name: 'merge',
      source: 'merge',
      previousSessionId: sessionId,
      planMode: false,
    });
    expect(db.select().from(sessions).where(eq(sessions.id, merged.run.session.id)).get()).toMatchObject({
      name: 'merge',
      source: 'merge',
      prompt: shown.text,
      deviceId: project.deviceId,
    });

    const [first] = await getItems(server, merged.run.session.id);
    expect(first).toMatchObject({ kind: 'user_message', text: shown.text, origin: 'merge', delivery: 'delivered' });

    const startedActivities = (await activities(server, issue.id)).filter((a) => a.kind === 'session_started');
    expect(startedActivities.map((a) => [a.sessionId, a.data.name, a.data.trigger])).toEqual([
      [sessionId, 'planning', 'start'],
      [merged.run.session.id, 'merge', 'start'],
    ]);
    expect(startedActivities[1]).toMatchObject({
      sessionItemId: first.id,
      data: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' },
    });
  });

  it('预览用 Issue 的值渲染当前的合并提示词：命令带 --no-edit，在 worktree 里用 merge-base --is-ancestor 判断目标分支有没有动，不依赖当前目录；Agent 不进项目目录：对它的命令都是 git -C，合并之后的工作回到 worktree、提交到任务分支；分段给出模板文字和代入的值，带变量说明', async () => {
    const { server, project, issue, branch } = await idle({ extraRequirements: '能登录' });
    const shown = (await server.api.get(`/api/issues/${issue.id}/merge/preview`)).body;
    expect(shown.text).toBe(
      mergeText(
        { id: issue.id, number: issue.number, title: '登录接口', description: '给项目加上登录接口', extraRequirements: '能登录' },
        { path: worktreePath(branch), branch },
        project.path,
        TRANSCRIPT,
      ),
    );
    expect(shown.text).toContain(`git -C "${project.path}" merge --no-ff --no-edit ${branch}`);
    expect(shown.text).toContain(`git -C "${worktreePath(branch)}" merge-base --is-ancestor main ${branch}`);
    expect(shown.text).not.toContain('--is-ancestor main HEAD');
    expect(shown.text).toContain(TRANSCRIPT);

    const text: string = shown.text;
    const commands = [...text.matchAll(/`([^`]+)`/g)]
      .map((match) => match[1]!)
      .filter((code) => code.includes(project.path) && code !== project.path);
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.filter((code) => !code.startsWith(`git -C "${project.path}" `))).toEqual([]);
    expect(text).toContain('Never `cd` into the project directory');
    expect(text).toContain(
      `make any further changes you are asked for in \`${worktreePath(branch)}\` and commit them to \`${branch}\``,
    );
    expect(text).toContain('never in the project directory or on main');

    expect(shown.segments.map((segment: any) => ('text' in segment ? segment.text : segment.value)).join('')).toBe(text);
    expect(shown.segments).toContainEqual({ variable: 'target', value: 'main' });
    expect(shown.segments).toContainEqual({ variable: 'branch', value: branch });
    expect(shown.variables).toEqual(CATALOG.merge.variables);
  });

  it('默认合并提示词逐字固定；代入的值不再替换，路径带引号', () => {
    const rendered = mergeText(
      { id: 'iss_test', number: 1, title: 'Login {{target}}', description: 'not in the default', extraRequirements: null },
      { path: '/Users/me/.vibench/worktrees/my app/vibench-iss_test', branch: 'vibench/iss_test' },
      '/Users/me/Code/my app',
      '/Users/me/.claude/projects/-Users-me--vibench-worktrees-my-app-vibench-iss-test/0d6c.jsonl',
    );
    expect(rendered + '\n').toBe(
      readFileSync(new URL('./fixtures/worktree/merge-prompt.txt', import.meta.url), 'utf8'),
    );
  });

  it('合并会话成为主会话：消息发给它；原来的会话进程已停，发消息之前先恢复，恢复不停合并会话', async () => {
    const { server, dispatcher, issue, sessionId } = await idle();
    const mergeId: string = (await merge(server, issue.id)).body.issue.run.session.id;
    await started(dispatcher, mergeId);

    const sent = await server.api.post(`/api/sessions/${mergeId}/messages`, { text: '再提交一次' });
    expect(sent.status).toBe(201);
    expect(givenTexts(dispatcher, mergeId).at(-1)).toBe('再提交一次');

    const old = await server.api.post(`/api/sessions/${sessionId}/messages`, { text: 'hi' });
    expect(old.status).toBe(409);
    expect(old.body.error.code).toBe('session_not_running');
    const resumed = await startedBy(server, server.api.post(`/api/sessions/${sessionId}/resume`, { text: 'hi' }));
    expect(resumed.body.startError).toBeNull();
    expect(startPayloadOf(dispatcher)).toMatchObject({ sessionId, prompt: 'hi' });
    expect(dispatcher.commandsNamed('session.stop').map((c) => c.payload.sessionId)).toEqual([sessionId]);
    expect((await getIssue(server, issue.id)).run.session.id).toBe(mergeId);
  });

  it('合并之后可以再合并一次：新的合并会话接替上一条，带上一条的记录路径', async () => {
    const { server, dispatcher, issue, sessionId } = await idle();
    const firstTranscript = '/Users/me/.claude/projects/-wt/merge-1.jsonl';
    const firstId: string = (await merge(server, issue.id, SELECTION, firstTranscript)).body.issue.run.session.id;
    await started(dispatcher, firstId, firstTranscript);
    await finishTurn(server, dispatcher, firstId);

    const shown = await preview(server, issue.id);
    expect(shown.text).toContain(firstTranscript);
    const second = await merge(server, issue.id);
    expect(second.body.startError).toBeNull();
    expect(second.body.issue.run.session).toMatchObject({ name: 'merge', source: 'merge', previousSessionId: firstId });
    expect(second.body.issue.run.sessions.map((s: any) => s.name)).toEqual(['planning', 'merge', 'merge']);
    expect(dispatcher.commandsNamed('session.stop').map((c) => c.payload.sessionId)).toEqual([sessionId, firstId]);
    expect(startPayloadOf(dispatcher).prompt).toBe(shown.text);
  });

  it('当前会话的进程已经不在：不发 session.stop，直接新开', async () => {
    const { server, dispatcher, issue, sessionId } = await idle();
    const ended = dispatcher.emit('event.session.ended.stopped', { sessionId });
    await dispatcher.waitForAck(sessionId, ended.seq);
    const result = await merge(server, issue.id);
    expect(result.body.startError).toBeNull();
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(result.body.issue.run.session).toMatchObject({ name: 'merge', previousSessionId: sessionId });
  });

  it('当前会话正在工作：没有确认返回 issue_busy，什么都不发；确认后先打断再合并', async () => {
    const { server, dispatcher, issue, sessionId, db } = await setup();
    const refused = await merge(server, issue.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('issue_busy');
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
    expect(db.select().from(sessions).where(eq(sessions.role, 'coding')).all()).toHaveLength(1);

    // What claude reports for the turn it is stopped in, before the process ends.
    stopsSessions(dispatcher, (id) => dispatcher.emitMessage(id, { type: 'result', subtype: 'error_during_execution', is_error: true }));
    const result = await merge(server, issue.id, { ...SELECTION, interrupt: true });
    expect(result.status).toBe(200);
    expect(result.body.startError).toBeNull();
    expect(result.body.issue.run).toMatchObject({ status: 'running', attention: null, errorText: null });
    expect(result.body.issue.run.session.name).toBe('merge');
    expect(factsOf(db, requireSession(db, sessionId))).toMatchObject({
      status: 'ended',
      endReason: 'stopped',
      interruptPending: false,
    });
    const turnEnds = (await getItems(server, sessionId)).filter((i) => i.kind === 'turn_end');
    expect(turnEnds.map((i) => i.outcome)).toEqual(['interrupted']);
  });

  it('停不掉当前会话：返回原来的错误，不新开会话，当前会话的打断标记复原', async () => {
    // Not the whole wait for the end the device engine gives a stop (spec 时限表).
    const { server, dispatcher, issue, sessionId, db } = await setup({}, { issueSessions: { stopWaitMs: 300 } });
    dispatcher.timeOut('session.stop');
    const result = await merge(server, issue.id, { ...SELECTION, interrupt: true });
    expect([result.status, result.body.error.code]).toEqual(
      byEngine('stop-waits-for-end', { legacy: [504, 'command_timeout'], device: [409, 'issue_busy'] }),
    );
    expect(db.select().from(sessions).where(eq(sessions.role, 'coding')).all()).toHaveLength(1);
    expect(factsOf(db, requireSession(db, sessionId)).interruptPending).toBe(false);
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
  });

  it.each([
    {
      name: '出错',
      arrange: async (d: FakeDispatcher, sessionId: string) => {
        const end = d.emit('event.session.message.result-error', { sessionId });
        await d.waitForAck(sessionId, end.seq);
      },
      reason: 'error',
      body: SELECTION,
    },
    {
      name: '在等回答提问',
      arrange: async (d: FakeDispatcher, sessionId: string) => {
        emitQuestion(d, sessionId, livePlanQuestion());
        await d.waitForAck(sessionId, 2);
      },
      reason: 'question',
      body: { ...SELECTION, interrupt: true },
    },
  ])('合并清掉当前的关注（$name）：旧会话在等的东西随之结束', async ({ arrange, reason, body }) => {
    const { server, dispatcher, issue, sessionId } = await setup();
    await arrange(dispatcher, sessionId);
    expect((await getIssue(server, issue.id)).run.attention).toMatchObject({ reason });
    const result = await merge(server, issue.id, body);
    expect(result.body.startError).toBeNull();
    expect(result.body.issue.run).toMatchObject({ status: 'running', attention: null });
  });

  it('Agent 预检不通过、只有空白的提示词：返回错误，当前会话不停，不新开会话；之后用所选的 Agent、Model、Effort 合并；没改提示词：发出的和预览一字不差，条目没有「改过」', async () => {
    const { server, dispatcher, issue, db } = await idle();
    const result = await merge(server, issue.id, { agent: 'claude', model: 'claude-nope' });
    expect(result.status).toBe(422);
    expect(result.body.error.code).toBe('model_unavailable');
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(db.select().from(sessions).where(eq(sessions.role, 'coding')).all()).toHaveLength(1);
    const before = dispatcher.commands.length;
    const refused = await merge(server, issue.id, { ...SELECTION, prompt: ' \n\t' });
    expect(refused.status).toBe(400);
    expect(dispatcher.commands.length).toBe(before);

    const shown = await preview(server, issue.id);
    const merged = (await merge(server, issue.id, { ...SELECTION, effort: 'low' })).body.issue;
    const chosen = { agent: 'claude', model: 'claude-opus-5-5', effort: 'low' };
    expect(startPayloadOf(dispatcher)).toMatchObject({ model: 'claude-opus-5-5', effort: 'low' });
    expect(db.select().from(sessions).where(eq(sessions.id, merged.run.session.id)).get()).toMatchObject(chosen);
    expect(merged.run.session).toMatchObject(chosen);
    const [first] = await getItems(server, merged.run.session.id);
    expect(first).toMatchObject({ text: shown.text, origin: 'merge' });
    expect(first).not.toHaveProperty('edited');
  });

  it('不能合并的情况：主分支 Issue、已结束、目录不在、草稿、设备离线、请求不对', async () => {
    const { server, dispatcher, project, issue, sessionId, db } = await idle();

    const main = await startedBy(server, createIssue(server, project.id, { start: true }));
    const mainMerge = await merge(server, main.id);
    expect([mainMerge.status, mainMerge.body.error.code]).toEqual([409, 'no_worktree']);
    const mainPreview = await server.api.get(`/api/issues/${main.id}/merge/preview`);
    expect([mainPreview.status, mainPreview.body.error.code]).toEqual([409, 'no_worktree']);
    expect((await server.api.get('/api/issues/iss_nope/merge/preview')).status).toBe(404);
    expect((await merge(server, 'iss_nope')).status).toBe(404);

    for (const body of [{ agent: 'claude' }, { ...SELECTION, extra: true }, { ...SELECTION, agent: 'gpt' }]) {
      const invalid = await merge(server, issue.id, body);
      expect([invalid.status, invalid.body.error.code]).toEqual([400, 'invalid_request']);
    }

    const draft = (
      await server.api.post(`/api/projects/${project.id}/issues`, {
        title: 't',
        description: 'd',
        workspace: 'worktree',
      })
    ).body.issue;
    const now = server.clock.now().toISOString();
    db.insert(issueWorktrees)
      .values({
        issueId: draft.id,
        deviceId: project.deviceId,
        path: worktreePath(`vibench/${draft.id}`),
        branch: `vibench/${draft.id}`,
        target: 'main',
        baseCommit: BASE,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const draftMerge = await merge(server, draft.id);
    expect([draftMerge.status, draftMerge.body.error.code]).toEqual([409, 'issue_not_mergeable']);

    // Seen gone, the way a refresh after the directory was deleted in a terminal sees it.
    dispatcher.replyWith('worktree.status', 'result.worktree.status.missing');
    const refreshed = await server.api.post(`/api/issues/${issue.id}/worktree/refresh`);
    expect(refreshed.body.issue.run.worktree.state).toBe('missing');
    const missing = await merge(server, issue.id);
    expect([missing.status, missing.body.error.code]).toEqual([409, 'worktree_missing']);
    expect((await server.api.get(`/api/issues/${issue.id}/merge/preview`)).status).toBe(200);
    dispatcher.replyWith('worktree.status', 'result.worktree.status.ok');
    await server.api.post(`/api/issues/${issue.id}/worktree/refresh`);

    await dispatcher.close();
    const offline = await merge(server, issue.id);
    expect([offline.status, offline.body.error.code]).toEqual([503, 'dispatcher_offline']);

    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(
      db
        .select()
        .from(sessions)
        .where(eq(sessions.issueId, issue.id))
        .all()
        .filter(s => s.role === 'coding')
        .map((s) => s.id),
    ).toEqual([sessionId]);
  });

  it('同一个 Issue 的合并正在提交时，再合并或启动被拒绝', async () => {
    const { server, issue } = await idle();
    const hold = holdFirstPreflight();
    try {
      const first = merge(server, issue.id);
      await hold.entered;
      const second = await merge(server, issue.id);
      expect([second.status, second.body.error.code]).toEqual([409, 'issue_not_startable']);
      const start = await server.api.post(`/api/issues/${issue.id}/start`);
      expect([start.status, start.body.error.code]).toEqual([409, 'issue_not_startable']);
      hold.release();
      expect((await first).body.startError).toBeNull();
    } finally {
      hold.restore();
    }
  });

  it('合并会话启动失败后重试：重新发送同一份合并提示词，origin 仍是 merge，仍是合并阶段', async () => {
    const { server, dispatcher, issue, branch } = await idle();
    dispatcher.replyWith('session.start', 'result.session.start.error');
    const failed = await merge(server, issue.id);
    expect(failed.status).toBe(200);
    expect(failed.body.startError).toMatchObject({ code: 'claude_not_found' });
    expect(failed.body.issue.run.status).toBe('error');
    const mergeId: string = failed.body.issue.run.session.id;

    dispatcher.replyWith('session.start', 'result.session.start.ok');
    const retried = await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`));
    expect(retried.body.startError).toBeNull();
    const [first, again] = dispatcher.commandsNamed('session.start').filter((c) => c.payload.sessionId === mergeId);
    expect(again!.payload).toMatchObject({ sessionId: mergeId, cwd: worktreePath(branch) });
    expect(retried.body.issue.run.session).toMatchObject({ id: mergeId, name: 'merge', source: 'merge' });

    const messages = (await getItems(server, mergeId)).filter((i) => i.kind === 'user_message');
    const prompt = messages[0]!.text;
    expect(prompt).toBe(first!.payload.prompt ?? prompt);
    expect(givenTexts(dispatcher, mergeId).at(-1)).toBe(prompt);
    expect(messages.map((m) => [m.text, m.origin])).toEqual([
      [prompt, 'merge'],
      [prompt, 'merge'],
    ]);
    const last = (await activities(server, issue.id)).filter((a) => a.kind === 'session_started').at(-1);
    expect(last).toMatchObject({ sessionId: mergeId, data: { name: 'merge', trigger: 'retry' } });
  });

  it('合并会话的回合结束后查看 worktree；恢复它：活动记为合并阶段', async () => {
    const { server, dispatcher, issue } = await idle();
    const mergeId: string = (await merge(server, issue.id)).body.issue.run.session.id;
    await started(dispatcher, mergeId);
    // Its turn over, stopped by the user: a process that ends by itself while at work comes back on its own on the
    // device engine.
    const looked = dispatcher.commandsNamed('worktree.status').length;
    await finishTurn(server, dispatcher, mergeId);
    await expect.poll(() => dispatcher.commandsNamed('worktree.status').length).toBe(looked + 1);
    await issueService(server).stopSession(mergeId);

    const resumed = await startedBy(server, server.api.post(`/api/sessions/${mergeId}/resume`, { text: '接着合并' }));
    expect(resumed.body.startError).toBeNull();
    const last = (await activities(server, issue.id)).filter((a) => a.kind === 'session_started').at(-1);
    expect(last).toMatchObject({ sessionId: mergeId, data: { name: 'merge', trigger: 'resume' } });
  });

  it('改了合并提示词：之后的预览和合并会话用新内容，已经开过的合并会话第一条消息不变', async () => {
    const { server, dispatcher, issue, branch } = await idle();
    const firstId: string = (await merge(server, issue.id)).body.issue.run.session.id;
    const firstText = startPayloadOf(dispatcher).prompt;
    await started(dispatcher, firstId);
    await finishTurn(server, dispatcher, firstId);

    const content = ' Merge {{branch}} into {{ target }}.\n';
    expect((await server.api.put('/api/prompts/merge', { content })).status).toBe(200);
    const shown = await preview(server, issue.id);
    expect(shown.text).toBe(` Merge ${branch} into main.\n`);
    await merge(server, issue.id);
    expect(startPayloadOf(dispatcher).prompt).toBe(shown.text);

    const [firstMessage] = await getItems(server, firstId);
    expect(firstMessage.text).toBe(firstText);
    expect(firstText).toBe(
      mergeText(
        { id: issue.id, number: issue.number, title: '登录接口', description: '给项目加上登录接口', extraRequirements: null },
        { path: worktreePath(branch), branch },
        '/Users/me/Code/demo',
        TRANSCRIPT,
      ),
    );
  });
});

describe('为这一次改过的合并提示词', () => {
  it('改过：原样发出（首尾空白、{{…}} 都不动），origin 仍是 merge，条目标着改过；提示词页的合并提示词不变；重试后仍标着', async () => {
    const { server, dispatcher, issue } = await idle();
    const shown = await preview(server, issue.id);
    const prompt = `${shown.text}\n这次只跑单元测试 {{target}}\n  `;
    dispatcher.replyWith('session.start', 'result.session.start.error');
    const failed = await merge(server, issue.id, { ...SELECTION, prompt });
    expect(failed.body.startError).toMatchObject({ code: 'claude_not_found' });
    const mergeId: string = failed.body.issue.run.session.id;
    expect(startPayloadOf(dispatcher).prompt).toBe(prompt);
    const [first] = await getItems(server, mergeId);
    expect(first).toMatchObject({ kind: 'user_message', text: prompt, origin: 'merge', edited: true });

    const page = (await server.api.get('/api/prompts')).body.prompts.find((each: any) => each.key === 'merge');
    expect(page).toMatchObject({ content: MERGE_PROMPT_DEFAULT, customized: false });

    dispatcher.replyWith('session.start', 'result.session.start.ok');
    expect((await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`))).body.startError).toBeNull();
    expect(startPayloadOf(dispatcher).prompt).toBe(prompt);
    const messages = (await getItems(server, mergeId)).filter((item) => item.kind === 'user_message');
    expect(messages.map((m) => [m.text, m.origin, m.edited])).toEqual([
      [prompt, 'merge', true],
      [prompt, 'merge', true],
    ]);
  });
});

describe('提示词', () => {
  it('列出合并提示词：默认内容、用途和变量', async () => {
    const server = await startTestServer();
    const list = await server.api.get('/api/prompts');
    expect(list.status).toBe(200);
    const prompt = list.body.prompts.find((p: any) => p.key === 'merge');
    expect(prompt).toMatchObject({
      key: 'merge',
      title: '合并',
      content: MERGE_PROMPT_DEFAULT,
      defaultContent: MERGE_PROMPT_DEFAULT,
      customized: false,
      updatedAt: null,
    });
    expect(prompt.purpose).toEqual(expect.stringContaining('合并'));
    expect(prompt.variables.map((v: any) => v.name)).toEqual(VARIABLES);
    expect(prompt.variables.every((v: any) => v.description.length > 0)).toBe(true);
    const used = [...MERGE_PROMPT_DEFAULT.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => !VARIABLES.includes(name!))).toEqual([]);
  });

  it('保存：原样保存，标为已修改；恢复默认后回到默认值', async () => {
    const server = await startTestServer();
    server.clock.freeze();
    const content = '\n  Merge {{branch}} into {{ target }}.\n\n';
    const saved = await server.api.put('/api/prompts/merge', { content });
    expect(saved.status).toBe(200);
    expect(saved.body.prompt).toMatchObject({
      key: 'merge',
      content,
      defaultContent: MERGE_PROMPT_DEFAULT,
      customized: true,
      updatedAt: server.clock.now().toISOString(),
    });
    expect((await server.api.get('/api/prompts')).body.prompts.find((p: any) => p.key === 'merge')).toEqual(saved.body.prompt);

    const reset = await server.api.delete('/api/prompts/merge');
    expect(reset.status).toBe(200);
    expect(reset.body.prompt).toMatchObject({ content: MERGE_PROMPT_DEFAULT, customized: false, updatedAt: null });
    expect((await server.api.get('/api/prompts')).body.prompts.find((p: any) => p.key === 'merge')).toEqual(reset.body.prompt);
    expect((await server.api.delete('/api/prompts/merge')).status).toBe(200);
  });

  it('写了不存在的变量：400，点名是哪几个，原来的内容不变', async () => {
    const server = await startTestServer();
    const response = await server.api.put('/api/prompts/merge', {
      content: 'Merge {{branch}} into {{targetBranch}}, see {{ nope }} and {{targetBranch}}',
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_request');
    expect(response.body.error.message).toContain('{{targetBranch}}');
    expect(response.body.error.message).toContain('{{nope}}');
    expect((await server.api.get('/api/prompts')).body.prompts.find((p: any) => p.key === 'merge')).toMatchObject({ customized: false });
  });

  it('不是变量写法的花括号照原样保留', async () => {
    const server = await startTestServer();
    const content = 'Keep {{.Name}}, {{}} and {{ two words }} as they are; merge {{branch}}';
    expect((await server.api.put('/api/prompts/merge', { content })).status).toBe(200);
    const shown = await server.api.post('/api/prompts/merge/preview', { content });
    expect(shown.body.text).toMatch(
      /^Keep \{\{\.Name\}\}, \{\{\}\} and \{\{ two words \}\} as they are; merge vibench\/\S+$/,
    );
  });

  it.each(['', ' \n\t　'])('内容为空或只有空白：400（%j）', async (content) => {
    const server = await startTestServer();
    const response = await server.api.put('/api/prompts/merge', { content });
    expect([response.status, response.body.error.code]).toEqual([400, 'invalid_request']);
    const shown = await server.api.post('/api/prompts/merge/preview', { content });
    expect([shown.status, shown.body.error.code]).toEqual([400, 'invalid_request']);
  });

  it('不存在的提示词：404；请求格式不对：400', async () => {
    const server = await startTestServer();
    expect((await server.api.put('/api/prompts/nope', { content: 'x' })).status).toBe(404);
    expect((await server.api.delete('/api/prompts/nope')).status).toBe(404);
    expect((await server.api.post('/api/prompts/nope/preview', { content: 'x' })).status).toBe(404);
    for (const body of [{ content: 1 }, { content: 'x', extra: true }, {}]) {
      const response = await server.api.put('/api/prompts/merge', body);
      expect([response.status, response.body.error.code]).toEqual([400, 'invalid_request']);
    }
  });

  it('预览：不选 Issue 时用示例值，每个变量都有值，不会保存', async () => {
    const server = await startTestServer();
    const content = VARIABLES.map((name) => `{{${name}}}`).join('|');
    const shown = await server.api.post('/api/prompts/merge/preview', { content });
    expect(shown.status).toBe(200);
    const values = shown.body.text.split('|');
    expect(values).toHaveLength(VARIABLES.length);
    expect(values.every((value: string) => value.length > 0 && !value.includes('{{'))).toBe(true);
    expect(values[VARIABLES.indexOf('phase')]).toBe('merge');
    expect((await server.api.get('/api/prompts')).body.prompts.find((p: any) => p.key === 'merge').customized).toBe(false);
  });

  it('预览：选一个 worktree Issue 时用它的值；用户写的内容原样代入，不再替换；检查和保存一样：不存在的变量 400，Issue 没有 worktree 409，不存在 404；这个 Issue 结束之后不能合并', async () => {
    const description = '  描述里写着 {{branch}}\n';
    const { server, project, issue, branch } = await idle({ title: '登录 {{target}}', description });
    const content = VARIABLES.map((name) => `{{${name}}}`).join('|');
    const shown = await server.api.post('/api/prompts/merge/preview', { content, issueId: issue.id });
    expect(shown.status).toBe(200);
    expect(shown.body.text).toBe(
      [
        issue.id,
        String(issue.number),
        'merge',
        '登录 {{target}}',
        description,
        '',
        branch,
        'main',
        worktreePath(branch),
        project.path,
        TRANSCRIPT,
      ].join('|'),
    );

    const unknown = await server.api.post('/api/prompts/merge/preview', { content: '{{nope}}', issueId: issue.id });
    expect([unknown.status, unknown.body.error.code]).toEqual([400, 'invalid_request']);
    expect(unknown.body.error.message).toContain('{{nope}}');
    const main = await createIssue(server, project.id);
    const noWorktree = await server.api.post('/api/prompts/merge/preview', { content: '{{branch}}', issueId: main.id });
    expect([noWorktree.status, noWorktree.body.error.code]).toEqual([409, 'no_worktree']);
    expect((await server.api.post('/api/prompts/merge/preview', { content: 'x', issueId: 'iss_nope' })).status).toBe(
      404,
    );

    // Its branch is ahead of main: ending it asks first (worktree-end.test.ts).
    expect((await server.api.post(`/api/issues/${issue.id}/accept`, { acknowledgeUnmerged: true })).status).toBe(200);
    const late = await merge(server, issue.id);
    expect([late.status, late.body.error.code]).toEqual([409, 'issue_ended']);
  });
});
