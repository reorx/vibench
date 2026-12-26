import { describe, expect, it } from '@vibench/test-kit';
import { currentSession } from '../src/workers/sessions.ts';
import { worktreeWorld } from './support/worktree-world.ts';
import { WORKTREE_ROOT } from './support/worktrees.ts';

// Removing worktrees and leaving them (kb/plans/2026-12-25-coordinator-worktrees.md「删除和定期回收」): remove_worktree, and
// what archive_worker says of those a Worker leaves. What the system removes by itself is in worktree-recycle.test.ts.

const AT = `${WORKTREE_ROOT}/app/export-page`;
const refused = (text: string) => ({ ok: false, reason: expect.stringContaining(text) });

describe('remove_worktree', () => {
  it('counts old sessions by cwd across projects, including children but not sibling names', async () => {
    const { w, git, call, does, openWorker } = await worktreeWorld();
    const other = w.create({ title: 'Elsewhere', cwd: '/work/other' });
    w.say(other, 'go');
    await w.settle();
    await openWorker('outside', { cwd: AT + '-2' });
    await openWorker('before', { cwd: AT });
    await openWorker('child', { cwd: AT + '/src' }, other);
    git.add(AT, 'topic');
    await does('create_worktree', { name: 'export-page', existing: { path: AT, branch: 'topic' } });
    const no = await call('remove_worktree', { name: 'export-page', discard_uncommitted: true });
    expect(no).toMatchObject(refused('before'));
    expect(no).toMatchObject(refused('child'));
    expect(no).not.toMatchObject(refused('outside'));
    expect(await does('archive_worker', { name: 'before' })).toContain('Worktrees it leaves: export-page');
    expect(await call('remove_worktree', { name: 'export-page' })).toMatchObject(refused('Elsewhere'));
    w.coordinators.end(other);
    await does('remove_worktree', { name: 'export-page' });
  });

  it('registers cwd at the root just like worktree, once', async () => {
    const { id, does, openWorker, worker, start, uses } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    await openWorker('coder', { cwd: AT });
    expect(worker('coder').worktree).toBe('export-page');
    expect(start('coder').systemAppend).toContain('Your session runs in the git worktree');
    expect(uses('export-page')).toEqual([`${id}/coder:opened`, `${id}/router:created`]);
  });

  it('returns after 45 seconds but keeps the removal queued, protected and recorded', async () => {
    const { w, git, call, does, row } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    git.work('vibench/export-page', { tmp: true });
    git.hold('remove');
    const first = does('remove_worktree', { name: 'export-page' });
    await w.settle();
    expect(git.waitMs).toBe(45_000);
    git.elapsed();
    expect(await first).toContain('still being removed');
    expect(row('export-page')?.recycledAt).toBeNull();
    expect(await call('open_worker', { name: 'coder', message: 'go', cwd: AT })).toMatchObject(
      refused('is being removed'),
    );
    const second = call('remove_worktree', { name: 'export-page' });
    git.release('remove');
    expect(await second).toMatchObject(refused('is removed already'));
    expect(git.of('remove')).toHaveLength(1);
    expect(row('export-page')).toMatchObject({ branchDeleted: true, preservedPath: [...git.copied.keys()][0] });
  });

  it('distinguishes no reply from offline and records the retry', async () => {
    const { git, does, call, row } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    for (const code of ['dispatcher_offline', 'dispatcher_disconnected', 'command_timeout']) {
      git.fail('remove', code);
      const no = await call('remove_worktree', { name: 'export-page' });
      expect(no).toMatchObject(
        refused(code === 'dispatcher_offline' ? 'could not remove' : 'Call remove_worktree again'),
      );
      expect(row('export-page')?.problem).toBe(code);
    }
    await does('remove_worktree', { name: 'export-page' });
    expect(row('export-page')?.recycledAt).not.toBeNull();
  });

  it('does not write after close', async () => {
    const { w, git, call, does, row } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    git.hold('remove');
    const pending = call('remove_worktree', { name: 'export-page' });
    await w.settle();
    w.coordinators.close();
    git.release('remove');
    expect(await pending).toMatchObject(refused('stopping'));
    expect(row('export-page')?.recycledAt).toBeNull();
  });

  it('is the Router’s alone', async () => {
    const { w, id, openWorker } = await worktreeWorld();
    await openWorker('coder');
    const names = (sessionId: string) => w.coordinators.toolsFor({ coordinatorId: id, sessionId }).map((t) => t.name);
    expect(names(w.current(id))).toContain('remove_worktree');
    expect(names(currentSession(w.db, id, 'coder')!.sessionId)).not.toContain('remove_worktree');
  });

  it('removes one that is merged and clean, with its branch, and says where its tmp/ went', async () => {
    const { w, git, id, does, row } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    git.work('vibench/export-page', { tmp: true });
    const said = await does('remove_worktree', { name: 'export-page' });
    const kept = [...git.copied.keys()][0]!;
    expect(said).toBe(
      `Removed worktree export-page. Branch vibench/export-page is deleted. Its tmp/ was copied to ${kept}.`,
    );
    expect(kept).toMatch(/^\/work\/app\/tmp\/\d{4}-\d\d-\d\d-export-page$/);
    expect(row('export-page')).toMatchObject({ recycledBy: id, branchDeleted: true, preservedPath: kept });
    expect(git.directories.has(AT)).toBe(false);
    expect(await does('list', { what: 'worktrees' })).toBe('No worktrees.');
    // It is on the Thread as the Router's other writes are.
    expect(w.thread(id).at(-1)).toMatchObject({ kind: 'router.call', content: { tool: 'list' } });
    expect(w.thread(id).some((e) => e.content.tool === 'remove_worktree')).toBe(true);
  });

  it('keeps a branch that is not merged', async () => {
    const { git, does, row } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    git.work('vibench/export-page', { ahead: 2 });
    expect(await does('remove_worktree', { name: 'export-page' })).toContain(
      'Branch vibench/export-page is kept: not all of it is in master.',
    );
    expect(git.branches.has('vibench/export-page')).toBe(true);
    expect(git.directories.has(AT)).toBe(false);
    expect(row('export-page')).toMatchObject({ branchDeleted: false });
  });

  it('refuses uncommitted changes until they may be lost', async () => {
    const { git, call, does, row } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    git.work('vibench/export-page', { dirty: 1 });
    expect(await call('remove_worktree', { name: 'export-page' })).toMatchObject(refused('uncommitted changes'));
    expect(git.directories.has(AT)).toBe(true);
    expect(row('export-page')?.recycledAt).toBeNull();
    await does('remove_worktree', { name: 'export-page', discard_uncommitted: true });
    expect(git.directories.has(AT)).toBe(false);
  });

  it('refuses while a Worker has its session in it, and not for its own that only used it', async () => {
    const { git, call, does, openWorker } = await worktreeWorld();
    await openWorker('coder', { new_worktree: 'export-page' });
    await openWorker('checker');
    await does('use_worktree', { name: 'export-page' }, { as: 'checker' });
    const no = await call('remove_worktree', { name: 'export-page', discard_uncommitted: true });
    expect(no).toMatchObject(refused('Worker coder has its session in it'));
    expect(no).not.toMatchObject(refused('checker'));
    expect(git.of('remove')).toEqual([]);
    await does('archive_worker', { name: 'coder' });
    await does('remove_worktree', { name: 'export-page' });
    expect(git.directories.has(AT)).toBe(false);
  });

  it('any Coordinator of the project removes it, once no active Worker of another uses it', async () => {
    const { w, git, id, open, call, does, openWorker } = await worktreeWorld();
    await openWorker('coder');
    await does('create_worktree', { name: 'export-page' }, { as: 'coder' });
    const second = await open('Second');
    const no = await call('remove_worktree', { name: 'export-page' }, { of: second });
    expect(no).toMatchObject(refused('Worker coder of Coordinator'));
    expect(no).toMatchObject(refused('First'));
    expect(git.of('remove')).toEqual([]);
    w.coordinators.end(id);
    await w.settle();
    await does('remove_worktree', { name: 'export-page' }, { of: second });
    expect(git.directories.has(AT)).toBe(false);
  });

  it('refuses a name that nobody made, one that is gone, and says why the device could not', async () => {
    const { git, call, does, row } = await worktreeWorld();
    expect(await call('remove_worktree', { name: 'other' })).toMatchObject(refused('No worktree other is recorded'));
    await does('create_worktree', { name: 'export-page' });
    git.fail('remove', 'git_failed', 'the directory is busy');
    expect(await call('remove_worktree', { name: 'export-page' })).toMatchObject(refused('the directory is busy'));
    expect(row('export-page')).toMatchObject({ recycledAt: null, problem: 'the directory is busy' });
    await does('remove_worktree', { name: 'export-page' });
    expect(row('export-page')).toMatchObject({ problem: null });
    expect(await call('remove_worktree', { name: 'export-page' })).toMatchObject(refused('is removed already'));
  });

  it('nobody opens a Worker in it while it is being removed', async () => {
    const { w, git, call, does } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    git.hold('remove');
    const gone = call('remove_worktree', { name: 'export-page' });
    await w.settle();
    expect(await call('open_worker', { name: 'coder', message: 'go', worktree: 'export-page' })).toMatchObject(
      refused('is being removed'),
    );
    for (const cwd of [AT, AT + '/src'])
      expect(await call('open_worker', { name: 'coder', message: 'go', cwd })).toMatchObject(
        refused('is being removed'),
      );
    git.release('remove');
    expect(await gone).toMatchObject({ ok: true });
  });
});

