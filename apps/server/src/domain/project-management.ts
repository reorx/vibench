import { join } from 'node:path';
import { crdCoordinators } from '@vibench/coordinator';
import type {
  DeletedProject,
  DeleteProjectInput,
  DeleteProjectResponse,
  Project,
  ProjectDetailsResponse,
  ProjectFolder,
  ProjectListResponse,
  ProjectUse,
} from '@vibench/http';
import { and, asc, count, desc, eq, isNotNull, ne, sql } from 'drizzle-orm';
import type { WebEvent, WebEventBus } from '../bus.ts';
import type { Db, Tx } from '../db/client.ts';
import { categories, devices, issues, projects, projectWorkspaces } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import type { Logger } from '../logger.ts';
import type { CoordinatorService } from './coordinators.ts';
import { deckProjects } from './deck/reads.ts';
import { scopeOf } from './deck/scope.ts';
import { coordinatorTransaction } from './deck/start.ts';
import { busyIssues } from './issue-sessions/project-leave.ts';
import type { IssueSessionService } from './issue-sessions/service.ts';
import { liveProjects } from './live-projects.ts';
import type { DeviceService } from './devices.ts';
import { findProjectFolder, refuseBroad } from './project-folder.ts';
import { observeProjectGit, projectChanged } from './project-git.ts';
import { projectExists } from './projects.ts';
import { requireLiveProject, requireProject } from './queries.ts';
import { type ProjectRow, toProjectView } from './views.ts';

// Project 管理 (kb/plans/2026-12-25-project-management/index.md): the list, the settings of one, renaming, deleting
// and restoring, and saying where its folder is now. Deleting marks the row and stops what runs; the records stay.
// Nothing on the device's disk is touched, but for the files that tie git worktrees to a repository that was moved.

/** A list that is read again keeps what it knows of a folder for this long. */
const LOOK_AGAIN_MS = 60_000;
/** For the settings, and for a folder that was missing: it may be back already. */
const LOOK_AGAIN_SOON_MS = 3_000;
const LOOKS_AT_ONCE = 4;

export interface ProjectManagementOptions {
  db: Db;
  bus: WebEventBus;
  gateway: DispatcherGateway;
  devices: DeviceService;
  coordinators: Pick<CoordinatorService, 'endWithProject' | 'coordinators'>;
  sessions: Pick<IssueSessionService, 'leaveProject' | 'returnToProject'>;
  /** Which folders the devices with access to this one may read (device-access.ts). */
  syncRoots: (deviceId: string) => Promise<void>;
  now: () => Date;
  logger: Logger;
}

/**
 * macOS asks the user before a program reads these: opening the list must not make the prompt appear
 * (the Dispatcher's protectedLocations, apps/dispatcher/src/privacy.ts).
 */
export function guardedByMacos(path: string, home: string | null, os: string): boolean {
  if (os !== 'darwin') return false;
  const guarded = ['Library/Mobile Documents', 'Library/CloudStorage', 'Desktop', 'Documents', 'Downloads'];
  return ['/Volumes', ...(home ? guarded.map((name) => join(home, name)) : [])].some(
    (place) => path === place || path.startsWith(place + '/'),
  );
}

function projectUse(tx: Tx, projectId: string): ProjectUse {
  const coordinators = tx
    .select({ id: crdCoordinators.id, title: crdCoordinators.title })
    .from(crdCoordinators)
    .where(and(eq(crdCoordinators.hostTag, projectId), eq(crdCoordinators.status, 'open')))
    .orderBy(asc(crdCoordinators.createdAt), asc(crdCoordinators.id))
    .all();
  return { coordinators, issues: busyIssues(tx, projectId) };
}

function recordCounts(tx: Tx, projectId: string) {
  const issue = tx
    .select({ all: count(), open: sql<number>`count(*) filter (where ${issues.state}='open')` })
    .from(issues)
    .where(eq(issues.projectId, projectId))
    .get()!;
  const coordinator = tx
    .select({ all: count(), open: sql<number>`count(*) filter (where ${crdCoordinators.status}='open')` })
    .from(crdCoordinators)
    .where(eq(crdCoordinators.hostTag, projectId))
    .get()!;
  return { issue, coordinator };
}

function requireUnused(tx: Tx, projectId: string): void {
  const use = projectUse(tx, projectId);
  if (use.coordinators.length + use.issues.length === 0) return;
  throw new AppError(409, 'project_in_use', '有进行中的 Coordinator 或会话，先结束它们再换文件夹', undefined, {}, { use });
}

function same(seen: readonly string[], now: readonly { id: string }[]): boolean {
  const ids = new Set(seen);
  return ids.size === now.length && now.every(({ id }) => ids.has(id));
}

export class ProjectManagement {
  private readonly options: ProjectManagementOptions;
  /** How each folder stood, in memory only: a new Server looks again. */
  private readonly folders = new Map<string, { path: string; state: ProjectFolder; at: number }>();
  private readonly looking = new Set<string>();

