import { visibleToRouter } from '../entries.ts';
import { kept } from '../kept.ts';
import { entryId } from '../entry-id.ts';
import { and, desc, eq, inArray, isNotNull, max, min, notInArray } from 'drizzle-orm';
import { among } from '@vibench/sessions';
import { CoordinatorsError, type Tx } from '../host.ts';
import { refuse } from '../refusal.ts';
import {
  crdQuestions,
  crdRouterSessions,
  crdBatchAttempts,
  crdEntries,
  type QuestionRow,
  type Answer,
} from '../schema.ts';
import type { ChangedAnswer, QuestionAnswer, QuestionAnswerInput } from '../types.ts';
import { type AttemptKey, insertQuestion, patchQuestion } from '../store.ts';
import { firstLook, isJudging, questionGroup, tellGroup, tookIt } from './deputy.ts';
import { allTasks, namesTask } from './tasks.ts';

/** Who each of these entries is from, by its seq. */
export function sendersOf(tx: Tx, id: string, seqs: readonly number[]): Map<number, string> {
  if (!seqs.length) return new Map();
  const rows = tx
    .select({ seq: crdEntries.seq, from: crdEntries.from })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, id), among(crdEntries.seq, seqs)))
    .all();
  return new Map(rows.map(({ seq, from }) => [seq, from]));
}

export function questions(tx: Tx, id: string) {
  return kept(tx, id, 'questions', ['crdQuestions'], () =>
    tx.select().from(crdQuestions).where(eq(crdQuestions.coordinatorId, id)).orderBy(crdQuestions.n).all(),
  );
}
export function openWorkerQuestionIds(tx: Tx, id: string, name: string) {
  return questions(tx, id)
    .filter((q) => q.forWorker === name && (q.status === 'open' || q.status === 'proposed'))
    .map((q) => 'Q' + q.n);
}
export function questionRow(tx: Tx, id: string, n: number) {
  return tx
    .select()
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.n, n)))
    .get();
}
/** Since when each Worker of the Coordinator waits for an answer: its oldest open Question, by name. */
export function waitingSince(tx: Tx, id: string): Map<string | null, string | null> {
  const rows = tx
    .select({ name: crdQuestions.forWorker, at: min(crdQuestions.statusSince) })
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.status, 'open')))
    .groupBy(crdQuestions.forWorker)
    .all();
  return new Map(rows.map(({ name, at }) => [name, at]));
}
/** From an index alone: most rounds of the clocks find none, and the Questions with their options are long to read. */
export function anyOpenQuestion(tx: Tx, id: string): boolean {
  return (
    tx
      .select({ status: crdQuestions.status })
      .from(crdQuestions)
      .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.status, 'open')))
      .limit(1)
      .get() !== undefined
  );
}
/** When a Question of each Worker was last answered or cancelled, by name. */
export function lastSettled(tx: Tx, id: string): Map<string | null, string | null> {
  const rows = tx
    .select({ name: crdQuestions.forWorker, at: max(crdQuestions.statusSince) })
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), notInArray(crdQuestions.status, ['open', 'proposed'])))
    .groupBy(crdQuestions.forWorker)
    .all();
  return new Map(rows.map(({ name, at }) => [name, at]));
}
type DeliveryEvidence = (tx: Tx, sessionId: string, inputId: string) => boolean;
function sourceLinks(tx: Tx, id: string, worker: string | null, delivered: DeliveryEvidence) {
  if (worker === null) return [];
  // An entry may already have a batch even when delivery never obtained a Router input.
  const candidates = tx
    .select({ seq: crdEntries.seq, input: crdBatchAttempts.inputId, session: crdRouterSessions.sessionId })
    .from(crdEntries)
    .innerJoin(
      crdBatchAttempts,
      and(eq(crdBatchAttempts.coordinatorId, crdEntries.coordinatorId), eq(crdBatchAttempts.batch, crdEntries.inBatch)),
    )
    .innerJoin(
      crdRouterSessions,
      and(
        eq(crdRouterSessions.coordinatorId, crdBatchAttempts.coordinatorId),
        eq(crdRouterSessions.n, crdBatchAttempts.routerSession),
      ),
    )
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.kind, 'worker.turn_end'),
        eq(crdEntries.from, worker),
        isNotNull(crdBatchAttempts.inputId),
        visibleToRouter(),
      ),
    )
    .orderBy(desc(crdEntries.seq))
    .all();
  const reply = candidates.find((row) => row.input !== null && delivered(tx, row.session, row.input));
  return reply ? [worker, entryId(reply.seq)] : [worker];
}

