import type { CoordinatorWorktrees, Tx } from '../host.ts';
import type { WorktreeRow } from '../schema.ts';
import { projectWorktrees } from './records.ts';

export type GitReader = Pick<CoordinatorWorktrees, 'status' | 'projectBranch' | 'validate'>;

/** The latest record for each parent branch, including those already recycled. Never compare a branch to itself. */
async function* targets(tx: Tx, git: GitReader, row: WorktreeRow) {
  const { deviceId, repoPath, branch } = row;
  const visited = new Set([branch]);
  let target: string | undefined = row.target;
  let parents: WorktreeRow[] | undefined;
  while (target && !visited.has(target)) {
    visited.add(target);
    yield target;
    parents ??= projectWorktrees(tx, { deviceId, cwd: repoPath }, true).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    target = parents.find((parent) => parent.branch === target)?.target;
  }
  let last = git.projectBranch(deviceId, repoPath);
  if (!last) {
    // A repository named by repo need not have a project record.
    const answer = await git.validate(deviceId, repoPath);
    if (answer.ok) last = answer.payload.currentBranch;
  }
  if (last && !visited.has(last)) yield last;
}

/** Keep the first surviving target unless another actually contains the commit. */
export async function mergeTarget(tx: Tx, git: GitReader, row: WorktreeRow, checkOccupancy?: boolean) {
  const { deviceId, repoPath, path, branch } = row;
  let first, original;
  for await (const target of targets(tx, git, row)) {
    const answer = await git.status(deviceId, {
      repoPath,
      path,
      branch,
      target,
      ...(checkOccupancy !== undefined && { checkOccupancy }),
    });
    const found = { target, answer };
    original ??= found;
    if (!answer.ok) return found;
    const seen = answer.payload;
    if (!seen.branchExists || seen.integrated || (checkOccupancy === undefined && seen.integrated !== null))
      return found;
    if (seen.integrated !== null) first ??= found;
  }
  return (
    first ??
    original ?? {
      target: row.target,
      answer: {
        ok: false as const,
        error: {
          code: 'worktree_no_target',
          message: 'no distinct target branch',
        },
      },
    }
  );
}

/** When both branches have gone we cannot compare. Ask whether each parent itself exists. */
export async function restoreTarget(tx: Tx, git: GitReader, row: WorktreeRow) {
  const { deviceId, repoPath, path } = row;
  for await (const target of targets(tx, git, row)) {
    const answer = await git.status(deviceId, { repoPath, path, branch: target, target });
    if (!answer.ok || answer.payload.branchExists) return target;
  }
  return row.target;
}
