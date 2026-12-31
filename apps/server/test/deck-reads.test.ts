import {
  crdCoordinators,
  crdEntries,
  crdFlags,
  crdQuestions,
  crdWorkers,
  crdWorkerSessions,
} from '@vibench/coordinator';
import type { DeckIssueGroup, DeckIssueRow } from '@vibench/http';
import { asCommands, asReplicaSessions, asReplicaSync } from '@vibench/sessions';
import { expect, it } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import { matchesIssue } from '../../web/src/lib/issue-numbers.ts';
import { tabOf } from '../../web/src/lib/workbench.ts';
import { type Db } from '../src/db/client.ts';
import { ATTENTION_REASONS, coordinatorIssues, issueRuns, issues, ISSUE_STATUSES } from '../src/db/schema.ts';
import {
  deckAttention,
  deckCoordinators,
  deckIssue,
  deckIssueEvents,
  deckIssues,
  deckProjects,
  deckStats,
} from '../src/domain/deck/reads.ts';
import { createDeckIssue, setDeckState, updateDeckIssue } from '../src/domain/deck/issue-writes.ts';
import { deckStartIssues, linkDeckIssues } from '../src/domain/deck/relations.ts';
import { recordRunActivity } from '../src/domain/issue-sessions/activities.ts';
import { setRunStatus, updateAttention } from '../src/domain/issue-sessions/runs.ts';
import { issueView } from '../src/domain/issue-views/issue.ts';
import { recordComment } from '../src/domain/issues/comments.ts';
import { stageUpload } from '../src/domain/issues/attachments.ts';
import { at, seedCoordinator } from './support/deck-link.ts';
import { createProject } from './support/harness.ts';
import { history } from './support/issue-state.ts';
import { bench, holding, create } from './support/queue.ts';

const day = 86400000;
const now = new Date(at);
const stamp = (ms: number) => new Date(+now + ms).toISOString();
const offsets = { firstSeq: 1, prefixEnd: 11, userTextStart: 11 };
function light(db: Db, projectId: string) {
  return createDeckIssue(db, { projectId, title: '标题', description: ' 原文\n' }, 'user', now).issue;
}

it('按旧版规则筛选后再统计并翻页，游标不能换词', async () => {
  const { db, project, server } = await bench();
  const other = await createProject(server, '/projects/other');
  for (const projectId of [project.id, other.id]) {
    for (const title of ['AB_É', 'ab%É', 'Ab12', '无关']) {
      for (const age of [null, 0, 2]) {
        const { id } = light(db, projectId);
        const close = age === null ? {} : { state: 'done' as const, endedAt: stamp(-age * day) };
        db.update(issues)
          .set({ title, ...close })
          .where(eq(issues.id, id))
          .run();
      }
    }
  }
  for (const projectId of [undefined, project.id]) {
    const groups = ['open', 'recent', 'closed'] as const;
    const all = groups.map((group) => deckIssues(db, { projectId, group }, now).rows);
    for (const q of ['1', ' #01 ', '12', ' Ab ', 'é', '%', '_', '  ', '无关', '未命中']) {
      const matches = all.map((rows) => rows.filter((row) => matchesIssue(row, q)));
      const counts = Object.fromEntries(groups.map((g, i) => [g, matches[i]!.length]));
      for (const [i, group] of groups.entries()) {
        const query = { group, projectId, q, limit: 2 };
        let page = deckIssues(db, query, now);
        expect(page.counts).toEqual(counts);
        const rows = [...page.rows];
        while (page.nextCursor) {
          const cursor = page.nextCursor;
          expect(() => deckIssues(db, { ...query, cursor, q: '另一个词' }, now)).toThrow(
            expect.objectContaining({ code: 'invalid_request' }),
          );
          page = deckIssues(db, { ...query, cursor }, now);
          rows.push(...page.rows);
          expect(rows.length).toBeLessThanOrEqual(matches[i]!.length);
        }
        expect(rows).toEqual(matches[i]!);
      }
    }
  }
});

function pages(db: Db, projectId: string | undefined, group: DeckIssueGroup) {
  const rows: DeckIssueRow[] = [];
  let cursor: string | undefined;
  do {
    const page = deckIssues(db, { projectId, group, limit: 3, cursor }, now);
    rows.push(...page.rows);
    expect(rows.length).toBeLessThanOrEqual(page.counts[group]);
    cursor = page.nextCursor ?? undefined;
    if (!cursor) expect(rows.length).toBe(page.counts[group]);
  } while (cursor);
  return rows;
}

