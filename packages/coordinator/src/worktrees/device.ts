import type { WorktreeObservation } from '@vibench/protocol';
import type { Ctx } from '../context.ts';
import { resolvePath } from '../files/paths.ts';
import type { CoordinatorWorktrees, Tx, WorktreeAnswer } from '../host.ts';
import { refuse } from '../refusal.ts';
import type { CoordinatorRow, WorktreeRow } from '../schema.ts';
import { patchWorktree, putWorktree, recordWorktreeUse, type WorktreeKey } from '../store.ts';
import { validWorktreeName, worktreeBranch } from './names.ts';
import {
  deviceWorktrees,
  projectWorktrees,
  usesOf,
  worktreeId,
  worktreeKey,
  worktreeRow,
  worktreesOfWorker,
} from './records.ts';
import { mergeTarget, restoreTarget } from './target.ts';
import type { RelatedUse } from './usage.ts';

// What is done to a worktree on its device (kb/plans/2026-12-25-coordinator-worktrees.md): made, taken on, brought back,
// looked at, removed. Each asks the device outside any transaction and records what it answered right after, in one of its
// own: the directory is there or gone from then on, whatever becomes of the call it was for. What is done to one worktree
// happens one after the other. Git is the truth: nothing here is worked out from what was recorded before.

type Worktrees = CoordinatorWorktrees;
type Failure = Extract<WorktreeAnswer<'worktree.create'>, { ok: false }>['error'];

/** Explicit repositories must be resolved on the Coordinator's device before looking up a name. */
export async function resolveRepo(ctx: Ctx, coordinator: CoordinatorRow, repo?: string) {
  const git = ctx.host.worktrees;
  if (!git) refuse({ kind: 'worktree_unavailable' });
  if (repo === undefined) {
    if (!git.usable(coordinator)) refuse({ kind: 'worktree_unavailable' });
    return undefined;
  }
  if (!repo.startsWith('/')) refuse({ kind: 'worktree_repo' });
  const { deviceId } = coordinator;
  const answer = await git.validate(deviceId, repo);
  if (!answer.ok) refuse({ kind: 'worktree_repo', problem: problemText(answer.error) });
  const root = answer.payload.gitRoot;
  if (!root || deviceWorktrees(ctx.db, deviceId).some((row) => row.path === root)) refuse({ kind: 'worktree_repo' });
  return root;
}

/** The device was not there to look: nothing is known of the worktree. */
const UNREACHABLE = new Set(['dispatcher_offline', 'dispatcher_disconnected', 'command_timeout', 'shutting_down']);

const problemText = ({ message, detail }: Failure) => [message, detail].filter(Boolean).join('\n');

/** Runs after everything asked of this worktree before. */
function oneByOne<T>(ctx: Ctx, key: WorktreeKey, run: () => Promise<T>): Promise<T> {
  const id = worktreeId(key);
  const { queues } = ctx.worktrees;
  const result = (queues.get(id) ?? Promise.resolve()).then(run);
  const done = result.then(
    () => {},
    () => {},
  );
  queues.set(id, done);
  void done.then(() => {
    if (queues.get(id) === done) queues.delete(id);
  });
  return result;
}

/** Everyone who sees this worktree looks again. */
function tellUsers(ctx: Ctx, row: Pick<WorktreeRow, 'coordinatorId'>, uses: readonly RelatedUse[]): void {
  for (const id of new Set([row.coordinatorId, ...uses.map((use) => use.coordinatorId)])) ctx.changed(id);
}

async function look(ctx: Ctx, worktrees: Worktrees, row: WorktreeRow, checkOccupancy?: boolean) {
  const { target, answer } = await mergeTarget(ctx.db, worktrees, row, checkOccupancy);
  if (ctx.closed || (!answer.ok && UNREACHABLE.has(answer.error.code))) return { row, seen: null };
  // Older devices drop the request field and return no occupied value. Keep their long grace period.
  const problem =
    checkOccupancy && answer.ok && answer.payload.exists && answer.payload.occupied !== null
      ? (answer.payload.occupied ?? 'occupancy unknown')
      : null;
  patchWorktree(
    ctx.db,
    row,
    answer.ok
      ? { target, observation: answer.payload, observedAt: ctx.now(), problem }
      : { problem: problemText(answer.error) },
  );
  tellUsers(ctx, row, usesOf(ctx.db, row));
  return { row: worktreeRow(ctx.db, row) ?? row, seen: answer.ok ? answer.payload : null };
}

