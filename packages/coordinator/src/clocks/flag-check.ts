import { and, eq, inArray } from 'drizzle-orm';
import { mutedNow } from '../components/tasks.ts';
import { coordinatorRow, type Ctx, type FlagCheckLimits, flagCheckLimits } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import type { Tx } from '../host.ts';
import { crdFlags, crdTasks, type FlagRow, type TaskRow } from '../schema.ts';
import { updateCoordinator } from '../store.ts';
import type { FlagCheckContent } from '../types.ts';
import { lastLook, lookDue, workMsBetween } from './work-hours.ts';

// kb/plans/2026-12-22-coordinator-self-check.md. The open Flags are looked at once every flagCheckMs of the user's
// working time (work-hours.ts), and at no other time. A look finds the Flags nobody updated for that long and those
// whose Tasks are all finished; what it finds goes to the Router in one record, and nothing is written when it finds
// none. The next look is counted from this one either way: a Flag is not brought up the moment its last Task is done,
// while the Router may be about to close it.

type Flag = Pick<FlagRow, 'n' | 'createdAt' | 'updatedAt' | 'links' | 'checkMutedUntil'>;
type Task = Pick<TaskRow, 'n' | 'status'>;

interface FlagFound {
  n: number;
  openedAt: string;
  updatedAt: string;
  /** Not updated for flagCheckMs of working time. */
  stale: boolean;
  /** The Tasks it names, when all are done or dropped. */
  finished: Task[];
}

/** Whether to look now, the last look being at `last`. */
export const flagCheckDue = (last: string, now: string, limits: FlagCheckLimits): boolean =>
  lookDue(last, now, limits.flagCheckMs, limits);

const namedTasks = ({ links }: Pick<Flag, 'links'>) =>
  links.flatMap((ref) => (/^T[1-9]\d*$/.test(ref) ? Number(ref.slice(1)) : []));

/** What a look finds among the open Flags, in their order. tasks: at least those the Flags name. */
export function flagCheckOf(
  flags: readonly Flag[],
  tasks: readonly Task[],
  now: string,
  limits: FlagCheckLimits,
): FlagFound[] {
  const { flagCheckMs, workHours, timeZone } = limits;
  const byNumber = new Map(tasks.map((task) => [task.n, task]));
  return flags.flatMap((flag) => {
    if (mutedNow(flag, now)) return [];
    const { n, createdAt, updatedAt } = flag;
    const named = namedTasks(flag).flatMap((task) => byNumber.get(task) ?? []);
    const finished = named.every(({ status }) => status === 'done' || status === 'dropped') ? named : [];
    const stale = workMsBetween(Date.parse(updatedAt), Date.parse(now), workHours, timeZone) >= flagCheckMs;
    return stale || finished.length ? [{ n, openedAt: createdAt, updatedAt, stale, finished }] : [];
  });
}

function openFlags(tx: Tx, coordinatorId: string) {
  const f = crdFlags;
  return tx
    .select({
      n: f.n,
      canActSince: f.canActSince,
      shelvedEntry: f.shelvedEntry,
      reportedEntry: f.reportedEntry,
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
      links: f.links,
      checkMutedUntil: f.checkMutedUntil,
    })
    .from(f)
    .where(and(eq(f.coordinatorId, coordinatorId), eq(f.status, 'open')))
    .orderBy(f.n)
    .all();
}

function tasksNamed(tx: Tx, coordinatorId: string, flags: readonly Flag[]): Task[] {
  const named = [...new Set(flags.flatMap(namedTasks))];
  if (!named.length) return [];
  return tx
    .select({ n: crdTasks.n, status: crdTasks.status })
    .from(crdTasks)
    .where(and(eq(crdTasks.coordinatorId, coordinatorId), inArray(crdTasks.n, named)))
    .all();
}

export function flagCheckClock(ctx: Ctx, tx: Tx, coordinatorId: string, now: string): void {
  const row = coordinatorRow(tx, coordinatorId)!;
  const limits = flagCheckLimits(ctx, row);
  if (!flagCheckDue(lastLook(row, row.flagCheckedAt), now, limits)) return;

  updateCoordinator(tx, coordinatorId, { flagCheckedAt: now });
  const flags = openFlags(tx, coordinatorId);
  const found = flagCheckOf(flags, tasksNamed(tx, coordinatorId, flags), now, limits);
  if (!found.length) return;
  const attention = new Map(
    flags.map(
      (f) =>
        [
          f.n,
          f.reportedEntry !== null
            ? 'reported'
            : f.shelvedEntry !== null
              ? 'shelved'
              : f.canActSince
                ? 'waiting'
                : 'later',
        ] as const,
    ),
  );
  const content: FlagCheckContent = {
    event: 'flag_check',
    everyMs: limits.flagCheckMs,
    flags: found.map(({ n, finished, ...flag }) => ({
      id: 'F' + n,
      attention: attention.get(n),
      ...flag,
      finished: finished.map((task) => ({ id: 'T' + task.n, status: task.status })),
    })),
  };
  appendEntry(ctx, tx, coordinatorId, {
    at: now,
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: 'act',
    links: content.flags.map(({ id }) => id),
    content: { ...content },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}
