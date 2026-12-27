import type { CoordinatorRouter, CoordinatorSummary } from './api/types.ts';
import { routerNotice } from './coordinator-lifecycle.ts';
import { groupHead } from './coordinator-question.ts';
import { shortSpan } from './coordinator-work.ts';
import { dayLabel, formatClock } from './format.ts';
import { bunchOf, type ReportKind, waitWords } from './report-kinds.ts';
import { askWords, reviewTitle } from './review-words.ts';

// The Coordinator home page (kb/docs/coordinator/ui/01-home.md): the list of every Coordinator, open
// ones first and the ended folded away, and 「等你处理」 across them: a Router that needs the user, groups of open
// Questions, files to review, blocking Flags. Questions are only answered on the work page; a row here leads there.

/** Something on one Coordinator that waits for the user, as the server's summary lists it. */
export type HomeAttention = CoordinatorSummary['attention'][number];

/** What the home page needs of one Coordinator: its summary with the project's name (coordinator-view.ts). */
export interface CoordinatorRow {
  id: string;
  /** The Router's or the user's name for it; null before either gave one. */
  title: string | null;
  project: string;
  state: string;
  createdAt: string;
  /** When the last Thread entry was written; null before anything was. */
  lastActivityAt: string | null;
  endedAt: string | null;
  /** The user has said something to the Router. */
  started: boolean;
  /** Active Workers working now. */
  working: number;
  router: Pick<CoordinatorRouter, 'state' | 'reason'>;
  /** The Router first, then groups of open Questions, then blocking Flags; empty once the Coordinator ended. */
  attention: HomeAttention[];
  /** How many wait in all: `attention` holds at most the first 20. */
  attentionCount: number;
  pendingToolConfirmations?: number;
  autopilot: boolean;
  noticeMute: CoordinatorSummary['noticeMute'];
  /** What the deputy took that the user has not looked at; null: not known. */
  deputyUnseen: number | null;
}

const activity = (row: CoordinatorRow) => row.lastActivityAt ?? row.createdAt;

