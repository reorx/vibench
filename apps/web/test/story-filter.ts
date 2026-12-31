/**
 * The story files to load: those whose path contains one of the comma-separated parts of `filter`
 * (STORIES), all of them when it names none. A part that matches no file is a typo, not "run nothing".
 */
export function pickStoryFiles(files: string[], filter: string | undefined): string[] {
  const parts = (filter ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return files;
  const unmatched = parts.filter((part) => !files.some((file) => file.includes(part)));
  if (unmatched.length) throw new Error(`STORIES: no story file matches ${unmatched.map((p) => `"${p}"`).join(', ')}`);
  return files.filter((file) => parts.some((part) => file.includes(part)));
}

/** Assign before importing. A page can be rerun alone with the same set of paths. */
export function storyPage(files: string[], page: 1 | 2 | 3): string[] {
  return files.toSorted().filter((_, index) => index % 3 === page - 1);
}
