import type { DeckProjectRow } from './api/types.ts';
import { searchTerms, wordRanges } from './coordinator-search.ts';

// The projects a Coordinator can be begun in, as the composer's menu lists them (features/deck/ProjectTarget.tsx).

/** How many the menu shows at once; the others are found by typing. */
export const CHOICES_MAX = 10;

type Row = Pick<DeckProjectRow, 'id' | 'name' | 'path' | 'createdAt' | 'lastActivityAt'>;

/**
 * The Server's order is the user's own use, the latest first, with the projects never used at its end. Adding one is
 * a use too: it goes where the day it was added puts it, or a project just added would be missing from the ten.
 */
function byUse<T extends Row>(rows: readonly T[]): T[] {
  const used = rows.filter((row) => row.lastActivityAt !== null);
  const added = rows.filter((row) => row.lastActivityAt === null);
  for (const row of added.sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const before = used.findIndex((other) => (other.lastActivityAt ?? other.createdAt) < row.createdAt);
    used.splice(before < 0 ? used.length : before, 0, row);
  }
  return used;
}

/** 0: a name that begins with the words as typed, 1: every word in the name, 2: in the path only. */
function rank({ name }: Row, text: string): number {
  if (name.toLowerCase().startsWith(text.trim().toLowerCase())) return 0;
  return hasAll(name, text) ? 1 : 2;
}

const hasAll = (within: string, text: string) => searchTerms(text).every((word) => wordRanges(within, word).length > 0);

/**
 * Without words, the chosen one and then those used latest; with words, all that have them in the name or the path,
 * the closest names first. `total` counts them all, `rows` is the first `max`.
 */
export function projectChoices<T extends Row>(
  projects: readonly T[],
  { text, chosen, max = CHOICES_MAX }: { text: string; chosen: string | null; max?: number },
): { rows: T[]; total: number } {
  const ordered = byUse(projects);
  const found =
    searchTerms(text).length === 0
      ? ordered.sort((a, b) => Number(b.id === chosen) - Number(a.id === chosen))
      : ordered
          .filter(({ name, path }) => hasAll(`${name}\n${path}`, text))
          .sort((a, b) => rank(a, text) - rank(b, text));
  return { rows: found.slice(0, max), total: found.length };
}
