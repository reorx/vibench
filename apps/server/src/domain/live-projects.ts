import { isNull } from 'drizzle-orm';
import { projects } from '../db/schema.ts';

/**
 * Every list, count and push that reads projects has this in its where: a deleted one is in none of them
 * (test/project-removal.test.ts asks them all). Whatever is read by its own address goes without it.
 */
export const liveProjects = isNull(projects.deletedAt);