/** What git says of it now, recorded. seen: null when the device could not say. */
export function observeWorktree(
  ctx: Ctx,
  key: WorktreeKey,
  checkOccupancy?: boolean,
): Promise<{ row: WorktreeRow; seen: WorktreeObservation | null } | null> {
  return oneByOne(ctx, key, async () => {
    const row = worktreeRow(ctx.db, key);
    if (!ctx.host.worktrees || !row || row.recycledAt) return null;
    return look(ctx, ctx.host.worktrees, row, checkOccupancy);
  });
}

/** One that can be worked in now, as far as is known; nothing is asked of the device. */
export function usableWorktree(ctx: Ctx, tx: Tx, { coordinator, by, repo }: WorktreeMaker, name: string): WorktreeRow {
  if (!ctx.host.worktrees || (!repo && !ctx.host.worktrees.usable(coordinator)))
    refuse({ kind: 'worktree_unavailable' });
  const caller = callerOf(by);
  const row = worktreeRow(tx, worktreeKey(coordinator, name, repo));
  if (!row) refuse({ kind: 'worktree_unknown', name, caller });
  if (row.recycledAt) refuse({ kind: 'worktree_recycled', name, caller });
  checkDirectory(ctx, row, caller);
  return row;
}

export function checkDirectory(ctx: Ctx, row: WorktreeRow, caller: 'worker' | 'router'): void {
  const { name } = row;
  if (ctx.worktrees.removing.has(worktreeId(row))) refuse({ kind: 'worktree_removing', name });
  if (row.observation?.exists === false) refuse({ kind: 'worktree_missing', name, path: row.path, caller });
}

/** After a turn of a Worker: what git says of every worktree it has to do with, once this transaction is over. */
export function lookAfterTurn(ctx: Ctx, coordinator: CoordinatorRow, worker: string): void {
  if (!ctx.host.worktrees) return;
  queueMicrotask(() => {
    if (ctx.closed) return;
    for (const row of worktreesOfWorker(ctx.db, coordinator, worker))
      observeWorktree(ctx, row).catch((error: unknown) =>
        ctx.log.error('a worktree could not be looked at', { worktree: row.name, error: String(error) }),
      );
  });
}

export interface WorktreeRequest {
  name: string;
  base?: string;
  /** The number of a Task of the Coordinator. */
  task?: number;
  existing?: { path: string; branch: string };
}
export interface MadeWorktree {
  row: WorktreeRow;
  how: 'new' | 'adopted' | 'restored';
}
/** Who asks: the Router (`router`) or a Worker of this Coordinator, by its name. */
export interface WorktreeMaker {
  repo?: string;
  coordinator: CoordinatorRow;
  by: string;
}

const callerOf = (by: string) => (by === 'router' ? 'router' : 'worker');

/** The name is recorded and its directory was there when last looked at. */
const stands = (row: WorktreeRow | undefined): row is WorktreeRow =>
  row !== undefined && row.recycledAt === null && row.observation?.exists !== false;

/** The same, and it is not being removed. */
export const standsNow = (ctx: Ctx, row: WorktreeRow): boolean =>
  stands(row) && !ctx.worktrees.removing.has(worktreeId(row));

/** Why it cannot be made, as far as the records say; nothing is asked of the device. */
export function checkRequest(ctx: Ctx, { coordinator, by, repo }: WorktreeMaker, request: WorktreeRequest): void {
  if (!ctx.host.worktrees || (!repo && !ctx.host.worktrees.usable(coordinator)))
    refuse({ kind: 'worktree_unavailable' });
  if (!validWorktreeName(request.name)) refuse({ kind: 'worktree_name' });
  const row = worktreeRow(ctx.db, worktreeKey(coordinator, request.name, repo));
  if (!stands(row)) return;
  const maker = usesOf(ctx.db, row).find((use) => use.coordinatorId === row.coordinatorId);
  refuse({
    kind: 'worktree_exists',
    name: row.name,
    madeBy: {
      who: row.createdBy,
      coordinator:
        row.coordinatorId === coordinator.id
          ? null
          : { id: row.coordinatorId, title: maker?.coordinator.title ?? null },
    },
    caller: callerOf(by),
  });
}

