import { eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { issueQueue, issues, issueRuns, sessions } from '../src/db/schema.ts';
import { appliedReport } from './support/applied-report.ts';
import { givenTexts, issueService, startedBy, startsWhenOnDevice } from './support/engine.ts';
import { loadFixture } from './support/fixtures.ts';
import { getIssue } from './support/harness.ts';
import { activityKinds, bench, create, holderOf, holding, planned, PROJECT_PATH, SELECTION, started, stopsSessions, turnEnds, verdict, type Bench } from './support/queue.ts';

// The queue for the main branch (kb/plans/2026-11-09-auto-queue.md「排队与准入」): an issue that would
// change code where others hold the place waits (status waiting) until they let go, then starts on its own.

const OTHER_PATH = '/Users/me/Code/demo-other';
const issueOf = (b: Bench, id: string) => getIssue(b.server, id);
const statusOf = async (b: Bench, id: string) => (await issueOf(b, id)).run.status;
const startsAt = (b: Bench, cwd = PROJECT_PATH) => b.dispatcher.commandsNamed('session.start').filter((c) => c.payload.cwd === cwd).length;

/** A holder and a planned issue queued behind it. */
async function queuedPlan() {
  const b = await bench();
  const holder = await holding(b);
  const { issue, path } = await planned(b);
  const queued = await b.server.api.post(`${path}/execute`, { queue: true });
  expect(queued.status).toBe(200);
  return { ...b, holder, issue, path, queued };
}

describe('入队', () => {
  it('执行 plan 带 queue：排队等，plan 仍待审阅，规划会话不停，不发命令；再执行、新建会话、改成 worktree 都是 issue_queued；取消后回到运行中，plan 关注回来，再取消 not_queued', async () => {
    const b = await bench();
    const holder = await holding(b);
    const { issue, path } = await planned(b);
    const before = b.dispatcher.commands.length;
    const queued = await b.server.api.post(`${path}/execute`, { queue: true });
    expect(queued.body.startError).toBeNull();
    expect(queued.body.issue.run).toMatchObject({
      status: 'waiting', attention: null,
      queue: { kind: 'execute', deviceId: b.project.deviceId, cwd: PROJECT_PATH, version: 1, position: 1, auto: false, failure: null, blockers: [{ ...holderOf(holder), status: 'running', queued: false }] },
    });
    expect(queued.body.issue.run.session.id).toBe(issue.run.session.id);
    expect(b.dispatcher.commands).toHaveLength(before);
    expect((await b.server.api.get(path)).body.version.state).toBe('pending');
    expect((await activityKinds(b, issue.id)).find((a) => a.kind === 'queued')?.data).toEqual({ kind: 'execute', version: 1 });

    const { api } = b.server;
    expect((await api.post(`${path}/execute`, { queue: true })).body.error.code).toBe('issue_queued');
    expect((await api.post(`/api/issues/${issue.id}/sessions`, { goal: 'p', templateId: 'blank', name: 'n', prompt: 'p', ...SELECTION, interrupt: true })).body.error.code).toBe('issue_queued');
    expect((await api.post(`/api/issues/${issue.id}/worktree`, { acknowledgeDirty: true })).body.error.code).toBe('issue_queued');

    const cancelled = await api.delete(`/api/issues/${issue.id}/queue`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.issue.run).toMatchObject({ status: 'running', queue: null, attention: { reason: 'plan' } });
    expect((await activityKinds(b, issue.id)).find((a) => a.kind === 'dequeued')?.data).toEqual({ kind: 'execute', outcome: 'cancelled' });
    expect((await api.delete(`/api/issues/${issue.id}/queue`)).body.error.code).toBe('not_queued');
    expect((await api.get(path)).body.version.state).toBe('pending');
  });

  it('项目的 Issue 列表：占用者和排队的 Issue 各带自己的目录，两处目录各排各的', async () => {
    const b = await bench();
    const elsewhere = await holding(b, { title: '别处的持有者' });
    b.db.update(sessions).set({ cwd: OTHER_PATH }).where(eq(sessions.id, elsewhere.run.session.id)).run();
    const holder = await holding(b);
    const { issue, path } = await planned(b);
    await b.server.api.post(`${path}/execute`, { queue: true });
    const waiting = (await create(b, { title: '在别处排队' })).body.issue;
    b.db.insert(issueQueue).values({
      issueId: waiting.id, projectId: b.project.id, deviceId: b.project.deviceId, cwd: OTHER_PATH, kind: 'start',
      payload: { kind: 'start' }, userId: 'u', createdAt: b.server.clock.now().toISOString(),
    }).run();
    const list: any[] = (await b.server.api.get(`/api/projects/${b.project.id}/issues`)).body.issues;
    const view = (id: string) => list.find((each) => each.id === id);
    const place = (cwd: string) => ({ deviceId: b.project.deviceId, cwd });
    expect(view(elsewhere.id).run.mainHold).toMatchObject({ ...place(OTHER_PATH), queuedBehind: 1 });
    expect(view(holder.id).run.mainHold).toMatchObject({ ...place(PROJECT_PATH), queuedBehind: 1 });
    expect(view(issue.id).run.queue).toMatchObject({ ...place(PROJECT_PATH), position: 1, blockers: [{ id: holder.id }] });
    expect(view(waiting.id).run.queue).toMatchObject({ ...place(OTHER_PATH), position: 1, blockers: [{ id: elsewhere.id }] });
  });

  it('没被挡住时 queue 不起作用；queue 和 acknowledgeMainBusy 不能同时带', async () => {
    const b = await bench();
    const { path } = await planned(b);
    expect((await b.server.api.post(`${path}/execute`, { queue: true, acknowledgeMainBusy: true })).status).toBe(400);
    const executed = await startedBy(b.server, b.server.api.post(`${path}/execute`, { queue: true }));
    expect(executed.body.issue.run).toMatchObject({ status: 'running', queue: null });
    expect(executed.body.issue.run.session.source).toBe('execute');
  });

  it('直接启动被挡住时自动排队，进 In Progress；拖动也一样', async () => {
    const b = await bench();
    const holder = await holding(b);
    const created = await create(b, { title: 'C', start: true });
    expect(created.status).toBe(201);
    expect(created.body.startError).toBeNull();
    expect(created.body.issue.run).toMatchObject({ status: 'waiting', session: null, queue: { kind: 'start', position: 1, blockers: [{ ...holderOf(holder), queued: false }] } });
    const categories = (await b.server.api.get(`/api/projects/${b.project.id}/categories`)).body.categories;
    expect(categories.find((c: any) => c.id === created.body.issue.board.categoryId).type).toBe('in_progress');

    const draft = (await create(b, { title: 'D' })).body.issue;
    const inProgress = categories.find((c: any) => c.type === 'in_progress');
    const moved = await b.server.api.post(`/api/issues/${draft.id}/move`, { categoryId: inProgress.id, position: 0 });
    expect(moved.status).toBe(200);
    expect(await statusOf(b, draft.id)).toBe('waiting');
    expect((await issueOf(b, draft.id)).run.queue).toMatchObject({ position: 2, blockers: [{ id: holder.id }, { id: created.body.issue.id, queued: true }] });
  });

  it('新建改代码的会话：不带 queue 是 409，带 queue 排队并记下原来的状态，取消后回到它；不改代码的会话直接开始；主会话在工作时不能排队，打断也不行', async () => {
    const b = await bench();
    await holding(b);
    const { issue } = await planned(b);
    const body = { name: '返工', goal: 'p', templateId: 'blank', prompt: 'p', ...SELECTION, interrupt: true, writesCode: true };
    const refused = await b.server.api.post(`/api/issues/${issue.id}/sessions`, body);
    expect(refused.body.error.code).toBe('main_branch_busy');
    const before = b.dispatcher.commands.length;
    const queued = await b.server.api.post(`/api/issues/${issue.id}/sessions`, { ...body, queue: true });
    expect(queued.body.issue.run).toMatchObject({ status: 'waiting', attention: null, queue: { kind: 'session', sessionName: '返工', position: 1 } });
    expect(b.dispatcher.commands.slice(before).map((command) => command.name)).toEqual(['repo.validate']);
    const row = b.db.select().from(issueQueue).where(eq(issueQueue.issueId, issue.id)).get()!;
    expect(row.payload).toMatchObject({ restore: { status: 'running', attention: { reason: 'plan' } } });
    const cancelled = await b.server.api.delete(`/api/issues/${issue.id}/queue`);
    expect(cancelled.body.issue.run).toMatchObject({ status: 'running', attention: { reason: 'plan' }, session: { id: issue.run.session.id } });

    const other = await planned(b, { title: '讨论' });
    const discussion = await startedBy(b.server, b.server.api.post(`/api/issues/${other.issue.id}/sessions`, { goal: 'p', templateId: 'blank', name: '讨论', prompt: 'p', ...SELECTION, interrupt: true }));
    expect(discussion.body.issue.run).toMatchObject({ status: 'running', queue: null });
    const busy = await b.server.api.post(`/api/issues/${other.issue.id}/sessions`, { ...body, queue: true });
    expect(busy.status).toBe(409);
    expect(busy.body.error).toMatchObject({ code: 'issue_busy', message: 'Agent 正在工作，等它停下或打断后再排队' });
  });

  it('自动接力的验证不查占用', async () => {
    const b = await bench();
    await holding(b);
    const design = (await startedBy(b.server, create(b, { title: '设计', initialKind: 'design', start: true, verificationMode: 'auto', extraRequirements: '页面能打开' }))).body.issue;
    await turnEnds(b.dispatcher, design.run.session.id);
    const { report } = appliedReport(b.server, design.run.session.id, { development: 'done', verification: 'none', conclusion: '做完了' });
    await startedBy(b.server, issueService(b.server).startFollowUp(design.run.session.id, 'verification', report.id));
    expect((await issueOf(b, design.id)).run.session).toMatchObject({ source: 'verification', writesCode: true });
  });
});

describe('准入', () => {
  it('持有者的验证通过时放开，队首开始', async () => {
    const { holder, issue, ...b } = await queuedPlan();
    await turnEnds(b.dispatcher, holder.run.session.id);
    verdict(b as Bench, holder.run.session.id, PROJECT_PATH, 'pass');
    await expect.poll(() => statusOf(b as Bench, issue.id)).toBe('running');
    expect(await statusOf(b as Bench, holder.id)).toBe('pending_acceptance');
  });

  it('持有者完成后，队首自动开始，在项目目录执行，和直接执行一样；先来先到，跨 kind；排在后面的看到新的挡路者', async () => {
    const { holder, issue, ...b } = await queuedPlan();
    const c = (await create(b as Bench, { title: 'C', start: true })).body.issue;
    expect(c.run.queue).toMatchObject({ position: 2, blockers: [{ id: holder.id, queued: false }, { id: issue.id, queued: true }] });
    await turnEnds(b.dispatcher, holder.run.session.id);
    expect((await b.server.api.post(`/api/issues/${holder.id}/accept`, {})).status).toBe(200);
    await expect.poll(() => statusOf(b as Bench, issue.id)).toBe('running');
    const after = await issueOf(b as Bench, issue.id);
    expect(after.run).toMatchObject({ queue: null, session: { source: 'execute', writesCode: true } });
    expect(b.dispatcher.commandsNamed('session.start').at(-1)!.payload).toMatchObject({ sessionId: after.run.session.id, cwd: PROJECT_PATH });
    expect((await activityKinds(b as Bench, issue.id)).find((a) => a.kind === 'dequeued')?.data).toEqual({ kind: 'execute', outcome: 'started' });
    expect(after.run.mainHold).not.toBeNull();
    await expect.poll(async () => (await issueOf(b as Bench, c.id)).run.queue?.blockers).toEqual([{ ...holderOf(issue), status: 'running', queued: false }]);
    expect((await issueOf(b as Bench, c.id)).run).toMatchObject({ status: 'waiting', queue: { position: 1 } });
    expect(b.pushes.some((e) => e.type === 'issue.updated' && e.issue.id === c.id && e.issue.run.queue?.blockers[0]?.id === issue.id)).toBe(true);
    const execution = (await issueOf(b as Bench, issue.id)).run.session;
    await started(b.dispatcher, execution.id);
    await turnEnds(b.dispatcher, execution.id);
    await b.server.api.post(`/api/issues/${issue.id}/accept`, {});
    await expect.poll(() => statusOf(b as Bench, c.id)).toBe('running');
    expect((await issueOf(b as Bench, c.id)).run.session).toMatchObject({ source: 'start', writesCode: true });
  });

  it('设备离线时等着，回来后准入', async () => {
    const { holder, issue, ...b } = await queuedPlan();
    await turnEnds(b.dispatcher, holder.run.session.id);
    await b.dispatcher.close();
    b.db.update(issueRuns).set({ mainReleasedAt: b.server.clock.now().toISOString() }).where(eq(issueRuns.issueId, holder.id)).run();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await statusOf(b as Bench, issue.id)).toBe('waiting');
    const dispatcher = await b.server.connectDispatcher();
    stopsSessions(dispatcher);
    await expect.poll(() => statusOf(b as Bench, issue.id)).toBe('running');
  });

  it('准入后启动失败，队列继续往前走', async () => {
    const { holder, issue, ...b } = await queuedPlan();
    const c = (await create(b as Bench, { title: 'C', start: true })).body.issue;
    b.dispatcher.on('session.start', (cmd) => ({ kind: 'result', name: cmd.name, ok: false, error: { code: 'spawn_failed', message: '起不来' } }));
    await turnEnds(b.dispatcher, holder.run.session.id);
    await b.server.api.post(`/api/issues/${holder.id}/accept`, {});
    await expect.poll(() => statusOf(b as Bench, issue.id)).toBe('error');
    await expect.poll(() => statusOf(b as Bench, c.id)).toBe('error');
  });

  it('准入时出错（不是暂时的）：标失败、恢复状态、置 queue_failed；直接启动的回到 error', async () => {
    const { holder, issue, path, ...b } = await queuedPlan();
    const c = (await create(b as Bench, { title: 'C', start: true })).body.issue;
    b.db.update(issues).set({ description: '   ' }).where(eq(issues.id, c.id)).run();
    // A version that is not there any more: admitting it cannot work, whenever it is tried.
    const row = b.db.select().from(issueQueue).where(eq(issueQueue.issueId, issue.id)).get()!;
    b.db.update(issueQueue).set({ payload: { ...row.payload, version: 99 } as typeof row.payload }).where(eq(issueQueue.issueId, issue.id)).run();
    await turnEnds(b.dispatcher, holder.run.session.id);
    await b.server.api.post(`/api/issues/${holder.id}/accept`, {});
    await expect.poll(() => statusOf(b as Bench, issue.id)).toBe('running');
    const after = await issueOf(b as Bench, issue.id);
    expect(after.run.attention.reason).toBe('queue_failed');
    // The failed entry still says where it was to run: 立即开始 and its failure name that device.
    expect(after.run.queue).toMatchObject({ kind: 'execute', deviceId: b.project.deviceId, position: null, failure: { code: expect.any(String), message: expect.any(String), at: expect.any(String) } });
    expect((await activityKinds(b as Bench, issue.id)).find((a) => a.kind === 'dequeued')?.data).toMatchObject({ outcome: 'failed' });
    await expect.poll(() => statusOf(b as Bench, c.id)).toBe('error');
    expect((await issueOf(b as Bench, c.id)).run).toMatchObject({ attention: { reason: 'queue_failed' }, queue: { kind: 'start', failure: { code: 'issue_not_startable' } } });
  });

});

