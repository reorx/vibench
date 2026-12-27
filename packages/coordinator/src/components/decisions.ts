import { entryId, entrySeq } from '../entry-id.ts';
import { and, asc, desc, eq, inArray, max, or, sql } from 'drizzle-orm';
import type { Tx } from '../host.ts';
import { kept } from '../kept.ts';
import { crdDecisions, crdEntries, type DecisionRow } from '../schema.ts';
import { questionRow } from './questions.ts';
import { resolveArtifact } from './artifacts.ts';
import { insertDecision, updateCoordinator } from '../store.ts';
import { visibleToRouter } from '../entries.ts';

// The Decisions (kb/docs/coordinator/foundation/ component): what the user chose and why, numbered D1,
// D2… per coordinator. The first version records each as the user's.

export const decisionId = (n: number) => `D${n}`;

export interface NewDecision {
  chose: string;
  why: string;
  links: string[];
  /** The seq of the call that records it. */
  entry: number;
  at: string;
}

export function recordDecision(tx: Tx, coordinatorId: string, decision: NewDecision): DecisionRow {
  const last = tx
    .select({ n: max(crdDecisions.n) })
    .from(crdDecisions)
    .where(eq(crdDecisions.coordinatorId, coordinatorId))
    .get();
  const row: DecisionRow = {
    coordinatorId,
    n: (last?.n ?? 0) + 1,
    chose: decision.chose,
    why: decision.why,
    by: 'user',
    links: decision.links,
    createdEntry: decision.entry,
    createdAt: decision.at,
  };
  insertDecision(tx, row);
  updateCoordinator(tx, coordinatorId, { updatedAt: decision.at });
  return row;
}

/** All of them, oldest first. */
export function allDecisions(tx: Tx, coordinatorId: string): DecisionRow[] {
  return kept(tx, coordinatorId, 'decisions', ['crdDecisions'], () => readDecisions(tx, coordinatorId));
}
function readDecisions(tx: Tx, coordinatorId: string): DecisionRow[] {
  return tx
    .select()
    .from(crdDecisions)
    .where(eq(crdDecisions.coordinatorId, coordinatorId))
    .orderBy(asc(crdDecisions.n))
    .all();
}

/** The latest few, oldest first. */
export function recentDecisions(tx: Tx, coordinatorId: string, count: number): DecisionRow[] {
  return tx
    .select()
    .from(crdDecisions)
    .where(eq(crdDecisions.coordinatorId, coordinatorId))
    .orderBy(desc(crdDecisions.n))
    .limit(count)
    .all()
    .reverse();
}

export function decisionRow(tx: Tx, coordinatorId: string, n: number): DecisionRow | undefined {
  return tx
    .select()
    .from(crdDecisions)
    .where(and(eq(crdDecisions.coordinatorId, coordinatorId), eq(crdDecisions.n, n)))
    .get();
}

/**
 * The links that name a Question answer: a Question, or an entry the user answered Questions in. Call it
 * after missingIds, so every entry named here exists and is visible to the Router.
 */
export function answerLinks(tx: Tx, coordinatorId: string, ids: string[]): string[] {
  const seqs = ids.flatMap((id) => entrySeq(id) ?? []);
  const answers = new Set(
    seqs.length
      ? tx
          .select({ seq: crdEntries.seq })
          .from(crdEntries)
          .where(
            and(
              eq(crdEntries.coordinatorId, coordinatorId),
              inArray(crdEntries.seq, seqs),
              or(
                eq(crdEntries.kind, 'user.answer'),
                and(
                  eq(crdEntries.kind, 'system.event'),
                  sql`json_extract(${crdEntries.content}, '$.event') = 'question_decided'`,
                ),
              ),
            ),
          )
          .all()
          .map((row) => entryId(row.seq))
      : [],
  );
  return ids.filter((id) => id.startsWith('Q') || answers.has(id));
}

/**
 * Whether the links name something no Question keeps: an existing Decision, the user's chat message, or an
 * answer entry with a group note. What the user wrote as the answer to one Question stays with that Question.
 */
export function linksOwnWords(tx: Tx, coordinatorId: string, ids: string[]): boolean {
  if (ids.some((id) => id.startsWith('D'))) return true;
  const seqs = ids.flatMap((id) => entrySeq(id) ?? []);
  if (!seqs.length) return false;
  return tx
    .select({ kind: crdEntries.kind, content: crdEntries.content })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, coordinatorId),
        inArray(crdEntries.seq, seqs),
        inArray(crdEntries.kind, ['user.message', 'user.answer']),
        visibleToRouter(),
      ),
    )
    .all()
    .some(({ kind, content: { note } }) => kind === 'user.message' || (typeof note === 'string' && note !== ''));
}

/**
 * The ids (E:129, D12, Q4, A3) among these that name nothing of this coordinator. An entry hidden from the
 * Router (entries.ts) is none.
 */
export function missingIds(tx: Tx, coordinatorId: string, ids: string[]): string[] {
  const seqs = ids.flatMap((id) => entrySeq(id) ?? []);
  const ns = ids.filter((id) => id.startsWith('D')).map((id) => Number(id.slice(1)));
  const entries = new Set(
    seqs.length
      ? tx
          .select({ seq: crdEntries.seq })
          .from(crdEntries)
          .where(and(eq(crdEntries.coordinatorId, coordinatorId), inArray(crdEntries.seq, seqs), visibleToRouter()))
          .all()
          .map((row) => entryId(row.seq))
      : [],
  );
  const decisions = new Set(
    ns.length
      ? tx
          .select({ n: crdDecisions.n })
          .from(crdDecisions)
          .where(and(eq(crdDecisions.coordinatorId, coordinatorId), inArray(crdDecisions.n, ns)))
          .all()
          .map((row) => decisionId(row.n))
      : [],
  );
  return ids.filter(
    (id) =>
      !entries.has(id) &&
      !decisions.has(id) &&
      !(id.startsWith('Q') && questionRow(tx, coordinatorId, Number(id.slice(1)))) &&
      !resolveArtifact(tx, coordinatorId, id),
  );
}
