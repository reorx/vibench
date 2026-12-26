import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from '@vibench/test-kit';
import type { SessionEvent } from '@vibench/sessions';
import type { WebEvent } from '../src/bus.ts';
import { issueWorktrees, sessions } from '../src/db/schema.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { loadFixture } from './support/fixtures.ts';
import { type TestServer, createIssue, createProject, getIssue, startTestServer, waitFor } from './support/harness.ts';
import { emitPlan, planVersionPath } from './support/plans.ts';
import { issueService, settles, startPayloadOf, startedBy, startedThere } from './support/engine.ts';

// Ending a worktree issue and what follows it: the reminder about work not merged, removing the
// worktree once the issue ended (tmp/ kept), making it again at its path when the issue is reopened
// or on the card, and refusing to resume in a directory that is gone
// (kb/plans/2026-10-22-worktree-issues.md, 测试与验证 rows 13–18).

const ROOT = '/Users/me/.vibench/worktrees/demo';
const BASE = 'c'.repeat(40);
const worktreePath = (branch: string) => `${ROOT}/${branch.replaceAll('/', '-')}`;
const STATUS = loadFixture<{ payload: Record<string, unknown> }>('result.worktree.status.ok').payload;
const STARTED = loadFixture<SessionEvent & { payload: Record<string, unknown> }>('event.session.started');
/** What git says once the work is merged and nothing is left to commit. */
const MERGED = { ahead: 0, behind: 1, dirty: 0, wouldConflict: false, integrated: true };

type Held = { id: string; name: string; payload: any };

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
function stopsSessions(dispatcher: FakeDispatcher): void {
  dispatcher.on('session.stop', (c) => {
    dispatcher.emit('event.session.ended.stopped', { sessionId: c.payload.sessionId });
    return { kind: 'result', name: c.name, ok: true, payload: {} };
  });
}

function status(dispatcher: FakeDispatcher, changes: Record<string, unknown>): void {
  dispatcher.on('worktree.status', (c) => ({
    kind: 'result',
    name: c.name,
    ok: true,
    payload: { ...STATUS, ...changes },
  }));
}

/** Removes like the dispatcher: tmp/ copied where it was asked to go. */
function removes(dispatcher: FakeDispatcher, { branchDeleted = true, tmp = true } = {}): void {
  dispatcher.on('worktree.remove', (c) => ({
    kind: 'result',
    name: c.name,
    ok: true,
    payload: { branchDeleted, preserved: tmp ? (c.payload.preserveTmpTo ?? null) : null },
  }));
}

function fails(
  dispatcher: FakeDispatcher,
  name: 'worktree.remove' | 'worktree.create',
  error: Record<string, unknown>,
): void {
  dispatcher.on(name, (c) => ({ kind: 'result', name: c.name, ok: false, error }));
}

/** Commands of this name get no answer for now; send() answers one of them later. */
function hold(dispatcher: FakeDispatcher, name: 'worktree.remove' | 'worktree.create'): Held[] {
  const held: Held[] = [];
  dispatcher.on(name, (c) => {
    held.push(c as Held);
    return undefined;
  });
  return held;
}

function answer(dispatcher: FakeDispatcher, command: Held, payload: Record<string, unknown>): void {
  dispatcher.send({ kind: 'result', name: command.name, id: command.id, ok: true, payload });
}

/** The project's local date on the server's clock, the way the tmp/ copy is named. */
function localDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A worktree issue whose first session has started; its first turn is still going. */
async function setup(input: Record<string, unknown> = {}) {
  const server = await startTestServer();
  const dispatcher = await server.connectDispatcher();
  makesWorktrees(dispatcher);
  stopsSessions(dispatcher);
  removes(dispatcher);
  const project = await createProject(server);
  const pushes: WebEvent[] = [];
  server.runtime.bus.subscribe((event) => pushes.push(event));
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
  await startedThere(dispatcher, sessionId);
  const branch = issue.run.taskBranch;
  return {
    server,
    dispatcher,
    project,
    issue,
    sessionId,
    branch,
    path: worktreePath(branch),
    db: server.runtime.db,
    pushes,
  };
}

/** The same, with the first turn over: the session is there and idle, the worktree looked at twice. */
async function idle(input: Record<string, unknown> = {}) {
  const context = await setup(input);
  const end = context.dispatcher.emit('event.session.message.result', { sessionId: context.sessionId });
  await context.dispatcher.waitForAck(context.sessionId, end.seq);
  settles(context.server, context.dispatcher);
  await expect.poll(() => context.dispatcher.commandsNamed('worktree.status').length).toBe(2);
  await waitFor(
    async () => (await getIssue(context.server, context.issue.id)).run.worktree.observation !== null,
    'observation',
  );
  return context;
}

