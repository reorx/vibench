import {
  crdArtifacts,
  crdAssignments,
  crdBatches,
  crdEntries,
  crdFlags,
  crdNotices,
  crdQuestions,
  crdReviews,
  crdRouterSessions,
  crdTasks,
  crdWorkers,
  crdWorkerSessions,
} from '@vibench/coordinator';
import { HOST_CLOCKS } from '../../../packages/coordinator/src/clocks/index.ts';
import { asReplicaSessions, asReplicaSync } from '@vibench/sessions';
import { expect, it, onTestFinished, vi } from '@vibench/test-kit';
import { and, eq } from 'drizzle-orm';
import { startMeter } from '../src/cli/perf-bench.ts';
import type { Config } from '../src/config.ts';
import type { Db } from '../src/db/client.ts';
import { devices, projects } from '../src/db/schema.ts';
import { at, seedCoordinator } from './support/deck-link.ts';
import { startTestServer } from './support/harness.ts';

// 读一个 Coordinator、跑一轮时钟要几条查询，和它有多少 Worker、任务、条目无关（kb/plans/2026-12-22-server-speed.md「丙」「丁」）。

function seedSession(db: Db, id: string, running: boolean, inTurn = false) {
  const base = { owner: 'coordinator' as const, deviceId: 'mac', cwd: '/repo', agent: 'claude' as const, launch: {} };
  db.insert(asReplicaSessions)
    .values({
      ...base,
      id,
      observeGit: false,
      status: running ? 'running' : 'ended',
      busySince: running ? at : null,
      turnActive: inTurn,
      turnStartedAt: inTurn ? at : null,
      backgroundTasks: running && !inTurn ? 1 : 0,
      backgroundTaskDetails: running && !inTurn ? [{ taskId: 'bg', description: 'pnpm dev', startedAt: at, timedOut: false }] : [],
      turnEndedAt: at,
      turnCount: 1,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  db.insert(asReplicaSync).values({ sessionId: id, deviceId: 'mac', origin: 'device' }).run();
}

/** 还开着的 Worker 轮着是这几种：被接管、在跑后台任务、空闲、空闲而任务没完、和用户谈完停着、在回合里。 */
const ACTIVE = [
  { running: true, takenOver: true, task: 'done' },
  { running: true, takenOver: false, task: 'done' },
  { running: false, takenOver: false, task: 'done' },
  { running: false, takenOver: false, task: 'doing' },
  { running: false, takenOver: true, task: 'done' },
  { running: true, inTurn: true, takenOver: false, task: 'done' },
] as const;

/** 每个 Worker 收过一条话、交过一回，交回认可了它的任务。 */
function seedWorkers(db: Db, id: string, { archived, active: open }: { archived: number; active: number }) {
  seedCoordinator(db, 'p', id);
  const none = { coordinatorId: id, at, links: [] };
  db.insert(crdRouterSessions)
    .values({ coordinatorId: id, n: 1, sessionId: `${id}-router`, mode: 'isolated', startedAt: at })
    .run();
  seedSession(db, `${id}-router`, false);
  db.insert(crdEntries)
    .values({ ...none, seq: 1, kind: 'user.message', from: 'user', content: { text: '开始' } })
    .run();
  for (let n = 1; n <= archived + open; n++) {
    const active = n > archived;
    const kind: { running: boolean; inTurn?: boolean; takenOver: boolean; task: 'done' | 'doing' } = active
      ? ACTIVE[(n - archived - 1) % ACTIVE.length]!
      : { running: false, takenOver: false, task: 'done' };
    const { running, takenOver, task } = kind;
    const name = `w${n}`;
    const sessionId = `${id}-${name}`;
    const [call, reply] = [n * 2, n * 2 + 1];
    seedSession(db, sessionId, running, kind.inTurn);
    db.insert(crdWorkers)
      .values({
        coordinatorId: id,
        name,
        cwd: '/repo',
        agent: 'claude',
        canWriteTasks: true,
        status: active ? 'active' : 'archived',
        takenOverAt: takenOver ? at : null,
        createdAt: at,
      })
      .run();
    db.insert(crdWorkerSessions)
      .values({ coordinatorId: id, name, sessionId, n: 1, startedAt: at, endedAt: active ? null : at, turnsSeen: 1 })
      .run();
    db.insert(crdBatches)
      .values({ coordinatorId: id, n, state: 'done', throughEntry: call, text: '', createdAt: at })
      .run();
    db.insert(crdEntries)
      .values([
        {
          ...none,
          seq: call,
          kind: 'router.call',
          from: 'router',
          sessionId: `${id}-router`,
          inputSession: sessionId,
          inputId: `in-${n}`,
          byBatch: n,
          content: { tool: 'message_worker', args: { message: `去做 ${n}` } },
        },
        {
          ...none,
          seq: reply,
          kind: 'worker.turn_end',
          from: name,
          sessionId,
          turn: 1,
          inBatch: n,
          filesCheckedAt: at,
          content: { reply: '做完了', artifacts: [{ id: `A${n}-1` }] },
        },
      ])
      .run();
    db.insert(crdTasks)
      .values({
        ...{ coordinatorId: id, n, title: `任务 ${n}`, content: '', dependsOn: [], status: task },
        ...{
          statusSince: at,
          createdBy: 'router',
          createdEntry: call,
          approvalEntry: reply,
          createdAt: at,
          updatedAt: at,
        },
      })
      .run();
    db.insert(crdAssignments).values({ coordinatorId: id, task: n, worker: name, entry: call, at }).run();
  }
}

/** 每个 Worker 的回合交过一个文件，请用户审阅过；`waiting` 说哪些还在等，其余的用户给过 LGTM，任务由那条消息认可。 */
function seedReviews(db: Db, id: string, workers: number, waiting: (n: number) => boolean) {
  const none = { coordinatorId: id, at };
  const first = 2 * workers + 2;
  for (let n = 1; n <= workers; n++) {
    const [ask, said, done] = [first + n * 3, first + n * 3 + 1, first + n * 3 + 2];
    const file = `A${n}-1`;
    const lgtm = { text: '', review: [{ artifact: file, verdict: 'lgtm' }] };
    db.insert(crdArtifacts)
      .values({
        ...{ coordinatorId: id, n, version: 1, worker: `w${n}`, sessionId: `${id}-w${n}`, turn: 1, entry: n * 2 + 1 },
        ...{ title: `文件 ${n}`, path: `/repo/${n}.md`, name: `${n}.md`, mime: 'text/markdown', size: 1 },
        ...{ sha256: '', fileId: `f${n}`, createdAt: at },
      })
      .run();
    db.insert(crdEntries)
      .values([
        {
          ...{ ...none, seq: ask, kind: 'router.call', from: 'router', byBatch: n, links: [file] },
          content: { tool: 'request_review', args: { artifacts: [file] } },
        },
        ...(waiting(n)
          ? []
          : [
              { ...none, seq: said, kind: 'user.message' as const, from: 'user', links: [file], content: lgtm },
              {
                ...{ ...none, seq: done, kind: 'router.call' as const, from: 'router', byBatch: n, links: [`T${n}`] },
                content: { tool: 'set_task_status', args: { id: `T${n}`, status: 'done', approval: `E:${said}` } },
              },
            ]),
      ])
      .run();
    const state = waiting(n) ? ('waiting' as const) : ('lgtm' as const);
    const stateEntry = waiting(n) ? ask : said;
    db.insert(crdReviews).values({ coordinatorId: id, n, state, version: 1, requestEntry: ask, stateEntry }).run();
    if (!waiting(n))
      db.update(crdTasks)
        .set({ approvalEntry: said })
        .where(and(eq(crdTasks.coordinatorId, id), eq(crdTasks.n, n)))
        .run();
  }
}

async function measuredServer(coordinatorLimits?: Config['coordinatorLimits'], keepReads = false) {
  const { db, coordinator, gateway, agentSessions } = (
    await startTestServer({ coordinatorLimits }, undefined, { keepReads, checkKept: false })
  ).runtime;
  db.insert(devices).values({ id: 'mac', name: 'Mac', version: '1', os: 'macos', arch: 'arm64', createdAt: at }).run();
  db.insert(projects).values({ id: 'p', name: 'p', deviceId: 'mac', path: '/repo', createdAt: at }).run();
  const meter = startMeter();
  onTestFinished(() => meter.stop());
  const queries = (read: () => unknown) => {
    meter.take();
    read();
    return meter.take().reduce((sum, line) => sum + line.runs, 0);
  };
  const connect = () => {
    vi.spyOn(gateway, 'isOnline').mockReturnValue(true);
    agentSessions.sessions.onFrame('mac', { kind: 'sessions.synced', missing: [] });
  };
  return { db, coordinator, queries, connect };
}

it('没有新内容时再刷新只用二十条以内的查询', async () => {
  const { db, coordinator, queries } = await measuredServer(undefined, true);
  seedWorkers(db, 'warm', { archived: 50, active: 6 });
  coordinator.overview('warm', 'user');
  expect(queries(() => coordinator.overview('warm', 'user'))).toBeLessThanOrEqual(20);
});

it('详情、列表、推送摘要和 Thread 一页的查询数，不随已归档的 Worker 增加', async () => {
  const { db, coordinator, queries } = await measuredServer();
  const measure = (id: string) => ({
    detail: queries(() => coordinator.detail(id, 'user')),
    updated: queries(() => coordinator.updated(id)),
    thread: queries(() => coordinator.thread(id, {})),
    list: queries(() => coordinator.list('user')),
  });

  seedWorkers(db, 'few', { archived: 5, active: 2 });
  const few = measure('few');
  seedWorkers(db, 'many', { archived: 50, active: 2 });
  const many = measure('many');

  // 数据真的读出来了，不是空的一样多。
  const detail = coordinator.detail('many', 'user');
  expect(detail.workers).toHaveLength(52);
  expect(detail.workerStates.map((worker) => worker.lastMessage?.text)).toContain('去做 52');
  expect(detail.tasks.map((task) => task.evidence)).toContainEqual(['A52-1']);
  expect(detail.summary).toMatchObject({ activeWorkerCount: 2, workingWorkerCount: 2 });
  expect(coordinator.thread('many', {}).entries).toHaveLength(50);
  expect(coordinator.list('user').coordinators).toHaveLength(2);
  expect(many).toEqual(few);
});

it('文件等用户审阅、用户给过 LGTM 时，详情、列表和推送摘要的查询数也不随文件和 Worker 增加', async () => {
  const { db, coordinator, queries } = await measuredServer();
  const seed = (id: string, archived: number) => {
    seedWorkers(db, id, { archived, active: 6 });
    seedReviews(db, id, archived + 6, (n) => n % 2 === 0);
    return {
      detail: queries(() => coordinator.detail(id, 'user')),
      updated: queries(() => coordinator.updated(id)),
      list: queries(() => coordinator.list('user')),
    };
  };
  const few = seed('few', 4);
  const many = seed('many', 50);

  const detail = coordinator.detail('many', 'user');
  expect(detail.reviews).toHaveLength(56);
  const waitingFor = detail.workerStates.map(({ state }) =>
    state?.state === 'waiting_user' ? state.waitingFor : null,
  );
  expect(waitingFor).toContain('review');
  expect(detail.tasks.map((task) => task.evidence)).toContainEqual(['A55-1']);
  expect(many).toEqual(few);
});

/** 该提醒的都在前一轮记过，这一轮没有要写的：没人操作时每 5 秒就是这样一轮。 */
async function idleRound(workers: { archived: number; active: number }, reviews = false) {
  const { db, coordinator, queries, connect } = await measuredServer();
  seedWorkers(db, 'one', workers);
  coordinator.coordinators.setAutopilotDay(
    [{ from: '00:00', rest: null }],
    coordinator.coordinators.autopilotSettings().day,
  );
  if (reviews) seedReviews(db, 'one', workers.archived + workers.active, (n) => n % 2 === 0);
  // 设备连着、会话都补齐了，时钟才下结论。
  connect();
  const later = (seconds: number) => new Date(Date.parse(at) + 3 * 3_600_000 + seconds * 1_000);
  coordinator.coordinators.tick(later(0));
  const events = () =>
    coordinator.coordinators.thread('one', { limit: 1_000 }).flatMap(({ content }) => content.event ?? []);
  const recorded = events();
  const count = queries(() => coordinator.coordinators.tick(later(10)));
  expect(events()).toEqual(recorded);
  const reminded = db.select().from(crdNotices).where(eq(crdNotices.event, 'question_reminder')).all().length;
  return { count, recorded: new Set(recorded), reminded };
}

it('一轮时钟的查询数，不随在用的和已归档的 Worker 增加', async () => {
  const few = await idleRound({ archived: 5, active: 6 });
  const archived = await idleRound({ archived: 50, active: 6 });
  const active = await idleRound({ archived: 5, active: 18 });
  // 停滞、等后台任务、空闲、谈话和没人做的 Task 都记过，几种 Worker 都走到了。
  expect(few.recorded).toEqual(
    new Set(['worker_stalled', 'worker_wait_check', 'worker_idle', 'conversation_idle', 'task_check']),
  );
  expect({ archived: archived.count, active: active.count }).toEqual({ archived: few.count, active: few.count });
});

/**
 * Task 检查读得最多的一轮：提过一次，又过了 25 分钟，还没到第二次。期间有没有人看过这些 Task，要把关掉的 Flag、
 * 答过的 Question 都查一遍才知道。别的时钟都推到很远。
 */
async function checkedRound(workers: { archived: number; active: number }, settled: number) {
  const far = 1_000 * 3_600_000;
  const { db, coordinator, queries, connect } = await measuredServer({
    ...{ stallSilentMs: far, stallTurnMs: far, waitCheckMs: far, idleRemindMs: far, conversationIdleMs: far },
    ...{ quietMs: far, questionRemindMs: far },
  });
  seedWorkers(db, 'one', workers);
  const later = (minutes: number) => new Date(Date.parse(at) + minutes * 60_000);
  for (let n = 1; n <= settled; n++) {
    const since = later(10 + (n % 20)).toISOString();
    db.insert(crdFlags)
      .values({
        ...{ coordinatorId: 'one', n, title: `${n}`, impact: '', blocking: false, status: 'closed', links: [`T${n}`] },
        ...{ statusSince: since, createdEntry: 1, createdAt: at, updatedAt: since },
      })
      .run();
    db.insert(crdQuestions)
      .values({
        ...{ coordinatorId: 'one', n, question: `${n}`, impact: '', options: [], recommend: '', askedEntry: 1 },
        ...{ links: [`E:${n * 2 + 1}`], status: 'cancelled', statusSince: since, createdAt: at, updatedAt: since },
      })
      .run();
  }
  connect();
  const checks = () =>
    coordinator.coordinators
      .thread('one', { limit: 1_000 })
      .flatMap(({ content }) => (content.event === 'task_check' ? [content] : []));
  coordinator.coordinators.tick(later(180));
  expect(checks()).toHaveLength(1);
  const count = queries(() => coordinator.coordinators.tick(later(205)));
  expect(checks()).toHaveLength(1);
  return count;
}

it('没人做的 Task 提过之后，一轮时钟的查询数不随 Worker、Task、关掉的 Flag 和答过的 Question 增加', async () => {
  const few = await checkedRound({ archived: 5, active: 6 }, 5);
  const archived = await checkedRound({ archived: 50, active: 6 }, 40);
  const active = await checkedRound({ archived: 5, active: 18 }, 5);
  expect({ archived, active }).toEqual({ archived: few, active: few });
});

/** Flag 检查真的看一遍的那一轮：每个 Flag 关联一个 Task，双数的都做完了。别的时钟都推到很远。 */
async function flagRound(flags: number) {
  const far = 1_000 * 3_600_000;
  const { db, coordinator, queries, connect } = await measuredServer({
    ...{ stallSilentMs: far, stallTurnMs: far, waitCheckMs: far, idleRemindMs: far, conversationIdleMs: far },
    ...{ quietMs: far, questionRemindMs: far, taskCheckMs: far, flagCheckMs: 60_000 },
  });
  seedWorkers(db, 'one', { archived: flags, active: 1 });
  const links = (n: number) => [`T${n}`];
  for (let n = 1; n <= flags; n++) {
    if (n % 2 === 0)
      db.update(crdTasks)
        .set({ status: 'done' })
        .where(and(eq(crdTasks.coordinatorId, 'one'), eq(crdTasks.n, n)))
        .run();
    db.insert(crdFlags)
      .values({
        ...{ coordinatorId: 'one', n, title: `${n}`, impact: '', blocking: false, status: 'open', links: links(n) },
        ...{ statusSince: at, createdEntry: 1, createdAt: at, updatedAt: at },
      })
      .run();
  }
  connect();
  // 一整天里总有工作时段，不管测试跑在哪个时区。
  const checked = () =>
    coordinator.coordinators
      .thread('one', { limit: 1_000 })
      .flatMap(({ content }) => (content.event === 'flag_check' ? [content] : []));
  for (let hour = 1; hour <= 24; hour++) {
    // 整点过两分钟：时段刚开始时还没有攒够一分钟。
    const now = new Date(Date.parse(at) + hour * 3_600_000 + 120_000);
    const count = queries(() => coordinator.coordinators.tick(now));
    // 工作时段按这台机器的时间算：到了 9 点到 13 点、15 点到 23 点才看。
    const local = now.getHours();
    expect(checked()).toHaveLength((local >= 9 && local < 13) || (local >= 15 && local < 23) ? 1 : 0);
    if (checked().length) return { count, found: (checked()[0]!.flags as unknown[]).length };
  }
  throw new Error('一天里没有看过 Flag');
}

it('看一遍 Flag 的那一轮，查询数不随 Flag 和它们关联的 Task 增加', async () => {
  const few = await flagRound(4);
  const many = await flagRound(40);
  expect([few.found, many.found]).toEqual([4, 40]);
  expect(many.count).toBe(few.count);
});

/** 文件的检查又看一遍、没有新的要列的那一轮：每个文件用户都没打开过，前一次已经列过。别的时钟都推到很远。 */
async function fileRound(files: number) {
  const far = 1_000 * 3_600_000;
  const { db, coordinator, queries, connect } = await measuredServer({
    ...{ stallSilentMs: far, stallTurnMs: far, waitCheckMs: far, idleRemindMs: far, conversationIdleMs: far },
    ...{ quietMs: far, questionRemindMs: far, taskCheckMs: far, flagCheckMs: far, fileCheckMs: 60_000 },
  });
  seedWorkers(db, 'one', { archived: files, active: 1 });
  for (let n = 1; n <= files; n++)
    db.insert(crdArtifacts)
      .values({
        ...{ coordinatorId: 'one', n, version: 1, worker: `w${n}`, sessionId: `one-w${n}`, turn: 1, entry: n * 2 + 1 },
        ...{ title: `文件 ${n}`, path: `/repo/${n}.md`, name: `${n}.md`, mime: 'text/markdown', size: 1 },
        ...{ sha256: '', fileId: `f${n}`, forUser: '按钮的文字', createdAt: at },
      })
      .run();
  connect();
  const listed = () =>
    coordinator.coordinators
      .thread('one', { limit: 1_000 })
      .flatMap(({ content }) => (content.event === 'file_check' ? [content] : []));
  const looked = () => coordinator.coordinators.get('one')!.fileCheckedAt;
  for (let minute = 2; minute <= 24 * 60; minute += 2) {
    const before = looked();
    const count = queries(() => coordinator.coordinators.tick(new Date(Date.parse(at) + minute * 60_000)));
    // 第一次把它们都列出来，下一次还是看一遍，没有新的。
    if (before && looked() !== before) return { count, listed: listed().map(({ files }) => (files as unknown[]).length) };
  }
  throw new Error('一天里没有看过两次文件');
}

it('看一遍文件的那一轮，查询数不随用户没打开过的文件增加', async () => {
  const few = await fileRound(4);
  const many = await fileRound(40);
  expect([few.listed, many.listed]).toEqual([[4], [40]]);
  expect(many.count).toBe(few.count);
});

it('文件等用户审阅时，一轮时钟的查询数也不随文件和 Worker 增加', async () => {
  const few = await idleRound({ archived: 5, active: 6 }, true);
  const archived = await idleRound({ archived: 50, active: 6 }, true);
  const active = await idleRound({ archived: 5, active: 18 }, true);
  // 等着的文件提醒过用户，这一轮又读了一遍，没到再提醒的时候。
  expect(few.reminded).toBe(1);
  expect({ archived: archived.count, active: active.count }).toEqual({ archived: few.count, active: few.count });
});

it('一轮里合并提醒只查固定次数，不随 Coordinator 增加', async () => {
  const { db, coordinator, queries } = await measuredServer();
  const api = coordinator.coordinators;
  api.setAutopilotDay([{ from: '00:00', rest: null }], api.autopilotSettings().day);
  const clock = HOST_CLOCKS[0]!;
  const run = clock.run;
  const counts: number[] = [];
  const probe = vi.spyOn(clock, 'run').mockImplementation((...args) => {
    counts.push(queries(() => run(...args)));
  });
  onTestFinished(() => {
    probe.mockRestore();
  });
  for (let n = 1; n <= 12; n++) {
    const id = 'crd_' + n;
    seedCoordinator(db, 'p', id);
    db.insert(crdQuestions)
      .values({
        coordinatorId: id,
        n: 1,
        question: 'Which?',
        impact: '',
        options: [],
        recommend: '',
        askedEntry: 1,
        links: [],
        status: 'open',
        statusSince: at,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    if (n === 1 || n === 12) api.tick(new Date(Date.parse(at) + n * 3_600_000));
  }
  expect(counts).toHaveLength(2);
  expect(counts[1]).toBe(counts[0]);
  expect(db.select().from(crdNotices).where(eq(crdNotices.event, 'question_reminder')).all()).toMatchObject([
    { payload: { count: 1 } },
    { payload: { count: 12 } },
  ]);
});
