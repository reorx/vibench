import type {
  ActivityDataByKind,
  CoordinatorSummary,
  DeckAttentionRow,
  DeckCoordinatorRef,
  DeckCounts,
  DeckIssueQuery,
  DeckIssuesQuery,
  DeckPhase,
  DeckIssueRow,
  DeckScopeQuery,
  DeckStatsResponse,
  Issue,
  Project,
} from '@/lib/api/types.ts';
import { waitsForUser } from '@/lib/coordinator-question.ts';
import { matchesIssue } from '@/lib/issue-numbers.ts';
import { tabOf } from '@/lib/workbench.ts';
import { summaryView } from '../coordinator/project.ts';
import type { DemoCoordinator } from '../coordinator/home-demo.ts';
import { coordinatorsOf } from './coordinators.ts';
import { apiError, type Stage } from './stage.ts';

const DAY = 86400000;
const invalid = () => apiError({ status: 400, code: 'invalid_request', message: '分页参数无效' });
function limit(n = 50) {
  if (!Number.isInteger(n) || n < 1 || n > 200) throw invalid();
  return n;
}
function latest(times: (string | null)[]) {
  return times.reduce<string | null>((a, b) => (b && (!a || b > a) ? b : a), null);
}
function expiry(rows: { endedAt: string | null }[], days: number) {
  const first = rows.map((r) => r.endedAt!).sort()[0];
  return first ? new Date(Date.parse(first) + days * DAY).toISOString() : null;
}
function recent(at: string | null, asOf: string, days: number) {
  return at !== null && at <= asOf && Date.parse(at) > Date.parse(asOf) - days * DAY;
}
const ref = ({ id, title, number }: Issue) => ({ id, title, number });
const projectOf = (stage: Stage, p: Project) => ({ ...p, deviceName: stage.device(p.deviceId).name });
function label(stage: Stage, projectId: string) {
  return { projectId, projectName: stage.project(projectId).name };
}
function coordinator(record: DemoCoordinator) {
  const summary = summaryView(record, true);
  const { id, title, state, router, activeWorkerCount, workingWorkerCount, attentionCount } = summary;
  const ref: DeckCoordinatorRef = {
    id,
    title,
    state,
    router,
    activeWorkerCount,
    workingWorkerCount,
    attentionCount,
    routerNeedsUser: summary.attention.some((a) => a.kind === 'router'),
  };
  return { record, summary, ref };
}
function scoped(stage: Stage, { projectId }: DeckScopeQuery = {}) {
  const scope = projectId === undefined ? null : projectOf(stage, stage.project(projectId));
  if (scope?.deletedAt) throw apiError({ status: 404, code: 'project_deleted', message: '这个项目已经删除' });
  const live = new Set(stage.liveProjects().map((p) => p.id));
  const matches = (i: { projectId: string }) => (scope ? i.projectId === scope.id : live.has(i.projectId));
  const issues = stage.world.issues.filter(matches);
  const coordinators = coordinatorsOf(stage).filter(matches).map(coordinator);
  return { base: { scope, asOf: stage.now() }, issues, coordinators };
}

function rank(row: DeckIssueRow) {
  return row.state !== 'open' || row.openCoordinators.length ? 0 : row.planned ? 1 : 2;
}
const key = (row: DeckIssueRow) =>
  [rank(row), row.state === 'open' ? row.createdAt : (row.endedAt ?? ''), row.id] as const;
const compareId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
type SortKey = ReturnType<typeof key>;
function compare(a: SortKey, b: SortKey) {
  return a[0] - b[0] || b[1].localeCompare(a[1]) || compareId(a[2], b[2]);
}
function cursorOf(q: DeckIssuesQuery, k: SortKey) {
  return encodeURIComponent(JSON.stringify([q.projectId ?? null, q.group, ...k, q.q?.trim() ?? '']));
}
function after(q: DeckIssuesQuery): SortKey {
  const value = JSON.parse(decodeURIComponent(q.cursor!));
  if (
    !Array.isArray(value) ||
    value.length !== 6 ||
    value[5] !== (q.q?.trim() ?? '') ||
    value[0] !== (q.projectId ?? null) ||
    value[1] !== q.group ||
    !Number.isInteger(value[2]) ||
    value[2] < 0 ||
    value[2] > (q.group === 'open' ? 2 : 0) ||
    typeof value[3] !== 'string' ||
    ((value[3] !== '' || q.group !== 'closed') && !Number.isFinite(Date.parse(value[3]))) ||
    typeof value[4] !== 'string' ||
    !value[4]
  )
    throw invalid();
  return [value[2], value[3], value[4]];
}