/** An issue whose session is over: the user stopped it. */
async function stopped(input: Record<string, unknown> = {}) {
  const context = await idle(input);
  await issueService(context.server).stopSession(context.sessionId);
  return context;
}

function end(server: TestServer, issueId: string, how: 'accept' | 'cancel', body?: Record<string, unknown>) {
  return server.api.post(`/api/issues/${issueId}/${how}`, body);
}

async function worktreeOf(server: TestServer, issueId: string) {
  return (await getIssue(server, issueId)).run.worktree;
}

async function until(server: TestServer, issueId: string, check: (worktree: any) => boolean, what: string) {
  return waitFor(async () => {
    const worktree = await worktreeOf(server, issueId);
    return check(worktree) && worktree;
  }, what);
}

/** The last command of this name was followed by a look at the worktree. */
function lookedAfter(dispatcher: FakeDispatcher, name: 'worktree.remove' | 'worktree.create'): boolean {
  const names = dispatcher.commands.map((c) => c.name);
  return names.lastIndexOf(name) >= 0 && names.lastIndexOf('worktree.status') > names.lastIndexOf(name);
}

/** Removed, and the look after removing it is stored. */
function recycledAndLooked(worktree: any): boolean {
  return worktree.state === 'recycled' && worktree.observation?.checkedAt >= worktree.recycledAt;
}

/** Ended with what was not merged acknowledged, removed, and looked at after. */
async function recycled(context: Awaited<ReturnType<typeof idle>>, removing: { branchDeleted?: boolean } = {}) {
  removes(context.dispatcher, removing);
  const response = await end(context.server, context.issue.id, 'accept', { acknowledgeUnmerged: true });
  expect(response.status).toBe(200);
  return until(context.server, context.issue.id, recycledAndLooked, 'recycled');
}

it('Issue 回收只把删除的等待上限延长到十分钟', async () => {
  const context = await idle();
  const send = vi.spyOn(context.server.runtime.gateway, 'sendCommand');
  await recycled(context);
  const calls = send.mock.calls.filter(([, name]) => name.startsWith('worktree.'));
  expect(calls.find(([, name]) => name === 'worktree.remove')?.[3]).toBe(600_000);
  expect(calls.filter(([, name]) => name === 'worktree.status').map((call) => call[3])).toContain(undefined);
});

