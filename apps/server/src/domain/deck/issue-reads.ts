import { crdCoordinators } from '@vibench/coordinator';
import type {
  DeckIssueDetail,
  DeckIssueQuery,
  DeckIssueResponse,
  DeckIssuesQuery,
  DeckIssuesResponse,
} from '@vibench/http';
import { and, desc, eq, exists, gt, inArray, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client.ts';
import { coordinatorIssues, issueDependencies, issues, projects } from '../../db/schema.ts';
import { invalidRequest } from '../../errors.ts';
import { creationActivity, ownActivityPage } from '../issues/activities.ts';
import { attachmentsOf } from '../issues/attachments.ts';
import { factsOfMany } from '../issue-sessions/facts.ts';
import { runOf } from '../issue-sessions/runs.ts';
import { mainHoldOf } from '../issue-sessions/main-branch.ts';
import { queueEntries, queueSummary } from '../issue-sessions/queue.ts';
import { toIssueView } from '../issue-views/issue.ts';
import { toActivityView } from '../issue-views/activities.ts';
import { intervalsOf } from '../issue-sessions/attention-spans.ts';
import { liveProjects } from '../live-projects.ts';
import { requireProject, sessionsOfIssue, worktreesOf } from '../queries.ts';
import { linkedCoordinators } from './coordinator-reads.ts';
import { scopeOf } from './scope.ts';

const day = 86400000;
const invalid = () => invalidRequest('分页参数无效');
function pageSize(limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw invalid();
  return limit;
}

type Cursor = [number, string, string];

export function deckIssues(db: Db, query: DeckIssuesQuery, now = new Date(), failureCap?: number): DeckIssuesResponse {
  if (!['open', 'recent', 'closed'].includes(query.group)) throw invalid();
  let cursor: Cursor | undefined;
  if (query.cursor !== undefined) {
    let value: unknown;
    try {
      value = JSON.parse(decodeURIComponent(query.cursor));
    } catch {
      throw invalid();
    }
    if (
      !Array.isArray(value) ||
      value.length !== 6 ||
      value[5] !== (query.q?.trim() ?? '') ||
      value[0] !== (query.projectId ?? null) ||
      value[1] !== query.group ||
      !Number.isInteger(value[2]) ||
      value[2] < 0 ||
      value[2] > (query.group === 'open' ? 2 : 0) ||
      typeof value[3] !== 'string' ||
      ((value[3] !== '' || query.group !== 'closed') && !Number.isFinite(Date.parse(value[3]))) ||
      typeof value[4] !== 'string' ||
      !value[4]
    )
      throw invalid();
    cursor = [value[2], value[3], value[4]];
  }
  return db.transaction((tx) => issuePage(tx, query, now, cursor, failureCap));
}

function issueFilter(tx: Tx, projectId: string | undefined, q: string) {
  const scope =
    projectId === undefined
      ? inArray(issues.projectId, tx.select({ id: projects.id }).from(projects).where(liveProjects))
      : eq(issues.projectId, projectId);
  if (!q) return scope;
  if (/^#?\d+$/.test(q)) {
    const number = Number(q.replace(/^#/, ''));
    return Number.isSafeInteger(number) ? and(scope, eq(issues.number, number)) : sql`0`;
  }

  // SQLite lower() folds ASCII only. Match like matchesIssue, then bind the IDs
  // once per statement even when the result exceeds SQLite's parameter limit.
  const text = q.toLocaleLowerCase();
  const ids = tx
    .select({ id: issues.id, title: issues.title })
    .from(issues)
    .where(scope)
    .all()
    .filter(({ title }) => title.toLocaleLowerCase().includes(text))
    .map(({ id }) => id);
  return sql`${issues.id} in (select value from json_each(${JSON.stringify(ids)}))`;
}

function issuePage(
  tx: Tx,
  query: DeckIssuesQuery,
  now: Date,
  cursor?: Cursor,
  failureCap?: number,
): DeckIssuesResponse {
  const { projectId, group } = query;
  const scope = scopeOf(tx, projectId);
  const asOf = now.toISOString();
  const limit = pageSize(query.limit);
  const filter = issueFilter(tx, projectId, query.q?.trim() ?? '');
  const open = eq(issues.state, 'open');
  const closed = ne(issues.state, 'open');
  const recent = and(closed, gt(issues.endedAt, new Date(+now - day).toISOString()), lte(issues.endedAt, asOf))!;
  const { openCount, closedCount, recentCount, earliest } = tx
    .select({
      openCount: sql<number>`count(*) filter (where ${open})`,
      closedCount: sql<number>`count(*) filter (where ${closed})`,
      recentCount: sql<number>`count(*) filter (where ${recent})`,
      earliest: sql<string | null>`min(${issues.endedAt}) filter (where ${recent})`,
    })
    .from(issues)
    .where(filter)
    .get()!;
  const linked = exists(
    tx
      .select({ id: coordinatorIssues.issueId })
      .from(coordinatorIssues)
      .innerJoin(crdCoordinators, eq(crdCoordinators.id, coordinatorIssues.coordinatorId))
      .where(
        and(
          eq(coordinatorIssues.issueId, issues.id),
          eq(crdCoordinators.hostTag, issues.projectId),
          eq(crdCoordinators.status, 'open'),
        ),
      ),
  );
  const rank =
    group === 'open'
      ? sql<number>`case when ${linked} then 0 when ${issues.planned} then 1 else 2 end`
      : sql<number>`cast(0 as integer)`;
  // Old closed Issues can lack endedAt. Keep them in closed, last, without inventing a closure time.
  const time = group === 'open' ? sql<string>`${issues.createdAt}` : sql<string>`coalesce(${issues.endedAt}, '')`;
  const after = cursor
    ? or(
        gt(rank, cursor[0]),
        and(eq(rank, cursor[0]), or(lt(time, cursor[1]), and(eq(time, cursor[1]), gt(issues.id, cursor[2])))),
      )
    : undefined;
  const selected = tx
    .select({
      id: issues.id,
      projectId: issues.projectId,
      projectName: projects.name,
      number: issues.number,
      title: issues.title,
      createdAt: issues.createdAt,
      updatedAt: issues.updatedAt,
      endedAt: issues.endedAt,
      state: issues.state,
      planned: issues.planned,
      rank,
    })
    .from(issues)
    .innerJoin(projects, eq(issues.projectId, projects.id))
    .where(and(filter, { open, closed, recent }[group], after))
    .orderBy(rank, desc(time), issues.id)
    .limit(limit + 1)
    .all();
  const page = selected.slice(0, limit);
  const byId = linkedCoordinators(
    tx,
    page.map((r) => r.id),
    false,
    failureCap,
  );
  const rows = page.map(({ rank, ...row }) => ({ ...row, openCoordinators: byId.get(row.id) ?? [] }));
  const last = page.at(-1);
  const nextCursor =
    last && selected.length > limit
      ? encodeURIComponent(
          JSON.stringify([
            projectId ?? null,
            group,
            last.rank,
            group === 'open' ? last.createdAt : (last.endedAt ?? ''),
            last.id,
            query.q?.trim() ?? '',
          ]),
        )
      : null;
  return {
    scope,
    asOf,
    group,
    rows,
    counts: { open: openCount, closed: closedCount, recent: recentCount },
    nextCursor,
    nextChangeAt: earliest ? new Date(Date.parse(earliest) + day).toISOString() : null,
  };
}

function detail(tx: Tx, id: string, failureCap?: number): DeckIssueDetail {
  const issue = runOf(tx, id);
  const projectName = requireProject(tx, issue.projectId).name;
  const dependencies = tx
    .select({ id: issues.id, title: issues.title, number: issues.number, state: issues.state })
    .from(issueDependencies)
    .innerJoin(issues, eq(issues.id, issueDependencies.dependsOnIssueId))
    .where(and(eq(issueDependencies.issueId, id), eq(issues.projectId, issue.projectId)))
    .orderBy(issues.id)
    .all();
  const created = creationActivity(tx, id);
  const creator = created ? (created.by ?? { type: 'user' as const }) : null;
  const sessions = sessionsOfIssue(tx, id);
  const facts = factsOfMany(tx, sessions);
  const entries = queueEntries(tx);
  const worktree = worktreesOf(tx, [id]).get(id) ?? null;
  const mainHold = mainHoldOf(tx, issue, sessions, worktree, entries, facts);
  const queue = queueSummary(tx, issue, entries, sessions);
  // Reuse the legacy draft and session projections without fetching plans, reports or queue blockers.
  const { run, board, revision, ...core } = toIssueView(
    tx,
    issue,
    '',
    dependencies.map((d) => d.id),
    sessions.slice(-1).map((s) => ({ ...s, ...facts.get(s.id)! })),
    null,
    new Map(),
    new Map(),
    attachmentsOf(tx, [id]).get(id),
  );
  const { status, attention, shelf, toMergeAt, session: s } = run;
  const session = s && { paused: s.paused, status: s.status, usageLimit: s.usageLimit };
  return {
    ...core,
    creator,
    projectName,
    dependencies,
    coordinators: linkedCoordinators(tx, [id], true, failureCap).get(id) ?? [],
    execution: { status, attention, shelf, mainHold, toMergeAt, queue, session },
  };
}

export function deckIssue(
  db: Db,
  id: string,
  query: DeckIssueQuery = {},
  now = new Date(),
  failureCap?: number,
): DeckIssueResponse {
  const limit = pageSize(query.limit);
  const { before } = query;
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw invalid();
  return db.transaction((tx) => {
    const issue = detail(tx, id, failureCap);
    const page = ownActivityPage(tx, id, before, limit + 1);
    const spans = intervalsOf(tx, id);
    const activities = page
      .slice(0, limit)
      .reverse()
      .map((row) => ({
        ...toActivityView(tx, { ...row, sessionId: null, sessionItemId: null }, spans.get(row.id) ?? null),
        position: row.position,
      }));
    return {
      asOf: now.toISOString(),
      issue,
      activities,
      nextBefore: page.length > limit ? activities[0]!.position : null,
    };
  });
}
