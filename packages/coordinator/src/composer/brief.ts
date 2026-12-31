import { entryId, entrySeq } from '../entry-id.ts';
import {
  WORKER_BRIEF_TITLES,
  WORKER_HANDBACK,
  briefBlock,
  briefWords,
  threadEntry,
  type ThreadEntry,
  type ModelsChanged,
  modelsChanged,
  preferenceChanged,
  type PreferenceView,
  briefBuiltinLine,
  briefDecisionLine,
  briefLine,
  briefMessage,
  autopilotSwitchedText,
  briefOmitted,
  deputyBriefHead,
  briefTag,
  briefTaskLine,
  composeBrief,
  routerBriefHead,
  routerBriefHistoryTitle,
  workerBriefHead,
  workerIntro,
  type BriefSection,
} from '@vibench/prompts';
import { and, asc, count, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { boardRecord, boardStatus } from '../board.ts';
import { allDecisions } from '../components/decisions.ts';
import { allFlags } from '../components/flags.ts';
import { allTasks, assignedWorkerTasks, taskNotes } from '../components/tasks.ts';
import { BRIEF_FOLD, type Ctx } from '../context.ts';
import type { Tx } from '../host.ts';
import {
  type CoordinatorRow,
  crdCoordinators,
  crdEntries,
  crdQuestions,
  crdWorkers,
  crdWorkerSessions,
  type EntryRow,
} from '../schema.ts';
import { isBuiltinCall, type RouterBuiltinCallContent } from '../types.ts';
import {
  entryText,
  answerText,
  decidedText,
  fullContextNames,
  entryBody,
  entryLine,
  ownGuidelinesText,
} from './batch.ts';
import { workerIdentity } from './first-input.ts';
import { composeDecisionRecord } from './tools.ts';
import { cut, firstSentence } from './truncate.ts';

// The brief (kb/plans/coordinator/clocks-and-recovery.md「简报」): the first input of a new session, from the
// data. Three kinds: the Router's, an advisor's, any other Worker's. Over the budget (briefBudgetChars, code
// points) the pieces get shorter in a fixed order, each kind from the earliest, until it fits; what a
// session works from (the Status, the first message, the open Tasks) never does, so a brief may stay over.
// The words are @vibench/prompts'. What is sent after the brief is not counted and not here.

export type BriefCtx = Pick<Ctx, 'host' | 'limits'>;

const points = (text: string) => Array.from(text).length;

/**
 * One piece of a part: its forms, longest first (whole, then one line or cut), or left out. count: the
 * entries it stands for, for the note of what was left out.
 */
export interface Piece {
  id: string;
  forms: string[];
  form: number;
  gone: boolean;
  count: number;
}

export interface Part {
  title: string | null;
  pieces: Piece[];
  /** The line in place of the pieces left out: how many entries, and the id of the first piece kept after them. */
  omitted?: (count: number, next: string | undefined) => string;
}

export const piece = (id: string, forms: string[], count = 1): Piece => ({ id, forms, form: 0, gone: false, count });

/** A step: this piece to this form, or left out. */
export type Step = [Part, Piece, number | 'gone'];

const NONE_POINTS = points(composeBrief({ head: [], sections: [{ title: null, items: [] }] }));

/** A part's items as composeBrief takes them: the pieces kept, the note in place of the first left out. */
function items(part: Part): string[] {
  const out: string[] = [];
  let noted = false;
  part.pieces.forEach((p, n) => {
    if (!p.gone) {
      out.push(p.forms[p.form]!);
      return;
    }
    if (noted || !part.omitted) return;
    noted = true;
    const count = part.pieces.filter((q) => q.gone).reduce((sum, q) => sum + q.count, 0);
    out.push(part.omitted(count, part.pieces.slice(n).find((q) => !q.gone)?.id));
  });
  return out;
}

/** How long a part is, kept as its pieces get shorter: a step costs its piece, not the whole part. */
class PartLength {
  private readonly part: Part;
  private readonly at = new Map<Piece, number>();
  private readonly title: number;
  /** The pieces kept: how many, and their code points. */
  private kept = 0;
  private sum = 0;
  /** The entries the pieces left out stand for, the first of those pieces, and the first kept after it. */
  private left = 0;
  private first = Infinity;
  private next = 0;

  constructor(part: Part) {
    this.part = part;
    this.title = part.title === null ? 0 : points(part.title) + 1;
    part.pieces.forEach((p, n) => {
      this.at.set(p, n);
      this.kept++;
      this.sum += points(p.forms[p.form]!);
    });
    for (const p of part.pieces) if (p.gone) this.leftOut(p);
  }

  shorten(p: Piece, to: number | 'gone'): void {
    if (to === 'gone') {
      p.gone = true;
      this.leftOut(p);
      return;
    }
    this.sum += points(p.forms[to]!) - points(p.forms[p.form]!);
    p.form = to;
  }

  get points(): number {
    const { part } = this;
    const note =
      this.first < Infinity && part.omitted ? points(part.omitted(this.left, part.pieces[this.next]?.id)) : null;
    const count = this.kept + (note === null ? 0 : 1);
    return this.title + (count ? this.sum + (note ?? 0) + count - 1 : NONE_POINTS);
  }

  private leftOut(p: Piece): void {
    const n = this.at.get(p)!;
    this.kept--;
    this.sum -= points(p.forms[p.form]!);
    this.left += p.count;
    if (n < this.first) this.first = this.next = n;
    while (this.part.pieces[this.next]?.gone) this.next++;
  }
}

/**
 * Shortens the pieces step by step until the brief, the first `free` code points not counted, is within
 * the budget, and composes it; counted: its length as kept along the way, by the rules of composeBrief (a
 * differential test holds the two together).
 */
export function fit(
  head: string[],
  parts: Part[],
  steps: Step[],
  budget: number,
  free = 0,
): { text: string; counted: number } {
  const lengths = new Map(parts.map((part) => [part, new PartLength(part)]));
  const fixed = head.reduce((sum, h) => sum + points(h), 0) + 2 * Math.max(0, head.length + parts.length - 1);
  const total = () => fixed + [...lengths.values()].reduce((sum, part) => sum + part.points, 0) - free;
  for (const [part, p, to] of steps) {
    if (total() <= budget) break;
    if (p.gone || (to !== 'gone' && (p.form >= to || to >= p.forms.length))) continue;
    lengths.get(part)!.shorten(p, to);
  }
  const text = composeBrief({
    head,
    sections: parts.map((part): BriefSection => ({ title: part.title, items: items(part) })),
  });
  return { text, counted: total() };
}

/** Each piece of the list, from the earliest, to this form or left out (the ones that already are, skipped). */
const each = (part: Part, list: Piece[], to: number | 'gone'): Step[] => list.map((p): Step => [part, p, to]);

// ---- the Router's ----

/** What of the Thread a Router's brief has: no Worker's calls, no record for the user only, no words not sent. */
const skippedCalls = new Set(['read', 'read_status', 'list', 'search', 'initial_instructions']);

const commands = [
  { name: 'overview', materials: 'get_overview_materials', write: 'write_overview' },
  { name: 'recap', materials: 'get_recap_materials', write: 'write_recap' },
];
type TraceRow = Pick<EntryRow, 'seq' | 'kind' | 'content' | 'inBatch' | 'byBatch' | 'rejected'>;

/** Keep the Thread intact. Only a command-only batch can lose its builtins and closing reply. */
export function commandTraces(rows: readonly TraceRow[]): Set<number> {
  const hidden = new Set<number>();
  const batches = new Map<number, TraceRow[]>();
  for (const row of rows) {
    const { kind, content, inBatch, byBatch, seq } = row;
    const batch = inBatch ?? byBatch;
    if (batch !== null) {
      const group = batches.get(batch) ?? [];
      group.push(row);
      batches.set(batch, group);
    }
    if (
      kind === 'user.message' &&
      !(Array.isArray(content.attachments) && content.attachments.length) &&
      commands.some((c) => content[c.name] === true && String(content.text).trim() === '/' + c.name)
    )
      hidden.add(seq);
    if (
      kind === 'router.call' &&
      !isBuiltinCall(content) &&
      commands.some((c) => content.tool === c.materials || content.tool === c.write)
    )
      hidden.add(seq);
  }
  for (const group of batches.values()) {
    const inputs = group.filter((r) => r.inBatch !== null);
    if (!inputs.length || inputs.some((r) => !hidden.has(r.seq))) continue;
    const writes = new Set<unknown>();
    let other = false;
    for (const row of group) {
      if (row.kind !== 'router.call') continue;
      if (isBuiltinCall(row.content)) hidden.add(row.seq);
      else if (hidden.has(row.seq)) {
        if (!row.rejected) writes.add(row.content.tool);
      } else if (!row.content.returned) other = true;
    }
    if (other || !inputs.every((r) => commands.some((c) => r.content[c.name] === true && writes.has(c.write))))
      continue;
    for (const row of group) if (row.kind === 'router.turn_end') hidden.add(row.seq);
  }
  return hidden;
}

function forRouter(entry: EntryRow): boolean {
  // What was so then: an idle Worker, the Tasks nobody worked on, the Flags nobody updated, the files not opened. The
  // brief says how things are now.
  const then = ['worker_idle', 'task_check', 'flag_check', 'file_check'];
  if (entry.kind === 'system.event' && then.includes(String(entry.content.event))) return false;
  if (entry.kind === 'worker.call' || entry.held !== null) return false;
  if (entry.kind === 'router.call' && !isBuiltinCall(entry.content) && skippedCalls.has(String(entry.content.tool)))
    return false;
  return entry.expects !== null || entry.kind === 'router.call' || entry.kind === 'router.turn_end';
}

function wholeEntry(
  tx: Tx,
  row: EntryRow,
  summary: ThreadEntry,
  questions: ReadonlyMap<string, string>,
  names: ReadonlySet<string>,
  limit: number,
): ThreadEntry {
  if (summary.call) return { ...summary, call: { ...summary.call, limit } };
  const fold = (text: string) => briefWords(text, BRIEF_FOLD);
  if (row.kind === 'user.answer') return { ...summary, text: answerText(row, questions, fold) };
  if (row.kind === 'router.turn_end') return { ...summary, text: fold(entryText(row)) };
  if (row.kind === 'system.event' && row.content.event === 'preference_changed')
    return { ...summary, text: preferenceChanged(row.content.preference as PreferenceView, [], true) };
  if (row.kind === 'system.event' && row.content.event === 'guidelines_changed')
    return { ...summary, text: ownGuidelinesText(row, true) };
  if (row.kind === 'system.event' && row.content.event === 'models_changed')
    return { ...summary, text: modelsChanged(row.content as unknown as ModelsChanged, true) };
  if (row.kind === 'system.event' && row.content.event === 'autopilot_switched')
    return {
      ...summary,
      text: autopilotSwitchedText(row.content.level as Parameters<typeof autopilotSwitchedText>[0], true),
    };
  if (row.kind === 'system.event' && row.content.event === 'question_decided')
    return { ...summary, text: decidedText(row, questions) };
  const text = entryBody(tx, row, limit, names, true);
  return { ...summary, text: row.kind === 'user.message' ? fold(text) : text };
}

/** Whole whatever how early: the user's words and answers, an advisor's replies. */
const kept = (entry: EntryRow, names: ReadonlySet<string>) =>
  entry.kind === 'user.message' ||
  entry.kind === 'user.answer' ||
  (entry.kind === 'worker.turn_end' && names.has(entry.from));

/**
 * The Router's brief: the Status as read_status reads it without the entries, then the Thread before
 * `before` (the batch's first entry): the latest briefRecentEntries whole, the user's words and an advisor's
 * replies whole however early, the rest one line each; built-in tool calls one after another on one line,
 * not counted among the latest. Drop older lines first and keep the user's words until last.
 */
export function routerBrief(
  ctx: BriefCtx,
  tx: Tx,
  coordinator: CoordinatorRow,
  /** deputy: for the deputy, which is sent the same brief but is not the Router. */
  options: { before?: number; deputy?: true } = {},
  initialSize = 500,
): string {
  const status = boardStatus(ctx, tx, coordinator, false, undefined, {
    entries: false,
    allDecisions: options.deputy,
    asOf: options.deputy ? options.before : undefined,
  }).text;
  const names = fullContextNames(tx, coordinator.id);
  const head = options.deputy ? deputyBriefHead(status) : routerBriefHead(status);
  const e = crdEntries;
  const where = and(
    eq(e.coordinatorId, coordinator.id),
    options.before === undefined ? undefined : lt(e.seq, options.before),
  );
  // A count from the covering kind index, including entries not eligible for the brief.
  const total = () =>
    tx
      .select({ n: count() })
      .from(e)
      .where(
        and(
          where,
          inArray(e.kind, [
            'user.message',
            'user.answer',
            'system.event',
            'router.call',
            'router.turn_end',
            'worker.message',
            'worker.turn_end',
          ]),
        ),
      )
      .get()!.n;
  for (let size = initialSize; ; size *= 2) {
    const window = briefWindow(tx, coordinator.id, where, names, size);
    const text = fitRouter(ctx, tx, window, { head, statusLength: points(status), deputy: options.deputy, total });
    if (text !== undefined)
      return options.deputy && points(text) > ctx.limits.briefBudgetChars
        ? [...text].slice(0, ctx.limits.briefBudgetChars).join('')
        : text;
  }
}

function briefWindow(tx: Tx, id: string, where: ReturnType<typeof and>, names: Set<string>, size: number) {
  const e = crdEntries;
  const tail = tx.select().from(e).where(where).orderBy(desc(e.seq)).limit(size).all().reverse();
  const partial = tail.length === size;
  const first = partial ? tail[0]!.seq : 0;
  const prefix = partial
    ? tx
        .select()
        .from(e)
        .where(and(where, lt(e.seq, first)))
        .orderBy(asc(e.seq))
        .limit(32)
        .all()
    : [];
  const through = prefix.at(-1)?.seq ?? 0;
  const gap = and(where, gt(e.seq, through), lt(e.seq, first));
  const middle: EntryRow[] = [];
  const traces: EntryRow[] = [];
  if (partial && through + 1 < first) {
    // Sorting by +seq prevents SQLite from walking the primary key for a kind lookup.
    middle.push(
      ...tx
        .select()
        .from(e)
        .where(and(gap, inArray(e.kind, ['user.message', 'user.answer'])))
        .orderBy(sql`+${e.seq}`)
        .all(),
    );
    if (names.size)
      middle.push(
        ...tx
          .select()
          .from(e)
          .where(and(gap, eq(e.kind, 'worker.turn_end'), inArray(e.from, [...names])))
          .orderBy(sql`+${e.seq}`)
          .all(),
      );
    middle.sort((a, b) => a.seq - b.seq);
    // Complete batches crossing either edge for commandTraces. +seq keeps the
    // bounds as filters: otherwise SQLite walks the entire gap by primary key.
    const batches = [...new Set([...prefix, ...tail].flatMap((row) => row.byBatch ?? []))];
    if (batches.length) {
      for (const col of [e.inBatch, e.byBatch]) {
        for (const row of tx
          .select()
          .from(e)
          .where(
            and(eq(e.coordinatorId, id), inArray(col, batches), sql`+${e.seq} > ${through} AND +${e.seq} < ${first}`),
          )
          .all())
          if (!kept(row, names) && forRouter(row)) traces.push(row);
      }
    }
  }
  const visible = [...prefix, ...middle, ...tail].filter(forRouter);
  // set_task_status is omitted too, but its side effect matters for the closing reply.
  const hidden = commandTraces([...visible, ...traces]);
  const rows = visible.filter(
    (row) =>
      !hidden.has(row.seq) &&
      !(row.kind === 'router.call' && !isBuiltinCall(row.content) && row.content.tool === 'set_task_status'),
  );
  return { id, names, rows, first, through };
}

function fitRouter(
  ctx: BriefCtx,
  tx: Tx,
  { id, names, rows, first, through }: ReturnType<typeof briefWindow>,
  {
    head,
    statusLength,
    deputy,
    total,
  }: { head: string[]; statusLength: number; deputy: boolean | undefined; total: () => number },
): string | undefined {
  const limit = ctx.limits.truncate;
  // Built-in calls one after another are one group.
  const groups: (EntryRow | EntryRow[])[] = [];
  for (const row of rows) {
    if (
      deputy &&
      row.kind === 'system.event' &&
      ['autopilot_switched', 'autopilot_report'].includes(String(row.content.event))
    )
      continue;
    const last = groups.at(-1);
    if (!isBuiltinCall(row.content)) groups.push(row);
    else if (Array.isArray(last)) last.push(row);
    else groups.push([row]);
  }
  const questions = new Map<string, string>();
  if (rows.some((row) => row.kind === 'user.answer' || row.content.event === 'question_decided')) {
    const titles = tx
      .select({ n: crdQuestions.n, question: crdQuestions.question })
      .from(crdQuestions)
      .where(eq(crdQuestions.coordinatorId, id))
      .all();
    for (const q of titles) questions.set('Q' + q.n, q.question);
  }
  const counted = groups.filter((g): g is EntryRow => !Array.isArray(g));
  const recent = new Set(counted.slice(-ctx.limits.briefRecentEntries));
  if (first && (recent.size < ctx.limits.briefRecentEntries || [...recent].some((row) => row.seq < first))) return;
  const history: Part = {
    title: routerBriefHistoryTitle(deputy ? 'advisor' : 'router'),
    pieces: [],
    omitted: (count) => briefOmitted({ what: 'entries', count }),
  };
  const calls: Piece[] = [];
  const lines: Piece[] = [];
  const advisors: Piece[] = [];
  const olderUsers: Piece[] = [];
  const users = new Set<Piece>();
  const latest: Piece[] = [];
  for (const group of groups) {
    if (Array.isArray(group)) {
      const first = group[0]!;
      const line = briefBuiltinLine({
        first: first.seq,
        last: group.at(-1)!.seq,
        tools: group.map((row) => (row.content as unknown as RouterBuiltinCallContent).tool),
      });
      const p = piece(entryId(first.seq), [line], group.length);
      history.pieces.push(p);
      calls.push(p);
      continue;
    }
    const id = entryId(group.seq);
    const summary = entryLine(tx, group, questions);
    if (!recent.has(group) && !kept(group, names)) {
      const p = piece(id, [threadEntry({ ...summary, shortened: summary.text !== entryText(group) })]);
      history.pieces.push(p);
      (group.kind === 'router.call' ? calls : lines).push(p);
      continue;
    }
    const full = wholeEntry(tx, group, summary, questions, names, limit);
    const whole = threadEntry(full);
    const line = threadEntry({ ...summary, shortened: full.text !== summary.text });
    const p = piece(id, points(line) < points(whole) ? [whole, line] : [whole]);
    history.pieces.push(p);
    if (group.kind === 'user.message' || group.kind === 'user.answer') users.add(p);
    if (recent.has(group)) latest.push(p);
    else if (users.has(p)) olderUsers.push(p);
    else advisors.push(p);
  }
  // Reserve a contiguous suffix, counting even user entries against its allowance.
  let remaining = (ctx.limits.briefBudgetChars - statusLength) / 2;
  let start = latest.length;
  while (start > 0) {
    remaining -= points(latest[start - 1]!.forms[0]!);
    if (remaining < 0) break;
    start--;
  }
  const other = (p: Piece) => !users.has(p);
  const steps = [
    ...each(history, calls, 'gone'),
    ...each(history, lines, 'gone'),
    ...each(history, advisors, 1),
    ...each(history, latest.slice(0, start).filter(other), 1),
    ...each(history, olderUsers, 1),
    ...each(history, latest.slice(start).filter(other), 1),
    ...each(history, [...advisors, ...latest.filter(other)], 'gone'),
    ...each(
      history,
      latest.filter((p) => users.has(p)),
      1,
    ),
    ...each(history, [...users], 'gone'),
  ];
  const fitHistory = () => fit(head, [history], steps, ctx.limits.briefBudgetChars).text;
  const text = fitHistory();
  const omitted = history.pieces.find((p) => p.gone);
  if (!first && !omitted) return text;
  // A regular line from the tail has gone: all earlier ordinary lines and calls
  // must go too. The prefix pins down the exact position of the first omission.
  if (first && (!lines.some((p) => p.gone && entrySeq(p.id)! >= first) || !omitted || entrySeq(omitted.id)! > through))
    return;
  const n = total();
  if (first) {
    // The old count is between the number dropped here and n. If even the longest
    // possible note leaves the same pieces, no unread row can change the cut.
    const forms = history.pieces.map((p) => (p.gone ? -1 : p.form));
    for (const p of history.pieces) {
      p.gone = false;
      p.form = 0;
    }
    history.omitted = () => briefOmitted({ what: 'entries', count: n });
    fitHistory();
    if (history.pieces.some((p, i) => (p.gone ? -1 : p.form) !== forms[i])) return;
  }
  const shown = history.pieces.reduce((sum, p) => sum + (p.gone ? 0 : p.count), 0);
  history.omitted = () => briefOmitted({ what: 'entries', count: n - shown });
  return composeBrief({ head, sections: [{ title: history.title, items: items(history) }] });
}

// ---- a Worker's ----

export interface WorkerBriefOptions {
  /** The suffix of the tag for whole pieces (the caller's: brief-<suffix>). */
  suffix: string;
  /** Messages not to list (their seq): those sent after the brief as written, and the one being sent now. */
  exclude?: ReadonlySet<number>;
  /** Messages that were not delivered (their seq), marked so; the caller reads that from the sessions. */
  undelivered?: ReadonlySet<number>;
}

const OPEN = new Set(['todo', 'doing', 'submitted']);

/**
 * A Worker's brief. It begins as its first input did (who it is, the other Workers; not counted, never
 * shortened). An advisor's: the messages sent to it, the Status, the open Flags, the open Tasks, the
 * Decisions, the done and dropped Tasks, its replies. Any other's: its open Tasks, the messages sent to it,
 * its last reply.
 */
export function workerBrief(
  ctx: BriefCtx,
  tx: Tx,
  coordinatorId: string,
  name: string,
  options: WorkerBriefOptions,
): string {
  const worker = tx
    .select()
    .from(crdWorkers)
    .where(and(eq(crdWorkers.coordinatorId, coordinatorId), eq(crdWorkers.name, name)))
    .get();
  const coordinator = tx.select().from(crdCoordinators).where(eq(crdCoordinators.id, coordinatorId)).get();
  if (!worker || !coordinator) throw new Error(`no Worker ${name} in ${coordinatorId}`);
  const limit = ctx.limits.truncate;
  const { identity, others } = workerIdentity(tx, coordinatorId, ctx.host, worker);
  const intro = workerIntro(identity, others);
  const free = points(intro.join('\n\n')) + 2;
  const { fullContext } = worker;

  const sessions = tx
    .select({ sessionId: crdWorkerSessions.sessionId })
    .from(crdWorkerSessions)
    .where(and(eq(crdWorkerSessions.coordinatorId, coordinatorId), eq(crdWorkerSessions.name, name)))
    .all()
    .map((s) => s.sessionId);
  const said = sessions.length
    ? tx
        .select()
        .from(crdEntries)
        .where(and(eq(crdEntries.coordinatorId, coordinatorId), inArray(crdEntries.inputSession, sessions)))
        .orderBy(asc(crdEntries.seq))
        .all()
        // The wait checks are about tasks a new session does not have.
        .filter((e) => !options.exclude?.has(e.seq) && e.content.event !== 'worker_wait_check')
    : [];
  const replies = tx
    .select()
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, coordinatorId),
        eq(crdEntries.kind, 'worker.turn_end'),
        eq(crdEntries.from, name),
      ),
    )
    .orderBy(asc(crdEntries.seq))
    .all();
  const messageText = (e: EntryRow) => {
    if (e.kind === 'system.event' && e.content.event === 'handed_back' && e.content.summary !== false)
      return WORKER_HANDBACK;
    if (e.kind !== 'router.call') return entryBody(tx, e, limit);
    const args = (e.content.args ?? {}) as { message?: unknown; task?: unknown };
    return briefMessage(String(args.message ?? ''), args.task === undefined ? undefined : String(args.task));
  };
  const words = new Map(said.map((e) => [e.seq, messageText(e)]));
  // A Task or a Flag is what the session works from: as read reads it, but not cut (it can be long).
  const record = (key: string) => boardRecord(ctx, tx, coordinatorId, key, Number.POSITIVE_INFINITY)?.text ?? key;
  const tasks = fullContext
    ? allTasks(tx, coordinatorId)
    : assignedWorkerTasks(tx, coordinatorId, name).map((t) => allTasks(tx, coordinatorId).find((r) => r.n === t.n)!);
  const records = new Map(tasks.map((t) => [`T${t.n}`, record(`T${t.n}`)]));
  const flags = fullContext ? allFlags(tx, coordinatorId).filter((f) => f.status === 'open') : [];
  const flagRecords = new Map(flags.map((f) => [`F${f.n}`, record(`F${f.n}`)]));
  const decisions = fullContext ? allDecisions(tx, coordinatorId) : [];
  const decisionRecords = new Map(decisions.map((d) => [`D${d.n}`, composeDecisionRecord(tx, d, limit).text]));
  const replyTexts = new Map(replies.map((e) => [e.seq, String(e.content.reply ?? '')]));
  const tag = briefTag(options.suffix, [
    ...words.values(),
    ...replyTexts.values(),
    ...records.values(),
    ...flagRecords.values(),
    ...decisionRecords.values(),
  ]);

  // The messages: the first (open_worker) whole always; the others whole, to a line, then left out.
  const messages: Part = {
    title: WORKER_BRIEF_TITLES.messages(tag),
    pieces: [],
    omitted: (count) => briefOmitted({ what: 'messages', count }),
  };
  const movable: Piece[] = [];
  for (const e of said) {
    const id = entryId(e.seq);
    const undelivered = options.undelivered?.has(e.seq) ?? false;
    const whole = briefBlock(tag, { id, from: e.from, at: e.at, undelivered }, words.get(e.seq)!);
    if (e.kind === 'router.call' && e.content.tool === 'open_worker') {
      messages.pieces.push(piece(id, [whole]));
      continue;
    }
    const p = piece(id, [whole, briefLine({ id, from: e.from, text: firstSentence(words.get(e.seq)!), undelivered })]);
    messages.pieces.push(p);
    movable.push(p);
  }
  const block = (key: string, text: string) => briefBlock(tag, { id: key }, text);
  const openTasks = tasks.filter((t) => OPEN.has(t.status));
  const head = workerBriefHead(intro);

  if (!fullContext) {
    const own: Part = {
      title: WORKER_BRIEF_TITLES.tasks,
      pieces: openTasks.map((t) => piece(`T${t.n}`, [block(`T${t.n}`, records.get(`T${t.n}`)!)])),
    };
    const last = replies.at(-1);
    const reply: Part = { title: WORKER_BRIEF_TITLES.reply(tag), pieces: [] };
    if (last) {
      const text = replyTexts.get(last.seq)!;
      const header = { id: entryId(last.seq), from: name, at: last.at };
      reply.pieces.push(
        piece(entryId(last.seq), [briefBlock(tag, header, text), briefBlock(tag, header, cut(text, limit))]),
      );
    }
    const steps = [...each(messages, movable, 1), ...each(messages, movable, 'gone'), ...each(reply, reply.pieces, 1)];
    return fit(head, [own, messages, reply], steps, ctx.limits.briefBudgetChars, free).text;
  }

  const status: Part = { title: null, pieces: [piece('status', [boardStatus(ctx, tx, coordinator, true).text])] };
  const flagPart: Part = {
    title: WORKER_BRIEF_TITLES.flags,
    pieces: flags.map((f) => piece(`F${f.n}`, [block(`F${f.n}`, flagRecords.get(`F${f.n}`)!)])),
  };
  const openPart: Part = {
    title: WORKER_BRIEF_TITLES.openTasks,
    pieces: openTasks.map((t) => piece(`T${t.n}`, [block(`T${t.n}`, records.get(`T${t.n}`)!)])),
  };
  const decisionPart: Part = {
    title: WORKER_BRIEF_TITLES.decisions,
    pieces: decisions.map((d) =>
      piece(`D${d.n}`, [
        block(`D${d.n}`, decisionRecords.get(`D${d.n}`)!),
        briefDecisionLine({ id: `D${d.n}`, text: firstSentence(d.chose) }),
      ]),
    ),
    omitted: (count) => briefOmitted({ what: 'decisions', count }),
  };
  const closedPart: Part = {
    title: WORKER_BRIEF_TITLES.closedTasks,
    pieces: tasks
      .filter((t) => !OPEN.has(t.status))
      .map((t) =>
        piece(`T${t.n}`, [
          block(`T${t.n}`, records.get(`T${t.n}`)!),
          briefTaskLine({
            id: `T${t.n}`,
            status: t.status,
            title: firstSentence(t.title),
            note: taskNotes(tx, coordinatorId, t.n, 1)[0]?.text
              ? firstSentence(taskNotes(tx, coordinatorId, t.n, 1)[0]!.text)
              : null,
          }),
        ]),
      ),
  };
  // Its replies: the latest briefRecentEntries whole (never shortened), the earlier one line each, left out first.
  const recentFrom = Math.max(0, replies.length - ctx.limits.briefRecentEntries);
  const replyPart: Part = {
    title: WORKER_BRIEF_TITLES.replies(tag),
    pieces: replies.map((e, n) => {
      const id = entryId(e.seq);
      const text = replyTexts.get(e.seq)!;
      const line = briefLine({ id, from: name, text: firstSentence(text) });
      return piece(id, n >= recentFrom ? [briefBlock(tag, { id, from: name, at: e.at }, text)] : [line]);
    }),
    omitted: (count) => briefOmitted({ what: 'replies', count }),
  };
  const steps = [
    ...each(closedPart, closedPart.pieces, 1),
    ...each(replyPart, replyPart.pieces.slice(0, recentFrom), 'gone'),
    ...each(messages, movable, 1),
    ...each(messages, movable, 'gone'),
    ...each(decisionPart, decisionPart.pieces, 1),
    ...each(decisionPart, decisionPart.pieces, 'gone'),
  ];
  return fit(
    head,
    [messages, status, flagPart, openPart, decisionPart, closedPart, replyPart],
    steps,
    ctx.limits.briefBudgetChars,
    free,
  ).text;
}