describe('结束前提醒没有合并的工作', () => {
  it('任务分支上有没合并的提交、worktree 里有改动：取消返回 409 worktree_unmerged，先查看一次再判断，什么都不停，也不记评论；带 acknowledgeUnmerged 重发后取消、只有一条评论跟在 cancelled 之后，然后回收；没有 tmp/ 的 preservedPath 为 null；请求格式不对是 400', async () => {
    const { server, dispatcher, issue } = await idle();
    removes(dispatcher, { tmp: false });
    const invalid = await end(server, issue.id, 'accept', { acknowledgeUnmerged: 'yes' });
    expect([invalid.status, invalid.body.error.code]).toEqual([400, 'invalid_request']);
    const comment = '分支上的改动不要了\n';
    const looked = dispatcher.commandsNamed('worktree.status').length;

    const response = await end(server, issue.id, 'cancel', { comment });
    expect(response.status).toBe(409);
    expect(response.body.error).toEqual({
      code: 'worktree_unmerged',
      message: '任务分支上有 3 个提交没有合并到 main，worktree 里有 2 处改动没有提交',
    });
    expect(dispatcher.commandsNamed('worktree.status')).toHaveLength(looked + 1);
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect(dispatcher.commandsNamed('worktree.remove')).toHaveLength(0);
    expect(await getIssue(server, issue.id)).toMatchObject({ endedAt: null, run: { status: 'running' } });

    const kinds = async () => (await server.api.get(`/api/issues/${issue.id}/activities`)).body.activities;
    expect((await kinds()).filter((activity: any) => activity.kind === 'comment')).toHaveLength(0);
    const cancelling = await end(server, issue.id, 'cancel', { comment, acknowledgeUnmerged: true });
    expect(cancelling.status).toBe(200);
    expect(cancelling.body.issue.run.status).toBe('cancelled');
    const all = await kinds();
    const comments = all.filter((activity: any) => activity.kind === 'comment');
    expect(comments).toHaveLength(1);
    const cancelled = all.find((activity: any) => activity.kind === 'cancelled');
    expect(comments[0].data).toEqual({ text: comment, author: { type: 'user' }, action: { activityId: cancelled.id, kind: 'cancelled' } });
    await dispatcher.waitForCommand('worktree.remove');
    const worktree = await until(server, issue.id, (w) => w.state === 'recycled', 'recycled');
    expect(worktree.preservedPath).toBeNull();
  });

  it('判断用的是这次查看的结果：之前看着干净，这次查到新提交也会提醒；只有没提交的改动就只说改动；已经合并、没有改动就不提醒，直接结束', async () => {
    const { server, dispatcher, issue } = await (async () => {
      const context = await setup();
      status(context.dispatcher, MERGED);
      const end = context.dispatcher.emit('event.session.message.result', { sessionId: context.sessionId });
      await context.dispatcher.waitForAck(context.sessionId, end.seq);
      settles(context.server, context.dispatcher);
      await expect.poll(() => context.dispatcher.commandsNamed('worktree.status').length).toBe(2);
      return context;
    })();
    status(dispatcher, { ...MERGED, ahead: 1, integrated: false });

    const response = await end(server, issue.id, 'cancel');
    expect(response.status).toBe(409);
    expect(response.body.error.message).toBe('任务分支上有 1 个提交没有合并到 main');

    status(dispatcher, { ...MERGED, dirty: 4 });
    const dirty = await end(server, issue.id, 'cancel');
    expect(dirty.status).toBe(409);
    expect(dirty.body.error.message).toBe('worktree 里有 4 处改动没有提交');

    status(dispatcher, MERGED);
    const merged = await end(server, issue.id, 'accept');
    expect(merged.status).toBe(200);
    expect(merged.body.issue.run.status).toBe('done');
  });

  it('确认后验证：停掉会话，Issue 完成，然后回收；任务分支没并入时保留，表里 branchDeleted 为 false', async () => {
    const { server, dispatcher, project, issue, sessionId, branch, path, pushes } = await idle();
    removes(dispatcher, { branchDeleted: false });

    const response = await end(server, issue.id, 'accept', { acknowledgeUnmerged: true });
    expect(response.status).toBe(200);
    expect(response.body.issue.run).toMatchObject({ status: 'done', worktree: { state: 'recycling', recycledAt: null } });

    const remove = await dispatcher.waitForCommand('worktree.remove');
    expect(remove.payload).toEqual({
      repoPath: project.path,
      path,
      branch,
      target: 'main',
      deleteMergedBranch: true,
      preserveTmpTo: `${project.path}/tmp/${localDate(server.clock.now())}-${branch.replaceAll('/', '-')}`,
    });
    const names = dispatcher.commands.map((c) => c.name);
    expect(names.indexOf('session.stop')).toBeLessThan(names.indexOf('worktree.remove'));
    expect(dispatcher.commandsNamed('session.stop').map((c) => c.payload.sessionId)).toEqual([sessionId]);

    const worktree = await until(server, issue.id, (w) => w.state === 'recycled', 'recycled');
    expect(worktree).toMatchObject({
      branchDeleted: false,
      preservedPath: remove.payload.preserveTmpTo,
      recycledAt: expect.any(String),
      problem: null,
    });
    expect(pushes.some((e) => e.type === 'issue.updated' && e.issue.run.worktree?.state === 'recycled')).toBe(true);
  });

  it('Agent 正在工作：先问打断（issue_busy），再问没合并的工作，两个都确认后才结束', async () => {
    const { server, dispatcher, issue } = await setup();
    const busy = await end(server, issue.id, 'cancel');
    expect(busy.body.error.code).toBe('issue_busy');

    const unmerged = await end(server, issue.id, 'cancel', { interrupt: true });
    expect([unmerged.status, unmerged.body.error.code]).toEqual([409, 'worktree_unmerged']);
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);

    const done = await end(server, issue.id, 'cancel', { interrupt: true, acknowledgeUnmerged: true });
    expect(done.status).toBe(200);
    expect(done.body.issue.run.status).toBe('cancelled');
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(1);
  });

  it('查看 git 的时候 Agent 开始工作：再检查一次，没有确认打断就返回 issue_busy，不停会话', async () => {
    const { server, dispatcher, issue, sessionId } = await idle();
    const held: Held[] = [];
    dispatcher.on('worktree.status', (c) => {
      held.push(c as Held);
      return undefined;
    });
    const ending = end(server, issue.id, 'accept');
    await waitFor(() => held.length === 1, 'worktree.status');
    const event = dispatcher.emit('event.session.message.background-tasks', { sessionId });
    await dispatcher.waitForAck(sessionId, event.seq);
    answer(dispatcher, held[0]!, { ...STATUS, ...MERGED });

    const response = await ending;
    expect([response.status, response.body.error.code]).toEqual([409, 'issue_busy']);
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(0);
    expect((await getIssue(server, issue.id)).run.status).toBe('running');
  });

  it('设备离线：按最近一次查看的结果判断，没有查看过就放行；放行后回收写下失败原因', async () => {
    const { server, dispatcher, issue, db } = await stopped();
    await dispatcher.close();

    const unmerged = await end(server, issue.id, 'cancel');
    expect([unmerged.status, unmerged.body.error.code]).toEqual([409, 'worktree_unmerged']);
    expect(unmerged.body.error.message).toBe('任务分支上有 3 个提交没有合并到 main，worktree 里有 2 处改动没有提交');

    db.update(issueWorktrees).set({ observation: null }).where(eq(issueWorktrees.issueId, issue.id)).run();
    const response = await end(server, issue.id, 'cancel');
    expect(response.status).toBe(200);
    const worktree = await until(server, issue.id, (w) => w.state === 'recycle_failed', 'recycle_failed');
    expect(worktree.problem).toEqual({
      action: 'recycle',
      code: 'dispatcher_offline',
      message: '主设备离线，没有回收',
      at: expect.any(String),
    });
    expect(worktree.recycledAt).toBeNull();
  });

  it('主分支 Issue 结束：不查看、不回收', async () => {
    const { server, dispatcher, project } = await setup();
    await dispatcher.waitForCommand('worktree.status');
    const main = await startedBy(server, createIssue(server, project.id, { start: true }));
    const before = dispatcher.commandsNamed('worktree.status').length;
    const response = await end(server, main.id, 'accept', { interrupt: true });
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dispatcher.commandsNamed('worktree.status')).toHaveLength(before);
    expect(dispatcher.commandsNamed('worktree.remove')).toHaveLength(0);
  });
});

