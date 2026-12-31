import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoordinatorWorktrees } from '@vibench/coordinator';
import { describe, expect, it } from '@vibench/test-kit';
import { FakeWorktrees, WORKTREE_ROOT } from '../../../packages/coordinator/test/support/worktrees.ts';
import { coordinatorWorktrees } from '../src/domain/coordinator-worktrees.ts';
import { deviceId } from './support/coordinator.ts';
import { createIssue, createProject, startTestServer } from './support/harness.ts';
import { commit, git, realWorktrees } from './support/real-worktrees.ts';
import { insertWorktree } from './support/worktrees.ts';

// The Coordinators' worktrees on a device (kb/plans/2026-12-25-coordinator-worktrees.md): the host's own part, and the
// commands of the Dispatcher that the package relies on, on a real repository. The package's tests run on a fake of these
// commands, so both are given the same story here and must answer alike.

/** What a story does to the repository beside the commands. */
interface Hand {
  repo: string;
  root: string;
  /** `git worktree add` by hand. */
  add(path: string, branch: string): Promise<void>;
  commitOn(branch: string, path: string): Promise<void>;
  /** An uncommitted file in it. */
  dirty(branch: string, path: string): Promise<void>;
  tmp(branch: string, path: string): Promise<void>;
  /** The directory deleted by hand. */
  lose(path: string): Promise<void>;
}

/** Runs the story; every answer without what two repositories cannot share: commits, times, words and roots. */
async function told(worktrees: CoordinatorWorktrees, hand: Hand) {
  const { repo, root } = hand;
  const at = join(root, 'app', 'page');
  const branch = 'vibench/page';
  const answers: [string, unknown][] = [];
  const plain = (text: string) => text.replaceAll(root, '<root>').replaceAll(repo, '<repo>');
  type Answer = { ok: true; payload: object } | { ok: false; error: { code: string } };
  const say = async (what: string, asked: Promise<Answer>) => {
    const answer = await asked;
    const { head, baseCommit, mergeBase, behind, ...payload } = (answer.ok ? answer.payload : {}) as Record<
      string,
      unknown
    >;
    const facts = { ...payload, ...(head === undefined ? {} : { head: head !== null }) };
    answers.push([what, answer.ok ? JSON.parse(plain(JSON.stringify(facts))) : answer.error.code]);
  };
  const create = (mode: 'new' | 'restore', more: { path?: string; base?: string; branch?: string } = {}) =>
    worktrees.create(deviceId, { repoPath: repo, branch, mode, ...more });
  const status = (path = at, of = branch) =>
    worktrees.status(deviceId, { repoPath: repo, path, branch: of, target: 'master' });
  const remove = (more: { force?: boolean; path?: string; branch?: string } = {}) =>
    worktrees.remove(deviceId, {
      repoPath: repo,
      path: at,
      branch,
      target: 'master',
      deleteMergedBranch: true,
      preserveTmpTo: join(repo, 'tmp', 'kept'),
      ...more,
    });

  await say('nothing there yet', status());
  await say('from a branch that is none', create('new', { base: 'nowhere' }));
  await say('made', create('new'));
  await say('as made', status());
  await say('the name again', create('new'));
  await say('taken on as it is', create('restore'));
  await say('its path for another branch', create('restore', { path: at, branch: 'vibench/other' }));
  await hand.commitOn(branch, at);
  await hand.dirty(branch, at);
  await hand.tmp(branch, at);
  await say('with work', status());
  await say('not with what is uncommitted', remove());
  await say('with it lost, the branch kept', remove({ force: true }));
  await say('gone', status());
  await say('retry after a lost reply', remove());
  await say('back on its branch', create('restore', { path: at, base: 'master' }));
  await say('with its commits', status());
  await hand.lose(at);
  await say('its directory lost', status());
  await say('back again', create('restore', { path: at }));
  await say('removed', remove());

  const elsewhere = join(repo, 'elsewhere');
  await hand.add(elsewhere, 'by-hand');
  await say('made by hand', status(elsewhere, 'by-hand'));
  await say('taken on where it is', create('restore', { path: elsewhere, branch: 'by-hand' }));
  await say('another branch than it has', create('restore', { path: elsewhere, branch }));
  await say('merged: the branch too', remove({ path: elsewhere, branch: 'by-hand' }));
  await say('nothing is left', status(elsewhere, 'by-hand'));
  await say('its branch anew', create('restore', { path: elsewhere, branch: 'by-hand', base: 'master' }));
  return answers;
}

