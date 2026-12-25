import type { ProtocolError } from './common.ts';

// Choosing a folder on a device (kb/plans/2026-12-25-project-management/index.md「选文件夹」). Only a web login reads or
// writes these. privacy_pending (409): macOS is asking on that device whether Vibench may read the folder, ask again.

/** Where to start looking. parent: a folder with Projects of the device in it, the one with the most of them first. */
export interface FolderPlace {
  kind: 'parent' | 'home' | 'desktop' | 'documents' | 'downloads' | 'volume';
  path: string;
}

/** A folder an Agent was used in, and not a Project yet. */
export interface RecentFolder {
  path: string;
  by: 'claude' | 'codex';
  at: string | null;
  /** It was a Project before: adding it brings that one back. */
  deleted: boolean;
}

/** GET /api/devices/:id/folders/places */
export interface FolderPlacesResponse {
  places: FolderPlace[];
  /** The latest first. */
  recent: RecentFolder[];
  /** The window of the system can be opened: this page and the folders are on the same Mac. */
  systemDialog: boolean;
}

/** The Project a folder is, or was. */
export interface FolderProject {
  id: string;
  name: string;
  deleted: boolean;
}

export interface FolderEntry {
  name: string;
  path: string;
  /** null: not looked at, because macOS would ask first. */
  git: boolean | null;
  project: FolderProject | null;
}

/** GET /api/devices/:id/folders?path=&hidden= */
export interface FoldersResponse {
  path: string;
  /** In the order of their names. */
  folders: FolderEntry[];
  /** There are more than these. */
  truncated: boolean;
}

/** GET /api/devices/:id/folders/check?path=: what becomes of it when it is added. */
export interface FolderCheckResponse {
  /** The folder itself, links followed. */
  path: string;
  /** What is added: the whole repository it is in, else the folder. */
  root: string;
  git: boolean;
  branch: string | null;
  /** A home directory or a whole disk: refused, Agents could change everything in it. */
  tooBroad: boolean;
  /** Of root. */
  project: FolderProject | null;
}

/** POST /api/devices/:id/folders */
export interface CreateFolderInput {
  parent: string;
  name: string;
}

export interface CreateFolderResponse {
  path: string;
}

/** POST /api/devices/:id/folders/dialog: 202. One that is still open on the device is closed first. */
export interface OpenFolderDialogInput {
  /** The Project whose folder is looked for; none: one to add. */
  projectId?: string;
  start?: string;
}

export interface OpenFolderDialogResponse {
  id: string;
}

/** GET /api/devices/:id/folders/dialog/:dialogId. A page that stops asking has it closed. */
export interface FolderDialogResponse {
  state: 'open' | 'chosen' | 'cancelled' | 'failed';
  /** What was chosen. */
  path: string | null;
  /** Why it failed. */
  error?: ProtocolError;
}
