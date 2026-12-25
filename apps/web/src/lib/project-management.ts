import { answerLost, errorWords } from './coordinator-error.ts';
import type { DeletedProject, Device, ManagedProject, ProjectDetailsResponse, ProjectUse } from './api/types.ts';
import { dayLabel } from './format.ts';
import { changedWhen } from './prompts.ts';

// What Project 管理 says (kb/docs/web/home-and-projects.md「Project 管理」): a row, the settings of one, what
// deleting it stops, and the deleted ones. The parts only draw it.

/** The home folder as ~: which user's it is says nothing here. The whole path is the tooltip's. */
export function shortPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

export const NOT_GIT = '不是 git 仓库';

type Place = Pick<ManagedProject, 'deviceId' | 'deviceName'>;
type Devices = readonly Pick<Device, 'id' | 'online'>[] | undefined;

/** Null with one device, which goes without saying, unless it is offline. */
function deviceWords({ deviceId, deviceName }: Place, devices: Devices): string | null {
  const offline = devices?.find((device) => device.id === deviceId)?.online === false;
  if (offline) return `${deviceName}（离线）`;
  return devices?.length === 1 ? null : deviceName;
}

/** The second line of a row. `missing`: 找不到文件夹 stands before it, and the branch says nothing any more. */
export function projectFacts(project: ManagedProject, devices: Devices): { missing: boolean; words: string } {
  const missing = project.folder === 'missing';
  const git = missing ? null : project.git ? project.currentBranch : NOT_GIT;
  return {
    missing,
    words: [deviceWords(project, devices), shortPath(project.path), git].filter(Boolean).join(' · '),
  };
}

/** The latest activity first, as the Server has them; one without any goes by when it was added. */
export function byActivity(projects: readonly ManagedProject[]): ManagedProject[] {
  return projects.toSorted((a, b) => activeAt(b).localeCompare(activeAt(a)));
}

export const activeAt = ({ lastActivityAt, createdAt }: ManagedProject) => lastActivityAt ?? createdAt;
export const activeWhen = (project: ManagedProject, now: Date) => changedWhen(activeAt(project), now);

/** By the name or the path, as either is shown or whole. */
export function matchesProject({ name, path }: Pick<ManagedProject, 'name' | 'path'>, words: string): boolean {
  const wanted = words.trim().toLowerCase();
  return [name, path, shortPath(path)].some((text) => text.toLowerCase().includes(wanted));
}

/** 「7 个 Issue 和 3 个 Coordinator」; empty without any. */
export function recordWords(issues: number, coordinators: number): string {
  return [issues > 0 && `${issues} 个 Issue`, coordinators > 0 && `${coordinators} 个 Coordinator`]
    .filter(Boolean)
    .join(' 和 ');
}

/** 「1 个进行中，2 个已结束」 */
export function countWords(...parts: [count: number, words: string][]): string {
  const some = parts.filter(([count]) => count > 0);
  return some.length ? some.map(([count, words]) => `${count} 个${words}`).join('，') : '没有';
}

export function deletedFacts(project: DeletedProject, devices: Devices, now: Date): string {
  const { deviceName, deviceRemoved, path, deletedAt, issueCount, coordinatorCount } = project;
  return [
    (deviceRemoved || devices?.length !== 1) && deviceName,
    shortPath(path),
    `${dayLabel(new Date(deletedAt), now)}删除，留着 ${recordWords(issueCount, coordinatorCount)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Why its folder cannot be changed now; null: it can. */
export function moveBlock(
  { project, use }: Pick<ProjectDetailsResponse, 'project' | 'use'>,
  device: Pick<Device, 'online'> | undefined,
): string | null {
  const { coordinators, issues } = use;
  if (coordinators.length > 0) return `${coordinators.length} 个进行中的 Coordinator 在用它，都结束了才能换。`;
  if (issues.length > 0) return `Signal Box 里 ${issues.length} 个 Issue 的会话在用它，都停下了才能换。`;
  return device?.online === false ? `${project.deviceName} 离线，等它上线才能换。` : null;
}

export interface DeleteLine {
  /** `stops`: something running is cut short. */
  kind: 'stops' | 'folder' | 'records';
  words: string;
  small?: string;
}

/** What the confirmation says, a line each, and its button. `use`: what runs, as the user is asked about it. */
export function deleteQuestion(
  { project, coordinators, issues }: ProjectDetailsResponse,
  use: ProjectUse,
): { lines: DeleteLine[]; yes: string } {
  const records = recordWords(issues.open + issues.closed, coordinators.open + coordinators.ended);
  const lines: DeleteLine[] = [];
  if (use.coordinators.length > 0)
    lines.push({
      kind: 'stops',
      words: `${use.coordinators.length} 个进行中的 Coordinator 会被结束，正在做的事停下。`,
      small: use.coordinators.map(({ title }) => `「${title ?? '新的 Coordinator'}」`).join(''),
    });
  if (use.issues.length > 0)
    lines.push({
      kind: 'stops',
      words: `Signal Box 里 ${use.issues.length} 个 Issue 的会话会停下。`,
      small: use.issues.map(({ number, title }) => `#${number}「${title}」`).join(''),
    });
  lines.push(
    { kind: 'folder', words: '电脑上的文件夹不动。', small: shortPath(project.path) },
    {
      kind: 'records',
      words: records
        ? `${records} 的记录留着。在这一页的「已删除的」里能恢复。`
        : '它还没有 Issue 和 Coordinator，删除后不留记录。',
    },
  );
  const ended = use.coordinators.length > 0 && `结束 ${use.coordinators.length} 个 Coordinator`;
  const stopped = use.issues.length > 0 && `停下 ${use.issues.length} 个会话`;
  const yes = stopped ? `${[ended, stopped].filter(Boolean).join('、')}并删除` : ended ? `${ended} 并删除` : '删除';
  return { lines, yes };
}

/** Why what was asked of a Project did not go. */
export function projectFailure(what: '添加' | '改名' | '换文件夹' | '删除' | '恢复', error: unknown): string {
  const why = errorWords(error).replace(/。$/, '');
  return answerLost(error) ? `不确定${what}成没成，以列表里的为准：${why}` : `没有${what}：${why}`;
}
