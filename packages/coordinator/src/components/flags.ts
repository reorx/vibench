import { kept } from '../kept.ts';
import { questionRow } from './questions.ts';
import { resolveArtifact } from './artifacts.ts';
import { refuse } from '../refusal.ts';
import { and, eq, gt, isNotNull, isNull, max, sql } from 'drizzle-orm';
import type { Tx } from '../host.ts';
import { crdEntries, crdFlags, type FlagRow } from '../schema.ts';
import { insertFlag, NOT_MUTED, noticeText, patchFlag, recordNotice } from '../store.ts';
import { taskRow, withCheckMute } from './tasks.ts';

// The user reports a Flag as handled (kb/plans/2026-12-24-flag-handled/index.md): a message for the Router, and a mark
// on the Flag. While the mark is there the Flag waits for the Router, not the user. It goes when the Router, having read
// the report, closes the Flag or updates it without saying it is being verified; when it passes the report over in two
// turns; and when the user cancels the message.

const NOT_SHELVED = { shelvedEntry: null, shelvedAt: null };

export const waitsForUser = () =>
  and(
    eq(crdFlags.status, 'open'),
    isNotNull(crdFlags.canActSince),
    isNull(crdFlags.shelvedEntry),
    isNull(crdFlags.reportedEntry),
  );

export function waitingFlag(tx: Tx, id: string, n: number) {
  return tx
    .select({ n: crdFlags.n })
    .from(crdFlags)
    .where(and(eq(crdFlags.coordinatorId, id), eq(crdFlags.n, n), waitsForUser()))
    .get();
}

export function forgetShelf(tx: Tx, id: string, n: number, entry: number) {
  if (flagRow(tx, id, n)?.shelvedEntry === entry) patchFlag(tx, id, n, NOT_SHELVED);
}

export function shelveFlag(tx: Tx, id: string, n: number, entry: number, at: string, on: boolean) {
  patchFlag(tx, id, n, on ? { shelvedEntry: entry, shelvedAt: at } : NOT_SHELVED);
}

const NOT_REPORTED = { reportedEntry: null, reportedAt: null, reportChecking: null };

/** An open Flag that holds work up until somebody else is done: not one being verified, which is the Router's to follow. */
export const holdsUp = () =>
  and(eq(crdFlags.status, 'open'), eq(crdFlags.blocking, true), sql`${crdFlags.reportChecking} is not 1`);

/** A Flag for its readers: the mute of its check and the user's report as one thing each. */
export function flagView(row: FlagRow, now: string) {
  const { reportedEntry, reportedAt, reportChecking, shelvedEntry, shelvedAt, ...rest } = withCheckMute(row, now);
  return {
    ...rest,
    shelved: shelvedEntry === null ? null : { entry: shelvedEntry, at: shelvedAt! },
    reported:
      reportedEntry === null ? null : { entry: reportedEntry, at: reportedAt!, checking: reportChecking === true },
  };
}

/** Whether the Router was given the user's message that reported it: only then is what it does an answer to it. */
function messageRead(tx: Tx, id: string, seq: number): boolean {
  return !!tx
    .select({ seq: crdEntries.seq })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, seq), isNotNull(crdEntries.inBatch)))
    .get();
}

/** As an Agent reads it: a report still waiting for the Router's next batch is not there. */
export function flagForAgent(tx: Tx, row: FlagRow, now: string) {
  const view = flagView(row, now);
  if (view.reported && !messageRead(tx, row.coordinatorId, view.reported.entry)) view.reported = null;
  if (view.shelved && !messageRead(tx, row.coordinatorId, view.shelved.entry)) view.shelved = null;
  return view;
}

/** The user's message reports it: the last one counts, from the start. A closed Flag is not marked. */
export function reportFlag(tx: Tx, id: string, n: number, { entry, at }: { entry: number; at: string }): void {
  if (flagRow(tx, id, n)?.status !== 'open') return;
  patchFlag(tx, id, n, { ...NOT_SHELVED, reportedEntry: entry, reportedAt: at, reportChecking: false });
}