it('固定种子跨项目多对多和生命周期，组互斥，同毫秒翻页无漏重，两向关系和格子、统计相符', async () => {
  const { db, project, server } = await bench();
  const projects: string[] = [project.id, (await createProject(server, '/projects/other')).id];
  const empty = (await createProject(server, '/projects/empty')).id;
  let seed = 20261213;
  const pick = (n: number) => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) >>> 12) % n;
  const model = projects.flatMap((projectId, p) =>
    Array.from({ length: 26 }, (_, i) => {
      const { id } = light(db, projectId);
      const state = (['open', 'open', 'done', 'dropped'] as const)[pick(4)]!;
      const endedAt = state === 'open' ? null : stamp(-pick(3) * day);
      const planned = !!pick(2);
      const createdAt = stamp(-(3 + pick(3)) * day);
      db.update(issues).set({ state, endedAt, planned, createdAt }).where(eq(issues.id, id)).run();
      return {
        id,
        state,
        endedAt,
        projectId,
        planned,
        createdAt,
        links: [0, 1, 2, 3].filter(() => pick(4) === 0 && i > 1).map((c) => 'c' + p + c),
      };
    }),
  );
  const links = new Map<string, string[]>();
  for (const [p, projectId] of projects.entries()) {
    for (let c = 0; c < 4; c++) {
      const id = seedCoordinator(db, projectId, 'c' + p + c).coordinatorId;
      const ids = model
        .filter((m) => m.links.includes(id))
        .map((m) => m.id)
        .reverse();
      links.set(id, ids);
      linkDeckIssues(db, id, deckStartIssues(db, projectId, ids), offsets, at);
    }
  }
  const ended = new Set<string>();
  for (const step of ['c00', 'c01', 'c10', 'c00', 'c11', 'c12']) {
    if (!ended.delete(step)) ended.add(step);
    db.update(crdCoordinators)
      .set(ended.has(step) ? { status: 'ended', endedAt: at } : { status: 'open', endedAt: null })
      .where(eq(crdCoordinators.id, step))
      .run();
    const projectId = [undefined, ...projects][pick(3)];
    const all = model.filter((m) => !projectId || m.projectId === projectId);
    const rank = (m: (typeof all)[number]) => (m.links.some((id) => !ended.has(id)) ? 0 : m.planned ? 1 : 2);
    const open = all
      .filter((m) => m.state === 'open')
      .sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    const closed = all
      .filter((m) => m.state !== 'open')
      .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!) || a.id.localeCompare(b.id));
    const recent = closed.filter((m) => m.endedAt === at);
    for (const group of ['open', 'closed', 'recent'] as const) {
      const rows = pages(db, projectId, group);
      const expected = { open, closed, recent }[group];
      expect(rows.map((r) => r.id)).toEqual(expected.map((m) => m.id));
      expect(rows.map((r) => r.openCoordinators.map((c) => c.id).sort())).toEqual(
        expected.map((m) => m.links.filter((id) => !ended.has(id))),
      );
    }
    const cs = deckCoordinators(db, { projectId }, now).rows;
    for (const c of cs) expect(c.issues.map((m) => m.id)).toEqual(links.get(c.id)!);
    const stats = deckStats(db, { projectId }, now);
    expect(stats.totals).toMatchObject({
      openIssueCount: open.length,
      openCoordinatorCount: cs.filter((c) => c.state === 'open').length,
      plannedCount: open.filter((m) => m.planned).length,
      doneThisWeekCount: closed.filter((m) => m.state === 'done' && m.endedAt! >= stats.weekStart).length,
    });
    if (projectId) expect(stats.rows).toEqual([]);
  }
  const tiles = deckProjects(db, now);
  const stats = deckStats(db, {}, now);
  expect(stats.totals).toMatchObject(tiles.totals);
  for (const {
    id,
    name,
    openIssueCount,
    openCoordinatorCount,
    waitingCount,
    issueWaitingCount,
    routerStopped,
  } of tiles.rows)
    expect(stats.rows).toContainEqual({
      projectId: id,
      projectName: name,
      openIssueCount,
      openCoordinatorCount,
      waitingCount,
      issueWaitingCount,
      routerStopped,
    });
  expect(stats.rows.find((r) => r.projectId === empty)).toMatchObject({
    openIssueCount: 0,
    openCoordinatorCount: 0,
    waitingCount: 0,
    issueWaitingCount: 0,
  });
  const cursor = deckIssues(db, { group: 'open', limit: 1 }, now).nextCursor!;
  for (const q of [
    { group: 'closed', cursor },
    { group: 'open', projectId: projects[0], cursor },
    { group: 'open', cursor: '%' },
    { group: 'open', limit: 201 },
  ] as const)
    expect(() => deckIssues(db, q, now)).toThrow(expect.objectContaining({ code: 'invalid_request' }));
});