describe('取消与立即开始', () => {
  it('从 To Do 入队时只由看板记住原列，取消直接启动的排队后回到草稿和 To Do；没有移动过的回到原来的类别', async () => {
    const b = await bench();
    await holding(b);
    const { id } = (await create(b)).body.issue;
    const todo = b.db.$client.prepare("SELECT id FROM categories WHERE type = 'todo'").get()!.id;
    await b.server.api.post(`/api/issues/${id}/move`, { categoryId: todo });
    await b.server.api.post(`/api/issues/${id}/start`, {});
    expect(b.db.select().from(issueQueue).where(eq(issueQueue.issueId, id)).get()!.payload).toEqual({ kind: 'start' });
    const cancelled = await b.server.api.delete(`/api/issues/${id}/queue`);
    expect(cancelled.body.issue).toMatchObject({ board: { categoryId: todo }, run: { status: 'draft', queue: null } });

    const draft = (await create(b, { title: 'C' })).body.issue;
    await b.server.api.post(`/api/issues/${draft.id}/start`, {});
    expect(await statusOf(b, draft.id)).toBe('waiting');
    const back = await b.server.api.delete(`/api/issues/${draft.id}/queue`);
    expect(back.body.issue).toMatchObject({ board: { categoryId: draft.board.categoryId }, run: { status: 'draft', queue: null } });
  });

  it('取消新建会话的排队：回报引起的关注连同那份回报一起恢复', async () => {
    const b = await bench();
    await holding(b);
    const design = (await startedBy(b.server, create(b, { title: '设计', initialKind: 'design', start: true }))).body.issue;
    await turnEnds(b.dispatcher, design.run.session.id);
    const { report } = appliedReport(b.server, design.run.session.id, { development: 'none', verification: 'none', conclusion: '出了两版' });
    expect((await issueOf(b, design.id)).run.attention).toMatchObject({ reason: 'turn_end', reportId: report.id });
    await b.server.api.post(`/api/issues/${design.id}/sessions`, { goal: 'p', templateId: 'blank', name: '返工', prompt: 'p', ...SELECTION, interrupt: true, writesCode: true, queue: true });
    expect(b.db.select().from(issueQueue).where(eq(issueQueue.issueId, design.id)).get()!.payload).toMatchObject({ restore: { attention: { reason: 'turn_end', reportId: report.id } } });
    const cancelled = await b.server.api.delete(`/api/issues/${design.id}/queue`);
    expect(cancelled.body.issue.run).toMatchObject({ status: 'running', attention: { reason: 'turn_end', reportId: report.id } });
  });

  it('立即开始：和持有者一起写这个目录', async () => {
    const { holder, issue, ...b } = await queuedPlan();
    const now = await startedBy(b.server, b.server.api.post(`/api/issues/${issue.id}/queue/now`, {}));
    expect(now.status).toBe(200);
    expect(now.body.issue.run).toMatchObject({ status: 'running', queue: null, session: { source: 'execute' } });
    expect((await activityKinds(b as Bench, issue.id)).find((a) => a.kind === 'dequeued')?.data).toEqual({ kind: 'execute', outcome: 'started', bypass: true });
    expect((await issueOf(b as Bench, holder.id)).run.mainHold).not.toBeNull();
  });
});

