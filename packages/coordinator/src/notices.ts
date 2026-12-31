import { waitingFlag } from './components/flags.ts';
import { among } from '@vibench/sessions';
import { and, asc, desc, eq, gt, inArray, isNull, max, sql } from 'drizzle-orm';
import { routerRowNeedsUser } from './attention.ts';
import { coordinatorRow, type Limits } from './context.ts';
import { isJudging, questionGroup } from './components/deputy.ts';
import { waitingQuestionsOf } from './components/questions.ts';
import { reviewRequests, reviewRequestsOf } from './components/reviews.ts';
import { notCancelled } from './entries.ts';
import { entrySeq } from './entry-id.ts';
import type { CoordinatorsDb, Tx } from './host.ts';
import {
  crdBatches,
  crdCoordinators,
  crdEntries,
  crdNotices,
  crdQuestions,
  crdReadMarks,
  type NoticeRow,
} from './schema.ts';
import { purgeNotices, settleNotice } from './store.ts';
import type { NoticeMute, NoticeSettlement, ReplyNoticePayload } from './types.ts';

// The notices of crd_notices as the host delivers them (kb/plans/coordinator/http-and-push.md「通知」, 11b):
// which are still to be settled, whether one still holds, settling, purging. The package records them
// in the transaction that made them true and never sends; the host takes them from onChange and tick.

/** How long a notice is worth sending after it was recorded: a reply an hour, the others a day. */
const SPAN = { reply: 60 * 60_000, other: 24 * 60 * 60_000 } as const;

/** Told only to a user who is not there: what they are asked, and a reply. */
const PRESENCE = new Set<NoticeRow['event']>(['question', 'review', 'reply']);

/**
 * hold: not yet, unless a send of it started; judging: not at all for now, what it says is still to change;
 * muted: the user does not want to be told of this Coordinator now, and is not told later either.
 */
export type NoticeCheck = 'live' | 'hold' | 'judging' | 'seen' | 'obsolete' | 'expired' | 'muted';

/** Whether the notices of a Coordinator with this mute are kept from the user now. */
export function isNoticeMuted(mute: Pick<NoticeMute, 'until'> | null, now: Date): boolean {
  return mute !== null && (mute.until === null || Date.parse(mute.until) > now.getTime());
}

/** The notices not settled yet, oldest first (the old rows recorded before 11b among them). */
export function openNotices(db: CoordinatorsDb): NoticeRow[] {
  return db
    .select()
    .from(crdNotices)
    .where(isNull(crdNotices.settledAt))
    .orderBy(asc(crdNotices.createdAt), asc(crdNotices.coordinatorId), asc(crdNotices.id))
    .all();
}

function noticeRow(tx: Tx, coordinatorId: string, id: number): NoticeRow | undefined {
  return tx
    .select()
    .from(crdNotices)
    .where(and(eq(crdNotices.coordinatorId, coordinatorId), eq(crdNotices.id, id)))
    .get();
}

/** Per Coordinator: a max over all of them reads the whole crd_entries, every few seconds while something waits. */
function lastWords(tx: Tx, coordinatorId?: string) {
  const lastOf = (kind: 'user.message' | 'user.answer') =>
    tx
      .select({ at: crdEntries.at })
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, crdCoordinators.id), eq(crdEntries.kind, kind), notCancelled()))
      .orderBy(desc(crdEntries.seq))
      .limit(1);
  const last = tx
    .select({
      message: sql<string | null>`max(${lastOf('user.message')})`,
      answer: sql<string | null>`max(${lastOf('user.answer')})`,
    })
    .from(crdCoordinators)
    .where(coordinatorId === undefined ? undefined : eq(crdCoordinators.id, coordinatorId))
    .get();
  return later(last?.message, last?.answer);
}

const later = (a: string | null | undefined, b: string | null | undefined) => (a && (!b || a > b) ? a : b);

