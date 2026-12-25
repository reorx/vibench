import type { DatabaseSync, SQLOutputValue, SQLInputValue } from 'node:sqlite';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { WebEvent } from '../../bus.ts';
import type { Tx } from '../../db/client.ts';
import { issueDependencies, issueRevisions, issueRuns, issues, projects, type IssueStatus } from '../../db/schema.ts';
import { requireIssue } from '../issues/core.ts';
import { issueChanged } from '../issues/changes.ts';
import { notFound } from '../../errors.ts';
import { liveProjects } from '../live-projects.ts';
import { dequeue } from './queue.ts';

// A missing execution is a draft in legacy views. Never consult the viewer's preferences.
function defaultRun({ id, number }: Pick<typeof issues.$inferSelect, 'id' | 'number'>): typeof issueRuns.$inferSelect {
  return {
    issueId: id, taskBranch: `vibench/${number}`, deviceId: null,
    agent: 'claude', provider: 'subscription', model: 'opus', effort: null,
    initialKind: 'planning', designSkills: true, planMode: true, workspace: 'main', extraRequirements: null,
    executeAgent: null, executeProvider: null, executeModel: null, executeEffort: null,
    autoReview: false, reviewAgent: null, reviewProvider: null, reviewModel: null, reviewEffort: null,
    verificationMode: 'auto', verificationAgent: null, verificationProvider: null, verificationModel: null, verificationEffort: null,
    autoMerge: false, mergeAgent: null, mergeProvider: null, mergeModel: null, mergeEffort: null,
    claudeRuntimeOverride: null, status: 'draft', errorText: null, endedAt: null, toMergeAt: null,
    attentionReason: null, attentionSince: null, attentionPushedSince: null, attentionActivityId: null,
    attentionReportId: null, attentionNote: null, shelvedReason: null, shelvedAt: null,
    mainReleasedAt: null, mainReclaimedAt: null,
  };
}

function snapshots(tx: Tx) {
  return tx.select({ issue: issues, run: issueRuns, revision: issueRevisions.revision, startRevision: issueRevisions.startRevision })
    .from(issues)
    .innerJoin(issueRevisions, eq(issueRevisions.issueId, issues.id))
    .leftJoin(issueRuns, eq(issueRuns.issueId, issues.id));
}

// A real execution's nulls are meaningful. Only default the entire row if absent.
function snapshot({ issue, run, revision, startRevision }: ReturnType<ReturnType<typeof snapshots>['all']>[number]) {
  return { ...issue, ...(run ?? defaultRun(issue)), issueEndedAt: issue.endedAt, revision, startRevision: startRevision ?? revision };
}

export type RunSnapshot = NonNullable<ReturnType<typeof findRun>>;
type NewRun = typeof issueRuns.$inferInsert;
type AttentionFields = Pick<RunSnapshot,
  'attentionReason' | 'attentionSince' | 'attentionActivityId' | 'attentionReportId' |
  'attentionNote' | 'shelvedReason' | 'shelvedAt'
>;
type Settings = Omit<NewRun, keyof AttentionFields | 'attentionPushedSince' | 'issueId' | 'endedAt' | 'mainReleasedAt' |
  'mainReclaimedAt' | 'status' | 'toMergeAt' | 'errorText'>;

export function findRun(tx: Tx, issueId: string) {
  const row = snapshots(tx).where(eq(issues.id, issueId)).get();
  return row && snapshot(row);
}

export function runOf(tx: Tx, issueId: string): RunSnapshot {
  const run = findRun(tx, issueId);
  if (!run) throw notFound('Issue');
  return run;
}

const statusOrDraft = sql<IssueStatus>`coalesce(${issueRuns.status}, 'draft')`;

export function runStatus(tx: Tx, issueId: string) {
  return tx.select({ status: statusOrDraft }).from(issues)
    .leftJoin(issueRuns, eq(issueRuns.issueId, issues.id)).where(eq(issues.id, issueId)).get();
}

export function runStatuses(tx: Tx, ids: string[]) {
  const rows = tx.select({ id: issues.id, status: statusOrDraft }).from(issues)
    .leftJoin(issueRuns, eq(issueRuns.issueId, issues.id)).where(inArray(issues.id, ids)).all();
  return new Map(rows.map(row => [row.id, row.status]));
}

