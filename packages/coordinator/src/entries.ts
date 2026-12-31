import { and, eq, inArray, isNotNull, lt, ne, not, or, sql, type SQL } from 'drizzle-orm';
import { REMINDER_ID } from './components/reminders.ts';
import type { Tx } from './host.ts';
import { crdEntries, type EntryRow } from './schema.ts';

// Who sees an entry (kb/plans/coordinator/coordinator-interactions.md「在会话里直接谈」): the two judgements
// of the Thread every layer asks, here once. At the top of src/ so that the work layer and the Components
// can import them as well as the control layer.

// For lookups by input or batch, SQLite would otherwise walk an entire Thread in seq order,
// or scan every entry of one kind. Unary + disqualifies these columns as index keys. Sort
// the few matches instead. kind is TEXT, always compared here with text parameters.
export const matchedSeq = sql<number>`+${crdEntries.seq}`;
export const matchedKind = sql<EntryRow['kind']>`+${crdEntries.kind}`;

/** The user's words said in a Worker's own session (via session), not to the Router nor through it. */
export function saidInSession(entry: Pick<EntryRow, 'kind' | 'content'>): boolean {
  return entry.kind === 'user.message' && entry.content.via === 'session';
}

export function privateSpeech(entry: Pick<EntryRow, 'kind' | 'content' | 'expects'>): boolean {
  return saidInSession(entry) && entry.expects === null;
}

/** The kinds an entry of which, expecting nothing, is the user's talk with a Worker or its reply to it. */
const HIDABLE = ['user.message', 'worker.turn_end'] as const;

/** Both forms of waiting can still change. Includes private messages, whose expects is null. */
export const waitingEntry = () => inArray(crdEntries.held, ['attachments', 'worker']);

/** The Workers something is queued for (hasWaitingInputs), all of them read once. */
export function workersWithWaitingInputs(tx: Tx, id: string): Set<string> {
  const rows = tx
    .select({
      name: sql<string | null>`case when ${crdEntries.kind} = 'system.event' then json_extract(${crdEntries.content}, '$.worker') else ${crdEntries.to} end`,
    })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, id), waitingEntry()))
    .all();
  return new Set(rows.flatMap(({ name }) => name ?? []));
}

/** Queued user messages and the queued summary request addressed to this Worker. */
export function waitingForWorker(id: string, name: string) {
  return and(
    eq(crdEntries.coordinatorId, id),
    waitingEntry(),
    or(
      eq(crdEntries.to, name),
      and(eq(crdEntries.kind, 'system.event'), sql`json_extract(${crdEntries.content}, '$.worker') = ${name}`),
    ),
  );
}

export function hasWaitingInputs(tx: Tx, id: string, name: string): boolean {
  return (
    tx.select({ seq: crdEntries.seq }).from(crdEntries).where(waitingForWorker(id, name)).limit(1).get() !== undefined
  );
}

/**
 * Words the user cancelled before they were given to anyone: nobody but the user sees them, and they count
 * for nothing said. The other reasons of dropped words do not hide them.
 */
export function cancelled(entry: Pick<EntryRow, 'held' | 'heldDetail'>): boolean {
  return entry.held === 'dropped' && entry.heldDetail?.kind === 'cancelled';
}

/** The entries not cancelled, as a condition on crd_entries. */
export function notCancelled(): SQL {
  return sql`coalesce(json_extract(${crdEntries.heldDetail}, '$.kind'), '') <> 'cancelled'`;
}

const HIDABLE_EVENTS = [
  'btw_failed',
  'worker_archived',
  'interrupt_requested',
  'input_failed',
  'input_unknown',
  'worker_idle',
  'quota_alerts_switched',
  'guidelines_changed',
  'question_decided',
] as const;

/**
 * Not there for the Router's and Workers' tools: the words said in a Worker's session and the turns only
 * they caused, including failures to deliver those inputs, words the user cancelled, idle records for
 * Workers with unfinished Tasks, the quota alerts turned on, or off with none in force, the guidelines the Router
 * changed itself, the deputy's turns, and its judgements of a group of which it took none. The host's reads show them.
 */
