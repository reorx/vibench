import { expect, it } from '@vibench/test-kit';
import { and, eq, gt, lt, min } from 'drizzle-orm';
import { staleTaskApprovals } from '../src/components/tasks.ts';
import { visibleToRouter } from '../src/entries.ts';
import { questionReferences, readArtifacts, threadState, workerMessage } from '../src/reads.ts';
import { crdAssignments as a, crdEntries as e, crdTasks as t, crdWorkers as w } from '../src/schema.ts';
import { memoryDb, type TestDb } from './support/db.ts';

type Filter = { firstVisibleTurn?: boolean; task?: number; turn?: number };

// The former join counts even old assignments, but excludes independent checks.
function approvals({ db }: TestDb, id: string, filter: Filter) {
  const rows = db
    .select({ n: t.n, entry: filter.firstVisibleTurn ? min(e.seq) : t.approvalEntry })
    .from(t)
    .innerJoin(a, and(eq(a.coordinatorId, t.coordinatorId), eq(a.task, t.n)))
    .innerJoin(w, and(eq(w.coordinatorId, a.coordinatorId), eq(w.name, a.worker)))
    .innerJoin(e, and(eq(e.coordinatorId, a.coordinatorId), eq(e.from, a.worker)))
    .where(
      and(
        eq(t.coordinatorId, id),
        eq(t.status, 'done'),
        eq(w.independentCheck, false),
        eq(e.kind, 'worker.turn_end'),
        gt(e.seq, t.approvalEntry),
        lt(a.entry, e.seq),
        filter.firstVisibleTurn ? visibleToRouter() : undefined,
        filter.task ? eq(t.n, filter.task) : undefined,
        filter.turn ? eq(e.seq, filter.turn) : undefined,
      ),
    )
    .groupBy(t.n, t.approvalEntry)
    .all();
  return new Map(rows.map(({ n, entry }) => [n, entry]));
}

const names = ['maker', 'archived', 'check', 'back'];
function populate({ client }: TestDb, id: string, pick: (size: number) => number) {
  const insert = (table: string, columns: string, ...values: (string | number | null)[]) =>
    client
      .prepare(`insert into crd_${table} (coordinator_id,${columns}) values (?,${values.map(() => '?')})`)
      .run(id, ...values);
  for (const name of names) {
    insert(
      'workers',
      'name,cwd,agent,can_write_tasks,status,created_at,independent_check,tasks_after',
      name,
      '/',
      'claude',
      0,
      name === 'archived' ? 'archived' : 'active',
      '',
      Number(name === 'check'),
      name === 'back' ? 20 : null,
    );
    for (const n of [1, 2]) insert('worker_sessions', 'name,n,session_id,started_at', name, n, id + name + n, '');
  }
  for (let n = 1; n <= 6; n++) {
    insert('batches', 'n,created_at,state,through_entry,text', n, '', pick(4) ? 'done' : 'processing', n, '');
    insert(
      'tasks',
      'n,title,content,depends_on,status,status_since,created_by,created_entry,created_at,updated_at,approval_entry',
      n,
      '',
      '',
      '[]',
      n === 6 ? 'doing' : 'done',
      '',
      'router',
      1,
      '',
      '',
      n === 1 ? null : 1 + pick(45),
    );
    for (const name of names) if (pick(2)) insert('assignments', 'task,worker,entry,at', n, name, 1 + pick(45), '');
    insert(
      'questions',
      'n,question,impact,options,recommend,links,asked_entry,status,status_since,created_at,updated_at',
      n,
      '?',
      '',
      '[]',
      '',
      n % 2 ? '["E:7","E:1"]' : '[]',
      n,
      'open',
      '',
      '',
      '',
    );
  }
  for (let seq = 1; seq <= 48; seq++) {
    const kind = seq <= 6 ? 'router.call' : ['worker.turn_end', 'router.turn_end', 'router.call'][pick(3)]!;
    const worker = kind === 'worker.turn_end';
    const name = names[pick(names.length)]!;
    insert(
      'entries',
      'seq,at,kind,"from",links,content,in_batch,by_batch,expects,files_checked_at,input_session,rejected',
      seq,
      '',
      kind,
      worker ? name : 'router',
      '[]',
      JSON.stringify({ reply: 'ok', args: { message: String(seq) } }),
      worker ? 1 + pick(6) : null,
      worker ? null : 1 + pick(6),
      worker && pick(2) ? 'reply' : null,
      '',
      kind === 'router.call' ? id + name + (1 + pick(2)) : null,
      Number(!pick(4)),
    );
  }
}

