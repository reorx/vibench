import {
  crdCoordinators as c,
  crdEntries as e,
  crdReadMarks,
  crdWorkerSessions as registrations,
  crdWorkers,
  DEFAULTS,
  deputyUnseenOf,
  featureOn,
  notProgramWorker,
  routerRowNeedsUser,
  workerIsWorking,
  workerState,
} from '@vibench/coordinator';
import type { DeckAttentionRow, DeckCoordinatorRef, DeckCoordinatorRow, DeckIssueRef, DeckPhase } from '@vibench/http';
import { asReplicaSessions } from '@vibench/sessions';
import { and, desc, eq, gt, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import { coordinatorIssues as links, issues, projects } from '../../db/schema.ts';
import { attentionByCoordinator, routerSummary, threadActivity } from '../coordinator-views.ts';
import { runnableSessionFacts } from '../issue-sessions/replica-work.ts';
import { liveProjects } from '../live-projects.ts';

const PROGRESS_LENGTH = 280;

function sources(tx: Tx, where?: SQL) {
  return tx
    .select({
      id: c.id,
      projectId: c.hostTag,
      projectName: projects.name,
      title: c.title,
      status: c.status,
      routerState: c.routerState,
      routerReason: c.routerReason,
      routerStateSince: c.routerStateSince,
      createdAt: c.createdAt,
      endedAt: c.endedAt,
      features: c.features,
      autopilotLevel: c.autopilotLevel,
      noticeMute: c.noticeMute,
      settledReply: c.settledReply,
      progress: sql<string | null>`substr(${c.summary}, 1, ${PROGRESS_LENGTH})`,
      // Not the snapshot itself, which is long.
      quotaRules: sql<number | null>`json_array_length(${c.preference}, '$.quotaAlerts')`,
    })
    .from(c)
    .innerJoin(projects, eq(projects.id, c.hostTag))
    .where(where)
    .all();
}

type Source = ReturnType<typeof sources>[number];

function batches<T, U>(rows: T[], read: (batch: T[]) => U[]) {
  const result: U[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    for (const item of read(rows.slice(i, i + 500))) result.push(item);
  }
  return result;
}

function attention(tx: Tx, rows: Source[]) {
  return new Map(
    batches(
      rows.filter((r) => r.status === 'open'),
      (batch) => [
        ...attentionByCoordinator(
          tx,
          batch.map((row) => ({ id: row.id, since: row.routerStateSince, needsUser: routerRowNeedsUser(row) })),
        ),
      ],
    ),
  );
}

export function attentionRows(tx: Tx, projectId?: string): DeckAttentionRow[] {
  const open = sources(
    tx,
    and(liveProjects, eq(c.status, 'open'), projectId === undefined ? undefined : eq(c.hostTag, projectId)),
  );
  const events = attention(tx, open);
  return open
    .flatMap((row) =>
      (events.get(row.id) ?? []).map((event) => ({
        coordinatorId: row.id,
        coordinatorTitle: row.title,
        noticeMute: row.noticeMute,
        projectId: row.projectId,
        projectName: row.projectName,
        router: routerSummary(row),
        ...event,
      })),
    )
    .sort(
      (a, b) =>
        a.since.localeCompare(b.since) ||
        a.coordinatorId.localeCompare(b.coordinatorId) ||
        a.kind.localeCompare(b.kind) ||
        ('n' in a && 'n' in b ? a.n - b.n : 0),
    );
}

function workers(tx: Tx, ids: string[], failureCap: number) {
  const w = crdWorkers;
  // The latest registration, even for a switched Worker. No per-Worker proxy reads.
  const active = batches(ids, (batch) =>
    tx
      .select({
        id: w.coordinatorId,
        streak: w.failStreak,
        registration: registrations,
        stoppedAt: sql<string | null>`coalesce(${asReplicaSessions.quietSince}, ${asReplicaSessions.endedAt})`,
      })
      .from(w)
      .leftJoin(
        registrations,
        and(
          eq(w.coordinatorId, registrations.coordinatorId),
          eq(w.name, registrations.name),
          eq(
            registrations.n,
            sql<number>`(select max(r.n) from crd_worker_sessions r where r.coordinator_id = ${w.coordinatorId} and r.name = ${w.name})`,
          ),
        ),
      )
      .leftJoin(asReplicaSessions, eq(asReplicaSessions.id, registrations.sessionId))
      .where(and(inArray(w.coordinatorId, batch), eq(w.status, 'active'), notProgramWorker()))
      .all(),
  );
  const facts = runnableSessionFacts(
    tx,
    active.flatMap((row) => (row.registration ? [row.registration.sessionId] : [])),
  );
  const counts = new Map<string, WorkerCounts>();
  for (const { id, registration, streak, stoppedAt } of active) {
    const count = counts.get(id) ?? noWorkers();
    count.activeWorkerCount++;
    const state = registration && facts.get(registration.sessionId);
    if (registration && state && workerIsWorking(registration, state, streak, failureCap)) {
      count.workingWorkerCount++;
      const { since } = workerState(state, registration.startedAt);
      if (count.workingSince === null || since < count.workingSince) count.workingSince = since;
    } else count.stoppedAt = later(count.stoppedAt, stoppedAt);
    counts.set(id, count);
  }
  return counts;
}

interface WorkerCounts {
  activeWorkerCount: number;
  workingWorkerCount: number;
  /** The earliest start of those at work. */
  workingSince: string | null;
  /** The latest stop of the others, those that died included. */
  stoppedAt: string | null;
}

const noWorkers = (): WorkerCounts => ({
  activeWorkerCount: 0,
  workingWorkerCount: 0,
  workingSince: null,
  stoppedAt: null,
});

/**
 * When a Worker's turn last ended, by the Thread: one is often archived soon after its work is done. Not by the
 * sessions of all that ever were, which a long Coordinator has hundreds of.
 */
function lastTurnEnds(tx: Tx, ids: string[]) {
  const last = tx
    .select({ at: e.at })
    .from(e)
    .where(and(eq(e.coordinatorId, c.id), eq(e.kind, 'worker.turn_end')))
    .orderBy(desc(e.seq))
    .limit(1);
  const rows = tx.select({ id: c.id, at: sql<string | null>`${last}` }).from(c).where(inArray(c.id, ids)).all();
  return new Map(rows.map(({ id, at }) => [id, at]));
}

const later = (a: string | null, b: string | null) => (a === null || (b !== null && b > a) ? b : a);

interface PhaseFacts {
  attention: readonly { since: string }[];
  workingSince: string | null;
  lastUserAt: string;
  stoppedAt: string | null;
}

/** The first that holds. What waits for the user goes before work: a Worker can be at work beside it. */
export function coordinatorPhase({ attention, workingSince, lastUserAt, stoppedAt }: PhaseFacts): DeckPhase {
  if (attention.length) return { kind: 'waiting', since: attention.map((event) => event.since).sort()[0]! };
  if (workingSince !== null) return { kind: 'working', since: workingSince };
  return { kind: 'idle', since: later(lastUserAt, stoppedAt)! };
}

function references(
  rows: Source[],
  events: ReturnType<typeof attention>,
  counts: ReturnType<typeof workers>,
) {
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        title: row.title,
        state: row.status,
        router: routerSummary(row),
        routerNeedsUser: routerRowNeedsUser(row),
        attentionCount: events.get(row.id)?.length ?? 0,
        activeWorkerCount: counts.get(row.id)?.activeWorkerCount ?? 0,
        workingWorkerCount: counts.get(row.id)?.workingWorkerCount ?? 0,
      } satisfies DeckCoordinatorRef,
    ]),
  );
}

