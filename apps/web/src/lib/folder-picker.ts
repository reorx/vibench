import { ApiError } from './api/client.ts';
import type {
  DeletedProject,
  Device,
  FolderCheckResponse,
  FolderEntry,
  FolderPlace,
  FolderPlacesResponse,
  RecentFolder,
} from './api/types.ts';
import { errorWords } from './coordinator-error.ts';
import { privacyFault } from './device-error.ts';
import { dayLabel } from './format.ts';
import { recordWords, shortPath } from './project-management.ts';

// The window that chooses a folder (kb/docs/web/home-and-projects.md「选文件夹」): what stands in it, and what it says
// becomes of the folder. The device lists the folders, the Server knows which are Projects; the parts only draw it.

/** What the folder is for: a new Project, or where one of them is now. */
export type PickerPurpose = { kind: 'add' } | { kind: 'move'; project: { id: string; name: string; path: string } };

export interface PickerView {
  /** What is marked on the left: 最近用过, a place by its path, or null when the folder is in none of them. */
  place: string | null;
  /** The folders whose contents stand side by side. */
  open: string[];
  picked: string | null;
}

export const RECENT = 'recent';
export const atRecent: PickerView = { place: RECENT, open: [], picked: null };
export const atPlace = (path: string): PickerView => ({ place: path, open: [path], picked: null });

export const lastName = (path: string) => path.slice(path.lastIndexOf('/') + 1) || path;
export const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
const isInside = (path: string, folder: string) => path !== folder && path.startsWith(folder === '/' ? '/' : folder + '/');

/** Where the window begins: with what was used lately, else at home. To move one: where it was. */
export function firstView(
  purpose: PickerPurpose,
  { places, recent }: Pick<FolderPlacesResponse, 'places' | 'recent'>,
): PickerView {
  if (purpose.kind === 'add') {
    if (recent.length > 0) return atRecent;
    const home = places.find(({ kind }) => kind === 'home') ?? places[0];
    return home ? atPlace(home.path) : atRecent;
  }
  const near = places.find(({ path }) => path === parentOf(purpose.project.path)) ?? places[0];
  return near ? atPlace(near.path) : atRecent;
}

/** A folder of a column is picked: what is in it stands next to it. A repository is taken whole and ends there. */
export function pickIn(view: PickerView, column: number, { path, git }: Pick<FolderEntry, 'path' | 'git'>): PickerView {
  if (view.place === RECENT) return { ...view, picked: path };
  const open = view.open.slice(0, column + 1);
  return { ...view, open: git ? open : [...open, path], picked: path };
}

/** The folder marked in a column. */
export function selectedIn(view: PickerView, column: number): string | null {
  return view.open[column + 1] ?? (view.picked === view.open[column] ? null : view.picked);
}

/** On a phone, which shows the last column only: the one before it. */
export function up(view: PickerView): PickerView {
  const open = view.open.slice(0, -1);
  return { ...view, open, picked: open.length > 1 ? open.at(-1)! : null };
}

/** Opens every folder on the way to the one that would be added, from the nearest place on the left. */
export function jumpTo({ root, git }: Pick<FolderCheckResponse, 'root' | 'git'>, places: readonly FolderPlace[]): PickerView {
  if (root === '/') return { place: null, open: ['/'], picked: '/' };
  const place = places
    .filter(({ path }) => isInside(root, path))
    .reduce<string | null>((near, { path }) => (near && near.length >= path.length ? near : path), null);
  const open = git ? [] : [root];
  for (let path = parentOf(root); ; path = parentOf(path)) {
    open.unshift(path);
    if (place === null || path === place) return { place, open, picked: root };
  }
}

/** The text of the field is where to go, not what to look for. */
export const isPath = (text: string) => /^(\/|~(\/|$))/.test(text.trim());

/** Folders whose names begin with a dot are listed when the user asks for them, and where one is picked. */
export function wantsHidden(view: PickerView, column: number, filter: string): boolean {
  const selected = selectedIn(view, column);
  return filter.trim().startsWith('.') || (selected !== null && lastName(selected).startsWith('.'));
}

type Named = Pick<FolderEntry, 'name' | 'path'>;

/** The home folder's own ones go by the names the system shows. */
export const folderName = ({ name, path }: Named, places: readonly FolderPlace[]) => {
  const place = places.find((each) => each.path === path && each.kind !== 'parent');
  return place ? placeName(place) : name;
};

export function matchesFolder(folder: Named, filter: string, places: readonly FolderPlace[]): boolean {
  const wanted = filter.trim().toLowerCase();
  return [folder.name, folderName(folder, places)].some((name) => name.toLowerCase().includes(wanted));
}

export const matchesRecent = ({ path }: Pick<RecentFolder, 'path'>, filter: string) =>
  shortPath(path).toLowerCase().includes(filter.trim().toLowerCase());

export type ArrowKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';
type Row = Pick<FolderEntry, 'path' | 'git'>;

/**
 * An arrow key: ↑↓ within the column of the picked folder, or the one that is filtered, → into it, ← out of it.
 * rows: a column as it is shown. null: there is nothing that way.
 */