type QuestionInput = Pick<QuestionRow, 'question' | 'impact' | 'options' | 'recommend'>;

function validateQuestion(input: QuestionInput): void {
  const names = input.options.map((o) => o.name);
  if (
    !input.question.trim() ||
    !input.impact.trim() ||
    names.length < 2 ||
    names.some((n) => !n.trim()) ||
    new Set(names).size !== names.length ||
    !names.includes(input.recommend)
  )
    refuse({ kind: 'invalid_question' });
}

export function askQuestions(
  tx: Tx,
  id: string,
  inputs: QuestionInput[],
  forWorker: string | null,
  entry: number,
  at: string,
  delivered: DeliveryEvidence,
  batch: number | null = null,
): string[] {
  const from = forWorker === null ? batchLinks(tx, id, batch) : sourceLinks(tx, id, forWorker, delivered);
  const tasks = allTasks(tx, id).map(({ n }) => n);
  const links = ({ question, impact, options }: QuestionInput) => {
    const words = [question, impact, ...options.flatMap((o) => [o.name, o.description ?? ''])].join('\n');
    return [...from, ...tasks.filter((n) => namesTask(words, n)).map((n) => 'T' + n)];
  };
  return createQuestions(tx, id, inputs, forWorker, entry, at, 'open', links);
}
/** What the Workers said in the batch the Router asks from: the Question is taken to be about their work. */
function batchLinks(tx: Tx, id: string, batch: number | null): string[] {
  if (batch === null) return [];
  return tx
    .select({ seq: crdEntries.seq })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.inBatch, batch),
        inArray(crdEntries.kind, ['worker.turn_end', 'worker.message']),
        visibleToRouter(),
      ),
    )
    .orderBy(crdEntries.seq)
    .all()
    .map(({ seq }) => entryId(seq));
}

export function proposeQuestions(
  tx: Tx,
  id: string,
  inputs: QuestionInput[],
  worker: string,
  entry: number,
  at: string,
) {
  return createQuestions(tx, id, inputs, worker, entry, at, 'proposed', () => [worker]);
}

function createQuestions(
  tx: Tx,
  id: string,
  inputs: QuestionInput[],
  forWorker: string | null,
  entry: number,
  at: string,
  status: 'open' | 'proposed',
  links: (input: QuestionInput) => string[],
) {
  for (const input of inputs) validateQuestion(input);
  const last = tx
    .select({ n: max(crdQuestions.n) })
    .from(crdQuestions)
    .where(eq(crdQuestions.coordinatorId, id))
    .get();
  const first = (last?.n ?? 0) + 1;
  const deputy = status === 'open' ? firstLook(tx, id, at) : null;
  const rows = inputs.map(
    (input, index): QuestionRow => ({
      coordinatorId: id,
      n: first + index,
      ...input,
      forWorker,
      askedEntry: entry,
      links: links(input),
      proposedEntry: status === 'proposed' ? entry : null,
      status,
      statusSince: at,
      answer: null,
      answeredBy: null,
      cancelledBy: null,
      cancelReason: null,
      deputy,
      createdAt: at,
      updatedAt: at,
    }),
  );
  for (const row of rows) insertQuestion(tx, row);
  if (status === 'open') tellGroup(tx, id, entry, at);
  return rows.map(({ n }) => `Q${n}`);
}

