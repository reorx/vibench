import { crdWorkerSessions as registration } from '@vibench/coordinator';
import {
  asReplicaItems as item,
  asReplicaSessions as session,
  commandText,
  legacyCommandText,
  makesCommit,
} from '@vibench/sessions';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import type { Db } from '../src/db/client.ts';
import { attributeCommits, type CommandRecord } from '../src/domain/work-report/commits.ts';
import { commandRecords } from '../src/domain/work-report/commits-read.ts';
import { expect, it } from '@vibench/test-kit';
import { fc } from './support/property.ts';
import { startTestServer } from './support/harness.ts';
import { executedDuring } from './support/statements.ts';

// Reference query before the partial index and time filter.
function allCommands(db: Db, id: string, device: string, since: string, until: string): CommandRecord[] {
  // Use the command alone. A step's description may mention a commit even for a read-only command.
  const command = commandText(item);
  const rows = db
    .select({
      session: item.sessionId,
      worker: registration.name,
      command,
      legacy: legacyCommandText(item),
      output: sql<string>`coalesce(json_extract(${item.detail}, '$.result'), '')`,
      start: item.createdAt,
      end: item.updatedAt,
    })
    .from(item)
    .innerJoin(session, eq(session.id, item.sessionId))
    .leftJoin(registration, and(eq(registration.sessionId, item.sessionId), eq(registration.coordinatorId, id)))
    .where(
      and(
        eq(session.deviceId, device),
        eq(item.kind, 'tool_call'),
        gte(item.updatedAt, new Date(Date.parse(since) - 1000).toISOString()),
        lte(item.createdAt, new Date(Date.parse(until) + 1000).toISOString()),
        sql`${command} like '%git%'`,
      ),
    )
    .all();
  return rows.map(({ legacy, ...r }) => ({
    ...r,
    retained: makesCommit(legacy ?? ''),
    command: String(r.command),
    output: String(r.output),
    start: Date.parse(r.start),
    end: Date.parse(r.end),
  }));
}

const iso = (ms: number) => new Date(ms).toISOString();
const since = iso(0),
  until = iso(50_000);
const report = {
  title: '',
  createdAt: since,
  endedAt: null,
  asOf: until,
  tasks: [],
  questions: [],
  artifacts: [],
  you: [],
  workers: [
    { name: 'builder', agent: 'claude', role: null, open: [], spans: [{ from: since, to: until, tasks: [1] }] },
  ],
};
const commit = { commit: 'abcdef1234567', authoredAt: iso(15000), code: true, own: true, title: 'test' };

async function fixture() {
  const { db } = (await startTestServer()).runtime;
  for (const id of ['builder', 'other', 'remote']) {
    db.insert(session)
      .values({
        id,
        deviceId: id === 'remote' ? 'elsewhere' : 'mac',
        owner: 'coordinator',
        cwd: '/',
        agent: 'claude',
        launch: {},
        status: 'running',
        observeGit: false,
        createdAt: since,
        updatedAt: since,
      })
      .run();
  }
  db.insert(registration)
    .values({ coordinatorId: 'c', name: 'builder', sessionId: 'builder', n: 1, startedAt: since })
    .run();
  const insert = db.$client.prepare(`INSERT INTO as_replica_items
    (id, session_id, kind, data, detail, created_at, updated_at) VALUES (?, ?, 'tool_call', '{}', ?, ?, ?)`);
  const add = (
    id: number,
    sessionId = 'builder',
    start = 15000,
    end = start,
    detail: unknown = { input: { command: 'git commit' } },
  ) => insert.run(id, sessionId, detail === null ? null : JSON.stringify(detail), iso(start), iso(end));
  return { db, add };
}

it('reads only times and keys via the git index, then only nearby commands by primary key', async () => {
  const { db, add } = await fixture();
  add(1);
  add(2, 'other', 16001);
  add(3, 'builder', 13999);
  add(4, 'builder', 15000, 15000, { input: { command: 'echo test', description: 'git commit' } });
  add(5, 'builder', 14000, 14000, { input: { CommandLine: 'GIT status' } });
  const { sql, result } = executedDuring(() => commandRecords(db, 'c', 'mac', since, until, [commit], () => 0));
  expect((await result).map((r) => r.command).sort()).toEqual(['GIT status', 'git commit']);
  const plans = sql.map((query) =>
    db.$client
      .prepare('EXPLAIN QUERY PLAN ' + query)
      .all()
      .map((r) => r.detail)
      .join(' '),
  );
  expect(plans[0]).toContain('as_replica_items_git');
  expect(plans[1]).toContain('sqlite_autoindex_as_replica_items_1');
  expect(plans[2]).toBe(plans[1]);
  expect(plans).toHaveLength(3);
});

it('lets other work run every 20 ms and skips steps cleared or sessions deleted meanwhile', async () => {
  const { db, add } = await fixture();
  for (let i = 1; i <= 6; i++) add(i, i === 5 ? 'other' : 'builder', 15000 + i);
  let now = 0,
    turns = 0;
  setImmediate(function otherWork() {
    if (++turns === 1)
      db.$client.exec(`DELETE FROM as_replica_sessions WHERE id = 'other';
        UPDATE as_replica_items SET detail = '{"cleared":true}' WHERE id = 4`);
    if (turns < 4) setImmediate(otherWork);
  });
  const rows = await commandRecords(db, 'c', 'mac', since, until, [commit], () => (now += 10));
  expect(turns).toBe(3);
  expect(rows.map((row) => row.start).sort()).toEqual([15001, 15002, 15003, 15006]);
});

it('attributes commits exactly as the original whole-device query did', async () => {
  const { db, add } = await fixture();
  const instant = fc.integer({ min: 0, max: 50000 });
  const step = fc.record({
    sessionId: fc.constantFrom('builder', 'other', 'remote'),
    offset: fc.constantFrom(-1001, -1000, 0, 1000, 1001),
    duration: fc.constantFrom(0, 1, 300, 60000),
    detail: fc.constantFrom(
      { input: { command: 'git commit' } },
      { input: { CommandLine: 'git merge' }, result: 'abcdef1' },
      { input: { command: 'git status', description: 'git commit' } },
      { input: { command: 'GIT log' } },
      { input: { command: 'echo x', description: 'git commit' } },
      { cleared: true },
      null,
    ),
  });
  await fc.assert(
    fc.asyncProperty(
      instant,
      fc.array(instant),
      fc.array(step, { minLength: 1, maxLength: 12 }),
      async (at, others, steps) => {
        db.delete(item).run();
        steps.forEach(({ sessionId, offset, duration, detail }, i) =>
          add(i, sessionId, at + offset - duration, at + offset, detail),
        );
        const history = [at, ...others, at].map((t) => ({ ...commit, authoredAt: iso(t) }));
        const all = allCommands(db, 'c', 'mac', since, until);
        const near = await commandRecords(db, 'c', 'mac', since, until, history);
        expect(attributeCommits(report, history, near)).toEqual(attributeCommits(report, history, all));
      },
    ),
  );
});
