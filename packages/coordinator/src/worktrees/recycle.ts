import { coordinatorRow, type Ctx, worktreeRecycleLimit } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import { DEFAULTS, type Tx } from '../host.ts';
import { refuse, WorkRuleError } from '../refusal.ts';
import type { WorktreeRow } from '../schema.ts';
import { patchWorktree } from '../store.ts';
import type { WorktreeIdleContent, WorktreeRecycledContent } from '../types.ts';
import { observeWorktree, removeWorktree } from './device.ts';
import { answerableForIdle, relatedUses, standingWorktrees, usesOf, worktreeId, worktreeRow } from './records.ts';
import { mergeTarget, type GitReader } from './target.ts';
import { idleSince, MERGED_GRACE_MS, recycleTime, safeToRecycle } from './usage.ts';

// One scan across all repositories. Only apply mode writes observations or removes anything.
// Scheduled scans also throttle device calls and send idle notices. Never wait for a device inside a transaction.

/** How often it is worked out from the records whether one is idle. The device is asked every worktreeLookMs at most. */
const ROUND_EVERY_MS = 60_000;

/** A clock set back begins anew. */
const due = (last: number | undefined, now: number, everyMs: number) =>
  last === undefined || now < last || now - last >= everyMs;

export interface WorktreeScan {
  deviceId: string;
  repoPath: string;
  name: string;
  path: string;
  branch: string;
  target: string;
  since: string | null;
  state: 'active' | 'waiting' | 'dirty' | 'unmerged' | 'occupied' | 'eligible' | 'removed' | 'unknown';
  detail?: string;
  preservedPath?: string | null;
  branchDeleted?: boolean | null;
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
async function recycle(ctx: Ctx, row: WorktreeRow, expired: boolean) {
  let since = '';
  const gone = await removeWorktree(ctx, row, {
    by: 'system',
    discard: false,
    unlessOccupied: !expired,
    may(current, uses) {
      const after = worktreeRecycleLimit(ctx, coordinatorRow(ctx.db, current.coordinatorId));
      const time = recycleTime(current, uses, after, Date.parse(ctx.now()));
      if (
        !time.ready ||
        !time.since ||
        (expired && !time.expired) ||
        current.createdAt !== row.createdAt ||
        current.target !== row.target
      )
        refuse({ kind: 'worktree_in_use', name: row.name, by: [] });
      since = time.since;
    },
  });
  const told = gone.coordinatorId;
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
  return gone;
}

/** Tells of one the system leaves, once: only a Coordinator that is open can do something about it. */
function tell(ctx: Ctx, tx: Tx, key: WorktreeRow): void {
  const row = worktreeRow(tx, key);
  if (!row?.observation || row.recycledAt || row.idleNoticedAt) return;
  const uses = usesOf(tx, row);
  const maker = coordinatorRow(tx, row.coordinatorId);
  const { since, expired } = recycleTime(row, uses, worktreeRecycleLimit(ctx, maker), Date.parse(ctx.now()));
  if (!expired || since === null) return;
  const told = answerableForIdle(tx, row, uses);
  if (!told) return;
  const madeBy = told === row.coordinatorId ? null : { id: row.coordinatorId, title: maker?.title ?? null };
  const { name, path, branch, target } = row;
  const { exists, branchExists, ahead, dirty, integrated } = row.observation;
  const seen = { exists, branchExists, ahead, dirty, integrated };
  record(ctx, tx, told, { event: 'worktree_idle', madeBy, name, path, branch, target, seen, since });
  patchWorktree(tx, row, { idleNoticedAt: ctx.now() });
}

/** The same dry run works with a read-only database and local git before the first upgrade. */
export function previewWorktrees(db: Tx, git: GitReader, now: number) {
  return round(db, git, now);
}

async function round(
  db: Tx,
  git: GitReader,
  now: number,
  options?: { ctx: Ctx; mode: 'preview' | 'apply' | 'automatic' },
) {
  const ctx = options?.mode === 'preview' ? undefined : options?.ctx;
  const automatic = options?.mode === 'automatic';
  const left: WorktreeRow[] = [];
  const report: WorktreeScan[] = [];
  const rows = standingWorktrees(db);
  const related = relatedUses(db, rows);
  for (const row of rows) {
    if (ctx?.closed) break;
    const id = worktreeId(row);
    const uses = related.get(id)!;
    const maker = coordinatorRow(db, row.coordinatorId);
    const after =
      maker?.preference?.worktrees?.recycleAfterMs ??
      options?.ctx.limits.worktreeRecycleMs ??
      DEFAULTS.worktreeRecycleMs;
    const { ready, since, expired } = recycleTime(row, uses, after, now);
    if (ctx && row.idleNoticedAt && !since) patchWorktree(db, row, { idleNoticedAt: null });
    const { name, path, branch, target, deviceId, repoPath } = row;
    const item: WorktreeScan = {
      name,
      path,
      branch,
      target,
      deviceId,
      repoPath,
      since,
      state: !since ? 'active' : ready ? 'unknown' : 'waiting',
    };
    report.push(item);
    if (!ready) continue;
    if (ctx && automatic) {
      // After an upgrade, don't delete a backlog on the first tick. A manual scan is still immediate.
      const { startedAt } = ctx.worktrees;
      if (now >= startedAt && now - startedAt < MERGED_GRACE_MS && recycleTime(row, uses, after, startedAt).ready)
        continue;
      if (!due(ctx.worktrees.lookedAt.get(id), now, ctx.limits.worktreeLookMs)) continue;
      ctx.worktrees.lookedAt.set(id, now);
    }
    try {
      const looked = ctx ? await observeWorktree(ctx, row, !expired) : await previewOne(db, git, row, !expired);
      if (ctx?.closed || !looked?.seen) {
        item.detail = looked?.row.problem ?? 'device unavailable';
        continue;
      }
      const { seen } = looked;
      item.target = looked.row.target;
      if (!safeToRecycle(seen)) {
        item.state = seen.dirty ? 'dirty' : 'unmerged';
        if (automatic && expired) left.push(row);
      } else if (!expired && seen.exists && seen.occupied !== null) {
        item.state = 'occupied';
        item.detail = seen.occupied ?? 'occupancy unknown';
      } else if (!ctx) {
        item.state = 'eligible';
      } else {
        const gone = await recycle(ctx, looked.row, expired);
        item.state = 'removed';
        item.preservedPath = gone.preservedPath;
        item.branchDeleted = gone.branchDeleted;
      }
    } catch (error) {
      if (error instanceof WorkRuleError) {
        item.detail = worktreeRow(db, row)?.problem ?? error.reason.kind;
        if (error.reason.kind === 'worktree_failed' && error.reason.code === 'worktree_occupied')
          item.state = 'occupied';
      } else {
        item.detail = String(error);
        ctx?.log.error('a worktree nobody uses could not be seen to', { worktree: row.name, error: String(error) });
      }
    }
  }
  if (ctx && left.length && !ctx.closed) ctx.db.transaction((tx) => left.forEach((row) => tell(ctx, tx, row)));
  return report;
}

async function previewOne(db: Tx, git: GitReader, row: WorktreeRow, checkOccupancy: boolean) {
  const { answer, target } = await mergeTarget(db, git, row, checkOccupancy);
  return {
    row: { ...row, target, problem: answer.ok ? null : answer.error.message },
    seen: answer.ok ? answer.payload : null,
  };
}

/** Manual rounds bypass scheduling but never the usage, git or process checks. */
export async function scanWorktrees(ctx: Ctx, apply: boolean) {
  const git = ctx.host.worktrees;
  if (!git || ctx.closed) throw Error('worktrees_unavailable');
  if (ctx.worktrees.recycling) throw Error('worktree_scan_busy');
  ctx.worktrees.recycling = true;
  try {
    return await round(ctx.db, git, Date.parse(ctx.now()), { ctx, mode: apply ? 'apply' : 'preview' });
  } finally {
    ctx.worktrees.recycling = false;
  }
}

/** From tick: a round, unless the last one is still on its way or was a moment ago. */
export function recycleWorktrees(ctx: Ctx, at: string): void {
  const now = Date.parse(at);
  const { worktrees } = ctx;
  if (!ctx.host.worktrees || ctx.closed || worktrees.recycling || !due(worktrees.roundAt, now, ROUND_EVERY_MS)) return;
  worktrees.roundAt = now;
  worktrees.recycling = true;
  void round(ctx.db, ctx.host.worktrees, now, { ctx, mode: 'automatic' })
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
    return idleSince(row, uses) !== null && answerableForIdle(tx, row, uses) === coordinatorId;
  });
}
