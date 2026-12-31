import { answerLost, errorWords } from './coordinator-error.ts';
import type {
  DeckCoordinatorRow,
  DeletedProject,
  Device,
  ManagedProject,
  ProjectDetailsResponse,
  ProjectUse,
} from './api/types.ts';
import { dayLabel } from './format.ts';
import { rowLook } from './sidebar-words.ts';

// What 项目 says (kb/docs/web/home-and-projects.md「项目列表」): a row, the settings of one, what
// deleting it stops, and the deleted ones. The parts only draw it.

/** The home folder as ~: which user's it is says nothing here. The whole path is the tooltip's. */
export function shortPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

/** The state of a link to a project's settings: closing them goes back to the page the link is on, as it was left. */
export const FROM_LIST = { fromProjects: true };

export const NOT_GIT = '不是 git 仓库';

type Place = Pick<ManagedProject, 'deviceId' | 'deviceName'>;
type Devices = readonly Pick<Device, 'id' | 'online'>[] | undefined;

/** Null with one device, which goes without saying, unless it is offline. */
function deviceWords({ deviceId, deviceName }: Place, devices: Devices): string | null {
  const offline = devices?.find((device) => device.id === deviceId)?.online === false;
  if (offline) return `${deviceName}（离线）`;
  return devices?.length === 1 ? null : deviceName;
}

/** Where a project is, on one line. */
export function projectPlace(project: Place & Pick<ManagedProject, 'path'>, devices: Devices): string {
  return [deviceWords(project, devices), shortPath(project.path)].filter(Boolean).join(' · ');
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

export const activeAt = ({ lastActivityAt, createdAt }: ManagedProject) => lastActivityAt ?? createdAt;

/** As they stand in the sidebar (DeckLayout.projects); one that is not there yet comes last. */
export function inOrder<Row extends { id: string }>(rows: readonly Row[], order: readonly string[]): Row[] {
  const place = new Map(order.map((id, at) => [id, at]));
  const at = ({ id }: Row) => place.get(id) ?? order.length;
  return rows.toSorted((a, b) => at(a) - at(b));
}

type CountedRow = Parameters<typeof rowLook>[0] & Pick<DeckCoordinatorRow, 'projectId'>;

/** Of each project's open Coordinators, those the sidebar shows at work, and the others. */
export function coordinatorCounts(rows: readonly CountedRow[]): Map<string, { working: number; rest: number }> {
  const counts = new Map<string, { working: number; rest: number }>();
  for (const row of rows) {
    if (row.state !== 'open') continue;
    const count = counts.get(row.projectId) ?? { working: 0, rest: 0 };
    count[rowLook(row).icon === 'working' ? 'working' : 'rest'] += 1;
    counts.set(row.projectId, count);
  }
  return counts;
}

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
