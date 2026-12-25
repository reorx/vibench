import type { AddProjectResponse } from '@vibench/http';
import { observeProjectGit } from './project-git.ts';
import { latestRevisionByProject } from './issues/changes.ts';
import { basename } from 'node:path';
import { and, eq, max } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { projects, deviceAccess, issues, sessions } from '../db/schema.ts';
import { AppError, invalidRequest } from '../errors.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import { newId } from '../ids.ts';
import type { DeviceService } from './devices.ts';
import { categoryCounts, seedCategories, listCategories } from './kanban/categories.ts';
import { liveProjects } from './live-projects.ts';
import { findProjectFolder, refuseBroad } from './project-folder.ts';
import { requireProject } from './queries.ts';
import { asReplicaSessions } from '@vibench/sessions';
import { lastSessionUpdate, replicaOfSession } from './issue-sessions/facts.ts';
import { type ProjectSummaryView, type ProjectView, toProjectView } from './views.ts';

export interface AddProjectInput {
  /** An existing directory, on the dispatcher's machine. */
  path: string;
  name?: string;
  deviceId?: string;
}

export function projectExists({ id, name }: Pick<ProjectView, 'id' | 'name'>): AppError {
  return new AppError(409, 'project_exists', `这个文件夹已经添加过了：${name}`, undefined, {}, { projectId: id });
}

export class ProjectService {
  syncRoots?: (id: string) => Promise<void>;
  /** Of a deleted Project whose folder is added again (project-management.ts). */
  restore: (id: string) => ProjectView = (id) => this.get(id);
  private readonly db: Db;
  private readonly gateway: DispatcherGateway;
  private readonly devices: DeviceService;
  private readonly now: () => Date;

  constructor(db: Db, gateway: DispatcherGateway, devices: DeviceService, now: () => Date) {
    this.db = db;
    this.gateway = gateway;
    this.devices = devices;
    this.now = now;
  }

  list(): ProjectView[] {
    return this.db.select().from(projects).where(liveProjects).orderBy(projects.createdAt).all().map(toProjectView);
  }

  /**
   * The project list: every category of each project with its number of issues, and the latest
   * updatedAt of the project's issues and their own sessions (a side agent's is not one of them),
   * plus the latest createdAt of its issues. All projects together.
   */
  listSummaries(): ProjectSummaryView[] {
    const byProject = categoryCounts(this.db);
    const revisions = latestRevisionByProject(this.db);
    const activity = this.db
      .select({
        projectId: issues.projectId,
        session: lastSessionUpdate,
        created: max(issues.createdAt),
      })
      .from(issues)
      .leftJoin(sessions, and(eq(sessions.issueId, issues.id), eq(sessions.role, 'coding')))
      .leftJoin(asReplicaSessions, replicaOfSession)
      .groupBy(issues.projectId)
      .all();
    const latest = new Map(
      activity.map(({ projectId, session }) => {
        const revision = revisions.get(projectId)!;
        return [projectId, session !== null && session > revision ? session : revision];
      }),
    );
    // The left join repeats an issue per session, which does not change its createdAt maximum.
    const created = new Map(activity.map(({ projectId, created }) => [projectId, created]));
    return this.list().map((project) => ({
      ...project,
      categoryCounts: byProject.get(project.id) ?? [],
      lastActivityAt: latest.get(project.id) ?? null,
      lastIssueCreatedAt: created.get(project.id) ?? null,
    }));
  }

  get(projectId: string): ProjectView {
    return toProjectView(requireProject(this.db, projectId));
  }

  async refreshGit(projectId: string): Promise<ProjectView> {
    const project = requireProject(this.db, projectId);
    await observeProjectGit(this.db, this.gateway, project, this.now);
    return this.get(projectId);
  }

  assertRunnableOn(projectId: string, deviceId: string): void {
    const project = this.get(projectId);
    this.devices.pick(deviceId);
    if (project.deviceId === deviceId) return;
    const access = this.db
      .select()
      .from(deviceAccess)
      .where(
        and(
          eq(deviceAccess.subDeviceId, deviceId),
          eq(deviceAccess.masterDeviceId, project.deviceId),
          eq(deviceAccess.state, 'authorized'),
        ),
      )
      .get();
    if (!access) throw invalidRequest('此设备尚未获得项目主设备的授权');
  }

  listCategories(projectId: string) {
    return listCategories(this.db, projectId);
  }

  /** The dispatcher checks the path; use the repository root when available. */
  async add(input: AddProjectInput): Promise<AddProjectResponse> {
    const device = this.devices.pick(input.deviceId);
    const found = await findProjectFolder(this.gateway, device, input.path);
    refuseBroad(found, device.home);
    const { dir, root, git, branch: currentBranch } = found;
    const existing = this.db
      .select()
      .from(projects)
      .where(and(eq(projects.deviceId, device.id), eq(projects.path, root)))
      .get();
    if (existing && existing.deletedAt === null)
      throw projectExists(existing);
    if (existing) {
      this.db
        .update(projects)
        .set({ git, gitCheckedAt: this.now().toISOString(), currentBranch })
        .where(eq(projects.id, existing.id))
        .run();
      return { project: this.restore(existing.id), dir, restored: true };
    }

    const view = this.db.transaction((tx) => {
      const timestamp = this.now().toISOString();
      const row = tx
        .insert(projects)
        .values({
          id: newId('prj'),
          deviceId: device.id,
          name: input.name ?? basename(root),
          path: root,
          git,
          gitCheckedAt: timestamp,
          currentBranch,
          createdAt: timestamp,
        })
        .returning()
        .get();
      seedCategories(tx, row.id, timestamp);
      return toProjectView(row);
    });
    await this.syncRoots?.(device.id);
    return { project: view, dir, restored: false };
  }
}
