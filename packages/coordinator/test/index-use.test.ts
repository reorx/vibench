import { StatementSync } from 'node:sqlite';
import { expect, it, vi } from '@vibench/test-kit';
import { directWorld } from './support/direct.ts';
import { entriesAbout } from '../src/components/reviews.ts';
import { unfinishedTasks } from '../src/components/tasks.ts';
import { lastHandBacks } from '../src/workers/direct.ts';
import { doneCalls } from '../src/composer/attempt.ts';
import { retryImages } from '../src/composer/batch.ts';
import { scripted } from './support/world.ts';

it('详情、列表、推送摘要、Thread 首页和时钟不按主键翻整条 Thread', async () => {
  const w = await scripted();
  const id = w.create();
  w.say(id, 'go');
  await w.settle();
  const api = w.coordinators;
  // Several distinct batches: SQLite chooses differently for an IN list of length one.
  for (let n = 10; n < 16; n++) {
    w.client
      .prepare(`insert into crd_entries (coordinator_id,seq,at,kind,"from",links,content,by_batch)
      values (?,?,'','router.call','router','[]','{}',?)`)
      .run(id, n, n);
    w.client
      .prepare(`insert into crd_questions
      (coordinator_id,n,question,impact,options,recommend,links,asked_entry,status,status_since,created_at,updated_at)
      values (?,?,'?','','[]','','["E:1","E:2"]',?,'open','','','')`)
      .run(id, n, n);
  }
  // The fallback for an Artifact without a Task looks up what started the Worker's turn.
  w.client.exec(`insert into crd_artifacts
    (coordinator_id,n,version,worker,session_id,entry,title,path,name,mime,size,sha256,file_id,created_at)
    values ('${id}',1,1,'maker','s',16,'file','/a','a','text/plain',0,'','f','')`);
  w.clock.advance(60_000);
  const reads = executedDuring(() => {
    api.workerCounts(api.list().map((row) => row.id));
    api.workerCounts([id]);
    api.readMarks('alice');
    api.get(id);
    api.threadState(id);
    api.threadPage(id, { limit: 50 });
    api.workerViews(id);
    api.tasksWithNotes(id);
    api.questionReferences(id);
    api.overviewCard(id);
    api.recap(id);
    api.artifacts(id);
    api.reviews(id);
    api.reminders(id);
    api.tick();
  });
  const scans = reads.filter((sql) => {
    if (!sql.includes('crd_entries') || /\blimit\b/i.test(sql)) return false;
    // max(seq) alone is a single seek to the last entry.
    if (/^select max\("seq"\) from "crd_entries" where "crd_entries"."coordinator_id" = \?$/.test(sql)) return false;
    return w.client
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .some(({ detail }) =>
        /sqlite_autoindex_crd_entries_\d+ \(coordinator_id=\?\)$|^SCAN crd_entries$/.test(String(detail)),
      );
  });
  expect(scans).toEqual([]);
  // Home cards and the session list must select a coordinator, even with several Workers.
  const full = reads.flatMap((query) =>
    w.client
      .prepare('EXPLAIN QUERY PLAN ' + query)
      .all()
      .filter(({ detail }) =>
        /^SCAN crd_(worker_sessions|router_sessions|workers|tasks|questions|task_notes|assignments)\b/.test(
          String(detail),
        ),
      )
      .map(({ detail }) => ({ query, detail })),
  );
  expect(full).toEqual([]);
  // A kind-only lookup still reads every turn instead of the batches named by the questions.
  const turns = reads.filter((sql) =>
    /^select "seq", "kind", "from", (?:"content", )?"in_batch", "by_batch"/.test(sql),
  );
  const plans = turns.flatMap((sql) =>
    w.client
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((row) => row.detail),
  );
  expect(plans).toEqual(
    expect.arrayContaining([
      expect.stringContaining('AND seq=?)'),
      expect.stringContaining('AND in_batch=?)'),
      expect.stringContaining('AND by_batch=?)'),
    ]),
  );
});

/** The SQL run executes, each text once. */
function executedDuring(run: () => void): string[] {
  const texts = new Set<string>();
  const spies = (['all', 'get'] as const).map((method) => {
    const execute = StatementSync.prototype[method] as (...values: unknown[]) => unknown;
    return vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
      this: StatementSync,
      ...values: unknown[]
    ) {
      texts.add(this.sourceSQL);
      return execute.apply(this, values);
    } as never);
  });
  try {
    run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return [...texts];
}

