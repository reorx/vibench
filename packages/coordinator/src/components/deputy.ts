import { among } from '@vibench/sessions';
import { and, count, eq, isNotNull, isNull, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { BTW, isBtw } from './btw.ts';
import type { Tx } from '../host.ts';
import {
  crdCoordinators,
  crdSettings,
  crdDeputyPreferences,
  crdNotices,
  crdQuestions,
  crdReadMarks,
  crdWorkers,
  type NoticeRow,
  type QuestionRow,
  type WorkerRow,
} from '../schema.ts';
import { patchQuestion, recordQuestionNotice, renewQuestionNotice } from '../store.ts';
import type { Level } from '../autopilot/day.ts';
import type { QuestionDeputy } from '../types.ts';

// One judgement serves every level. Only low requires a minimum confidence.
export const DEPUTY_LINE = 70;

/** The name of its role, which no config file can use. A role the user described themselves before that is not it. */
export const DEPUTY = 'deputy';

export function isDeputy(worker: Pick<WorkerRow, 'role' | 'roleDescription'>): boolean {
  return worker.role === DEPUTY && worker.roleDescription === null;
}

export function isProgramWorker(worker: Pick<WorkerRow, 'role' | 'roleDescription'>) {
  return isDeputy(worker) || isBtw(worker);
}

/** The same condition for SQL callers, preserving older user-defined roles. */
export function notProgramWorker(): SQL {
  return or(
    isNull(crdWorkers.role),
    notInArray(crdWorkers.role, [DEPUTY, BTW]),
    isNotNull(crdWorkers.roleDescription),
  )!;
}

type Judged = Pick<QuestionRow, 'status' | 'deputy'>;

/** The deputy still looks at it. The user's own answer or a cancelling ends that, whatever the column keeps. */
export function isJudging({ status, deputy }: Judged): boolean {
  return status === 'open' && deputy?.state === 'judging';
}

/** It waits for the user, and for nobody else. */
export function waitsForUser(row: Judged): boolean {
  return row.status === 'open' && !isJudging(row);
}

const state = sql`coalesce(json_extract(${crdQuestions.deputy}, '$.state'), '')`;

/** waitsForUser and isJudging as conditions on crd_questions. */
export const waitingForUser = (): SQL => and(eq(crdQuestions.status, 'open'), ne(state, 'judging'))!;
const judging = (): SQL => and(eq(crdQuestions.status, 'open'), eq(state, 'judging'))!;

export function pendingJudgement(row: Judged): boolean {
  return isJudging(row) || row.deputy?.state === 'looking';
}

export function judgingQuestions(tx: Tx, id: string, includeLooks = true): QuestionRow[] {
  return tx
    .select()
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), includeLooks ? or(judging(), eq(state, 'looking')) : judging()))
    .orderBy(crdQuestions.n)
    .all();
}

/** Taken by the deputy and not changed by the user since. */
export function tookIt(row: Pick<QuestionRow, 'status' | 'answeredBy'>): boolean {
  return row.status === 'answered' && row.answeredBy === DEPUTY;
}

/** By Coordinator, how many Questions the deputy took that this user has not looked at since; one with none is not in it. */
export function deputyUnseenOf(tx: Tx, ids: readonly string[], user: string): Map<string, number> {
  const seen = sql`coalesce(${crdReadMarks.deputySeq}, 0)`;
  const rows = tx
    .select({ id: crdQuestions.coordinatorId, unseen: count() })
    .from(crdQuestions)
    .leftJoin(
      crdReadMarks,
      and(eq(crdReadMarks.coordinatorId, crdQuestions.coordinatorId), eq(crdReadMarks.user, user)),
    )
    .where(
      and(
        among(crdQuestions.coordinatorId, ids),
        eq(crdQuestions.answeredBy, DEPUTY),
        sql`json_extract(${crdQuestions.deputy}, '$.entry') > ${seen}`,
      ),
    )
    .groupBy(crdQuestions.coordinatorId)
    .all();
  return new Map(rows.map(({ id, unseen }) => [id, unseen]));
}

