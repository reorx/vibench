import { eq, max, sql } from 'drizzle-orm';
import { hoursFromDay } from '../autopilot/day.ts';
import { commonKind } from '../components/artifacts.ts';
import { firstOfGroup } from '../components/questions.ts';
import type { Ctx, Limits } from '../context.ts';
import { entryId } from '../entry-id.ts';
import type { Tx } from '../host.ts';
import { lastActivity, lastRequest, waitingThings } from '../notices.ts';
import { crdNotices } from '../schema.ts';
import { recordNotice } from '../store.ts';
import { DEFAULT_WORK_HOURS, inWorkHours } from './work-hours.ts';

type Waiting = NonNullable<ReturnType<typeof waitingThings>>;

export function questionNextAt(
  base: string,
  k: number,
  limits: Pick<Limits, 'questionRemindMs' | 'backoffCapMs'>,
): string {
  return new Date(Date.parse(base) + Math.min(limits.questionRemindMs * 2 ** k, limits.backoffCapMs)).toISOString();
}

// Only new requests reset the backoff. Any input, read progress or reopening moves the base.
export function questionClock(ctx: Ctx, tx: Tx, now: string): void {
  const waiting = waitingThings(tx, new Date(now));
  if (
    !waiting ||
    !inWorkHours(Date.parse(now), ctx.day ? hoursFromDay(ctx.day) : DEFAULT_WORK_HOURS, ctx.host.timeZone())
  )
    return;
  const oldest = oldestWaiting(waiting);
  const asked = lastRequest(tx, waiting.ids) ?? oldest.since;
  const reminders = tx
    .select({
      k: sql<number>`count(*) filter (where ${crdNotices.createdAt} > ${asked})`,
      last: max(crdNotices.createdAt),
      occurrence: max(crdNotices.occurrence),
    })
    .from(crdNotices)
    .where(eq(crdNotices.event, 'question_reminder'))
    .get()!;
  const base = [asked, reminders.last ?? '', lastActivity(tx)].sort().at(-1)!;
  if (now < questionNextAt(base, reminders.k, ctx.limits)) return;

  const files = waiting.reviews.flatMap((request) => request.artifacts);
  const { coordinatorId, since, ...words } = oldest;
  recordNotice(tx, {
    coordinatorId,
    event: 'question_reminder',
    ref: words.file ? entryId(words.askedEntry) : 'Q' + firstOfGroup(tx, coordinatorId, words.askedEntry),
    occurrence: (reminders.occurrence ?? 0) + 1,
    payload: {
      ...words,
      ...distribution(waiting),
      count: waiting.questions.length,
      files: files.length,
      filesKind: commonKind(files),
      waitedMs: Date.parse(now) - Date.parse(since),
    },
    at: now,
  });
}

function oldestWaiting({ questions, reviews }: Waiting) {
  const q = questions[0];
  const review = reviews[0];
  if (
    review &&
    (!q ||
      review.at < q.since ||
      (review.at === q.since && review.coordinatorId === q.coordinatorId && review.entry < q.askedEntry))
  ) {
    const file = review.artifacts[0]!;
    return {
      coordinatorId: review.coordinatorId,
      since: review.at,
      question: file.title,
      forWorker: file.worker,
      askedEntry: review.entry,
      file: true as const,
    };
  }
  return { ...q!, file: undefined };
}

function distribution({ questions, reviews }: Waiting) {
  const totals = new Map<string, { things: number; latest: string }>();
  function add(id: string, n: number, at: string) {
    const total = totals.get(id) ?? { things: 0, latest: at };
    total.things += n;
    if (at > total.latest) total.latest = at;
    totals.set(id, total);
  }
  for (const q of questions) add(q.coordinatorId, 1, q.since);
  for (const r of reviews) add(r.coordinatorId, r.artifacts.length, r.at);
  if (totals.size === 1) return {};
  const top = [...totals]
    .sort(([, a], [, b]) => b.things - a.things || b.latest.localeCompare(a.latest))
    .slice(0, 2)
    .map(([coordinatorId, { things }]) => ({ coordinatorId, things }));
  return { across: { coordinators: totals.size, top } };
}