export function moveBy(
  view: PickerView,
  key: ArrowKey,
  rows: (column: number) => readonly Row[],
  filtered: number | null,
): PickerView | null {
  const recent = view.place === RECENT;
  const last = recent ? 0 : view.open.length - 1;
  const opened = view.picked !== null && view.picked === view.open.at(-1);
  const column = opened && last > 0 ? last - 1 : last;
  if (key === 'ArrowLeft') return !recent && column > 0 ? pickIn(view, column - 1, { path: view.open[column]!, git: false }) : null;
  if (key === 'ArrowRight' && (recent || !opened)) return null;
  const to = key === 'ArrowRight' ? last : (filtered ?? column);
  const shown = rows(to);
  const selected = recent ? view.picked : selectedIn(view, to);
  const at = shown.findIndex(({ path }) => path === selected);
  const next = shown[key === 'ArrowUp' ? (at < 0 ? shown.length - 1 : at - 1) : at + 1];
  return next ? pickIn(view, to, next) : null;
}

const PLACES = { home: '个人', desktop: '桌面', documents: '文稿', downloads: '下载' };

export const placeName = ({ kind, path }: FolderPlace) =>
  kind === 'parent' || kind === 'volume' ? lastName(path) : PLACES[kind];

/** At the end of its row. */
export function recentFacts({ at, by, deleted }: RecentFolder, now: Date): string {
  return [deleted && '删除过', at && dayLabel(new Date(at), now), by === 'claude' ? 'Claude Code' : 'Codex']
    .filter(Boolean)
    .join(' · ');
}

// ---- what becomes of the folder ----

export interface Verdict {
  /** The folder that would be added, which may be the repository around the one picked. */
  title: string | null;
  words: string;
  bad?: boolean;
  /** The button, and what it does; null: it cannot be used. */
  label: string;
  act: 'add' | 'restore' | 'open' | 'move' | null;
}

/** check: null while nothing is picked. */
export function verdict(
  purpose: PickerPurpose,
  check: FolderCheckResponse | null,
  deleted: readonly Pick<DeletedProject, 'id' | 'issueCount' | 'coordinatorCount'>[] | undefined,
): Verdict {
  const moving = purpose.kind === 'move';
  const label = moving ? '换成这个文件夹' : '添加';
  if (!check)
    return {
      title: null,
      words: moving ? '选它现在所在的文件夹。' : '点一个文件夹。代码仓库或普通文件夹都行。',
      label,
      act: null,
    };
  const { path, root, git, branch, tooBroad, project } = check;
  const title = shortPath(root);
  const refused = (words: string): Verdict => ({ title, words, bad: true, label, act: null });
  if (tooBroad) return refused('范围太大：Agent 会有权限改动里面所有的文件。选里面一个具体的文件夹。');
  if (project && moving) {
    if (project.id === purpose.project.id) return { title, words: '它现在用的就是这个文件夹。', label, act: null };
    if (project.deleted)
      return refused(`这是删除过的 Project「${project.name}」的文件夹，它的记录还留着，不能换成它。`);
    return refused(`已经是另一个 Project「${project.name}」的文件夹了。`);
  }
  if (project && !project.deleted)
    return { title, words: `已经添加过了，叫「${project.name}」。`, label: '打开它', act: 'open' };
  if (project) {
    const kept = deleted?.find(({ id }) => id === project.id);
    const records = kept ? recordWords(kept.issueCount, kept.coordinatorCount) : '';
    const words = `以前删除过。加回来，原来的${records ? ` ${records} ` : '记录'}都在。`;
    return { title, words, label: '加回来', act: 'restore' };
  }
  const act = moving ? 'move' : 'add';
  if (path !== root) {
    const words = `${lastName(path)} 在这个 git 仓库里，会${moving ? '换成' : '添加'}整个仓库。`;
    return { title, words, label, act };
  }
  if (git) return { title, words: `${gitWords(branch)}。`, label, act };
  return { title, words: NOT_GIT_WARNING, label, act };
}

export const NOT_GIT_WARNING = '不是 git 仓库：可以开 Coordinator，但 Agent 改坏了没法恢复，重要的先备份。';

export const gitWords = (branch: string | null) => (branch === null ? 'git 仓库' : `git 仓库，${branch} 分支`);

/** Why a folder could not be read or taken. path: said when it is not there. retry: as said after 再. */
export function folderFailure(
  error: unknown,
  device: string,
  { path, retry = '点「再试」' }: { path?: string; retry?: string } = {},
): string {
  if (!(error instanceof ApiError)) return errorWords(error);
  if (error.code === 'path_not_found') return `${device} 上没有这个文件夹${path ? `：${path}` : '。'}`;
  const privacy = privacyFault(error, device, retry);
  return privacy ? `${privacy.title}。${privacy.hint}` : errorWords(error);
}

// ---- the device ----

type SomeDevice = Pick<Device, 'id' | 'name' | 'online'>;

/** last: the one a Project was added on last; host: the one Vibench runs on. One that answers before one that does not. */
export function startDevice(
  devices: readonly SomeDevice[],
  { last, host }: { last: string | null; host: string | undefined },
): string | null {
  const known = [last, host].flatMap((id) => devices.find((device) => device.id === id) ?? []);
  const all = [...known, ...devices];
  // Away, the last one is no better than the one Vibench runs on.
  return (all.find(({ online }) => online) ?? devices.find(({ id }) => id === host) ?? devices[0])?.id ?? null;
}

/** here: the one the browser runs on. */
export function deviceChoices(devices: readonly SomeDevice[], here: string | null) {
  return devices.map(({ id, name, online }) => {
    const twin = devices.some((other) => other.id !== id && other.name === name);
    const tail = online ? (id === here ? '（这台 Mac）' : '') : '（离线）';
    return { id, label: `${twin ? `${name} · ${id.slice(-8)}` : name}${tail}`, off: !online };
  });
}
