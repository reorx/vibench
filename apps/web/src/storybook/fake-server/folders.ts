import type { ApiClient } from '@/lib/api/client.ts';
import type { FolderCheckResponse, FolderPlace, Project, RecentFolder } from '@/lib/api/types.ts';
import { notFound, apiError, type Stage } from './stage.ts';

// The folders of a device, as the Server's domain/device-folders.ts with a device behind it. A story says what is on
// the disk (`world.disks`); the folders of its Projects are there without saying.

/** `git`: its branch, of a repository. */
export interface DemoFolder {
  git?: string;
  in?: Record<string, DemoFolder>;
}
export interface DemoDisk {
  home: string;
  /** From the root: `{ Users: { in: … } }`. */
  root: Record<string, DemoFolder>;
  recent?: RecentFolder[];
  /** macOS asks on the device whether these may be read; taken out of the list, it was allowed. */
  asks?: string[];
  /** The browser is on this Mac: the system's own window can be opened. */
  here?: boolean;
  /** What is chosen in that window; undefined: it is still open. */
  chosen?: string | null;
}

const HOME = '/Users/you';

/** A home folder as many have it, with a folder of repositories. */
export function demoDisk(parts: Partial<DemoDisk> = {}): DemoDisk {
  const code = { 'landing-page': { git: 'main' }, 'photo-tools': { git: 'dev', in: { src: {} } }, playground: { in: { sketches: {}, 'week-3': {} } } };
  const documents = { 周报: { in: { '2026': {} } }, 旅行计划: {} };
  const home = { Code: { in: code }, Desktop: { in: { 截图: {} } }, Documents: { in: documents }, Downloads: {}, Music: {}, '.config': { in: { nvim: { git: 'main' } } } };
  return {
    home: HOME,
    root: { Users: { in: { you: { in: home } } }, Volumes: { in: { Backup: { in: { 照片: {}, 归档: {} } } } } },
    recent: [
      { path: `${HOME}/Code/landing-page`, by: 'claude', at: '2026-12-24T09:00:00.000Z', deleted: false },
      { path: `${HOME}/Documents/周报`, by: 'codex', at: '2026-12-20T09:00:00.000Z', deleted: false },
      { path: `${HOME}/Code/photo-tools`, by: 'claude', at: '2026-12-02T09:00:00.000Z', deleted: false },
    ],
    ...parts,
  };
}

const segments = (path: string) => path.split('/').filter(Boolean);
const join = (parent: string, name: string) => `${parent === '/' ? '' : parent}/${name}`;
const dirname = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
const broad = (path: string, home: string) => path === home || /^\/[^/]*$/.test(path) || /^\/(Users|Volumes)\/[^/]+$/.test(path);
const missing = (path: string) => apiError({ status: 400, code: 'path_not_found', message: '没有这个文件夹', detail: path });

type Calls = Pick<
  ApiClient,
  | 'getFolderPlaces'
  | 'listFolders'
  | 'checkFolder'
  | 'createFolder'
  | 'openFolderDialog'
  | 'getFolderDialog'
  | 'closeFolderDialog'
>;

export function folderCalls(stage: Stage): Calls {
  let dialog: string | null = null;
  return {
    getFolderPlaces: (deviceId) =>
      stage.answer('getFolderPlaces', () => {
        const disk = diskOf(stage, deviceId);
        const home = at(disk, disk.home).in ?? {};
        const usual = { Desktop: 'desktop', Documents: 'documents', Downloads: 'downloads' } as const;
        const places: FolderPlace[] = [
          { kind: 'home', path: disk.home },
          ...Object.entries(usual).flatMap(([name, kind]) => (home[name] ? [{ kind, path: join(disk.home, name) }] : [])),
          ...Object.keys(disk.root.Volumes?.in ?? {}).map((name) => ({ kind: 'volume' as const, path: `/Volumes/${name}` })),
        ];
        const known = projectsOn(stage, deviceId);
        const recent = (disk.recent ?? []).flatMap((folder) => {
          const project = known.find(({ path }) => path === folder.path);
          return project && !project.deletedAt ? [] : [{ ...folder, deleted: project !== undefined }];
        });
        return { places: [...parents(known, places, disk.home), ...places], recent, systemDialog: Boolean(disk.here) };
      }),
    listFolders: (deviceId, asked, { hidden }) =>
      stage.answer('listFolders', () => {
        const disk = diskOf(stage, deviceId);
        const path = whole(disk, asked);
        const folder = reach(stage, disk, deviceId, path);
        const folders = Object.entries(folder.in ?? {})
          .filter(([name]) => hidden || !name.startsWith('.'))
          .sort(([a], [b]) => a.localeCompare(b, 'zh-CN'))
          .map(([name, each]) => {
            const own = join(path, name);
            return { name, path: own, git: each.git !== undefined, project: projectAt(stage, deviceId, own) };
          });
        return { path, folders, truncated: false };
      }),
    checkFolder: (deviceId, path) => stage.answer('checkFolder', () => check(stage, deviceId, path)),
    createFolder: (deviceId, { parent, name }) =>
      stage.answer('createFolder', () => {
        const folder = at(diskOf(stage, deviceId), parent);
        if (folder.in?.[name])
          throw apiError({ status: 409, code: 'file_exists', message: '这里已经有一个同名的文件或文件夹' });
        (folder.in ??= {})[name] = {};
        return { path: join(parent, name) };
      }),
    openFolderDialog: () => stage.answer('openFolderDialog', () => ({ id: (dialog = `dlg_${stage.newId()}`) })),
    getFolderDialog: (deviceId, id) =>
      stage.answer('getFolderDialog', () => {
        if (dialog !== id) throw notFound();
        const { chosen } = diskOf(stage, deviceId);
        if (chosen === undefined) return { state: 'open' as const, path: null };
        return { state: chosen === null ? ('cancelled' as const) : ('chosen' as const), path: chosen };
      }),
    closeFolderDialog: (_deviceId, id) =>
      stage.answer('closeFolderDialog', () => {
        if (dialog === id) dialog = null;
      }),
  };
}

