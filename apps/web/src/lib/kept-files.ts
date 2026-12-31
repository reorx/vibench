// Which of the files looked at in the viewer stay drawn, out of sight (kb/plans/2026-12-30-artifact-switch/index.md).
// Drawn by features/files/KeptFiles.tsx.

export interface KeptFile {
  id: string;
  /** Higher: shown later. */
  seen: number;
}

/**
 * Those kept once `id` is shown, at most `most`: the ones shown longest ago go. Those that stay never change places, a
 * new one comes last: an <iframe> that is moved loads anew. The same list for the one shown already.
 */
export function showFile(files: readonly KeptFile[], id: string, most: number): readonly KeptFile[] {
  const last = Math.max(0, ...files.map(({ seen }) => seen));
  const held = files.find((file) => file.id === id);
  if (held?.seen === last) return files;
  const now = { id, seen: last + 1 };
  const all = held ? files.map((file) => (file === held ? now : file)) : [...files, now];
  const stay = new Set(all.toSorted((a, b) => b.seen - a.seen).slice(0, most));
  return all.filter((file) => stay.has(file));
}
