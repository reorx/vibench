import { reviewStateText } from '@vibench/prompts';
import { allArtifacts, artifactId, parseArtifactId } from './artifacts.ts';
import { wroteCard } from './cards.ts';
import { reviewRows } from './reviews.ts';
import { and, asc, desc, eq, lt, isNull, sql } from 'drizzle-orm';
import { matchedKind, matchedSeq, visibleToRouter } from '../entries.ts';
import type { Tx } from '../host.ts';
import { kept } from '../kept.ts';
import {
  crdEntries as e,
  crdTasks,
  crdTaskNotes,
  crdQuestions,
  crdDecisions,
  crdFlags,
  type EntryRow,
} from '../schema.ts';

export function manual(row: Pick<EntryRow, 'kind' | 'content' | 'held'>) {
  return (
    row.kind === 'user.message' &&
    row.held === null &&
    !row.content.btw &&
    !row.content.recap &&
    !row.content.overview &&
    row.content.via !== 'session'
  );
}
export function localTime(at: string) {
  const date = new Date(at);
  const offset = -date.getTimezoneOffset();
  const pad = (n: number) => String(Math.abs(n)).padStart(2, '0');
  return (
    new Date(date.getTime() + offset * 60000).toISOString().slice(0, 16).replace('T', ' ') +
    (offset < 0 ? ' -' : ' +') +
    pad(Math.trunc(offset / 60)) +
    ':' +
    pad(offset % 60)
  );
}

/** A request (previousRecap) may have failed. Read the most recent saved card instead. */
export function latestRecap(tx: Tx, id: string) {
  const row = tx
    .select()
    .from(e)
    .where(and(wroteCard(id, 'recap'), visibleToRouter()))
    .orderBy(desc(e.seq))
    .limit(1)
    .get();
  if (!row) return;
  type Item = { text: string; refs: string[] };
  const sections = ['waiting', 'findings', 'done', 'decided', 'running'] as const;
  const card = row.content.args as { headline: string; outcome?: Item } & Partial<
    Record<(typeof sections)[number], Item[]>
  >;
  const items = [...(card.outcome ? [card.outcome] : []), ...sections.flatMap((key) => card[key] ?? [])];
  return {
    ids: ['E:' + row.seq],
    text: [
      localTime(row.at) + ' · ' + card.headline,
      ...items.map((item, i) => `${i + 1}. ${item.text} (${item.refs.join(', ')})`),
    ].join('\n'),
  };
}