/** Only reminders use reading progress. A page can advance it without a single user action. */
export function userActivity(tx: Tx, coordinatorId?: string) {
  const marks = tx
    .select({ read: max(crdReadMarks.updatedAt), active: max(crdReadMarks.activeAt) })
    .from(crdReadMarks)
    .where(coordinatorId === undefined ? undefined : eq(crdReadMarks.coordinatorId, coordinatorId))
    .get();
  return { acted: later(marks?.active, lastWords(tx, coordinatorId)), read: marks?.read };
}

export function lastActivity(tx: Tx) {
  const { acted, read } = userActivity(tx);
  const reopened = tx
    .select({ at: max(crdCoordinators.reopenedAt) })
    .from(crdCoordinators)
    .get()?.at;
  return [acted, read, reopened].reduce<string>((last, at) => (at && at > last ? at : last), '');
}

export function lastRequest(tx: Tx, ids: readonly string[]) {
  const n = crdNotices;
  return tx
    .select({ at: max(n.createdAt) })
    .from(n)
    .where(and(among(n.coordinatorId, ids), inArray(n.event, ['question', 'review']), eq(n.occurrence, 1)))
    .get()?.at;
}

export function waitingThings(tx: Tx, now: Date) {
  const c = crdCoordinators;
  const ids = tx
    .select({ id: c.id, mute: c.noticeMute })
    .from(c)
    .where(eq(c.status, 'open'))
    .all()
    .filter(({ mute }) => !isNoticeMuted(mute, now))
    .map(({ id }) => id);
  const questions = waitingQuestionsOf(tx, ids);
  const reviews = reviewRequestsOf(tx, ids, true).sort((a, b) => a.at.localeCompare(b.at));
  return questions.length || reviews.length ? { ids, questions, reviews } : null;
}

/**
 * Whether the notice still holds at now: first the coordinator open (end touches neither a stopped
 * Router nor a blocking Flag), then the notice's own thing; then whether the user muted the Coordinator;
 * then its span. One that is gone (purged, never was) is obsolete.
 */
export function checkNotice(tx: Tx, coordinatorId: string, id: number, now: Date, limits: Limits): NoticeCheck {
  const notice = noticeRow(tx, coordinatorId, id);
  if (!notice || notice.settledAt !== null) return 'obsolete';
  if (notice.event === 'question_reminder') {
    if (!isLatest(tx, notice) || !waitingThings(tx, now)) return 'obsolete';
    return now.getTime() - Date.parse(notice.createdAt) > SPAN.other ? 'expired' : 'live';
  }
  const coordinator = coordinatorRow(tx, coordinatorId);
  if (coordinator?.status !== 'open' || !holds(tx, notice)) return 'obsolete';
  if (isNoticeMuted(coordinator.noticeMute, now)) return 'muted';
  // Autopilot came on after it was asked: once the deputy is through with the group, this tells of what it left.
  if (notice.event === 'question' && groupJudged(tx, notice)) return 'judging';
  const span = notice.event === 'reply' ? SPAN.reply : SPAN.other;
  const t = Date.parse(notice.createdAt);
  const age = now.getTime() - t;
  if (age > span) return 'expired';
  if (!PRESENCE.has(notice.event)) return 'live';

  const { acted } = userActivity(tx, coordinatorId);
  if (acted && acted > notice.createdAt) return 'seen';
  if (age < limits.noticeGraceMs) return 'hold';
  if (!acted || Date.parse(acted) < t - limits.noticePresenceMs) return 'live';
  return age < limits.noticeConfirmMs ? 'hold' : 'live';
}

/** The deputy still looks at a Question of the notice's group. */
function groupJudged(tx: Tx, { coordinatorId, ref }: NoticeRow): boolean {
  const first = questionOf(tx, coordinatorId, ref);
  return first !== undefined && questionGroup(tx, coordinatorId, first.askedEntry).some(isJudging);
}

