import { crdCoordinators as c, crdEntries as e } from '@vibench/coordinator';
import type {
  DeckAttentionResponse,
  DeckCoordinatorsResponse,
  DeckCounts,
  DeckIssueEventsResponse,
  DeckProjectsResponse,
  DeckScopeQuery,
  DeckStatsResponse,
} from '@vibench/http';
import { and, eq, max, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.ts';
import { issues } from '../../db/schema.ts';
import { lastUserAt } from '../coordinator-views.ts';
import { projectCommentWatermarks } from '../issues/activities.ts';
import { waitingForUserRuns } from '../issue-sessions/runs.ts';
import { attentionRows, coordinatorRows } from './coordinator-reads.ts';
import { projectDirectory, scopeOf } from './scope.ts';

export { deckIssue, deckIssues } from './issue-reads.ts';

export function deckAttention(db: Db, { projectId }: DeckScopeQuery = {}, now = new Date()): DeckAttentionResponse {
  return db.transaction((tx) => ({
    scope: scopeOf(tx, projectId),
    asOf: now.toISOString(),
    rows: attentionRows(tx, projectId),
  }));
}

export function deckCoordinators(
  db: Db,
  { projectId }: DeckScopeQuery = {},
  now = new Date(),
  failureCap?: number,
  user?: string,
): DeckCoordinatorsResponse {
  return db.transaction((tx) => ({
    scope: scopeOf(tx, projectId),
    asOf: now.toISOString(),
    ...coordinatorRows(tx, projectId, now, failureCap, user),
  }));
}

export function deckIssueEvents(db: Db, { projectId }: DeckScopeQuery = {}, now = new Date()): DeckIssueEventsResponse {
  return db.transaction((tx) => {
    const scope = scopeOf(tx, projectId);
    const rows = waitingForUserRuns(tx, projectId);
    rows.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
    return { scope, asOf: now.toISOString(), rows };
  });
}

function week(now: Date) {
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const weekStart = monday.toISOString();
  monday.setDate(monday.getDate() + 7);
  return { weekStart, nextChangeAt: monday.toISOString() };
}

function zero(): DeckCounts {
  return { waitingCount: 0, issueWaitingCount: 0, routerStopped: false, openIssueCount: 0, openCoordinatorCount: 0 };
}

/** Aggregate each source separately. Relations and page limits do not participate in any count. */
function counts(tx: Tx, now: Date, { projectId, withActivity }: DeckScopeQuery & { withActivity?: boolean }) {
  const scope = scopeOf(tx, projectId);
  const projects = scope ? [scope] : projectDirectory(tx);
  const asOf = now.toISOString();
  const { weekStart, nextChangeAt } = week(now);
  const totals = { ...zero(), plannedCount: 0, doneThisWeekCount: 0 };
  const byId = new Map(projects.map((p) => [p.id, zero()]));
  const own = tx
    .select({
      projectId: issues.projectId,
      ...(withActivity && {
        updatedAt: max(issues.updatedAt),
        createdAt: max(issues.createdAt),
        // Every Issue contributes its own updatedAt in ms plus one for creation. Unlike revision,
        // this excludes execution-only edits. Split the sum to keep SQLite's integer accumulators
        // small, and return text so the driver never rounds the total to a JS number.
        seconds: sql<string>`cast(sum(unixepoch(${issues.updatedAt})) as text)`,
        millisWithCreation: sql<string>`cast(sum(cast(substr(strftime('%f', ${issues.updatedAt}), 4) as integer) + 1) as text)`,
      }),
      open: sql<number>`count(*) filter (where ${issues.state}='open')`,
      planned: sql<number>`count(*) filter (where ${issues.state}='open' and ${issues.planned})`,
      done: sql<number>`count(*) filter (where ${issues.state}='done' and ${issues.endedAt} between ${weekStart} and ${asOf})`,
    })
    .from(issues)
    .where(projectId === undefined ? undefined : eq(issues.projectId, projectId))
    .groupBy(issues.projectId)
    .all();
  for (const row of own) {
    const count = byId.get(row.projectId);
    // A deleted Project's.
    if (!count) continue;
    count.openIssueCount = row.open;
    totals.plannedCount += row.planned;
    totals.doneThisWeekCount += row.done;
  }
  const coordinators = tx
    .select({
      projectId: c.hostTag,
      ...(withActivity && {
        createdAt: max(c.createdAt),
        userAt: max(lastUserAt(tx)),
        createdCount: sql<number>`count(*)`,
      }),
      open: sql<number>`count(*) filter (where ${c.status}='open')`,
    })
    .from(c)
    .where(projectId === undefined ? undefined : eq(c.hostTag, projectId))
    .groupBy(c.hostTag)
    .all();
  for (const row of coordinators) {
    const count = byId.get(row.projectId);
    if (count) count.openCoordinatorCount = row.open;
  }
  for (const event of attentionRows(tx, projectId)) {
    const count = byId.get(event.projectId)!;
    count.waitingCount++;
    if (event.kind === 'router') count.routerStopped = true;
  }
  for (const event of waitingForUserRuns(tx, projectId)) byId.get(event.projectId)!.issueWaitingCount++;
  for (const count of byId.values()) {
    totals.waitingCount += count.waitingCount;
    totals.issueWaitingCount += count.issueWaitingCount;
    totals.routerStopped ||= count.routerStopped;
    totals.openIssueCount += count.openIssueCount;
    totals.openCoordinatorCount += count.openCoordinatorCount;
  }
  return { projects, scope, asOf, weekStart, nextChangeAt, totals, byId, own, coordinators };
}

export function deckStats(db: Db, { projectId }: DeckScopeQuery = {}, now = new Date()): DeckStatsResponse {
  return db.transaction((tx) => {
    const { projects, scope, asOf, weekStart, nextChangeAt, totals, byId } = counts(tx, now, { projectId });
    const rows = scope ? [] : projects.map(({ id, name }) => ({ projectId: id, projectName: name, ...byId.get(id)! }));
    return { scope, asOf, weekStart, nextChangeAt, totals, rows };
  });
}

/**
 * For each project the time of its latest entry, every entry of that time, and how many entries there are. Index lookups
 * for each Coordinator, however long its Thread is: its last seq is its number of entries, which have no gaps.
 */
function entryWatermarks(tx: Tx) {
  const own = eq(e.coordinatorId, c.id);
  const latest = tx
    .select({
      projectId: c.hostTag,
      id: c.id,
      seq: e.seq,
      at: e.at,
      count: sql<number>`${tx.select({ seq: max(e.seq) }).from(e).where(own)}`,
    })
    .from(c)
    // A cross join keeps SQLite on this order; otherwise it goes through every entry and looks up its Coordinator.
    .crossJoin(e)
    .where(and(own, eq(e.at, tx.select({ at: max(e.at) }).from(e).where(own))))
    .all();
  return new Map(
    [...Map.groupBy(latest, (row) => row.projectId)].map(([projectId, rows]) => {
      const at = rows.reduce((last, row) => (row.at > last ? row.at : last), '');
      const keys = rows.filter((row) => row.at === at).map(({ id, seq }) => id + ':' + seq);
      let total = 0;
      // Entries of one Coordinator can share its latest time.
      for (const count of new Map(rows.map((row) => [row.id, row.count])).values()) total += count;
      return [projectId, { at, keys, total }];
    }),
  );
}

export function deckProjects(db: Db, now = new Date()): DeckProjectsResponse {
  return db.transaction((tx) => {
    const { projects, asOf, totals, byId, own, coordinators } = counts(tx, now, { withActivity: true });
    const { plannedCount, doneThisWeekCount, ...summary } = totals;
    const comments = new Map(projectCommentWatermarks(tx).map((r) => [r.projectId, r]));
    const issueById = new Map(own.map((r) => [r.projectId, r]));
    const coordinatorsByProject = new Map(coordinators.map((r) => [r.projectId, r]));
    const entries = entryWatermarks(tx);
    const order = (id: string) => {
      const issue = issueById.get(id)?.createdAt ?? '';
      const user = coordinatorsByProject.get(id)?.userAt ?? '';
      return issue > user ? issue : user;
    };
    const rows = projects
      .sort((a, b) => order(b.id).localeCompare(order(a.id)) || a.id.localeCompare(b.id))
      .map((p) => {
        const issue = issueById.get(p.id);
        const comment = comments.get(p.id);
        const coordinator = coordinatorsByProject.get(p.id);
        const thread = entries.get(p.id);
        // Maxima give the actual activity time, but miss changes to older rows and tied timestamps.
        const activityTotal =
          BigInt(issue?.seconds ?? 0) * 1000n +
          BigInt(issue?.millisWithCreation ?? 0) +
          BigInt(coordinator?.createdCount ?? 0) +
          BigInt(thread?.total ?? 0) +
          BigInt(comment?.position ?? 0);
        const watermark = {
          activityTotal: activityTotal.toString(),
          issueUpdatedAt: issue?.updatedAt ?? null,
          commentPosition: comment?.position ?? null,
          coordinatorCreatedAt: coordinator?.createdAt ?? null,
          entryAt: thread?.at ?? null,
          entryKey: thread?.keys.sort().join(',') ?? null,
        };
        const lastActivityAt =
          [issue?.createdAt, watermark.issueUpdatedAt, comment?.at, watermark.coordinatorCreatedAt, watermark.entryAt]
            .filter((at): at is string => !!at)
            .sort()
            .at(-1) ?? null;
        return { ...p, ...byId.get(p.id)!, watermark, lastActivityAt };
      });
    return { scope: null, asOf, rows, totals: summary };
  });
}
