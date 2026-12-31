import { paths } from '../app/paths.ts';
import type { DeckAttentionRow, DeckCoordinatorRow, DeckLayout, DeckPhase } from './api/types.ts';
import type { ConnectionSignal } from './connection-signal.ts';
import { deckOrigin, holdRows, workSearch } from './deck-work.ts';
import { formatClock } from './format.ts';

// The two lists on the left of every main page (kb/plans/2026-12-29-main-ui-redesign/index.md): which rows stand
// under which name and in which order, how this browser likes them, and where a row leads.

export const SIDEBAR_KEY = 'vibench.sidebar.v1';
/** The group of those ended lately. The other keys: 'pinned', 'project:<id>', 'phase:<kind>'. */
export const ENDED = 'ended';

export interface CoordinatorsView {
  group: 'project' | 'phase';
  /** Within one state: what entered it last on top, or first. */
  order: 'new' | 'old';
  /** The keys of the groups folded. */
  folded: readonly string[];
}

export interface WaitsView {
  /** By Coordinator. */
  group: boolean;
  /** Which comes first: what has waited longest, or what came last. */
  order: 'old' | 'new';
}

export interface SidebarView {
  tab: 'coordinators' | 'waits';
  width: number;
  coordinators: CoordinatorsView;
  waits: WaitsView;
}

export const SIDE_WIDTH = { usual: 276, least: 256, most: 400 };

export const sideWidth = (width: number) => Math.round(Math.max(SIDE_WIDTH.least, Math.min(SIDE_WIDTH.most, width)));

/** The pages of a phone that fill its screen: a Coordinator, a project's settings. */
export const withoutPhoneShell = (pathname: string): boolean =>
  /^\/(?:coordinators\/[^/]+|projects\/[^/]+\/settings)\/?$/.test(pathname);

/**
 * Back after a while away, with the list of before still shown and the new one on its way. Told by when it was read: the
 * lists are read again all day long, which nobody needs to see. The connection's own line goes first.
 */
export function readingAgain(at: {
  /** 0 while nothing was read. */
  dataUpdatedAt: number;
  isFetching: boolean;
  /** When the page last came back (lib/page-presence.ts); 0 while it never was away. */
  quietFrom: number;
  level: ConnectionSignal['level'];
  updating: boolean;
}): boolean {
  const old = at.dataUpdatedAt > 0 && at.dataUpdatedAt < at.quietFrom;
  return old && at.isFetching && at.level === 'none' && !at.updating;
}

/** `window`: only reaching for `localStorage` already throws where the browser forbids it. */
type Page = { readonly localStorage: Pick<Storage, 'getItem' | 'setItem'> };
type Held<T> = Partial<Record<keyof T, unknown>> | null | undefined;

function readHeld(page: Page): Held<SidebarView> {
  try {
    return JSON.parse(page.localStorage.getItem(SIDEBAR_KEY) ?? 'null') as Held<SidebarView>;
  } catch {
    return null;
  }
}

export function readSidebarView(page: Page): SidebarView {
  const held = readHeld(page);
  const coordinators = held?.coordinators as Held<CoordinatorsView>;
  const waits = held?.waits as Held<WaitsView>;
  const folded = coordinators?.folded;
  return {
    tab: held?.tab === 'waits' ? 'waits' : 'coordinators',
    width: typeof held?.width === 'number' ? sideWidth(held.width) : SIDE_WIDTH.usual,
    coordinators: {
      group: coordinators?.group === 'phase' ? 'phase' : 'project',
      order: coordinators?.order === 'old' ? 'old' : 'new',
      folded: Array.isArray(folded) ? folded.filter((key) => typeof key === 'string') : [ENDED],
    },
    waits: { group: waits?.group !== false, order: waits?.order === 'new' ? 'new' : 'old' },
  };
}

export function keepSidebarView(page: Page, view: SidebarView): void {
  try {
    page.localStorage.setItem(SIDEBAR_KEY, JSON.stringify(view));
  } catch {
    // Without storage the choice holds on this page only.
  }
}

export interface Section<Row> {
  key: string;
  name: string;
  /** Of a project's group. */
  projectId?: string;
  rows: readonly Row[];
}