it('24 小时和 7 天按毫秒排除下界，本周从主机当地周一零时起，只数这周已完成的', async () => {
  const { db, project } = await bench();
  const monday = new Date(2026, 11, 7);
  for (const [i, ms] of [-day, -day + 1, 0, 1, +monday - +now, +monday - +now - 1].entries()) {
    const { id } = light(db, project.id);
    db.update(issues)
      .set({ state: i === 2 ? 'dropped' : 'done', endedAt: stamp(ms) })
      .where(eq(issues.id, id))
      .run();
    seedCoordinator(db, project.id, 'c' + i);
    db.update(crdCoordinators)
      .set({ status: 'ended', endedAt: stamp(ms * 7) })
      .where(eq(crdCoordinators.id, 'c' + i))
      .run();
  }
  for (const group of ['open', 'recent', 'closed'] as const)
    expect(deckIssues(db, { group }, now)).toMatchObject({
      counts: { open: 0, recent: 2, closed: 6 },
      nextChangeAt: stamp(1),
    });
  const cs = deckCoordinators(db, {}, now);
  expect(cs.rows.map((r) => r.id)).toEqual(['c2', 'c1']);
  expect(cs.nextChangeAt).toBe(stamp(7));
  expect(deckStats(db, {}, now)).toMatchObject({
    weekStart: monday.toISOString(),
    nextChangeAt: new Date(2026, 11, 14).toISOString(),
    totals: { doneThisWeekCount: 3 },
  });
  expect(deckCoordinators(db, {}, new Date(+now + 8 * day)).rows).toEqual([]);
  expect(deckIssues(db, { group: 'recent' }, new Date(+now + 2 * day)).nextChangeAt).toBeNull();
});

it('仅分页 Issue 自身动态和评论，不混入同名纯执行活动；来源、依赖、附件和历史关联独立于页', async () => {
  const { db, project, server } = await bench();
  const other = (await createProject(server, '/projects/other')).id;
  const { id, updatedAt } = light(db, project.id);
  const dep = light(db, project.id);
  const upload = stageUpload(
    db,
    { ownerId: 'user', name: 'a', bytes: Buffer.from('a'), width: null, height: null },
    now,
  );
  updateDeckIssue(db, id, { expectedUpdatedAt: updatedAt, dependsOn: [dep.id], attachments: [upload.id] }, 'user', now);
  seedCoordinator(db, project.id, 'c');
  linkDeckIssues(db, 'c', deckStartIssues(db, project.id, [id]), offsets, at);
  db.update(crdCoordinators)
    .set({ status: 'ended', endedAt: stamp(-10 * day) })
    .run();
  for (const kind of ['cancelled', 'accepted'] as const) {
    recordRunActivity(db, { issueId: id, kind, data: {} }, at);
    recordComment(db, id, { author: { type: 'user' }, text: ' ' + kind + '\n' }, stamp(-1));
  }
  const foreign = light(db, other);
  db.insert(coordinatorIssues)
    .values({ ...offsets, coordinatorId: 'c', issueId: foreign.id, createdAt: at, position: 1 })
    .run();
  expect(deckIssue(db, foreign.id).issue.coordinators).toEqual([]);
  expect(deckCoordinators(db, {}, new Date(stamp(-9 * day))).rows[0]?.issues.map((i) => i.id)).toEqual([id]);
  const all = history(server, id).own;
  let before: number | undefined;
  const seen = [];
  do {
    const result = deckIssue(db, id, { limit: 2, before }, now);
    expect(result.issue).toMatchObject({
      description: ' 原文\n',
      creator: { type: 'user' },
      dependencies: [{ id: dep.id, state: 'open' }],
      attachments: [{ name: 'a' }],
      coordinators: [{ id: 'c', state: 'ended' }],
      execution: { status: 'draft', queue: null, session: null },
    });
    expect(result.issue).not.toHaveProperty('run');
    seen.unshift(...result.activities);
    before = result.nextBefore ?? undefined;
    expect(seen.length).toBeLessThanOrEqual(all.length);
  } while (before);
  expect(seen.map(({ position, id, data }) => ({ position, id, data }))).toEqual(
    all.map(({ position, id, data }) => ({ position, id, data })),
  );
  expect(db.select().from(issueRuns).all()).toEqual([]);
  for (const read of [deckAttention, deckCoordinators, deckIssueEvents, deckStats])
    expect(() => read(db, { projectId: 'missing' })).toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(() => deckIssues(db, { group: 'open', projectId: 'missing' })).toThrow(
    expect.objectContaining({ code: 'not_found' }),
  );
  expect(() => deckIssue(db, 'missing')).toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(() => deckIssue(db, id, { before: 0 })).toThrow(expect.objectContaining({ code: 'invalid_request' }));
});