export function hiddenFromRouter(
  entry: Pick<EntryRow, 'kind' | 'expects' | 'content' | 'held' | 'heldDetail'>,
): boolean {
  return (
    cancelled(entry) ||
    (entry.expects === null &&
      ((HIDABLE as readonly string[]).includes(entry.kind) ||
        (entry.kind === 'system.event' &&
          (HIDABLE_EVENTS.some((event) => event === entry.content.event) ||
            (entry.content.event === 'attachment_delivery_failed' && entry.content.via === 'session')))))
  );
}

/** hiddenFromRouter as a condition on crd_entries: the entries that are there for the tools. */
export function visibleToRouter(): SQL {
  const systemEvent = and(
    eq(crdEntries.kind, 'system.event'),
    or(
      inArray(sql`coalesce(json_extract(${crdEntries.content}, '$.event'), '')`, [...HIDABLE_EVENTS]),
      sql`coalesce(json_extract(${crdEntries.content}, '$.event') = 'attachment_delivery_failed' and json_extract(${crdEntries.content}, '$.via') = 'session', 0)`,
    ),
  );
  return and(
    notCancelled(),
    or(isNotNull(crdEntries.expects), not(or(inArray(crdEntries.kind, [...HIDABLE]), systemEvent)!)),
  )!;
}

/** The Agents that read a Thread: the Router, and the Workers with full context. The other Workers read none. */
export type ThreadReader = 'router' | 'advisor';

const REMINDER_CALLS = ['set_reminder', 'cancel_reminder'];

/** A reminder, or a call that set, cancelled or returned one: they are the Router's own, not for an advisor. */
export function isReminderEntry(entry: Pick<EntryRow, 'kind' | 'content' | 'links'>): boolean {
  if (entry.kind === 'system.event') return entry.content.event === 'reminder_due';
  return (
    entry.kind === 'router.call' &&
    (REMINDER_CALLS.includes(String(entry.content.tool)) || entry.links.some((id) => REMINDER_ID.test(id)))
  );
}

/** isReminderEntry as a condition on crd_entries; a test holds the two together (test/search.test.ts). */
function reminderEntry(): SQL {
  const field = (name: string) => sql`coalesce(json_extract(${crdEntries.content}, ${'$.' + name}), '')`;
  const linked = sql`exists (select 1 from json_each(${crdEntries.links}) where value glob 'R[1-9]*' and substr(value, 2) not glob '*[^0-9]*')`;
  return or(
    and(eq(crdEntries.kind, 'system.event'), eq(field('event'), 'reminder_due')),
    and(eq(crdEntries.kind, 'router.call'), or(inArray(field('tool'), REMINDER_CALLS), linked)),
  )!;
}

/** The entries that are there for this reader, in its own Thread and in another of the project. */
export function visibleTo(reader: ThreadReader): SQL {
  return reader === 'router' ? visibleToRouter() : and(visibleToRouter(), not(reminderEntry()))!;
}

/**
 * Whether a reader who gives the entry's number gets it. A Worker's calls are there, though no list shows them
 * (listedTo): what they wrote can be read anyway, in the Task, the Artifact or the Issue. A refused one wrote
 * nothing, so it is not there.
 */
export function readableBy(reader: ThreadReader, entry: EntryRow): boolean {
  return (
    !hiddenFromRouter(entry) &&
    !(entry.kind === 'worker.call' && entry.rejected) &&
    (reader === 'router' || !isReminderEntry(entry))
  );
}

/** The entries of a Coordinator that `list` goes through, before a seq when given. */
export function listedTo(reader: ThreadReader, coordinatorId: string, beforeSeq?: number): SQL {
  return and(
    eq(crdEntries.coordinatorId, coordinatorId),
    beforeSeq === undefined ? undefined : lt(crdEntries.seq, beforeSeq),
    ne(crdEntries.kind, 'worker.call'),
    visibleTo(reader),
  )!;
}
