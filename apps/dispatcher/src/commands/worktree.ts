import { lstatSync, mkdirSync, realpathSync, renameSync } from 'node:fs';
import { cp, readdir, rm } from 'node:fs/promises';
import { agentEnvironment } from '../agents/environment.ts';
import { basename, dirname, join, resolve } from 'node:path';
import type { CommandPayload, ResultPayload } from '@vibench/protocol';
import { CommandError } from '../errors.ts';
import { git, gitQuery, statusEntries } from '../git.ts';
import { occupancy } from './occupancy.ts';
import { gitRootOf } from './repo.ts';

/** Lines of `git status` shown when a dirty worktree refuses removal or a fast-forward. */
const DIRTY_DETAIL_LINES = 20;

/**
 * Makes a worktree. Without a path it goes to <worktreeRoot>/<directory name of the repository>/<last part of the
 * branch>: ~/.vibench/worktrees/demo/12 for vibench/12.
 */
export async function worktreeCreate(
  { repoPath, branch, mode, base, path }: CommandPayload<'worktree.create'>,
  worktreeRoot: string,
): Promise<ResultPayload<'worktree.create'>> {
  const repo = await gitRootOf(repoPath);
  await requireBranchName(repo.path, branch);
  if (base) await requireBranchName(repo.path, base);
  const target = base ?? repo.currentBranch;
  if (!target)
    throw new CommandError('worktree_no_target', `the repository is not on a branch (detached HEAD): ${repo.path}`);
  if (!(await branchCommit(repo.path, target)))
    throw new CommandError('worktree_no_target', `target branch does not exist or has no commits: ${target}`);
  const at = path ?? join(worktreeRoot, basename(repo.path), branch.split('/').at(-1)!);

  // A directory deleted by hand stays registered and blocks a new worktree at the same path.
  const pruned = await git(repo.path, ['worktree', 'prune']);
  if (pruned.exitCode) throw new CommandError('git_failed', 'git worktree prune failed', pruned.stderr);
  const branchExists = (await branchCommit(repo.path, branch)) !== null;
  if (mode === 'new' && branchExists)
    throw new CommandError('worktree_branch_exists', `branch already exists: ${branch}`);
  if (lstatSync(at, { throwIfNoEntry: false })) {
    if (mode === 'restore' && (await isWorktreeOf(repo.path, at)) && (await checkedOutBranch(at)) === branch)
      return { path: at, branch, target, baseCommit: await headOf(at), createdBranch: false };
    throw new CommandError('worktree_path_exists', `path is occupied: ${at}`);
  }

  mkdirSync(dirname(at), { recursive: true });
  const added = await git(
    repo.path,
    branchExists ? ['worktree', 'add', at, branch] : ['worktree', 'add', '-b', branch, at, `refs/heads/${target}`],
  );
  if (added.exitCode) throw new CommandError('git_failed', 'git worktree add failed', added.stderr);
  return { path: at, branch, target, baseCommit: await headOf(at), createdBranch: !branchExists };
}