describe('the commands the package relies on', () => {
  it('a real repository and the fake of the package’s tests answer the same story alike', async () => {
    const server = await startTestServer();
    const real = await realWorktrees();
    const { db } = server.runtime;
    const onDisk = await told(coordinatorWorktrees(db, real), {
      repo: real.repo,
      root: real.root,
      add: async (path, branch) => void (await git(real.repo, 'worktree', 'add', '-q', '-b', branch, path)),
      commitOn: (_branch, path) => commit(path, 'work.txt'),
      dirty: async (_branch, path) => writeFileSync(join(path, 'draft.txt'), 'draft'),
      tmp: async (_branch, path) => {
        mkdirSync(join(path, 'tmp'));
        writeFileSync(join(path, 'tmp', 'shot.png'), 'shot');
      },
      lose: async (path) => void (await git(real.repo, 'worktree', 'remove', '--force', path)),
    });
    expect(existsSync(join(real.repo, 'tmp', 'kept', 'shot.png'))).toBe(true);

    const fake = new FakeWorktrees();
    const repo = '/work/app';
    const inMemory = await told(fake, {
      repo,
      root: WORKTREE_ROOT,
      add: async (path, branch) => fake.add(path, branch, { repo }),
      commitOn: async (branch) => fake.work(branch, { ahead: 1 }),
      dirty: async (branch) => fake.work(branch, { dirty: 1 }),
      tmp: async (branch) => fake.work(branch, { tmp: true }),
      lose: async (path) => void fake.directories.delete(path),
    });
    expect(inMemory).toEqual(onDisk);
    expect(Object.fromEntries(onDisk)).toMatchObject({
      made: { path: '<root>/app/page', branch: 'vibench/page', target: 'master', createdBranch: true },
      'the name again': 'worktree_branch_exists',
      'taken on as it is': { path: '<root>/app/page', createdBranch: false },
      'with work': { ahead: 1, dirty: 1, integrated: false },
      'not with what is uncommitted': 'worktree_dirty',
      'with it lost, the branch kept': { branchDeleted: false },
      'retry after a lost reply': { preserved: '<repo>/tmp/kept' },
      'merged: the branch too': { branchDeleted: true },
    });
  });
});

describe('the host’s part', () => {
  it('gives only removal ten minutes', async () => {
    const server = await startTestServer();
    const calls: unknown[] = [];
    const sendCommand = async (_device: string, name: string, _payload: unknown, timeout?: number) => {
      calls.push([name, timeout]);
      return { ok: false, error: { code: 'dispatcher_offline', message: 'offline' } };
    };
    const device = coordinatorWorktrees(server.runtime.db, { sendCommand } as never);
    const tree = { repoPath: '/repo', path: '/wt', branch: 'page', target: 'main' };
    await device.status(deviceId, tree);
    await device.remove(deviceId, { ...tree, deleteMergedBranch: true });
    expect(calls).toEqual([
      ['worktree.status', undefined],
      ['worktree.remove', 600_000],
    ]);
  });

  it('usable: only for a project that is a git repository', async () => {
    const server = await startTestServer();
    await server.connectDispatcher();
    const project = await createProject(server);
    const worktrees = coordinatorWorktrees(server.runtime.db, server.runtime.gateway);
    const of = { hostTag: project.id, deviceId, cwd: project.path };
    expect(worktrees.usable(of)).toBe(true);
    server.runtime.db.run(`UPDATE projects SET git = 0 WHERE id = '${project.id}'`);
    expect(worktrees.usable(of)).toBe(false);
    expect(worktrees.usable({ ...of, hostTag: 'missing' })).toBe(false);
  });

  it('never takes on the worktree of an Issue, by its path or by its branch', async () => {
    const server = await startTestServer();
    await server.connectDispatcher();
    const project = await createProject(server);
    const issue = await createIssue(server, project.id);
    insertWorktree(server, issue.id, deviceId, { path: '/wt/app/page', branch: 'vibench/page' });
    const validation = coordinatorWorktrees(server.runtime.db, {
      sendCommand: async () => ({
        ok: true,
        payload: { gitRoot: '/wt/app/page', currentBranch: 'vibench/page', dir: '/wt/app/page/src' },
      }),
    } as never);
    expect(await validation.validate(deviceId, '/wt/app/page/src')).toMatchObject({
      ok: false,
      error: { code: 'worktree_of_issue' },
    });
    const asked: unknown[] = [];
    const sendCommand = async (_device: string, name: string, payload: unknown) => {
      asked.push([name, payload]);
      return { ok: false, error: { code: 'git_failed', message: 'asked' } };
    };
    const worktrees = coordinatorWorktrees(server.runtime.db, { sendCommand } as never);
    const create = async (payload: { branch: string; path?: string }) => {
      const answer = await worktrees.create(deviceId, { repoPath: project.path, mode: 'restore', ...payload });
      return answer.ok ? null : answer.error;
    };
    expect(await create({ branch: 'vibench/page' })).toEqual({
      code: 'worktree_of_issue',
      message: `That worktree or branch belongs to Issue #${issue.number}.`,
    });
    expect(await create({ branch: 'other', path: '/wt/app/page' })).toMatchObject({ code: 'worktree_of_issue' });
    expect(asked).toEqual([]);
    expect(await create({ branch: 'vibench/other' })).toMatchObject({ code: 'git_failed' });
    expect(asked.length).toBe(1);
  });
});
