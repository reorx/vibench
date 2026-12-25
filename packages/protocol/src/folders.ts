// Choosing a folder of the device (v53): what the folder window of the Web shows, and the system's own window.
import { z } from 'zod';
import { absolutePathSchema, idSchema, timestampSchema } from './common.ts';

/** fs.folders lists at most this many, in the order of their names. */
export const FOLDERS_MAX = 2000;
/** fs.recentFolders, the latest first. */
export const RECENT_FOLDERS_MAX = 50;

/** Where to start looking. One that is not there is left out; none of them is opened to find out. */
export const fsPlacesResult = z.object({
  home: absolutePathSchema,
  places: z.array(
    z.object({ kind: z.enum(['home', 'desktop', 'documents', 'downloads', 'volume']), path: absolutePathSchema }),
  ),
});
export type DevicePlace = z.infer<typeof fsPlacesResult>['places'][number];

/** hidden: also the names that begin with a dot, and what the system hides. */
export const fsFoldersPayload = z.object({ path: absolutePathSchema, hidden: z.boolean().optional() });
export const fsFoldersResult = z.object({
  path: absolutePathSchema,
  folders: z.array(
    z.object({
      name: z.string().min(1),
      /** Whether .git is in it. null: not looked at, macOS might ask the user first. */
      git: z.boolean().nullable(),
    }),
  ),
  /** There are more than FOLDERS_MAX. */
  truncated: z.boolean(),
});

/** The folders the user worked in with an Agent, as repository roots. One behind a macOS prompt is given unlooked. */
export const fsRecentFoldersResult = z.object({
  folders: z
    .array(
      z.object({ path: absolutePathSchema, by: z.enum(['claude', 'codex']), at: timestampSchema.nullable() }),
    )
    .max(RECENT_FOLDERS_MAX),
});

/** Makes one new folder. Something there already is file_exists. */
export const fsCreateFolderPayload = z.object({
  parent: absolutePathSchema,
  name: z
    .string()
    .min(1)
    .max(255)
    .refine((name) => !/[/\0]/.test(name) && name !== '.' && name !== '..', { message: 'not the name of a folder' }),
});
export const fsCreateFolderResult = z.object({ path: absolutePathSchema });

/** The main repository was moved: its worktrees learn where it is now (git worktree repair). */
export const worktreeRepairPayload = z.object({
  repoPath: absolutePathSchema,
  /** The worktrees that moved with it, where they are now: nothing in the repository says where they went. */
  paths: z.array(absolutePathSchema),
});

/**
 * Opens the system's window to choose a folder on the screen of the device, and answers when the user has chosen,
 * cancelled (null), or let ten minutes pass (null). One at a time: another is dialog_open.
 */
export const dialogChooseFolderPayload = z.object({
  id: idSchema,
  message: z.string(),
  start: absolutePathSchema.nullable(),
});
export const dialogChooseFolderResult = z.object({ path: absolutePathSchema.nullable() });
/** Takes the window with this id away; one that is gone already is no error. */
export const dialogClosePayload = z.object({ id: idSchema });
