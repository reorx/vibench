import { matchedSeq } from '../entries.ts';
import { displayArtifact } from '../components/artifacts.ts';
import { entryId, isEntryId } from '../entry-id.ts';
import { batchEntryText, composeRouterRecord, composeRouterStatus } from '@vibench/prompts';
import { and, eq } from 'drizzle-orm';
import { decisionId, missingIds } from '../components/decisions.ts';
import type { Tx } from '../host.ts';
import type { StatusView } from '../components/status.ts';
import { crdBatches, crdEntries, type CoordinatorRow, type DecisionRow, type EntryRow } from '../schema.ts';
import { batchEntryHeader, entryBody, entryLine, entryText, type TextFiles } from './batch.ts';
import { cut, firstSentence } from './truncate.ts';

// What the Router's reads return, from the components' data (kb/plans/coordinator/coordinator-loop.md
// 「这一期的工具」): the words are @vibench/prompts'. Each also gives the ids it returned, which is all the
// call keeps on the Thread.

export interface Composed {
  text: string;
  ids: string[];
}

/** A Decision in a list: the first sentence of what was chosen. */
export function decisionLine(decision: DecisionRow) {
  return { id: decisionId(decision.n), text: firstSentence(decision.chose) };
}

/** The Status as read_status returns it, and as it goes before a batch sent to a new session. */
export function composeStatus(
  tx: Tx,
  view: StatusView,
  worker = false,
  sections?: { name: string; text: string }[],
  settings: Partial<Pick<CoordinatorRow, 'preference' | 'ownGuidelines'>> = {},
): Composed {
  return {
    text: composeRouterStatus({
      ...settings,
      title: view.title,
      goal: view.goal,
      summary: view.summary,
      next: view.next,
      decisions: view.decisions.map(({ n, chose }) => ({ id: decisionId(n), text: chose })),
      earlierDecisions: view.earlierDecisions,
      entries: view.entries && view.entries.map((entry) => entryLine(tx, entry)),
      worker,
      sections,
    }),
    ids: [
      ...view.decisions.map((decision) => decisionId(decision.n)),
      ...(worker ? [] : (view.entries ?? []).map((entry) => entryId(entry.seq))),
    ],
  };
}

const field = (name: string, value: string | number | null | undefined) =>
  value === null || value === undefined ? [] : [{ name, value: String(value) }];

function savedWorkerTurn(tx: Tx, coordinatorId: string, inBatch: number, id: string): string | undefined {
  const batch = tx
    .select({ text: crdBatches.text })
    .from(crdBatches)
    .where(and(eq(crdBatches.coordinatorId, coordinatorId), eq(crdBatches.n, inBatch)))
    .get();
  if (!batch) return undefined;
  const entries = tx
    .select({
      seq: crdEntries.seq,
      kind: crdEntries.kind,
      from: crdEntries.from,
      to: crdEntries.to,
      at: crdEntries.at,
      expects: crdEntries.expects,
    })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, coordinatorId), eq(crdEntries.inBatch, inBatch)))
    .orderBy(matchedSeq)
    .all();
  return batchEntryText(batch.text, id, entries.map(batchEntryHeader));
}

function entryRecordBody(
  tx: Tx,
  entry: EntryRow,
  id: string,
  limit: number,
  reader: 'router' | 'worker',
  files?: TextFiles,
) {
  // A side answer in a batch may itself refer the Router here for the uncut text.
  if (entry.kind === 'worker.turn_end' && entry.content.btw)
    return { name: 'content', text: entryBody(tx, entry, Infinity) };
  if (reader === 'router' && entry.kind === 'worker.turn_end' && entry.inBatch !== null) {
    const saved = savedWorkerTurn(tx, entry.coordinatorId, entry.inBatch, id);
    // In a legacy batch with ambiguous boundaries, only the recorded reply can be recovered.
    return saved === undefined ? { name: 'reply', text: entryText(entry) } : { name: 'content', text: saved };
  }
  return { name: 'content', text: entryBody(tx, entry, limit, undefined, false, files) };
}

/**
 * One entry. For the Router, prefer the Worker turn body as it appeared in the original batch. files: given for one
 * that cannot open files.
 */
export function composeEntryRecord(
  tx: Tx,
  entry: EntryRow,
  limit: number,
  reader: 'router' | 'worker',
  files?: TextFiles,
): Composed {
  const id = entryId(entry.seq);
  // The referenced message may have been cancelled after the reply was recorded.
  const hidden =
    entry.kind === 'user.message' ? missingIds(tx, entry.coordinatorId, entry.links.filter(isEntryId)) : [];
  const links = entry.links.filter((ref) => !hidden.includes(ref));
  return {
    text: composeRouterRecord({
      id,
      fields: [
        ...field('kind', entry.kind),
        ...field('from', entry.from),
        ...field('to', entry.to),
        ...field('at', entry.at),
        ...field('expects', entry.expects),
        ...field('in batch', entry.inBatch),
        ...field('by batch', entry.byBatch),
        ...field('by attempt', entry.byAttempt),
        ...field('session', entry.sessionId),
        ...field('turn', entry.turn),
        ...(entry.rejected ? field('rejected', 'yes') : []),
        ...field('links', links.length ? links.map(displayArtifact).join(', ') : null),
      ],
      body: [entryRecordBody(tx, entry, id, limit, reader, files)],
    }),
    ids: [id],
  };
}

/** One Decision, all its fields; what was chosen and why cut when long. */
export function composeDecisionRecord(tx: Tx, decision: DecisionRow, limit: number): Composed {
  const id = decisionId(decision.n);
  return {
    text: composeRouterRecord({
      id,
      fields: [
        ...field('by', decision.by),
        ...field('at', decision.createdAt),
        ...field('recorded by', entryId(decision.createdEntry)),
        ...field('links', decision.links.length ? decision.links.map((ref) => displayArtifact(ref)).join(', ') : null),
      ],
      body: [
        { name: 'chose', text: cut(decision.chose, limit) },
        { name: 'why', text: cut(decision.why, limit) },
      ],
    }),
    ids: [id],
  };
}
