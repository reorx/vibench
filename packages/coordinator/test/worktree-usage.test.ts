import { describe, expect, it } from '@vibench/test-kit';
import { answerable, idleSince, type RelatedUse, removalBlockers, safeToRecycle } from '../src/worktrees/usage.ts';
import type { WorktreeRow } from '../src/schema.ts';
import { workerWorktree } from '../src/worktrees/lines.ts';
import { containsCwd } from '../src/worktrees/records.ts';
import { fc } from './support/property.ts';

it('matches the directory and its descendants, never ancestors or similarly named siblings', () => {
  const part = fc.stringMatching(/^[a-zA-Z0-9 _-]{1,20}$/);
  const path = fc.array(part, { minLength: 1 }).map((parts) => '/' + parts.join('/'));
  fc.assert(
    fc.property(path, part, path, (parent, name, child) => {
      const root = parent + '/' + name;
      expect(containsCwd(root, root)).toBe(true);
      expect(containsCwd(root, root + child)).toBe(true);
      expect(containsCwd(root, parent)).toBe(false);
      expect(containsCwd(root, root + '-2' + child)).toBe(false);
    }),
  );
});

// Who uses a worktree and since when nobody does (kb/plans/2026-12-25-coordinator-worktrees.md「删除和定期回收」).

const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}T00:00:00.000Z`;
const row = { createdAt: day(1), coordinatorId: 'crd_1' };

function use(of: Partial<RelatedUse> & { ended?: string } = {}): RelatedUse {
  const { ended, ...rest } = of;
  return {
    coordinatorId: 'crd_1',
    worker: 'coder',
    how: 'used',
    at: day(2),
    archivedAt: null,
    coordinator: { title: null, open: ended === undefined, endedAt: ended ?? null },
    ...rest,
  };
}

describe('idleSince', () => {
  it('is null while a Worker that is not archived, of an open Coordinator, has to do with it', () => {
    expect(idleSince(row, [use()])).toBeNull();
    expect(
      idleSince(row, [use({ archivedAt: day(3) }), use({ worker: 'checker', coordinatorId: 'crd_2' })]),
    ).toBeNull();
  });

  it('counts from the latest of its making, the last use and the last Worker that stopped', () => {
    expect(idleSince(row, [])).toBe(day(1));
    // The Router that made it is no user.
    expect(idleSince(row, [use({ worker: 'router', how: 'created', at: day(1) })])).toBe(day(1));
    expect(idleSince(row, [use({ at: day(4), archivedAt: day(3) })])).toBe(day(4));
    expect(idleSince(row, [use({ archivedAt: day(5) }), use({ worker: 'checker', archivedAt: day(6) })])).toBe(day(6));
    // Not archived, but its Coordinator ended.
    expect(idleSince(row, [use({ ended: day(8) }), use({ worker: 'checker', archivedAt: day(6) })])).toBe(day(8));
    // Over with the first of the two; and the end of the Router that made it changes nothing.
    expect(idleSince(row, [use({ ended: day(8), archivedAt: day(6) })])).toBe(day(6));
    expect(idleSince(row, [use({ worker: 'router', how: 'created', at: day(1), ended: day(8) })])).toBe(day(1));
  });
});

describe('removalBlockers', () => {
  const names = (uses: RelatedUse[]) =>
    removalBlockers(uses, 'crd_1').map((u) => [u.coordinatorId, u.worker, u.opened]);

  it('are the active Workers opened in it, of any open Coordinator, and those of another one that only use it', () => {
    expect(names([use({ how: 'opened' })])).toEqual([['crd_1', 'coder', true]]);
    expect(names([use({ how: 'used' }), use({ how: 'created' })])).toEqual([]);
    expect(names([use({ coordinatorId: 'crd_2' }), use({ coordinatorId: 'crd_2', how: 'opened' })])).toEqual([
      ['crd_2', 'coder', true],
    ]);
    expect(names([use({ coordinatorId: 'crd_2', how: 'created' })])).toEqual([['crd_2', 'coder', false]]);
  });

  it('are none that is archived, in an ended Coordinator, or a Router', () => {
    expect(names([use({ how: 'opened', archivedAt: day(3) })])).toEqual([]);
    expect(names([use({ how: 'opened', coordinatorId: 'crd_2', ended: day(3) })])).toEqual([]);
    expect(names([use({ how: 'created', worker: 'router', coordinatorId: 'crd_2' })])).toEqual([]);
  });
});

describe('answerable', () => {
  it('is the open Coordinator that made it, else the open one that used it last, else nobody', () => {
    const made = (ended?: string) => use({ how: 'created', worker: 'router', at: day(1), ended });
    const second = use({ coordinatorId: 'crd_2', at: day(3) });
    const third = use({ coordinatorId: 'crd_3', at: day(4) });
    expect(answerable(row, [made(), second, third])).toBe('crd_1');
    expect(answerable(row, [made(day(5)), second, third])).toBe('crd_3');
    expect(answerable(row, [made(day(5)), second, use({ coordinatorId: 'crd_3', at: day(4), ended: day(6) })])).toBe(
      'crd_2',
    );
    expect(answerable(row, [made(day(5))])).toBeNull();
  });
});

describe('safeToRecycle', () => {
  const seen = (of: object) => ({
    exists: true,
    branchExists: true,
    head: null,
    ahead: 0,
    behind: 0,
    mergeBase: null,
    dirty: 0,
    wouldConflict: false,
    integrated: true,
    ...of,
  });

  it('only when all of it is committed and in its target, or nothing of it is left', () => {
    expect(safeToRecycle(seen({}))).toBe(true);
    expect(safeToRecycle(seen({ exists: false, dirty: null }))).toBe(true);
    expect(
      safeToRecycle(seen({ exists: false, dirty: null, branchExists: false, ahead: null, integrated: null })),
    ).toBe(true);
    expect(safeToRecycle(seen({ dirty: 1 }))).toBe(false);
    expect(safeToRecycle(seen({ ahead: 2, integrated: false }))).toBe(false);
    // Its branch or its target is gone: git cannot say.
    expect(safeToRecycle(seen({ branchExists: false, ahead: null, integrated: null }))).toBe(false);
    expect(safeToRecycle(seen({ ahead: null, integrated: null }))).toBe(false);
  });
});

describe('workerWorktree', () => {
  const seen = {
    exists: true,
    branchExists: true,
    head: { commit: 'made', subject: 'work', committedAt: day(2) },
    ahead: 0,
    behind: 0,
    mergeBase: 'made',
    dirty: 0,
    wouldConflict: false,
    integrated: true,
  };
  const at = '/vb/worktrees/app/page';
  const read = (of: Partial<WorktreeRow> = {}, cwd = at) =>
    workerWorktree(
      {
        name: 'page',
        path: at,
        branch: 'vibench/page',
        target: 'master',
        baseCommit: 'made',
        adopted: false,
        recycledAt: null,
        observation: seen,
        observedAt: day(3),
        ...of,
      } as WorktreeRow,
      cwd,
    );
  const head = (commit: string) => ({ ...seen.head, commit });

  it('is merged once something was committed on it, and before that neither merged nor not', () => {
    expect(read().integrated).toBeNull();
    expect(read({ observation: { ...seen, head: head('later') } }).integrated).toBe(true);
    expect(read({ observation: { ...seen, head: head('later'), ahead: 2, integrated: false } })).toMatchObject({
      ahead: 2,
      integrated: false,
    });
    // Of one taken on, or brought back with its commits, the commit it was recorded at says nothing.
    expect(read({ adopted: true }).integrated).toBe(true);
    expect(read({ observation: { ...seen, ahead: 2, integrated: false } }).integrated).toBe(false);
  });

  it('says that the directory of the session is gone, and that nothing was seen yet', () => {
    expect(read().state).toBe('active');
    expect(read({ observation: { ...seen, exists: false } }).state).toBe('missing');
    expect(read({ recycledAt: day(4), observation: { ...seen, exists: false } }).state).toBe('recycled');
    expect(read({}, '/vb/worktrees/app/before').state).toBe('recycled');
    expect(read({ observation: null, observedAt: null })).toEqual({
      name: 'page',
      branch: 'vibench/page',
      target: 'master',
      state: 'active',
      ahead: null,
      dirty: null,
      integrated: null,
      observedAt: null,
    });
  });
});
