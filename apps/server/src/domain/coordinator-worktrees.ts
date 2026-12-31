import type { CoordinatorWorktrees } from '@vibench/coordinator';
import type { CommandPayload } from '@vibench/protocol';
import { and, eq, isNull, or } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { issues, issueWorktrees, projects } from '../db/schema.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import { WORKTREE_REMOVE_TIMEOUT_MS } from './worktree-removal.ts';

// The git worktrees of the Coordinators (kb/plans/2026-12-25-coordinator-worktrees.md): the device's own commands, as they
// are. Which worktree is whose is recorded by the Coordinator package. The worktrees of Issues are domain/issue-sessions/worktrees.ts.

export function coordinatorWorktrees(db: Db, gateway: Pick<DispatcherGateway, 'sendCommand'>): CoordinatorWorktrees {
  return {
    usable: ({ hostTag }) =>
      db.select({ git: projects.git }).from(projects).where(eq(projects.id, hostTag)).get()?.git ?? false,
    projectBranch: (deviceId, repoPath) =>
      db
        .select({ branch: projects.currentBranch })
        .from(projects)
        .where(and(eq(projects.deviceId, deviceId), eq(projects.path, repoPath)))
        .get()?.branch ?? null,
    async validate(deviceId, path) {
      const answer = await gateway.sendCommand(deviceId, 'repo.validate', { path });
      if (answer.ok && answer.payload.gitRoot && issueWithWorktree(db, deviceId, { path: answer.payload.gitRoot }))
        return { ok: false, error: { code: 'worktree_of_issue', message: 'The repository is an Issue worktree.' } };
      return answer;
    },
    async create(deviceId, payload) {
      // restore takes on what is there: an Issue's worktree would then have two that remove it.
      const issue = payload.mode === 'restore' && issueWithWorktree(db, deviceId, payload);
      if (issue)
        return {
          ok: false,
          error: { code: 'worktree_of_issue', message: `That worktree or branch belongs to Issue #${issue.number}.` },
        };
      return gateway.sendCommand(deviceId, 'worktree.create', payload);
    },
    status: (deviceId, payload) => gateway.sendCommand(deviceId, 'worktree.status', payload),
    remove: (deviceId, payload) =>
      gateway.sendCommand(deviceId, 'worktree.remove', payload, WORKTREE_REMOVE_TIMEOUT_MS),
    waitForRemoval<T>(pending: Promise<T>, ms: number) {
      let timer: ReturnType<typeof setTimeout>;
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      });
      return Promise.race([pending, deadline]).finally(() => clearTimeout(timer));
    },
  };
}

/** The Issue whose worktree is at this path, or on this branch of the repository. */
function issueWithWorktree(
  db: Db,
  deviceId: string,
  { repoPath, path, branch }: Partial<Pick<CommandPayload<'worktree.create'>, 'repoPath' | 'path' | 'branch'>>,
) {
  return db
    .select({ number: issues.number })
    .from(issueWorktrees)
    .innerJoin(issues, eq(issues.id, issueWorktrees.issueId))
    .innerJoin(projects, eq(projects.id, issues.projectId))
    .where(
      and(
        eq(issueWorktrees.deviceId, deviceId),
        isNull(issueWorktrees.recycledAt),
        or(
          repoPath && branch ? and(eq(projects.path, repoPath), eq(issueWorktrees.branch, branch)) : undefined,
          path === undefined ? undefined : eq(issueWorktrees.path, path),
        ),
      ),
    )
    .get();
}
