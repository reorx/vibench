import type { DeckProject, DeckProjectRow } from './api/types.ts';

export function deckScope(
  rows: DeckProjectRow[] | undefined,
  id: string | null,
  { directoryReady, project, notFound }: { directoryReady: boolean; project?: DeckProject | null; notFound?: boolean },
): { state: 'unknown' | 'missing' | 'ready' | 'empty'; project?: DeckProject } {
  // Only a completed directory read can establish absence. Its failure must not
  // invalidate a successful scoped read, but a scoped 404 supersedes both caches.
  if (id === null) return { state: rows?.length ? 'ready' : directoryReady ? 'empty' : 'unknown' };
  if (notFound) return { state: 'missing' };
  const confirmed = project?.id === id ? project : rows?.find((row) => row.id === id);
  if (confirmed) return { state: 'ready', project: confirmed };
  return { state: directoryReady ? 'missing' : 'unknown' };
}

/** Whether the numbers beside the Issues give way to a strip: the page is `width` wide, without the sidebar. */
export const statsFolded = (width: number): boolean => width < 860;
