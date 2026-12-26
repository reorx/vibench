import { describe, expect, it } from '@vibench/test-kit';
import { BUILTIN_PREFERENCE_YAML } from '../../prompts/src/coordinator/builtin-preference.ts';
import { effectivePreference } from '../src/preference/effective.ts';
import { crdWorktrees, type EntryRow } from '../src/schema.ts';
import { updateCoordinator } from '../src/store.ts';
import { worktreeWorld } from './support/worktree-world.ts';
import { WORKTREE_ROOT } from './support/worktrees.ts';

// What the system does with worktrees nobody uses (kb/plans/2026-12-25-coordinator-worktrees.md「系统定期回收没人用的」): the
// merged and clean ones are removed after a while, of the others the Router is told once.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const AT = `${WORKTREE_ROOT}/app/export-page`;

/** The quiet and other clocks are not what is told here. */
async function world() {
  const made = await worktreeWorld({ clocks: [] });
  const { w, id } = made;
  const events = (event: string, of = id): EntryRow[] => w.thread(of).filter((e) => e.content.event === event);
  const started = new Set<string>();
  /** The Routers end their turns, those that this woke too: one that never does loses its session. */
  const answered = async () => {
    for (const { id: of, status, routerState } of w.coordinators.list()) {
      if (status !== 'open' || routerState !== 'processing') continue;
      if (!started.has(w.current(of))) await w.started(of);
      started.add(w.current(of));
      await w.turn(of);
    }
  };
  /** Time goes by, a look at a time. */
  const passes = async (ms: number, every = HOUR) => {
    await answered();
    for (let left = ms; left > 0; left -= every) {
      await w.tick(Math.min(left, every));
      await answered();
    }
  };
  return { ...made, events, passes };
}

