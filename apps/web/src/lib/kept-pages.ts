import { keptSearch } from './recent-coordinators.ts';

export function asLeft(left: string, to: string): boolean {
  const params = new URLSearchParams(to);
  return (
    !['question', 'flag', 'task', 'focus', 'entry', 'reply', 'turn'].some((name) => params.has(name)) &&
    keptSearch(left) === keptSearch(to)
  );
}

interface Page {
  id: string;
  gen: number;
  at: { location: { search: string } };
}

/** Most recently shown first. Only a return to a different place replaces the mounted page. */
export function showPage<T extends Page>(pages: readonly T[], next: T, most: number, current?: string): T[] {
  const previous = pages.find((page) => page.id === next.id);
  const replace = previous && current !== next.id && !asLeft(previous.at.location.search, next.at.location.search);
  const gen = (previous?.gen ?? 0) + (replace ? 1 : 0);
  return [{ ...next, gen }, ...pages.filter((page) => page.id !== next.id)].slice(0, most);
}