/** What adding the folder does, as the Server checks it again when it is added. */
export function check(stage: Stage, deviceId: string, asked: string): FolderCheckResponse {
  const disk = diskOf(stage, deviceId);
  const path = whole(disk, asked);
  reach(stage, disk, deviceId, path);
  let root = path;
  while (root !== '/' && at(disk, root).git === undefined) root = dirname(root);
  const git = root !== '/';
  if (!git) root = path;
  return {
    path,
    root,
    git,
    branch: at(disk, root).git ?? null,
    tooBroad: broad(root, disk.home),
    project: projectAt(stage, deviceId, root),
  };
}

function diskOf(stage: Stage, deviceId: string): DemoDisk {
  if (!stage.device(deviceId).online)
    throw apiError({ status: 503, code: 'dispatcher_offline', message: '所选 Dispatcher 不在线' });
  const disks = (stage.world.disks ??= {});
  const disk = (disks[deviceId] ??= demoDisk());
  for (const project of projectsOn(stage, deviceId)) {
    if (stage.world.missingFolders?.includes(project.id)) continue;
    let folders = disk.root;
    const names = segments(project.path);
    names.forEach((name, index) => {
      const folder = (folders[name] ??= {});
      if (index === names.length - 1 && project.git) folder.git ??= project.currentBranch ?? 'main';
      folders = folder.in ??= {};
    });
  }
  return disk;
}

const projectsOn = (stage: Stage, deviceId: string) => stage.world.projects.filter((each) => each.deviceId === deviceId);

function projectAt(stage: Stage, deviceId: string, path: string) {
  const project = projectsOn(stage, deviceId).find((each) => each.path === path);
  return project ? { id: project.id, name: project.name, deleted: Boolean(project.deletedAt) } : null;
}

const whole = (disk: DemoDisk, path: string) =>
  path.trim().replace(/^~(?=\/|$)/, disk.home).replace(/(.)\/+$/, '$1');

function at(disk: DemoDisk, path: string): DemoFolder {
  let folder: DemoFolder = { in: disk.root };
  for (const name of segments(path)) {
    const next = folder.in?.[name];
    if (!next) throw missing(path);
    folder = next;
  }
  return folder;
}

function reach(stage: Stage, disk: DemoDisk, deviceId: string, path: string): DemoFolder {
  const asked = disk.asks?.find((each) => path === each || path.startsWith(each + '/'));
  if (asked) {
    const label = asked.slice(asked.lastIndexOf('/') + 1);
    throw apiError({
      status: 409,
      code: 'privacy_pending',
      message: `${stage.device(deviceId).name} is waiting for permission to access ${label}`,
      detail: `${label}, waiting for permission: ${path}`,
    });
  }
  return at(disk, path);
}

function parents(known: Project[], given: FolderPlace[], home: string): FolderPlace[] {
  const counts = new Map<string, number>();
  for (const { path, deletedAt } of known) {
    const parent = dirname(path);
    if (!deletedAt && !given.some((each) => each.path === parent) && !broad(parent, home))
      counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  return [...counts]
    .sort(([, a], [, b]) => b - a)
    .slice(0, 2)
    .map(([path]) => ({ kind: 'parent' as const, path }));
}
