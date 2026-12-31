import { describe, expect, it } from '@vibench/test-kit';
import { WorkRuleError } from '../src/refusal.ts';
import { recordWorktreeUse } from '../src/store.ts';
import { makeWorktree, observeWorktree, removeWorktree, restoreWorktree } from '../src/worktrees/device.ts';
import { usesOf, worktreeKey, worktreeRow } from '../src/worktrees/records.ts';
import { testCtx } from './support/worker.ts';
import { seam } from './support/world.ts';
import { FakeWorktrees, WORKTREE_ROOT } from './support/worktrees.ts';

// Making, taking on, bringing back, looking at and removing a worktree (src/worktrees/device.ts,
// kb/plans/2026-12-25-coordinator-worktrees.md), with no tool in between.

const AT = `${WORKTREE_ROOT}/app/announce`;

async function world() {
  const git = new FakeWorktrees();
  const w = await seam({ worktrees: git });
  const ctx = testCtx(w);
  const id = w.create({ title: 'First' });
  const make = (
    name: string,
    more: { by?: string; id?: string } & Partial<Parameters<typeof makeWorktree>[2]> = {},
  ) => {
    const { by = 'router', id: of = id, ...request } = more;
    return makeWorktree(ctx, { coordinator: w.coordinator(of), by }, { name, ...request });
  };
  const key = (name: string) => worktreeKey(w.coordinator(id), name);
  const row = (name: string) => worktreeRow(w.db, key(name));
  const remove = (name: string, discard = false) => removeWorktree(ctx, key(name), { by: id, discard, may: () => {} });
  return { w, git, ctx, id, make, key, row, remove };
}

/** The refusal a promise is turned away with. */
const refusal = (made: Promise<unknown>) =>
  made.then(
    () => expect.unreachable('not refused'),
    (error: unknown) => {
      if (!(error instanceof WorkRuleError)) throw error;
      return error.reason;
    },
  );

it('follows deleted targets including recycled records and restores even after the branch is gone', async () => {
  const { git, make, remove, row, ctx, key } = await world();
  await make('release');
  await make('next', { base: 'vibench/release' });
  await make('page', { base: 'vibench/next' });
  await remove('next');
  await remove('release');
  await observeWorktree(ctx, key('page'));
  expect(row('page')).toMatchObject({ target: 'master', observation: { integrated: true } });
  git.branches.set('old', { ahead: 0 });
  await make('again', { base: 'old' });
  await remove('again');
  git.branches.delete('old');
  await restoreWorktree(ctx, key('again'));
  expect(row('again')).toMatchObject({ target: 'master', recycledAt: null });
});

it('a cycle stops without comparing to itself or treating an unmerged commit as merged', async () => {
  const { w, ctx, git, make, row, key } = await world();
  await make('first');
  await make('second', { base: 'vibench/first' });
  w.db.run("UPDATE crd_worktrees SET target = 'vibench/second' WHERE name='first'");
  git.work('vibench/second', { ahead: 1 });
  const before = git.of('status').length;
  await observeWorktree(ctx, key('second'), true);
  expect(
    git
      .of('status')
      .slice(before)
      .map((p) => p.target),
  ).toEqual(['vibench/first', 'master']);
  expect(row('second')).toMatchObject({ target: 'vibench/first', observation: { integrated: false } });
});

