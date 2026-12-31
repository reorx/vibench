import type { ApiClient } from '@/lib/api/client.ts';
import type { DeleteProjectInput, Project, ProjectUse } from '@/lib/api/types.ts';
import { isAlive } from '@/lib/session-state.ts';
import { demoEndWithBtw } from '../coordinator/btw-demo.ts';
import { coordinatorsOf, playCoordinator } from './coordinators.ts';
import { projectList } from './deck-views.ts';
import { check } from './folders.ts';
import { withdraw } from './queue.ts';
import { apiError, notFound, type Stage } from './stage.ts';

// Project 管理, as the Server's domain/project-management.ts: the list, one Project's settings, renaming, deleting
// and restoring. A deleted one keeps its row with `deletedAt`; without any record it is gone.

type Calls = Pick<
  ApiClient,
  'getProjectList' | 'getProjectDetails' | 'renameProject' | 'moveProject' | 'deleteProject' | 'restoreProject'
>;

export function projectManagementCalls(stage: Stage): Calls {
  return {
    getProjectList: () => stage.answer('getProjectList', () => list(stage)),
    getProjectDetails: (id) => stage.answer('getProjectDetails', () => details(stage, id)),
    renameProject: (id, name) =>
      stage.answer('renameProject', () => {
        const project = live(stage, id);
        project.name = name;
        stage.push({ type: 'deck.changed', projectId: id });
        return project;
      }),
    moveProject: (id, path) => stage.answer('moveProject', () => move(stage, id, path)),
    deleteProject: (id, seen) => stage.answer('deleteProject', () => remove(stage, id, seen)),
    restoreProject: (id) => stage.answer('restoreProject', () => restoreProject(stage, id)),
  };
}

function live(stage: Stage, id: string): Project {
  const project = stage.project(id);
  if (project.deletedAt) throw apiError({ status: 404, code: 'project_deleted', message: '这个项目已经删除' });
  return project;
}

function folderOf(stage: Stage, project: Project) {
  if (!stage.device(project.deviceId).online) return null;
  return stage.world.missingFolders?.includes(project.id) ? ('missing' as const) : ('ok' as const);
}

const issuesOf = (stage: Stage, id: string) => stage.world.issues.filter((issue) => issue.projectId === id);
const coordinatorsIn = (stage: Stage, id: string) => coordinatorsOf(stage).filter((each) => each.projectId === id);

function useOf(stage: Stage, id: string): ProjectUse {
  return {
    coordinators: coordinatorsIn(stage, id)
      .filter((each) => each.demo.work.life.state === 'open')
      .map((each) => ({ id: each.id, title: each.demo.work.title })),
    issues: issuesOf(stage, id)
      .filter((issue) => issue.run.queue || issue.run.sessions.some(isAlive))
      .map(({ id, number, title }) => ({ id, number, title })),
  };
}

function list(stage: Stage) {
  return {
    projects: projectList(stage)
      .rows.sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '') || a.id.localeCompare(b.id))
      .map((row) => ({ ...row, folder: folderOf(stage, row) })),
    deleted: stage.world.projects
      .filter((project) => project.deletedAt)
      .sort((a, b) => b.deletedAt!.localeCompare(a.deletedAt!))
      .map(({ id, name, path, deviceId, deletedAt }) => {
        const device = stage.world.devices.find((each) => each.id === deviceId)!;
        return {
          id,
          name,
          path,
          deviceName: device.name,
          deviceRemoved: Boolean(device.removed),
          deletedAt: deletedAt!,
          issueCount: issuesOf(stage, id).length,
          coordinatorCount: coordinatorsIn(stage, id).length,
        };
      }),
  };
}

function details(stage: Stage, id: string) {
  const project = live(stage, id);
  const issues = issuesOf(stage, id);
  const coordinators = coordinatorsIn(stage, id);
  const open = issues.filter((issue) => issue.state === 'open').length;
  const running = coordinators.filter((each) => each.demo.work.life.state === 'open').length;
  return {
    project: { ...project, deviceName: stage.device(project.deviceId).name, folder: folderOf(stage, project) },
    coordinators: { open: running, ended: coordinators.length - running },
    issues: { open, closed: issues.length - open },
    use: useOf(stage, id),
  };
}

function move(stage: Stage, id: string, asked: string): Project {
  const project = live(stage, id);
  const use = useOf(stage, id);
  if (use.coordinators.length + use.issues.length > 0)
    throw apiError({ status: 409, code: 'project_in_use', message: '有进行中的 Coordinator 或会话，先结束它们再换文件夹', use });
  const { root, git, branch, project: other } = check(stage, project.deviceId, asked);
  if (other && other.id !== id)
    throw apiError({ status: 409, code: 'project_exists', message: `这个文件夹已经添加过了：${other.name}` });
  Object.assign(project, { path: root, git, currentBranch: branch });
  stage.world.missingFolders = stage.world.missingFolders?.filter((each) => each !== id);
  stage.push({ type: 'deck.changed', projectId: id });
  return project;
}

function remove(stage: Stage, id: string, seen: DeleteProjectInput) {
  const project = live(stage, id);
  const use = useOf(stage, id);
  const same = (ids: string[], now: { id: string }[]) =>
    new Set(ids).size === now.length && now.every((each) => ids.includes(each.id));
  if (!same(seen.coordinatorIds, use.coordinators) || !same(seen.issueIds, use.issues))
    throw apiError({ status: 409, code: 'project_in_use', message: '进行中的内容刚刚变了，看一下再删除', use });
  for (const each of use.coordinators) playCoordinator(stage, each.id, demoEndWithBtw);
  for (const { id: issueId } of use.issues) {
    const issue = stage.issue(issueId);
    if (issue.run.queue) stage.setIssue(issue, { run: withdraw(stage, issue) });
    for (const session of issue.run.sessions.filter(isAlive))
      stage.setSession(session, { status: 'ended', endReason: 'stopped' });
  }
  const restorable = issuesOf(stage, id).length + coordinatorsIn(stage, id).length > 0;
  if (restorable) project.deletedAt = stage.now();
  else stage.world.projects = stage.world.projects.filter((each) => each.id !== id);
  stage.push({ type: 'deck.changed', projectId: id });
  return { restorable };
}

export function restoreProject(stage: Stage, id: string): Project {
  const project = stage.world.projects.find((each) => each.id === id);
  if (!project) throw notFound();
  const device = stage.world.devices.find((each) => each.id === project.deviceId);
  if (!device || device.removed)
    throw apiError({
      status: 409,
      code: 'device_removed',
      message: `设备「${device?.name ?? ''}」已经移除，重新接入后才能恢复`,
    });
  project.deletedAt = null;
  stage.push({ type: 'deck.changed', projectId: id });
  return project;
}
