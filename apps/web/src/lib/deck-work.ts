import type { CoordinatorDetail, CoordinatorSummary, DeckAttentionRow, DeckCoordinatorRow } from './api/types.ts';
import { autopilotMarks, homeAgo, homeIndicator, routerWaitTitle, type HomeTarget } from './coordinator-home.ts';
import {
  answerRange,
  changeable,
  groupCancelled,
  groupWaits,
  questionGroups,
  type QuestionGroup,
} from './coordinator-question.ts';
import type { ThreadEntry } from './coordinator-thread.ts';
import { dayLabel, formatClock } from './format.ts';
import { bunchOf, waitWords } from './report-kinds.ts';
import { askWords, reviewTitle } from './review-words.ts';

export function deckOrigin<T extends string | null | undefined>(state: unknown, fallback: T): string | null | T {
  const origin = (state as { deck?: { projectId?: unknown } } | null)?.deck?.projectId;
  return origin === null || (typeof origin === 'string' && origin.length > 0) ? origin : fallback;
}

/** Worker and task selections replace the focus that brought the reader here, never the history origin. */
export function workSearch(
  search: URLSearchParams,
  state: unknown,
  change: {
    task?: number | null;
    worker?: string | null;
    workerSession?: number | null;
  },
) {
  const next = new URLSearchParams(search);
  for (const key of ['question', 'flag', 'focus', 'reply']) next.delete(key);
  for (const [key, value] of Object.entries(change)) {
    if (value == null) next.delete(key);
    else next.set(key, String(value));
  }
  return [next, { state, replace: true, preventScrollReset: true }] as const;
}

export function otherAttention(rows: readonly CoordinatorSummary[], id: string) {
  return rows.reduce((n, row) => (row.id !== id && row.state === 'open' ? n + row.attentionCount : n), 0);
}

export interface FocusState {
  /** It still waits for the user. */
  waits: boolean;
  /** What became of it, once it no longer does; null while it waits, and for one the page has not read. */
  handled: string | null;
}

/** What the address names, as it stands now. */
export function focusState(target: HomeTarget, detail: CoordinatorDetail): FocusState {
  const ended = detail.summary.state === 'ended';
  if (target.kind === 'router') return routerFocus(detail.router.needsUser, ended);
  if (target.kind === 'flag')
    return flagFocus(
      detail.flags.find((flag) => flag.n === target.n),
      ended,
    );
  return questionFocus(
    questionGroups(detail.questions).find((group) => group.questions.some((question) => question.n === target.n)),
    ended,
  );
}

const WAITS: FocusState = { waits: true, handled: null };
const UNREAD: FocusState = { waits: false, handled: null };
const handled = (words: string): FocusState => ({ waits: false, handled: words });

function routerFocus(needsUser: boolean, ended: boolean): FocusState {
  if (ended) return handled('Coordinator 已经结束了');
  return needsUser ? WAITS : handled('Coordinator 之前停下过，现在不用你处理了');
}

function flagFocus(flag: CoordinatorDetail['flags'][number] | undefined, ended: boolean): FocusState {
  if (!flag) return UNREAD;
  const id = `F${flag.n}`;
  if (flag.status !== 'open') return handled(`${id} 已经关闭了`);
  if (flag.reported) return handled(`${id} 已经报告处理了`);
  if (!flag.blocking) return handled(`${id} 已经不挡着工作了`);
  return ended ? handled(`Coordinator 已经结束了，${id} 不用再处理`) : WAITS;
}

/** A group is answered at once: any of its Questions stands for all of them. */
function questionFocus(group: QuestionGroup | undefined, ended: boolean): FocusState {
  if (!group) return UNREAD;
  const ids = answerRange(group.questions.map((question) => `Q${question.n}`));
  if (groupWaits(group)) return ended ? handled(`Coordinator 已经结束了，${ids} 不用再回答`) : WAITS;
  if (groupCancelled(group)) return handled(`${ids} 已经取消了，不用再回答`);
  const answered = group.questions.filter((question) => question.status === 'answered');
  if (answered.length > 0 && answered.every(changeable)) return handled(`${ids} 已经由 deputy 替你定了`);
  return handled(
    answered.length > 0
      ? `${ids} 已经回答过了`
      : `${ids} 已经提交过了，当时没有回答`,
  );
}

/** Tells one thing that waits from the others, across every Coordinator. */
export function attentionKey(row: DeckAttentionRow): string {
  const own =
    row.kind === 'question'
      ? 'group' + row.askedEntry
      : row.kind === 'review'
        ? 'review' + row.entry
        : attentionItem(row).label;
  return row.coordinatorId + ':' + own;
}