/**
 * Makes it at the place the device gives the branch, or takes on what is there: a worktree made by hand by the same rule,
 * one elsewhere (existing), or one recycled before, at the path it had. The device does the three with the same command;
 * which it was is told by the records and by whether it made the branch. The first to be recorded has made it.
 */
export function makeWorktree(ctx: Ctx, maker: WorktreeMaker, request: WorktreeRequest): Promise<MadeWorktree> {
  const { coordinator, by, repo } = maker;
  const { name, base, task, existing } = request;
  const key = worktreeKey(coordinator, name, repo);
  return oneByOne(ctx, key, async () => {
    checkRequest(ctx, maker, request);
    const worktrees = ctx.host.worktrees!;
    const { deviceId, repoPath } = key;
    const before = worktreeRow(ctx.db, key);
    const place = existing && (await placeOf(ctx, worktrees, { ...coordinator, cwd: repoPath }, existing, base));
    const known = place ?? (before && { path: before.path, branch: before.branch });
    const from = base ?? (!place && before ? await restoreTarget(ctx.db, worktrees, before) : undefined);
    const order = { repoPath, branch: known?.branch ?? worktreeBranch(name), ...(from ? { base: from } : {}) };
    let answer = known
      ? await worktrees.create(deviceId, { ...order, path: known.path, mode: 'restore' })
      : await worktrees.create(deviceId, { ...order, mode: 'new' });
    if (!known && !answer.ok && ['worktree_branch_exists', 'worktree_path_exists'].includes(answer.error.code))
      answer = await worktrees.create(deviceId, { ...order, mode: 'restore' });
    if (!answer.ok) {
      const problem = problemText(answer.error);
      if (before) patchWorktree(ctx.db, key, { problem });
      const unanswered = answer.error.code === 'command_timeout' || answer.error.code === 'dispatcher_disconnected';
      refuse({ kind: 'worktree_failed', action: before ? 'bring back' : 'make', name, problem, unanswered });
    }
    const { path, branch, target, baseCommit, createdBranch } = answer.payload;
    const other = projectWorktrees(ctx.db, { deviceId, cwd: repoPath }).find(
      (row) => row.path === path && row.name !== name,
    );
    // Nothing was made: a directory recorded under another name was there.
    if (other) refuse({ kind: 'worktree_taken', path, name: other.name });
    const how = before && !place ? 'restored' : createdBranch ? 'new' : 'adopted';
    const at = ctx.now();
    const row: WorktreeRow = {
      ...key,
      coordinatorId: coordinator.id,
      createdBy: by,
      adopted: how === 'restored' ? before!.adopted : how === 'adopted',
      task: task ?? null,
      path,
      branch,
      target,
      baseCommit,
      createdAt: at,
      ...STANDING,
      observation: null,
      observedAt: null,
    };
    ctx.db.transaction((tx) => {
      putWorktree(tx, row);
      recordWorktreeUse(tx, {
        deviceId,
        repoPath,
        worktree: name,
        coordinatorId: coordinator.id,
        worker: by,
        how: 'created',
        at,
      });
    });
    return { row: (await look(ctx, worktrees, row)).row, how };
  });
}

/** What a record says of a worktree that was not removed, or no longer is. */
const STANDING = {
  recycledAt: null,
  recycledBy: null,
  branchDeleted: null,
  preservedPath: null,
  idleNoticedAt: null,
  problem: null,
} as const;

/**
 * Where the worktree to take on is. It has to be there: the device would make one at any path given. Never the project
 * directory, which is a worktree of its repository to git.
 */
async function placeOf(
  ctx: Ctx,
  worktrees: Worktrees,
  { deviceId, cwd }: CoordinatorRow,
  existing: { path: string; branch: string },
  base: string | undefined,
) {
  const home = ctx.host.deviceHome?.(deviceId);
  if (!existing.path.startsWith('/') && !existing.path.startsWith('~/')) refuse({ kind: 'worktree_relative' });
  const path = resolvePath(existing.path, { cwd, ...(home === undefined ? {} : { home }) });
  if (!path) refuse({ kind: 'worktree_relative' });
  if (path === resolvePath(cwd, { cwd: '/' })) refuse({ kind: 'worktree_project_dir' });
  const { branch } = existing;
  const seen = await worktrees.status(deviceId, { repoPath: cwd, path, branch, target: base ?? branch });
  if (seen.ok && !seen.payload.exists) refuse({ kind: 'worktree_not_there', path });
  return { path, branch };
}

