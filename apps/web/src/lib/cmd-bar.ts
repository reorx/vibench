import type { DeckAttentionRow, DeckCoordinatorRow, DeckProjectRow } from './api/types.ts';
import { searchTerms, wordRanges } from './coordinator-search.ts';
import { attentionItem, attentionKey } from './deck-work.ts';
import { orderWaits, waitSections } from './sidebar-list.ts';

// The command bar (kb/docs/web/home-and-projects.md「快捷键和 cmd bar」): what each of its three lists holds. The rows
// come whole, in the Server's order, and are filtered, sorted and grouped here.

export type BarMode = 'coordinators' | 'attention' | 'projects';

/** The tab of everything, and the row of every project. No id is empty. */
export const ALL = '';

export interface BarTab {
  key: string;
  name: string;
  /** How many the words leave in it. */
  found: number;
  /** How many there are without words: the room its number keeps. */
  total: number;
}

export type BarRow = { key: string; current: boolean } & (
  | { kind: 'coordinator'; of: DeckCoordinatorRow }
  | { kind: 'attention'; of: DeckAttentionRow }
  | { kind: 'project'; of: DeckProjectRow | null }
);

export interface BarGroup {
  key: string;
  head: string | null;
  /** Of the Coordinator the group is. */
  mute?: DeckAttentionRow['noticeMute'];
  /** Beside the head: whose project it is. */
  note: string | null;
  rows: BarRow[];
}

export interface BarList {
  /** The one shown: the one asked for, or 「全部」 once that is gone. */
  tab: string;
  tabs: BarTab[];
  groups: BarGroup[];
}

export const barRows = ({ groups }: BarList) => groups.flatMap(({ rows }) => rows);

/** Whether every word is in one of the fields. */
function has(text: string, ...fields: readonly (string | null | undefined)[]): boolean {
  const within = fields.filter(Boolean).join('\n');
  return searchTerms(text).every((word) => wordRanges(within, word).length > 0);
}

/** A tab for each kind of row, their numbers, and the rows of the one shown. */
function tabbed<T>(
  rows: readonly T[],
  {
    names,
    tab,
    of,
    matches,
  }: {
    names: readonly (readonly [key: string, name: string])[];
    tab: string;
    of: (row: T) => string;
    matches: (row: T) => boolean;
  },
) {
  const hits = rows.filter(matches);
  const count = (list: readonly T[], key: string) =>
    key === ALL ? list.length : list.filter((row) => of(row) === key).length;
  const tabs = ([[ALL, '全部'], ...names] as const).map(([key, name]) => ({
    key,
    name,
    found: count(hits, key),
    total: count(rows, key),
  }));
  const shown = tabs.some(({ key }) => key === tab) ? tab : ALL;
  return { tab: shown, tabs, rows: shown === ALL ? hits : hits.filter((row) => of(row) === shown) };
}

export const UNTITLED = '新的 Coordinator';

export function coordinatorBar(
  rows: readonly DeckCoordinatorRow[],
  {
    text,
    tab,
    place,
  }: {
    text: string;
    tab: string;
    /** The Coordinator whose work page is open, and the project the user is in. */
    place: { coordinatorId: string | null; projectId: string | null };
  },
): BarList {
  const projects = new Map(rows.map(({ projectId, projectName }) => [projectId, projectName]));
  const names = [...projects].sort(([a], [b]) => Number(b === place.projectId) - Number(a === place.projectId));
  const list = tabbed(rows, {
    names,
    tab,
    of: ({ projectId }) => projectId,
    matches: ({ title, issues, projectName }) =>
      has(text, title ?? UNTITLED, ...issues.map(({ number }) => `#${number}`), projectName),
  });
  const group = (state: 'open' | 'ended', head: string | null): BarGroup => ({
    key: state,
    head,
    note: null,
    rows: list.rows
      .filter((row) => (row.state === 'ended') === (state === 'ended'))
      .map((of) => ({ kind: 'coordinator', key: of.id, current: of.id === place.coordinatorId, of })),
  });
  const groups = [group('open', null), group('ended', '最近结束的')];
  return { ...list, groups: groups.filter(({ rows }) => rows.length > 0) };
}

const KINDS = [
  ['question', 'Questions'],
  ['flag', 'Flags'],
  ['review', 'Artifacts'],
] as const satisfies readonly (readonly [DeckAttentionRow['kind'], string])[];

/** The tab of 「等你处理」 with this key, 「全部」 when there is none. */
export const kindTab = (key: unknown) => KINDS.find(([kind]) => kind === key)?.[0] ?? ALL;

/** How the lists were left in this browser. */
export interface BarView {
  /** 「等你处理」: its order. */
  sort: 'newest' | 'oldest';
  /** 「等你处理」: under the Coordinator each belongs to. */
  grouped: boolean;
  /** The project the Coordinators were narrowed to, or ALL. */
  project: string;
  /** The kind 「等你处理」 was narrowed to, or ALL. */
  kind: ReturnType<typeof kindTab>;
}