describe('makeWorktree', () => {
  it('makes it at the place the device gives its branch, records who made it and looks at it once', async () => {
    const { w, git, id, make, key, row } = await world();
    const made = await make('announce', { task: 3 });
    expect(made.how).toBe('new');
    expect(git.of('create')).toEqual([{ repoPath: '/work/app', branch: 'vibench/announce', mode: 'new' }]);
    expect(row('announce')).toMatchObject({
      deviceId: 'mac',
      repoPath: '/work/app',
      path: AT,
      branch: 'vibench/announce',
      target: 'master',
      adopted: false,
      coordinatorId: id,
      createdBy: 'router',
      task: 3,
      recycledAt: null,
      observation: { exists: true, ahead: 0, dirty: 0, integrated: true },
      observedAt: w.clock.now().toISOString(),
    });
    expect(usesOf(w.db, key('announce'))).toMatchObject([{ coordinatorId: id, worker: 'router', how: 'created' }]);
  });

  it('starts from the branch given', async () => {
    const { git, make } = await world();
    git.branches.set('release', { ahead: 0 });
    expect((await make('announce', { base: 'release' })).row.target).toBe('release');
  });

  it('refuses a name that is no name or is taken, and a directory that is no repository, asking the device nothing', async () => {
    const { w, git, id, make } = await world();
    await make('announce', { by: 'coder' });
    const asked = git.calls.length;
    const second = w.create({ title: 'Second' });
    expect(await refusal(make('t160'))).toEqual({ kind: 'worktree_name' });
    expect(await refusal(make('announce'))).toMatchObject({
      kind: 'worktree_exists',
      madeBy: { who: 'coder', coordinator: null },
      caller: 'router',
    });
    expect(await refusal(make('announce', { id: second, by: 'checker' }))).toMatchObject({
      kind: 'worktree_exists',
      madeBy: { who: 'coder', coordinator: { id, title: 'First' } },
      caller: 'worker',
    });
    git.git = false;
    expect(await refusal(make('other'))).toEqual({ kind: 'worktree_unavailable' });
    expect(git.calls.length).toBe(asked);
  });

  it('two Coordinators at once: the first recorded has made it, the other is told whose it is', async () => {
    const { w, git, id, make, row } = await world();
    const second = w.create({ title: 'Second' });
    git.hold('create');
    const first = make('announce');
    const other = refusal(make('announce', { id: second }));
    await w.settle();
    git.release('create');
    expect((await first).how).toBe('new');
    expect(await other).toMatchObject({ kind: 'worktree_exists', madeBy: { coordinator: { id } } });
    expect(git.of('create').length).toBe(1);
    expect(row('announce')?.coordinatorId).toBe(id);
  });

  it('takes on what was made by hand by the same rule, with the work on it', async () => {
    const { git, make, row } = await world();
    git.add(AT, 'vibench/announce', { ahead: 2 });
    const made = await make('announce');
    expect(made.how).toBe('adopted');
    expect(git.of('create').map((order) => order.mode)).toEqual(['new', 'restore']);
    expect(row('announce')).toMatchObject({ adopted: true, path: AT, observation: { ahead: 2 } });
  });

  it('takes on one made elsewhere by its path and branch, and makes none there', async () => {
    const { git, make, row } = await world();
    git.add('/code/app-t160', 't160-page');
    expect((await make('page', { existing: { path: '/code/app-t160/', branch: 't160-page' } })).how).toBe('adopted');
    expect(row('page')).toMatchObject({ path: '/code/app-t160', branch: 't160-page', adopted: true });

    const at = (path: string, branch = 'x') => refusal(make('other', { existing: { path, branch } }));
    expect(await at('/code/nothing')).toEqual({ kind: 'worktree_not_there', path: '/code/nothing' });
    expect(await at('/work/app', 'master')).toEqual({ kind: 'worktree_project_dir' });
    expect(await at('app-t160')).toEqual({ kind: 'worktree_relative' });
    // Recorded already, as another name.
    expect(await at('/code/app-t160', 't160-page')).toEqual({
      kind: 'worktree_taken',
      path: '/code/app-t160',
      name: 'page',
    });
    // Another branch is checked out there.
    expect(await at('/code/app-t160', 'master')).toMatchObject({ kind: 'worktree_failed', action: 'make' });
    expect(git.directories.size).toBe(1);
    expect(row('other')).toBeUndefined();
  });

  it('brings a recycled one back at its path, on its branch when that was kept, for whoever asks now', async () => {
    const { w, git, id, make, key, row, remove } = await world();
    git.add('/code/app-t160', 't160-page', { ahead: 3 });
    await make('page', { existing: { path: '/code/app-t160', branch: 't160-page' }, by: 'coder', task: 1 });
    await remove('page');
    expect(row('page')).toMatchObject({ recycledBy: id, branchDeleted: false });
    const second = w.create({ title: 'Second' });
    w.clock.advance(1000);
    const back = await make('page', { id: second });
    expect(back.how).toBe('restored');
    expect(git.of('create').at(-1)).toEqual({
      repoPath: '/work/app',
      path: '/code/app-t160',
      branch: 't160-page',
      base: 'master',
      mode: 'restore',
    });
    expect(row('page')).toMatchObject({
      coordinatorId: second,
      createdBy: 'router',
      task: null,
      recycledAt: null,
      recycledBy: null,
      branchDeleted: null,
      observation: { ahead: 3 },
    });
    expect(usesOf(w.db, key('page')).map((use) => [use.coordinatorId, use.worker])).toEqual([
      [id, 'coder'],
      [second, 'router'],
    ]);
  });

  it('makes the branch of a recycled one anew when it was merged and deleted', async () => {
    const { git, make, row, remove } = await world();
    await make('announce');
    await remove('announce');
    expect(row('announce')).toMatchObject({ branchDeleted: true });
    expect(git.branches.has('vibench/announce')).toBe(false);
    expect((await make('announce')).how).toBe('restored');
    expect(row('announce')).toMatchObject({ path: AT, recycledAt: null, observation: { ahead: 0 } });
  });

  it('brings back one whose directory somebody deleted, once it was looked at', async () => {
    const { git, ctx, make, key } = await world();
    await make('announce');
    git.directories.delete(AT);
    await observeWorktree(ctx, key('announce'));
    expect((await make('announce')).how).toBe('restored');
    expect(git.directories.has(AT)).toBe(true);
  });

  it('what the device refuses is why, and is kept only of one that is recorded', async () => {
    const { git, make, row, remove } = await world();
    git.fail('create', 'worktree_no_target', 'the repository is not on a branch');
    expect(await refusal(make('announce'))).toMatchObject({
      kind: 'worktree_failed',
      action: 'make',
      problem: 'the repository is not on a branch',
    });
    expect(row('announce')).toBeUndefined();
    await make('announce');
    await remove('announce');
    git.fail('create', 'worktree_path_exists', 'path is occupied');
    expect(await refusal(make('announce'))).toMatchObject({ action: 'bring back' });
    expect(row('announce')).toMatchObject({ problem: 'path is occupied', recycledAt: expect.any(String) });
  });
});