export function previousRecap(tx: Tx, id: string, before?: number) {
  return (
    tx
      .select({ seq: e.seq, at: e.at })
      .from(e)
      .where(
        and(
          eq(e.coordinatorId, id),
          eq(e.kind, 'user.message'),
          isNull(e.held),
          visibleToRouter(),
          before ? lt(e.seq, before) : undefined,
          sql`json_extract(${e.content},'$.recap')=1`,
        ),
      )
      .orderBy(desc(e.seq))
      .limit(1)
      .get() ?? null
  );
}
export function recapChoices(tx: Tx, id: string) {
  const { last, ...rest } = kept(tx, id, 'recap', ['e:user.message', 'e:held'], () => readChoices(tx, id));
  const end = tx.select({ seq: e.seq }).from(e).where(eq(e.coordinatorId, id)).orderBy(desc(e.seq)).limit(1).get();
  return { last: last ? { ...last, after: end!.seq - last.seq } : null, ...rest };
}
function readChoices(tx: Tx, id: string) {
  const [last, ...earlier] = tx
    .select({ seq: e.seq, at: e.at, text: sql<string>`json_extract(${e.content},'$.text')` })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        eq(e.kind, 'user.message'),
        visibleToRouter(),
        isNull(e.held),
        sql`json_extract(${e.content},'$.via') is null and json_extract(${e.content},'$.recap') is null and json_extract(${e.content},'$.overview') is null`,
      ),
    )
    .orderBy(desc(e.seq))
    .limit(3)
    .all();
  return { last, earlier, previous: previousRecap(tx, id) };
}
export function recapEntries(tx: Tx, id: string) {
  return tx
    .select()
    .from(e)
    .where(and(eq(e.coordinatorId, id), visibleToRouter()))
    .orderBy(asc(e.seq))
    .all();
}
export function recapCalls(tx: Tx, id: string, batch: number) {
  return tx
    .select()
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        eq(e.byBatch, batch),
        eq(matchedKind, 'router.call'),
        sql`json_extract(${e.content},'$.recap') is not null`,
      ),
    )
    .orderBy(matchedSeq)
    .all();
}
export function touched(rows: Pick<EntryRow, 'kind' | 'links' | 'rejected' | 'content'>[]) {
  const ids = new Set<string>();
  for (const row of rows) {
    if (
      row.rejected ||
      row.content.returned ||
      row.content.recap ||
      row.content.tool === 'write_overview' ||
      !['router.call', 'worker.call', 'user.answer', 'user.message'].includes(row.kind)
    )
      continue;
    // A message of the user links only what they wrote on, dealt with or replied to.
    for (const id of row.links) {
      const ref = parseArtifactId(id);
      if (ref) ids.add(artifactId(ref.n, 1));
      else if (/^[TQFD][1-9]\d*$/.test(id)) ids.add(id);
    }
  }
  return ids;
}
export function recapObjects(tx: Tx, id: string) {
  const all = new Map<string, { id: string; text: string; pending: boolean; seq: number }>();
  function put(key: string, seq: number, text: string, pending = false) {
    all.set(key, { id: key, text, pending, seq });
  }
  const notes = new Map(
    tx
      .select()
      .from(crdTaskNotes)
      .where(eq(crdTaskNotes.coordinatorId, id))
      .orderBy(asc(crdTaskNotes.n))
      .all()
      .map((r) => [r.task, r.text]),
  );
  for (const r of tx.select().from(crdTasks).where(eq(crdTasks.coordinatorId, id)).all())
    put('T' + r.n, r.createdEntry, r.status + ' · ' + r.title + ' · ' + (r.droppedReason ?? notes.get(r.n) ?? ''));
  for (const r of tx.select().from(crdQuestions).where(eq(crdQuestions.coordinatorId, id)).all())
    put(
      'Q' + r.n,
      r.askedEntry,
      [
        r.status,
        r.cancelledBy === 'user' && r.cancelledBy,
        r.answer?.option,
        r.answer?.text,
        r.cancelReason,
        r.question,
      ]
        .filter(Boolean)
        .join(' · '),
      r.status === 'open',
    );
  for (const r of tx.select().from(crdFlags).where(eq(crdFlags.coordinatorId, id)).all())
    put(
      'F' + r.n,
      r.createdEntry,
      [r.status, r.title, r.state, r.impact].filter(Boolean).join(' · '),
      r.status === 'open',
    );
  for (const r of tx.select().from(crdDecisions).where(eq(crdDecisions.coordinatorId, id)).all())
    put('D' + r.n, r.createdEntry, r.chose + ' · ' + r.why);
  // Waiting for the user, or shelved by them: open as a Question is, whenever it was asked.
  const reviews = new Map(reviewRows(tx, id).map((review) => [review.n, review]));
  for (const r of allArtifacts(tx, id)) {
    const review = reviews.get(r.n);
    const other = review && review.state !== 'waiting' && review.version !== r.version;
    const stands = review && reviewStateText(review.state, other ? artifactId(r.n, review.version) : undefined);
    all.set(artifactId(r.n, 1), {
      id: artifactId(r.n, r.version),
      seq: r.entry,
      text: [r.worker, r.title, stands].filter(Boolean).join(' · '),
      pending: review?.state === 'waiting' || review?.state === 'shelved',
    });
  }
  return all;
}
