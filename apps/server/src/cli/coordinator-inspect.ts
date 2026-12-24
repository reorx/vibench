// Looks back at a Coordinator as a whole: its models, Router and Worker sessions with what they cost, the
// Questions, files to review, Tasks and Decisions, and the flow of calls between them in time order. Reads only, the server
// may be running. One session in detail is `session-inspect.ts`; this prints the commands for it.
//
//   bun src/cli/coordinator-inspect.ts                          the Coordinators, newest first
//   bun src/cli/coordinator-inspect.ts <id | page url> [summary | flow | thread] [options]
//
//   summary   (default) the snapshot of models, sessions and cost, Router batches and attempts, Questions,
//             the files the user was asked to review, Tasks, Decisions, Flags, then what is worth a look and the commands to look closer
//   flow      everything in time order: batches made, attempts started and ended, Worker sessions opened
//             and closed, every Thread entry with the batch it went into (→B3) or came from (B3.1)
//
//   thread    all Thread entries in full, with delivery attempts and local times
//   --short        thread: fold long messages and show other entries on one line
//   --who <name>   flow/thread: only entries from, to or linking this Worker, and its sessions
//   --seq 10-20    flow/thread: only these Thread entries: 10-20, 10-, 10
//   --max n        characters shown of an entry, 160 by default
//   --full         flow: each entry's whole content after its line
//   --json         everything read, as one JSON object (summary) or one per line (flow)
//   --db <path>    the database, $VIBENCH_DB_PATH or data/dev.sqlite by default
//   --device-db <path>  the device's store the sessions' cost is read from (their events are only on their
//                  device); found on this machine when not given, see session-inspect.ts. A session whose
//                  store cannot be read shows no cost and says why.