/** What a Question starts with when it comes to the user: with autopilot on, the deputy looks first. */
export function firstLook(tx: Tx, id: string, at: string): QuestionDeputy | null {
  const row = tx
    .select({ level: crdCoordinators.autopilotLevel })
    .from(crdCoordinators)
    .where(eq(crdCoordinators.id, id))
    .get();
  if (row && row.level !== 'off') return { state: 'judging', since: at };
  return tx.select({ on: crdSettings.deputyAlways }).from(crdSettings).get()?.on
    ? { state: 'looking', since: at, look: 'always' }
    : null;
}

export function stampInput(tx: Tx, id: string, rows: readonly QuestionRow[], sessionId: string) {
  if (!rows.length) return;
  const version = tx
    .select({ n: sql<number>`max(${crdDeputyPreferences.n})` })
    .from(crdDeputyPreferences)
    .get()?.n;
  for (const { n, deputy, feedback } of rows) {
    if (!deputy || !(version || deputy.look)) continue;
    patchQuestion(tx, id, n, {
      deputy: {
        ...deputy,
        preferences: version ?? undefined,
        ...(deputy.look && { sessionId, ...(feedback?.preferences?.length && { prompted: true }) }),
      },
    });
  }
}

export interface Judgement {
  n: number;
  why: string;
  touches: NonNullable<QuestionDeputy['touches']>;
  sure: number;
  missing?: string;
  again?: number;
}

export function settle(
  level: Level,
  { touches, sure, missing }: Pick<Judgement, 'touches' | 'sure' | 'missing'>,
  again: boolean,
) {
  if (level === 'off' || touches === 'yours') return 'leave';
  if (level === 'low') return touches === 'easy' && sure >= DEPUTY_LINE ? 'take' : 'leave';
  if (touches !== 'live') return 'take';
  if (level !== 'high') return 'leave';
  return !missing ? 'take' : again ? 'leave' : 'return';
}

export function judge(level: Level, rows: readonly QuestionRow[], judgements: ReadonlyMap<number, Judgement>) {
  const decided: (Judgement & { option: string })[] = [];
  const returned: (Judgement & { missing: string })[] = [];
  const left: Judgement[] = [];
  for (const row of rows) {
    const given = judgements.get(row.n);
    if (!given || row.status !== 'open') continue;
    const judgement = { ...given, again: row.deputy?.again, preferences: row.deputy?.preferences };
    switch (settle(level, judgement, !!judgement.again)) {
      case 'take':
        decided.push({ ...judgement, option: row.recommend });
        break;
      case 'return':
        returned.push({ ...judgement, missing: judgement.missing! });
        break;
      case 'leave':
        left.push(judgement);
    }
  }
  return { decided, left, returned };
}

export type Verdicts = ReturnType<typeof judge>;

export function applyVerdicts(
  tx: Tx,
  id: string,
  { decided, left, returned }: Verdicts,
  entry: number,
  at: string,
): void {
  for (const { n, option, ...detail } of decided)
    patchQuestion(tx, id, n, {
      status: 'answered',
      answer: { option },
      answeredBy: DEPUTY,
      statusSince: at,
      updatedAt: at,
      deputy: { state: 'decided', ...detail, entry },
    });
  for (const { n, ...detail } of left)
    patchQuestion(tx, id, n, { updatedAt: at, deputy: { state: 'left', ...detail } });
  for (const { n, ...detail } of returned)
    patchQuestion(tx, id, n, {
      status: 'cancelled',
      cancelledBy: DEPUTY,
      cancelReason: detail.missing,
      statusSince: at,
      updatedAt: at,
      deputy: { state: 'returned', ...detail },
    });
}

/** The deputy came to nothing: these of the Questions it still looks at are the user's, and they are told. */
export function giveUp(tx: Tx, id: string, rows: readonly QuestionRow[], at: string): void {
  for (const { n, deputy } of rows) {
    if (deputy?.state === 'looking')
      patchQuestion(tx, id, n, {
        updatedAt: at,
        deputy: {
          state: 'left',
          why: null,
          sure: null,
          look: deputy.look,
          again: deputy.again,
          preferences: deputy.preferences,
          sessionId: deputy.sessionId,
        },
      });
  }
  const looked = rows.filter(isJudging);
  for (const { n, deputy } of looked)
    patchQuestion(tx, id, n, { updatedAt: at, deputy: { state: 'left', why: null, sure: null, again: deputy?.again } });
  tellGroups(tx, id, looked, at);
}

