import { matchedKind, matchedSeq } from '../entries.ts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../host.ts';
import { crdBatches, crdEntries as e } from '../schema.ts';
import type { OverviewCard } from '../types.ts';

// The cards the Router wrote for the user's commands, `/recap` and `/overview`: which calls wrote one, and the
// list of them (kb/plans/2026-12-25-recap-overview-panel/index.md).

export type CardKind = 'recap' | 'overview';

/** The calls of a Coordinator that wrote a card of this kind; one refused wrote none. */
export function wroteCard(id: string, kind: CardKind, batch?: number) {
  return and(
    eq(e.coordinatorId, id),
    batch === undefined ? undefined : eq(e.byBatch, batch),
    batch === undefined ? eq(e.kind, 'router.call') : eq(matchedKind, 'router.call'),
    eq(e.rejected, false),
    sql`json_extract(${e.content}, '$.tool') = ${`write_${kind}`} and json_extract(${e.content}, ${`$.${kind}`}) is not null`,
  );
}

/** What an Overview is told by in a list: what is most worth noticing, else its lines by name, else how it begins. */
function overviewHeadline({ highlight, lines, raw }: OverviewCard): string {
  const names = lines.map(({ name }) => name).filter(Boolean);
  const begins = raw?.split('\n').find((line) => line.trim());
  return highlight?.text || names.join('、') || (begins?.trim() ?? '');
}

/** When the user asked for the Recap of each of these batches: by the last `/recap` in it, as the page reads it. */
function recapsAsked(tx: Tx, id: string, batches: number[]) {
  const rows = tx
    .select({ batch: e.inBatch, at: e.at })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        eq(matchedKind, 'user.message'),
        inArray(e.inBatch, batches),
        sql`json_extract(${e.content}, '$.recap') = 1`,
      ),
    )
    .orderBy(matchedSeq)
    .all();
  return new Map(rows.map(({ batch, at }) => [batch, at]));
}

/**
 * Every card of this kind, the latest on top, each as the Thread draws it: of a batch the last one written, `seq`
 * its call. An Overview sent back for more is still being written while its turn goes on, and is not there.
 */
export function writtenCards(tx: Tx, id: string, kind: CardKind) {
  const written = tx
    .select({ seq: e.seq, at: e.at, batch: e.byBatch, content: e.content, state: crdBatches.state })
    .from(e)
    .leftJoin(crdBatches, and(eq(crdBatches.coordinatorId, e.coordinatorId), eq(crdBatches.n, e.byBatch)))
    .where(wroteCard(id, kind))
    .orderBy(desc(e.seq))
    .all();
  const last = written.filter(({ batch }, at) => written.findIndex((other) => other.batch === batch) === at);
  if (kind === 'overview')
    return last.flatMap(({ seq, at, content, state }) => {
      const card = content.overview as OverviewCard;
      return card.returned && state === 'processing' ? [] : [{ seq, at, headline: overviewHeadline(card) }];
    });
  const asked = recapsAsked(
    tx,
    id,
    last.flatMap(({ batch }) => batch ?? []),
  );
  return last.map(({ seq, at, batch, content }) => ({
    seq,
    at: asked.get(batch) ?? at,
    headline: (content.args as { headline: string }).headline,
  }));
}