/** What git says about the worktree and its branch compared with target. */
export async function worktreeStatus({
  repoPath,
  path,
  branch,
  target,
  checkOccupancy,
}: CommandPayload<'worktree.status'>): Promise<ResultPayload<'worktree.status'>> {
  const repo = await gitRootOf(repoPath);
  await requireBranchName(repo.path, branch);
  await requireBranchName(repo.path, target);
  const exists = await isWorktreeOf(repo.path, path);
  // Explicit true/false is a recycle preview. Verify the actual checkout, even after the long timeout.
  if (checkOccupancy !== undefined) await requireCheckout(path, exists, branch);
  const checked = checkOccupancy ? { occupied: exists ? await occupancy(path) : null } : {};
  const dirty = exists ? (await statusEntries(path)).length : null;
  const head = await branchCommit(repo.path, branch);
  const targetCommit = await branchCommit(repo.path, target);
  // Without both branches there is nothing to compare; merge-tree would even report a missing one as a conflict.
  if (!head || !targetCommit)
    return {
      ...checked,
      exists,
      branchExists: head !== null,
      head: null,
      ahead: null,
      behind: null,
      mergeBase: null,
      dirty,
      wouldConflict: null,
      integrated: null,
    };

  const log = await gitQuery(repo.path, ['log', '-1', '--format=%H%x00%s%x00%cI', head, '--']);
  if (log.exitCode) throw new CommandError('git_failed', 'cannot read the last commit', log.stderr);
  const [commit, subject, committedAt] = log.stdout.replace(/\n$/, '').split('\0');
  const counts = await gitQuery(repo.path, ['rev-list', '--left-right', '--count', `${targetCommit}...${head}`]);
  if (counts.exitCode) throw new CommandError('git_failed', 'cannot count commits', counts.stderr);
  const [behind, ahead] = counts.stdout.trim().split(/\s+/).map(Number);
  const base = await gitQuery(repo.path, ['merge-base', targetCommit, head]);
  // 1 without output: the two share no history.
  if (base.exitCode > 1) throw new CommandError('git_failed', 'git merge-base failed', base.stderr);
  // A preview must not write even temporary merge objects into the repository.
  const merged =
    checkOccupancy !== undefined
      ? null
      : await gitQuery(repo.path, [
          'merge-tree',
          '--write-tree',
          '--quiet',
          '--allow-unrelated-histories',
          targetCommit,
          head,
        ]);
  if (merged && merged.exitCode !== 0 && merged.exitCode !== 1)
    throw new CommandError('git_failed', 'git merge-tree failed', merged.stderr);
  return {
    ...checked,
    exists,
    branchExists: true,
    head: { commit: commit!, subject: subject!, committedAt: new Date(committedAt!).toISOString() },
    ahead: ahead!,
    behind: behind!,
    mergeBase: base.exitCode === 0 ? base.stdout.trim() : null,
    dirty,
    wouldConflict: merged ? merged.exitCode === 1 : null,
    integrated: await isAncestor(repo.path, head, targetCommit),
  };
}

/** The main repository was moved here, with its worktrees in paths: the files that point from one to the other are set right. */
export async function worktreeRepair({
  repoPath,
  paths,
}: CommandPayload<'worktree.repair'>): Promise<Record<string, never>> {
  const repaired = await git(repoPath, ['worktree', 'repair', '--', ...paths]);
  if (repaired.exitCode) throw new CommandError('git_failed', 'git worktree repair failed', repaired.stderr);
  return {};
}

/**
 * Moves the branch, checked out in a clean worktree, to target with `git merge --ff-only`. Whether it should
 * is the server's call; this only refuses what git could not do cleanly.
 */
export async function worktreeFastForward({
  repoPath,
  path,
  branch,
  target,
}: CommandPayload<'worktree.fast_forward'>): Promise<ResultPayload<'worktree.fast_forward'>> {
  const repo = await gitRootOf(repoPath);
  await requireBranchName(repo.path, branch);
  await requireBranchName(repo.path, target);
  if (!lstatSync(path, { throwIfNoEntry: false }))
    throw new CommandError('path_not_found', `no such worktree: ${path}`);
  if (!(await isWorktreeOf(repo.path, path)) || (await checkedOutRef(path)) !== `refs/heads/${branch}`)
    throw new CommandError('path_occupied', `not the worktree of ${branch} in ${repo.path}: ${path}`);
  const changes = await statusEntries(path);
  if (changes.length)
    throw new CommandError(
      'worktree_dirty',
      `worktree has uncommitted changes: ${path}`,
      changes.slice(0, DIRTY_DETAIL_LINES).join('\n'),
    );
  const targetCommit = await branchCommit(repo.path, target);
  if (!targetCommit)
    throw new CommandError('worktree_no_target', `target branch does not exist or has no commits: ${target}`);
  const before = await headOf(path);
  if (!(await isAncestor(repo.path, before, targetCommit)))
    throw new CommandError('not_fast_forward', `${branch} has commits ${target} does not have`);

  const merged = await git(path, ['merge', '--ff-only', '--quiet', targetCommit]);
  if (merged.exitCode) throw new CommandError('git_failed', 'git merge --ff-only failed', merged.stderr);
  const head = await headOf(path);
  const moved = await gitQuery(path, ['rev-list', '--count', `${before}..${head}`]);
  if (moved.exitCode) throw new CommandError('git_failed', 'cannot count commits', moved.stderr);
  return { before, head, commits: Number(moved.stdout.trim()) };
}

