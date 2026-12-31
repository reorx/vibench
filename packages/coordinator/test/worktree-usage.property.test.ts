import { expect, it } from '@vibench/test-kit';
import { recycleTime, type RelatedUse } from '../src/worktrees/usage.ts';
import { fc } from './support/property.ts';

it('active Workers prevent removal, which is never due later than the notice', () => {
  const at = new Date(0).toISOString();
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.boolean(), fc.boolean(), fc.boolean())),
      fc.nat(),
      fc.nat(),
      (people, after, now) => {
        const uses: RelatedUse[] = people.map(([router, open, archived]) => ({
          coordinatorId: 'c',
          worker: router ? 'router' : 'someone',
          how: 'created',
          at,
          coordinator: { open, title: null, endedAt: open ? null : at },
          archivedAt: archived ? at : null,
        }));
        const result = recycleTime({ createdAt: at }, uses, after, now);
        const active = people.some(([router, open, archived]) => !router && open && !archived);
        expect(result.ready).toBe(!active && (now >= after || (people.some(([router]) => !router) && now >= 3600000)));
        expect(result.expired).toBe(!active && now >= after);
        if (result.expired) expect(result.ready).toBe(true);
      },
    ),
  );
});
