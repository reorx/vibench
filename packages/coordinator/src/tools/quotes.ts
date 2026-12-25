import { withQuotes } from '@vibench/prompts';
import { and, eq, inArray } from 'drizzle-orm';
import { missingIds } from '../components/decisions.ts';
import { answerText, decidedText, entryText, userWords } from '../composer/batch.ts';
import { entryId, entrySeq } from '../entry-id.ts';
import type { Tx } from '../host.ts';
import { refuse } from '../refusal.ts';
import { crdEntries, crdQuestions, type EntryRow } from '../schema.ts';
import { reject } from './table.ts';

/** What the user said and answered, and what a Worker replied. The rest is the Router's own, or the system's. */
const QUOTABLE: readonly EntryRow['kind'][] = ['user.message', 'user.answer', 'worker.turn_end'];

/** What the deputy took in the user's place. Quoted as its own, never as the user's words. */
const byDeputy = ({ kind, content }: EntryRow) => kind === 'system.event' && content.event === 'question_decided';

/** The text with these entries after it, whole and as written: attachments as paths, an answer with its Question. */
export function quoted(tx: Tx, coordinatorId: string, text: string, quote: readonly string[] = []): string {
  const ids = [...new Set(quote)];
  if (!ids.length) return text;
  const missing = missingIds(tx, coordinatorId, ids);
  if (missing.length) reject({ kind: 'not_found', ids: missing });
  const seqs = ids.map((id) => entrySeq(id)!);
  const rows = tx
    .select()
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, coordinatorId), inArray(crdEntries.seq, seqs)))
    .all();
  const others = rows.filter((row) => !QUOTABLE.includes(row.kind) && !byDeputy(row));
  if (others.length) refuse({ kind: 'not_quotable', ids: others.map((row) => entryId(row.seq)) });
  const bySeq = new Map(rows.map((row) => [row.seq, row]));
  return withQuotes(
    text,
    seqs.map((seq) => {
      const row = bySeq.get(seq)!;
      return {
        id: entryId(seq),
        worker: row.kind === 'worker.turn_end' ? row.from : null,
        deputy: byDeputy(row),
        text: words(tx, row),
      };
    }),
  );
}

function words(tx: Tx, entry: EntryRow): string {
  if (entry.kind === 'user.message') return userWords(tx, entry);
  if (entry.kind === 'user.answer') return answerText(entry, questionsOf(tx, entry));
  if (byDeputy(entry)) return decidedText(entry, questionsOf(tx, entry));
  return entryText(entry);
}

function questionsOf(tx: Tx, answer: EntryRow): Map<string, string> {
  const rows = tx
    .select({ n: crdQuestions.n, question: crdQuestions.question })
    .from(crdQuestions)
    .where(eq(crdQuestions.coordinatorId, answer.coordinatorId))
    .all();
  return new Map(rows.map((row) => [`Q${row.n}`, row.question]));
}