/**
 * Removes the worktree directory, first copying its tmp/ to preserveTmpTo, and with deleteMergedBranch
 * also the branch once it is merged into target. Refuses uncommitted changes unless forced.
 */
export async function worktreeRemove(
  {
    repoPath,
    path,
    branch,
    target,
    force,
    deleteMergedBranch,
    preserveTmpTo,
    unlessOccupied,
    requireMerged,
  }: CommandPayload<'worktree.remove'>,
  worktreeRoot: string,
  {
    move = renameSync,
    copy = cp,
    cleanup = cleanRemovals,
  }: {
    move?: (from: string, to: string) => void;
    copy?: typeof cp;
    cleanup?: (root: string) => void;
  } = {},
): Promise<ResultPayload<'worktree.remove'>> {
  const repo = await gitRootOf(repoPath);
  await requireBranchName(repo.path, branch);
  await requireBranchName(repo.path, target);
  const exists = await isWorktreeOf(repo.path, path);
  if (!exists && lstatSync(path, { throwIfNoEntry: false }))
    throw new CommandError('path_occupied', `not a worktree of ${repo.path}: ${path}`);
  if (exists && !force) await requireClean(path);
  if (exists && unlessOccupied) {
    const who = await occupancy(path);
    if (who) throw new CommandError('worktree_occupied', 'worktree may be in use: ' + path, who);
  }
  if (requireMerged) await requireIntegrated(repo.path, path, exists, branch, target);
  let preserved: string | null = null;
  if (preserveTmpTo && !exists && directory(preserveTmpTo)) preserved = preserveTmpTo;
  if (preserveTmpTo && exists && directory(join(path, 'tmp'))) {
    await copy(join(path, 'tmp'), preserveTmpTo, { recursive: true, force: false, errorOnExist: false });
    preserved = preserveTmpTo;
    if (!force) await requireClean(path);
    if (requireMerged) await requireIntegrated(repo.path, path, exists, branch, target);
  }

  let moved: string | undefined;
  if (exists && (await movable(path, !!force))) {
    const bin = join(worktreeRoot, '.removing');
    mkdirSync(bin, { recursive: true });
    if (!directory(bin)) throw new CommandError('path_occupied', 'not a directory: ' + bin);
    const destination = join(bin, crypto.randomUUID());
    try {
      move(path, destination);
      moved = destination;
      pending.add(moved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    }
  }
  try {
    const removed = await git(
      repo.path,
      exists ? ['worktree', 'remove', ...(force ? ['--force'] : []), path] : ['worktree', 'prune'],
    );
    if (removed.exitCode) throw new CommandError('git_failed', 'git worktree remove failed', removed.stderr);
  } catch (error) {
    if (moved) {
      renameSync(moved, path);
      pending.delete(moved);
    }
    throw error;
  }
  if (moved) {
    pending.delete(moved);
    cleanup(worktreeRoot);
  }

  const head = await branchCommit(repo.path, branch);
  if (!head) return { branchDeleted: true, preserved };
  const targetCommit = await branchCommit(repo.path, target);
  if (!deleteMergedBranch || !targetCommit || !(await isAncestor(repo.path, head, targetCommit)))
    return { branchDeleted: false, preserved };
  // The directory is gone already, so a branch git will not delete (checked out elsewhere) is just kept.
  const deleted = await git(repo.path, ['branch', '-D', branch]);
  return { branchDeleted: deleted.exitCode === 0, preserved };
}

const directory = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory();

async function requireCheckout(path: string, exists: boolean, branch: string) {
  if (!exists && lstatSync(path, { throwIfNoEntry: false }))
    throw new CommandError('path_occupied', 'another directory is at ' + path);
  if (exists && (await checkedOutRef(path)) !== 'refs/heads/' + branch)
    throw new CommandError('path_occupied', 'another branch is checked out at ' + path);
}
async function requireIntegrated(repo: string, path: string, exists: boolean, branch: string, target: string) {
  await requireCheckout(path, exists, branch);
  const head = await branchCommit(repo, branch);
  if (!exists && !head) return;
  const into = await branchCommit(repo, target);
  if (branch === target || !head || !into || !(await isAncestor(repo, head, into)))
    throw new CommandError('worktree_unmerged', branch + ' is not merged into ' + target);
}

async function requireClean(path: string) {
  const changes = await statusEntries(path);
  if (changes.length)
    throw new CommandError(
      'worktree_dirty',
      `worktree has uncommitted changes: ${path}`,
      changes.slice(0, DIRTY_DETAIL_LINES).join('\n'),
    );
}

// Git skips some checks on absent directories. Leave locked worktrees and submodules in place for git to inspect.
async function movable(path: string, force: boolean) {
  const result = await gitQuery(path, ['rev-parse', '--absolute-git-dir']);
  if (result.exitCode) throw new CommandError('git_failed', 'cannot find the worktree git directory', result.stderr);
  const dir = result.stdout.trim();
  return (
    !!lstatSync(join(dir, 'gitdir'), { throwIfNoEntry: false }) &&
    !lstatSync(join(dir, 'locked'), { throwIfNoEntry: false }) &&
    (force || !directory(join(dir, 'modules')))
  );
}

// A scan triggered by another removal must leave rollback possible until git has answered.
const pending = new Set<string>();
let cleaning = Promise.resolve();
export function cleanRemovals(root: string): Promise<void> {
  const bin = join(root, '.removing');
  cleaning = cleaning
    .then(async () => {
      if (!directory(bin)) return;
      for (const entry of await readdir(bin, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(entry.name)) continue;
        const path = join(bin, entry.name);
        if (pending.has(path)) continue;
        await clearDirectory(path).catch((error) => console.warn('worktree cleanup failed', path, error));
      }
    })
    .catch((error) => console.warn('cannot scan removed worktrees', bin, error));
  return cleaning;
}

async function clearDirectory(path: string) {
  // Only directories need write permission. Files may be hard links to a package cache outside the worktree.
  const proc = Bun.spawn(
    ['/usr/bin/find', path, '-type', 'd', '!', '-perm', '-200', '-exec', '/bin/chmod', 'u+w', '{}', '+'],
    { env: agentEnvironment(), stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  );
  if (await proc.exited) throw Error('cannot make directories writable');
  await rm(path, { recursive: true, force: true });
}

async function requireBranchName(repo: string, name: string): Promise<void> {
  const valid = await gitQuery(repo, ['check-ref-format', `refs/heads/${name}`]);
  if (valid.exitCode || name.startsWith('-'))
    throw new CommandError('invalid_command', `not a valid branch name: ${name}`);
}

/** The commit a local branch points at, or null when there is no such branch (or it has no commits yet). */
async function branchCommit(repo: string, name: string): Promise<string | null> {
  const resolved = await gitQuery(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`]);
  return resolved.exitCode ? null : resolved.stdout.trim();
}

async function isAncestor(repo: string, commit: string, of: string): Promise<boolean> {
  const checked = await gitQuery(repo, ['merge-base', '--is-ancestor', commit, of]);
  if (checked.exitCode > 1) throw new CommandError('git_failed', 'git merge-base failed', checked.stderr);
  return checked.exitCode === 0;
}

/** `path` is the root of a worktree that belongs to the repository at `repo`. */
async function isWorktreeOf(repo: string, path: string): Promise<boolean> {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return false;
  const top = await gitQuery(path, ['rev-parse', '--show-toplevel', '--git-common-dir']);
  const ours = await gitQuery(repo, ['rev-parse', '--git-common-dir']);
  if (top.exitCode || ours.exitCode) return false;
  const [toplevel, commonDir] = top.stdout.trim().split('\n');
  return (
    realpathSync(toplevel!) === realpathSync(path) &&
    realpathSync(resolve(path, commonDir!)) === realpathSync(resolve(repo, ours.stdout.trim()))
  );
}

/** The full ref the worktree has checked out, e.g. refs/heads/vibench/12; null when HEAD is detached. */
async function checkedOutRef(path: string): Promise<string | null> {
  const head = await gitQuery(path, ['symbolic-ref', '--quiet', 'HEAD']);
  return head.exitCode ? null : head.stdout.trim();
}

async function checkedOutBranch(path: string): Promise<string | null> {
  const head = await gitQuery(path, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return head.exitCode ? null : head.stdout.trim();
}

async function headOf(path: string): Promise<string> {
  const head = await gitQuery(path, ['rev-parse', 'HEAD']);
  if (head.exitCode) throw new CommandError('git_failed', 'cannot read HEAD of the worktree', head.stderr);
  return head.stdout.trim();
}
