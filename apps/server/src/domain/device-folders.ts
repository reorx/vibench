import { posix } from 'node:path';
import type {
  CreateFolderInput,
  CreateFolderResponse,
  FolderCheckResponse,
  FolderDialogResponse,
  FolderPlace,
  FolderPlacesResponse,
  FolderProject,
  FoldersResponse,
  OpenFolderDialogInput,
  OpenFolderDialogResponse,
} from '@vibench/http';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { projects } from '../db/schema.ts';
import { AppError, commandFailed, notFound } from '../errors.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import { newId } from '../ids.ts';
import type { Logger } from '../logger.ts';
import type { DeviceService } from './devices.ts';
import { broadPath, findProjectFolder, wholePath } from './project-folder.ts';
import { requireLiveProject } from './queries.ts';
import type { DeviceRow } from './views.ts';

// Choosing a folder of a device for a Project (kb/plans/2026-12-25-project-management/index.md). The device says what is
// there (protocol v53) and knows nothing of Projects: which folders are one, were one or are too much is added here.

/** How many folders with Projects in them the window begins with. */
const PARENTS = 2;
/** The device closes the system's window after ten minutes, so that its answer comes before this. */
const DIALOG_TIMEOUT_MS = 11 * 60_000;
/** A page asks every second, and once a minute when the browser has put it to sleep behind other windows. */
const DIALOG_ALONE_MS = 90_000;

interface Dialog extends FolderDialogResponse {
  id: string;
  /** Closes it when no page asks any more. */
  alone?: ReturnType<typeof setTimeout>;
}

export interface DeviceFoldersOptions {
  db: Db;
  gateway: DispatcherGateway;
  devices: DeviceService;
  logger: Logger;
  dialogAloneMs?: number;
}

export class DeviceFolders {
  private readonly options: DeviceFoldersOptions;
  /** The last window of the system on each device, in memory: a new Server knows of none. */
  private readonly dialogs = new Map<string, Dialog>();

  constructor(options: DeviceFoldersOptions) {
    this.options = options;
  }

  /** here: the request comes from the machine of the Server (http/loopback.ts). */
  async places(deviceId: string, here: boolean): Promise<FolderPlacesResponse> {
    const { gateway, devices, logger } = this.options;
    const device = devices.pick(deviceId);
    const [found, used] = await Promise.all([
      gateway.sendCommand(deviceId, 'fs.places', {}),
      gateway.sendCommand(deviceId, 'fs.recentFolders', {}),
    ]);
    if (!found.ok) throw commandFailed(found.error);
    if (!used.ok) logger.warn('the folders used lately could not be read', { deviceId, ...used.error });
    const { home, places } = found.payload;
    const known = this.projectsOf(deviceId);
    const recent = (used.ok ? used.payload.folders : [])
      .filter(({ path }) => !broadPath(path, home) && known.get(path)?.deleted !== false)
      .map((folder) => ({ ...folder, deleted: known.has(folder.path) }));
    return {
      places: [...parents(known, new Set(places.map(({ path }) => path)), home), ...places],
      recent,
      systemDialog: this.hasDialog(device, here),
    };
  }

  async list(deviceId: string, asked: string, hidden: boolean): Promise<FoldersResponse> {
    const device = this.options.devices.pick(deviceId);
    const answer = await this.options.gateway.sendCommand(deviceId, 'fs.folders', {
      path: wholePath(asked, device.home),
      ...(hidden && { hidden }),
    });
    if (!answer.ok) throw commandFailed(answer.error);
    const { path, folders, truncated } = answer.payload;
    const known = this.projectsOf(deviceId);
    return {
      path,
      truncated,
      folders: folders.map(({ name, git }) => {
        const at = posix.join(path, name);
        return { name, path: at, git, project: known.get(at) ?? null };
      }),
    };
  }

  /** What adding it would do. Nothing is refused here: the page says it, and the button cannot be used. */
  async check(deviceId: string, asked: string): Promise<FolderCheckResponse> {
    const { gateway, devices } = this.options;
    const device = devices.pick(deviceId);
    const { dir, root, git, branch } = await findProjectFolder(gateway, device, asked);
    return {
      path: dir,
      root,
      git,
      branch,
      tooBroad: broadPath(root, device.home),
      project: this.projectsOf(deviceId).get(root) ?? null,
    };
  }

