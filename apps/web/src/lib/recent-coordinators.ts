// The Coordinators looked at last, in this browser (kb/docs/web/home-and-projects.md「快捷键和 cmd bar」): what the
// switcher lists, and how each was left. All tabs share the one order.

export const RECENT_KEY = 'vibench.recent.v1';

export interface Visit {
  id: string;
  /** What of its page's address leads back to how it was left. */
  search: string;
}

/** The file, the Issue and the Worker that were open. A Question or a Flag was gone to once, and is not again. */
const KEPT = ['artifact', 'file', 'request', 'issue', 'worker', 'workerSession'];
const MOST = 20;
/** How many the switcher lists beside the current one. */
export const OTHERS = 5;

export function keptSearch(search: string): string {
  const from = new URLSearchParams(search);
  return new URLSearchParams(KEPT.flatMap((name) => (from.has(name) ? [[name, from.get(name)!]] : []))).toString();
}

/** Whether something stands over the conversation there: then the cursor does not go to its input. */
export function opensOver(search: string): boolean {
  const from = new URLSearchParams(search);
  return ['artifact', 'request', 'issue'].some((name) => from.has(name));
}

export function noteVisit(visits: readonly Visit[], id: string, search: string): Visit[] {
  return [{ id, search: keptSearch(search) }, ...visits.filter((visit) => visit.id !== id)].slice(0, MOST);
}

/** `window`: only reaching for `localStorage` already throws where the browser forbids it. */
type Page = { readonly localStorage: Pick<Storage, 'getItem' | 'setItem'> };

const isVisit = (value: unknown): value is Visit =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Visit).id === 'string' &&
  typeof (value as Visit).search === 'string';

export function readVisits(page: Page): Visit[] {
  try {
    const held: unknown = JSON.parse(page.localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(held) ? held.filter(isVisit) : [];
  } catch {
    return [];
  }
}

export function keepVisits(page: Page, visits: readonly Visit[]): void {
  try {
    page.localStorage.setItem(RECENT_KEY, JSON.stringify(visits));
  } catch {
    // Without storage the switcher lists those the user spoke to last.
  }
}

/**
 * The rows of the switcher: the current one, ended or not, then those looked at last. Where they are too few, those the
 * user spoke to last, in the order of `rows`.
 */
export function recentRows<Row extends { id: string; state: string }>(
  visits: readonly Visit[],
  rows: readonly Row[],
  current: Row | null,
): Row[] {
  const open = new Map(rows.filter(({ state }) => state === 'open').map((row) => [row.id, row]));
  if (current) open.delete(current.id);
  const ids = new Set([...visits.map(({ id }) => id), ...open.keys()]);
  const others = [...ids].flatMap((id) => open.get(id) ?? []).slice(0, OTHERS);
  return current ? [current, ...others] : others;
}