/** That message came to nothing: as if it was never reported. */
export function forgetReport(tx: Tx, id: string, n: number, entry: number): void {
  if (flagRow(tx, id, n)?.reportedEntry === entry) patchFlag(tx, id, n, NOT_REPORTED);
}

/**
 * The Router's turn is over: the reports it has read and did nothing with. The Flags to remind it of, those it was not
 * reminded of since; after the reminder it had its turn too, and the user is asked again (told, when the Flag blocks).
 * entry: of the turn's end.
 */
export function settleReports(tx: Tx, id: string, entry: number, at: string): number[] {
  const f = crdFlags;
  const reported = tx
    .select()
    .from(f)
    .where(and(eq(f.coordinatorId, id), eq(f.status, 'open'), isNotNull(f.reportedEntry), eq(f.reportChecking, false)))
    .orderBy(f.n)
    .all();
  return reported.flatMap((flag) => {
    if (!messageRead(tx, id, flag.reportedEntry!)) return [];
    const reminder = reminderSince(tx, id, 'F' + flag.n, flag.reportedEntry!);
    if (!reminder) return [flag.n];
    if (reminder.inBatch === null) return [];
    patchFlag(tx, id, flag.n, NOT_REPORTED);
    if (flag.canActSince) {
      patchFlag(tx, id, flag.n, { canActSince: at });
      recordFlagNotice(tx, flag, entry, at);
    }
    return [];
  });
}

function reminderSince(tx: Tx, id: string, ref: string, report: number) {
  const e = crdEntries;
  return tx
    .select({ inBatch: e.inBatch })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        gt(e.seq, report),
        eq(e.kind, 'system.event'),
        sql`json_extract(${e.content}, '$.event') = 'flag_reminder'`,
        sql`exists (select 1 from json_each(${e.links}) where value = ${ref})`,
      ),
    )
    .get();
}

/** A blocking Flag says which Task it holds up: that is how the check of the Task knows (clocks/task-check.ts). */
function requireTask(tx: Tx, id: string, links: readonly string[]) {
  if (!links.some((ref) => /^T[1-9]\d*$/.test(ref) && taskRow(tx, id, Number(ref.slice(1))))) refuse({ kind: 'flag_task' });
}

export function flagRow(tx: Tx, id: string, n: number) {
  return tx
    .select()
    .from(crdFlags)
    .where(and(eq(crdFlags.coordinatorId, id), eq(crdFlags.n, n)))
    .get();
}
export function allFlags(tx: Tx, id: string): FlagRow[] {
  return kept(tx, id, 'flags', ['crdFlags'], () => readFlags(tx, id));
}
function readFlags(tx: Tx, id: string): FlagRow[] {
  return tx.select().from(crdFlags).where(eq(crdFlags.coordinatorId, id)).orderBy(crdFlags.n).all();
}
/** Read once for the board. Never expose a user's still cancellable message to an Agent. */
export function taskBlockers(tx: Tx, id: string) {
  const byTask = new Map<string, { id: string; shelved: boolean }[]>();
  for (const f of allFlags(tx, id)) {
    if (f.status !== 'open' || !f.blocking) continue;
    const shelved = f.shelvedEntry !== null && messageRead(tx, id, f.shelvedEntry);
    for (const ref of new Set(f.links)) {
      if (!/^T[1-9]\d*$/.test(ref)) continue;
      const flags = byTask.get(ref) ?? [];
      flags.push({ id: 'F' + f.n, shelved });
      byTask.set(ref, flags);
    }
  }
  return byTask;
}