describe('archive_worker', () => {
  it('leaves its worktrees, and says how each of them stands', async () => {
    const { git, does, openWorker, row } = await worktreeWorld();
    await openWorker('coder', { new_worktree: 'export-page' });
    await does('create_worktree', { name: 'import-page' }, { as: 'coder' });
    await does('create_worktree', { name: 'other' });
    git.work('vibench/export-page', { ahead: 2, dirty: 1 });
    // Archiving asks nothing of the device: it tells what was last seen.
    const seen = row('export-page')!;
    const asked = git.calls.length;
    const said = await does('archive_worker', { name: 'coder' });
    expect(git.calls.length).toBe(asked);
    expect(said).toContain('Worktrees it leaves: export-page: ');
    expect(said).toContain(`seen ${seen.observedAt}`);
    expect(said).toContain('import-page: ');
    expect(said).not.toContain('other: ');
    expect(git.directories.size).toBe(3);
  });

  it('says nothing of worktrees when it had none, or they are removed', async () => {
    const { does, openWorker } = await worktreeWorld();
    await openWorker('coder');
    await openWorker('checker');
    await does('create_worktree', { name: 'export-page' }, { as: 'checker' });
    await does('remove_worktree', { name: 'export-page' });
    expect(await does('archive_worker', { name: 'coder' })).not.toContain('orktree');
    expect(await does('archive_worker', { name: 'checker' })).not.toContain('orktree');
  });
});
