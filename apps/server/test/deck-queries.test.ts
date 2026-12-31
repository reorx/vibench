import { crdEntries, crdWorkers, crdWorkerSessions } from '@vibench/coordinator';
import { expect, it } from '@vibench/test-kit';
import { type Db, openDatabase } from '../src/db/client.ts';
import { coordinatorIssues, devices, projects } from '../src/db/schema.ts';
import {
  deckAttention,
  deckCoordinators,
  deckIssue,
  deckIssueEvents,
  deckIssues,
  deckProjects,
  deckStats,
} from '../src/domain/deck/reads.ts';
import { recordOwnActivity } from '../src/domain/issues/activities.ts';
import { seedCategories, firstCategoryOfType } from '../src/domain/kanban/categories.ts';
import { at, seedCoordinator } from './support/deck-link.ts';
import { insertIssue } from './support/insert-issue.ts';
import { executedDuring } from './support/statements.ts';

function seed(db: Db, projectId: string, count: number) {
  db.insert(projects)
    .values({ id: projectId, name: projectId, deviceId: 'mac', path: '/' + projectId, createdAt: at })
    .run();
  seedCategories(db, projectId, at);
  const categoryId = firstCategoryOfType(db, projectId, 'backlog').id;
  for (let i = 1; i <= count; i++) {
    const id = projectId + i;
    insertIssue(db, {
      id,
      number: i,
      projectId,
      title: id,
      description: '不得装载',
      createdAt: at,
      updatedAt: at,
      categoryId,
      taskBranch: id,
      workspace: 'main',
      planMode: false,
      status: 'running',
      attentionReason: 'error',
      attentionSince: at,
    });
    recordOwnActivity(db, { issueId: id, kind: 'comment', data: { author: { type: 'user' }, text: '不得装载' } }, at, 'comment-' + id);
    seedCoordinator(db, projectId, id);
    db.insert(crdEntries)
      .values({
        coordinatorId: id,
        seq: 1,
        kind: 'user.message',
        at,
        links: [],
        from: 'user',
        content: { text: '不得装载' },
      })
      .run();
    db.insert(crdWorkers)
      .values({
        coordinatorId: id,
        name: 'w',
        cwd: '/',
        agent: 'claude',
        canWriteTasks: true,
        status: 'active',
        createdAt: at,
      })
      .run();
    db.insert(crdWorkerSessions)
      .values({ coordinatorId: id, name: 'w', sessionId: 'session-' + id, n: 1, startedAt: at })
      .run();
    db.insert(coordinatorIssues)
      .values({
        coordinatorId: id,
        issueId: id,
        position: 0,
        firstSeq: 1,
        prefixEnd: 11,
        userTextStart: 11,
        createdAt: at,
      })
      .run();
  }
}

function measure(db: Db, label: string) {
  const results: Record<string, number> = {};
  const now = new Date(at);
  const reads: Record<string, () => unknown> = {
    projects: () => deckProjects(db, now),
    stats: () => deckStats(db, {}, now),
    attention: () => deckAttention(db, {}, now),
    events: () => deckIssueEvents(db, {}, now),
    issues: () => deckIssues(db, { group: 'open' }, now),
    coordinators: () => deckCoordinators(db, {}, now),
    ...(label === 'empty'
      ? {}
      : { detail: () => deckIssue(db, 'a1', {}, now), scoped: () => deckIssues(db, { projectId: 'a', group: 'open' }, now) }),
  };
  for (const [name, read] of Object.entries(reads)) {
    const { result: output, sql: executed } = executedDuring(read);
    const sql = executed.filter((query) => /^\s*(select|with)/i.test(query));
    results[name] = sql.length;
    expect(sql.length).toBeGreaterThan(0);
    if (name !== 'detail') expect(JSON.stringify(output)).not.toContain('不得装载');
    const plans = sql.map((query) =>
      db.$client
        .prepare('EXPLAIN QUERY PLAN ' + query)
        .all(...Array(query.split('?').length - 1).fill(null))
        .map((row) => row.detail),
    );
    if (process.env.VIBENCH_DECK_EXPLAIN) {
      process.stdout.write(JSON.stringify({ label, name, plans }) + '\n');
      if (label === 'single') process.stdout.write('DECK_SAMPLE ' + JSON.stringify({ name, output }) + '\n');
    }
    if (name === 'issues' && label === 'large') {
      expect((output as ReturnType<typeof deckIssues>).rows).toHaveLength(50);
      // The page's links must not enumerate every combination of open Coordinator and project Issue.
      const links = sql.findIndex((query) => query.includes('from "coordinator_issues"') && !query.includes('exists'));
      expect(JSON.stringify(plans[links])).toContain('coordinator_issues_issue');
    }
    if (label !== 'empty' && (name === 'projects' || name === 'coordinators')) {
      const lookups = plans
        .flat()
        .filter((step) => String(step).includes('crd_entries_kind (coordinator_id=? AND kind=?)'));
      expect(lookups.length).toBeGreaterThanOrEqual(2);
    }
    if (name === 'detail') expect(JSON.stringify(plans)).toContain('coordinator_issues');
  }
  process.stdout.write('DECK_SQL ' + JSON.stringify({ label, results }) + '\n');
  return results;
}

it('空库、单项目、多项目和超过一屏的查询计划，读次数不随条目数增长', () => {
  const db = openDatabase(':memory:');
  using client = db.$client;
  db.insert(devices).values({ id: 'mac', name: 'Mac', version: '1', os: 'macos', arch: 'arm64', createdAt: at }).run();
  measure(db, 'empty');
  seed(db, 'a', 1);
  const single = measure(db, 'single');
  seed(db, 'b', 2);
  const multi = measure(db, 'multi');
  seed(db, 'c', 80);
  const large = measure(db, 'large');
  expect(large).toEqual(multi);
  expect(multi).toEqual(single);

  seed(db, 'd', 418);
  const batched = measure(db, 'batched');
  expect(batched).toEqual({
    ...large,
    projects: large.projects! + 3,
    stats: large.stats! + 3,
    attention: large.attention! + 3,
    coordinators: large.coordinators! + 9,
  });
});