describe('observeWorktree', () => {
  it('records what git says; nothing while the device is away; why it failed until it does not', async () => {
    const { w, git, ctx, make, key, row } = await world();
    await make('announce');
    const first = row('announce')!.observedAt;
    git.work('vibench/announce', { ahead: 2, dirty: 1 });
    w.clock.advance(60_000);
    git.fail('status', 'dispatcher_offline');
    expect((await observeWorktree(ctx, key('announce')))!.seen).toBeNull();
    expect(row('announce')).toMatchObject({ observedAt: first, problem: null, observation: { ahead: 0 } });
    git.fail('status', 'git_failed', 'cannot count commits');
    expect((await observeWorktree(ctx, key('announce')))!.seen).toBeNull();
    expect(row('announce')).toMatchObject({ observedAt: first, problem: 'cannot count commits' });
    expect((await observeWorktree(ctx, key('announce')))!.seen).toMatchObject({ ahead: 2, dirty: 1 });
    expect(row('announce')).toMatchObject({ observedAt: w.clock.now().toISOString(), problem: null });
  });
});

describe('removeWorktree', () => {
  it('copies its tmp/ to the project by the day and its name; the branch goes when it is merged', async () => {
    const { w, git, id, make, row, remove } = await world();
    await make('announce');
    git.work('vibench/announce', { tmp: true });
    const day = w.clock.now().toISOString().slice(0, 10);
    await remove('announce');
    expect(git.copied).toEqual(new Map([[`/work/app/tmp/${day}-announce`, AT]]));
    expect(row('announce')).toMatchObject({
      recycledAt: w.clock.now().toISOString(),
      recycledBy: id,
      branchDeleted: true,
      preservedPath: `/work/app/tmp/${day}-announce`,
    });
  });

  it('refuses what is not committed unless it may be lost, and what the caller refuses', async () => {
    const { git, ctx, make, key, row, remove } = await world();
    await make('announce');
    git.work('vibench/announce', { dirty: 2 });
    expect(await refusal(remove('announce'))).toEqual({ kind: 'worktree_dirty', name: 'announce', files: ' M a.ts' });
    expect(row('announce')?.recycledAt).toBeNull();
    const may = () => {
      throw new WorkRuleError({ kind: 'worktree_removing', name: 'announce' });
    };
    const asked = git.of('remove').length;
    expect(await refusal(removeWorktree(ctx, key('announce'), { by: 'x', discard: true, may }))).toMatchObject({
      kind: 'worktree_removing',
    });
    expect(git.of('remove').length).toBe(asked);
    await remove('announce', true);
    expect(git.directories.size).toBe(0);
    expect(await refusal(remove('announce'))).toEqual({ kind: 'worktree_removed', name: 'announce' });
  });

  it('nobody begins to use it meanwhile, and one brought back waits for it to be gone', async () => {
    const { w, git, ctx, make, key, row, remove } = await world();
    await make('announce');
    git.hold('remove');
    const gone = remove('announce');
    await w.settle();
    expect(ctx.worktrees.removing.size).toBe(1);
    const back = make('announce', { by: 'coder' }).catch((error: unknown) => error);
    await w.settle();
    expect(git.of('create').length).toBe(1);
    git.release('remove');
    await gone;
    expect(ctx.worktrees.removing.size).toBe(0);
    expect(await back).toMatchObject({ how: 'restored' });
    expect(row('announce')).toMatchObject({ createdBy: 'coder', recycledAt: null });
    expect(ctx.worktrees.queues.size).toBe(0);
  });
});