function proposalLinks(tx: Tx, id: string, worker: string, entry: number, delivered: DeliveryEvidence) {
  const call = tx
    .select({ sessionId: crdEntries.sessionId, turn: crdEntries.turn })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, entry), visibleToRouter()))
    .get();
  if (call?.sessionId && call.turn !== null) {
    const reply = tx
      .select({ seq: crdEntries.seq })
      .from(crdEntries)
      .where(
        and(
          eq(crdEntries.coordinatorId, id),
          eq(crdEntries.kind, 'worker.turn_end'),
          eq(crdEntries.sessionId, call.sessionId),
          eq(crdEntries.turn, call.turn),
          visibleToRouter(),
        ),
      )
      .get();
    if (reply) return [worker, entryId(reply.seq)];
  }
  return sourceLinks(tx, id, worker, delivered);
}

export function releaseQuestions(
  tx: Tx,
  id: string,
  numbers: number[],
  entry: number,
  at: string,
  delivered: DeliveryEvidence,
) {
  if (new Set(numbers).size !== numbers.length) refuse({ kind: 'invalid_release' });
  // All group readers use Question number order, including the first ID of the notification.
  const rows = numbers
    .toSorted((a, b) => a - b)
    .map((n) => {
      const row = questionRow(tx, id, n);
      if (row?.status !== 'proposed' || !row.forWorker || row.proposedEntry === null)
        refuse({ kind: 'invalid_release' });
      return { ...row, forWorker: row.forWorker, proposedEntry: row.proposedEntry };
    });
  if (rows.some((q) => q.forWorker !== rows[0]!.forWorker)) refuse({ kind: 'mixed_workers' });
  const deputy = firstLook(tx, id, at);
  for (const row of rows)
    patchQuestion(tx, id, row.n, {
      status: 'open',
      askedEntry: entry,
      statusSince: at,
      updatedAt: at,
      links: proposalLinks(tx, id, row.forWorker, row.proposedEntry, delivered),
      deputy,
    });
  tellGroup(tx, id, entry, at);
  return rows.map(({ n }) => 'Q' + n);
}

/**
 * Whether the Router asked the user any Question in this attempt (its ask_user's router.call is credited
 * to the attempt when it is made); refused calls asked nothing. The user's call of 2026-12-14: the reply
 * ending such a turn is not told, the Question's notice is. Only this attempt: an earlier one of the batch
 * that asked and failed ended its own turn, its retry is a new turn. Not by the call's turn number, which
 * can lag (coordinator-loop.md「Router 的运行」).
 */
export function askedInAttempt(tx: Tx, key: AttemptKey): boolean {
  return !!tx
    .select({ n: crdQuestions.n })
    .from(crdQuestions)
    .innerJoin(crdEntries, and(eq(crdEntries.coordinatorId, crdQuestions.coordinatorId), eq(crdEntries.seq, crdQuestions.askedEntry)))
    .where(and(eq(crdQuestions.coordinatorId, key.coordinatorId), eq(crdEntries.byBatch, key.batch), eq(crdEntries.byAttempt, key.n)))
    .get();
}

/** by: the Router's cancel_question, or the system's when the user talks with the Worker it was asked for. */
export function cancelQuestion(
  tx: Tx,
  id: string,
  n: number,
  reason: string,
  at: string,
  by: 'router' | 'system' = 'router',
) {
  if (!reason.trim()) refuse({ kind: 'missing_cancel_reason' });
  const row = questionRow(tx, id, n);
  if (row?.status !== 'open' && row?.status !== 'proposed') refuse({ kind: 'question_not_open' });
  patchQuestion(tx, id, n, {
    status: 'cancelled',
    cancelledBy: by,
    cancelReason: reason,
    statusSince: at,
    updatedAt: at,
  });
  // The last one the deputy looked at: the rest of its group waits for the user now.
  if (isJudging(row)) tellGroup(tx, id, row.askedEntry, at);
}

