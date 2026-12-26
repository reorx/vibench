import type { DeckAttentionRow } from './api/types.ts';

// How 「等你处理」 is laid out, in the home page and beside the work page alike
// (kb/docs/web/home-and-projects.md「中栏的等待和工作页」): one choice of this browser's for both. The Server
// gives the whole list, the longest wait first; it is turned round and grouped here.

export const DECK_WAITS_KEY = 'vibench.deck.waits.v1';

export interface WaitView {
  /** By Coordinator. */
  group: boolean;
  /** Which comes first: what has waited longest, or what came last. */
  order: 'old' | 'new';
}

/** `window`: only reaching for `localStorage` already throws where the browser forbids it. */
type Page = { readonly localStorage: Pick<Storage, 'getItem' | 'setItem'> };

export function readWaitView(page: Page): WaitView {
  try {
    const held = JSON.parse(page.localStorage.getItem(DECK_WAITS_KEY) ?? 'null') as Partial<WaitView> | null;
    return { group: held?.group === true, order: held?.order === 'new' ? 'new' : 'old' };
  } catch {
    return { group: false, order: 'old' };
  }
}

export function keepWaitView(page: Page, view: WaitView): void {
  try {
    page.localStorage.setItem(DECK_WAITS_KEY, JSON.stringify(view));
  } catch {
    // Without storage the choice holds on this page only.
  }
}

/** Turned round, not sorted anew: things of one moment keep to one order. */
export function orderWaits(rows: readonly DeckAttentionRow[], order: WaitView['order']): readonly DeckAttentionRow[] {
  return order === 'new' ? rows.toReversed() : rows;
}

export interface WaitGroup {
  /** The Coordinator's. */
  id: string;
  title: string;
  noticeMute: DeckAttentionRow['noticeMute'];
  projectId: string;
  projectName: string;
  rows: DeckAttentionRow[];
}

const names = new Intl.Collator('zh-CN', { numeric: true });

/**
 * A group for each Coordinator. The projects stand by name whatever the order, so each keeps its place; within
 * one the groups stand as their first rows do in the list without groups.
 */
export function waitGroups(rows: readonly DeckAttentionRow[], order: WaitView['order']): WaitGroup[] {
  const groups = new Map<string, WaitGroup>();
  for (const row of orderWaits(rows, order)) {
    const { coordinatorId: id, noticeMute, projectId, projectName } = row;
    const title = row.coordinatorTitle ?? '新的 Coordinator';
    const group = groups.get(id) ?? { id, title, noticeMute, projectId, projectName, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  return [...groups.values()].sort(
    (a, b) =>
      names.compare(a.projectName, b.projectName) ||
      (a.projectId === b.projectId ? 0 : a.projectId < b.projectId ? -1 : 1),
  );
}
