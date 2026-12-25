import { among } from '@vibench/sessions';
import { and, count, eq, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../host.ts';
import {
  crdCoordinators,
  crdNotices,
  crdQuestions,
  crdReadMarks,
  crdWorkers,
  type NoticeRow,
  type QuestionRow,
  type WorkerRow,
} from '../schema.ts';
import { patchQuestion, recordQuestionNotice, renewQuestionNotice } from '../store.ts';
import type { DeputyDecision, QuestionDeputy } from '../types.ts';

// The deputy answers Questions in the user's place while autopilot is on (kb/plans/2026-12-24-autopilot/deputy.md):
// what becomes of a Question it looked at, by rules alone. It only ever takes the recommended option, and a Question
// left to the user stays theirs for ever. The Worker that does the looking is workers/deputy.ts.

/** How sure the deputy must be, from 0 to 100, for a Question to be taken in the user's place. */
export const DEPUTY_LINE = 70;

/** The name of its role, which no config file can use. A role the user described themselves before that is not it. */
export const DEPUTY = 'deputy';

export function isDeputy(worker: Pick<WorkerRow, 'role' | 'roleDescription'>): boolean {
  return worker.role === DEPUTY && worker.roleDescription === null;
}

/** Not isDeputy, as a condition on crd_workers. */
export function notDeputy(): SQL {
  return or(isNull(crdWorkers.role), ne(crdWorkers.role, DEPUTY), isNotNull(crdWorkers.roleDescription))!;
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

export function judgingQuestions(tx: Tx, id: string): QuestionRow[] {
  return tx
    .select()
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), judging()))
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
    .select({ since: crdCoordinators.autopilotSince })
    .from(crdCoordinators)
    .where(eq(crdCoordinators.id, id))
    .get();
  return row?.since ? { state: 'judging', since: at } : null;
}

export interface Judgement {
  n: number;
  why: string;
  /** Not to be taken in the user's place, however sure. */
  leave: boolean;
  sure: number;
}

export interface Verdicts {
  decided: DeputyDecision[];
  left: { n: number; why: string; sure: number }[];
}

/** What the judgements make of the Questions still looked at; the others are not in it. */
export function judge(rows: readonly QuestionRow[], judgements: readonly Judgement[]): Verdicts {
  const verdicts: Verdicts = { decided: [], left: [] };
  const byNumber = new Map(judgements.map((judgement) => [judgement.n, judgement]));
  for (const row of rows) {
    const judgement = byNumber.get(row.n);
    if (!judgement || !isJudging(row)) continue;
    const { n, why, leave, sure } = judgement;
    if (!leave && sure >= DEPUTY_LINE) verdicts.decided.push({ n, option: row.recommend, why, sure });
    else verdicts.left.push({ n, why, sure });
  }
  return verdicts;
}

/** Writes the verdicts on their Questions. entry: the question_decided that tells of them. */
export function applyVerdicts(tx: Tx, id: string, { decided, left }: Verdicts, entry: number, at: string): void {
  for (const { n, option, why, sure } of decided)
    patchQuestion(tx, id, n, {
      status: 'answered',
      answer: { option },
      answeredBy: DEPUTY,
      statusSince: at,
      updatedAt: at,
      deputy: { state: 'decided', why, sure, entry },
    });
  for (const { n, why, sure } of left)
    patchQuestion(tx, id, n, { updatedAt: at, deputy: { state: 'left', why, sure } });
}

/** The deputy came to nothing: these of the Questions it still looks at are the user's, and they are told. */
export function giveUp(tx: Tx, id: string, rows: readonly QuestionRow[], at: string): void {
  const looked = rows.filter(isJudging);
  for (const { n } of looked)
    patchQuestion(tx, id, n, { updatedAt: at, deputy: { state: 'left', why: null, sure: null } });
  tellGroups(tx, id, looked, at);
}

/** Autopilot came on: the open Questions it never had are looked at from now. */
export function startJudging(tx: Tx, id: string, at: string): QuestionRow[] {
  const rows = tx
    .select()
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.status, 'open'), isNull(crdQuestions.deputy)))
    .orderBy(crdQuestions.n)
    .all();
  for (const { n } of rows) patchQuestion(tx, id, n, { updatedAt: at, deputy: { state: 'judging', since: at } });
  // As they are now: giveUp takes only those that say they are looked at.
  return judgingQuestions(tx, id);
}

/** Autopilot is off: no Question is looked at any more, and they wait as those asked without it. */
export function stopJudging(tx: Tx, id: string, at: string): void {
  const looked = judgingQuestions(tx, id);
  for (const { n } of looked) patchQuestion(tx, id, n, { updatedAt: at, deputy: null });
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
