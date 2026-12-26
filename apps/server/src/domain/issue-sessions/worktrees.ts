import { updateSettings, runOf } from './runs.ts';
import { recordActivity } from './activities.ts';
import type { WebEvent } from '../../bus.ts';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ProtocolError, ResultPayload } from '@vibench/protocol';
import { eq } from 'drizzle-orm';
import type { WebEventBus } from '../../bus.ts';
import type { Db, Tx } from '../../db/client.ts';
import { type IssueWorktreeRow, type StoredWorktreeProblem, issueWorktrees } from '../../db/schema.ts';
import { AppError, commandFailed } from '../../errors.ts';
import type { DispatcherGateway } from '../../gateway/gateway.ts';
import { WORKTREE_REMOVE_TIMEOUT_MS } from '../worktree-removal.ts';
import type { Logger } from '../../logger.ts';
import { factsOf } from './facts.ts';
import { issueChanged, revisionOf, startRevisionOf } from '../issues/changes.ts';
import { requireProject, sessionsOfIssue } from '../queries.ts';
import { composePlacementNote } from '@vibench/prompts';
import {
  type IssueReader,
  type IssueRow,
  type IssueView,
  type ProjectRow,
  isAlive,
  isEnded,
  worktreeState,
} from '../views.ts';

export interface Placement {
  deviceId: string;
  cwd: string;
  systemAppend: string | null;
}

const OFFLINE: ProtocolError = { code: 'dispatcher_offline', message: 'Dispatcher 不在线' };
/** Failures that say nothing about the worktree: the device is not there to look. */
const UNREACHABLE = new Set(['dispatcher_offline', 'dispatcher_disconnected']);

/**
 * The worktrees of worktree issues (kb/docs/server-api.md, "worktree Issue 的 worktree"). It makes
 * the worktree on an issue's first start, places the issue's sessions in it, looks at it with git,
 * removes it once the issue ended and makes it again at its path when the issue is reopened. What
 * it does for one issue happens one step after the other, so that an older reply never overwrites
 * a newer one.
 */
export class WorktreeService {
  private readonly issueView: IssueReader;
  private readonly db: Db;
  private readonly gateway: DispatcherGateway;
  private readonly bus: WebEventBus;
  private readonly now: () => Date;
  private readonly logger: Logger;
  /** Per issue, the end of what is queued for it. Never rejects. */
  private readonly queues = new Map<string, Promise<void>>();
  /** Issues whose worktree.create is on its way. */
  private readonly creating = new Set<string>();
  private closed = false;

  constructor(
    db: Db,
    gateway: DispatcherGateway,
    bus: WebEventBus,
    now: () => Date,
    logger: Logger,
    issueView: IssueReader,
  ) {
    this.issueView = issueView;
    this.db = db;
    this.gateway = gateway;
    this.bus = bus;
    this.now = now;
    this.logger = logger;
  }

  has(issueId: string): boolean {
    return this.row(issueId) !== undefined;
  }

  /**
   * Where the first session of a worktree issue runs. The first time, the worktree is made on the
   * project's master, on its persisted task branch off the branch the project directory is on, and
   * looked at once. From then on the issue's working directory is that path. Failures are thrown
   * as AppError, for the start to return as its startError.
   */
  placementForStart(
    issue: IssueRow,
    project: ProjectRow,
    expectedRevision: string,
  ): Promise<Placement & { expectedRevision: string }> {
    return this.create(issue, project, expectedRevision);
  }

  switchToWorktree(issue: IssueRow, project: ProjectRow): Promise<Placement> {
    return this.create(issue, project, revisionOf(this.db, issue), true);
  }