describe('waiting 的规则', () => {
  it('离开 waiting 就丢掉排队：取消 Issue、发消息、发回批注、规划会话中断后带着消息恢复、规划会话出错', async () => {
    const b = await bench();
    await holding(b);
    for (const how of ['cancel', 'message', 'revise', 'resume', 'fail'] as const) {
      const { issue, path } = await planned(b);
      expect((await b.server.api.post(`${path}/execute`, { queue: true })).body.issue.run.status, how).toBe('waiting');
      const sessionId = issue.run.session.id;
      const said = async (name: 'event.session.ended.lost' | 'event.session.ended.failed') =>
        b.dispatcher.waitForAck(sessionId, b.dispatcher.emit(name, { sessionId }).seq);

      if (how === 'cancel') expect((await b.server.api.post(`/api/issues/${issue.id}/cancel`, { interrupt: true })).status).toBe(200);
      if (how === 'message') expect((await b.server.api.post(`/api/sessions/${sessionId}/messages`, { text: '先别执行' })).status).toBe(201);
      if (how === 'revise') await b.server.api.post(`${path}/revise`, { comment: '改一下', annotations: [] });
      if (how === 'resume') {
        await started(b.dispatcher, sessionId);
        await said('event.session.ended.lost');
        const resumed = await startedBy(b.server, b.server.api.post(`/api/sessions/${sessionId}/resume`, { text: '先别执行，再想想' }));
        expect(resumed.status).toBe(200);
      }
      if (how === 'fail') await said('event.session.ended.failed');
      // The device takes the message before it reaches the Agent (unknown-delivery-no-toast): it leaves on delivery.
      await expect.poll(() => statusOf(b, issue.id)).toBe(how === 'cancel' ? 'cancelled' : how === 'fail' ? 'error' : 'running');
      expect((await issueOf(b, issue.id)).run.queue, how).toBeNull();
      expect(b.db.select().from(issueQueue).where(eq(issueQueue.issueId, issue.id)).get(), how).toBeUndefined();
      expect((await activityKinds(b, issue.id)).find((a) => a.kind === 'dequeued')?.data.outcome, how).toBe('dropped');
    }
  });

  it('规划会话恢复（session.started）不打断排队；持有者放开（release）后照样准入', async () => {
    const { holder, issue, ...b } = await queuedPlan();
    await started(b.dispatcher, issue.run.session.id);
    expect(await statusOf(b as Bench, issue.id)).toBe('waiting');
    await turnEnds(b.dispatcher, holder.run.session.id);
    expect((await b.server.api.post(`/api/issues/${holder.id}/main-branch/release`, {})).status).toBe(200);
    await expect.poll(() => statusOf(b as Bench, issue.id)).toBe('running');
    expect(await statusOf(b as Bench, holder.id)).toBe('running');
  });

});

