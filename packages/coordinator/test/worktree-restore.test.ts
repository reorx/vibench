import { describe, expect, it } from '@vibench/test-kit';
import { CoordinatorsError } from '../src/host.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { worktreeWorld } from './support/worktree-world.ts';
import { WORKTREE_ROOT } from './support/worktrees.ts';

// A session whose worktree was recycled goes on only once that is back at its path
// (kb/plans/2026-12-25-coordinator-worktrees.md「重新启用 Worker、重新打开 Coordinator」). The host asks for it before it
// reactivates the Worker or reopens the Coordinator, which are synchronous.

const AT = `${WORKTREE_ROOT}/app/export-page`;

async function world() {
  const made = await worktreeWorld({ clocks: [] });
  const { w, id, openWorker, does } = made;
  await openWorker('coder', { new_worktree: 'export-page' });
  const session = currentSession(w.db, id, 'coder')!.sessionId;
  const refusal = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      if (error instanceof CoordinatorsError) return { refusal: error.refusal, message: error.message };
      throw error;
    }
    throw new Error('it was not refused');
  };
  return {
    ...made,
    session,
    refusal,
    again: () => w.coordinators.say(id, 'go on', { to: 'coder', reactivate: true }),
    recycled: async () => {
      await does('archive_worker', { name: 'coder' });
      await does('remove_worktree', { name: 'export-page' });
    },
    events: (event: string) => w.thread(id).filter((e) => e.content.event === event),
  };
}

describe('a Worker brought back', () => {
  it.each(['worker', 'coordinator'])('restores by cwd before resuming the %s', async (what) => {
    const { w, id, git, openWorker, does } = await worktreeWorld({ clocks: [] });
    await openWorker('legacy', { cwd: AT + '/src' });
    const session = currentSession(w.db, id, 'legacy')!.sessionId;
    await w.started(id, { sessionId: session });
    await w.turn(id, { sessionId: session, reply: 'done' });
    await does('create_worktree', { name: 'export-page' });
    if (what === 'worker') await does('archive_worker', { name: 'legacy' });
    else w.coordinators.end(id);
    await w.tick(8 * 24 * 3_600_000);
    expect(git.directories.has(AT)).toBe(false);
    if (what === 'worker') {
      await w.coordinators.restoreWorkerWorktree(id, 'legacy');
      w.coordinators.say(id, 'go on', { to: 'legacy', reactivate: true });
    } else {
      await w.coordinators.restoreWorktrees(id);
      w.coordinators.reopen(id);
    }
    expect(git.directories.has(AT)).toBe(true);
    expect(currentSession(w.db, id, 'legacy')!.sessionId).toBe(session);
  });

  it('has its worktree back first, at its path and with its branch, and the same session', async () => {
    const { w, git, id, session, recycled, again, row, worker, events } = await world();
    git.work('vibench/export-page', { ahead: 2 });
    await recycled();
    await w.coordinators.restoreWorkerWorktree(id, 'coder');
    expect(git.directories.get(AT)).toMatchObject({ branch: 'vibench/export-page' });
    expect(row('export-page')).toMatchObject({ recycledAt: null, recycledBy: null, observation: { ahead: 2 } });
    again();
    await w.settle();
    expect(worker('coder')).toMatchObject({ status: 'active', cwd: AT, worktree: 'export-page' });
    expect(currentSession(w.db, id, 'coder')?.sessionId).toBe(session);
    expect(events('worker_reactivated')).toHaveLength(1);
  });

  it('stays archived while that cannot be brought back, and why is said', async () => {
    const { w, git, id, recycled, again, refusal, worker, row } = await world();
    await recycled();
    // Nobody asked for it yet.
    expect(refusal(again)).toMatchObject({ refusal: 'worktree_unavailable', message: expect.stringContaining(AT) });
    git.add(AT, 'something-else');
    const before = w.thread(id).length;
    await w.coordinators.restoreWorkerWorktree(id, 'coder');
    expect(refusal(again)).toMatchObject({
      refusal: 'worktree_unavailable',
      message: expect.stringContaining(`path is occupied: ${AT}`),
    });
    expect(worker('coder').status).toBe('archived');
    expect(w.thread(id).length).toBe(before);
    git.directories.delete(AT);
    await w.coordinators.restoreWorkerWorktree(id, 'coder');
    expect(row('export-page')?.problem).toBeNull();
    again();
    expect(worker('coder').status).toBe('active');
  });

  it('is not let into another directory that has the name now', async () => {
    const { w, git, id, does, recycled, again, refusal } = await world();
    await recycled();
    git.add('/code/elsewhere', 'elsewhere');
    await does('create_worktree', { name: 'export-page', existing: { path: '/code/elsewhere', branch: 'elsewhere' } });
    await w.coordinators.restoreWorkerWorktree(id, 'coder');
    expect(refusal(again)).toMatchObject({
      refusal: 'worktree_unavailable',
      message: expect.stringContaining('/code/elsewhere'),
    });
  });

  it('asks nothing of the device when its worktree is there, or it has none, or it is active', async () => {
    const { w, git, id, does, openWorker, again, worker } = await world();
    await openWorker('free');
    await does('archive_worker', { name: 'free' });
    await does('archive_worker', { name: 'coder' });
    const asked = git.calls.length;
    await w.coordinators.restoreWorkerWorktree(id, 'coder');
    await w.coordinators.restoreWorkerWorktree(id, 'free');
    again();
    w.coordinators.say(id, 'go on', { to: 'free', reactivate: true });
    await w.coordinators.restoreWorkerWorktree(id, 'coder');
    await w.coordinators.restoreWorkerWorktree(id, 'nobody');
    expect(git.calls.length).toBe(asked);
    expect([worker('coder').status, worker('free').status]).toEqual(['active', 'active']);
  });

  it('one whose directory somebody deleted by hand is brought back too', async () => {
    const { w, git, id, does, again, worker } = await world();
    await does('archive_worker', { name: 'coder' });
    git.directories.delete(AT);
    // A look finds it gone.
    await w.tick(8 * 24 * 3_600_000);
    await w.coordinators.restoreWorkerWorktree(id, 'coder');
    expect(git.directories.has(AT)).toBe(true);
    again();
    expect(worker('coder').status).toBe('active');
  });

  it('is not recycled again before it began', async () => {
    const { w, git, id, does, again } = await world();
    await does('archive_worker', { name: 'coder' });
    await w.tick(8 * 24 * 3_600_000);
    expect(git.directories.has(AT)).toBe(false);
    await w.tick(2 * 3_600_000);
    await w.coordinators.restoreWorkerWorktree(id, 'coder');
    await w.tick(60_000);
    expect(git.directories.has(AT)).toBe(true);
    again();
    await w.tick(8 * 24 * 3_600_000);
    expect(git.directories.has(AT)).toBe(true);
  });
});

