import type { DatabaseSync } from 'node:sqlite';
import { expect, it } from '@vibench/test-kit';
import { crdEntries, crdWorkers, crdTasks, crdQuestions, crdWorkerSessions } from '@vibench/coordinator';
import { categories, devices, projects, sessions } from '../src/db/schema.ts';
import {
  deckAttention,
  deckCoordinators,
  deckIssueEvents,
  deckIssues,
  deckProjects,
  deckStats,
} from '../src/domain/deck/reads.ts';
import { issueView, listByProject } from '../src/domain/issue-views/issue.ts';
import { listRefs } from '../src/domain/issue-views/refs.ts';
import { sessionsOfIssue } from '../src/domain/queries.ts';
import { startTestServer } from './support/harness.ts';
import { executedDuring } from './support/statements.ts';
import { at, seedCoordinator } from './support/deck-link.ts';
import { insertIssue } from './support/insert-issue.ts';

async function fixture() {
  const { db, coordinator } = (await startTestServer({}, undefined, { keepReads: false })).runtime;
  db.insert(devices).values({ id: 'mac', name: 'Mac', version: '1', os: 'macos', arch: 'arm64', createdAt: at }).run();
  db.insert(projects).values({ id: 'p', name: 'p', deviceId: 'mac', path: '/repo', createdAt: at }).run();
  db.insert(categories)
    .values({
      id: 'c',
      projectId: 'p',
      name: 'c',
      type: 'in_progress',
      description: '',
      position: 0,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  seedCoordinator(db, 'p', 'one');
  function add(n: number) {
    const id = 'i' + n;
    const base = { coordinatorId: 'one', n, createdAt: at, updatedAt: at, statusSince: at };
    db.insert(crdTasks)
      .values({ ...base, title: id, content: '', dependsOn: [], createdEntry: n, createdBy: 'router', status: 'done' })
      .run();
    db.insert(crdQuestions)
      .values({
        ...base,
        question: id,
        options: [],
        links: [],
        recommend: '',
        impact: '',
        askedEntry: n,
        status: 'open',
      })
      .run();
    db.insert(crdWorkerSessions)
      .values({ coordinatorId: 'one', name: id, n: 1, sessionId: 'as_' + id, startedAt: at, endedAt: at })
      .run();
    insertIssue(db, {
      id,
      projectId: 'p',
      categoryId: 'c',
      number: n,
      taskBranch: id,
      title: id,
      description: '',
      planMode: false,
      workspace: 'main',
      status: 'running',
      createdAt: at,
      updatedAt: at,
    });
    db.insert(sessions)
      .values({
        id,
        issueId: 'i1',
        deviceId: 'mac',
        role: 'coding',
        cwd: '/repo',
        prompt: 'work',
        planMode: false,
        name: id,
        source: 'start',
        status: 'running',
        createdAt: at,
        updatedAt: at,
      })
      .run();
    db.insert(crdWorkers)
      .values({
        coordinatorId: 'one',
        name: id,
        cwd: '/repo',
        agent: 'claude',
        canWriteTasks: true,
        status: 'active',
        createdAt: at,
      })
      .run();
    db.insert(crdEntries)
      .values({
        coordinatorId: 'one',
        seq: n,
        kind: 'user.message',
        from: 'user',
        content: { text: id },
        links: [],
        at,
      })
      .run();
  }
  const reads: [string, number, () => unknown][] = [
    ['详情', 48, () => coordinator.overview('one', 'user')],
    ['列表', 10, () => coordinator.list('user')],
    ['推送', 7, () => coordinator.updated('one')],
    ['Thread', 11, () => coordinator.thread('one', { limit: 50 })],
    ['首页', 11, () => deckCoordinators(db)],
    ['项目', 12, () => deckProjects(db)],
    ['待办', 6, () => deckAttention(db)],
    ['动态', 3, () => deckIssueEvents(db)],
    ['统计', 10, () => deckStats(db)],
    ['首页 Issue', 6, () => deckIssues(db, { projectId: 'p', group: 'open', limit: 50 })],
    ['Issue 列表', 13, () => listByProject(db, 'p')],
    ['引用', 2, () => listRefs(db, 'p')],
    ['会话列表', 1, () => sessionsOfIssue(db, 'i1')],
    ['Issue 详情', 13, () => issueView(db, 'i1')],
  ];
  return { reads, add, client: db.$client as DatabaseSync };
}

function check(name: string, limit: number, small: string[], large: string[]) {
  if (small.length <= limit && large.length <= small.length) return;
  const extra = large.slice();
  if (large.length > small.length)
    for (const query of small) {
      const i = extra.indexOf(query);
      if (i !== -1) extra.splice(i, 1);
    }
  throw Error(
    `${name}：一份 ${small.length}，四份 ${large.length}，上限 ${limit}。确需固定增加时改 perf-budget.test.ts 中对应数字并在提交中说明。\n${(large.length > small.length ? extra : small).join('\n')}`,
  );
}

// Global counts on the home page already visit these tables once. No other full scans.
const allowed: Record<string, string[]> = {
  项目: ['issues', 'issue_runs', 'issue_activities'],
  动态: ['issue_runs'],
  统计: ['issues', 'issue_runs'],
};
function plans(client: DatabaseSync, name: string, sql: string[]) {
  const remaining = [...(allowed[name] ?? [])];
  for (const query of sql) {
    if (!/^\s*(select|with)\b/i.test(query)) continue;
    for (const { detail } of client.prepare('EXPLAIN QUERY PLAN ' + query).all()) {
      const table =
        /^SCAN (issues|issue_runs|issue_activities|sessions|session_items|as_replica_items|as_replica_sessions|crd_entries|crd_worker_sessions|crd_tasks|crd_questions)\b/.exec(
          String(detail),
        )?.[1];
      if (!table) continue;
      const i = remaining.indexOf(table);
      if (i < 0) throw Error(name + '：' + detail + '\n' + query);
      remaining.splice(i, 1);
    }
  }
}

it('主要读取不随数据多查，也不超过上限', async () => {
  const { reads, add, client } = await fixture();
  add(1);
  const before = reads.map(([, , read]) => executedDuring(read).sql);
  for (let n = 2; n <= 4; n++) add(n);
  for (const [i, [name, limit, read]] of reads.entries()) {
    const sql = executedDuring(read).sql;
    check(name, limit, before[i]!, sql);
    plans(client, name, before[i]!);
    plans(client, name, sql);
  }
});

it('退化时指出多查的语句和失去索引的读取', async () => {
  const { client, add, reads } = await fixture();
  add(1);
  const read = reads.find(([name]) => name === '会话列表')![2];
  const before = executedDuring(read).sql;
  const extra = 'SELECT count(*) FROM sessions';
  for (let n = 2; n <= 4; n++) add(n);
  const after = executedDuring(() => {
    const result = read() as unknown[];
    if (result.length > 1) client.prepare(extra).get();
  }).sql;
  expect(() => check('会话列表', 2, before, after)).toThrow(extra);
  client.exec('DROP INDEX sessions_issue');
  expect(() => plans(client, '会话列表', executedDuring(read).sql)).toThrow(
    /会话列表：SCAN sessions[\s\S]*from "sessions"/,
  );
});
