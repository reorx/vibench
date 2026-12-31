import { describe, expect, it } from '@vibench/test-kit';
import { crdTasks, crdWorktrees } from '../src/schema.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { worktreeWorld } from './support/worktree-world.ts';
import { WORKTREE_ROOT } from './support/worktrees.ts';

// The worktrees as the Router and the Workers handle them (kb/plans/2026-12-25-coordinator-worktrees.md「功能与交互」):
// making one, opening a Worker in one, using another's, and what the lists and reads say of them.

const AT = `${WORKTREE_ROOT}/app/export-page`;
const refused = (text: string) => ({ ok: false, reason: expect.stringContaining(text) });
const done = (text: string) => ({ ok: true, text: expect.stringContaining(text) });

describe('create_worktree', () => {
  it('the Router makes one: it is told where it is and how to open a Worker in it', async () => {
    const { id, call, row, uses } = await worktreeWorld();
    const made = await call('create_worktree', { name: 'export-page' });
    expect(made).toMatchObject(
      done(`Made worktree export-page: ${AT}, on branch vibench/export-page, started from master.`),
    );
    expect(made).toMatchObject(done('open_worker'));
    expect(row('export-page')).toMatchObject({ createdBy: 'router', path: AT, task: null });
    expect(uses('export-page')).toEqual([`${id}/router:created`]);
  });

  it('a Worker makes one, for the one Task it has not finished, and keeps its own directory', async () => {
    const { w, id, does, openWorker, row, uses, worker } = await worktreeWorld();
    await openWorker('coder', { new_task_title: 'Export', new_task_content: 'the page' });
    const made = await does('create_worktree', { name: 'export-page' }, { as: 'coder' });
    expect(made).toContain('Work in it by its path');
    expect(row('export-page')).toMatchObject({ createdBy: 'coder', task: 1 });
    expect(uses('export-page')).toEqual([`${id}/coder:created`]);
    expect(worker('coder')).toMatchObject({ cwd: '/work/app', worktree: null });
    // With a second Task it is not known which one it is for; it can say so.
    await does('create_task', { title: 'Import', content: 'the other' });
    await does('message_worker', { name: 'coder', message: 'also', task: 'T2' });
    await does('create_worktree', { name: 'one' }, { as: 'coder' });
    await does('create_worktree', { name: 'two', task: 'T2' }, { as: 'coder' });
    expect([row('one')?.task, row('two')?.task]).toEqual([null, 2]);
    // The call is on the Thread like its other writes.
    expect(
      w
        .thread(id)
        .filter((e) => e.kind === 'worker.call')
        .map((e) => e.content.tool),
    ).toEqual(Array(3).fill('create_worktree'));
  });

  it('refuses a name that is taken, whoever has it, with a readable reason and nothing asked of the device', async () => {
    const { git, id, open, call, openWorker, does } = await worktreeWorld();
    await openWorker('coder');
    await does('create_worktree', { name: 'export-page' }, { as: 'coder' });
    const asked = git.calls.length;
    expect(await call('create_worktree', { name: 'export-page' })).toMatchObject(refused('made by Worker coder. '));
    const second = await open('Second');
    const other = await call('create_worktree', { name: 'export-page' }, { of: second });
    expect(other).toMatchObject(refused(`made by Worker coder of Coordinator`));
    expect(other).toMatchObject(refused('First'));
    expect(other).toMatchObject(refused(id));
    expect(await call('create_worktree', { name: '160' })).toMatchObject(refused('Invalid worktree name'));
    expect(await call('create_worktree', { name: 'other', task: 'T9' })).toMatchObject(refused('T9'));
    expect(git.calls.length).toBe(asked);
  });

  it('says what the device could not do, and records the refusal and no worktree', async () => {
    const { w, git, id, call, row } = await worktreeWorld();
    git.fail('create', 'worktree_no_target', 'target branch does not exist: gone');
    expect(await call('create_worktree', { name: 'export-page', base: 'gone' })).toMatchObject(
      refused('target branch does not exist: gone'),
    );
    expect(row('export-page')).toBeUndefined();
    expect(w.thread(id).at(-1)).toMatchObject({ kind: 'router.call', rejected: true });
    expect(w.logs.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('a Router the user has stopped makes none', async () => {
    const { w, git, id, call } = await worktreeWorld();
    await w.started(id);
    w.coordinators.interruptRouter(id, w.batches(id).at(-1)!.n);
    expect((await call('create_worktree', { name: 'export-page' })).ok).toBe(false);
    expect(git.calls).toEqual([]);
  });

  it('takes on one made by hand and brings back one whose directory is gone, and says so', async () => {
    const { git, does, row } = await worktreeWorld();
    git.add(AT, 'vibench/export-page', { ahead: 2 });
    expect(await does('create_worktree', { name: 'export-page' })).toContain('was there already');
    git.add('/code/app-t160', 't160-page');
    const existing = { path: '/code/app-t160', branch: 't160-page' };
    expect(await does('create_worktree', { name: 'page', existing })).toContain('/code/app-t160, on branch t160-page');
    expect(row('page')).toMatchObject({ adopted: true, branch: 't160-page' });
  });
});

describe('open_worker', () => {
  it('new_worktree: the session starts in the new worktree, and the Worker is told where it is', async () => {
    const { id, call, worker, row, uses, start } = await worktreeWorld();
    const opened = await call('open_worker', {
      name: 'coder',
      message: 'go',
      new_worktree: 'export-page',
      new_task_title: 'Export',
      new_task_content: 'the page',
    });
    expect(opened).toMatchObject(done('Accepted coder'));
    expect(opened).toMatchObject(done(`Made worktree export-page: ${AT}`));
    expect(worker('coder')).toMatchObject({ cwd: AT, worktree: 'export-page' });
    expect(row('export-page')).toMatchObject({ createdBy: 'router', task: 1 });
    expect(uses('export-page')).toEqual([`${id}/coder:opened`, `${id}/router:created`]);
    expect(start('coder').cwd).toBe(AT);
    const append = start('coder').systemAppend;
    expect(append).toContain(`Your session runs in the git worktree export-page: ${AT}, on branch vibench/export-page`);
    expect(append).toContain('The project directory is /work/app');
  });

  it('worktree: a second Worker, also of another Coordinator, is opened in the same directory', async () => {
    const { id, open, openWorker, worker, uses } = await worktreeWorld();
    await openWorker('coder', { new_worktree: 'export-page' });
    await openWorker('checker', { worktree: 'export-page' });
    const second = await open('Second');
    await openWorker('taker', { worktree: 'export-page' }, second);
    expect(worker('checker')).toMatchObject({ cwd: AT, worktree: 'export-page' });
    expect(worker('taker', second)).toMatchObject({ cwd: AT, worktree: 'export-page' });
    expect(uses('export-page')).toEqual(
      [`${id}/checker:opened`, `${id}/coder:opened`, `${id}/router:created`, `${second}/taker:opened`].toSorted(),
    );
  });

  it('without either, the Worker is opened in the project directory as ever, and no device is asked', async () => {
    const { w, git, id, openWorker, worker, start } = await worktreeWorld();
    await openWorker('coder');
    expect(worker('coder')).toMatchObject({ cwd: '/work/app', worktree: null });
    // No wait either: a call that has nothing to prepare is done at once.
    expect(w.call(id, 'open_worker', { name: 'other', message: 'go' }).ok).toBe(true);
    expect(git.calls).toEqual([]);
    expect(start('coder').systemAppend).not.toContain('Your session runs in the git worktree');
  });

  it('takes one of worktree, new_worktree and cwd', async () => {
    const { git, call, does, worker } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    const asked = git.calls.length;
    for (const both of [
      { worktree: 'export-page', new_worktree: 'other' },
      { worktree: 'export-page', cwd: '/else' },
      { new_worktree: 'other', cwd: '/else' },
    ])
      expect(await call('open_worker', { name: 'coder', message: 'go', ...both })).toMatchObject(
        refused('Give only one of worktree, new_worktree and cwd.'),
      );
    expect(git.calls.length).toBe(asked);
    expect(worker('coder')).toBeUndefined();
  });

  it('makes no worktree for a Worker that cannot be opened', async () => {
    const { w, git, call, openWorker, row } = await worktreeWorld();
    await openWorker('coder');
    for (const wrong of [
      { name: 'coder' },
      { name: '1st' },
      { name: 'other', message: ' ' },
      { name: 'other', role: 'nobody' },
      { name: 'other', task: 'T9' },
      { name: 'other', new_task_title: 'a', new_task_content: 'b', new_task_parent: 'T9' },
      { name: 'other', new_task_title: 'a' },
      { name: 'other', new_task: { title: 'a', content: 'b' } },
      { name: 'other', quote: ['E:999'] },
    ])
      expect((await call('open_worker', { message: 'go', new_worktree: 'export-page', ...wrong })).ok).toBe(false);
    expect(git.calls).toEqual([]);
    expect(row('export-page')).toBeUndefined();
    // Trying it out left nothing behind.
    expect(w.db.select().from(crdTasks).all()).toEqual([]);
  });

  it('refused after its worktree was made: the worktree stays, and the reason says so', async () => {
    const { w, git, id, call, openWorker, row } = await worktreeWorld();
    git.hold('create');
    const slow = w.coordinators.callToolAsync({ coordinatorId: id, sessionId: w.current(id) }, 'open_worker', {
      name: 'coder',
      message: 'go',
      new_worktree: 'export-page',
    });
    await w.settle();
    await openWorker('coder');
    git.release('create');
    expect(await slow).toMatchObject(refused('Worktree export-page was made for it and stays'));
    expect(row('export-page')).toMatchObject({ path: AT, recycledAt: null });
    expect(await call('open_worker', { name: 'other', message: 'go', worktree: 'export-page' })).toMatchObject({
      ok: true,
    });
  });

  it('refuses a worktree that is not recorded, was recycled or whose directory is gone, and says how to get it back', async () => {
    const { w, git, call, does, openWorker, worker } = await worktreeWorld();
    const into = (worktree: string) => call('open_worker', { name: 'coder', message: 'go', worktree });
    expect(await into('export-page')).toMatchObject(refused('No worktree export-page is recorded'));
    await does('create_worktree', { name: 'export-page' });
    w.db.update(crdWorktrees).set({ recycledAt: w.clock.now().toISOString() }).run();
    expect(await into('export-page')).toMatchObject(refused('was recycled'));
    expect(await into('export-page')).toMatchObject(refused('new_worktree "export-page"'));
    git.directories.clear();
    await openWorker('coder', { new_worktree: 'export-page' });
    expect(worker('coder').cwd).toBe(AT);
  });
});

describe('use_worktree', () => {
  it('registers the Worker, also for one another Coordinator made, and tells it where it is and how it stands', async () => {
    const { git, id, open, does, openWorker, worker, uses } = await worktreeWorld();
    await does('create_worktree', { name: 'export-page' });
    const second = await open('Second');
    await openWorker('checker', {}, second);
    const told = await does('use_worktree', { name: 'export-page' }, { of: second, as: 'checker' });
    expect(told).toContain(`Worktree export-page: ${AT}, on branch vibench/export-page, merges into master`);
    expect(told).toContain('everything committed is in master, nothing uncommitted');
    expect(uses('export-page')).toEqual([`${id}/router:created`, `${second}/checker:used`]);
    expect(worker('checker', second)).toMatchObject({ cwd: '/work/app', worktree: null });
    expect(git.of('create').length).toBe(1);
  });

  it('refuses a name nobody recorded or that was recycled, and says what to do', async () => {
    const { w, call, does, openWorker, uses } = await worktreeWorld();
    await openWorker('coder');
    const use = () => call('use_worktree', { name: 'export-page' }, { as: 'coder' });
    expect(await use()).toMatchObject(refused('One made by hand is taken on with create_worktree'));
    await does('create_worktree', { name: 'export-page' });
    w.db.update(crdWorktrees).set({ recycledAt: w.clock.now().toISOString() }).run();
    expect(await use()).toMatchObject(refused('Call create_worktree with the name export-page to bring it back'));
    expect(uses('export-page')).toHaveLength(1);
  });
});

describe('who has the tools', () => {
  const names = (w: Awaited<ReturnType<typeof worktreeWorld>>['w'], coordinatorId: string, sessionId: string) =>
    w.coordinators
      .toolsFor({ coordinatorId, sessionId })
      .map((tool) => tool.name)
      .filter((name) => name.endsWith('_worktree'));

  it('the Router makes them, a Worker makes and uses them', async () => {
    const { w, id, openWorker, start } = await worktreeWorld();
    await openWorker('coder');
    expect(names(w, id, w.current(id))).toContain('create_worktree');
    expect(names(w, id, w.current(id))).not.toContain('use_worktree');
    expect(names(w, id, currentSession(w.db, id, 'coder')!.sessionId).toSorted()).toEqual([
      'create_worktree',
      'use_worktree',
    ]);
    expect(start('coder').systemAppend).toContain('By default, use create_worktree');
    expect(start('coder').systemAppend).toContain(
      'Use git worktree add only if the user or Router explicitly names Git as the method for this creation (e.g. “use Git to create it”) — “create a Git worktree”, a path or a tool failure does not grant permission',
    );
  });

  it('tools need a host, a plain folder needs an explicit repository', async () => {
    for (const none of ['no repository', 'no worktrees'] as const) {
      const { w, git, id, call, does, openWorker, worker, start } = await worktreeWorld(
        none === 'no worktrees' ? { worktrees: undefined } : {},
      );
      git.git = false;
      await openWorker('coder');
      if (none === 'no repository') {
        expect(names(w, id, w.current(id))).toContain('create_worktree');
        expect(names(w, id, currentSession(w.db, id, 'coder')!.sessionId)).toContain('use_worktree');
        expect(await call('create_worktree', { name: 'x' })).toMatchObject(refused('repo'));
        for (const repo of ['relative', '/plain'])
          expect((await call('create_worktree', { name: 'x', repo })).ok).toBe(false);
        const repo = '/work/site';
        await does('create_worktree', { name: 'x', repo });
        expect((await call('create_worktree', { name: 'nested', repo: WORKTREE_ROOT + '/site/x' })).ok).toBe(false);
        await does('use_worktree', { name: 'x', repo }, { as: 'coder' });
        await openWorker('other', { worktree: 'x', repo });
        expect(worker('other')).toMatchObject({ cwd: WORKTREE_ROOT + '/site/x', worktree: null });
        expect(start('other').systemAppend).toContain('The project directory is /work/site');
        expect(await does('list', { what: 'worktrees' })).toContain('/work/site');
        expect((await call('open_worker', { name: 'extra', message: 'go', repo })).ok).toBe(false);
        expect((await call('remove_worktree', { name: 'x' })).ok).toBe(false);
        await does('archive_worker', { name: 'other' });
        await does('remove_worktree', { name: 'x', repo });
        continue;
      }
      expect(names(w, id, w.current(id))).toEqual([]);
      expect(names(w, id, currentSession(w.db, id, 'coder')!.sessionId)).toEqual([]);
      expect(start('coder').systemAppend).not.toContain('worktree');
      for (const place of [{ worktree: 'export-page' }, { new_worktree: 'export-page' }])
        expect(await call('open_worker', { name: 'other', message: 'go', ...place })).toMatchObject(
          refused('the project directory is not a git repository'),
        );
      expect(worker('other')).toBeUndefined();
      expect(git.calls).toEqual([]);
    }
  });
});

describe('what the lists and reads say', () => {
  it('list worktrees: those of the project, whoever made them, with who uses them and what git says', async () => {
    const { w, git, id, open, does, openWorker } = await worktreeWorld();
    expect(await does('list', { what: 'worktrees' })).toBe('No worktrees.');
    await openWorker('coder', { new_worktree: 'export-page', new_task_title: 'Export', new_task_content: 'the page' });
    git.work('vibench/export-page', { ahead: 3, dirty: 2 });
    const second = await open('Second');
    await openWorker('checker', {}, second);
    await does('use_worktree', { name: 'export-page' }, { of: second, as: 'checker' });
    await does('create_worktree', { name: 'copy' }, { of: second, as: 'checker' });
    const list = (await does('list', { what: 'worktrees' })).split('\n');
    expect(list).toHaveLength(2);
    expect(list[0]).toMatch(/^copy .* made by Worker checker of Coordinator .*Second/);
    expect(list[1]).toContain(`export-page ${AT} · vibench/export-page from master · made by the Router for T1`);
    expect(list[1]).toMatch(/used by Worker coder, Worker checker of Coordinator .*Second/);
    // The same line for a Worker, and from the other side.
    expect(await does('list', { what: 'worktrees' }, { as: 'coder' })).toBe(list.join('\n'));
    expect(await does('list', { what: 'worktrees' }, { of: second })).toMatch(
      /export-page .*made by the Router of Coordinator .*First/,
    );
    expect(id).not.toBe(second);
    // A recycled one is there only when asked for.
    w.db.update(crdWorktrees).set({ recycledAt: w.clock.now().toISOString(), branchDeleted: true }).run();
    expect(await does('list', { what: 'worktrees' })).toBe('No worktrees.');
    expect(await does('list', { what: 'worktrees', archived: true })).toContain('branch deleted');
  });

  it('read: a Task has those made for it, a Worker those it made, was opened in or uses', async () => {
    const { does, openWorker } = await worktreeWorld();
    await openWorker('coder', { new_worktree: 'export-page', new_task_title: 'Export', new_task_content: 'the page' });
    await openWorker('checker', { task: 'T1' });
    await does('create_worktree', { name: 'other', task: 'T1' }, { as: 'checker' });
    await does('create_worktree', { name: 'free' });
    const names = async (what: string) =>
      [...(await does('read', { id: what })).matchAll(/^([a-z-]+) · \/vb\/worktrees/gm)].map(([, name]) => name);
    expect(await names('T1')).toEqual(['export-page', 'other']);
    expect(await names('coder')).toEqual(['export-page']);
    expect(await names('checker')).toEqual(['other']);
  });

  it('looks at the worktrees of a Worker after each of its turns, once each', async () => {
    const { w, git, id, does, openWorker, row } = await worktreeWorld();
    await openWorker('coder', { new_worktree: 'export-page' });
    await does('create_worktree', { name: 'other' }, { as: 'coder' });
    await does('create_worktree', { name: 'free' });
    const session = currentSession(w.db, id, 'coder')!.sessionId;
    await w.started(id, { sessionId: session });
    git.work('vibench/export-page', { ahead: 1, dirty: 4 });
    const looked = git.of('status').length;
    await w.turn(id, { sessionId: session, reply: 'done' });
    await w.settle();
    expect(
      git
        .of('status')
        .slice(looked)
        .map((s) => s.path),
    ).toEqual([AT, `${WORKTREE_ROOT}/app/other`]);
    expect(row('export-page')?.observation).toMatchObject({ ahead: 1, dirty: 4 });
  });
});