describe('结束后回收', () => {
  it('已经并入目标分支：目录和任务分支一起删掉；tmp/ 复制到项目目录，位置写在 Issue 上；回收后再查看一次', async () => {
    const { server, dispatcher, project, issue, branch } = await idle();
    status(dispatcher, MERGED);
    const response = await end(server, issue.id, 'accept');
    expect(response.status).toBe(200);

    const worktree = await until(server, issue.id, recycledAndLooked, 'recycled');
    expect(worktree).toMatchObject({
      branchDeleted: true,
      preservedPath: `${project.path}/tmp/${localDate(server.clock.now())}-vibench-${issue.number}`,
    });
    expect(branch.replaceAll('/', '-')).toBe(`vibench-${issue.number}`);
    expect(lookedAfter(dispatcher, 'worktree.remove')).toBe(true);
  });

  it('有没提交的改动：不删，写回收失败和改动的文件；强制回收带 force，删掉之后清掉失败', async () => {
    const { server, dispatcher, issue } = await idle();
    dispatcher.replyWith('worktree.remove', 'result.worktree.remove.dirty');
    await end(server, issue.id, 'accept', { acknowledgeUnmerged: true });

    const failed = await until(server, issue.id, (w) => w.state === 'recycle_failed', 'recycle_failed');
    expect(failed).toMatchObject({
      recycledAt: null,
      branchDeleted: null,
      preservedPath: null,
      problem: {
        action: 'recycle',
        code: 'worktree_dirty',
        message: 'worktree 里有未提交的改动，没有回收',
        detail: ' M src/login.ts\n?? notes.txt',
        at: expect.any(String),
      },
    });
    expect(dispatcher.commandsNamed('worktree.remove')[0]!.payload).not.toHaveProperty('force');

    removes(dispatcher);
    const forced = await server.api.post(`/api/issues/${issue.id}/worktree/recycle`, { force: true });
    expect(forced.status).toBe(200);
    expect(forced.body.issue.run.worktree.state).toBe('recycle_failed');
    const remove = await dispatcher.waitForCommand('worktree.remove', 1);
    expect(remove.payload.force).toBe(true);
    const worktree = await until(server, issue.id, (w) => w.state === 'recycled', 'recycled');
    expect(worktree.problem).toBeNull();
  });

  it('回收失败后在卡片上重试：不强制，其他失败原样写下', async () => {
    const { server, dispatcher, issue } = await idle();
    fails(dispatcher, 'worktree.remove', {
      code: 'git_failed',
      message: 'git worktree remove failed',
      detail: 'fatal: locked',
    });
    await end(server, issue.id, 'accept', { acknowledgeUnmerged: true });
    const failed = await until(server, issue.id, (w) => w.state === 'recycle_failed', 'recycle_failed');
    expect(failed.problem).toMatchObject({
      action: 'recycle',
      code: 'git_failed',
      message: 'git worktree remove failed',
      detail: 'fatal: locked',
    });

    removes(dispatcher);
    expect((await server.api.post(`/api/issues/${issue.id}/worktree/recycle`)).status).toBe(200);
    const retry = await dispatcher.waitForCommand('worktree.remove', 1);
    expect(retry.payload).not.toHaveProperty('force');
    await until(server, issue.id, (w) => w.state === 'recycled', 'recycled');
  });

  it('回收接口：没结束 409 issue_not_ended；没有 worktree 409 no_worktree；不存在 404；格式不对 400；设备离线 503 不写；已回收的不再发命令', async () => {
    const { server, dispatcher, project, issue } = await idle();
    const open = await server.api.post(`/api/issues/${issue.id}/worktree/recycle`);
    expect([open.status, open.body.error.code]).toEqual([409, 'issue_not_ended']);

    const main = await startedBy(server, createIssue(server, project.id, { start: true }));
    await end(server, main.id, 'accept', { interrupt: true });
    const none = await server.api.post(`/api/issues/${main.id}/worktree/recycle`);
    expect([none.status, none.body.error.code]).toEqual([409, 'no_worktree']);
    expect((await server.api.post('/api/issues/iss_nope/worktree/recycle')).status).toBe(404);
    const invalid = await server.api.post(`/api/issues/${issue.id}/worktree/recycle`, { force: 'yes' });
    expect([invalid.status, invalid.body.error.code]).toEqual([400, 'invalid_request']);

    await recycled({ server, dispatcher, issue } as never);
    const removing = dispatcher.commandsNamed('worktree.remove').length;
    const again = await server.api.post(`/api/issues/${issue.id}/worktree/recycle`);
    expect(again.status).toBe(200);
    expect(again.body.issue.run.worktree.state).toBe('recycled');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dispatcher.commandsNamed('worktree.remove')).toHaveLength(removing);
  });

  it('回收接口：设备离线时 503，什么都不写', async () => {
    const { server, dispatcher, issue } = await idle();
    dispatcher.replyWith('worktree.remove', 'result.worktree.remove.dirty');
    await end(server, issue.id, 'accept', { acknowledgeUnmerged: true });
    const failed = await until(server, issue.id, (w) => w.state === 'recycle_failed', 'recycle_failed');
    await dispatcher.close();
    const offline = await server.api.post(`/api/issues/${issue.id}/worktree/recycle`, { force: true });
    expect([offline.status, offline.body.error.code]).toEqual([503, 'dispatcher_offline']);
    expect(await worktreeOf(server, issue.id)).toMatchObject({
      state: 'recycle_failed',
      recycledAt: null,
      problem: failed.problem,
    });
  });

  it('回收还没回来时重新打开：等回收结束，再在原路径重建', async () => {
    const { server, dispatcher, issue, path, branch } = await idle();
    const held = hold(dispatcher, 'worktree.remove');
    await end(server, issue.id, 'accept', { acknowledgeUnmerged: true });
    await waitFor(() => held.length === 1, 'worktree.remove');

    const reopened = await server.api.post(`/api/issues/${issue.id}/reopen`);
    expect(reopened.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dispatcher.commandsNamed('worktree.create')).toHaveLength(1);

    answer(dispatcher, held[0]!, { branchDeleted: false, preserved: null });
    const create = await dispatcher.waitForCommand('worktree.create', 1);
    expect(create.payload).toMatchObject({ mode: 'restore', path, branch });
    const worktree = await until(server, issue.id, (w) => w.state === 'active' && w.recycledAt === null, 'rebuilt');
    expect(worktree.problem).toBeNull();
  });
});