type CoordinatorRow = Pick<
  DeckCoordinatorRow,
  'id' | 'projectId' | 'projectName' | 'state' | 'createdAt' | 'endedAt' | 'phase'
>;
type Placed = Pick<DeckLayout, 'pinned' | 'projects'>;

const PHASES: readonly (readonly [DeckPhase['kind'], string])[] = [
  ['waiting', '等你处理'],
  ['working', '正在工作'],
  ['idle', '空闲'],
];
const rank = ({ phase }: Pick<CoordinatorRow, 'phase'>) => PHASES.findIndex(([kind]) => kind === phase?.kind);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The state always goes before the time: the order only says who is on top among those in one state. */
function byPhase(order: CoordinatorsView['order']) {
  const turn = order === 'new' ? -1 : 1;
  return (a: CoordinatorRow, b: CoordinatorRow) =>
    rank(a) - rank(b) || turn * compare(a.phase?.since ?? '', b.phase?.since ?? '') || compare(a.id, b.id);
}

function projectSections<Row extends CoordinatorRow>(rows: readonly Row[], order: readonly string[]) {
  const groups = new Map<string, Section<Row> & { rows: Row[] }>();
  const place = new Map(order.map((id, at) => [id, at]));
  // A list can arrive before its layout. Keep newcomers first until the account's order arrives.
  const first = new Map<string, string>();
  for (const row of rows) {
    const { projectId, projectName: name } = row;
    const earliest = first.get(projectId);
    if (!place.has(projectId) && (!earliest || row.createdAt < earliest)) first.set(projectId, row.createdAt);
    const group = groups.get(projectId);
    if (group) group.rows.push(row);
    else groups.set(projectId, { key: `project:${projectId}`, name, projectId, rows: [row] });
  }
  const at = (id: string) => place.get(id) ?? -1;
  return [...groups.keys()]
    .sort((a, b) => at(a) - at(b) || compare(first.get(b)!, first.get(a)!) || compare(a, b))
    .map((id) => groups.get(id)!);
}

/** Every open Coordinator once: pinned, or in its group. Groups with nothing in them are left out. */
export function coordinatorSections<Row extends CoordinatorRow>(
  rows: readonly Row[],
  layout: Placed,
  { group, order }: Pick<CoordinatorsView, 'group' | 'order'>,
): Section<Row>[] {
  const open = new Map(rows.filter((row) => row.state === 'open').map((row) => [row.id, row]));
  const pinned = [...new Set(layout.pinned)].flatMap((id) => open.get(id) ?? []);
  for (const { id } of pinned) open.delete(id);
  const rest = [...open.values()].sort(byPhase(order));
  const groups: Section<Row>[] =
    group === 'project'
      ? projectSections(rest, layout.projects)
      : PHASES.map(([kind, name]) => ({
          key: `phase:${kind}`,
          name,
          rows: rest.filter((row) => row.phase?.kind === kind),
        }));
  const ended = rows
    .filter((row) => row.state === 'ended')
    .sort((a, b) => compare(b.endedAt ?? '', a.endedAt ?? '') || compare(a.id, b.id));
  return [
    { key: 'pinned', name: '固定', rows: pinned },
    ...groups,
    { key: ENDED, name: '最近结束', rows: ended },
  ].filter((section) => section.rows.length > 0);
}

export interface WaitSection extends Section<DeckAttentionRow> {
  noticeMute: DeckAttentionRow['noticeMute'];
  projectName: string;
}

/** Turned round, not sorted anew: things of one moment keep to one order. */
export function orderWaits(rows: readonly DeckAttentionRow[], order: WaitsView['order']): readonly DeckAttentionRow[] {
  return order === 'new' ? rows.toReversed() : rows;
}

/**
 * A group for each Coordinator, standing as its first row does in the list without groups. `rows` as the Server
 * gives them: the longest waiting first.
 */