import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  inspectionColumns,
  threadLines,
  type ArtifactRow,
  type AssignmentRow,
  type AttemptRow,
  type BatchRow,
  type CoordinatorRow,
  crdArtifacts,
  crdAssignments,
  crdBatchAttempts,
  crdBatches,
  crdCoordinators,
  crdDecisions,
  crdEntries,
  crdFlags,
  crdQuestions,
  crdReviews,
  crdRouterSessions,
  crdTasks,
  crdWorkerSessions,
  crdWorkers,
  pageCounts,
  type DecisionRow,
  type EntryRow,
  type FlagRow,
  type MessageReview,
  type QuestionAnswer,
  type QuestionRow,
  type ReviewRow,
  type TaskRow,
  type WorkerRow,
} from '@vibench/coordinator';
import { asReplicaSessions } from '@vibench/sessions';
import { asc, desc, eq, getTableName, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { type Db, openDatabaseReadOnly } from '../db/client.ts';
import { type PageKind, pageKind, type PageMark, type PageResult, WORKER_ROLES } from '@vibench/prompts';
import { createDeviceReader, type DeviceReader, parseRange } from './session-inspect.ts';

const DEFAULT_DB_PATH = join(import.meta.dirname, '..', '..', 'data', 'dev.sqlite');
const DEFAULT_MAX_CHARS = 160;

/** A Router or Worker session, with what the sessions package and claude's results say about it. */
export interface SessionView {
  kind: 'router' | 'worker';
  /** `Router` or the Worker's name. */
  name: string;
  /** Which of its sessions, from 1. */
  n: number;
  role: string | null;
  sessionId: string;
  agent: string | null;
  model: string | null;
  effort: string | null;
  status: string | null;
  endReason: string | null;
  turns: number | null;
  /** Tokens in context when last measured. */
  contextTokens: number | null;
  /** USD from claude's results; null when there are none (Codex) or they could not be read (costNote). */
  cost: number | null;
  /** Why the cost could not be read: the session's events are on a device this machine has no store of. */
  costNote: string | null;
  /** Claude worked after its last result: that turn's cost is not counted. */
  lastTurnCut: boolean;
  startedAt: string;
  endedAt: string | null;
}

export interface Inspection {
  coordinator: CoordinatorRow;
  sessions: SessionView[];
  workers: WorkerRow[];
  entries: EntryRow[];
  batches: BatchRow[];
  attempts: AttemptRow[];
  questions: QuestionRow[];
  artifacts: ArtifactRow[];
  /** Where each file the user was asked to review, or commented on, stands now. */
  reviews: ReviewRow[];
  tasks: TaskRow[];
  assignments: AssignmentRow[];
  decisions: DecisionRow[];
  flags: FlagRow[];
  /** What is worth a look, as sentences. */
  signals: string[];
}

/**
 * Claude's `total_cost_usd` adds up over a process; a restarted process starts again from zero. The cost
 * of a session is the last total of each run. `null` marks where a process started (`session.started`):
 * a new run can begin above the last total, so a drop alone does not find every restart.
 */
export function runCost(totals: readonly (number | null)[]): number {
  let sum = 0;
  let last = 0;
  for (const total of totals) {
    if (total === null || total < last) {
      sum += last;
      last = 0;
    }
    if (total !== null) last = total;
  }
  return sum + last;
}

/** A Coordinator's ID, or the one in the page address the user pasted. */
export function coordinatorIdOf(text: string): string {
  const id = /\bcrd_[0-9A-Za-z]+/.exec(text)?.[0];
  if (!id) throw new Error(`${text} 不是 Coordinator 的 ID 或页面地址`);
  return id;
}

// ---- reading ----

/** `devices` is where the sessions' events are; without it no cost is read. */
export function readInspection(db: Db, id: string, devices?: DeviceReader, path = DEFAULT_DB_PATH): Inspection {
  const coordinator = db
    .select(inspectionColumns(db, crdCoordinators))
    .from(crdCoordinators)
    .where(eq(crdCoordinators.id, id))
    .get();
  if (!coordinator) throw missing(id, path);
  const workers = db
    .select(inspectionColumns(db, crdWorkers))
    .from(crdWorkers)
    .where(eq(crdWorkers.coordinatorId, id))
    .orderBy(asc(crdWorkers.createdAt))
    .all();
  const routerSessions = db
    .select(inspectionColumns(db, crdRouterSessions))
    .from(crdRouterSessions)
    .where(eq(crdRouterSessions.coordinatorId, id))
    .orderBy(asc(crdRouterSessions.n))
    .all();
  const workerSessions = db
    .select(inspectionColumns(db, crdWorkerSessions))
    .from(crdWorkerSessions)
    .where(eq(crdWorkerSessions.coordinatorId, id))
    .orderBy(asc(crdWorkerSessions.startedAt))
    .all();
  const roles = new Map(workers.map((worker) => [worker.name, worker.role]));
  const sessions = [
    ...routerSessions.map((row) => ({ kind: 'router' as const, name: 'Router', role: null, ...row })),
    ...workerSessions.map((row) => ({ kind: 'worker' as const, role: roles.get(row.name) ?? null, ...row })),
  ].map((row) => sessionView(db, row, devices));

  const inspection: Omit<Inspection, 'signals'> = {
    coordinator,
    sessions,
    workers,
    entries: db
      .select(inspectionColumns(db, crdEntries))
      .from(crdEntries)
      .where(eq(crdEntries.coordinatorId, id))
      .orderBy(asc(crdEntries.seq))
      .all(),
    batches: db
      .select(inspectionColumns(db, crdBatches))
      .from(crdBatches)
      .where(eq(crdBatches.coordinatorId, id))
      .orderBy(asc(crdBatches.n))
      .all(),
    attempts: db
      .select(inspectionColumns(db, crdBatchAttempts))
      .from(crdBatchAttempts)
      .where(eq(crdBatchAttempts.coordinatorId, id))
      .orderBy(asc(crdBatchAttempts.batch), asc(crdBatchAttempts.n))
      .all(),
    questions: db
      .select(inspectionColumns(db, crdQuestions))
      .from(crdQuestions)
      .where(eq(crdQuestions.coordinatorId, id))
      .orderBy(asc(crdQuestions.n))
      .all(),
    artifacts: db
      .select(inspectionColumns(db, crdArtifacts))
      .from(crdArtifacts)
      .where(eq(crdArtifacts.coordinatorId, id))
      .orderBy(asc(crdArtifacts.n), asc(crdArtifacts.version))
      .all(),
    reviews: reviewRows(db, id),
    tasks: db
      .select(inspectionColumns(db, crdTasks))
      .from(crdTasks)
      .where(eq(crdTasks.coordinatorId, id))
      .orderBy(asc(crdTasks.n))
      .all(),
    assignments: db
      .select(inspectionColumns(db, crdAssignments))
      .from(crdAssignments)
      .where(eq(crdAssignments.coordinatorId, id))
      .orderBy(asc(crdAssignments.entry))
      .all(),
    decisions: db
      .select(inspectionColumns(db, crdDecisions))
      .from(crdDecisions)
      .where(eq(crdDecisions.coordinatorId, id))
      .orderBy(asc(crdDecisions.n))
      .all(),
    flags: db
      .select(inspectionColumns(db, crdFlags))
      .from(crdFlags)
      .where(eq(crdFlags.coordinatorId, id))
      .orderBy(asc(crdFlags.n))
      .all(),
  };
  return { ...inspection, signals: signalsOf(inspection) };
}

/** Empty on a database from before the table (live, not upgraded yet). */
function reviewRows(db: Db, id: string): ReviewRow[] {
  if (!db.get(sql`select 1 from sqlite_schema where name = ${getTableName(crdReviews)}`)) return [];
  return db.select().from(crdReviews).where(eq(crdReviews.coordinatorId, id)).orderBy(asc(crdReviews.n)).all();
}

function sessionView(
  db: Db,
  row: {
    kind: 'router' | 'worker';
    name: string;
    n: number;
    role: string | null;
    sessionId: string;
    startedAt: string;
    endedAt: string | null;
  },
  devices: DeviceReader | undefined,
): SessionView {
  // The server's copy of the session's row. Its events, where the cost is (costOf), are on its device.
  const session = db
    .select(inspectionColumns(db, asReplicaSessions))
    .from(asReplicaSessions)
    .where(eq(asReplicaSessions.id, row.sessionId))
    .get();
  const { cost, lastTurnOpen, note } = deviceCost(devices, row.sessionId);
  const context = session?.contextUsage as { usedTokens?: number } | null | undefined;
  return {
    ...row,
    agent: session?.agent ?? null,
    model: session?.model ?? null,
    effort: session?.effort ?? null,
    status: session?.status ?? null,
    endReason: session?.endReason ?? null,
    turns: session?.turnCount ?? null,
    contextTokens: context?.usedTokens ?? null,
    cost,
    costNote: note,
    lastTurnCut: lastTurnOpen,
  };
}

/** The cost in the events the session's device stored, or why they could not be read. */
function deviceCost(
  devices: DeviceReader | undefined,
  sessionId: string,
): { cost: number | null; lastTurnOpen: boolean; note: string | null } {
  const unread = (note: string) => ({ cost: null, lastTurnOpen: false, note });
  if (!devices) return unread('没有读设备库');
  const found = devices.store(sessionId);
  if (!found.ok) return unread(found.reason);
  const rows = found.value.db.$client
    .prepare(
      `select name, json_extract(payload, '$.message.type') as type,
              json_extract(payload, '$.message.total_cost_usd') as total
       from as_events where session_id = ? and name in ('session.message', 'session.started') order by seq`,
    )
    .all(sessionId) as unknown as CostEvent[];
  const cleaned = rows.length === 0 ? devices.cleaned(sessionId) : null;
  if (cleaned) return unread(cleaned);
  return { ...costOf(rows), note: null };
}

/** A session's session.message or session.started event, as costOf reads it. */
export interface CostEvent {
  name: string;
  /** The message's type (result, assistant …); null for session.started. */
  type: string | null;
  /** The result's total_cost_usd. */
  total: number | null;
}

/** claude's results in a session's events, in order: the cost, and whether it went on working after the last one. */
export function costOf(rows: readonly CostEvent[]): { cost: number | null; lastTurnOpen: boolean } {
  const results = rows.filter((row) => row.type === 'result' && typeof row.total === 'number');
  const totals = rows.flatMap((row) =>
    row.name === 'session.started' ? [null] : row.type === 'result' && typeof row.total === 'number' ? [row.total] : [],
  );
  const lastResult = rows.findLastIndex((row) => row.type === 'result');
  const lastTurnOpen = rows.slice(lastResult + 1).some((row) => row.type === 'assistant');
  return { cost: results.length ? runCost(totals) : null, lastTurnOpen };
}

export function listCoordinators(db: Db, limit = 20): string {
  const rows = db
    .select(inspectionColumns(db, crdCoordinators))
    .from(crdCoordinators)
    .orderBy(desc(crdCoordinators.createdAt))
    .limit(limit)
    .all();
  if (rows.length === 0) return '没有 Coordinator';
  const ids = rows.map((row) => row.id);
  const count = (table: typeof crdWorkers | typeof crdEntries) =>
    new Map(
      (
        db.select({ id: table.coordinatorId }).from(table).where(inArray(table.coordinatorId, ids)).all() as {
          id: string;
        }[]
      ).reduce((map, { id }) => map.set(id, (map.get(id) ?? 0) + 1), new Map<string, number>()),
    );
  const workers = count(crdWorkers);
  const entries = count(crdEntries);
  return table(
    ['ID', '创建', '状态', 'Router', 'Worker', 'entry', '标题'],
    rows.map((row) => [
      row.id,
      dateTime(row.createdAt),
      row.status,
      row.routerState,
      String(workers.get(row.id) ?? 0),
      String(entries.get(row.id) ?? 0),
      row.title ?? '',
    ]),
  );
}

// ---- what is worth a look ----

function signalsOf(i: Omit<Inspection, 'signals'>): string[] {
  const signals: string[] = [];
  const bySeq = new Map(i.entries.map((entry) => [entry.seq, entry]));

  // Questions asked together but answered one by one: each answer wakes the Router on its own.
  const askedIn = new Map<number, QuestionRow[]>();
  for (const question of i.questions) {
    const batch = bySeq.get(question.askedEntry)?.byBatch;
    if (batch != null) askedIn.set(batch, [...(askedIn.get(batch) ?? []), question]);
  }
  for (const [batch, questions] of askedIn) {
    if (questions.length < 2) continue;
    const answeredIn = [
      ...new Set(
        questions.flatMap((question) =>
          i.entries
            .filter(
              (entry) =>
                entry.kind === 'user.answer' && entry.links.includes(`Q${question.n}`) && entry.inBatch != null,
            )
            .map((entry) => entry.inBatch!),
        ),
      ),
    ].sort((a, b) => a - b);
    if (answeredIn.length > 1)
      signals.push(
        `${questions.map((q) => `Q${q.n}`).join('、')} 在 B${batch} 里一起提出，回答分 ${answeredIn.length} 次送达（${answeredIn.map((n) => `B${n}`).join('、')}），Router 多跑了 ${answeredIn.length - 1} 个回合`,
      );
  }

  const unanswered = i.attempts.filter((attempt) => attempt.outcome !== null && attempt.outcome !== 'replied');
  if (unanswered.length)
    signals.push(
      `没有回复的尝试 ${unanswered.length} 次：${unanswered.map((a) => `B${a.batch}.${a.n} ${a.outcome}${a.reason ? `（${a.reason}）` : ''}`).join('、')}`,
    );

  const rejected = i.entries.filter((entry) => entry.rejected);
  if (rejected.length)
    signals.push(`被拒绝的调用 ${rejected.length} 次：${rejected.map((e) => `E:${e.seq} ${toolOf(e)}`).join('、')}`);

  // advisor says how a Worker works, not what it does; verify, review and the rest name the activity.
  for (const worker of i.workers)
    if (worker.fullContext && worker.role && worker.name.split('-').includes(worker.role))
      signals.push(`${worker.name} 的名字里带着 role（${worker.role}），没有说它在做什么`);

  const cut = i.sessions.filter((session) => session.lastTurnCut && session.status === 'ended');
  if (cut.length)
    signals.push(`${cut.length} 条会话停在回合中间，花费不全：${cut.map((s) => `${s.name} #${s.n}`).join('、')}`);
  return signals;
}

// ---- summary ----

export function formatSummary(i: Inspection, db?: string, deviceDb?: string): string {
  const c = i.coordinator;
  const out: string[] = [];
  out.push(`Coordinator ${c.id}「${c.title ?? ''}」`);
  out.push(`  ${c.status} · Router ${c.routerState}（自 ${time(c.routerStateSince)}）· 模式 ${c.routerMode}`);
  out.push(`  ${c.hostTag} · ${c.deviceId} · ${c.cwd}`);
  out.push(
    `  创建 ${dateTime(c.createdAt)} · 最后变化 ${time(c.updatedAt)}${c.endedAt ? ` · end ${time(c.endedAt)}` : ''}`,
  );
  if (c.goal) out.push(`  目标：${c.goal}`);
  if (c.summary) out.push(`  现状：${c.summary}`);
  if (c.next) out.push(`  下一步：${c.next}`);

  // What each role runs on now: its own where it has a key, else the Worker's (`default`).
  out.push('', '各 role 的默认（现在的快照，只用于之后开的会话）');
  out.push(
    indent(
      table(
        ['role', 'agent', 'model', 'effort', ''],
        [
          ...new Set([
            'router',
            'default',
            ...(c.preference?.roles.map((r) => r.name) ?? WORKER_ROLES),
            ...Object.keys(c.defaults),
          ]),
        ].map((role) => {
          const own = c.defaults[role];
          const choice = own ?? c.defaults.default;
          return [role, choice.agent, choice.model ?? '-', choice.effort ?? '-', own ? '' : '跟着 Worker'];
        }),
      ),
    ),
  );

  out.push('', '会话和花费');
  const rows = i.sessions.map((s) => [
    `${s.name} #${s.n}`,
    s.role ?? '-',
    s.model ?? '-',
    s.effort ?? '-',
    s.turns === null ? '-' : String(s.turns),
    s.contextTokens === null ? '-' : `${Math.round(s.contextTokens / 1000)}k`,
    s.cost === null ? '-' : usd(s.cost),
    `${time(s.startedAt)}–${s.endedAt ? time(s.endedAt) : '…'}`,
    s.sessionId,
    s.lastTurnCut ? (s.status === 'ended' ? '最后一个回合没跑完，没算进去' : '回合进行中') : '',
  ]);
  out.push(indent(table(['会话', 'role', 'model', 'effort', '回合', 'context', '花费', '时间', 'ID', ''], rows)));
  const total = i.sessions.reduce((sum, s) => sum + (s.cost ?? 0), 0);
  const unread = Map.groupBy(
    i.sessions.filter((s) => s.costNote !== null),
    (s) => s.costNote!,
  );
  out.push(`  合计 ${usd(total)}（只含 claude 报告了花费的回合${unread.size ? '，不含下列读不到花费的会话' : ''}）`);
  for (const [reason, sessions] of unread)
    out.push(`  花费读不到（${sessions.map((s) => `${s.name} #${s.n}`).join('、')}）：${reason}`);

  const replied = i.attempts.filter((a) => a.outcome === 'replied').length;
  const outcomes = countBy(i.attempts.map((a) => a.outcome ?? 'open'));
  out.push(
    '',
    `Router：${i.batches.length} 个 batch，${i.attempts.length} 次尝试（${outcomes}；重试 ${i.attempts.filter((a) => a.n > 1).length}）`,
  );
  const inputs = i.entries.filter((e) => e.inBatch != null);
  out.push(`  batch 里的 entry：${countBy(inputs.map((e) => e.kind))}`);
  if (replied !== i.attempts.length) out.push(`  回复了的 ${replied} 次`);

  out.push('', `Question：${i.questions.length} 个`);
  const entryTimes = new Map(i.entries.map((e) => [e.seq, e.at]));
  for (const q of i.questions) {
    const sent = q.askedEntry !== q.proposedEntry;
    const askedAt = sent && q.proposedEntry != null ? (entryTimes.get(q.askedEntry) ?? q.createdAt) : q.createdAt;
    const waited = !sent ? '还没发给你' : q.status === 'open' ? '还在等' : `等了 ${span(askedAt, q.statusSince)}`;
    const answer =
      q.status === 'skipped'
        ? '，没回答'
        : q.answer
          ? `，答「${[q.answer.option, q.answer.text].filter(Boolean).join(' / ')}」`
          : '';
    const cancelled = q.status === 'cancelled' ? `，${q.cancelledBy} 取消：${q.cancelReason ?? ''}` : '';
    out.push(
      `  Q${q.n} ${q.status}  ${time(askedAt)} 提于 E:${q.askedEntry}${q.forWorker ? `（为 ${q.forWorker}）` : ''}，${waited}${answer}${cancelled}`,
    );
    out.push(`     ${q.question}`);
  }

  if (i.reviews.length) out.push('', `请用户审阅过或用户提过意见的文件：${i.reviews.length} 个`);
  for (const { n, version, state, stateEntry, requestEntry } of i.reviews) {
    const file = i.artifacts.find((a) => a.n === n && a.version === version);
    const asked = requestEntry === null || requestEntry === stateEntry ? '' : `，请求在 E:${requestEntry}`;
    out.push(`  A${n}-${version} ${state.padEnd(9)} ${file?.title ?? ''}（E:${stateEntry}${asked}）`);
    if (file?.forUser) out.push(`     要看什么：${file.forUser}`);
  }

  const pages = i.artifacts.filter((a) => a.page && !i.artifacts.some((b) => b.n === a.n && b.version > a.version));
  for (const [kind, name] of PAGE_NAMES) {
    const ofKind = pages.filter(({ page }) => pageKind(page!) === kind);
    if (ofKind.length) out.push('', `${name}：${ofKind.length} 份`);
    for (const { n, version, title, worker, page, pageChecks } of ofKind) {
      out.push(`  A${n}-${version} ${pageBrief(page!)}  ${title}（${worker}）`);
      const marks = pageChecks?.unmatched ?? [];
      if (marks.length) out.push(`     页上标着没核对上：${marks.map(markBrief).join('、')}`);
    }
  }

  out.push('', `Task：${i.tasks.length} 个`);
  const muted = (row: { checkMutedUntil: string | null; checkMuteReason: string | null }) =>
    row.checkMutedUntil ? `（检查静音到 ${row.checkMutedUntil}：${row.checkMuteReason}）` : '';
  const reported = (f: FlagRow) =>
    f.reportedEntry == null ? '' : ` 已报告处理 E:${f.reportedEntry}${f.reportChecking ? '，正在验证' : ''}`;
  for (const t of i.tasks) {
    const who = [...new Set(i.assignments.filter((a) => a.task === t.n).map((a) => a.worker))];
    out.push(
      `  T${t.n} ${t.status.padEnd(9)} ${t.title}${who.length ? `  ← ${who.join('、')}` : ''}${t.droppedReason ? `（${t.droppedReason}）` : ''}${muted(t)}`,
    );
  }
  if (i.decisions.length)
    out.push('', `Decision：${i.decisions.length} 个`, ...i.decisions.map((d) => `  D${d.n} ${d.chose}`));
  if (i.flags.length)
    out.push(
      '',
      `Flag：${i.flags.length} 个`,
      ...i.flags.map((f) => `  F${f.n} ${f.status}${f.blocking ? ' blocking' : ''}${reported(f)} ${f.title}${muted(f)}`),
    );

  out.push('', '值得看的');
  out.push(...(i.signals.length ? i.signals.map((s) => `  - ${s}`) : ['  无']));

  const dbArg = `${db ? ` --db ${db}` : ''}${deviceDb ? ` --device-db ${deviceDb}` : ''}`;
  out.push('', '接着看（在 apps/server 里）');
  out.push(`  pnpm coordinator:inspect ${c.id} thread --short${dbArg}`);
  out.push(`  pnpm coordinator:inspect ${c.id} flow${dbArg}`);
  for (const worker of i.workers) out.push(`  pnpm coordinator:inspect ${c.id} flow --who ${worker.name}${dbArg}`);
  for (const s of i.sessions) out.push(`  pnpm session:inspect ${s.sessionId} items${dbArg}   # ${s.name} #${s.n}`);
  return out.join('\n');
}

// ---- flow ----

export interface FlowEvent {
  at: string;
  /** Among events at the same moment. */
  order: number;
  seq?: number;
  /** Worker names it concerns. */
  who: string[];
  text: string;
  entry?: EntryRow;
}

export function flowEvents(i: Inspection, maxChars = DEFAULT_MAX_CHARS): FlowEvent[] {
  const events: FlowEvent[] = [];
  for (const s of i.sessions) {
    const what = s.kind === 'router' ? 'Router' : s.name;
    const who = s.kind === 'worker' ? [s.name] : [];
    events.push({
      at: s.startedAt,
      order: 0,
      who,
      text: `▶ ${what} 的会话 ${s.n} 开始（${s.sessionId}，${[s.model, s.effort].filter(Boolean).join(' ')}）`,
    });
    if (s.endedAt)
      events.push({
        at: s.endedAt,
        order: 5,
        who,
        text: `■ ${what} 的会话 ${s.n} 结束${s.cost === null ? '' : `，花费 ${usd(s.cost)}`}`,
      });
  }
  for (const b of i.batches) {
    const inputs = i.entries.filter((e) => e.inBatch === b.n).map((e) => `E:${e.seq}`);
    events.push({ at: b.createdAt, order: 1, who: [], text: `══ B${b.n} 建成，含 ${inputs.join(' ') || '—'}` });
  }
  for (const a of i.attempts) {
    events.push({
      at: a.startedAt,
      order: 2,
      who: [],
      text: `── B${a.batch}.${a.n} 开始 → Router #${a.routerSession ?? '-'}（${a.via}）`,
    });
    if (a.endedAt)
      events.push({
        at: a.endedAt,
        order: 4,
        who: [],
        text: `── B${a.batch}.${a.n} 结束 ${a.outcome ?? ''}，${span(a.startedAt, a.endedAt)}${a.reason ? `，${a.reason}` : ''}${a.error ? `：${a.error}` : ''}`,
      });
  }
  for (const e of i.entries) {
    const mark = e.byBatch != null ? `B${e.byBatch}.${e.byAttempt}` : e.inBatch != null ? `→B${e.inBatch}` : '';
    events.push({
      at: e.at,
      order: 3,
      seq: e.seq,
      who: [e.from, e.to ?? '', ...e.links].filter(Boolean),
      text: `${`E:${e.seq}`.padEnd(4)} ${mark.padEnd(6)} ${excerpt(describeEntry(e), maxChars)}`,
      entry: e,
    });
  }
  return events.sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order || (a.seq ?? 0) - (b.seq ?? 0));
}

export function describeEntry(e: EntryRow): string {
  const content = e.content as Record<string, unknown>;
  switch (e.kind) {
    case 'user.message':
      return `user：${[...reviewBrief(content), str(content.text)].filter(Boolean).join('；')}`;
    case 'user.answer':
      if (Array.isArray(content.answers)) {
        const items = (content.answers as QuestionAnswer[]).map((item) => {
          const body = item.skipped ? '没回答' : [item.option, item.text].filter(Boolean).join(' / ');
          return `Q${item.n}：${body}`;
        });
        return `user 回答 ${items.join('；')}`;
      }
      return `user 回答 ${e.links.join(' ')}：${[content.option, content.text].filter(Boolean).map(str).join(' / ')}`;
    case 'router.turn_end':
    case 'worker.turn_end':
      return `${e.from} 回复${e.to ? `（给 ${e.to}）` : ''}：${str(content.reply)}`;
    case 'router.call':
    case 'worker.call': {
      const outcome = e.rejected
        ? ` 被拒绝：${str(content.rejection)}`
        : content.result !== undefined
          ? ` → ${str(content.result)}`
          : Array.isArray(content.returned)
            ? ` → ${content.returned.join(' ')}`
            : '';
      return `${e.from} ${toolOf(e)} ${argsBrief(content.args)}${outcome}`;
    }
    default:
      return `${e.kind} ${JSON.stringify(content)}`;
  }
}

const PAGE_NAMES: [PageKind, string][] = [
  ['acceptance', '验收页'],
  ['plan', 'plan 页'],
];
const RESULT_NAMES: Record<PageResult, string> = {
  done: '做到了',
  not_done: '没做到',
  not_checked: '没验到',
  planned: '打算做',
  needs_user: '要用户看',
  unsure: '没把握',
  left_out: '这次不做',
};
/** How many items of each result the page has. */
function pageBrief(page: NonNullable<ArtifactRow['page']>): string {
  const counts = pageCounts(page);
  return (Object.keys(RESULT_NAMES) as PageResult[])
    .flatMap((result) => (counts[result] ? [`${counts[result]} 项${RESULT_NAMES[result]}`] : []))
    .join('、');
}

/** A picture nobody opened, or a text no tool put out. */
const markBrief = ({ item, side, kind }: PageMark) =>
  `${item} ${SIDE_NAMES[side]}的${kind === 'image' ? '图' : '原文'}`;
const SIDE_NAMES = { before: '以前', now: '现在', after: '做完以后' } as const;

/** What a message did with files: LGTM, shelving, comments on the whole of one, an item or a passage of it; or the Flag it reports. */
function reviewBrief(content: Record<string, unknown>): string[] {
  const review = (content.review ?? []) as MessageReview[];
  const handled = content.handled as { flag: string } | undefined;
  const refs = (content.refs ?? []) as {
    to: string;
    item?: string;
    file?: string;
    quote?: string;
    text?: string;
  }[];
  return [
    ...(handled ? [`已处理 ${handled.flag}`] : []),
    ...review.map(({ artifact, verdict }) => `${verdict === 'lgtm' ? 'LGTM' : '搁置'} ${artifact}`),
    ...refs.flatMap(({ to, item, file, text }) =>
      text === undefined ? [] : [`对 ${[to, item ?? file].filter(Boolean).join(' 的 ')} 的意见「${text}」`],
    ),
  ];
}

const BRIEF_KEYS = [
  'name',
  'role',
  'task',
  'id',
  'status',
  'title',
  'artifacts',
  'for_user',
  'question',
  'what',
  'chose',
  'summary',
  'message',
  'note',
  'content',
  'reason',
];

function argsBrief(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const record = args as Record<string, unknown>;
  return BRIEF_KEYS.filter((key) => record[key] !== undefined)
    .map((key) => `${key}=${excerpt(str(record[key]), 60)}`)
    .join(' ');
}

function toolOf(e: EntryRow): string {
  return str((e.content as { tool?: unknown }).tool);
}

// ---- formatting helpers ----

function str(value: unknown): string {
  return typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
}

function excerpt(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Local time, as on the page. */
function time(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function dateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${time(iso)}`;
}

function span(from: string, to: string): string {
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${pad2(s % 60)}s`;
  return `${Math.floor(s / 3600)}h${pad2(Math.floor((s % 3600) / 60))}m`;
}

function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

function countBy(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].map(([value, n]) => `${value} ${n}`).join('、') || '无';
}

/** Columns padded by display width (a CJK character takes two). */
function table(head: string[], rows: string[][]): string {
  const width = (text: string) => [...text].reduce((w, ch) => w + (/[ᄀ-￿]/.test(ch) ? 2 : 1), 0);
  const all = [head, ...rows];
  const widths = head.map((_, col) => Math.max(...all.map((row) => width(row[col] ?? ''))));
  return all
    .map((row) =>
      row
        .map((cell, col) => (col === row.length - 1 ? cell : cell + ' '.repeat(widths[col]! - width(cell))))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

function indent(text: string): string {
  return text
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
}

// ---- command line ----

const USAGE =
  'usage: coordinator-inspect.ts [<Coordinator ID 或页面地址> [summary | flow | thread]] [options]，选项见文件开头';

/** The server may be running: read without migrating or writing anything. */
export function openReadOnly(path: string): Db {
  const client = openDatabaseReadOnly(path);
  // Wait for a lock another process holds for a moment, as when it closes the database, instead of failing.
  client.exec('PRAGMA busy_timeout = 5000');
  return drizzle({ client });
}

function missing(id: string, path: string) {
  return new Error(
    `${path} 中没有 ${id} 这个 Coordinator。查 live 请用 pnpm coordinator:inspect ${id} --db ~/.vibench/data/vibench.sqlite`,
  );
}

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      'device-db': { type: 'string' },
      who: { type: 'string' },
      seq: { type: 'string' },
      max: { type: 'string' },
      short: { type: 'boolean' },
      full: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  const [ref, view = 'summary'] = positionals;
  if (view !== 'summary' && view !== 'flow' && view !== 'thread') throw new Error(USAGE);
  if (view === 'thread' && values.json) throw new Error('thread 只输出文字，需要 JSON 请用 flow --json');
  if (values.short && view !== 'thread') throw new Error('--short 只用于 thread');
  const dbPath = values.db ?? process.env.VIBENCH_DB_PATH ?? DEFAULT_DB_PATH;
  const db = openReadOnly(dbPath);
  const devices = createDeviceReader({ path: values['device-db'], serverDb: db, serverDbPath: dbPath });
  try {
    if (!ref || ref === 'list') {
      console.log(listCoordinators(db));
      return;
    }
    const id = coordinatorIdOf(ref);
    if (view === 'thread') {
      const seq = values.seq === undefined ? undefined : parseRange(values.seq);
      const lines = db.transaction((tx) => threadLines(tx, id, { seq, who: values.who, short: !!values.short }));
      if (!lines) throw missing(id, dbPath);
      const output = lines.join('\n');
      // The mixed Chinese/JSON samples in the Thread plan averaged about 2.6 bytes per token.
      const tokens = Math.round(Buffer.byteLength(output) / 2.6);
      if (!values.short && tokens > 50000)
        console.error(`全文估计约 ${tokens} token，建议先看 thread --short，或用 --seq 分段读。`);
      console.log(output);
      return;
    }
    const inspection = readInspection(db, id, devices, dbPath);
    if (view === 'summary') {
      console.log(
        values.json ? JSON.stringify(inspection, null, 2) : formatSummary(inspection, values.db, values['device-db']),
      );
      return;
    }
    const range = values.seq === undefined ? undefined : parseRange(values.seq);
    const max = values.max === undefined ? DEFAULT_MAX_CHARS : Number.parseInt(values.max, 10);
    const events = flowEvents(inspection, max).filter(
      (event) =>
        (!values.who || event.who.includes(values.who)) &&
        (!range || (event.seq !== undefined && event.seq >= range[0] && event.seq <= range[1])),
    );
    let day = '';
    for (const event of events) {
      if (values.json) {
        console.log(JSON.stringify({ at: event.at, seq: event.seq, text: event.text, entry: event.entry }));
        continue;
      }
      const date = dateTime(event.at).slice(0, 10);
      if (date !== day) console.log(`[${(day = date)}]`);
      console.log(`${time(event.at)} ${event.text}`);
      if (values.full && event.entry) console.log(indent(indent(JSON.stringify(event.entry.content, null, 2))));
    }
  } finally {
    devices.close();
    db.$client.close();
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
