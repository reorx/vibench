import { and, eq, or, sql } from 'drizzle-orm';
import { notCancelled } from '../entries.ts';
import { entryId } from '../entry-id.ts';
import type { Tx } from '../host.ts';
import { crdEntries as e, type WorkerRow } from '../schema.ts';

export const BTW = 'btw';

export function isBtw(worker: Pick<WorkerRow, 'role' | 'roleDescription'>) {
  return worker.role === BTW && worker.roleDescription === null;
}

/** null means ordinary words. Keep all whitespace after the first non-space. */
export function btwQuestion(text: string): string | null {
  return /^\/btw(?:\s|$)/i.test(text) ? text.slice(4).trimStart() : null;
}

/** Entry IDs survive a restart, multiple turns per answer, and a quota pause with no new input. */
export function questionsForBtw(tx: Tx, id: string, name: string) {
  const rows = tx
    .select({
      seq: e.seq,
      kind: e.kind,
      held: e.held,
      asked: sql<
        string | null
      >`coalesce(json_extract(${e.content}, '$.btw.asked'), json_extract(${e.content}, '$.asked'))`,
    })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        notCancelled(),
        or(
          and(eq(e.kind, 'user.message'), eq(e.to, name)),
          and(eq(e.kind, 'worker.turn_end'), eq(e.from, name)),
          and(
            eq(e.kind, 'system.event'),
            sql`json_extract(${e.content}, '$.event') = 'btw_failed' and json_extract(${e.content}, '$.worker') = ${name}`,
          ),
        ),
      ),
    )
    .orderBy(e.seq)
    .all();
  const pending = new Map<string, boolean>();
  let previous: string[] = [];
  for (const row of rows) {
    if (row.kind === 'user.message') pending.set(entryId(row.seq), row.held === null);
    else if (row.asked) {
      const asked: string[] = JSON.parse(row.asked);
      for (const ref of asked) pending.delete(ref);
      if (row.kind === 'worker.turn_end') previous = asked;
    }
  }
  const ready = [...pending.keys()].filter((ref) => pending.get(ref));
  return { unanswered: [...pending.keys()], answered: ready.length ? ready : previous };
}