export function openFlag(
  tx: Tx,
  id: string,
  input: {
    title: string;
    impact: string;
    blocking: boolean;
    can_act_now?: boolean;
    state?: string;
    links?: string[];
    at: string;
    entry: number;
  },
): FlagRow {
  const { title, impact, blocking, state, links, at, entry } = input;
  const resolved = (links ?? []).map((ref) => {
    if (/^Q\d+$/.test(ref) && (!/^Q[1-9]\d*$/.test(ref) || !questionRow(tx, id, Number(ref.slice(1)))))
      refuse({ kind: 'missing_question', ref });
    if (!/^A\d/.test(ref)) return ref;
    if (!resolveArtifact(tx, id, ref)) refuse({ kind: 'missing_artifact', ref, versions: [] });
    return ref;
  });
  if (blocking) requireTask(tx, id, resolved);
  const last = tx
    .select({ n: max(crdFlags.n) })
    .from(crdFlags)
    .where(eq(crdFlags.coordinatorId, id))
    .get();
  const row: FlagRow = {
    coordinatorId: id,
    n: (last?.n ?? 0) + 1,
    title,
    impact,
    blocking,
    blockingSince: blocking ? at : null,
    canActSince: (input.can_act_now ?? blocking) ? at : null,
    ...NOT_SHELVED,
    state: state ?? null,
    status: 'open',
    statusSince: at,
    links: resolved,
    createdEntry: entry,
    createdAt: at,
    updatedAt: at,
    ...NOT_MUTED,
    ...NOT_REPORTED,
  };
  insertFlag(tx, row);
  if (row.canActSince) recordFlagNotice(tx, row, entry, at);
  return row;
}

/**
 * 11b「通知」: an open Flag starts to block (made blocking, or changed to), or waits for the user again after they
 * reported it. Its occurrence: the entry that did it.
 */
function recordFlagNotice(tx: Tx, flag: Pick<FlagRow, 'coordinatorId' | 'n' | 'title'>, entry: number, at: string) {
  recordNotice(tx, {
    coordinatorId: flag.coordinatorId,
    event: 'flag',
    ref: 'F' + flag.n,
    occurrence: entry,
    payload: { title: noticeText(flag.title) },
    at,
  });
}
export function updateFlag(
  tx: Tx,
  id: string,
  n: number,
  {
    checking,
    can_act_now,
    ...patch
  }: {
    can_act_now?: boolean;
    impact?: string;
    blocking?: boolean;
    state?: string;
    status?: 'closed';
    /** What the user reported is being verified. */
    checking?: boolean;
  },
  at: string,
  /** The entry of the call that changes it. */
  entry: number,
) {
  const old = flagRow(tx, id, n);
  if (!old || old.status === 'closed') refuse({ kind: 'closed_flag' });
  const closed = patch.status === 'closed';
  if (checking && !closed && old.reportedEntry === null) refuse({ kind: 'flag_not_reported' });
  const read = old.reportedEntry !== null && messageRead(tx, id, old.reportedEntry);
  if (
    can_act_now === undefined &&
    !checking &&
    !(checking === false && read) &&
    Object.values(patch).every((v) => v === undefined)
  )
    refuse({ kind: 'empty_flag_update' });
  const blocking = closed ? false : (patch.blocking ?? old.blocking);
  // Before it has read the report, what it says of the Flag is no answer to it.
  const answered = closed || (read && !checking);
  const report = answered ? NOT_REPORTED : read ? { reportChecking: true } : {};
  const asks = closed ? false : (can_act_now ?? patch.blocking);
  const returns =
    !closed &&
    (asks ?? !!old.canActSince) &&
    (old.reportedEntry === null || answered) &&
    (old.canActSince === null || (old.shelvedEntry !== null && asks === true) || (read && answered));
  const canActSince = asks === false ? null : returns || (asks && !old.canActSince) ? at : old.canActSince;
  if (blocking && !old.blocking) requireTask(tx, id, old.links);
  patchFlag(tx, id, n, {
    ...NOT_MUTED,
    ...patch,
    ...report,
    ...(asks !== undefined && NOT_SHELVED),
    canActSince,
    blocking,
    blockingSince: blocking ? (old.blockingSince ?? at) : null,
    statusSince: patch.status ? at : old.statusSince,
    updatedAt: at,
  });
  if (returns) recordFlagNotice(tx, old, entry, at);
}