export function projectRuns(tx: Tx, projectId: string, order: 'recent' | 'number') {
  const by = order === 'number' ? [issues.number] : [desc(issues.createdAt), desc(issues.id)];
  return snapshots(tx).where(eq(issues.projectId, projectId)).orderBy(...by).all().map(snapshot);
}

// Workbench and its dependency badges use the same state. Commands still read the stored run status.
function displayStatus() {
  return sql<IssueStatus>`case when ${notInArray(issueRuns.status, ['draft', 'done', 'cancelled'])}
    then ${issueRuns.status} else case ${issues.state}
      when 'open' then 'draft' when 'done' then 'done' else 'cancelled' end end`;
}

/** The attention tab, excluding shelved executions. Closing an Issue alone does not end its run. */
export function waitingForUserRuns(tx: Tx, projectId?: string) {
  return tx.select({
    projectId: issues.projectId, projectName: projects.name, id: issues.id, number: issues.number, title: issues.title,
    reason: issueRuns.attentionReason, since: issueRuns.attentionSince,
  }).from(issueRuns).innerJoin(issues, eq(issues.id, issueRuns.issueId))
    .innerJoin(projects, eq(projects.id, issues.projectId)).where(and(
      liveProjects,
      projectId === undefined ? undefined : eq(issues.projectId, projectId),
      notInArray(displayStatus(), ['draft', 'done', 'cancelled']),
      isNotNull(issueRuns.attentionReason), isNotNull(issueRuns.attentionSince),
      or(isNull(issueRuns.shelvedAt), isNull(issueRuns.shelvedReason)),
    )).all().map(row => ({ ...row, reason: row.reason!, since: row.since! }));
}

export function recentRuns(tx: Tx, cutoff: string, ids?: string[]) {
  return snapshots(tx).where(and(
    ids ? inArray(issues.id, ids) : undefined,
    or(notInArray(displayStatus(), ['done', 'cancelled']), gte(issues.endedAt, cutoff)),
  )).all().map(snapshot);
}

export function dependencyRuns(tx: Tx, ids: string[]) {
  return tx.select({ issueId: issueDependencies.issueId, id: issues.id, number: issues.number, title: issues.title, status: displayStatus() })
    .from(issueDependencies).innerJoin(issues, eq(issues.id, issueDependencies.dependsOnIssueId))
    .leftJoin(issueRuns, eq(issueRuns.issueId, issues.id))
    .where(inArray(issueDependencies.issueId, ids)).orderBy(issues.id).all();
}

export function unreleasedRuns(tx: Tx, projectId: string, excluded: readonly IssueStatus[]) {
  return snapshots(tx)
    .where(and(eq(issues.projectId, projectId), isNotNull(issueRuns.issueId), notInArray(issueRuns.status, [...excluded]), isNull(issueRuns.mainReleasedAt)))
    .orderBy(asc(issues.number)).all().map(snapshot);
}

export function insertRun(tx: Tx, row: NewRun) {
  tx.insert(issueRuns).values(row).run();
}

// Only execution commands call this in their write transaction. On first write, insert
// the draft the reader saw with this command's changes. The caller reads back the result.
function writeRun(tx: Tx, issueId: string, changes: Partial<Omit<NewRun, 'issueId'>>) {
  const result = tx.update(issueRuns).set(changes).where(eq(issueRuns.issueId, issueId)).run();
  if (Number(result.changes) === 0) insertRun(tx, { ...defaultRun(requireIssue(tx, issueId)), ...changes });
}

// These writes participate in compound commands. The caller controls when to advance
// the revision and publish a snapshot, exactly once for each original notification.
export function updateSettings(tx: Tx, id: string, settings: Partial<Settings>) {
  if (Object.keys(settings).length) writeRun(tx, id, settings);
}

export function updateAttention(tx: Tx, id: string, changes: Partial<AttentionFields>) {
  if (Object.keys(changes).length) writeRun(tx, id, changes);
}

export function attentionForPush(tx: Tx, id: string) {
  return tx.select({
    status: issueRuns.status, reason: issueRuns.attentionReason, since: issueRuns.attentionSince, pushedSince: issueRuns.attentionPushedSince,
  }).from(issueRuns).where(eq(issueRuns.issueId, id)).get();
}

