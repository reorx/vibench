import { and, asc, eq, gt, inArray, isNull, max } from 'drizzle-orm';
import { routerRowNeedsUser } from './attention.ts';
import { coordinatorRow, type Limits } from './context.ts';
import { isJudging, questionGroup, waitingForUser } from './components/deputy.ts';
import { reviewRequests } from './components/reviews.ts';
import { notCancelled } from './entries.ts';
import { entrySeq } from './entry-id.ts';
import type { CoordinatorsDb, Tx } from './host.ts';
import { crdBatches, crdEntries, crdFlags, crdNotices, crdQuestions, crdReadMarks, type NoticeRow } from './schema.ts';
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

/** Only reminders use reading progress. A page can advance it without a single user action. */
export function userActivity(tx: Tx, coordinatorId: string) {
  const words = tx
    .select({ at: max(crdEntries.at) })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, coordinatorId),
        inArray(crdEntries.kind, ['user.message', 'user.answer']),
        notCancelled(),
      ),
    )
    .get();
  const marks = tx
    .select({ read: max(crdReadMarks.updatedAt), active: max(crdReadMarks.activeAt) })
    .from(crdReadMarks)
    .where(eq(crdReadMarks.coordinatorId, coordinatorId))
    .get();
  const active = marks?.active;
  const acted = active && (!words?.at || active > words.at) ? active : words?.at;
  return { acted, read: marks?.read };
}

/**
 * Whether the notice still holds at now: first the coordinator open (end touches neither a stopped
 * Router nor a blocking Flag), then the notice's own thing; then whether the user muted the Coordinator;
 * then its span. One that is gone (purged, never was) is obsolete.
 */
export function checkNotice(tx: Tx, coordinatorId: string, id: number, now: Date, limits: Limits): NoticeCheck {
  const notice = noticeRow(tx, coordinatorId, id);
  if (!notice || notice.settledAt !== null) return 'obsolete';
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
    case 'question_reminder':
      return (
        (!!tx
          .select({ n: crdQuestions.n })
          .from(crdQuestions)
          .where(and(eq(crdQuestions.coordinatorId, coordinatorId), waitingForUser()))
          .get() ||
          reviewRequests(tx, coordinatorId).length > 0) &&
        isLatest(tx, notice)
      );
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
      const flag =
        n === undefined
          ? undefined
          : tx
              .select({ status: crdFlags.status, blocking: crdFlags.blocking, reported: crdFlags.reportedEntry })
              .from(crdFlags)
              .where(and(eq(crdFlags.coordinatorId, coordinatorId), eq(crdFlags.n, n)))
              .get();
      return flag?.status === 'open' && flag.blocking && flag.reported === null && isLatest(tx, notice);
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
  return !tx
    .select({ id: crdNotices.id })
    .from(crdNotices)
    .where(
      and(
        eq(crdNotices.coordinatorId, notice.coordinatorId),
        eq(crdNotices.event, notice.event),
        notice.event === 'question_reminder' ? undefined : eq(crdNotices.ref, notice.ref),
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