describe('合并的排队', () => {
  async function toMerge(b: Bench, input: Record<string, unknown> = {}) {
    const w = (await startedBy(b.server, create(b, { title: 'W', workspace: 'worktree', start: true, ...input }))).body.issue;
    await turnEnds(b.dispatcher, w.run.session.id);
    return w;
  }
  function gitSays(b: Bench) {
    const status = loadFixture<{ payload: Record<string, unknown> }>('result.worktree.status.ok').payload;
    b.dispatcher.on('worktree.status', (c) => ({ kind: 'result', name: c.name, ok: true, payload: { ...status, ahead: 1, integrated: false } }));
  }

  it('合并被挡住：不带 queue 是 409，带 queue 排队，持有者完成后开始合并；带着用户改过的合并提示词的，轮到时原样发出，条目标着改过', async () => {
    const b = await bench();
    gitSays(b);
    const holder = await holding(b);
    const w = await toMerge(b);
    const prompt = '  这次只跑单元测试。\n';
    expect((await b.server.api.post(`/api/issues/${w.id}/accept`, {})).body.issue.run.status).toBe('pending_merge');
    expect((await b.server.api.post(`/api/issues/${w.id}/merge`, SELECTION)).body.error.code).toBe('main_branch_busy');
    const queued = await b.server.api.post(`/api/issues/${w.id}/merge`, { ...SELECTION, queue: true, prompt });
    expect(queued.body.issue.run).toMatchObject({ status: 'waiting', toMergeAt: expect.any(String), attention: null, queue: { kind: 'merge', auto: false } });
    expect(b.db.select().from(issueQueue).where(eq(issueQueue.issueId, w.id)).get()?.payload).toMatchObject({ kind: 'merge', prompt });
    await turnEnds(b.dispatcher, holder.run.session.id);
    await b.server.api.post(`/api/issues/${holder.id}/accept`, {});
    await expect.poll(async () => (await issueOf(b, w.id)).run.session?.source).toBe('merge');
    expect(await statusOf(b, w.id)).toBe('running');
    const merging = (await issueOf(b, w.id)).run.session;
    await startsWhenOnDevice(b.server, b.dispatcher, merging.id);
    await expect.poll(() => givenTexts(b.dispatcher, merging.id)[0]).toBe(prompt);
    const first = (await b.server.api.get(`/api/sessions/${merging.id}/items`)).body.items.find(
      (item: any) => item.kind === 'user_message',
    );
    expect(first).toMatchObject({ kind: 'user_message', text: prompt, origin: 'merge', edited: true });
  });

  it('自动合并：进入 To Merge 就排队，空着马上开始，一次一个', async () => {
    const b = await bench();
    gitSays(b);
    const auto = { autoMerge: true, mergeAgent: 'claude', mergeModel: 'claude-opus-5-5', mergeEffort: 'high' };
    const w1 = await toMerge(b, auto);
    const w2 = await toMerge(b, auto);
    const first = await b.server.api.post(`/api/issues/${w1.id}/accept`, {});
    expect(first.body.issue.run).toMatchObject({ toMergeAt: expect.any(String) });
    await expect.poll(async () => (await issueOf(b, w1.id)).run.session?.source).toBe('merge');
    const merge1 = (await issueOf(b, w1.id)).run.session;
    await started(b.dispatcher, merge1.id);
    const second = await b.server.api.post(`/api/issues/${w2.id}/accept`, {});
    expect(second.body.issue.run).toMatchObject({ status: 'waiting', attention: null, queue: { kind: 'merge', auto: true, blockers: [{ id: w1.id }] } });
    expect((await activityKinds(b, w2.id)).find((a) => a.kind === 'queued')?.data).toEqual({ kind: 'merge', auto: true });
    await turnEnds(b.dispatcher, merge1.id);
    await b.server.api.post(`/api/issues/${w1.id}/accept`, { acknowledgeUnmerged: true });
    await expect.poll(async () => (await issueOf(b, w2.id)).run.session?.source).toBe('merge');
  });

  it('autoMerge 创建和修改都能带，默认关', async () => {
    const b = await bench();
    const draft = (await create(b)).body.issue;
    expect(draft.run.autoMerge).toBe(false);
    const patched = await b.server.api.patchCurrentIssue(`/api/issues/${draft.id}`, { autoMerge: true });
    expect(patched.body.issue.run.autoMerge).toBe(true);
    const started = await holding(b);
    expect((await b.server.api.patchCurrentIssue(`/api/issues/${started.id}`, { autoMerge: true })).body.issue.run.autoMerge).toBe(true);
    expect((await activityKinds(b, started.id)).some((a) => a.kind === 'edited')).toBe(false);
  });
});

it('Server 重启后，恢复之后准入排着的 Issue', async () => {
  const { holder, issue, ...b } = await queuedPlan();
  b.db.update(issueRuns).set({ mainReleasedAt: b.server.clock.now().toISOString() }).where(eq(issueRuns.issueId, holder.id)).run();
  b.db.update(sessions).set({ turnActive: false }).where(eq(sessions.id, holder.run.session.id)).run();
  b.server.runtime.issueSessions.recoverAfterRestart();
  await expect.poll(() => statusOf(b as Bench, issue.id)).toBe('running');
});