function linkedCoordinators(coordinators: Scope['coordinators'], projectId: string, id: string) {
  return coordinators
    .filter(({ record }) => record.projectId === projectId && record.issueIds?.includes(id))
    .sort((a, b) => a.record.createdAt.localeCompare(b.record.createdAt) || compareId(a.record.id, b.record.id))
    .map((c) => c.ref);
}

function linkedIssues(stage: Stage, projectId: string, ids: string[]) {
  return ids.flatMap((id) => {
    const issue = stage.world.issues.find((i) => i.id === id && i.projectId === projectId);
    return issue ? [issue] : [];
  });
}

export function issueList(stage: Stage, q: DeckIssuesQuery) {
  const { base, issues, coordinators } = scoped(stage, q);
  const groups = { open: [] as DeckIssueRow[], recent: [] as DeckIssueRow[], closed: [] as DeckIssueRow[] };
  for (const { id, projectId, number, title, createdAt, updatedAt, endedAt, state, planned } of issues) {
    if (q.q && !matchesIssue({ number, title }, q.q)) continue;
    const openCoordinators = linkedCoordinators(coordinators, projectId, id).filter((c) => c.state === 'open');
    const row = {
      id,
      ...label(stage, projectId),
      number,
      title,
      createdAt,
      updatedAt,
      endedAt,
      state,
      planned,
      openCoordinators,
    };
    if (state === 'open') groups.open.push(row);
    else {
      groups.closed.push(row);
      if (recent(endedAt, base.asOf, 1)) groups.recent.push(row);
    }
  }
  const { open, recent: latest, closed } = groups;
  const counts = { open: open.length, recent: latest.length, closed: closed.length };
  const group = q.group;
  if (!Object.hasOwn(groups, group)) throw invalid();
  const cursor = q.cursor === undefined ? null : after(q);
  const all = groups[group]
    .filter((r) => !cursor || compare(key(r), cursor) > 0)
    .sort((a, b) => compare(key(a), key(b)));
  const rows = all.slice(0, limit(q.limit));
  const nextCursor = rows.length < all.length ? cursorOf(q, key(rows.at(-1)!)) : null;
  return { ...base, group, counts, rows, nextCursor, nextChangeAt: expiry(latest, 1) };
}

function history(stage: Stage) {
  return (stage.world.activities ?? []).map((a, i) => ({ ...a, position: i + 1 }));
}
// Story fixtures can contain both histories in one array. Replay in position order before
// paging, since a later reopen changes neither the owner nor the position of an earlier end.
function ownHistory(stage: Stage, id: string) {
  let open: boolean | undefined;
  return history(stage).filter((a) => {
    if (a.issueId !== id) return false;
    switch (a.kind) {
      case 'created':
        open = true;
        return true;
      case 'state_changed':
        open = a.data.to === 'open';
        return true;
      case 'accepted':
      case 'cancelled': {
        if (a.kind === 'accepted' && a.data.stage === 'to_merge') return false;
        const changed = open !== false && !stage.world.runOnlyEndings?.has(a.id);
        open = false;
        return changed;
      }
      case 'reopened': {
        const changed = open !== true;
        open = true;
        return changed;
      }
      case 'edited':
        return (a.data as ActivityDataByKind['edited']).changes.some(({ field }) =>
          ['title', 'description', 'dependsOn', 'attachments'].includes(field),
        );
      case 'issue_created':
      case 'coordinator_started':
      case 'coordinator_ended':
      case 'comment':
        return true;
      default:
        return false;
    }
  });
}