/**
 * The user talks with the Worker in its session (D248): every proposed or open Question asked for it is cancelled by
 * the system, with the reason given. Their short ids, in order; none: nothing was open.
 */
export function cancelWorkerQuestions(tx: Tx, id: string, name: string, reason: string, at: string): string[] {
  const refs = openWorkerQuestionIds(tx, id, name);
  for (const ref of refs) cancelQuestion(tx, id, Number(ref.slice(1)), reason, at, 'system');
  return refs;
}

function acceptedAnswer(row: QuestionRow, input: Answer): Answer {
  const answer: Answer = {};
  if (input.option !== undefined) {
    if (!row.options.some((o) => o.name === input.option))
      throw new CoordinatorsError('invalid_answer', 'Choose an option from this Question');
    answer.option = input.option;
  }
  if (input.text?.trim()) answer.text = input.text;
  if (!answer.option && !answer.text)
    throw new CoordinatorsError('invalid_answer', 'Choose an option or supply non-blank text');
  return answer;
}

interface GroupAnswer {
  links: string[];
  answers: QuestionAnswer[];
  changed: ChangedAnswer[];
}

/**
 * The user's answers to a group. One the deputy had taken is theirs from now on, listed with or without `change`; one it
 * still looks at is only answered when it is listed. The other open ones are skipped, and stay open with `change`.
 * noted: the user wrote something about the whole group, so that an answer without any Question is not empty.
 */
export function saveGroupAnswer(
  tx: Tx,
  id: string,
  group: number,
  inputs: readonly QuestionAnswerInput[],
  by: string,
  at: string,
  { change = false, noted = false }: { change?: boolean; noted?: boolean } = {},
): GroupAnswer {
  const rows = questionGroup(tx, id, group);
  if (!rows.length) throw new CoordinatorsError('question_not_found', 'Question group does not exist');
  const open = rows.filter((row) => row.status === 'open');
  const byNumber = new Map(rows.map((row) => [row.n, row]));
  const seen = new Set<number>();
  const accepted = new Map<number, Answer>();
  for (const item of inputs) {
    const row = byNumber.get(item.n);
    if (!row || seen.has(item.n))
      throw new CoordinatorsError('invalid_answer', 'Choose a different Question from this group for each answer');
    seen.add(item.n);
    if (row.status === 'open' || tookIt(row)) accepted.set(item.n, acceptedAnswer(row, item));
  }
  if (!accepted.size && !open.length) throw new CoordinatorsError('question_not_open', 'Question group is closed');

  const touched = rows.filter((row) => accepted.has(row.n) || (row.status === 'open' && !change && !isJudging(row)));
  if (!touched.length && !noted)
    throw new CoordinatorsError('invalid_answer', 'Answer a Question of this group or write about the group');
  const changed: ChangedAnswer[] = [];
  const answers = touched.map((row): QuestionAnswer => {
    const { n } = row;
    const answer = accepted.get(n);
    const same = tookIt(row) && answer?.option === row.answer?.option;
    if (tookIt(row) && !same) changed.push({ n, from: row.answer!.option! });
    // Only confirmed, it was answered when the deputy took it.
    const settled = same && !answer?.text ? {} : { statusSince: at };
    patchQuestion(tx, id, n, {
      ...settled,
      status: answer ? 'answered' : 'skipped',
      answer: answer ?? null,
      answeredBy: by,
      updatedAt: at,
    });
    return answer ? { n, ...answer } : { n, skipped: true };
  });
  // The last one the deputy looked at: the rest of the group waits for the user now.
  if (rows.some(isJudging)) tellGroup(tx, id, group, at);
  // Words about a group with nothing else to record are about what is open of it.
  return { links: (touched.length ? touched : open).map(({ n }) => `Q${n}`), answers, changed };
}
