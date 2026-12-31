import { crdCoordinators, crdEntries, crdFlags, crdWorkers, crdWorkerSessions } from '@vibench/coordinator';
import { asReplicaSessions, asReplicaSync } from '@vibench/sessions';
import { expect, it } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import type { Db } from '../src/db/client.ts';
import { coordinatorPhase } from '../src/domain/deck/coordinator-reads.ts';
import { deckCoordinators } from '../src/domain/deck/reads.ts';
import { seedCoordinator } from './support/deck-link.ts';
import { bench } from './support/queue.ts';

const t = (minute: number) => `2026-12-13T03:${String(minute).padStart(2, '0')}:00.000Z`;
const base = { attention: [], workingSince: null, lastUserAt: t(10), stoppedAt: null };

it.each([
  ['什么都没有：空闲，从上次说话算', {}, { kind: 'idle', since: t(10) }],
  ['Worker 停得更晚：从它停下算', { stoppedAt: t(20) }, { kind: 'idle', since: t(20) }],
  ['说话更晚：从说话算', { stoppedAt: t(5) }, { kind: 'idle', since: t(10) }],
  ['有 Worker 在工作：从最早开工的算', { workingSince: t(12), stoppedAt: t(20) }, { kind: 'working', since: t(12) }],
  ['几件事在等：从最早的一件算', { attention: [{ since: t(9) }, { since: t(3) }] }, { kind: 'waiting', since: t(3) }],
  [
    '等你和在工作同时有：等你优先',
    { attention: [{ since: t(15) }], workingSince: t(12) },
    { kind: 'waiting', since: t(15) },
  ],
] as const)('%s', (_name, facts, expected) => {
  expect(coordinatorPhase({ ...base, ...facts })).toEqual(expected);
});

function worker(db: Db, name: string, session: { busySince?: string; quietSince?: string; endedAt?: string; dead?: true }) {
  const { dead, ...times } = session;
  db.insert(crdWorkers)
    .values({ coordinatorId: 'c', name, cwd: '/', agent: 'claude', canWriteTasks: true, status: 'active', createdAt: t(0) })
    .run();
  db.insert(crdWorkerSessions).values({ coordinatorId: 'c', name, sessionId: 'as_' + name, n: 1, startedAt: t(1) }).run();
  db.insert(asReplicaSessions)
    .values({
      id: 'as_' + name,
      owner: 'coordinator',
      deviceId: 'mac',
      cwd: '/',
      agent: 'claude',
      launch: {},
      observeGit: false,
      status: session.endedAt ? 'ended' : 'running',
      dead: dead ?? false,
      createdAt: t(1),
      updatedAt: t(1),
      ...times,
    })
    .run();
  db.insert(asReplicaSync).values({ sessionId: 'as_' + name, deviceId: 'mac', origin: 'device' }).run();
}

it('Worker 开工、问一件事、全部停下、归档：状态和时间跟着换，死掉的也算停下，结束后没有状态', async () => {
  const { db, project } = await bench();
  seedCoordinator(db, project.id, 'c');
  const row = () => deckCoordinators(db, {}, new Date(t(59))).rows[0]!;
  db.update(crdCoordinators).set({ createdAt: t(0), summary: '字'.repeat(300) }).run();
  expect(row()).toMatchObject({ phase: { kind: 'idle', since: t(0) }, unread: false, progress: '字'.repeat(280) });

  worker(db, 'late', { busySince: t(8) });
  worker(db, 'early', { busySince: t(6) });
  worker(db, 'gone', { dead: true, endedAt: t(30) });
  expect(row().phase).toEqual({ kind: 'working', since: t(6) });

  db.insert(crdFlags)
    .values({
      coordinatorId: 'c', n: 1, title: '旗', impact: '', blocking: true, blockingSince: t(12), canActSince: t(12),
      status: 'open', statusSince: t(12), links: [], createdEntry: 1, createdAt: t(12), updatedAt: t(12),
    })
    .run();
  expect(row()).toMatchObject({ phase: { kind: 'waiting', since: t(12) }, workingWorkerCount: 2 });
  db.delete(crdFlags).run();

  db.update(asReplicaSessions).set({ busySince: null, quietSince: t(20) }).where(eq(asReplicaSessions.dead, false)).run();
  expect(row().phase).toEqual({ kind: 'idle', since: t(30) });
  db.insert(crdEntries)
    .values({ coordinatorId: 'c', seq: 1, kind: 'worker.turn_end', at: t(20), links: [], from: 'late', content: { text: '' } })
    .run();
  db.update(crdWorkers).set({ status: 'archived' }).run();
  expect(row().phase).toEqual({ kind: 'idle', since: t(20) });

  db.update(crdCoordinators).set({ status: 'ended', endedAt: t(40) }).run();
  expect(row().phase).toBeNull();
});

it('读到最后一次做完的回复才算看过，只告诉这个账号，再读不重复', async () => {
  const { server, project } = await bench();
  const { id } = (await server.api.post('/api/coordinators', { projectId: project.id })).body.summary;
  const { db } = server.runtime;
  const settle = (seq: number) =>
    db.update(crdCoordinators).set({ settledReply: { seq, at: t(1), preview: '好了' } }).where(eq(crdCoordinators.id, id)).run();
  const unread = async () => (await server.api.get('/api/deck/coordinators')).body.rows[0].unread;
  const said = () => server.api.post(`/api/coordinators/${id}/messages`, { text: '继续' });
  await said();
  expect(await unread()).toBe(false);
  settle(1);
  expect(await unread()).toBe(true);
  // Not coordinator.updated: the message above goes on being worked on while this reads.
  const own: unknown[] = [];
  const other: unknown[] = [];
  const user = db.select({ id: crdCoordinators.createdBy }).from(crdCoordinators).get()!.id;
  server.runtime.bus.subscribe((event) => event.type === 'deck.changed' && own.push(event), user);
  server.runtime.bus.subscribe((event) => event.type === 'deck.changed' && other.push(event), 'someone');
  const read = (seq: number) => server.api.put(`/api/coordinators/${id}/read`, { seq });
  expect((await read(1)).status).toBe(200);
  expect(await unread()).toBe(false);
  const changed = { type: 'deck.changed', projectId: project.id, coordinatorId: id };
  expect(own).toEqual([changed]);
  await read(1);
  expect(own).toHaveLength(1);
  expect(other).toEqual([]);
});