/** Only previously unjudged Questions need another input. Never resend in-flight ones. */
export function startJudging(tx: Tx, id: string, at: string, level: Level) {
  const waiting: QuestionRow[] = [];
  const reuse: QuestionRow[] = [];
  const known = new Map<number, Judgement>();
  const rows = tx
    .select()
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), waitingForUser()))
    .orderBy(crdQuestions.n)
    .all();
  for (const row of rows) {
    const { n, deputy: d } = row;
    if (d?.state === 'left' && d.touches && d.why && d.sure !== null) {
      const judgement = { n, touches: d.touches, why: d.why, sure: d.sure, missing: d.missing };
      if (settle(level, judgement, !!d.again) !== 'leave') {
        known.set(n, judgement);
        reuse.push(row);
      }
      continue;
    }
    if (d?.state === 'looking') {
      patchQuestion(tx, id, n, { updatedAt: at, deputy: { ...d, state: 'judging' } });
      continue;
    }
    const deputy: QuestionDeputy = { state: 'judging', since: at, again: d?.again };
    patchQuestion(tx, id, n, { updatedAt: at, deputy });
    waiting.push({ ...row, deputy });
  }
  // When no new judgement is needed the group can still have fewer unanswered Questions.
  const settling = new Set(reuse.map((row) => row.askedEntry));
  tellGroups(
    tx,
    id,
    rows.filter((row) => !settling.has(row.askedEntry)),
    at,
  );
  return { waiting, reuse, known };
}

export function stopJudging(tx: Tx, id: string, at: string): void {
  const looked = judgingQuestions(tx, id, false);
  for (const { n, deputy } of looked)
    patchQuestion(tx, id, n, {
      updatedAt: at,
      deputy:
        deputy?.state === 'judging' && deputy.look
          ? { ...deputy, state: 'looking' }
          : deputy?.again
            ? { state: 'left', why: null, sure: null, again: deputy.again }
            : null,
    });
  tellGroups(tx, id, looked, at);
}

export function questionGroup(tx: Tx, id: string, group: number): QuestionRow[] {
  return tx
    .select()
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.askedEntry, group)))
    .orderBy(crdQuestions.n)
    .all();
}

/**
 * Tells the user of a group, once: of the Questions that wait for them, when the deputy looks at none of it any
 * more. At this moment and not when they were asked, or a look of minutes would make an old notice of it. One of
 * before autopilot came on that is still to be sent becomes this one.
 */
export function tellGroup(tx: Tx, id: string, group: number, at: string): void {
  const rows = questionGroup(tx, id, group);
  const waiting = rows.filter(waitsForUser);
  if (!waiting.length || rows.some(isJudging)) return;
  const notice = groupNotice(tx, id, group);
  if (!notice) recordQuestionNotice(tx, waiting, at);
  else if (notice.settledAt === null) renewQuestionNotice(tx, notice, waiting, at);
}

export function tellGroups(tx: Tx, id: string, rows: readonly Pick<QuestionRow, 'askedEntry'>[], at: string): void {
  for (const group of new Set(rows.map(({ askedEntry }) => askedEntry))) tellGroup(tx, id, group, at);
}

/** By the group and not by the notice's ref: its first Question can be another once the deputy took the first. */
function groupNotice(tx: Tx, id: string, group: number): NoticeRow | undefined {
  return tx
    .select()
    .from(crdNotices)
    .where(
      and(
        eq(crdNotices.coordinatorId, id),
        eq(crdNotices.event, 'question'),
        sql`json_extract(${crdNotices.payload}, '$.askedEntry') = ${group}`,
      ),
    )
    .get();
}

/** With fewer answers than this the share of them says little, and the rate below is written instead. */
const ENOUGH_ANSWERS = 50;
const USUAL_RATE = 75;

/** How often, in percent, the user took the recommended option of the Questions they answered on this host. */
export function recommendedRate(tx: Tx, user: string): number {
  const taken = sql<number>`count(*) filter (where json_extract(${crdQuestions.answer}, '$.option') = ${crdQuestions.recommend})`;
  const row = tx
    .select({ all: count(), taken })
    .from(crdQuestions)
    .where(and(eq(crdQuestions.status, 'answered'), eq(crdQuestions.answeredBy, user)))
    .get()!;
  return row.all < ENOUGH_ANSWERS ? USUAL_RATE : Math.round((100 * row.taken) / row.all);
}