it('同毫秒纯评论、Worker 通知都推进项目水位，入批不再推进，也不增加等待数', async () => {
  const { db, project, server } = await bench();
  const { id } = light(db, project.id);
  const other = (await createProject(server, '/projects/other')).id;
  const title = createDeckIssue(
    db,
    { projectId: other, title: '后建', description: '' },
    'user',
    new Date(stamp(1)),
  ).issue;
  recordComment(db, title.id, { author: { type: 'user' }, text: '先' }, stamp(1));
  const first = () => deckProjects(db, now).rows[0]!;
  expect(first().id).toBe(other);
  const revision = issueView(db, id).revision;
  recordComment(db, id, { author: { type: 'user' }, text: '甲' }, stamp(2));
  const own = () => deckProjects(db, now).rows.find((row) => row.id === project.id)!;
  const a = own();
  recordComment(db, id, { author: { type: 'user' }, text: '乙' }, stamp(2));
  expect(first().id).toBe(other);
  expect((await server.api.get('/api/deck/project-list')).body.projects[0].id).toBe(project.id);
  expect(own().watermark.commentPosition!).toBeGreaterThan(a.watermark.commentPosition!);
  expect(issueView(db, id).revision).toBe(revision);
  for (const c of ['z', 'a']) {
    seedCoordinator(db, project.id, c);
    db.insert(crdEntries)
      .values({
        coordinatorId: c,
        seq: 1,
        kind: 'worker.message',
        at: stamp(3),
        links: ['w'],
        from: 'w',
        to: 'router',
        expects: 'info',
        content: { text: '秘密' },
      })
      .run();
    expect(own().watermark.entryKey).toBe(c === 'z' ? 'z:1' : 'a:1,z:1');
  }
  expect(first().id).toBe(other);
  const b = own();
  db.update(crdEntries).set({ inBatch: 2 }).run();
  expect(own()).toEqual(b);
  expect(b.lastActivityAt).toBe(stamp(3));
  expect(b.waitingCount).toBe(0);
  expect(JSON.stringify(b)).not.toContain('秘密');
  db.update(crdCoordinators)
    .set({ reopenedAt: stamp(2) })
    .where(eq(crdCoordinators.id, 'z'))
    .run();
  expect(first().id).toBe(project.id);
  expect(deckCoordinators(db, {}, now).rows[0]).toMatchObject({ id: 'z', lastUserAt: stamp(2) });
});

it('所有关注原因对照 Web 轮到你，排除搁置、草稿和已结束执行，保留外部关后的关注', async () => {
  const { db, project } = await bench();
  for (const [i, reason] of [...ATTENTION_REASONS, ...ISSUE_STATUSES.map(() => 'plan' as const)].entries()) {
    const { id } = light(db, project.id);
    const status = ISSUE_STATUSES[i - ATTENTION_REASONS.length] ?? 'running';
    setRunStatus(db, id, { status, errorText: null }, at);
    updateAttention(db, id, {
      attentionReason: reason,
      attentionSince: stamp(-i),
      ...(i === ATTENTION_REASONS.length + 2 && { shelvedAt: at, shelvedReason: reason }),
    });
    if (i % 2 === 0) db.update(issues).set({ state: 'done', endedAt: at }).where(eq(issues.id, id)).run();
  }
  const all = db
    .select()
    .from(issues)
    .all()
    .map((i) => issueView(db, i.id));
  const expected = all
    .filter((i) => !i.run.shelf && tabOf(i, +now) === 'attention')
    .reverse()
    .map((i) => ({ id: i.id, reason: i.run.attention!.reason, since: i.run.attention!.since }));
  const events = deckIssueEvents(db, {}, now);
  expect(events.rows.map(({ id, reason, since }) => ({ id, reason, since }))).toEqual(expected);
  expect(new Set(events.rows.map((r) => r.reason))).toEqual(new Set(ATTENTION_REASONS));
  expect(deckStats(db, {}, now).totals).toMatchObject({ waitingCount: 0, issueWaitingCount: expected.length });
});