describe('a worktree nobody uses', () => {
  it('starts seven days at archive even if only the cwd connects the Worker to it', async () => {
    const { w, id, git, does, openWorker, passes } = await world();
    await does('create_worktree', { name: 'export-page' });
    await openWorker('coder', { cwd: AT + '/src' });
    await passes(8 * DAY, DAY);
    expect(git.of('remove')).toEqual([]);
    w.say(id, 'archive it');
    await w.settle();
    await does('archive_worker', { name: 'coder' });
    await passes(7 * DAY - HOUR, DAY);
    expect(git.of('remove')).toEqual([]);
    await passes(2 * HOUR);
    expect(git.directories.has(AT)).toBe(false);
  });

  it('is removed after seven days when it is merged and clean, and the Router is told for its reference', async () => {
    const { w, git, id, does, openWorker, row, events, passes } = await world();
    await openWorker('coder', { new_worktree: 'export-page' });
    git.work('vibench/export-page', { tmp: true });
    await does('archive_worker', { name: 'coder' });
    await passes(7 * DAY - HOUR);
    expect(git.directories.has(AT)).toBe(true);
    // Nothing is asked of the device before the time has come.
    const looked = git.of('status').length;
    expect(looked).toBeLessThan(3);
    await passes(2 * HOUR);
    expect(git.directories.has(AT)).toBe(false);
    expect(row('export-page')).toMatchObject({ recycledBy: 'system', branchDeleted: true });
    const kept = row('export-page')!.preservedPath;
    expect(kept).toMatch(/-export-page$/);
    expect(events('worktree_recycled')).toMatchObject([
      {
        expects: 'info',
        content: { name: 'export-page', branch: 'vibench/export-page', branchDeleted: true, preservedPath: kept },
      },
    ]);
    expect(events('worktree_idle')).toEqual([]);
    expect(w.logs.filter((l) => l.level === 'error')).toEqual([]);
    expect(w.coordinator(id).status).toBe('open');
  });

  it.each([
    ['commits that are not merged', { ahead: 2 }],
    ['uncommitted files', { dirty: 1 }],
  ])('with %s stays: the Router is told once, and reads of it in the Status until it is settled', async (_, work) => {
    const { git, does, row, events, passes } = await world();
    await does('create_worktree', { name: 'export-page' });
    git.work('vibench/export-page', work);
    expect(await does('read_status', {})).not.toContain('Worktrees nobody uses');
    await passes(7 * DAY + 2 * HOUR);
    expect(events('worktree_idle')).toMatchObject([
      { expects: 'act', content: { name: 'export-page', path: AT, seen: work } },
    ]);
    expect(git.of('remove')).toEqual([]);
    const status = await does('read_status', {});
    expect(status).toContain('Worktrees nobody uses');
    expect(status).toContain(`export-page ${AT} · vibench/export-page`);
    await passes(8 * DAY, 6 * HOUR);
    expect(events('worktree_idle')).toHaveLength(1);
    // Merged since: the system sees to it.
    git.work('vibench/export-page', { ahead: 0, dirty: 0 });
    await passes(2 * HOUR);
    expect(row('export-page')?.recycledBy).toBe('system');
    expect(await does('read_status', {})).not.toContain('Worktrees nobody uses');
  });

  it('several found at once are told of together, and only to one Coordinator', async () => {
    const { git, open, does, events, passes } = await world();
    const second = await open('Second');
    for (const name of ['one', 'two', 'three']) {
      await does('create_worktree', { name });
      git.work(`vibench/${name}`, { ahead: 1 });
    }
    await passes(7 * DAY + 2 * HOUR);
    const told = events('worktree_idle');
    expect(told.map((e) => e.content.name).toSorted()).toEqual(['one', 'three', 'two']);
    expect(new Set(told.map((e) => e.inBatch)).size).toBe(1);
    expect(events('worktree_idle', second)).toEqual([]);
    expect(await does('read_status', {})).toContain('Worktrees nobody uses');
    expect(await does('read_status', {}, { of: second })).not.toContain('Worktrees nobody uses');
  });

  it('a Worker of it that is brought back uses it again', async () => {
    const { w, git, id, does, openWorker, row, events, passes } = await world();
    await openWorker('coder', { new_worktree: 'export-page' });
    git.work('vibench/export-page', { ahead: 1 });
    await does('archive_worker', { name: 'coder' });
    await passes(7 * DAY + 2 * HOUR, 6 * HOUR);
    expect(await does('read_status', {})).toContain('Worktrees nobody uses');
    w.coordinators.say(id, 'go on', { to: 'coder', reactivate: true });
    expect(await does('read_status', {})).not.toContain('Worktrees nobody uses');
    await passes(HOUR);
    expect(row('export-page')?.idleNoticedAt).toBeNull();
    await does('archive_worker', { name: 'coder' });
    await passes(7 * DAY + 2 * HOUR, 6 * HOUR);
    expect(events('worktree_idle')).toHaveLength(2);
  });

  it('used again it is told of again only when it was idle as long once more', async () => {
    const { git, does, openWorker, row, events, passes } = await world();
    await does('create_worktree', { name: 'export-page' });
    git.work('vibench/export-page', { ahead: 1 });
    await passes(7 * DAY + 2 * HOUR);
    expect(row('export-page')?.idleNoticedAt).not.toBeNull();
    await openWorker('coder', { worktree: 'export-page' });
    expect(row('export-page')?.idleNoticedAt).toBeNull();
    await passes(8 * DAY, 6 * HOUR);
    expect(await does('read_status', {})).not.toContain('Worktrees nobody uses');
    await does('archive_worker', { name: 'coder' });
    await passes(6 * DAY, 6 * HOUR);
    expect(events('worktree_idle')).toHaveLength(1);
    await passes(DAY + 2 * HOUR);
    expect(events('worktree_idle')).toHaveLength(2);
  });

  it('stays while a Worker that is not archived has to do with it, of any open Coordinator', async () => {
    const { w, git, id, open, does, openWorker, passes } = await world();
    await openWorker('coder', { new_worktree: 'export-page' });
    await does('archive_worker', { name: 'coder' });
    const second = await open('Second');
    await openWorker('checker', {}, second);
    await does('use_worktree', { name: 'export-page' }, { of: second, as: 'checker' });
    const looked = git.of('status').length;
    await passes(9 * DAY, 6 * HOUR);
    expect(git.directories.has(AT)).toBe(true);
    expect(git.of('status').length).toBe(looked);
    w.coordinators.end(second);
    await passes(6 * DAY, 6 * HOUR);
    expect(git.directories.has(AT)).toBe(true);
    await passes(DAY + 2 * HOUR);
    expect(git.directories.has(AT)).toBe(false);
    expect(w.thread(id).filter((e) => e.content.event === 'worktree_recycled')).toHaveLength(1);
    expect(w.thread(second).filter((e) => e.content.event === 'worktree_recycled')).toEqual([]);
  });

  it('is told to the Coordinator that made it, else the last open one that used it, else to none', async () => {
    const { w, git, id, open, does, openWorker, row, events, passes } = await world();
    await does('create_worktree', { name: 'export-page' });
    git.work('vibench/export-page', { ahead: 1 });
    const second = await open('Second');
    await openWorker('checker', {}, second);
    await does('use_worktree', { name: 'export-page' }, { of: second, as: 'checker' });
    await does('archive_worker', { name: 'checker' }, { of: second });
    w.coordinators.end(id);
    await passes(7 * DAY + 2 * HOUR, 6 * HOUR);
    expect(events('worktree_idle')).toEqual([]);
    expect(events('worktree_idle', second)).toHaveLength(1);
    expect(await does('read_status', {}, { of: second })).toContain('Worktrees nobody uses');
    // None is open: nobody is told, and the first to be open again is.
    w.db.update(crdWorktrees).set({ idleNoticedAt: null }).run();
    w.coordinators.end(second);
    await passes(DAY, 6 * HOUR);
    expect(row('export-page')?.idleNoticedAt).toBeNull();
    w.coordinators.reopen(id);
    await passes(2 * HOUR);
    expect(events('worktree_idle')).toHaveLength(1);
  });

  it('is removed with nobody to tell when every Coordinator is ended', async () => {
    const { w, git, id, does, row, passes } = await world();
    await does('create_worktree', { name: 'export-page' });
    w.coordinators.end(id);
    const before = w.thread(id).length;
    await passes(7 * DAY + 2 * HOUR, 6 * HOUR);
    expect(git.directories.has(AT)).toBe(false);
    expect(row('export-page')?.recycledBy).toBe('system');
    expect(w.thread(id).length).toBe(before);
  });
});