it('随机批次、派工与隐藏回合的读取和原来的查询一致', async () => {
  const world = await memoryDb();
  const { db, client } = world;
  let seed = 233;
  const pick = (size: number) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * size);
  for (let i = 0; i < 40; i++) {
    const id = 'c' + i;
    populate(world, id, pick);
    const batch = "select n from crd_batches where coordinator_id=? and state='processing'";
    const first = client
      .prepare(`select min(seq) as n from crd_entries where coordinator_id=? and
      (in_batch in (${batch}) or by_batch in (${batch}))`)
      .get(id, id, id)!.n;
    expect(threadState(db, id).stableSeq).toBe(first == null ? 48 : Number(first) - 1);
    for (const name of names) {
      const row = client
        .prepare(`select max(e.seq) as seq from crd_worker_sessions s join crd_entries e on s.session_id=e.input_session
        where s.coordinator_id=? and s.name=? and e.coordinator_id=? and e.kind='router.call' and e.rejected=0`)
        .get(id, name, id)!;
      expect(workerMessage(db, id, name)).toEqual(
        row.seq == null ? null : { seq: row.seq, text: String(row.seq), at: '' },
      );
    }
    const references = questionReferences(db, id);
    for (let n = 1; n <= 6; n++) {
      const batch = client.prepare('select by_batch from crd_entries where coordinator_id=? and seq=?').get(id, n)!
        .by_batch!;
      const turns = client
        .prepare(`select seq,kind,in_batch from crd_entries where coordinator_id=? and
        ((kind='worker.turn_end' and (seq in (1,7) or in_batch=?)) or (kind='router.turn_end' and by_batch=?)) order by seq`)
        .all(id, batch, batch);
      const workers = turns.filter((row) => row.kind === 'worker.turn_end');
      const replies = n % 2 ? workers.filter((row) => row.seq === 7) : workers.filter((row) => row.in_batch === batch);
      expect(references.get(n)!.sources).toEqual(
        [...replies, ...turns.filter((row) => row.kind === 'router.turn_end')].map((row) => 'E:' + row.seq),
      );
    }
    for (const filter of [{}, { firstVisibleTurn: true }, { task: 1 + pick(6) }, { turn: 1 + pick(48) }])
      expect([...staleTaskApprovals(db, id, filter)]).toEqual([...approvals(world, id, filter)]);
  }
  client.close();
});

it('没有 Task 的 Artifact 只看同一会话，取上次交回后的第一句，期间没说话就取交回前最后一句', async () => {
  const { db, client } = await memoryDb();
  const insert = client.prepare(`insert into crd_entries
    (coordinator_id,seq,at,kind,"from",links,content,input_session,session_id)
    values ('c',?,'',?,'maker','[]',?,?,?)`);
  insert.run(1, 'router.call', JSON.stringify({ args: { message: 'first' } }), 's', null);
  insert.run(2, 'user.message', JSON.stringify({ text: 'queued' }), 's', null);
  insert.run(3, 'worker.turn_end', '{}', null, 's');
  insert.run(4, 'user.message', JSON.stringify({ text: 'other' }), 't', null);
  insert.run(5, 'user.message', JSON.stringify({ text: '  ' }), 's', null);
  insert.run(7, 'user.message', JSON.stringify({ text: '  next\nmore' }), 's', null);
  insert.run(8, 'router.call', JSON.stringify({ args: { message: 'latest' } }), 's', null);
  insert.run(9, 'worker.turn_end', '{}', null, 't');
  for (const entry of [6, 10])
    client
      .prepare(`insert into crd_artifacts
    (coordinator_id,n,version,worker,session_id,entry,title,path,name,mime,size,sha256,file_id,created_at)
    values ('c',?,1,'maker','s',?,'file','/a','a','text/plain',0,'','f','')`)
      .run(entry, entry);
  expect(readArtifacts(db, 'c').map((row) => row.about)).toEqual([
    { task: null, text: 'queued' },
    { task: null, text: 'next' },
  ]);
  client.close();
});