export function waitSections(rows: readonly DeckAttentionRow[], order: WaitsView['order']): WaitSection[] {
  const groups = new Map<string, WaitSection & { rows: DeckAttentionRow[] }>();
  for (const row of orderWaits(rows, order)) {
    const { coordinatorId: key, noticeMute, projectId, projectName } = row;
    const name = row.coordinatorTitle ?? '新的 Coordinator';
    const group = groups.get(key) ?? { key, name, noticeMute, projectId, projectName, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Every row as the list with these choices has them, from top to bottom. */
export function waitOrder(rows: readonly DeckAttentionRow[], view: WaitsView): readonly DeckAttentionRow[] {
  return view.group ? waitSections(rows, view.order).flatMap((group) => group.rows) : orderWaits(rows, view.order);
}

/** The sections as they stood, with the rows as they are now: nothing comes, goes or moves. */
export function heldSections<Row, S extends Section<Row>>(
  held: readonly S[] | null,
  now: readonly S[],
  rows: readonly Row[],
  key: (row: Row) => string,
): readonly S[] {
  return held ? held.map((section) => ({ ...section, rows: holdRows(section.rows, rows, key) })) : now;
}

/** A Coordinator ended or opened again from this list, until the user is done with the list. */
export interface KeptRow {
  /** Where it stood. */
  phase: DeckPhase | null;
  /** The state that made, until what is read says the same; null from there on. */
  state: 'open' | 'ended' | null;
}
export interface KeptRows {
  rows: Readonly<Record<string, KeptRow>>;
  /** Group positions before the first end in this list. */
  projects?: readonly string[];
  /** When the last of them was changed, in milliseconds. */
  at: number;
}

/** A last row can still offer 重新打开 after its Project has lost its place on the server.
 * Restore just those groups for display, so a new or reopened Project still goes first. */
export function placedLayout(rows: readonly CoordinatorRow[], layout: Placed, kept: KeptRows | null): Placed {
  if (!kept?.projects) return layout;
  const ended = new Set<string>();
  const open = new Set<string>();
  for (const row of rows) {
    const own = kept.rows[row.id];
    if ((own?.state ?? row.state) === 'open') open.add(row.projectId);
    else if (own) ended.add(row.projectId);
  }
  const held = kept.projects.filter((id) => ended.has(id) && !open.has(id));
  if (!held.length) return layout;
  const projects = layout.projects.filter((id) => !held.includes(id));
  for (const id of held) {
    const next = kept.projects.slice(kept.projects.indexOf(id) + 1).find((each) => open.has(each));
    const at = next ? projects.indexOf(next) : -1;
    projects.splice(at < 0 ? projects.length : at, 0, id);
  }
  return { ...layout, projects };
}

/** What the sections are made of: one ended here stands where it stood, as if it were open. */
export function placedRows<Row extends CoordinatorRow>(rows: readonly Row[], kept: KeptRows | null): readonly Row[] {
  if (!kept) return rows;
  return rows.map((row) => {
    const own = kept.rows[row.id];
    return own ? { ...row, state: 'open', phase: own.phase } : row;
  });
}

/** What is drawn of them. */
export function drawnRows<Row extends CoordinatorRow>(rows: readonly Row[], kept: KeptRows | null): readonly Row[] {
  if (!kept) return rows;
  return rows.map((row) => {
    const state = kept.rows[row.id]?.state;
    return state && state !== row.state ? { ...row, state } : row;
  });
}

/**
 * `kept` once `rows` is read: a row it now says the same of is drawn as read from here on, or one opened again on
 * another page would stay ended here. The same object when nothing changed.
 */
export function caughtUp(kept: KeptRows, rows: readonly Pick<CoordinatorRow, 'id' | 'state'>[]): KeptRows {
  const read = new Map(rows.map((row) => [row.id, row.state]));
  const done = Object.entries(kept.rows).filter(
    ([id, { state }]) => state !== null && (!read.has(id) || read.get(id) === state),
  );
  if (done.length === 0) return kept;
  return {
    ...kept,
    rows: { ...kept.rows, ...Object.fromEntries(done.map(([id, row]) => [id, { ...row, state: null }])) },
  };
}

/** How long they stay at least after the last change. */
const KEPT_MS = 3000;

/** Whether the rows kept in place can go where they belong now. */
export function mayRelease(
  kept: KeptRows,
  {
    now,
    inside,
    busy,
  }: {
    now: number;
    /** The pointer is over the list, or the keyboard is in it. */
    inside: boolean;
    /** A menu or a confirmation is open, or a request is on its way. */
    busy: boolean;
  },
): boolean {
  return now - kept.at >= KEPT_MS && !inside && !busy && Object.values(kept.rows).every(({ state }) => state === null);
}

const DAY = 86_400_000;
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** At the end of a row, in one narrow width: 22:28, 昨天, 周五, 12/3. */
export function listTime(at: string, now: Date): string {
  const then = new Date(at);
  // Rounded: a day of the clock change is an hour longer or shorter.
  const days = Math.round((midnight(now) - midnight(then)) / DAY);
  if (days <= 0) return formatClock(at);
  if (days === 1) return '昨天';
  return days < 7 ? WEEK[then.getDay()]! : `${then.getMonth() + 1}/${then.getDate()}`;
}

/** `id` put right before or after `target`; pinned first where there is none. The same list when nothing moves. */
export function placeBeside(
  list: readonly string[],
  id: string,
  target: { id: string; after: boolean } | null,
): readonly string[] {
  if (target?.id === id) return list;
  const rest = list.filter((each) => each !== id);
  const at = target ? rest.indexOf(target.id) : -1;
  const place = at < 0 ? 0 : at + Number(target!.after);
  const next = rest.toSpliced(place, 0, id);
  return next.length === list.length && next.every((each, i) => each === list[i]) ? list : next;
}

/**
 * Which of the things that wait is the one open: the file being looked at (`file`, `A3-2`, any version of it), else the
 * one the address names, else the earliest of its Coordinator.
 * `rows` the longest waiting first.
 */
export function openWait(
  rows: readonly DeckAttentionRow[],
  coordinatorId: string | undefined,
  search: URLSearchParams,
  file = search.get('artifact') ?? undefined,
): DeckAttentionRow | undefined {
  const own = rows.filter((row) => row.coordinatorId === coordinatorId);
  const number = (key: string) => Number(search.get(key));
  const ofFile = (same: (id: string) => boolean) =>
    own.find((row) => row.kind === 'review' && row.artifacts.some(({ id }) => same(id)));
  const looked =
    file !== undefined
      ? (ofFile((id) => id === file) ?? ofFile((id) => id.split('-')[0] === file.split('-')[0]))
      : undefined;
  const named = own.find((row) => {
    if (row.kind === 'router') return search.get('focus') === 'router';
    if (row.kind === 'flag') return row.n === number('flag');
    if (row.kind === 'question') return row.firstN <= number('question') && number('question') <= row.lastN;
    return row.entry === number('request');
  });
  return looked ?? named ?? own[0];
}

/** The work page a row is pressed on. */
export interface ListPlace {
  id: string;
  search: URLSearchParams;
  /** The history entry's state and key. */
  state: unknown;
  key: string;
  /** The open Coordinator's project, undefined until it is read. */
  projectId: string | undefined;
}

type Target = NonNullable<NonNullable<Parameters<typeof paths.coordinator>[1]>['target']>;

/**
 * Where a row leads. Home keeps going to where the user first came from. Something of the open Coordinator
 * itself only moves the focus: the Worker open beside it stays. `focus` differs for each entry pressed on, so
 * the same thing pressed again is told from the page merely drawn again.
 */
export function listLink(id: string, target: Target | undefined, from: ListPlace) {
  const state = { deck: { projectId: deckOrigin(from.state, from.projectId) }, focus: from.key };
  const to = paths.coordinator(id, { target });
  if (id !== from.id) return { to, state, replace: false };
  const [path, query] = to.split('?');
  const next = workSearch(from.search, null, { task: null })[0];
  // What stands over the page by the address gives way to what is asked for now.
  for (const key of ['artifact', 'request', 'file']) next.delete(key);
  for (const [key, value] of new URLSearchParams(query)) next.set(key, value);
  return { to: `${path}?${next}`, state, replace: true };
}

export function focusToken(state: unknown): string | undefined {
  const token = (state as { focus?: unknown } | null)?.focus;
  return typeof token === 'string' ? token : undefined;
}
