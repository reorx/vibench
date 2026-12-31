import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { among } from '@vibench/sessions';
import { notCancelled } from '../entries.ts';
import type { Tx } from '../host.ts';
import { crdEntries as entries, crdWorkers as workers, handBack, type WorkerRow } from '../schema.ts';

const eventWorker = sql<string>`json_extract(${entries.content}, '$.worker')`;
const takenOver = and(
  eq(entries.kind, 'system.event'),
  sql`json_extract(${entries.content}, '$.event') = 'taken_over'`,
);

// When the user last spoke in each of these Workers' sessions since taking it over, by name; not taken over or silent: absent.
// Sequence breaks ties when hand back and another takeover share a timestamp.
// Backfilled takeovers have no marker, but their latest input is private. Words cancelled were never said.
export function lastPrivateSpeeches(tx: Tx, id: string, rows: WorkerRow[]): Map<string, string> {
  const names = rows.flatMap((worker) => (worker.takenOverAt ? [worker.name] : []));
  if (!names.length) return new Map();
  const spoken = and(
    eq(entries.kind, 'user.message'),
    eq(entries.to, workers.name),
    isNull(entries.expects),
    sql`json_extract(${entries.content}, '$.via') = 'session'`,
    notCancelled(),
  );
  const latestSeq = tx
    .select({ seq: entries.seq })
    .from(entries)
    .where(
      and(eq(entries.coordinatorId, workers.coordinatorId), or(and(takenOver, eq(eventWorker, workers.name)), spoken)),
    )
    .orderBy(desc(entries.seq))
    .limit(1);
  const latest = alias(entries, 'latest');
  return new Map(
    tx
      .select({ name: workers.name, at: latest.at, kind: latest.kind })
      .from(workers)
      .innerJoin(latest, and(eq(latest.coordinatorId, workers.coordinatorId), eq(latest.seq, latestSeq)))
      .where(and(eq(workers.coordinatorId, id), among(workers.name, names)))
      .all()
      .flatMap(({ name, at, kind }) => (kind === 'user.message' ? [[name, at] as const] : [])),
  );
}

/** When each Worker was last handed back, by name; never: absent. */
export function lastHandBacks(tx: Tx, id: string): Map<string, string> {
  const rows = tx
    .select({ name: eventWorker, at: sql<string>`${entries.at}` })
    .from(sql`${entries} indexed by crd_entries_hand_back`)
    .where(and(eq(entries.coordinatorId, id), handBack))
    .orderBy(asc(entries.seq))
    .all();
  return new Map(rows.map(({ name, at }) => [name, at]));
}