describe('restoreWorktree', () => {
  it('brings it back as it was, whoever made it; one that is there stays as it is', async () => {
    const { git, ctx, id, make, key, row, remove } = await world();
    await make('announce', { by: 'coder', task: 2 });
    await restoreWorktree(ctx, key('announce'));
    expect(git.of('create').length).toBe(1);
    git.work('vibench/announce', { ahead: 1 });
    await remove('announce');
    await restoreWorktree(ctx, key('announce'));
    expect(row('announce')).toMatchObject({ coordinatorId: id, createdBy: 'coder', task: 2, recycledAt: null });
    expect(git.directories.get(AT)).toMatchObject({ branch: 'vibench/announce' });
  });

  it('says why it cannot, and stays recycled', async () => {
    const { git, ctx, make, key, row, remove } = await world();
    await make('announce');
    await remove('announce');
    git.add(AT, 'something-else');
    expect(await refusal(restoreWorktree(ctx, key('announce')))).toMatchObject({
      kind: 'worktree_failed',
      action: 'bring back',
    });
    expect(row('announce')?.recycledAt).not.toBeNull();
  });
});

describe('recordWorktreeUse', () => {
  it('ends the word that nobody uses it', async () => {
    const { w, id, make, key, row } = await world();
    await make('announce');
    w.db.run("UPDATE crd_worktrees SET idle_noticed_at = 't'");
    const { deviceId, repoPath } = key('announce');
    recordWorktreeUse(w.db, {
      deviceId,
      repoPath,
      worktree: 'announce',
      coordinatorId: id,
      worker: 'coder',
      how: 'used',
      at: 't2',
    });
    expect(row('announce')?.idleNoticedAt).toBeNull();
  });
});
