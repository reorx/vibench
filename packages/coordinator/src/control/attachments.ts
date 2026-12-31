import { entryId } from '../entry-id.ts';
import { WORKER_HANDBACK } from '@vibench/prompts';
import { failBtw } from './btw.ts';
import { btwInput, userWords } from '../composer/batch.ts';
import { saidInSession, waitingEntry, waitingForWorker } from '../entries.ts';
import { sendToWorker } from '../workers/sessions.ts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { type Ctx, coordinatorRow, type FileError } from '../context.ts';
import type { Tx } from '../host.ts';
import { crdCoordinators, crdEntries, type EntryRow } from '../schema.ts';
import { attachmentRows } from '../components/attachments.ts';
import { rereadReviews } from '../components/reviews.ts';
import { deliverAttachments, recordWorkerInput, setHeld } from '../store.ts';
import type { HeldDetail } from '../types.ts';
import { appendEntry } from './thread.ts';

// The user's words with attachments (9b, kb/plans/coordinator/coordinator-interactions.md「附件」 and
// 「审阅之后」): written held, delivered to the device after the commit, then let go in a transaction
// that checks again. Step 2 is here; steps 1 and 3 are the transactions around it.
//
// One delivery of an entry at a time: ctx.pending.deliveries holds its key with a generation. end clears
// a coordinator's keys, so a delivery that comes back after end and reopen finds another generation and
// writes nothing; any that writes first checks, in its transaction, that the coordinator is open and the
// entry still held, so the words go out exactly once.

const key = (coordinatorId: string, seq: number) => coordinatorId + '/' + seq;

/** A look at held entries after the current synchronous code: after a commit, recover() and reopen. */
export function scheduleDeliveries(ctx: Ctx, coordinatorId?: string, { due = false } = {}): void {
  if (ctx.closed) return;
  queueMicrotask(() => deliverHeld(ctx, { coordinatorId, due }));
}

/** Delivers each held entry not in flight; due: only those whose last try is attachmentRetryMs old (tick). */
export function deliverHeld(ctx: Ctx, options: { coordinatorId?: string; due?: boolean } = {}): void {
  if (ctx.closed) return;
  const now = ctx.host.now().getTime();
  const rows = ctx.db
    .select({
      coordinatorId: crdEntries.coordinatorId,
      seq: crdEntries.seq,
      heldDetail: crdEntries.heldDetail,
      held: crdEntries.held,
      worker: sql<string>`case when ${crdEntries.kind} = 'system.event' then json_extract(${crdEntries.content}, '$.worker') else ${crdEntries.to} end`,
    })
    .from(crdEntries)
    .innerJoin(crdCoordinators, eq(crdCoordinators.id, crdEntries.coordinatorId))
    .where(
      and(
        waitingEntry(),
        eq(crdCoordinators.status, 'open'),
        options.coordinatorId === undefined ? undefined : eq(crdEntries.coordinatorId, options.coordinatorId),
      ),
    )
    .orderBy(asc(crdEntries.coordinatorId), asc(crdEntries.seq))
    .all();
  const flushed = new Set<string>();
  for (const row of rows) {
    if (row.held === 'worker') {
      const group = row.coordinatorId + '/' + row.worker;
      if (flushed.has(group)) continue;
      flushed.add(group);
      try {
        ctx.db.transaction((tx) => flushDirect(ctx, tx, row.coordinatorId, row.worker));
      } catch (error) {
        ctx.log.error('sending queued Worker inputs failed', {
          coordinatorId: row.coordinatorId,
          worker: row.worker,
          error: String(error),
        });
      }
      continue;
    }
    if (ctx.pending.deliveries.has(key(row.coordinatorId, row.seq))) continue;
    const last = row.heldDetail?.kind === 'retrying' ? Date.parse(row.heldDetail.at) : null;
    if (options.due && last !== null && now - last < ctx.limits.attachmentRetryMs) continue;
    void deliverOne(ctx, row.coordinatorId, row.seq).catch((error: unknown) =>
      ctx.log.error('delivering attachments failed', {
        coordinatorId: row.coordinatorId,
        seq: row.seq,
        error: String(error),
      }),
    );
  }
}

/** Consume the ready prefix in one transaction with each session input and its Thread attribution. */
function flushDirect(ctx: Ctx, tx: Tx, id: string, name: string): void {
  const rows = tx.select().from(crdEntries).where(waitingForWorker(id, name)).orderBy(asc(crdEntries.seq)).all();
  for (const row of rows) {
    if (row.held === 'attachments') return;
    const handBack = row.kind === 'system.event';
    const first = row.content.btw && !saidInSession(row);
    const words = handBack ? WORKER_HANDBACK : first ? btwInput(tx, row) : userWords(tx, row);
    const sent = sendToWorker(ctx, tx, id, name, words, {
      seq: row.seq,
      human: handBack || saidInSession(row) ? 'direct' : 'addressed',
      origin: handBack ? 'coordinator_handback' : first ? 'coordinator_btw' : undefined,
    });
    if ('refusal' in sent) return; // The last turn is still settling. The next tick retries.
    recordWorkerInput(tx, id, row.seq, sent.sessionId, sent.inputId);
    setHeld(tx, id, row.seq, null, null);
    ctx.kick(id);
  }
}

