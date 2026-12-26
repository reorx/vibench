import type { ArtifactRow } from '../schema.ts';

// The files submitted for the user that they have not opened (kb/plans/2026-12-25-unreviewed-artifacts): one rule for
// what the page marks, what the Router reads and what the check of the files lists (clocks/file-check.ts). That a
// version was opened is on its row, the first time only: a Coordinator has one user.

/** Submitted for the user to look at: an acceptance page, a plan page, a report, or a file with what they are to check in it. */
type UserFile = Pick<ArtifactRow, 'forUser' | 'kind'> & { page: unknown };
export const forUserFile = ({ page, forUser, kind }: UserFile): boolean =>
  page !== null || forUser !== null || kind === 'plan' || kind === 'result';

/** Whether the user has not opened this file for them, of which `latest` is the latest version; an older one says nothing. */
export const unopened = (
  file: UserFile & Pick<ArtifactRow, 'version' | 'openedAt' | 'clearedAt'>,
  latest: number,
): boolean => file.version === latest && forUserFile(file) && file.openedAt === null && file.clearedAt === null;

/**
 * Whether the user is known to have opened this version. What was submitted before this was recorded counts as opened
 * when it was submitted (the migration `artifact_opened`): then nobody knows.
 */
export const wasOpened = ({ openedAt, createdAt }: Pick<ArtifactRow, 'openedAt' | 'createdAt'>): boolean =>
  openedAt !== null && openedAt !== createdAt;

/** The latest version of each file, by its number. */
export function latestVersions(rows: readonly Pick<ArtifactRow, 'n' | 'version'>[]): Map<number, number> {
  const latest = new Map<number, number>();
  for (const { n, version } of rows) latest.set(n, Math.max(version, latest.get(n) ?? 0));
  return latest;
}