describe('重新打开时重建', () => {
  it('在原路径重建，任务分支还在就接着用，baseCommit 不变；清掉回收的记录，之后查看一次', async () => {
    const context = await idle();
    const { server, dispatcher, project, issue, path, branch } = context;
    await recycled(context, { branchDeleted: false });
    dispatcher.on('worktree.create', (c) => ({
      kind: 'result',
      name: c.name,
      ok: true,
      payload: { path, branch, target: 'main', baseCommit: 'd'.repeat(40), createdBranch: false },
    }));
    const looked = dispatcher.commandsNamed('worktree.status').length;

    const reopened = await server.api.post(`/api/issues/${issue.id}/reopen`);
    expect(reopened.status).toBe(200);
    expect(reopened.body.issue.run.status).toBe('running');

    const create = await dispatcher.waitForCommand('worktree.create', 1);
    expect(create.payload).toEqual({ repoPath: project.path, branch, mode: 'restore', base: 'main', path });
    const worktree = await until(server, issue.id, (w) => w.recycledAt === null, 'rebuilt');
    expect(worktree).toMatchObject({
      state: 'active',
      path,
      baseCommit: BASE,
      branchDeleted: null,
      preservedPath: null,
      problem: null,
    });
    await expect.poll(() => dispatcher.commandsNamed('worktree.status').length).toBe(looked + 1);
  });

  it('任务分支合并后被删掉了：从目标分支重新建，baseCommit 换成新的起点', async () => {
    const context = await idle();
    const { server, dispatcher, issue, path, branch } = context;
    await recycled(context, { branchDeleted: true });
    dispatcher.on('worktree.create', (c) => ({
      kind: 'result',
      name: c.name,
      ok: true,
      payload: { path, branch, target: 'main', baseCommit: 'e'.repeat(40), createdBranch: true },
    }));
    await server.api.post(`/api/issues/${issue.id}/reopen`);
    const worktree = await until(server, issue.id, (w) => w.recycledAt === null, 'rebuilt');
    expect(worktree.baseCommit).toBe('e'.repeat(40));
  });

  it('重建完成之前恢复会话：409 worktree_missing，不发 session.start；重建之后恢复在原目录', async () => {
    const context = await idle();
    const { server, dispatcher, issue, sessionId, path, branch } = context;
    await recycled(context);
    const held = hold(dispatcher, 'worktree.create');
    const reopened = await server.api.post(`/api/issues/${issue.id}/reopen`);
    expect(reopened.body.issue.run.worktree.state).toBe('missing');
    await waitFor(() => held.length === 1, 'worktree.create');

    const starts = dispatcher.commandsNamed('session.start').length;
    const refused = await server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toEqual({
      code: 'worktree_missing',
      message: '重新打开后 worktree 还没建回来，等它建好，或者在 worktree 卡片上重建',
    });
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(starts);

    answer(dispatcher, held[0]!, { path, branch, target: 'main', baseCommit: BASE, createdBranch: false });
    await until(server, issue.id, (w) => w.state === 'active', 'rebuilt');
    const resumed = await startedBy(server, server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' }), dispatcher);
    expect(resumed.status).toBe(200);
    expect(resumed.body.startError).toBeNull();
    expect(startPayloadOf(dispatcher)).toMatchObject({
      cwd: path,
      resume: expect.objectContaining({ agentSessionId: expect.any(String) }),
    });
  });

  it('重建失败：Issue 照样重新打开，目录丢失并写下原因；在卡片上点重建再建一次', async () => {
    const context = await idle();
    const { server, dispatcher, issue, path } = context;
    await recycled(context);
    fails(dispatcher, 'worktree.create', {
      code: 'worktree_path_exists',
      message: 'path exists',
      detail: `${path} is not empty`,
    });

    const reopened = await server.api.post(`/api/issues/${issue.id}/reopen`);
    expect(reopened.status).toBe(200);
    expect(reopened.body.issue.run.status).toBe('running');
    const failed = await until(server, issue.id, (w) => w.problem?.action === 'rebuild', 'rebuild problem');
    expect(failed).toMatchObject({
      state: 'missing',
      recycledAt: expect.any(String),
      problem: {
        action: 'rebuild',
        code: 'worktree_path_exists',
        message: 'worktree 的目录已被占用，没有重建',
        detail: `${path} is not empty`,
      },
    });

    makesWorktrees(dispatcher);
    const rebuilt = await server.api.post(`/api/issues/${issue.id}/worktree/rebuild`);
    expect(rebuilt.status).toBe(200);
    expect(rebuilt.body.issue.run.worktree.state).toBe('missing');
    expect((await dispatcher.waitForCommand('worktree.create', 2)).payload).toMatchObject({ mode: 'restore', path });
    const worktree = await until(server, issue.id, (w) => w.state === 'active', 'rebuilt');
    expect(worktree).toMatchObject({ recycledAt: null, problem: null });
  });

  it('目标分支不在了：重建失败写明目标分支', async () => {
    const context = await idle();
    const { server, dispatcher, issue } = context;
    await recycled(context);
    fails(dispatcher, 'worktree.create', { code: 'worktree_no_target', message: 'not a branch with commits: main' });
    await server.api.post(`/api/issues/${issue.id}/reopen`);
    const failed = await until(server, issue.id, (w) => w.problem?.action === 'rebuild', 'rebuild problem');
    expect(failed.problem).toMatchObject({
      code: 'worktree_no_target',
      message: '目标分支 main 不在了或者还没有提交，没法重建任务分支',
      detail: 'not a branch with commits: main',
    });
  });

  it('设备离线时重新打开：写下重建失败，目录丢失', async () => {
    const context = await idle();
    const { server, dispatcher, issue } = context;
    await recycled(context);
    await dispatcher.close();
    expect((await server.api.post(`/api/issues/${issue.id}/reopen`)).status).toBe(200);
    const failed = await until(server, issue.id, (w) => w.problem !== null, 'rebuild problem');
    expect(failed).toMatchObject({
      state: 'missing',
      problem: { action: 'rebuild', code: 'dispatcher_offline', message: '主设备离线，没有重建' },
    });
  });

  it('没拿到会话 ID 的 Issue 重新打开后要重试：目录不在时重试返回 startError worktree_missing，重建之后重试在原目录', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    makesWorktrees(dispatcher);
    removes(dispatcher);
    dispatcher.replyWith('session.start', 'result.session.start.error');
    const project = await createProject(server);
    const created = await server.api.post(`/api/projects/${project.id}/issues`, {
      title: 't',
      description: 'd',
      workspace: 'worktree',
      start: true,
    });
    const issue = created.body.issue;
    expect(issue.run.status).toBe('error');
    const path = worktreePath(issue.run.taskBranch);
    await waitFor(async () => (await worktreeOf(server, issue.id)).observation !== null, 'observation');
    expect((await end(server, issue.id, 'accept', { acknowledgeUnmerged: true })).status).toBe(200);
    await until(server, issue.id, (w) => w.state === 'recycled', 'recycled');

    fails(dispatcher, 'worktree.create', { code: 'git_failed', message: 'git worktree add failed' });
    const reopened = await server.api.post(`/api/issues/${issue.id}/reopen`);
    expect(reopened.body.issue.run.status).toBe('error');
    await until(server, issue.id, (w) => w.problem?.action === 'rebuild', 'rebuild problem');

    const starts = dispatcher.commandsNamed('session.start').length;
    const retry = await server.api.post(`/api/issues/${issue.id}/start`);
    expect(retry.status).toBe(200);
    expect(retry.body.startError).toEqual({
      code: 'worktree_missing',
      message: '重新打开后 worktree 还没建回来，等它建好，或者在 worktree 卡片上重建',
    });
    expect(retry.body.issue.run.status).toBe('error');
    expect(dispatcher.commandsNamed('session.start')).toHaveLength(starts);

    makesWorktrees(dispatcher);
    await server.api.post(`/api/issues/${issue.id}/worktree/rebuild`);
    await until(server, issue.id, (w) => w.state === 'active', 'rebuilt');
    dispatcher.replyWith('session.start', 'result.session.start.ok');
    const again = await startedBy(server, server.api.post(`/api/issues/${issue.id}/start`), dispatcher);
    expect(again.body.startError).toBeNull();
    expect(dispatcher.commandsNamed('session.start').at(-1)!.payload.cwd).toBe(path);
  });

  it('重新打开回收失败的 Issue：目录还在，不重建，清掉回收失败', async () => {
    const { server, dispatcher, issue } = await idle();
    dispatcher.replyWith('worktree.remove', 'result.worktree.remove.dirty');
    await end(server, issue.id, 'accept', { acknowledgeUnmerged: true });
    await until(server, issue.id, (w) => w.state === 'recycle_failed', 'recycle_failed');

    expect((await server.api.post(`/api/issues/${issue.id}/reopen`)).status).toBe(200);
    const worktree = await until(server, issue.id, (w) => w.problem === null, 'problem cleared');
    expect(worktree.state).toBe('active');
    expect(dispatcher.commandsNamed('worktree.create')).toHaveLength(1);
  });
});

