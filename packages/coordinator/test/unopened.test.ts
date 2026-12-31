import { describe, expect, it } from '@vibench/test-kit';
import { and, eq, sql } from 'drizzle-orm';
import { forUserFile, unopened } from '../src/components/unopened.ts';
import { crdArtifacts } from '../src/schema.ts';
import { item, pageOf, planPageOf, submitPage } from './support/pages.ts';
import { reviewWorld, type ReviewWorld } from './support/reviews.ts';

// Which version of a file the user opened, and which files for them they have not (kb/plans/2026-12-25-unreviewed-
// artifacts, acceptance criteria 1, 2 and 11).

const page = pageOf();

describe('a file for the user', () => {
  it('is a page, a plan or result, or one with what they are to check', () => {
    expect(forUserFile({ kind: null, page, forUser: null })).toBe(true);
    expect(forUserFile({ kind: null, page: planPageOf(), forUser: null })).toBe(true);
    expect(forUserFile({ kind: null, page: null, forUser: '按钮的文字' })).toBe(true);
    expect(forUserFile({ kind: null, page: null, forUser: null })).toBe(false);
    expect(forUserFile({ kind: 'other', page: null, forUser: null })).toBe(false);
    expect(forUserFile({ kind: 'plan', page: null, forUser: null })).toBe(true);
    expect(forUserFile({ kind: 'result', page: null, forUser: null })).toBe(true);
  });

  it('is unopened by its latest version alone, while its content is there', () => {
    const row = { version: 2, page, kind: null, forUser: null, openedAt: null, clearedAt: null };
    expect(unopened(row, 2)).toBe(true);
    expect(unopened(row, 3)).toBe(false);
    expect(unopened({ ...row, openedAt: '2026-12-01T10:00:00.000Z' }, 2)).toBe(false);
    expect(unopened({ ...row, clearedAt: '2026-12-01T10:00:00.000Z' }, 2)).toBe(false);
    expect(unopened({ ...row, page: null }, 2)).toBe(false);
  });
});

const SAYS = 'not opened by the user';
const unopenedOf = (t: ReviewWorld) =>
  t.w.coordinators.artifacts(t.id).flatMap((a) => (a.unopened ? [`A${a.n}-${a.version}`] : []));
const openedAt = (t: ReviewWorld, n: number, version: number) =>
  t.w.db
    .select({ openedAt: crdArtifacts.openedAt })
    .from(crdArtifacts)
    .where(and(eq(crdArtifacts.coordinatorId, t.id), eq(crdArtifacts.n, n), eq(crdArtifacts.version, version)))
    .get()!.openedAt;