/** end: the deliveries in flight write nothing when they come back. */
export function forgetDeliveries(ctx: Ctx, coordinatorId: string): void {
  for (const k of ctx.pending.deliveries.keys())
    if (k.startsWith(coordinatorId + '/')) ctx.pending.deliveries.delete(k);
}

/** The words were cancelled: their delivery in flight, if any, writes nothing when it comes back. */
export function forgetDelivery(ctx: Ctx, coordinatorId: string, seq: number): void {
  ctx.pending.deliveries.delete(key(coordinatorId, seq));
}

async function deliverOne(ctx: Ctx, coordinatorId: string, seq: number): Promise<void> {
  const k = key(coordinatorId, seq);
  const generation = ++ctx.pending.generation;
  ctx.pending.deliveries.set(k, generation);
  try {
    await deliverAndRecord(ctx, coordinatorId, seq, k, generation);
  } finally {
    // Whatever happened (deliverFiles or a read threw), the entry is not in flight any more: tick tries again.
    if (ctx.pending.deliveries.get(k) === generation) ctx.pending.deliveries.delete(k);
  }
}

async function deliverAndRecord(
  ctx: Ctx,
  coordinatorId: string,
  seq: number,
  k: string,
  generation: number,
): Promise<void> {
  const coordinator = coordinatorRow(ctx.db, coordinatorId);
  const files = attachmentRows(ctx.db, coordinatorId, [seq]);
  const result = coordinator
    ? await ctx.files.deliverFiles(
        coordinator.deviceId,
        coordinatorId,
        files.map((file) => ({
          id: file.fileId,
          name: file.name,
          mime: file.mime,
          size: file.size,
          sha256: file.sha256,
          read: () => {
            const bytes = ctx.host.files?.read(coordinatorId, file.fileId);
            if (!bytes) throw new Error(`the bytes of ${file.fileId} are gone`);
            return bytes;
          },
        })),
      )
    : null;
  if (ctx.pending.deliveries.get(k) !== generation) return;
  ctx.pending.deliveries.delete(k);
  if (ctx.closed || !result) return;
  ctx.db.transaction((tx) => {
    const entry = tx
      .select()
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, coordinatorId), eq(crdEntries.seq, seq)))
      .get();
    if (coordinatorRow(tx, coordinatorId)?.status !== 'open' || entry?.held !== 'attachments') return;
    const at = ctx.now();
    if (result.ok) {
      deliverAttachments(tx, coordinatorId, seq, new Map(result.value.map((file) => [file.itemId, file.path])), at);
      setHeld(tx, coordinatorId, seq, entry.to === 'router' ? null : 'worker', null);
      if (entry.to && entry.to !== 'router') flushDirect(ctx, tx, coordinatorId, entry.to);
      ctx.kick(coordinatorId);
      return;
    }
    failed(ctx, tx, entry, result.error, at);
    if (entry.to && entry.to !== 'router') flushDirect(ctx, tx, coordinatorId, entry.to);
  });
}

/**
 * Could not deliver. Waiting may help (offline, a timeout): still held, the try recorded, tick tries
 * again. Explicit: dropped, and a record for the user, and what came after it goes on. Except the
 * first explicit one after a timeout: the device may still be writing the late chunk of that try, and
 * the next try from the start runs into it ("offset does not match"); it is recorded and tried again.
 */
function failed(ctx: Ctx, tx: Tx, entry: EntryRow, error: FileError, at: string): void {
  const previous = entry.heldDetail;
  const tries = (previous?.kind === 'retrying' ? previous.tries : 0) + 1;
  const afterTimeout = previous?.kind === 'retrying' && previous.code === 'command_timeout';
  const why = { code: error.code, at, ...(error.file ? { file: error.file } : {}), message: error.message };
  if (error.retryable || afterTimeout) {
    const detail: HeldDetail = { kind: 'retrying', ...why, tries };
    setHeld(tx, entry.coordinatorId, entry.seq, 'attachments', detail);
    ctx.changed(entry.coordinatorId);
    return;
  }
  setHeld(tx, entry.coordinatorId, entry.seq, 'dropped', { kind: 'attachments_failed', ...why });
  // What was said of files with it reached nobody either.
  if (entry.kind === 'user.message') rereadReviews(tx, entry.coordinatorId, entry.links);
  if (entry.content.btw && entry.to) {
    failBtw(ctx, tx, entry.coordinatorId, entry.to, 'dead', error.message, [entryId(entry.seq)]);
    return;
  }
  appendEntry(ctx, tx, entry.coordinatorId, {
    at,
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: null,
    links: [entryId(entry.seq)],
    content: {
      event: 'attachment_delivery_failed',
      ...(entry.to && entry.to !== 'router' ? { worker: entry.to } : {}),
      ...(entry.expects === null && entry.content.via === 'session' ? { via: 'session' } : {}),
      entry: entry.seq,
      code: error.code,
      file: error.file ?? null,
      message: error.message,
    },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}