describe('目录丢失与重建', () => {
  it('在终端里删掉目录后刷新：目录丢失，恢复被拒绝；重建在原路径建回来，之后可以恢复', async () => {
    const { server, dispatcher, project, issue, sessionId, path, branch } = await stopped();
    dispatcher.replyWith('worktree.status', 'result.worktree.status.missing');
    const refreshed = await server.api.post(`/api/issues/${issue.id}/worktree/refresh`);
    expect(refreshed.body.issue.run.worktree).toMatchObject({ state: 'missing', recycledAt: null });

    // With words: without them the device engine refuses (resume-without-text).
    const refused = await server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'worktree_missing']);

    status(dispatcher, {});
    const rebuilt = await server.api.post(`/api/issues/${issue.id}/worktree/rebuild`);
    expect(rebuilt.status).toBe(200);
    expect((await dispatcher.waitForCommand('worktree.create', 1)).payload).toEqual({
      repoPath: project.path,
      branch,
      mode: 'restore',
      base: 'main',
      path,
    });
    const worktree = await until(server, issue.id, (w) => w.state === 'active', 'active');
    expect(worktree.observation.exists).toBe(true);
    const resumed = await startedBy(server, server.api.post(`/api/sessions/${sessionId}/resume`, { text: '接着做' }), dispatcher);
    expect(resumed.body.startError).toBeNull();
  });

  it('目录不在时执行 plan：409 worktree_missing，版本仍在等，规划会话不停', async () => {
    const { server, dispatcher, db, project } = await setup();
    const planning = (
      await startedBy(server, server.api.post(`/api/projects/${project.id}/issues`, {
        title: 'p',
        description: 'd',
        workspace: 'worktree',
        planMode: true,
        start: true,
      }))
    ).body.issue;
    const sessionId = planning.run.session.id;
    emitPlan(dispatcher, sessionId, { input: { plan: '# Plan', planFilePath: '/plan.md' } });
    await dispatcher.waitForAck(sessionId, 2);
    dispatcher.replyWith('worktree.status', 'result.worktree.status.missing');
    await server.api.post(`/api/issues/${planning.id}/worktree/refresh`);
    const path = await planVersionPath(server, planning.id);
    const stops = dispatcher.commandsNamed('session.stop').length;

    const response = await server.api.post(`${path}/execute`);
    expect([response.status, response.body.error.code]).toEqual([409, 'worktree_missing']);
    expect((await server.api.get(path)).body.version).toMatchObject({ state: 'pending', executionSessionId: null });
    expect(dispatcher.commandsNamed('session.stop')).toHaveLength(stops);
    expect(db.select().from(sessions).where(eq(sessions.issueId, planning.id)).all()).toHaveLength(1);
  });

  it('重建接口：已结束 409 issue_ended；没有 worktree 409 no_worktree；Agent 正在工作 409 worktree_busy；设备离线 503；不存在 404', async () => {
    const { server, dispatcher, project, issue } = await setup();
    const busy = await server.api.post(`/api/issues/${issue.id}/worktree/rebuild`);
    expect([busy.status, busy.body.error.code]).toEqual([409, 'worktree_busy']);

    const main = await createIssue(server, project.id);
    const none = await server.api.post(`/api/issues/${main.id}/worktree/rebuild`);
    expect([none.status, none.body.error.code]).toEqual([409, 'no_worktree']);
    expect((await server.api.post('/api/issues/iss_nope/worktree/rebuild')).status).toBe(404);

    const ended = await end(server, issue.id, 'cancel', { interrupt: true, acknowledgeUnmerged: true });
    expect(ended.status).toBe(200);
    const afterEnd = await server.api.post(`/api/issues/${issue.id}/worktree/rebuild`);
    expect([afterEnd.status, afterEnd.body.error.code]).toEqual([409, 'issue_ended']);

    await until(server, issue.id, (w) => w.state === 'recycled', 'recycled');
    await server.api.post(`/api/issues/${issue.id}/reopen`);
    await until(server, issue.id, (w) => w.state === 'active', 'rebuilt');
    const creates = dispatcher.commandsNamed('worktree.create').length;
    await dispatcher.close();
    const offline = await server.api.post(`/api/issues/${issue.id}/worktree/rebuild`);
    expect([offline.status, offline.body.error.code]).toEqual([503, 'dispatcher_offline']);
    expect(dispatcher.commandsNamed('worktree.create')).toHaveLength(creates);
  });
});