describe('what the user opened', () => {
  it('1: the version opened no longer reads as unopened; an old one says nothing of the new one', async () => {
    const t = await reviewWorld();
    await submitPage(t, pageOf());
    await submitPage(t, pageOf(item('C2', 'not_checked')));
    await t.submit('shots.md', { for_user: '按钮的文字' });
    await t.submit('notes.md');
    expect(unopenedOf(t)).toEqual(['A1-2', 'A2-1']);
    expect(t.w.coordinators.markArtifactOpened(t.id, 1, 1)).toBe(true);
    expect(unopenedOf(t)).toEqual(['A1-2', 'A2-1']);
    expect(t.w.coordinators.markArtifactOpened(t.id, 1, 2)).toBe(true);
    expect(unopenedOf(t)).toEqual(['A2-1']);
  });

  it('keeps the first time, and tells of a change only then; a version that is not there is refused', async () => {
    const t = await reviewWorld();
    await submitPage(t, pageOf());
    await t.w.settle();
    const told: string[] = [];
    t.w.coordinators.onChange((id) => told.push(id));
    const before = t.w.coordinator(t.id).updatedAt;
    const first = t.w.clock.now().toISOString();
    expect(t.w.coordinators.markArtifactOpened(t.id, 1, 1)).toBe(true);
    await t.w.settle();
    expect(told).toEqual([t.id]);
    await t.w.tick(60_000);
    told.length = 0;
    expect(t.w.coordinators.markArtifactOpened(t.id, 1, 1)).toBe(true);
    await t.w.settle();
    expect(told).toEqual([]);
    expect(openedAt(t, 1, 1)).toBe(first);
    for (const [n, version] of [
      [1, 2],
      [2, 1],
    ])
      expect(t.w.coordinators.markArtifactOpened(t.id, n!, version!)).toBe(false);
    // Looking is no work: the list of Coordinators is ordered by this.
    expect(t.w.coordinator(t.id).updatedAt).toBe(before);
  });

  it('11: the Router reads it in the list, in the Status and of the file itself, until they open it', async () => {
    const t = await reviewWorld();
    await submitPage(t, pageOf());
    await t.submit('notes.md');
    const read = (tool: string, args: unknown) => {
      const result = t.w.call(t.id, tool, args);
      expect(result).toMatchObject({ ok: true });
      return result.ok ? result.text : '';
    };
    const line = (text: string, id: string) => text.split('\n').find((each) => each.startsWith(id + ' '))!;
    const reads = () => [
      line(read('list', { what: 'artifacts' }), 'A1-1'),
      line(read('read_status', {}), 'A1-1'),
      read('read', { id: 'A1-1' }),
    ];
    for (const text of reads()) expect(text).toContain(SAYS);
    expect(line(read('list', { what: 'artifacts' }), 'A2-1')).not.toContain(SAYS);
    expect(read('read', { id: 'A2-1' })).not.toContain(SAYS);
    t.asked(['A1-1']);
    // Asked to review it, they still have not opened it.
    expect(reads()[0]).toMatch(new RegExp(`waiting for the user · ${SAYS}`));
    await t.w.tick(60_000);
    t.w.coordinators.markArtifactOpened(t.id, 1, 1);
    for (const text of reads()) expect(text).not.toContain(SAYS);
  });

  // Seen with a real Router: asked whether the user had looked at a file, it read no more that they had not, and could
  // not tell what that meant.
  it('says of the file itself that they opened it, of that version alone; not of what was there before this was recorded', async () => {
    const t = await reviewWorld();
    await submitPage(t, pageOf());
    await submitPage(t, pageOf(item('C2', 'not_checked')));
    await t.submit('notes.md');
    const opened = (id: string) => {
      const result = t.w.call(t.id, 'read', { id });
      return result.ok ? /^opened: (.*)$/m.exec(result.text)?.[1] : null;
    };
    await t.w.tick(60_000);
    t.w.coordinators.markArtifactOpened(t.id, 1, 1);
    expect(['A1-1', 'A1-2', 'A2-1'].map(opened)).toEqual(['opened by the user', SAYS, undefined]);
    t.w.coordinators.markArtifactOpened(t.id, 1, 2);
    expect(opened('A1-2')).toBe('opened by the user');
    // As the migration left what was submitted before.
    t.w.db
      .update(crdArtifacts)
      .set({ openedAt: sql`${crdArtifacts.createdAt}` })
      .run();
    expect(['A1-1', 'A1-2', 'A2-1'].map(opened)).toEqual([undefined, undefined, undefined]);
  });

  // Seen with a real Worker: told both, it asked the user again about what they had approved.
  it.each(['lgtm', 'read', 'comments'] as const)(
    'does not say so of a version the user gave %s on, only of one after it',
    async (how) => {
      const t = await reviewWorld();
      await submitPage(t, how === 'lgtm' ? planPageOf() : pageOf());
      t.asked(['A1-1']);
      if (how === 'lgtm') t.lgtm('A1-1');
      else if (how === 'read') t.markRead('A1-1');
      else t.comment('A1-1');
      const read = (tool: string, args: unknown) => {
        const result = t.w.call(t.id, tool, args);
        return result.ok ? result.text : '';
      };
      expect(read('list', { what: 'artifacts' })).not.toContain(SAYS);
      expect(read('read', { id: 'A1-1' })).not.toContain(SAYS);
      await submitPage(t, how === 'lgtm' ? planPageOf(item('C2', 'planned')) : pageOf(item('C2', 'not_checked')));
      expect(read('list', { what: 'artifacts' })).toContain(SAYS);
      expect(read('read', { id: 'A1-2' })).toContain(SAYS);
    },
  );
});
