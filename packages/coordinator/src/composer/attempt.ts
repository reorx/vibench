import { matchedKind, matchedSeq } from '../entries.ts';
import { displayArgs } from './call-args.ts';
import { and, asc, desc, eq, isNotNull, lt, type SQL, sql } from 'drizzle-orm';
import { composeDoneCalls, deviceRestarted, type RouterDoneCall } from '@vibench/prompts';
import type { DeviceBoot, Tx } from '../host.ts';
import { type BatchRow, type CoordinatorRow, crdBatchAttempts, crdEntries, crdRouterSessions } from '../schema.ts';
import type { AttemptKey } from '../store.ts';
import type { AttemptVia, RouterCallContent } from '../types.ts';

// What an attempt sends (kb/plans/coordinator/coordinator-loop.md「重试」): always from the batch's own text,
// never from an earlier attempt's. To a new session the Router's brief goes before it (10a, brief.ts), cut
// at the batch's first entry, so that the batch's words and an earlier attempt's calls are not there twice.

/** The first entry of a batch. */
function batchStart(tx: Tx, coordinatorId: string, batch: number): number | undefined {
  return (
    tx
      .select({ seq: sql<number | null>`min(${matchedSeq})` })
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, coordinatorId), eq(crdEntries.inBatch, batch)))
      .get()?.seq ?? undefined
  );
}

/**
 * The calls the attempts of the batch made that took effect, in seq order: not rejected, and with side
 * effects (a read keeps what it returned, not a result).
 */
export function doneCalls(tx: Tx, coordinatorId: string, batch: number): (RouterDoneCall & { seq: number })[] {
  return tx
    .select()
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, coordinatorId),
        eq(crdEntries.byBatch, batch),
        eq(matchedKind, 'router.call'),
        eq(crdEntries.rejected, false),
      ),
    )
    .orderBy(matchedSeq)
    .all()
    .flatMap((entry) => {
      const content = entry.content as unknown as RouterCallContent;
      if (typeof content.result !== 'string') return [];
      return [
        {
          seq: entry.seq,
          tool: content.tool,
          args: JSON.stringify(displayArgs(content.tool, content.args)),
          returned: entry.links.map(displayArtifact),
        },
      ];
    });
}

/**
 * Whether an attempt of the batch went to an in-project session (S7): its commands are not among the calls
 * made, and may have run.
 */
export function ranInProject(tx: Tx, coordinatorId: string, batch: number): boolean {
  return (
    tx
      .select({ n: crdBatchAttempts.n })
      .from(crdBatchAttempts)
      .innerJoin(
        crdRouterSessions,
        and(
          eq(crdRouterSessions.coordinatorId, crdBatchAttempts.coordinatorId),
          eq(crdRouterSessions.n, crdBatchAttempts.routerSession),
        ),
      )
      .where(
        and(
          eq(crdBatchAttempts.coordinatorId, coordinatorId),
          eq(crdBatchAttempts.batch, batch),
          eq(crdRouterSessions.mode, 'in-project'),
        ),
      )
      .get() !== undefined
  );
}

export function attemptText(
  tx: Tx,
  coordinator: CoordinatorRow,
  batch: BatchRow,
  via: AttemptVia,
  briefBefore: (before?: number) => string,
): string {
  const parts = [
    batch.text,
    composeDoneCalls(doneCalls(tx, coordinator.id, batch.n), ranInProject(tx, coordinator.id, batch.n)),
  ];
  if (via === 'replace') {
    const before = batchStart(tx, coordinator.id, batch.n);
    parts.unshift(briefBefore(before));
  }
  return parts.filter(Boolean).join('\n\n');
}

/**
 * The text of an attempt written under boot, with the fact after it when the device restarted since the Router was
 * last sent something: since the last attempt of an earlier batch or, when there is none, the first of this one. So
 * the first batch after a restart has it at every attempt, as it has its entries, and no later batch does. The ids
 * of the starts are compared, never their times: the device's clock is its own.
 */
export function withRestart(tx: Tx, key: AttemptKey, boot: DeviceBoot | undefined, text: string): string {
  if (!boot) return text;
  const a = crdBatchAttempts;
  const known = (where: SQL | undefined, ...order: SQL[]) =>
    tx
      .select({ boot: a.deviceBoot })
      .from(a)
      .where(and(eq(a.coordinatorId, key.coordinatorId), isNotNull(a.deviceBoot), where))
      .orderBy(...order)
      .limit(1)
      .get()?.boot;
  const last =
    known(lt(a.batch, key.batch), desc(a.batch), desc(a.n)) ??
    known(and(eq(a.batch, key.batch), lt(a.n, key.n)), asc(a.n));
  return last && last !== boot.id ? `${text}\n\n${deviceRestarted(boot.at)}` : text;
}
import { displayArtifact } from '../components/artifacts.ts';
