import { expect, it } from '@vibench/test-kit';
import { allArtifacts, artifactId, latestByPath } from '../src/components/artifacts.ts';
import { fc, runs } from './support/property.ts';
import { reviewWorld } from './support/reviews.ts';
import { pageOf, planPageOf, submitPage } from './support/pages.ts';

it('latest reports reflect their own rows and link in both directions after submissions and reviews', async () => {
  const action = fc.tuple(fc.constantFrom('plan', 'result', 'other', 'page', 'review'), fc.boolean(), fc.boolean());
  await fc.assert(
    fc.asyncProperty(fc.array(action, { minLength: 1, maxLength: 9 }), async (actions) => {
      const t = await reviewWorld();
      const { w, id } = t;
      for (const path of ['a.plan.json', 'b.plan.json'])
        expect((await submitPage(t, planPageOf(), { path })).ok).toBe(true);
      for (const [kind, first, second] of actions) {
        const follows = first ? 'A1-1' : 'A2-1';
        if (kind === 'review') {
          t.asked([follows]);
          if (second) t.lgtm(follows);
          else t.shelve(follows);
        } else if (kind === 'page') {
          const path = second ? 'a.acceptance.json' : 'b.acceptance.json';
          expect((await submitPage(t, { ...pageOf(), follows }, { path })).ok).toBe(true);
        } else await t.submit(first ? 'one.md' : 'two.md', { kind });
      }
      const rows = latestByPath(allArtifacts(w.db, id));
      const files = latestByPath(w.coordinators.artifacts(id));
      for (const row of rows) {
        const file = files.find((a) => a.n === row.n)!;
        expect(file.kind).toBe(row.page ? (row.page.plan ? 'plan' : 'result') : row.kind === 'other' ? null : row.kind);
        expect(file.follows?.artifact).toBe(row.page?.follows);
        expect(file.followedBy).toEqual(
          rows.filter((a) => a.page?.follows === artifactId(row.n, row.version)).map((a) => artifactId(a.n, a.version)),
        );
      }
    }),
    { numRuns: runs(16) },
  );
});