  constructor(options: ProjectManagementOptions) {
    this.options = options;
  }

  list(): ProjectListResponse {
    const { db, now } = this.options;
    const { rows } = deckProjects(db, now());
    // Project management follows its activity column, independently of the home grid.
    rows.sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '') || a.id.localeCompare(b.id));
    void this.look(false);
    return { projects: rows.map((row) => ({ ...row, folder: this.folderOf(row) })), deleted: this.deleted() };
  }

  private deleted(): DeletedProject[] {
    const { db } = this.options;
    return db
      .select({ project: projects, deviceName: devices.name, removedAt: devices.removedAt })
      .from(projects)
      .innerJoin(devices, eq(devices.id, projects.deviceId))
      .where(isNotNull(projects.deletedAt))
      .orderBy(desc(projects.deletedAt), asc(projects.id))
      .all()
      .map(({ project: { id, name, path, deletedAt }, deviceName, removedAt }) => {
        const { issue, coordinator } = recordCounts(db, id);
        return {
          id,
          name,
          deviceName,
          deviceRemoved: removedAt !== null,
          path,
          deletedAt: deletedAt!,
          issueCount: issue.all,
          coordinatorCount: coordinator.all,
        };
      });
  }

  details(projectId: string): ProjectDetailsResponse {
    const { db } = this.options;
    requireLiveProject(db, projectId);
    void this.look(true, projectId);
    return db.transaction((tx) => {
      const project = scopeOf(tx, projectId)!;
      const { issue, coordinator } = recordCounts(tx, projectId);
      return {
        project: { ...project, folder: this.folderOf(project) },
        coordinators: { open: coordinator.open, ended: coordinator.all - coordinator.open },
        issues: { open: issue.open, closed: issue.all - issue.open },
        use: projectUse(tx, projectId),
      };
    });
  }

  /** The name only: the folder keeps its own. */
  rename(projectId: string, name: string): Project {
    const { db } = this.options;
    const project = db.transaction((tx) => {
      requireLiveProject(tx, projectId);
      return tx.update(projects).set({ name }).where(eq(projects.id, projectId)).returning().get()!;
    });
    this.changed(projectId);
    return toProjectView(project);
  }

  /**
   * The user moved the folder, and says where it is now: the records go on with it. Not while anything runs: a process
   * keeps the directory it began in.
   */
  async move(projectId: string, asked: string): Promise<Project> {
    const { db, gateway, devices, coordinators, now, logger } = this.options;
    const project = requireLiveProject(db, projectId);
    const { deviceId, path: from } = project;
    requireUnused(db, projectId);
    const device = devices.pick(deviceId);
    const found = await findProjectFolder(gateway, device, asked);
    refuseBroad(found, device.home);
    const { root: to, git, branch: currentBranch } = found;
    const worktrees = db.transaction((tx) => {
      if (requireLiveProject(tx, projectId).path !== from) throw projectChanged();
      requireUnused(tx, projectId);
      const there = and(eq(projects.deviceId, deviceId), eq(projects.path, to), ne(projects.id, projectId));
      const other = tx.select().from(projects).where(there).get();
      if (other && other.deletedAt === null) throw projectExists(other);
      if (other)
        throw new AppError(
          409,
          'project_deleted_there',
          `这个文件夹是删除过的项目「${other.name}」的，先在「已删除的」里恢复它`,
        );
      const gitCheckedAt = now().toISOString();
      tx.update(projects).set({ path: to, git, gitCheckedAt, currentBranch }).where(eq(projects.id, projectId)).run();
      return to === from ? [] : coordinators.coordinators.projectMoved(tx, { deviceId, hostTag: projectId, from, to });
    });
    this.folders.set(projectId, { path: to, state: 'ok', at: now().getTime() });
    if (git && to !== from) {
      const repaired = await gateway.sendCommand(deviceId, 'worktree.repair', { repoPath: to, paths: worktrees });
      // Each worktree says for itself that git does not know it (the Coordinator's worktree list).
      if (!repaired.ok) logger.warn('the worktrees of a moved repository were not repaired', { projectId, ...repaired.error });
    }
    this.changed(projectId);
    this.shareRoots(deviceId);
    return toProjectView(requireProject(db, projectId));
  }

  /**
   * Ends what runs and deletes, in one transaction: all of it or nothing. seen: what the user agreed to stop. What
   * runs now is something else: refused, with what it is, and the user is asked again.
   */
  remove(projectId: string, seen: DeleteProjectInput): DeleteProjectResponse {
    const { db, coordinators, sessions, now } = this.options;
    const timestamp = now().toISOString();
    const { restorable, deviceId, events, settle } = coordinatorTransaction(db, (scope) => {
      const { tx } = scope;
      const { deviceId } = requireLiveProject(tx, projectId);
      const use = projectUse(tx, projectId);
      if (!same(seen.coordinatorIds, use.coordinators) || !same(seen.issueIds, use.issues))
        throw new AppError(409, 'project_in_use', '进行中的内容刚刚变了，看一下再删除', undefined, {}, { use });
      const events: WebEvent[] = coordinators.endWithProject(
        scope,
        use.coordinators.map(({ id }) => id),
      );
      const left = sessions.leaveProject(tx, projectId, timestamp);
      events.push(...left.events);
      const { issue, coordinator } = recordCounts(tx, projectId);
      const restorable = issue.all + coordinator.all > 0;
      if (restorable) tx.update(projects).set({ deletedAt: timestamp }).where(eq(projects.id, projectId)).run();
      else {
        for (const table of [categories, projectWorkspaces])
          tx.delete(table).where(eq(table.projectId, projectId)).run();
        tx.delete(projects).where(eq(projects.id, projectId)).run();
      }
      return { restorable, deviceId, events, settle: left.settle };
    });
    this.folders.delete(projectId);
    settle();
    this.options.bus.publish(events);
    this.changed(projectId);
    this.shareRoots(deviceId);
    return { restorable };
  }

  /** The name and the records are back; what was ended stays ended. A Project that is not deleted is answered as it is. */
  restore(projectId: string): Project {
    const { db, sessions } = this.options;
    const restored = db.transaction((tx) => {
      const project = requireProject(tx, projectId);
      if (project.deletedAt === null) return null;
      const device = tx.select().from(devices).where(eq(devices.id, project.deviceId)).get()!;
      if (device.removedAt !== null)
        throw new AppError(409, 'device_removed', `设备「${device.name}」已经移除，重新接入后才能恢复`);
      tx.update(projects).set({ deletedAt: null }).where(eq(projects.id, projectId)).run();
      sessions.returnToProject(tx, projectId);
      return project;
    });
    if (restored) {
      this.changed(projectId);
      this.shareRoots(restored.deviceId);
    }
    return toProjectView(requireProject(db, projectId));
  }

  private changed(projectId: string): void {
    this.options.bus.publish([{ type: 'deck.changed', projectId }]);
  }

  /** The user's change is made: a device that cannot be told now is told as it connects or by the next change. */
  private shareRoots(deviceId: string): void {
    this.options.syncRoots(deviceId).catch((error: unknown) => {
      this.options.logger.warn('the folders shared with other devices were not updated', {
        deviceId,
        error: String(error),
      });
    });
  }

  // ---- whether the folders are there ----

  private folderOf({ id, path }: Pick<Project, 'id' | 'path'>): ProjectFolder {
    const known = this.folders.get(id);
    return known?.path === path ? known.state : null;
  }

  /**
   * Looks at the folders in the background; the answer does not wait for it, and a change is pushed. The list
   * leaves the places macOS guards alone, the settings of one Project (id) look there too.
   */
  private async look(guarded: boolean, id?: string): Promise<void> {
    const { db, gateway, now, logger } = this.options;
    const at = now().getTime();
    const waiting = db
      .select({ project: projects, home: devices.home, os: devices.os })
      .from(projects)
      .innerJoin(devices, eq(devices.id, projects.deviceId))
      .where(and(liveProjects, id === undefined ? undefined : eq(projects.id, id)))
      .all()
      .filter(({ project: { id, path, deviceId }, home, os }) => {
        const known = this.folders.get(id);
        const fresh = guarded || known?.state === 'missing' ? LOOK_AGAIN_SOON_MS : LOOK_AGAIN_MS;
        if (known?.path === path && known.at > at - fresh) return false;
        return !this.looking.has(id) && gateway.isOnline(deviceId) && (guarded || !guardedByMacos(path, home, os));
      })
      .map(({ project }) => project);
    for (const project of waiting) this.looking.add(project.id);
    const next = async () => {
      for (let project = waiting.shift(); project; project = waiting.shift()) {
        const { id } = project;
        await this.lookAt(project)
          .catch((error: unknown) =>
            logger.warn('a Project folder was not looked at', { projectId: id, error: String(error) }),
          )
          .finally(() => this.looking.delete(id));
      }
    };
    await Promise.all(Array.from({ length: LOOKS_AT_ONCE }, next));
  }

  private async lookAt(project: ProjectRow): Promise<void> {
    const { db, gateway, now } = this.options;
    const { id, path } = project;
    let state: ProjectFolder = 'ok';
    let git = project.git;
    try {
      git = await observeProjectGit(db, gateway, project, now);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // Not there, or a link to another folder is in its place. Anything else says nothing about the folder.
      if (error.code !== 'path_not_found' && error.code !== 'project_changed') return;
      state = 'missing';
    }
    const current = db.select().from(projects).where(eq(projects.id, id)).get();
    if (current?.path !== path || current.deletedAt !== null) return;
    const before = this.folderOf(project);
    this.folders.set(id, { path, state, at: now().getTime() });
    if ((before ?? 'ok') !== state || git !== project.git) this.changed(id);
  }
}