function facts(tx: Tx, rows: Source[], failureCap: number = DEFAULTS.workerFailureCap) {
  const ids = rows.map((r) => r.id);
  const events = attention(tx, rows);
  const counts = workers(tx, ids, failureCap);
  return { events, counts, refs: references(rows, events, counts) };
}

/** At most a page of Issues, or one drawer. Check project equality even for imported data. */
export function linkedCoordinators(tx: Tx, ids: string[], includeEnded: boolean, failureCap?: number) {
  const byIssue = new Map<string, DeckCoordinatorRef[]>();
  if (!ids.length) return byIssue;
  // Filter status after the lookup. A status predicate here makes SQLite start with every
  // open Coordinator and every Issue in its project instead of the page's reverse index.
  const pairs = tx
    .select({ issueId: links.issueId, id: links.coordinatorId, status: c.status })
    .from(links)
    .innerJoin(issues, eq(issues.id, links.issueId))
    .innerJoin(c, and(eq(c.id, links.coordinatorId), eq(c.hostTag, issues.projectId)))
    .where(inArray(links.issueId, ids))
    .orderBy(c.createdAt, c.id)
    .all()
    .filter((link) => includeEnded || link.status === 'open');
  const rows = batches([...new Set(pairs.map((p) => p.id))], (batch) => sources(tx, inArray(c.id, batch)));
  const { refs } = facts(tx, rows, failureCap);
  for (const [issueId, group] of Map.groupBy(pairs, (p) => p.issueId))
    byIssue.set(
      issueId,
      group.map((p) => refs.get(p.id)!),
    );
  return byIssue;
}