function newestFirst(a: CoordinatorRow, b: CoordinatorRow): number {
  const [ta, tb] = [activity(a), activity(b)];
  if (ta !== tb) return ta > tb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Open and ended, each most recently active first, then by ID so the order never jumps. */
export function homeLists(rows: readonly CoordinatorRow[]): { open: CoordinatorRow[]; ended: CoordinatorRow[] } {
  return {
    open: rows.filter((row) => row.state !== 'ended').sort(newestFirst),
    ended: rows.filter((row) => row.state === 'ended').sort(newestFirst),
  };
}

type HomeIcon = 'error' | 'waiting_user' | 'working' | 'idle' | 'ended';

export interface HomeRowLook {
  icon: HomeIcon;
  title: string;
  untitled: boolean;
  line: string;
  /** After the line: 「等你 N」 in amber, 「Coordinator 停下了」 in red. */
  wait: { text: string; tone: 'amber' | 'red' } | null;
  /** Last on the line, in grey (`autopilotMarks`). */
  marks: string[];
  ago: string;
}

/** How long ago, at the right of a row: a span today, then 「昨天」 or the date. */
export function homeAgo(iso: string, now: Date): string {
  const day = dayLabel(new Date(iso), now);
  return day === '今天' ? shortSpan(iso, now) : day;
}

const untitled = '新的 Coordinator';

/**
 * The Router's own words for the home page while it needs the user (its item in `attention`, which the
 * Server gives by routerNeedsUser): it gave up, or it waits for usage the program does not wait for.
 */
function routerWait(row: CoordinatorRow): string | null {
  if (!row.attention.some((item) => item.kind === 'router')) return null;
  return routerWaitTitle(row.router);
}

export function routerWaitTitle(router: CoordinatorRow['router']): string {
  return router.state === 'waiting' ? 'Coordinator 在等额度' : 'Coordinator 停下了';
}

/** One row of the list: its icon takes what most needs the user, a Router that needs them before what waits. */
export function homeRow(row: CoordinatorRow, now: Date): HomeRowLook {
  const base = { title: row.title ?? untitled, untitled: row.title === null, ago: homeAgo(activity(row), now) };
  if (row.state === 'ended') {
    const when = row.endedAt ? `${dayLabel(new Date(row.endedAt), now)} ${formatClock(row.endedAt)} end` : '已 end';
    return { ...base, icon: 'ended', line: `${row.project} · ${when}`, wait: null, marks: [] };
  }
  // The Router's item comes first, so the cap of 20 never cuts it off.
  const router = routerWait(row);
  // Groups of open Questions, of files to review and blocking Flags, those past the 20 listed too.
  const asks = row.attention.length === 0 ? 0 : row.attentionCount - (router ? 1 : 0);
  const line = !row.started
    ? `${row.project} · 还没开始`
    : row.working > 0
      ? `${row.project} · ${row.working} 个在工作`
      : row.project;
  return {
    ...base,
    line,
    ...homeIndicator(router, asks, row.working, row.pendingToolConfirmations),
    marks: autopilotMarks(row),
  };
}

/** What a list says of a Coordinator's autopilot: what the deputy took that the user has not looked at, and that it is on. */
export function autopilotMarks({ autopilot, deputyUnseen }: Pick<CoordinatorRow, 'autopilot' | 'deputyUnseen'>): string[] {
  return [...(deputyUnseen ? [`deputy 定了 ${deputyUnseen} 题`] : []), ...(autopilot ? ['autopilot'] : [])];
}

/** Shared by the summary-based home and Deck's unabridged counts. */
export function homeIndicator(
  router: string | null,
  asks: number,
  working: number,
  pendingToolConfirmations = 0,
): Pick<HomeRowLook, 'icon' | 'wait'> {
  if (pendingToolConfirmations > 0) return { icon: 'waiting_user', wait: { text: '广播模型待确认', tone: 'amber' } };
  const icon: HomeIcon = router ? 'error' : asks > 0 ? 'waiting_user' : working > 0 ? 'working' : 'idle';
  const wait = router
    ? { text: router, tone: 'red' as const }
    : asks > 0
      ? { text: `等你 ${asks}`, tone: 'amber' as const }
      : null;
  return { icon, wait };
}

/** Where a row of 「等你处理」 leads in the work page. */
export type HomeTarget = { kind: 'router' } | { kind: 'flag'; n: number } | { kind: 'question'; n: number };

/** A file to review opens in the viewer. */
export type InboxTarget = HomeTarget | { kind: 'review'; artifact: string };

export interface InboxItem {
  key: string;
  kind: InboxTarget['kind'];
  /** What the files to review all are, for the icon; null for everything else. */
  report: ReportKind | null;
  /** The short ID, none for the Router. */
  id: string | null;
  title: string;
  sub: string;
  /** How long it has waited. */
  ago: string;
  target: InboxTarget;
}

export interface InboxGroup {
  id: string;
  title: string;
  project: string;
  items: InboxItem[];
  /** Waiting beyond the items listed. */
  more: number;
}

/** 「等你处理」: one group per open Coordinator with something waiting, the one with the newest thing on top. */
export function inboxGroups(rows: readonly CoordinatorRow[], now: Date): InboxGroup[] {
  const groups = rows
    .filter((row) => row.state !== 'ended' && row.attention.length > 0)
    .map((row) => ({
      row,
      newest: row.attention.reduce((latest, item) => (item.since > latest ? item.since : latest), ''),
      group: {
        id: row.id,
        title: row.title ?? untitled,
        project: row.project,
        items: row.attention.map((item) => inboxItem(row, item, now)),
        more: Math.max(0, row.attentionCount - row.attention.length),
      },
    }));
  groups.sort((a, b) => (a.newest !== b.newest ? (a.newest > b.newest ? -1 : 1) : newestFirst(a.row, b.row)));
  return groups.map(({ group }) => group);
}

export function inboxItem(row: CoordinatorRow, item: HomeAttention, now: Date): InboxItem {
  if (item.kind === 'router') {
    const notice = routerNotice(row.router);
    return {
      key: 'router',
      kind: 'router',
      report: null,
      id: null,
      title: routerWait(row) ?? 'Coordinator 停下了',
      // The bar's words, which already say what to click.
      sub: notice?.detail ?? '出错了',
      ago: shortSpan(item.since, now),
      target: { kind: 'router' },
    };
  }
  if (item.kind === 'question') {
    const head = groupHead(item);
    return {
      key: `Q${item.n}`,
      kind: 'question',
      report: null,
      id: item.count > 1 ? null : `Q${item.n}`,
      title: `${head.who}${head.question}`,
      sub: item.impact,
      ago: shortSpan(item.since, now),
      target: { kind: 'question', n: item.n },
    };
  }
  if (item.kind === 'review') {
    const first = item.artifacts[0]!;
    const files = bunchOf(item.artifacts);
    const said = first.forUser ? askWords(first) : item.note;
    return {
      key: `E${item.entry}`,
      kind: 'review',
      report: files.kind,
      id: first.id,
      title: reviewTitle(first.title, item.artifacts.length),
      sub: files.kind ? [waitWords(files), said].filter(Boolean).join(' · ') : (said ?? '等你审阅'),
      ago: shortSpan(item.since, now),
      target: { kind: 'review', artifact: first.id },
    };
  }
  return {
    key: `F${item.n}`,
    kind: 'flag',
    report: null,
    id: `F${item.n}`,
    title: item.title,
    sub: `挡着工作 · ${item.impact}`,
    ago: shortSpan(item.since, now),
    target: { kind: 'flag', n: item.n },
  };
}

export function inboxCount(groups: readonly InboxGroup[]): number {
  return groups.reduce((sum, group) => sum + group.items.length + group.more, 0);
}