export function issueDetail(stage: Stage, id: string, { before, limit: size }: DeckIssueQuery = {}) {
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw invalid();
  const { run, revision: _revision, board: _board, ...core } = stage.issue(id);
  const { status, attention, shelf, mainHold, toMergeAt, queue: q, session: s } = run;
  const queue = q && {
    kind: q.kind,
    position: q.position,
    failure: q.failure,
    auto: q.auto,
    version: q.version,
    sessionName: q.sessionName,
  };
  const session = s && { paused: s.paused, status: s.status, usageLimit: s.usageLimit };
  const execution = { status, attention, shelf, mainHold, toMergeAt, queue, session };
  const dependencies = linkedIssues(stage, core.projectId, core.dependsOn)
    .sort((a, b) => compareId(a.id, b.id))
    .map((i) => ({ ...ref(i), state: i.state }));
  const dependsOn = dependencies.map((i) => i.id);
  const coordinators = linkedCoordinators(coordinatorsOf(stage).map(coordinator), core.projectId, id);
  const all = ownHistory(stage, id);
  const created = all.find((a) => a.kind === 'created');
  const creator = created ? ((created.data as ActivityDataByKind['created']).by ?? { type: 'user' as const }) : null;
  const issue = { ...core, dependsOn, ...label(stage, core.projectId), creator, dependencies, coordinators, execution };
  const older = all.filter((a) => before === undefined || a.position < before);
  const activities = older.slice(-limit(size));
  return {
    asOf: stage.now(),
    issue,
    activities,
    nextBefore: older.length > activities.length ? activities[0]!.position : null,
  };
}

/** The state it is in and since when, as the server's coordinatorPhase and its reads have it. */
function phaseOf(record: DemoCoordinator, summary: CoordinatorSummary): DeckPhase | null {
  if (summary.state === 'ended') return null;
  const { workers, entries } = record.demo.work;
  const confirming = (record.toolConfirmations ?? []).filter((r) => r.phase === 'pending').map((r) => r.serverTime);
  const waiting = [...summary.attention.map((a) => a.since), ...confirming].sort()[0];
  if (waiting) return { kind: 'waiting', since: waiting };
  const active = workers.filter((w) => w.status === 'active' && w.state);
  const since = (at: boolean) => active.filter((w) => (w.state!.state === 'working') === at).map((w) => w.state!.since);
  const [working] = since(true).sort();
  if (working) return { kind: 'working', since: working };
  const turns = entries.filter((e) => e.kind === 'worker.turn_end').map((e) => e.at);
  return { kind: 'idle', since: latest([summary.lastUserAt, ...since(false), ...turns])! };
}

export function coordinatorList(stage: Stage, q?: DeckScopeQuery) {
  const { base, coordinators } = scoped(stage, q);
  const rows = coordinators
    .filter(({ summary: s }) => s.state === 'open' || recent(s.endedAt, base.asOf, 7))
    .map(({ record, summary, ref: link }) => {
      const { createdAt, lastActivityAt, started, endedAt } = summary;
      const issues = linkedIssues(stage, record.projectId, record.issueIds ?? []).map(ref);
      const quotaAlerts = !record.preference?.quotaAlerts?.length
        ? null
        : (record.quotaAlerts ?? true)
          ? ('on' as const)
          : ('off' as const);
      return {
        ...label(stage, record.projectId),
        ...link,
        createdAt,
        lastActivityAt,
        lastUserAt: summary.lastUserAt,
        started,
        endedAt,
        issues,
        quotaAlerts,
        ...(summary.pendingToolConfirmations ? { pendingToolConfirmations: summary.pendingToolConfirmations } : {}),
        autopilot: summary.autopilot,
        noticeMute: summary.noticeMute,
        deputyUnseen: summary.deputyUnseen,
        phase: phaseOf(record, summary),
        unread: !!summary.settledReply && (summary.readSeq ?? 0) < summary.settledReply.seq,
        progress: Array.from(record.demo.work.status.summary ?? '').slice(0, 280).join('') || null,
      };
    });
  rows.sort(
    (a, b) =>
      Number(!!a.endedAt) - Number(!!b.endedAt) ||
      (b.endedAt ?? b.lastUserAt).localeCompare(a.endedAt ?? a.lastUserAt) ||
      a.id.localeCompare(b.id),
  );
  return {
    ...base,
    rows,
    nextChangeAt: expiry(
      rows.filter((r) => r.endedAt),
      7,
    ),
  };
}