/**
 * Brings back a worktree that was recycled, or whose directory somebody deleted, at the path it had, for the Workers whose
 * sessions run there; who made it stays. What the device refuses is thrown (worktree_failed).
 */
export function restoreWorktree(ctx: Ctx, key: WorktreeKey): Promise<void> {
  return oneByOne(ctx, key, async () => {
    const row = worktreeRow(ctx.db, key);
    if (!row || stands(row) || !ctx.host.worktrees) return;
    const { deviceId, repoPath, name, path, branch } = row;
    const target = await restoreTarget(ctx.db, ctx.host.worktrees, row);
    const order = { repoPath, path, branch, base: target, mode: 'restore' as const };
    const answer = await ctx.host.worktrees.create(deviceId, order);
    if (!answer.ok) {
      const problem = problemText(answer.error);
      patchWorktree(ctx.db, key, { problem });
      refuse({ kind: 'worktree_failed', action: 'bring back', name, problem });
    }
    patchWorktree(ctx.db, key, { ...STANDING, target });
    // Its last user is long gone until the session it is for is back: leave it time.
    ctx.worktrees.lookedAt.set(worktreeId(key), Date.parse(ctx.now()));
    await look(ctx, ctx.host.worktrees, worktreeRow(ctx.db, key)!);
  });
}

/** Where its tmp/ goes: beside the project's own, by the day it was removed there. */
function preservedPath(ctx: Ctx, { repoPath, name }: WorktreeKey): string {
  // Swedish writes a date as the project's directories do: 2026-12-25.
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: ctx.host.timeZone(), dateStyle: 'short' });
  return `${repoPath}/tmp/${day.format(ctx.host.now())}-${name}`;
}

/**
 * Removes it, its tmp/ copied to the project first, its branch kept unless it is merged. `may` is asked right before the
 * device is, and from then on nobody can begin to use it: it refuses by throwing. discard: with what is not committed.
 */
export function removeWorktree(
  ctx: Ctx,
  key: WorktreeKey,
  {
    by,
    discard,
    may,
    unlessOccupied,
  }: { unlessOccupied?: boolean; by: string; discard: boolean; may(row: WorktreeRow, uses: RelatedUse[]): void },
): Promise<WorktreeRow> {
  return oneByOne(ctx, key, async () => {
    if (ctx.closed) refuse({ kind: 'worktree_unavailable' });
    const id = worktreeId(key);
    const row = worktreeRow(ctx.db, key);
    if (!row || !ctx.host.worktrees) refuse({ kind: 'worktree_unavailable' });
    if (row.recycledAt) refuse({ kind: 'worktree_removed', name: row.name });
    may(row, usesOf(ctx.db, row));
    const { deviceId, repoPath, name, path, branch, target } = row;
    ctx.worktrees.removing.add(id);
    const answer = await ctx.host.worktrees
      .remove(deviceId, {
        repoPath,
        path,
        branch,
        target,
        force: discard,
        ...(by === 'system' && { requireMerged: true }),
        ...(unlessOccupied && { unlessOccupied }),
        deleteMergedBranch: true,
        preserveTmpTo: preservedPath(ctx, key),
      })
      .finally(() => ctx.worktrees.removing.delete(id));
    if (ctx.closed) refuse({ kind: 'worktree_unavailable' });
    if (!answer.ok) {
      patchWorktree(ctx.db, key, { problem: problemText(answer.error) });
      if (answer.error.code === 'worktree_dirty') refuse({ kind: 'worktree_dirty', name, files: answer.error.detail });
      const unanswered = answer.error.code === 'command_timeout' || answer.error.code === 'dispatcher_disconnected';
      refuse({
        kind: 'worktree_failed',
        action: 'remove',
        name,
        code: answer.error.code,
        problem: problemText(answer.error),
        unanswered,
      });
    }
    const { branchDeleted, preserved } = answer.payload;
    patchWorktree(ctx.db, key, {
      ...STANDING,
      recycledAt: ctx.now(),
      recycledBy: by,
      branchDeleted,
      preservedPath: preserved,
    });
    tellUsers(ctx, row, usesOf(ctx.db, row));
    return worktreeRow(ctx.db, key)!;
  });
}