export function attentionItem(row: DeckAttentionRow) {
  switch (row.kind) {
    case 'router':
      return { label: '', title: routerWaitTitle(row.router), icon: 'error', target: { kind: row.kind } } as const;
    case 'flag':
      return { label: 'F' + row.n, title: row.title, icon: 'flag', target: { kind: row.kind, n: row.n } } as const;
    case 'question':
      return {
        label: 'Q' + row.firstN + (row.firstN === row.lastN ? '' : '–Q' + row.lastN),
        title: row.question,
        icon: 'waiting_user',
        target: { kind: row.kind, n: row.n },
      } as const;
    case 'review': {
      const first = row.artifacts[0]!;
      const files = bunchOf(row.artifacts);
      return {
        label: first.id,
        title: reviewTitle(first.title, row.artifacts.length),
        icon: files.kind ?? 'review',
        /** What the files all are, and that they wait: nothing where they differ. */
        report: files.kind,
        waits: files.kind && waitWords(files),
        /** What to check in it, beside whose it is. */
        ask: first.forUser && askWords(first),
        target: { kind: row.kind, artifact: first.id },
      } as const;
    }
  }
}

/** The rows a list keeps where they are after one was ended or opened again from it. */
export interface KeptRows {
  /** The open rows as they stood. */
  order: readonly string[];
  /**
   * The rows this list ended or opened again, by id: the state that made, until what is read says the same;
   * null from there on, when the row is drawn as read and only keeps its place.
   */
  state: Readonly<Record<string, 'open' | 'ended' | null>>;
  /** When the last of them was changed, in milliseconds. */
  at: number;
}

type ListRow = Pick<DeckCoordinatorRow, 'id' | 'state'>;

/** How long the rows stay at least after the last change. */
const KEPT_MS = 3000;

/**
 * The two groups of the list, each row with the state it is drawn in. With `kept`, a row ended here stays
 * among the open ones and none of them moves; one the list did not have then comes first.
 */
export function coordinatorLists<T extends ListRow>(rows: readonly T[], kept: KeptRows | null) {
  if (!kept)
    return { open: rows.filter((row) => row.state === 'open'), ended: rows.filter((row) => row.state === 'ended') };
  const stays = (row: T) => Object.hasOwn(kept.state, row.id);
  const place = new Map(kept.order.map((id, at) => [id, at]));
  const open = rows
    .filter((row) => stays(row) || row.state === 'open')
    .map((row) => {
      const state = stays(row) ? kept.state[row.id] : null;
      return state && state !== row.state ? { ...row, state } : row;
    })
    .sort((a, b) => (place.get(a.id) ?? -1) - (place.get(b.id) ?? -1));
  return { open, ended: rows.filter((row) => !stays(row) && row.state === 'ended') };
}

/**
 * `kept` once `rows` is read: a row it now says the same of is drawn as read from here on, or one opened
 * again on another page would stay ended here. The same object when nothing changed.
 */
export function caughtUp(kept: KeptRows, rows: readonly ListRow[]): KeptRows {
  const read = new Map(rows.map((row) => [row.id, row.state]));
  const done = Object.keys(kept.state).filter(
    (id) => kept.state[id] !== null && (!read.has(id) || read.get(id) === kept.state[id]),
  );
  if (done.length === 0) return kept;
  return { ...kept, state: { ...kept.state, ...Object.fromEntries(done.map((id) => [id, null])) } };
}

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
  return now - kept.at >= KEPT_MS && !inside && !busy && Object.values(kept.state).every((state) => state === null);
}

/** `justEnded`: ended from this list and still in its place there. */
export function coordinatorLine(row: DeckCoordinatorRow, now: Date, justEnded = false) {
  const ended = row.state === 'ended';
  const router = row.routerNeedsUser ? routerWaitTitle(row.router) : null;
  return {
    title: row.title ?? '新的 Coordinator',
    tags: row.issues.map((i) => '#' + i.number).join(' '),
    ago: homeAgo(row.lastActivityAt ?? row.createdAt, now),
    line:
      ended && justEnded
        ? '刚刚结束'
        : ended && row.endedAt
          ? dayLabel(new Date(row.endedAt), now) + ' ' + formatClock(row.endedAt) + ' 结束'
          : row.workingWorkerCount
            ? row.workingWorkerCount + ' 个在工作'
            : '没有在工作的',
    ...(ended
      ? { icon: 'ended', wait: null }
      : homeIndicator(router, row.attentionCount, row.workingWorkerCount, row.pendingToolConfirmations)),
    marks: ended ? [] : autopilotMarks(row),
  };
}

/** Offsets refer to the unmodified UTF-16 message. Previews may stop inside the prefix or separator. */
export function firstMessage(entry: ThreadEntry) {
  const start = entry.deckStart;
  if (entry.kind !== 'user.message' || !start || entry.seq !== start.firstSeq) return null;
  const visible = entry.truncated ? entry.content.text.replace(/…$/, '') : entry.content.text;
  return {
    issues: start.issues,
    prefix: visible.slice(0, start.prefixEnd),
    text: visible.slice(start.userTextStart),
  };
}