it('与原首页对照，取消首题就写第一道还在等的题、只数还在等的，超过 20 不截断，排除已结束、自动重试及现在做不了的 Flag', async () => {
  const { db, project, server } = await bench();
  const other = (await createProject(server, '/projects/other')).id;
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
    seedCoordinator(db, id === 'b' ? other : project.id, id);
    db.update(crdCoordinators)
      .set({
        status: id === 'd' ? 'ended' : 'open',
        endedAt: id === 'd' ? at : null,
        routerState: id === 'a' || id === 'f' ? 'waiting' : 'stopped',
        routerReason:
          id === 'a' || id === 'f'
            ? { code: 'usage_limit', manual: id === 'a', entry: 1 }
            : { code: id === 'e' ? 'end' : 'uncertain', final: id !== 'c', entry: 1 },
      })
      .where(eq(crdCoordinators.id, id))
      .run();
  }
  for (const n of [1, 2, 3])
    db.insert(crdQuestions)
      .values({
        coordinatorId: 'a',
        n,
        askedEntry: 1,
        question: '题' + n,
        impact: '影响',
        options: [],
        recommend: '',
        links: [],
        status: n === 1 ? 'cancelled' : n === 2 ? 'open' : 'answered',
        statusSince: at,
        createdAt: stamp(n - 5),
        updatedAt: at,
      })
      .run();
  for (let n = 1; n <= 23; n++)
    db.insert(crdFlags)
      .values({
        coordinatorId: 'a',
        n,
        title: '旗' + n,
        impact: '影响',
        blocking: n !== 21,
        blockingSince: n === 21 ? null : stamp(-6),
        canActSince: n === 21 ? stamp(-5) : n === 23 ? null : at,
        status: n === 22 ? 'closed' : 'open',
        statusSince: at,
        links: [],
        createdEntry: n,
        createdAt: at,
        updatedAt: at,
      })
      .run();
  const old = server.runtime.coordinator.list('user').coordinators;
  const list = deckCoordinators(db, {}, now);
  const rows = deckAttention(db, {}, now).rows;
  expect(rows).toHaveLength(24);
  expect(rows[0]).toMatchObject({ kind: 'flag', n: 21, since: stamp(-5) });
  expect(rows[1]).toMatchObject({
    kind: 'question',
    n: 2,
    firstN: 2,
    lastN: 2,
    count: 1,
    since: stamp(-4),
    question: '题2',
  });
  expect(old.find((c) => c.id === 'a')!.attention).toHaveLength(20);
  for (const c of old) {
    const entries = rows.filter((r) => r.coordinatorId === c.id);
    expect(entries).toHaveLength(c.attentionCount);
    expect(list.rows.find((r) => r.id === c.id)).toMatchObject({
      attentionCount: c.attentionCount,
      router: c.router,
      routerNeedsUser: c.attention.some((e) => e.kind === 'router'),
    });
    expect(c.attention.some((e) => 'firstN' in e)).toBe(false);
  }
  const scope = { projectId: project.id };
  expect(deckAttention(db, scope).rows).toHaveLength(23);
  expect(deckStats(db, scope, now).totals).toMatchObject({ waitingCount: 23, routerStopped: true });
  expect(deckProjects(db, now).totals).toMatchObject({ waitingCount: 24, issueWaitingCount: 0 });
  const { id } = light(db, project.id);
  setRunStatus(db, id, { status: 'running', errorText: null }, at);
  updateAttention(db, id, { attentionReason: 'plan', attentionSince: at });
  const tiles = deckProjects(db, now);
  const stats = deckStats(db, {}, now);
  const mixed = { waitingCount: 23, issueWaitingCount: 1 };
  expect(tiles.rows.find((r) => r.id === project.id)).toMatchObject(mixed);
  expect(stats.rows.find((r) => r.projectId === project.id)).toMatchObject(mixed);
  expect(deckStats(db, scope, now).totals).toMatchObject(mixed);
  for (const totals of [tiles.totals, stats.totals])
    expect(totals).toMatchObject({ waitingCount: 24, issueWaitingCount: 1 });
  expect(JSON.stringify(rows)).not.toContain('readSeq');
});

