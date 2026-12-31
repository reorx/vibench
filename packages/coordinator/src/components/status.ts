import { and, desc, eq, lt, ne } from 'drizzle-orm';
import type { Tx } from '../host.ts';
import { type CoordinatorRow, crdEntries, type DecisionRow, type EntryRow } from '../schema.ts';
import { updateCoordinator } from '../store.ts';
import { allDecisions, recentDecisions } from './decisions.ts';
import { visibleToRouter } from '../entries.ts';

// The Status (kb/plans/coordinator/coordinator-loop.md「这一期的工具」write_status, read_status): three
// parts, goal, summary and next, kept on the coordinator, and its title. Written first all at once with
// a title; after that only the parts that change, never the title.

const STATUS_PARTS = ['goal', 'summary', 'next'] as const;
type StatusPart = (typeof STATUS_PARTS)[number];

/** The Status shows this many of the latest Decisions and entries. */
const RECENT_DECISIONS = 20;
const RECENT_ENTRIES = 10;

export interface StatusWrite {
  goal?: string;
  summary?: string;
  next?: string;
  title?: string;
}

export type StatusWritten =
  | { ok: true; parts: StatusPart[]; userTitle: string | null }
  | { ok: false; rejected: 'first'; missing: string[] }
  | { ok: false; rejected: 'nothing' }
  | { ok: false; rejected: 'title' };

export function writeStatus(tx: Tx, coordinator: CoordinatorRow, write: StatusWrite, at: string): StatusWritten {
  const parts = STATUS_PARTS.filter((part) => write[part] !== undefined);
  const first = coordinator.statusUpdatedAt === null;
  if (first) {
    const missing = [...STATUS_PARTS, 'title' as const].filter((part) => write[part] === undefined);
    if (missing.length) return { ok: false, rejected: 'first', missing };
  } else {
    if (write.title !== undefined) return { ok: false, rejected: 'title' };
    if (!parts.length) return { ok: false, rejected: 'nothing' };
  }
  const userTitle = coordinator.titleSetBy === 'user' ? coordinator.title : null;
  const title =
    first && userTitle === null && write.title !== undefined
      ? { title: write.title, titleSetBy: 'router' as const }
      : {};
  updateCoordinator(tx, coordinator.id, {
    ...Object.fromEntries(parts.map((part) => [part, write[part]])),
    ...title,
    statusUpdatedAt: at,
    updatedAt: at,
  });
  return { ok: true, parts, userTitle: first ? userTitle : null };
}

export interface StatusView {
  title: string | null;
  goal: string | null;
  summary: string | null;
  next: string | null;
  decisions: DecisionRow[];
  /** How many Decisions are before those. */
  earlierDecisions: number;
  /** null: not read (a brief has its own entries). */
  entries: EntryRow[] | null;
}

/**
 * The Status with the latest Decisions and entries. before: only entries before this seq (the Status put
 * before a batch sent to a new session, so that the batch's own words are not there twice). entries:
 * false leaves the entries out (a brief, which has its own).
 */
export function statusView(
  tx: Tx,
  coordinator: CoordinatorRow,
  options: { before?: number; entries?: boolean; allDecisions?: boolean } = {},
): StatusView {
  const decisions = options.allDecisions
    ? allDecisions(tx, coordinator.id)
    : recentDecisions(tx, coordinator.id, RECENT_DECISIONS);
  const view = {
    title: coordinator.title,
    goal: coordinator.goal,
    summary: coordinator.summary,
    next: coordinator.next,
    decisions,
    // They are numbered from 1 with no gaps, and none is ever deleted.
    earlierDecisions: decisions.length ? decisions[0]!.n - 1 : 0,
  };
  if (options.entries === false) return { ...view, entries: null };
  // Taken from those there for the tools: the words said in a Worker's session are not (entries.ts).
  const where = and(
    eq(crdEntries.coordinatorId, coordinator.id),
    ne(crdEntries.kind, 'worker.call'),
    visibleToRouter(),
  );
  const entries = tx
    .select()
    .from(crdEntries)
    .where(options.before === undefined ? where : and(where, lt(crdEntries.seq, options.before)))
    .orderBy(desc(crdEntries.seq))
    .limit(RECENT_ENTRIES)
    .all()
    .reverse();
  return { ...view, entries };
}