function holds(tx: Tx, notice: NoticeRow): boolean {
  const { coordinatorId, ref } = notice;
  switch (notice.event) {
    // A file of it still waits by this request: not dealt with, nor asked for again since.
    case 'review':
      return reviewRequests(tx, coordinatorId).some((request) => 'E:' + request.entry === ref);
    case 'question': {
      const first = questionOf(tx, coordinatorId, ref);
      if (!first) return false;
      const open = tx
        .select({ n: crdQuestions.n })
        .from(crdQuestions)
        .where(
          and(
            eq(crdQuestions.coordinatorId, coordinatorId),
            eq(crdQuestions.askedEntry, first.askedEntry),
            eq(crdQuestions.status, 'open'),
          ),
        )
        .get();
      return open !== undefined && isLatest(tx, notice);
    }
    case 'flag': {
      const n = shortNumber(ref, 'F');
      return n !== undefined && !!waitingFlag(tx, coordinatorId, n) && isLatest(tx, notice);
    }
    case 'router_stopped': {
      const coordinator = coordinatorRow(tx, coordinatorId);
      const entry = coordinator?.routerReason?.entry;
      return routerRowNeedsUser(coordinator) && entry !== undefined && 'E:' + entry === ref;
    }
    case 'reply': {
      if ((notice.payload as ReplyNoticePayload).why !== 'settled') return true;
      // Settled: no more once a batch follows the reply's (things moved again).
      const seq = entrySeq(ref);
      if (seq === undefined) return false;
      const reply = tx
        .select({ byBatch: crdEntries.byBatch })
        .from(crdEntries)
        .where(and(eq(crdEntries.coordinatorId, coordinatorId), eq(crdEntries.seq, seq)))
        .get();
      if (!reply) return false;
      if (reply.byBatch === null) return true;
      const latest = tx
        .select({ n: max(crdBatches.n) })
        .from(crdBatches)
        .where(eq(crdBatches.coordinatorId, coordinatorId))
        .get()?.n;
      return latest === null || latest === undefined || latest <= reply.byBatch;
    }
    default:
      return false;
  }
}

/** No later notice of the same thing: reminders share one sequence even when their ref changes. */
function isLatest(tx: Tx, notice: NoticeRow): boolean {
  if (notice.event === 'question_reminder') {
    // Before host-wide numbering two Coordinators could both have a pending #7.
    const n = crdNotices;
    const latest = tx
      .select({ owner: n.coordinatorId, id: n.id })
      .from(n)
      .where(eq(n.event, notice.event))
      .orderBy(desc(n.createdAt), desc(n.occurrence), desc(n.coordinatorId), desc(n.id))
      .limit(1)
      .get();
    return latest?.owner === notice.coordinatorId && latest.id === notice.id;
  }
  return !tx
    .select({ id: crdNotices.id })
    .from(crdNotices)
    .where(
      and(
        eq(crdNotices.coordinatorId, notice.coordinatorId),
        eq(crdNotices.event, notice.event),
        eq(crdNotices.ref, notice.ref),
        gt(crdNotices.occurrence, notice.occurrence),
      ),
    )
    .get();
}

function questionOf(tx: Tx, coordinatorId: string, ref: string) {
  const n = shortNumber(ref, 'Q');
  if (n === undefined) return undefined;
  return tx
    .select({ askedEntry: crdQuestions.askedEntry })
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, coordinatorId), eq(crdQuestions.n, n)))
    .get();
}

function shortNumber(ref: string, prefix: 'Q' | 'F'): number | undefined {
  const match = new RegExp(`^${prefix}([1-9]\\d*)$`).exec(ref);
  return match ? Number(match[1]) : undefined;
}

export function settle(db: CoordinatorsDb, coordinatorId: string, id: number, as: NoticeSettlement, at: Date): boolean {
  return db.transaction((tx) => settleNotice(tx, coordinatorId, id, as, at.toISOString()));
}

export type PurgedNotice = { coordinatorId: string; id: number };

/**
 * Deletes the notices settled before the cutoff (a Coordinator's latest stays); returns which. `also` runs
 * in the same transaction with them, for the host to delete what it keeps by them: both go, or neither.
 */
export function purge(db: CoordinatorsDb, cutoff: Date, also?: (tx: Tx, gone: PurgedNotice[]) => void): PurgedNotice[] {
  return db.transaction((tx) => {
    const gone = purgeNotices(tx, cutoff.toISOString());
    if (gone.length) also?.(tx, gone);
    return gone;
  });
}