it('时钟只重读写过的表，没人闲着时不查空闲起点', async () => {
  const { w, id } = await directWorld({ task: true, checkKept: false, idleRemindMs: 10_000 });
  const round = () =>
    executedDuring(() => w.coordinators.tick())
      .flatMap((sql) => {
        if (sql.includes('max("crd_tasks"."status_since")')) return ['closed'];
        if (sql.includes('max("status_since")') && sql.includes('from "crd_questions"')) return ['settled'];
        if (sql.includes('order by "crd_reviews"."state_entry"')) return ['reviewed'];
        if (sql.startsWith('select "n", "status", "status_since", "parent", "depends_on", "check_count"'))
          return ['tasks'];
        return [];
      })
      .sort();
  expect(round()).toEqual([]);
  w.clock.advance(11_000);
  expect(round()).toEqual(['closed', 'reviewed', 'settled']);
  expect(round()).toEqual([]);
  w.client.prepare('update crd_assignments set worker=worker where coordinator_id=?').run(id);
  expect(round()).toEqual(['closed']);
  w.client.prepare('update crd_tasks set check_count=check_count where coordinator_id=?').run(id);
  expect(round()).toEqual(['closed', 'tasks']);
  w.client
    .prepare(`insert into crd_questions
    (coordinator_id,n,question,impact,options,recommend,links,asked_entry,status,status_since,created_at,updated_at)
    values (?,1,'?','','[]','','[]',1,'cancelled','','','')`)
    .run(id);
  expect(round()).toEqual(['settled']);
  w.client
    .prepare(`insert into crd_artifacts
    (coordinator_id,n,version,worker,session_id,entry,title,path,name,mime,size,sha256,file_id,created_at)
    values (?,1,1,'notes','s',1,'file','/a','a','text/plain',0,'','f','')`)
    .run(id);
  expect(round()).toEqual(['reviewed']);
});

// tick runs every second on the Server's only thread. What it looks for is next to nothing, and an index that holds
// only that is of use only when SQLite picks it for the query as it is sent.
it('每秒的检查只从索引里取要处理的条目，不把 Thread 读一遍', async () => {
  const w = await scripted({ clocks: [] });
  const id = w.create();
  w.say(id, 'hello');
  await w.settle();
  w.create();

  const plans = executedDuring(() => w.coordinators.tick())
    .filter((query) => query.includes('from "crd_entries"'))
    .map((query) => ({
      query,
      reads: w.client
        .prepare(`EXPLAIN QUERY PLAN ${query}`)
        .all()
        .map((row) => String(row.detail))
        .filter((detail) => / crd_entries\b/.test(detail)),
    }));

  // Held inputs and unchecked replies of all Coordinators; for an idle one what is held, unchecked and unsent.
  expect(plans).toHaveLength(5);
  for (const { query, reads } of plans)
    expect({ query, reads }).toEqual({
      query,
      reads: [expect.stringMatching(/^SEARCH crd_entries USING (COVERING )?INDEX crd_entries_(held|unsent|files) /)],
    });
});

it('有问题等用户时，用户最后说话的时间沿索引逐个 Coordinator 查，不扫全部条目', async () => {
  const w = await scripted({ clockEveryMs: 0 });
  const id = w.create();
  w.create();
  w.say(id, 'go');
  await w.settle();
  const question = { question: 'Which?', impact: 'Waits.', options: [{ name: 'a' }, { name: 'b' }], recommend: 'a' };
  expect(w.call(w.router.unplayed()[0]!, 'ask_user', { questions: [question] }).ok).toBe(true);
  await w.settle();

  const plans = executedDuring(() => w.coordinators.tick())
    .filter((query) => query.includes('crd_entries') && query.includes('max('))
    .map((query) => ({
      query,
      plan: w.client
        .prepare(`EXPLAIN QUERY PLAN ${query}`)
        .all()
        .map((row) => String(row.detail)),
    }));

  const words = plans.filter(({ query }) => query.includes('from "crd_coordinators"'));
  expect(words).toHaveLength(1);
  // One seek for each of the two kinds, walked back from the latest entry.
  expect(words[0]!.plan.filter((detail) => detail.includes('crd_entries'))).toEqual(
    Array(2).fill('SEARCH crd_entries USING INDEX crd_entries_kind (coordinator_id=? AND kind=?)'),
  );
  expect(plans.filter(({ plan }) => plan.some((detail) => detail.startsWith('SCAN crd_entries')))).toEqual([]);
});

