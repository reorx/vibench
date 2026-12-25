import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import { devices, projects } from '../../db/schema.ts';
import { AppError } from '../../errors.ts';
import { liveProjects } from '../live-projects.ts';
import { requireProject } from '../queries.ts';
import { toProjectView } from '../views.ts';

export function projectDirectory(tx: Tx, id?: string) {
  return tx
    .select({ project: projects, deviceName: devices.name })
    .from(projects)
    .innerJoin(devices, eq(devices.id, projects.deviceId))
    .where(and(liveProjects, id === undefined ? undefined : eq(projects.id, id)))
    .orderBy(projects.createdAt, sql`projects.rowid`)
    .all()
    .map(({ project, deviceName }) => ({ ...toProjectView(project), deviceName }));
}

export function scopeOf(tx: Tx, id?: string) {
  if (id === undefined) return null;
  const scope = projectDirectory(tx, id)[0];
  if (scope) return scope;
  requireProject(tx, id);
  // Its Issues and Coordinators can still be read, each by its address; it has no lists.
  throw new AppError(404, 'project_deleted', '这个 Project 已经删除');
}