it('Worker 计数和首页一致，含待送输入、离线、无会话、停用和失败上限', async () => {
  const { db, project, server } = await bench();
  const c = seedCoordinator(db, project.id, 'c').coordinatorId;
  for (const name of ['idle', 'busy', 'offline', 'send', 'none', 'failed', 'archived']) {
    db.insert(crdWorkers)
      .values({
        coordinatorId: c,
        name,
        cwd: '/',
        agent: 'claude',
        canWriteTasks: true,
        status: name === 'archived' ? 'archived' : 'active',
        createdAt: at,
        failStreak: name === 'failed' ? 3 : 0,
      })
      .run();
    if (name === 'none') continue;
    const id = 'as_' + name;
    db.insert(crdWorkerSessions).values({ coordinatorId: c, name, sessionId: id, n: 1, startedAt: at }).run();
    db.insert(asReplicaSessions)
      .values({
        id,
        owner: 'coordinator',
        deviceId: 'mac',
        cwd: '/',
        agent: 'claude',
        launch: {},
        observeGit: false,
        status: 'running',
        createdAt: at,
        updatedAt: at,
        busySince: ['idle', 'send'].includes(name) ? null : at,
      })
      .run();
    db.insert(asReplicaSync)
      .values({
        sessionId: id,
        deviceId: 'mac',
        origin: 'device',
        offline: name === 'offline' ? { since: at, reported: true, waitSeq: null } : null,
      })
      .run();
    if (name === 'send')
      db.insert(asCommands)
        .values({
          sessionId: id,
          deviceId: 'mac',
          kind: 'send',
          state: 'sent',
          key: 'pending',
          payload: {},
          createdAt: at,
        })
        .run();
  }
  const old = server.runtime.coordinator.list('user').coordinators[0]!;
  expect(old).toMatchObject({ activeWorkerCount: 6, workingWorkerCount: 2 });
  expect(deckCoordinators(db, {}, now, 4).rows[0]!.workingWorkerCount).toBe(3);
  expect(deckCoordinators(db, {}, now).rows[0]).toMatchObject({
    activeWorkerCount: old.activeWorkerCount,
    workingWorkerCount: old.workingWorkerCount,
  });
});

it('抽屉中的执行提示与原页一致，保留主分支持有，不发送完整会话', async () => {
  const b = await bench();
  const old = await holding(b);
  const { status, attention, shelf, mainHold, toMergeAt, session } = old.run;
  const { paused, usageLimit } = session;
  expect(deckIssue(b.db, old.id).issue.execution).toEqual({
    status,
    attention,
    shelf,
    mainHold,
    toMergeAt,
    queue: null,
    session: { status: session.status, paused, usageLimit },
  });
});

it('排队抽屉只返回队列提示，历史没有关闭时间也能翻完', async () => {
  const b = await bench();
  await holding(b);
  const queued = (await create(b, { start: true })).body.issue;
  const { kind, position, failure, auto, version, sessionName } = queued.run.queue;
  const result = deckIssue(b.db, queued.id);
  expect(result.issue.execution.queue).toEqual({ kind, position, failure, auto, version, sessionName });
  expect(result.activities.map((a) => a.kind)).toEqual(['created']);
  b.db.transaction((tx) =>
    setDeckState(tx, queued.id, { state: 'dropped', expectedUpdatedAt: queued.updatedAt }, now, () => false),
  );
  expect(history(b.server, queued.id).run.map((a) => a.kind)).toContain('dequeued');
  const closed = deckIssue(b.db, queued.id);
  expect(closed.issue.execution.queue).toBeNull();
  expect(closed.activities.map((a) => a.kind)).toEqual(['created', 'state_changed']);
  for (let i = 0; i < 5; i++) {
    const { id } = light(b.db, b.project.id);
    b.db.update(issues).set({ state: 'done', endedAt: null }).where(eq(issues.id, id)).run();
  }
  const rows = pages(b.db, b.project.id, 'closed');
  expect(rows).toHaveLength(6);
  expect(rows[0]!.id).toBe(queued.id);
});