describe('a Coordinator reopened', () => {
  it('has the worktrees of its Workers back, and no word of it', async () => {
    const { w, git, id, row, openWorker, does, events } = await world();
    await openWorker('gone', { new_worktree: 'old-page' });
    await does('archive_worker', { name: 'gone' });
    w.coordinators.end(id);
    await w.tick(8 * 24 * 3_600_000);
    expect([row('export-page')?.recycledBy, row('old-page')?.recycledBy]).toEqual(['system', 'system']);
    await w.coordinators.restoreWorktrees(id);
    w.coordinators.reopen(id);
    // Only those a Worker goes on in: an archived one has its own when it is brought back.
    expect([...git.directories.keys()]).toEqual([AT]);
    expect(events('worktree_restore_failed')).toEqual([]);
  });

  it('is open whatever comes of it, and the Router is told once of each that is not back', async () => {
    const { w, git, id, openWorker, events } = await world();
    await openWorker('checker', { worktree: 'export-page' });
    w.coordinators.end(id);
    await w.tick(8 * 24 * 3_600_000);
    git.fail('create', 'git_failed', 'no space left');
    await w.coordinators.restoreWorktrees(id);
    w.coordinators.reopen(id);
    expect(w.coordinator(id).status).toBe('open');
    expect(events('worktree_restore_failed')).toMatchObject([
      {
        expects: 'act',
        links: ['checker', 'coder'],
        content: { name: 'export-page', path: AT, workers: ['checker', 'coder'], problem: 'no space left' },
      },
    ]);
    // It is brought back by its name, as the Router was told.
    await w.settle();
    expect(git.directories.has(AT)).toBe(false);
  });
});