  async create(deviceId: string, { parent, name }: CreateFolderInput): Promise<CreateFolderResponse> {
    this.options.devices.pick(deviceId);
    const made = await this.options.gateway.sendCommand(deviceId, 'fs.createFolder', { parent, name });
    if (!made.ok) throw commandFailed(made.error);
    return made.payload;
  }

  // ---- the window of the system ----

  /** Only for somebody who sits at the Mac it opens on. */
  private hasDialog({ id, os }: DeviceRow, here: boolean): boolean {
    return here && os === 'darwin' && this.options.gateway.isLoopback(id);
  }

  /** Answers as soon as the device was told; what is chosen there is in dialog(). */
  async openDialog(deviceId: string, input: OpenFolderDialogInput, here: boolean): Promise<OpenFolderDialogResponse> {
    const { db, gateway, devices, logger } = this.options;
    const device = devices.pick(deviceId);
    if (!this.hasDialog(device, here))
      throw new AppError(403, 'system_dialog_unavailable', '系统选择器只能在那台电脑上、用本机地址打开网页时使用');
    const project = input.projectId === undefined ? null : requireLiveProject(db, input.projectId);
    // Of a page that was reloaded or left: the device has one at a time.
    await this.closeOpen(deviceId);
    const dialog: Dialog = { id: newId('dlg'), state: 'open', path: null };
    this.dialogs.set(deviceId, dialog);
    this.watch(deviceId, dialog);
    const { id } = dialog;
    const message = project ? `选「${project.name}」现在所在的文件夹` : '选一个文件夹，添加为 Project';
    void gateway
      .sendCommand(deviceId, 'dialog.chooseFolder', { id, message, start: input.start ?? null }, DIALOG_TIMEOUT_MS)
      .then((answer) => {
        clearTimeout(dialog.alone);
        if (answer.ok) {
          const { path } = answer.payload;
          Object.assign(dialog, { state: path === null ? 'cancelled' : 'chosen', path });
        } else {
          logger.warn('the window to choose a folder did not open', { deviceId, ...answer.error });
          Object.assign(dialog, { state: 'failed', error: answer.error });
        }
      });
    return { id };
  }

  dialog(deviceId: string, id: string): FolderDialogResponse {
    const dialog = this.dialogs.get(deviceId);
    if (dialog?.id !== id) throw notFound('系统选择器的窗口');
    if (dialog.state === 'open') this.watch(deviceId, dialog);
    const { state, path, error } = dialog;
    return { state, path, ...(error && { error }) };
  }

  async closeDialog(deviceId: string, id: string): Promise<void> {
    if (this.dialogs.get(deviceId)?.id === id) await this.closeOpen(deviceId);
  }

  close(): void {
    for (const { alone } of this.dialogs.values()) clearTimeout(alone);
  }

  /** Forgets it at once: whatever is still chosen in it is nobody's. */
  private async closeOpen(deviceId: string): Promise<void> {
    const dialog = this.dialogs.get(deviceId);
    if (!dialog) return;
    this.dialogs.delete(deviceId);
    clearTimeout(dialog.alone);
    if (dialog.state === 'open') await this.options.gateway.sendCommand(deviceId, 'dialog.close', { id: dialog.id });
  }

  private watch(deviceId: string, dialog: Dialog): void {
    clearTimeout(dialog.alone);
    dialog.alone = setTimeout(
      () => void this.closeDialog(deviceId, dialog.id),
      this.options.dialogAloneMs ?? DIALOG_ALONE_MS,
    );
  }

  /** By path, the deleted ones too: they still hold it. */
  private projectsOf(deviceId: string): Map<string, FolderProject> {
    const rows = this.options.db.select().from(projects).where(eq(projects.deviceId, deviceId)).all();
    return new Map(rows.map(({ id, name, path, deletedAt }) => [path, { id, name, deleted: deletedAt !== null }]));
  }
}

function parents(known: Map<string, FolderProject>, given: Set<string>, home: string): FolderPlace[] {
  const counts = new Map<string, number>();
  for (const [path, { deleted }] of known) {
    const parent = posix.dirname(path);
    if (!deleted && !given.has(parent) && !broadPath(parent, home)) counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  return [...counts]
    .toSorted(([a, one], [b, other]) => other - one || (a < b ? -1 : 1))
    .slice(0, PARENTS)
    .map(([path]) => ({ kind: 'parent', path }));
}
