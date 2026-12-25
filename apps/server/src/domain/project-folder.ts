import { join } from 'node:path';
import type { DeviceRow } from './views.ts';
import { AppError, commandFailed, invalidRequest } from '../errors.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';

// Which folder a Project is made of. All of it is asked of the device: the Server never resolves a path.

export interface ProjectFolderFound {
  /** The folder that was asked for, links followed. */
  dir: string;
  /** What the Project is: the whole repository dir is in, else dir. */
  root: string;
  git: boolean;
  branch: string | null;
}

export async function findProjectFolder(
  gateway: DispatcherGateway,
  device: Pick<DeviceRow, 'id' | 'home'>,
  asked: string,
): Promise<ProjectFolderFound> {
  const outcome = await gateway.sendCommand(device.id, 'repo.validate', { path: wholePath(asked, device.home) });
  if (!outcome.ok) throw commandFailed(outcome.error);
  const { dir, gitRoot, currentBranch } = outcome.payload;
  const root = gitRoot ?? dir;
  return { dir, root, git: gitRoot === root, branch: currentBranch };
}

export function refuseBroad({ dir, root }: ProjectFolderFound, home: string | null): void {
  if (!broadPath(root, home)) return;
  const message =
    root !== home
      ? `不能把整块磁盘或系统文件夹（${root}）作为项目：Agent 会有权限改动里面所有的文件。选一个具体的文件夹，例如 ~/Documents/周报。`
      : dir === root
        ? '不能把整个个人文件夹作为项目：Agent 会有权限改动里面所有的文件。选里面一个具体的文件夹，例如 ~/Documents/周报。'
        : '这个文件夹在 git 仓库 ~ 里，项目会建在仓库的根目录，也就是整个个人文件夹，所以不能添加。';
  throw new AppError(400, 'path_too_broad', message);
}

/** Both paths come from the device. Never resolve them on the Server. */
export function broadPath(saved: string, home: string | null): boolean {
  return saved === home || /^\/[^/]*$/.test(saved) || /^\/(Users|Volumes)\/[^/]+$/.test(saved);
}

/** ~/… from the home directory the device reported. */
export function wholePath(path: string, home: string | null): string {
  if (path === '~' && home) return home;
  if (path !== '~' && !path.startsWith('~/')) return path;
  if (!home) throw invalidRequest('还不知道这台设备的家目录，写完整的路径');
  return join(home, path.slice(2));
}
