import { crdCoordinators, crdEntries } from '@vibench/coordinator';
import { expect, it } from '@vibench/test-kit';
import { openDatabase } from '../src/db/client.ts';
import { devices, projects } from '../src/db/schema.ts';
import { deckCoordinators, deckProjects } from '../src/domain/deck/reads.ts';
import { at, seedCoordinator } from './support/deck-link.ts';
import { fc } from './support/property.ts';

// Home's activity of a project and of a Coordinator, against the plain way: go through every entry. The clock of an
// entry can stand still or go back, and a Coordinator can have none.

const stamp = (ms: number) => new Date(Date.parse(at) + ms).toISOString();
const PROJECTS = ['p1', 'p2'];

const entry = fc.record({
  ms: fc.integer({ min: 0, max: 5 }),
  kind: fc.constantFrom(
    'user.message',
    'user.answer',
    'router.call',
    'worker.turn_end',
    'worker.message',
    'system.event',
  ),
});
const threads = fc.array(
  fc.record({ project: fc.constantFrom(...PROJECTS), entries: fc.array(entry, { maxLength: 6 }) }),
  {
    maxLength: 5,
  },
);

it('项目水位和 Coordinator 的最近活动，与逐条看过整条 Thread 的结果相同', () => {
  // One database: opening one runs every migration.
  const db = openDatabase(':memory:');
  using _client = db.$client;
  db.insert(devices).values({ id: 'mac', name: 'Mac', version: '1', os: 'macos', arch: 'arm64', createdAt: at }).run();
  for (const id of PROJECTS)
    db.insert(projects).values({ id, name: id, deviceId: 'mac', path: `/${id}`, createdAt: at }).run();
  fc.assert(
    fc.property(threads, (made) => {
      db.delete(crdEntries).run();
      db.delete(crdCoordinators).run();
      const coordinators = made.map(({ project, entries }, i) => ({ id: `c${i}`, project, entries }));
      for (const { id, project, entries } of coordinators) {
        seedCoordinator(db, project, id);
        for (const [i, { ms, kind }] of entries.entries())
          db.insert(crdEntries)
            .values({
              coordinatorId: id,
              seq: i + 1,
              at: stamp(ms),
              kind,
              from: 'user',
              links: [],
              content: {},
            } as never)
            .run();
      }
      const now = new Date(stamp(10));

      // The latest seq per kind counts, even if the system clock went backwards.
      const expected = coordinators.map(({ id, project, entries }) => ({
        id,
        project,
        user: Math.max(
          0,
          ...['user.message', 'user.answer'].map((kind) => entries.findLast((e) => e.kind === kind)?.ms ?? 0),
        ),
      }));
      const byUser = (a: { id: string; user: number }, b: { id: string; user: number }) =>
        b.user - a.user || a.id.localeCompare(b.id);
      const watermarks = new Map(deckProjects(db, now).rows.map((row) => [row.id, row.watermark]));
      const projectsByUser = PROJECTS.map((id) => ({
        id,
        user: Math.max(-1, ...expected.filter((c) => c.project === id).map((c) => c.user)),
      }));
      expect([...watermarks.keys()]).toEqual(projectsByUser.sort(byUser).map((p) => p.id));
      for (const project of PROJECTS) {
        const own = coordinators.filter((c) => c.project === project);
        const all = own.flatMap(({ id, entries }) => entries.map(({ ms }, i) => ({ key: `${id}:${i + 1}`, ms })));
        const latest = Math.max(...all.map(({ ms }) => ms));
        expect(watermarks.get(project)).toMatchObject({
          activityTotal: String(own.length + all.length),
          entryAt: all.length ? stamp(latest) : null,
          entryKey: all.length
            ? all
                .filter(({ ms }) => ms === latest)
                .map(({ key }) => key)
                .sort()
                .join(',')
            : null,
        });
      }

      const rows = new Map(deckCoordinators(db, {}, now).rows.map((row) => [row.id, row]));
      expect([...rows.values()].map(({ id, lastUserAt }) => [id, lastUserAt])).toEqual(
        expected.sort(byUser).map(({ id, user }) => [id, stamp(user)]),
      );
      for (const { id, entries } of coordinators)
        expect(rows.get(id)).toMatchObject({
          started: entries.some(({ kind }) => kind === 'user.message'),
          lastActivityAt: entries.length ? stamp(entries.at(-1)!.ms) : null,
        });
    })
  );
});