export function attentionList(stage: Stage, q?: DeckScopeQuery) {
  const { base, coordinators } = scoped(stage, q);
  const rows: DeckAttentionRow[] = [];
  for (const { record, summary: s } of coordinators) {
    const source = {
      ...label(stage, s.projectId),
      coordinatorId: s.id,
      coordinatorTitle: s.title,
      noticeMute: s.noticeMute,
      router: s.router,
    };
    for (const a of s.attention) {
      if (a.kind !== 'question') rows.push({ ...source, ...a });
      else {
        const ns = record.demo.work.questions
          .filter((item) => item.askedEntry === a.askedEntry && waitsForUser(item))
          .map((item) => item.n);
        rows.push({ ...source, ...a, firstN: Math.min(...ns), lastN: Math.max(...ns) });
      }
    }
  }
  rows.sort(
    (a, b) =>
      a.since.localeCompare(b.since) ||
      a.coordinatorId.localeCompare(b.coordinatorId) ||
      a.kind.localeCompare(b.kind) ||
      ('n' in a && 'n' in b ? a.n - b.n : 0),
  );
  return { ...base, rows };
}
const waiting = (i: Issue) => !i.run.shelf && tabOf(i) === 'attention';
export function eventList(stage: Stage, q?: DeckScopeQuery) {
  const { base, issues } = scoped(stage, q);
  const rows = issues.filter(waiting).map((i) => {
    const { reason, since } = i.run.attention!;
    return { ...label(stage, i.projectId), ...ref(i), reason, since };
  });
  rows.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
  return { ...base, rows };
}

type Scope = ReturnType<typeof scoped>;
function counts({ issues, coordinators }: Scope): DeckCounts {
  return {
    issueWaitingCount: issues.filter(waiting).length,
    waitingCount: coordinators.reduce((n, c) => n + c.ref.attentionCount, 0),
    routerStopped: coordinators.some((c) => c.ref.routerNeedsUser),
    openIssueCount: issues.filter((i) => i.state === 'open').length,
    openCoordinatorCount: coordinators.filter((c) => c.ref.state === 'open').length,
  };
}
export function projectList(stage: Stage) {
  const all = scoped(stage);
  const comments = history(stage).filter((a) => a.kind === 'comment');
  const rows = stage
    .liveProjects()
    .map((p) => {
      const scope = scoped(stage, { projectId: p.id });
      const { issues, coordinators } = scope;
      const here = comments.filter((a) => issues.some((i) => i.id === a.issueId));
      const entries = coordinators.flatMap(({ record: r }) =>
        r.demo.work.entries.map((e) => ({ at: e.at, key: r.id + ':' + e.seq })),
      );
      const entryAt = latest(entries.map((e) => e.at));
      const entryKey = entryAt
        ? entries
            .filter((e) => e.at === entryAt)
            .map((e) => e.key)
            .sort()
            .join(',')
        : null;
      const issueUpdatedAt = latest(issues.map((i) => i.updatedAt));
      const coordinatorCreatedAt = latest(coordinators.map((c) => c.summary.createdAt));
      const commentPosition = here.at(-1)?.position ?? null;
      // A second Issue can advance without changing the maximum timestamp.
      const activityTotal = (
        issues.reduce((sum, issue) => sum + BigInt(Date.parse(issue.updatedAt)) + 1n, 0n) +
        BigInt(coordinators.length) +
        BigInt(entries.length) +
        BigInt(commentPosition ?? 0)
      ).toString();
      const watermark = { activityTotal, issueUpdatedAt, commentPosition, coordinatorCreatedAt, entryAt, entryKey };
      const lastActivityAt = latest([
        ...issues.map((i) => i.createdAt),
        issueUpdatedAt,
        coordinatorCreatedAt,
        entryAt,
        ...here.map((c) => c.createdAt),
      ]);
      const userAt =
        latest([...issues.map((i) => i.createdAt), ...coordinators.map((c) => c.summary.lastUserAt)]) ?? '';
      return { row: { ...scope.base.scope!, ...counts(scope), lastActivityAt, watermark }, userAt };
    })
    .sort((a, b) => b.userAt.localeCompare(a.userAt) || a.row.id.localeCompare(b.row.id))
    .map(({ row }) => row);
  return { asOf: all.base.asOf, scope: null, rows, totals: counts(all) };
}
export function stats(stage: Stage, q?: DeckScopeQuery): DeckStatsResponse {
  const data = scoped(stage, q);
  const { base, issues } = data;
  const monday = new Date(base.asOf);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const weekStart = monday.toISOString();
  monday.setDate(monday.getDate() + 7);
  const plannedCount = issues.filter((i) => i.planned && i.state === 'open').length;
  const doneThisWeekCount = issues.filter(
    (i) => i.state === 'done' && i.endedAt && i.endedAt >= weekStart && i.endedAt <= base.asOf,
  ).length;
  const rows = base.scope
    ? []
    : stage.liveProjects().map((p) => ({ ...label(stage, p.id), ...counts(scoped(stage, { projectId: p.id })) }));
  return {
    ...base,
    rows,
    weekStart,
    nextChangeAt: monday.toISOString(),
    totals: { ...counts(data), plannedCount, doneThisWeekCount },
  };
}
