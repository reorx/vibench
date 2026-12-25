import { recentRuns, dependencyRuns } from '../issue-sessions/runs.ts';
import { mainViewOf, toIssueView } from './issue.ts';
import type { IssueGlance, WorkbenchList } from '@vibench/http';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import { categories, kanbanPlacements, issueItems, issueItemVersions, projects, sessions } from '../../db/schema.ts';
import { factsOfMany } from '../issue-sessions/facts.ts';
import { pendingInputsFor } from '../issue-sessions/pending.ts';
import { itemTable, itemTablesOf } from '../issue-sessions/items.ts';
import { planTitle } from '../issue-sessions/activities.ts';
import { versionViews } from '../issue-sessions/issue-items.ts';
import { attachmentsOf } from '../issues/attachments.ts';
import { liveProjects } from '../live-projects.ts';
import { findRequest, worktreesOf } from '../queries.ts';
import { queueEntries } from '../issue-sessions/queue.ts';
import { latestSubmissionsOf } from '../issue-sessions/submissions.ts';
import { toProjectView, type SessionRow } from '../views.ts';
import { isBlockingRequest, waitingForSessions } from '../waiting.ts';

/** All cards in one snapshot; clients assign tabs and sort within projects. */
export function listWorkbench(tx: Tx, now: Date, only?: { issueIds: string[] }): WorkbenchList {
  const cutoff = new Date(now.getTime() - 14 * 86400000).toISOString();
  const projectViews = tx.select().from(projects).where(liveProjects).orderBy(asc(projects.createdAt), asc(sql`rowid`)).all().map(toProjectView);
  const shown = new Set(projectViews.map((p) => p.id));
  const rows = recentRuns(tx, cutoff, only?.issueIds).filter((row) => shown.has(row.projectId));
  if (!rows.length) return { projects: projectViews, cards: [] };
  const ids = rows.map(r => r.id);
  const byIssue = new Map<string, SessionRow[]>();
  // The issues' own sessions: a side agent's (finding a summary) is not one of them.
  for (const session of tx.select().from(sessions).where(and(inArray(sessions.issueId, ids), eq(sessions.role, 'coding'))).orderBy(asc(sessions.createdAt), asc(sql`rowid`)).all()) {
    const group = byIssue.get(session.issueId) ?? [];
    group.push(session);
    byIssue.set(session.issueId, group);
  }
  const current = [...byIssue.values()].map(group => group.at(-1)!);
  // Every session's, for the issue to read as its detail does; the glance only looks at the main one's.
  const allSessions = [...byIssue.values()].flat();
  // Read for all the sessions at once (review rl-p6-rev8 B3).
  const facts = factsOfMany(tx, allSessions);
  const waiting = waitingForSessions(tx, allSessions, facts);
  const pending = pendingInputsFor(tx, allSessions);
  const placements = tx.select({ issueId: kanbanPlacements.issueId, category: categories })
    .from(kanbanPlacements).innerJoin(categories, eq(categories.id, kanbanPlacements.categoryId))
    .where(inArray(kanbanPlacements.issueId, ids)).all();
  const categoryByIssue = new Map(placements.map(p => [p.issueId, p.category]));
  const deps = dependencyRuns(tx, ids);
  const requests = itemTablesOf(tx, current.map(s => s.id)).flatMap(({ table, sessionIds }) => tx.select().from(table).where(and(inArray(table.sessionId, sessionIds), eq(table.kind, 'request'), sql`json_extract(${table.data}, '$.state') = 'pending'`,
    or(sql`json_extract(${table.data}, '$.request.kind') = 'question'`, sql`json_extract(${table.data}, '$.toolName') = 'AskUserQuestion'`))).orderBy(desc(table.id)).all());
  // Only current pending plans cross the boundary with their full content; old versions can be large.
  const undecided = current.length ? tx.select({ versionId: issueItemVersions.id, sessionId: issueItemVersions.sessionId, requestId: issueItemVersions.requestId }).from(issueItemVersions)
    .innerJoin(issueItems, eq(issueItems.id, issueItemVersions.issueItemId))
    .where(and(inArray(issueItems.issueId, ids), inArray(issueItemVersions.sessionId, current.map(s => s.id)), sql`${issueItemVersions.decision} IS NULL`, isNull(issueItemVersions.endedAs)))
    .all() : [];
  const requested = undecided.filter(({ sessionId, requestId }) => {
    const data = requestId === null ? undefined : findRequest(tx, sessionId!, requestId)?.data;
    return data?.kind === 'request' && data.state === 'pending';
  });
  const plans = requested.length ? tx.select({ versionId: issueItemVersions.id, itemId: issueItems.id, issueId: issueItems.issueId, content: issueItemVersions.content }).from(issueItemVersions)
    .innerJoin(issueItems, eq(issueItems.id, issueItemVersions.issueItemId))
    .where(inArray(issueItemVersions.id, requested.map(p => p.versionId)))
    .orderBy(desc(issueItemVersions.version)).all() : [];
  const versionById = new Map(versionViews(tx, inArray(issueItemVersions.id, plans.map(p => p.versionId))).map(v => [v.id, v]));
  const worktrees = worktreesOf(tx, ids);
  const submissions = latestSubmissionsOf(tx, allSessions);
  const attachments = attachmentsOf(tx, ids);
  const entries = queueEntries(tx);
  const cards = rows.map(row => {
    const group = byIssue.get(row.id) ?? [];
    const session = group.at(-1);
    const category = categoryByIssue.get(row.id)!;
    const dependencies = deps.filter(d => d.issueId === row.id).map(({ issueId, ...d }) => d);
    const glance: IssueGlance = { category: { name: category.name, type: category.type }, dependencies };
    if (session) {
      const question = requests.find(r => { const data = r.data; return r.sessionId === session.id && data.kind === 'request' && data.request.kind === 'question' && isBlockingRequest(data); });
      if (question && waiting.get(session.id) === 'question') {
        const data = question.data;
        if (data.kind === 'request' && data.request.kind === 'question') {
          const questions = data.request.questions ?? data.request.previewQuestions;
          glance.question = { first: questions?.[0]?.question ?? '提问', count: questions?.length ?? 0 };
        }
      }
      const plan = plans.find(p => p.issueId === row.id && versionById.get(p.versionId)?.state === 'pending');
      if (plan) glance.plan = { itemId: plan.itemId, version: versionById.get(plan.versionId)!.version, title: planTitle(plan.content) ?? null };
      const items = itemTable(tx, session.id);
      const last = tx.select().from(items).where(and(eq(items.sessionId, session.id), eq(items.kind, 'assistant_text'))).orderBy(desc(items.id)).limit(1).get();
      if (last?.data.kind === 'assistant_text') glance.lastText = { excerpt: last.data.text.slice(0, 300), at: last.createdAt };
      const activity = tx.select().from(items).where(and(eq(items.sessionId, session.id), inArray(items.kind, ['tool_call', 'assistant_text']))).orderBy(desc(items.id)).limit(1).get();
      if (activity?.data.kind === 'assistant_text') glance.activity = { kind: 'text', text: activity.data.text.slice(0, 300), at: activity.createdAt };
      if (activity?.data.kind === 'tool_call') glance.activity = { kind: 'tool_call', text: `${activity.data.name}${activity.data.summary ? ` ${activity.data.summary}` : ''}`, at: activity.createdAt };
    }
    return { issue: toIssueView(tx, row, category.id, dependencies.map(d => d.id), group.map(each => ({ ...each, ...facts.get(each.id)! })), worktrees.get(row.id) ?? null, waiting, submissions, attachments.get(row.id), mainViewOf(tx, row, group, worktrees.get(row.id) ?? null, entries, facts), pending), glance };
  });
  return { projects: projectViews, cards };
}