  private create(
    issue: IssueRow,
    project: ProjectRow,
    expectedRevision: string,
    switching = false,
  ): Promise<Placement & { expectedRevision: string }> {
    return this.serial(issue.id, async () => {
      const existing = this.row(issue.id);
      if (existing) {
        if (worktreeState(existing, false) === 'missing') throw worktreeMissing(existing);
        return { ...toPlacement(existing, project.path), expectedRevision };
      }
      const branch = issue.taskBranch;
      // Until the row is written, holds() answers from here: no gap for an edit to slip through.
      this.creating.add(issue.id);
      try {
        let created = await this.gateway.sendCommand(project.deviceId, 'worktree.create', {
          repoPath: project.path,
          branch,
          mode: 'new',
        });
        for (let attempt = 2; !created.ok && attempt <= 20; attempt++) {
          if (!['worktree_branch_exists', 'worktree_path_exists'].includes(created.error.code)) break;
          created = await this.gateway.sendCommand(project.deviceId, 'worktree.create', {
            repoPath: project.path,
            branch: `${branch}-${attempt}`,
            mode: 'new',
          });
        }
        if (!created.ok) throw createFailed(created.error, branch);
        const payload = created.payload;
        const timestamp = this.now().toISOString();
        const events: WebEvent[] = [];
        const row = this.db.transaction((tx) => {
          if (switching) {
            runOf(tx, issue.id);
            updateSettings(tx, issue.id, { workspace: 'worktree' });
            events.push(
              ...recordActivity(
                tx,
                {
                  issueId: issue.id,
                  kind: 'edited',
                  data: { changes: [{ field: 'workspace', before: 'main', after: 'worktree' }] },
                },
                timestamp,
              ).webEvents,
            );
          }
          const renamed = payload.branch !== issue.taskBranch;
          const currentVersion = switching ? revisionOf : startRevisionOf;
          const unchanged = currentVersion(tx, issue.id) === expectedRevision;
          if (renamed) {
            updateSettings(tx, issue.id, { taskBranch: payload.branch });
          }
          const inserted = tx
            .insert(issueWorktrees)
            .values({
              issueId: issue.id,
              deviceId: project.deviceId,
              path: payload.path,
              branch: payload.branch,
              target: payload.target,
              baseCommit: payload.baseCommit,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .returning()
            .get();
          // Switching and renaming used to advance separately but publish only after insertion.
          if (switching && renamed) issueChanged(tx, issue.id, timestamp, 'touched', 'defer');
          if (switching || renamed) events.push(...issueChanged(tx, issue.id, timestamp, 'touched'));
          if (renamed && unchanged && !switching) expectedRevision = startRevisionOf(tx, issue.id);
          return inserted;
        });
        this.bus.publish(events);
        void this.queueObserve(issue.id);
        return { ...toPlacement(row, project.path), expectedRevision };
      } finally {
        this.creating.delete(issue.id);
      }
    });
  }

  /**
   * The issue has a worktree, or one is being made for it: whatever the start that made it goes on
   * to do, the worktree is there, so the issue stays a worktree issue.
   */
  holds(issueId: string): boolean {
    return this.creating.has(issueId) || this.has(issueId);
  }

  /**
   * Refuses when the directory of an open issue is gone (state missing): removed when it ended and
   * not rebuilt, or seen gone. With `cwd`, only what runs in the worktree: a session left in the
   * project directory goes on. Merging checks it before anything else happens.
   */
  requireUsable(issueId: string, cwd?: string): void {
    const row = this.row(issueId);
    if (row && (cwd === undefined || cwd === row.path) && worktreeState(row, false) === 'missing')
      throw worktreeMissing(row);
  }

  /** Where the later sessions of a worktree issue run (executing a plan, merging). null without a worktree. */
  placement(issueId: string): Placement | null {
    const row = this.row(issueId);
    if (!row) return null;
    return toPlacement(row, this.projectPath(issueId));
  }

  /** Looks at the worktree after whatever is under way for the issue. Failures are only logged. */
  queueObserve(issueId: string): Promise<void> {
    return this.queue(issueId, 'could not look at the worktree', async () => {
      await this.observe(issueId);
    });
  }

  /** Looks now, for the user: the device has to be there. */
  async refresh(issueId: string): Promise<IssueView> {
    const row = this.requireRow(issueId);
    if (!this.gateway.isOnline(row.deviceId)) throw commandFailed(OFFLINE);
    const unreachable = await this.serial(issueId, () => this.observe(issueId));
    if (unreachable) throw commandFailed(unreachable);
    return this.issueView(this.db, issueId);
  }

  /**
   * Await an online observation; offline callers get the last known result. Callers decide whether
   * its checkedAt is fresh enough for their decision.
   */
  async observeNow(issueId: string): Promise<IssueWorktreeRow['observation']> {
    const row = this.row(issueId);
    if (row && this.gateway.isOnline(row.deviceId)) await this.serial(issueId, () => this.observe(issueId));
    return this.row(issueId)?.observation ?? null;
  }

  async unmergedWork(issueId: string): Promise<string | null | undefined> {
    const row = this.row(issueId);
    if (!row) return undefined;
    const seen = await this.observeNow(issueId);
    if (!seen) return undefined;
    const commits = seen.integrated ? 0 : (seen.ahead ?? 0);
    const changes = seen.dirty ?? 0;
    const parts = [
      ...(commits > 0 ? [`任务分支上有 ${commits} 个提交没有合并到 ${row.target}`] : []),
      ...(changes > 0 ? [`worktree 里有 ${changes} 处改动没有提交`] : []),
    ];
    return parts.length ? parts.join('，') : null;
  }

  async checkUnmerged(issueId: string): Promise<void> {
    const message = await this.unmergedWork(issueId);
    if (typeof message === 'string') throw new AppError(409, 'worktree_unmerged', message);
  }

  /**
   * Removes the worktree of an ended issue, after whatever is under way for it: tmp/ copied to the
   * project's tmp/ first, the task branch deleted too once it is in the target. A failure is kept as
   * the problem, for the card to show and to try again from.
   */
  queueRecycle(issueId: string, force = false): Promise<void> {
    return this.queue(issueId, 'could not recycle the worktree', () => this.remove(issueId, force));
  }

  /**
   * After the issue was reopened: a worktree that was removed is made again at its path. One that
   * could not be removed is still there and in use again, so the failure no longer says anything.
   * Queued behind a removal still on its way, which decides which of the two it is.
   */
  queueReopened(issueId: string): Promise<void> {
    return this.queue(issueId, 'could not rebuild the worktree', async () => {
      const row = this.row(issueId);
      if (!row || this.ended(issueId)) return;
      if (row.recycledAt !== null) return this.restore(issueId);
      if (row.problem?.action === 'recycle') this.update(issueId, { problem: null });
    });
  }

  /**
   * 重建 on the card: the worktree of an open issue made again at its path, in the background. Not
   * while an agent is at work in any session of the issue, older ones too: what it is doing may be
   * what the directory is about.
   */
  rebuild(issueId: string): IssueView {
    const row = this.requireRow(issueId);
    if (this.ended(issueId)) throw new AppError(409, 'issue_ended', 'Issue 已结束，重新打开时会重建 worktree');
    const busy = sessionsOfIssue(this.db, issueId)
      .map((session) => factsOf(this.db, session))
      .some((facts) => isAlive(facts) && (facts.turnActive || facts.backgroundTasks > 0));
    if (busy) {
      throw new AppError(409, 'worktree_busy', 'Agent 正在工作，等它停下来再重建');
    }
    if (!this.gateway.isOnline(row.deviceId)) throw commandFailed(OFFLINE);
    void this.queue(issueId, 'could not rebuild the worktree', () => this.restore(issueId));
    return this.issueView(this.db, issueId);
  }

  /** 回收 / 强制回收 on the card: an ended issue's worktree removed again, in the background. */
  recycle(issueId: string, force: boolean): IssueView {
    const row = this.requireRow(issueId);
    if (!this.ended(issueId)) throw new AppError(409, 'issue_not_ended', 'Issue 还没结束，结束之后才回收 worktree');
    if (row.recycledAt === null) {
      if (!this.gateway.isOnline(row.deviceId)) throw commandFailed(OFFLINE);
      void this.queueRecycle(issueId, force);
    }
    return this.issueView(this.db, issueId);
  }

  /**
   * 快进 on the card (the session service checks the sessions first): the task branch, without
   * commits of its own and without uncommitted changes, moved to the target by the dispatcher
   * (`git merge --ff-only`), then looked at again. Its new head is where the branch's own work
   * starts from, so it becomes baseCommit: the card goes on saying "no commits yet", not "merged".
   */
  async fastForward(issueId: string): Promise<IssueView> {
    const row = this.requireRow(issueId);
    if (this.ended(issueId)) throw new AppError(409, 'issue_ended', 'Issue 已结束，不能快进');
    if (worktreeState(row, false) === 'missing') throw worktreeMissing(row);
    if (!this.gateway.isOnline(row.deviceId)) throw commandFailed(OFFLINE);
    await this.serial(issueId, async () => {
      const current = this.requireRow(issueId);
      const outcome = await this.gateway.sendCommand(current.deviceId, 'worktree.fast_forward', {
        repoPath: this.projectPath(issueId),
        path: current.path,
        branch: current.branch,
        target: current.target,
      });
      if (!outcome.ok) throw fastForwardFailed(outcome.error, current.target);
      const { before, head, commits } = outcome.payload;
      const timestamp = this.now().toISOString();
      const events = this.db.transaction((tx) => {
        const recorded =
          commits > 0
            ? recordActivity(
                tx,
                {
                  issueId,
                  kind: 'worktree_fast_forwarded',
                  data: { target: current.target, from: before, to: head, commits },
                },
                timestamp,
              ).webEvents
            : [];
        const updates = current.baseCommit === head ? [] : write(tx, issueId, { baseCommit: head }, timestamp);
        return [...recorded, ...updates];
      });
      this.bus.publish(events);
      await this.observe(issueId);
    });
    return this.issueView(this.db, issueId);
  }

  close(): void {
    this.closed = true;
  }

  /**
   * worktree.status, stored with the time it was sent and pushed with the issue. A failure is kept
   * as the problem, next to the last observation; one of recycling or rebuilding stays, it says
   * more. Returns the error when the device could not be reached: then nothing is written.
   */
  private async observe(issueId: string): Promise<ProtocolError | undefined> {
    const row = this.row(issueId);
    if (!row || this.closed) return undefined;
    if (!this.gateway.isOnline(row.deviceId)) return OFFLINE;
    const checkedAt = this.now().toISOString();
    const outcome = await this.gateway.sendCommand(row.deviceId, 'worktree.status', {
      repoPath: this.projectPath(issueId),
      path: row.path,
      branch: row.branch,
      target: row.target,
    });
    if (this.closed) return undefined;
    if (!outcome.ok && UNREACHABLE.has(outcome.error.code)) return outcome.error;
    const events = this.db.transaction((tx) => {
      const current = tx.select().from(issueWorktrees).where(eq(issueWorktrees.issueId, issueId)).get();
      if (!current) return undefined;
      const timestamp = this.now().toISOString();
      const ownProblem = current.problem === null || current.problem.action === 'observe';
      if (!outcome.ok && !ownProblem) return undefined;
      if (!outcome.ok)
        return write(tx, issueId, { problem: toProblem('observe', outcome.error, timestamp) }, timestamp);
      const baseCommit = followedBase(current, outcome.payload);
      const changes = {
        observation: { ...outcome.payload, checkedAt },
        ...(ownProblem ? { problem: null } : {}),
        ...(baseCommit !== current.baseCommit ? { baseCommit } : {}),
      };
      // Only the time of the look changed: the issue keeps its updatedAt, so that lists ordered by it
      // do not move because someone opened the issue.
      const { checkedAt: _seen, ...previous } = current.observation ?? {};
      const same =
        isDeepStrictEqual(previous, outcome.payload) &&
        (current.problem === null || !ownProblem) &&
        baseCommit === current.baseCommit;
      return write(tx, issueId, changes, timestamp, same ? 'refreshed' : 'touched');
    });
    if (events) this.bus.publish(events);
    return undefined;
  }

  /**
   * worktree.remove for an ended issue that still has its worktree, and a look after it. tmp/ goes
   * to the project's tmp/<date>-<branch>/; ignored files go with the directory.
   */
  private async remove(issueId: string, force: boolean): Promise<void> {
    const row = this.row(issueId);
    if (!row || this.closed || !this.ended(issueId) || row.recycledAt !== null) return;
    if (!this.gateway.isOnline(row.deviceId)) {
      this.update(issueId, { problem: this.problem('recycle', RECYCLE_OFFLINE) });
      return;
    }
    const repoPath = this.projectPath(issueId);
    const outcome = await this.gateway.sendCommand(
      row.deviceId,
      'worktree.remove',
      {
        repoPath,
        path: row.path,
        branch: row.branch,
        target: row.target,
        ...(force ? { force: true } : {}),
        deleteMergedBranch: true,
        preserveTmpTo: preservedTmpPath(repoPath, row.branch, this.now()),
      },
      WORKTREE_REMOVE_TIMEOUT_MS,
    );
    if (this.closed) return;
    this.update(
      issueId,
      outcome.ok
        ? {
            recycledAt: this.now().toISOString(),
            branchDeleted: outcome.payload.branchDeleted,
            preservedPath: outcome.payload.preserved,
            problem: null,
          }
        : { problem: this.problem('recycle', recycleFailed(outcome.error)) },
    );
    await this.observe(issueId);
  }

  /**
   * worktree.create in restore mode at the worktree's path for an open issue, and a look after it:
   * on the task branch when it is still there, otherwise on a new one off the target.
   */
  private async restore(issueId: string): Promise<void> {
    const row = this.row(issueId);
    if (!row || this.closed || this.ended(issueId)) return;
    if (!this.gateway.isOnline(row.deviceId)) {
      this.update(issueId, { problem: this.problem('rebuild', REBUILD_OFFLINE) });
      return;
    }
    const outcome = await this.gateway.sendCommand(row.deviceId, 'worktree.create', {
      repoPath: this.projectPath(issueId),
      branch: row.branch,
      mode: 'restore',
      base: row.target,
      path: row.path,
    });
    if (this.closed) return;
    if (!outcome.ok) {
      this.update(issueId, { problem: this.problem('rebuild', rebuildFailed(outcome.error, row.target)) });
      return;
    }
    this.update(issueId, {
      recycledAt: null,
      branchDeleted: null,
      preservedPath: null,
      problem: null,
      // A branch found again keeps its history and so its start: merged work still shows as merged.
      ...(outcome.payload.createdBranch ? { baseCommit: outcome.payload.baseCommit } : {}),
    });
    await this.observe(issueId);
  }

  /** Writes what a step did and pushes the issue. */
  private update(issueId: string, changes: Partial<IssueWorktreeRow>): void {
    const events = this.db.transaction((tx) => write(tx, issueId, changes, this.now().toISOString()));
    this.bus.publish(events);
  }

  private problem(action: 'recycle' | 'rebuild', error: ProtocolError): StoredWorktreeProblem {
    return toProblem(action, error, this.now().toISOString());
  }

  private row(issueId: string): IssueWorktreeRow | undefined {
    return this.db.select().from(issueWorktrees).where(eq(issueWorktrees.issueId, issueId)).get();
  }

  /** The worktree of an issue that has to be there: 404 without the issue, no_worktree without a worktree. */
  private requireRow(issueId: string): IssueWorktreeRow {
    runOf(this.db, issueId);
    const row = this.row(issueId);
    if (!row) throw noWorktree();
    return row;
  }

  private ended(issueId: string): boolean {
    return isEnded(runOf(this.db, issueId));
  }

  private projectPath(issueId: string): string {
    return requireProject(this.db, runOf(this.db, issueId).projectId).path;
  }

  /** Runs after whatever is queued for the issue. Failures are only logged. */
  private queue(issueId: string, what: string, work: () => Promise<void>): Promise<void> {
    return this.serial(issueId, work).then(
      () => undefined,
      (error) => this.logger.warn(what, { issueId, error: String(error) }),
    );
  }

  private serial<T>(issueId: string, work: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(issueId) ?? Promise.resolve()).then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(issueId, tail);
    void tail.then(() => {
      if (this.queues.get(issueId) === tail) this.queues.delete(issueId);
    });
    return result;
  }
}

/** A main-branch issue, or a worktree issue that has not made its worktree yet. */
export function noWorktree(): AppError {
  return new AppError(409, 'no_worktree', '这个 Issue 没有 worktree');
}

/**
 * The directory of an open issue is gone. Removed when the issue ended, it is made again after the
 * reopen; seen gone, it is the user's to put back by hand and have git looked at again (KI-118).
 */
export function worktreeMissing(row: Pick<IssueWorktreeRow, 'recycledAt'>): AppError {
  return new AppError(
    409,
    'worktree_missing',
    row.recycledAt === null
      ? 'worktree 的目录不在了。手动恢复之后点「重新检查」'
      : '重新打开后 worktree 还没建回来，等它建好，或者在 worktree 卡片上重建',
  );
}

function toPlacement(row: IssueWorktreeRow, projectPath: string): Placement {
  return {
    deviceId: row.deviceId,
    cwd: row.path,
    systemAppend: composePlacementNote({
      kind: 'worktree',
      path: row.path,
      branch: row.branch,
      target: row.target,
      projectPath,
    }),
  };
}

/** What the user is told when worktree.create fails. The dispatcher's own text stays as the detail. */
function createFailed(error: ProtocolError, branch: string): AppError {
  const raw = error.detail ?? error.message;
  switch (error.code) {
    case 'worktree_no_target':
      return new AppError(
        422,
        error.code,
        '目标分支无法确定：项目目录不在任何分支上（detached HEAD），或者所在的分支还没有提交',
        raw,
      );
    case 'worktree_branch_exists':
      return new AppError(
        422,
        error.code,
        `任务分支 ${branch} 到 ${branch}-20 都已被占用，请在终端里清理分支和 worktree 目录（git worktree list 能查到）后再启动`,
        raw,
      );
    case 'worktree_path_exists':
      return new AppError(422, error.code, 'worktree 的目录已被占用', raw);
    default:
      return commandFailed(error);
  }
}

/** What the user is told when fast-forwarding fails. The dispatcher's own text stays as the detail. */
function fastForwardFailed(error: ProtocolError, target: string): AppError {
  const raw = error.detail ?? error.message;
  switch (error.code) {
    case 'not_fast_forward':
      return new AppError(
        409,
        'worktree_not_fast_forward',
        `任务分支上有自己的提交，不能快进到 ${target}，开一条 rebase 会话`,
        raw,
      );
    case 'worktree_dirty':
      return new AppError(409, error.code, 'worktree 里有未提交的改动，不能快进，开一条 rebase 会话', raw);
    case 'path_not_found':
    case 'path_occupied':
      return new AppError(
        409,
        'worktree_missing',
        'worktree 的目录不在了，或者检出的不是任务分支。手动恢复之后点「重新检查」',
        raw,
      );
    default:
      return commandFailed(error);
  }
}

/** What the user is told when removing the worktree fails. The dispatcher's own text stays as the detail. */
function recycleFailed(error: ProtocolError): ProtocolError {
  const detail = error.detail ?? error.message;
  switch (error.code) {
    case 'worktree_dirty':
      return { code: error.code, message: 'worktree 里有未提交的改动，没有回收', detail };
    case 'path_occupied':
      return { code: error.code, message: 'worktree 的路径上不是这个仓库的 worktree，没有删除', detail };
    default:
      return error;
  }
}

/** What the user is told when making the worktree again fails. */
function rebuildFailed(error: ProtocolError, target: string): ProtocolError {
  const detail = error.detail ?? error.message;
  switch (error.code) {
    case 'worktree_no_target':
      return { code: error.code, message: `目标分支 ${target} 不在了或者还没有提交，没法重建任务分支`, detail };
    case 'worktree_path_exists':
      return { code: error.code, message: 'worktree 的目录已被占用，没有重建', detail };
    default:
      return error;
  }
}

const RECYCLE_OFFLINE: ProtocolError = { code: 'dispatcher_offline', message: '主设备离线，没有回收' };
const REBUILD_OFFLINE: ProtocolError = { code: 'dispatcher_offline', message: '主设备离线，没有重建' };

function toProblem(action: StoredWorktreeProblem['action'], error: ProtocolError, at: string): StoredWorktreeProblem {
  return {
    action,
    code: error.code,
    message: error.message,
    ...(error.detail ? { detail: error.detail } : {}),
    at,
  };
}

/**
 * Where the branch's own work starts, after a look at git (kb/docs/server-api.md「worktree Issue 的
 * worktree」). Rebased onto the target (by a rebase session, or in a terminal): it has commits of its
 * own and is behind no more, so it starts at the merge base. Fast-forwarded elsewhere while it had no
 * commits: the last look saw it at baseCommit, this one at a new head, neither ahead nor behind. A
 * commit made and fast-forward merged into the target between two looks reads the same and is
 * taken for the latter (accepted).
 */
function followedBase(row: IssueWorktreeRow, seen: ResultPayload<'worktree.status'>): string {
  if (seen.ahead === null || seen.behind === null || !seen.head) return row.baseCommit;
  if (seen.ahead > 0 && seen.behind === 0 && seen.mergeBase) return seen.mergeBase;
  if (seen.ahead === 0 && seen.behind === 0 && row.observation?.head?.commit === row.baseCommit)
    return seen.head.commit;
  return row.baseCommit;
}

function write(
  tx: Tx,
  issueId: string,
  changes: Partial<IssueWorktreeRow>,
  timestamp: string,
  what: 'touched' | 'refreshed' = 'touched',
): WebEvent[] {
  tx.update(issueWorktrees)
    .set({ ...changes, updatedAt: timestamp })
    .where(eq(issueWorktrees.issueId, issueId))
    .run();
  return issueChanged(tx, issueId, timestamp, what);
}

/**
 * Where tmp/ of a removed worktree is kept: <project>/tmp/<date>-<branch with every / as ->, the
 * date on the server's clock in its own time zone, which is the user's (the server runs on their
 * machine).
 */
function preservedTmpPath(projectPath: string, branch: string, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return posix.join(projectPath, 'tmp', `${date}-${branch.replaceAll('/', '-')}`);
}