it('交回、静音、审阅、输入和批次按绑定后的条件查索引，和原顺序一致', async () => {
  const t = await directWorld({ task: true, idleRemindMs: 10_000 });
  const { w, id } = t;
  w.say(id, 'mute');
  await w.settle();
  expect(w.call(id, 'mute_check', { id: 'T1', minutes: 5, reason: 'Later' }).ok).toBe(true);
  t.take();
  t.release();
  const reads: { query: string; args: (string | number | null)[] }[] = [];
  const all = StatementSync.prototype.all;
  const spy = vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (
    this: StatementSync,
    ...args: (string | number | null)[]
  ) {
    if (this.sourceSQL.includes('order by')) reads.push({ query: this.sourceSQL, args });
    return all.apply(this, args as never);
  } as never);
  try {
    await t.answer();
    w.say(id, '@notes first');
    await t.reply('one');
    await t.answer();
    w.say(id, '@notes second');
    w.say(id, '@notes third');
    await w.settle();
    await t.reply('two', {
      inputs: w
        .inputs(id, t.session())
        .slice(-2)
        .reverse()
        .map((x) => x.inputId),
    });
    await t.answer();
    await w.tick(3000);
    await w.tick(60_000);
    entriesAbout(w.db, id, 1);
    doneCalls(w.db, id, 1);
    retryImages(w.db, id, 1);
  } finally {
    spy.mockRestore();
  }
  const plans = new Set<string>();
  const inputCounts = new Set<number>();
  for (const { query, args } of reads) {
    if (!/from "crd_(entries|tasks)"/.test(query)) continue;
    const plan = w.client.prepare('EXPLAIN QUERY PLAN ' + query).all(...args);
    for (const { detail } of plan) plans.add(String(detail).split('INDEX ')[1]?.split(' ')[0] ?? '');
    const input = query.match(/"input_id" in \(([^)]+)\)/);
    if (input) inputCounts.add(input[1]!.split(',').length);
    const target = input
      ? 'crd_entries_input'
      : query.includes('"in_batch" = ?')
        ? 'crd_entries_batch'
        : query.includes('"by_batch" = ?')
          ? 'crd_entries_by_batch'
          : null;
    if (target) {
      expect({ query, plan }).toMatchObject({
        plan: expect.arrayContaining([
          expect.objectContaining({ detail: expect.stringContaining('INDEX ' + target + ' ') }),
        ]),
      });
      const original = query.replaceAll('+"crd_entries"', '"crd_entries"');
      // Separate statements: Drizzle's cached ones return arrays.
      expect(w.client.prepare('/* new */ ' + query).all(...args)).toEqual(
        w.client.prepare('/* old */ ' + original).all(...args),
      );
    }
  }
  expect(inputCounts).toEqual(new Set([1, 2]));
  expect([...plans]).toEqual(
    expect.arrayContaining([
      'crd_entries_hand_back',
      'crd_tasks_unfinished',
      'crd_entries_review',
      'crd_entries_input',
      'crd_entries_batch',
      'crd_entries_by_batch',
    ]),
  );
});

it('乱序时间、重新接管、任务重开和各版审阅在事务中与逐条读取相同，回滚不留结果', async () => {
  const w = await scripted();
  const id = w.create();
  let seed = 188;
  const pick = <T>(values: T[]) => values[(seed = (seed * 16807) % 2147483647) % values.length]!;
  const db = w.client;
  db.exec('savepoint history');
  const add = db.prepare(`insert into crd_entries
    (coordinator_id,seq,at,kind,"from",links,content,rejected,held) values (?,?,?,?,'x',?,?,?,?)`);
  const task = db.prepare(`insert into crd_tasks
    (coordinator_id,n,title,content,depends_on,status,status_since,created_by,created_entry,created_at,updated_at,check_muted_until)
    values (?,?,'','','[]',?,'','',0,'','',?)`);
  for (let n = 1; n <= 120; n++) {
    const kind = pick(['system.event', 'router.call', 'user.message']);
    const content = {
      worker: pick(['a', 'b']),
      event: pick(['handed_back', 'taken_over']),
      tool: pick(['request_review', 'withdraw_review', 'read']),
    };
    add.run(
      id,
      n,
      pick(['a', 'b']),
      kind,
      JSON.stringify([pick(['A1-1', 'A1-2', 'A10-1'])]),
      JSON.stringify(content),
      pick([0, 0, 1]),
      pick([null, null, 'dropped']),
    );
    task.run(id, n, pick(['todo', 'doing', 'submitted', 'done', 'dropped']), pick([null, '2026-01-01', '2028-01-01']));
  }
  db.exec("update crd_tasks set status='todo' where n < 10 and status='done'");
  const rows = w.thread(id);
  expect(lastHandBacks(w.db, id)).toEqual(
    new Map(
      rows
        .filter((e) => e.kind === 'system.event' && e.content.event === 'handed_back')
        .map((e) => [e.content.worker, e.at]),
    ),
  );
  expect(entriesAbout(w.db, id, 1)).toEqual(
    rows
      .filter(
        (e) =>
          !e.rejected &&
          e.held !== 'dropped' &&
          e.links.some((link) => link.startsWith('A1-')) &&
          (e.kind === 'user.message' ||
            (e.kind === 'router.call' && ['request_review', 'withdraw_review'].includes(String(e.content.tool)))),
      )
      .map(({ seq, at, kind, content }) => ({ seq, at, kind, content })),
  );
  expect(unfinishedTasks(w.db, id)).toEqual(
    db
      .prepare(`select n,status,check_muted_until as checkMutedUntil
    from crd_tasks where coordinator_id=? and status not in ('done','dropped') order by n`)
      .all(id),
  );
  db.exec('rollback to history; release history');
  expect(unfinishedTasks(w.db, id)).toEqual([]);
  expect(entriesAbout(w.db, id, 1)).toEqual([]);
  expect(lastHandBacks(w.db, id).size).toBe(0);
});
