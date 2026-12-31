import type { WorktreeGit, WorktreeLine, WorktreeParty } from '@vibench/prompts';
import { coordinatorRow } from '../context.ts';
import type { Tx } from '../host.ts';
import type { WorktreeRow } from '../schema.ts';
import { relatedUses, worktreeId } from './records.ts';
import type { RelatedUse } from './usage.ts';

// The worktrees as an Agent of one Coordinator reads of them: who made and uses each, and what git last said. And, for the
// host's screens, the one a Worker's session runs in.

export const gitOf = ({ target, observation, observedAt }: WorktreeRow): WorktreeGit => ({
  target,
  seen: observation,
  at: observedAt,
});

/** Whom a use is of, for a reader in this Coordinator. */
export const partyOf = ({ worker, coordinatorId, coordinator }: RelatedUse, reader: string): WorktreeParty => ({
  who: worker,
  coordinator: coordinatorId === reader ? null : { id: coordinatorId, title: coordinator.title },
});

export function worktreeLines(tx: Tx, reader: string, rows: readonly WorktreeRow[]): WorktreeLine[] {
  const project = coordinatorRow(tx, reader)?.cwd;
  const related = relatedUses(tx, rows);
  return rows.map((row) => {
    const uses = related.get(worktreeId(row))!;
    // Making one is a use too: the Coordinator that made it is among them.
    const madeBy = uses.find((use) => use.how === 'created' && use.coordinatorId === row.coordinatorId)!;
    const users = new Map(
      uses.filter((use) => use.how !== 'created').map((use) => [`${use.coordinatorId}/${use.worker}`, use]),
    );
    return {
      ...row,
      ...gitOf(row),
      repo: row.repoPath === project ? undefined : row.repoPath,
      madeBy: { ...partyOf(madeBy, reader), who: row.createdBy },
      usedBy: [...users.values()].map((use) => partyOf(use, reader)),
      recycled:
        row.recycledAt === null
          ? null
          : { at: row.recycledAt, branchDeleted: !!row.branchDeleted, preservedPath: row.preservedPath },
    };
  });
}

/** The worktree the session of a Worker runs in, as it was last seen. */
export interface WorkerWorktree {
  name: string;
  branch: string;
  target: string;
  /** missing: its directory was gone; recycled: it was removed. */
  state: 'active' | 'missing' | 'recycled';
  ahead: number | null;
  dirty: number | null;
  /** Its commits are in target; null: it has none of its own yet, or git could not say. */
  integrated: boolean | null;
  observedAt: string | null;
}

/** cwd: where the session runs. The name can be of another directory by now (existing): that of the session is gone. */
export function workerWorktree(row: WorktreeRow, cwd: string): WorkerWorktree {
  const { name, branch, target, observation: seen, observedAt } = row;
  const state =
    row.recycledAt !== null || row.path !== cwd ? 'recycled' : seen?.exists === false ? 'missing' : 'active';
  // To git a branch nobody committed on is merged; what was on one taken on is not known.
  const untouched = !row.adopted && seen?.ahead === 0 && seen.head?.commit === row.baseCommit;
  const { ahead = null, dirty = null, integrated = null } = seen ?? {};
  return { name, branch, target, state, ahead, dirty, integrated: untouched ? null : integrated, observedAt };
}
