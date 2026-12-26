import { and, eq, inArray, max, sql } from 'drizzle-orm';
import type { Ctx, Limits } from '../context.ts';
import { coordinatorRow } from '../context.ts';
import { userActivity } from '../notices.ts';
import type { Tx } from '../host.ts';
import { anyOpenQuestion, questions } from '../components/questions.ts';
import { commonKind } from '../components/artifacts.ts';
import { reviewRequests } from '../components/reviews.ts';
import { entryId } from '../entry-id.ts';
import { waitsForUser } from '../components/deputy.ts';
import { crdNotices, crdQuestions } from '../schema.ts';
import { recordNotice } from '../store.ts';

// kb/plans/2026-12-18-idle-reminder.md (D305): one reminder clock per Coordinator, for the Questions and the
// files waiting for the user together (artifact-review.md, PRD point 3). Each new group or request
// resets the backoff. Reading or speaking only moves the base. Record at most one reminder at now,
// even after a long stop. Nothing goes in the Thread and nobody wakes the Router.
export function questionNextAt(
  base: string,
  k: number,
  reopenedAt: string | null,
  limits: Pick<Limits, 'questionRemindMs' | 'backoffCapMs'>,
): string {
  const doubled = Date.parse(base) + Math.min(limits.questionRemindMs * 2 ** k, limits.backoffCapMs);
  const reopened = reopenedAt === null ? -Infinity : Date.parse(reopenedAt) + limits.questionRemindMs;
  return new Date(Math.max(doubled, reopened)).toISOString();
}

function reminderBase(tx: Tx, coordinatorId: string, asked: string, last: string | null): string {
  const { acted, read } = userActivity(tx, coordinatorId);
  return [last, acted, read].reduce<string>((latest, at) => (at && at > latest ? at : latest), asked);
}

export function questionClock(ctx: Ctx, tx: Tx, coordinatorId: string, now: string): void {
  const requests = reviewRequests(tx, coordinatorId);
  if (!requests.length && !anyOpenQuestion(tx, coordinatorId)) return;
  const rows = questions(tx, coordinatorId);
  const open = rows.filter(waitsForUser);
  const oldest = oldestWaiting(rows, open, requests);
  // The deputy still looks at every open one.
  if (!oldest) return;

  // A proposal can be older than every open group. Only a new notice resets the clock.
  const asked =
    tx
      .select({ at: max(crdNotices.createdAt) })
      .from(crdNotices)
      .where(
        and(
          eq(crdNotices.coordinatorId, coordinatorId),
          inArray(crdNotices.event, ['question', 'review']),
          eq(crdNotices.occurrence, 1),
        ),
      )
      .get()?.at ?? oldest.since;
  // Only the backoff count resets. Keep numbering across groups, ignoring legacy question repeats.
  const reminders = tx
    .select({
      k: sql<number>`count(*) filter (where ${crdNotices.createdAt} > ${asked})`,
      last: max(crdNotices.createdAt),
      occurrence: max(crdNotices.occurrence),
    })
    .from(crdNotices)
    .where(and(eq(crdNotices.coordinatorId, coordinatorId), eq(crdNotices.event, 'question_reminder')))
    .get()!;
  const base = reminderBase(tx, coordinatorId, asked, reminders.last);
  const reopenedAt = coordinatorRow(tx, coordinatorId)?.reopenedAt ?? null;
  if (Date.parse(now) < Date.parse(questionNextAt(base, reminders.k, reopenedAt, ctx.limits))) return;

  const files = requests.flatMap((request) => request.artifacts);
  recordNotice(tx, {
    coordinatorId,
    event: 'question_reminder',
    ref: oldest.ref,
    occurrence: (reminders.occurrence ?? 0) + 1,
    payload: {
      ...oldest.words,
      count: open.length,
      files: files.length,
      filesKind: commonKind(files),
      waitedMs: Date.parse(now) - Date.parse(oldest.since),
    },
    at: now,
  });
}

type Rows = ReturnType<typeof questions>;

/** What has waited longest, a Question or a file, by the entry that asked. */
function oldestWaiting(rows: Rows, open: Rows, requests: ReturnType<typeof reviewRequests>) {
  const question = open.toSorted((a, b) => a.askedEntry - b.askedEntry)[0];
  const request = requests[0];
  if (request && (!question || request.entry < question.askedEntry)) {
    const file = request.artifacts[0]!;
    return {
      ref: entryId(request.entry),
      since: request.at,
      words: { question: file.title, forWorker: file.worker, askedEntry: request.entry, file: true as const },
    };
  }
  if (!question) return undefined;
  const { askedEntry, statusSince, forWorker } = question;
  // Questions are ordered by number. A cancellation can leave a group's second Question as its first open one.
  const group = rows.find((q) => q.askedEntry === askedEntry)!;
  return {
    ref: 'Q' + group.n,
    since: statusSince,
    words: { question: question.question, forWorker, askedEntry },
  };
}
