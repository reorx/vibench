import type { DeckCoordinatorRow } from './api/types.ts';

// How 「进行中的 Coordinator」 is laid out, in the home page and beside the work page alike
// (kb/docs/web/home-and-projects.md「中栏的等待和工作页」): one choice of this browser's for both, apart from that of
// 「等你处理」 (deck-waits.ts). The Server gives the whole list, the latest activity first; it is turned round and
// grouped here.

export const DECK_COORDINATORS_KEY = 'vibench.deck.coordinators.v1';

export interface CoordinatorView {
  /** By project. */
  group: boolean;
  /** Which comes first: the latest activity, or what has not moved for longest. */
  order: 'new' | 'old';
  /** The projects folded in the list of all of them. One with nothing open now stays here: it may have again. */
  folded: readonly string[];
}

/** `window`: only reaching for `localStorage` already throws where the browser forbids it. */
type Page = { readonly localStorage: Pick<Storage, 'getItem' | 'setItem'> };

export function readCoordinatorView(page: Page): CoordinatorView {
  try {
    const held = JSON.parse(page.localStorage.getItem(DECK_COORDINATORS_KEY) ?? 'null') as Partial<
      Record<keyof CoordinatorView, unknown>
    > | null;
    return {
      group: held?.group === true,
      order: held?.order === 'old' ? 'old' : 'new',
      folded: Array.isArray(held?.folded) ? held.folded.filter((id) => typeof id === 'string') : [],
    };
  } catch {
    return { group: false, order: 'new', folded: [] };
  }
}

export function keepCoordinatorView(page: Page, view: CoordinatorView): void {
  try {
    page.localStorage.setItem(DECK_COORDINATORS_KEY, JSON.stringify(view));
  } catch {
    // Without storage the choice holds on this page only.
  }
}

/** Turned round, not sorted anew: Coordinators of one moment keep to one order. */
export function orderCoordinators<T>(rows: readonly T[], order: CoordinatorView['order']): readonly T[] {
  return order === 'old' ? rows.toReversed() : rows;
}

export interface ProjectGroup<T> {
  /** The project's. */
  id: string;
  name: string;
  rows: T[];
}

/** A group for each project, standing as its first row does in the list without groups. */
export function projectGroups<T extends Pick<DeckCoordinatorRow, 'projectId' | 'projectName'>>(
  rows: readonly T[],
  order: CoordinatorView['order'],
): ProjectGroup<T>[] {
  const groups = new Map<string, ProjectGroup<T>>();
  for (const row of orderCoordinators(rows, order)) {
    const group = groups.get(row.projectId);
    if (group) group.rows.push(row);
    else groups.set(row.projectId, { id: row.projectId, name: row.projectName, rows: [row] });
  }
  return [...groups.values()];
}