/** `rows` as the Server gives them: the longest waiting first. Its groups stand as those of the sidebar do. */
export function attentionBar(
  rows: readonly DeckAttentionRow[],
  { text, tab, sort, grouped }: { text: string; tab: string } & Pick<BarView, 'sort' | 'grouped'>,
): BarList {
  const list = tabbed(rows, {
    names: KINDS,
    tab,
    of: ({ kind }) => kind,
    matches: (row) => {
      const item = attentionItem(row);
      const ask = 'ask' in item ? item.ask : null;
      return has(text, item.label, item.title, ask, row.coordinatorTitle ?? UNTITLED, row.projectName);
    },
  });
  const order = sort === 'oldest' ? 'old' : 'new';
  const barRow = (of: DeckAttentionRow): BarRow => ({ kind: 'attention', key: attentionKey(of), current: false, of });
  const groups = grouped
    ? waitSections(list.rows, order).map(
        ({ key, name, noticeMute, projectName, rows }): BarGroup => ({
          key,
          head: name,
          mute: noticeMute,
          note: projectName,
          rows: rows.map(barRow),
        }),
      )
    : [{ key: ALL, head: null, note: null, rows: orderWaits(list.rows, order).map(barRow) }];
  return { ...list, groups: groups.filter(({ rows }) => rows.length > 0) };
}

export function projectBar(
  rows: readonly DeckProjectRow[],
  {
    text,
    deck,
  }: {
    text: string;
    /** The project's page the user is on, null for the home page; undefined on any other. */
    deck: string | null | undefined;
  },
): BarList {
  const all = has(text, '首页 全部 home all') ? [null] : [];
  const found = [...all, ...rows.filter(({ name, path }) => has(text, name, path))].map(
    (of): BarRow => ({ kind: 'project', key: of?.id ?? ALL, current: deck === (of?.id ?? null), of }),
  );
  return { tab: ALL, tabs: [], groups: found.length ? [{ key: ALL, head: null, note: null, rows: found }] : [] };
}

/** The tab after (1) or before (-1) `tab`, around the ends. */
export function stepTab(tabs: readonly BarTab[], tab: string, by: 1 | -1): string {
  if (tabs.length === 0) return tab;
  const at = tabs.findIndex(({ key }) => key === tab);
  return tabs[(at + by + tabs.length) % tabs.length]!.key;
}

/** Whether the press takes the filter off: Backspace at the start of the input, not held down from deleting words. */
export const clearsFilter = (
  { key, repeat }: { key: string; repeat: boolean },
  { selectionStart, selectionEnd }: { selectionStart: number | null; selectionEnd: number | null },
) => key === 'Backspace' && !repeat && selectionStart === 0 && selectionEnd === 0;

/** The row the user moved to: which, and where it stood. */
export interface Picked {
  key: string;
  at: number;
}

/**
 * Which row is chosen: the one moved to wherever it stands now, its place once it is gone; before any move the first
 * that is not where the user already is. -1 without rows.
 */
export function pickedRow(rows: readonly Pick<BarRow, 'key' | 'current'>[], picked: Picked | null): number {
  if (picked) {
    const at = rows.findIndex(({ key }) => key === picked.key);
    return at >= 0 ? at : Math.min(picked.at, rows.length - 1);
  }
  const at = rows.findIndex(({ current }) => !current);
  return at >= 0 ? at : Math.min(0, rows.length - 1);
}

/** What stands in place of the rows when there are none. `all`: how many 「全部」 has instead. */
export function nothingFound(
  mode: BarMode,
  { tab, tabs }: BarList,
  text: string,
): { lead: string; query: string | null; more: string | null; all: number } {
  const name = tabs.find(({ key }) => key === tab)?.name ?? '';
  const said = (lead: string, parts = {}) => ({ lead, query: null, more: null, all: 0, ...parts });
  const all = tabs.find(({ key }) => key === ALL)?.found ?? 0;
  if (searchTerms(text).length === 0) {
    if (mode === 'coordinators') return said('没有进行中的 Coordinator，最近 7 天也没有结束的');
    return tab === ALL ? said('没有在等你的事') : said(`没有等你处理的 ${name}`, { all });
  }
  const query = text.trim();
  if (all > 0) return said(`「${name}」里没有`, { query, all });
  return said('没有找到', {
    query,
    more: mode === 'coordinators' ? '这里只有进行中的和最近 7 天结束的 Coordinator' : null,
  });
}

export const CMD_BAR_KEY = 'vibench.cmd-bar.v1';

/** `window`: only reaching for `localStorage` already throws where the browser forbids it. */
type Page = { readonly localStorage: Pick<Storage, 'getItem' | 'setItem'> };

export function readBarView(page: Page): BarView {
  let held: Partial<Record<keyof BarView, unknown>> | null = null;
  try {
    held = JSON.parse(page.localStorage.getItem(CMD_BAR_KEY) ?? 'null');
  } catch {
    // As if nothing was kept.
  }
  return {
    sort: held?.sort === 'oldest' ? 'oldest' : 'newest',
    grouped: held?.grouped === true,
    project: typeof held?.project === 'string' ? held.project : ALL,
    kind: kindTab(held?.kind),
  };
}

/** Changes what is kept now: another window may have changed the rest since this one read it. */
export function keepBarView(page: Page, changed: Partial<BarView>): void {
  try {
    page.localStorage.setItem(CMD_BAR_KEY, JSON.stringify({ ...readBarView(page), ...changed }));
  } catch {
    // Without storage the choice holds on this page only.
  }
}
