import { StatementSync } from 'node:sqlite';
import { expect, it, vi } from '@vibench/test-kit';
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
