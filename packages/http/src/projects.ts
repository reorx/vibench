import type { Project } from './common.ts';
import type { DeckProject, DeckProjectRow } from './deck.ts';

// Project 管理 (kb/plans/2026-12-25-project-management/index.md): the list, one Project's settings, deleting and
// restoring. Only a web login reads or writes these.

/** How the folder stood when it was last looked at. null: not looked at, its device is offline or macOS guards the place. */
export type ProjectFolder = 'ok' | 'missing' | null;

export interface ManagedProject extends DeckProjectRow {
  folder: ProjectFolder;
}

/** A deleted Project whose Issues and Coordinators are kept: it can be restored. */
export interface DeletedProject {
  id: string;
  name: string;
  deviceName: string;
  /** Its device was removed: it cannot be restored. */
  deviceRemoved: boolean;
  path: string;
  deletedAt: string;
  issueCount: number;
  coordinatorCount: number;
}

/** GET /api/deck/project-list */
export interface ProjectListResponse {
  /** The latest activity first. */
  projects: ManagedProject[];
  /** The latest deleted first. */
  deleted: DeletedProject[];
}

/** What stops when the Project is deleted. */
export interface ProjectUse {
  /** The open Coordinators. */
  coordinators: { id: string; title: string | null }[];
  /** Issues whose own session (Signal Box) runs, waits in the queue or goes on by itself. */
  issues: { id: string; number: number; title: string }[];
}

/** GET /api/projects/:projectId/details */
export interface ProjectDetailsResponse {
  project: DeckProject & { folder: ProjectFolder };
  coordinators: { open: number; ended: number };
  issues: { open: number; closed: number };
  use: ProjectUse;
}

/**
 * PATCH /api/projects/:projectId, one of them at a time. path: where its folder is now. 409 project_in_use while a
 * Coordinator or an Issue's session runs.
 */
export type UpdateProjectInput = { name: string } | { path: string };

/** DELETE /api/projects/:projectId: the ids of the ProjectUse the user saw. Others now are 409 project_in_use. */
export interface DeleteProjectInput {
  coordinatorIds: string[];
  issueIds: string[];
}

export interface DeleteProjectResponse {
  /** false: it had no Issue and no Coordinator, nothing of it is kept. */
  restorable: boolean;
}

/** PATCH /api/projects/:projectId and POST /api/projects/:projectId/restore */
export interface ProjectResponse {
  project: Project;
}
