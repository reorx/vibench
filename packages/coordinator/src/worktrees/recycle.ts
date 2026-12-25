import { coordinatorRow, type Ctx, worktreeRecycleLimit } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import type { Tx } from '../host.ts';
import { refuse, WorkRuleError } from '../refusal.ts';
import type { WorktreeRow } from '../schema.ts';
import { patchWorktree } from '../store.ts';
import type { WorktreeIdleContent, WorktreeRecycledContent } from '../types.ts';
import { observeWorktree, removeWorktree } from './device.ts';
import { relatedUses, standingWorktrees, usesOf, worktreeId, worktreeRow } from './records.ts';
import { answerable, idleSince, type RelatedUse, safeToRecycle } from './usage.ts';

// The worktrees nobody has used for `recycle_after` (kb/plans/2026-12-25-coordinator-worktrees.md「删除和定期回收」). The
// system removes those that lose nothing by it, as git says at that moment. Of the others the Coordinator that answers for
// one is told once (worktree_idle), and its Status lists it from then on. They belong to no Coordinator, so this is no
// clock of clocks/: one round goes over all of them, and it waits for the device, outside any transaction.

/** How often it is worked out from the records whether one is idle. The device is asked every worktreeLookMs at most. */
const ROUND_EVERY_MS = 60_000;

/** A clock set back begins anew. */
const due = (last: number | undefined, now: number, everyMs: number) =>
  last === undefined || now < last || now - last >= everyMs;

/** Since when nobody uses it, once that is as long as the file of the Coordinator that made it says; else null. */
function idleLongEnough(ctx: Ctx, row: WorktreeRow, uses: readonly RelatedUse[], now: number): string | null {
  const since = idleSince(row, uses);
  const after = worktreeRecycleLimit(ctx, coordinatorRow(ctx.db, row.coordinatorId));
  return since !== null && now - Date.parse(since) >= after ? since : null;
}

/** Those to look at now. One that is in use again may be told of anew when it is not. */
function candidates(ctx: Ctx, now: number): WorktreeRow[] {
  const { lookedAt } = ctx.worktrees;
  const rows = standingWorktrees(ctx.db);
  const related = relatedUses(ctx.db, rows);
  return rows.filter((row) => {
    const uses = related.get(worktreeId(row))!;
    if (row.idleNoticedAt !== null && idleSince(row, uses) === null)
      patchWorktree(ctx.db, row, { idleNoticedAt: null });
    return (
      idleLongEnough(ctx, row, uses, now) !== null && due(lookedAt.get(worktreeId(row)), now, ctx.limits.worktreeLookMs)
    );
  });
}

function record(ctx: Ctx, tx: Tx, coordinatorId: string, content: WorktreeRecycledContent | WorktreeIdleContent) {
  appendEntry(ctx, tx, coordinatorId, {
    at: ctx.now(),
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: content.event === 'worktree_idle' ? 'act' : 'info',
    links: [],
    content: { ...content },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}

/** Removes it, unless somebody began to use it meanwhile. A refusal of the device is in its record. */
async function recycle(ctx: Ctx, row: WorktreeRow): Promise<void> {
  let since = '';
  const gone = await removeWorktree(ctx, row, {
    by: 'system',
    discard: false,
    may(now, uses) {
      since =
        idleLongEnough(ctx, now, uses, Date.parse(ctx.now())) ??
        refuse({ kind: 'worktree_in_use', name: row.name, by: [] });
    },
  }).catch((error: unknown) => {
    if (error instanceof WorkRuleError) return null;
    throw error;
  });
  if (!gone) return;
  const told = answerable(gone, usesOf(ctx.db, gone));
  if (told === null) return;
  const { name, path, branch, target, branchDeleted, preservedPath } = gone;
  ctx.db.transaction((tx) =>
    record(ctx, tx, told, {
      event: 'worktree_recycled',
      name,
      path,
      branch,
      target,
      branchDeleted: !!branchDeleted,
      preservedPath,
      since,
    }),
  );
}

/** Tells of one the system leaves, once: only a Coordinator that is open can do something about it. */
function tell(ctx: Ctx, tx: Tx, key: WorktreeRow): void {
  const row = worktreeRow(tx, key);
  if (!row?.observation || row.recycledAt || row.idleNoticedAt) return;
  const uses = usesOf(tx, row);
  const since = idleLongEnough(ctx, row, uses, Date.parse(ctx.now()));
  const told = answerable(row, uses);
  if (since === null || told === null) return;
  const { name, path, branch, target } = row;
  const { exists, branchExists, ahead, dirty, integrated } = row.observation;
  const seen = { exists, branchExists, ahead, dirty, integrated };
  record(ctx, tx, told, { event: 'worktree_idle', name, path, branch, target, seen, since });
  patchWorktree(tx, row, { idleNoticedAt: ctx.now() });
}

async function round(ctx: Ctx, now: number): Promise<void> {
  const left: WorktreeRow[] = [];
  for (const row of candidates(ctx, now)) {
    if (ctx.closed) return;
    ctx.worktrees.lookedAt.set(worktreeId(row), now);
    try {
      const looked = await observeWorktree(ctx, row);
      // The device is away or could not say: at the next look.
      if (ctx.closed || !looked?.seen) continue;
      if (safeToRecycle(looked.seen)) await recycle(ctx, row);
      else left.push(row);
    } catch (error) {
      ctx.log.error('a worktree nobody uses could not be seen to', { worktree: row.name, error: String(error) });
    }
  }
  // Together, so that the Router wakes once for all of them.
  if (left.length && !ctx.closed) ctx.db.transaction((tx) => left.forEach((row) => tell(ctx, tx, row)));
}

/** From tick: a round, unless the last one is still on its way or was a moment ago. */
export function recycleWorktrees(ctx: Ctx, at: string): void {
  const now = Date.parse(at);
  const { worktrees } = ctx;
  if (!ctx.host.worktrees || ctx.closed || worktrees.recycling || !due(worktrees.roundAt, now, ROUND_EVERY_MS)) return;
  worktrees.roundAt = now;
  worktrees.recycling = true;
  void round(ctx, now)
    .catch((error: unknown) =>
      ctx.log.error('the worktrees nobody uses could not be gone through', { error: String(error) }),
    )
    .finally(() => (worktrees.recycling = false));
}

/** Those the Status of this Coordinator lists: it was told of them, and nobody has used them since. */
export function unusedWorktrees(tx: Tx, coordinatorId: string, rows: readonly WorktreeRow[]): WorktreeRow[] {
  const noticed = rows.filter((row) => row.idleNoticedAt !== null);
  const related = relatedUses(tx, noticed);
  return noticed.filter((row) => {
    const uses = related.get(worktreeId(row))!;
    return idleSince(row, uses) !== null && answerable(row, uses) === coordinatorId;
  });
}