export function markAttentionPushed(tx: Tx, id: string, since: string | null) {
  tx.update(issueRuns).set({ attentionPushedSince: since }).where(eq(issueRuns.issueId, id)).run();
}

export function updateMainHold(tx: Tx, id: string, changes: Pick<NewRun, 'mainReleasedAt' | 'mainReclaimedAt'>) {
  writeRun(tx, id, changes);
}

export function updateRunError(tx: Tx, id: string, errorText: string) {
  writeRun(tx, id, { errorText });
}

export function resetAfterRemoval(tx: Tx, id: string, draft: boolean) {
  writeRun(tx, id, {
    attentionReason: null, attentionSince: null, attentionPushedSince: null, attentionActivityId: null,
    attentionReportId: null, attentionNote: null, shelvedReason: null, shelvedAt: null, endedAt: null,
    ...(draft && { mainReleasedAt: null, mainReclaimedAt: null }),
  });
}

type RunStatusListener = (tx: Tx, before: IssueStatus, after: RunSnapshot, timestamp: string) => void;
const listeners = new Set<RunStatusListener>();

export function onRunStatusChanged(listener: RunStatusListener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Synchronous followers see the new status before any snapshot is built, even for deferred pushes. */
export function setRunStatus(
  tx: Tx,
  issueId: string,
  changes: { status: IssueStatus; errorText: string | null; toMergeAt?: string | null },
  timestamp: string,
  delivery: 'now' | 'defer' | 'withIssue' = 'now',
): WebEvent[] {
  const before = runOf(tx, issueId).status;
  const closed = changes.status === 'done' || changes.status === 'cancelled';
  const endedAt = closed ? timestamp : null;
  writeRun(tx, issueId, { ...changes, ...(before !== changes.status && { endedAt }) });
  const after = runOf(tx, issueId);
  for (const listener of listeners) listener(tx, before, after, timestamp);
  const dropped =
    before === 'waiting' && after.status !== 'waiting' ? dequeue(tx, issueId, 'dropped', timestamp).webEvents : [];
  // Closing or reopening both in one command advances the revision once, through the Issue.
  if (delivery === 'withIssue') return dropped;
  return [...dropped, ...issueChanged(tx, issueId, timestamp, 'touched', delivery)];
}

// Offline scripts deliberately inspect raw rows without migrating the target database.
// The removal preview needs both the original column values and the SQLite rowid.
type StoredRun = Record<string, SQLOutputValue> & { _rowid: number };
type WithoutRun = Record<string, SQLOutputValue> & { _rowid: null };

export function storedRun(db: DatabaseSync, id: string) {
  return db.prepare(`
    SELECT r.rowid AS _rowid, i.id, i.projectId, i.number, i.title, i.endedAt AS issueEndedAt, r.*, v.revision
    FROM issues i LEFT JOIN issue_runs r ON r.issueId = i.id
    JOIN issue_revisions v ON v.issueId = i.id WHERE i.id = ?
  `).get(id) as StoredRun | WithoutRun | undefined;
}

export function verificationClearing(issue: StoredRun) {
  const columns = [
    'errorText',
    'attentionActivityId',
    'attentionReportId',
    'attentionReason',
    'attentionSince',
    'attentionPushedSince',
    'attentionNote',
  ].filter((column) => issue[column] !== null);
  return columns.length ? { table: 'issue_runs', row: issue, columns } : undefined;
}

export function otherRunReferencing(
  db: DatabaseSync, issueId: string, field: 'attentionActivityId' | 'attentionReportId',
  ids: Set<SQLOutputValue | undefined>,
) {
  if (!ids.size) return;
  const keys = [...ids] as SQLInputValue[];
  return db.prepare(
    `SELECT issueId AS id FROM issue_runs WHERE issueId != ? AND ${field} IN (${keys.map(() => '?').join(', ')}) ORDER BY rowid LIMIT 1`,
  ).get(issueId, ...keys);
}

export function moveStoredRun(
  db: DatabaseSync, issueId: string, number: number, releasedAt: string | null,
) {
  const result = db.prepare('UPDATE issue_runs SET taskBranch = ?, mainReleasedAt = ? WHERE issueId = ?')
    .run(`vibench/${number}`, releasedAt, issueId);
  if (Number(result.changes) !== 1) throw new Error(`Issue ${issueId} 的执行记录未更新`);
}