describe('the looks at it', () => {
  it('wait an hour from one to the next, and while the device is away nothing happens', async () => {
    const { git, does, events, passes } = await world();
    await does('create_worktree', { name: 'export-page' });
    git.work('vibench/export-page', { ahead: 1 });
    await passes(7 * DAY - HOUR);
    const looked = git.of('status').length;
    git.fail('status', 'dispatcher_offline');
    const minute = HOUR / 60;
    await passes(HOUR + 59 * minute, minute);
    expect(git.of('status').length).toBe(looked + 1);
    expect(events('worktree_idle')).toEqual([]);
    await passes(minute);
    expect(git.of('status').length).toBe(looked + 2);
    expect(events('worktree_idle')).toHaveLength(1);
  });

  it('a removal that fails is why it is still there, and is tried again an hour later', async () => {
    const { git, does, row, passes } = await world();
    await does('create_worktree', { name: 'export-page' });
    git.fail('remove', 'git_failed', 'the directory is busy');
    await passes(7 * DAY + 30 * 60_000, 30 * 60_000);
    expect(git.of('remove')).toHaveLength(1);
    expect(row('export-page')).toMatchObject({ recycledAt: null, problem: 'the directory is busy' });
    await passes(HOUR, 30 * 60_000);
    expect(git.of('remove')).toHaveLength(2);
    expect(row('export-page')?.recycledBy).toBe('system');
  });

  it('one that somebody begins to use while it is looked at stays', async () => {
    const { w, git, does, openWorker, row, passes } = await world();
    await does('create_worktree', { name: 'export-page' });
    await passes(7 * DAY - HOUR);
    git.hold('status');
    await w.tick(2 * HOUR);
    await openWorker('coder', { worktree: 'export-page' });
    git.release('status');
    await w.settle();
    expect(git.of('remove')).toEqual([]);
    expect(row('export-page')?.recycledAt).toBeNull();
  });

  it('one round at a time: a slow device is not asked twice', async () => {
    const { w, git, does, passes } = await world();
    await does('create_worktree', { name: 'one' });
    await does('create_worktree', { name: 'two' });
    await passes(7 * DAY - HOUR);
    git.hold('status');
    const looked = git.of('status').length;
    await w.tick(2 * HOUR);
    await passes(HOUR / 2, HOUR / 6);
    expect(git.of('status').length).toBe(looked + 1);
    git.release('status');
    await w.settle();
    expect(git.directories.size).toBe(0);
  });
});

describe('recycle_after of the file', () => {
  it('is how long it stays, by the file of the Coordinator that made it', async () => {
    const { w, git, id, does, row, passes } = await world();
    const builtin = effectivePreference([], { builtin: BUILTIN_PREFERENCE_YAML, catalog: {}, appliedAt: 'today' });
    updateCoordinator(w.db, id, { preference: { ...builtin, worktrees: { recycleAfterMs: 2 * HOUR } } });
    await does('create_worktree', { name: 'export-page' });
    await passes(HOUR);
    expect(git.directories.has(AT)).toBe(true);
    await passes(2 * HOUR);
    expect(row('export-page')?.recycledBy).toBe('system');
  });
});