function linkedIssues(tx: Tx, ids: string[]) {
  const rows = batches(ids, (batch) =>
    tx
      .select({
        coordinatorId: links.coordinatorId,
        id: issues.id,
        title: issues.title,
        number: issues.number,
      })
      .from(links)
      .innerJoin(c, eq(c.id, links.coordinatorId))
      .innerJoin(issues, and(eq(issues.id, links.issueId), eq(issues.projectId, c.hostTag)))
      .where(inArray(links.coordinatorId, batch))
      .orderBy(links.position)
      .all(),
  );
  const byCoordinator = new Map<string, DeckIssueRef[]>();
  for (const [id, group] of Map.groupBy(rows, (row) => row.coordinatorId))
    byCoordinator.set(
      id,
      group.map(({ id, title, number }) => ({ id, title, number })),
    );
  return byCoordinator;
}

function readSeqs(tx: Tx, ids: string[], user: string) {
  const { coordinatorId: id, seq } = crdReadMarks;
  const rows = tx
    .select({ id, seq })
    .from(crdReadMarks)
    .where(and(inArray(id, ids), eq(crdReadMarks.user, user)))
    .all();
  return new Map(rows.map((row) => [row.id, row.seq]));
}

/** user: whose marks count; without one, nothing of a user is in it. */
export function coordinatorRows(
  tx: Tx,
  projectId: string | undefined,
  now: Date,
  failureCap?: number,
  user?: string,
) {
  const window = 7 * 86400000;
  const selected = sources(
    tx,
    and(
      liveProjects,
      projectId === undefined ? undefined : eq(c.hostTag, projectId),
      or(
        eq(c.status, 'open'),
        and(
          eq(c.status, 'ended'),
          gt(c.endedAt, new Date(+now - window).toISOString()),
          lte(c.endedAt, now.toISOString()),
        ),
      ),
    ),
  );
  const { refs, events, counts } = facts(tx, selected, failureCap);
  const ids = selected.map((r) => r.id);
  const issuesById = linkedIssues(tx, ids);
  const threads = new Map(batches(ids, (batch) => [...threadActivity(tx, batch)]));
  const ended = new Map(batches(ids, (batch) => [...lastTurnEnds(tx, batch)]));
  const read = user === undefined ? null : new Map(batches(ids, (batch) => [...readSeqs(tx, batch, user)]));
  const unseen = user === undefined ? null : new Map(batches(ids, (batch) => [...deputyUnseenOf(tx, batch, user)]));
  const rows: DeckCoordinatorRow[] = selected.map((row) => ({
    ...refs.get(row.id)!,
    projectId: row.projectId,
    projectName: row.projectName,
    createdAt: row.createdAt,
    endedAt: row.endedAt,
    issues: issuesById.get(row.id) ?? [],
    started: threads.get(row.id)!.started,
    lastActivityAt: threads.get(row.id)!.at,
    lastUserAt: threads.get(row.id)!.lastUserAt,
    quotaAlerts: row.quotaRules ? (featureOn(row, 'quota_alerts') ? 'on' : 'off') : null,
    autopilot: row.autopilotLevel !== 'off',
    noticeMute: row.noticeMute,
    deputyUnseen: unseen && (unseen.get(row.id) ?? 0),
    phase:
      row.status === 'ended'
        ? null
        : coordinatorPhase({
            attention: events.get(row.id) ?? [],
            workingSince: counts.get(row.id)?.workingSince ?? null,
            lastUserAt: threads.get(row.id)!.lastUserAt,
            stoppedAt: later(counts.get(row.id)?.stoppedAt ?? null, ended.get(row.id) ?? null),
          }),
    unread: read !== null && row.settledReply !== null && (read.get(row.id) ?? 0) < row.settledReply.seq,
    progress: row.progress,
  }));
  const time = (r: DeckCoordinatorRow) => r.endedAt ?? r.lastUserAt;
  rows.sort(
    (a, b) =>
      Number(a.state === 'ended') - Number(b.state === 'ended') ||
      time(b).localeCompare(time(a)) ||
      a.id.localeCompare(b.id),
  );
  const earliest = rows.at(-1)?.endedAt;
  return { rows, nextChangeAt: earliest ? new Date(Date.parse(earliest) + window).toISOString() : null };
}
