import type { SessionsApi } from '@vibench/sessions';
import { and, asc, eq } from 'drizzle-orm';
import type { WebEvent } from '../../bus.ts';
import type { Tx } from '../../db/client.ts';
import { issues, sessions } from '../../db/schema.ts';
import { findSessionOfIssue } from '../queries.ts';
import { isAlive, isEnded, type SessionRow } from '../views.ts';
import { type SessionFacts, factsOfMany, onDevice } from './facts.ts';
import { cancelWaiting } from './guards.ts';
import { NO_POLICY, activePolicy, configurePolicy } from './launch.ts';
import { queueEntries } from './queue.ts';
import { projectRuns } from './runs.ts';

// What the Issues' own sessions of a Project do when it is deleted and restored (domain/project-management.ts,
// kb/plans/2026-12-25-project-management/index.md). The Issues stay as they are: only what runs stops.

type Fact = SessionRow & SessionFacts;

function codingSessions(tx: Tx, projectId: string): Fact[] {
  const rows = tx
    .select({ session: sessions })
    .from(sessions)
    .innerJoin(issues, eq(issues.id, sessions.issueId))
    .where(and(eq(issues.projectId, projectId), eq(sessions.role, 'coding')))
    .all()
    .map((row) => row.session);
  const facts = factsOfMany(tx, rows);
  return rows.map((row) => ({ ...row, ...facts.get(row.id)! }));
}

/** Its process is there, or it comes back by itself: after a restart, or once its usage limit resets. */
function goesOn(session: Fact): boolean {
  if (session.readOnly !== null) return false;
  return isAlive(session) || session.autoResume === 'continue' || session.usageLimit?.continueAt != null;
}

const waitingIn = (tx: Tx, projectId: string) =>
  queueEntries(tx).filter((entry) => entry.projectId === projectId && entry.failedAt === null);

/** The Issues that something of their own sessions goes on for: what the user agrees to stop. */
export function busyIssues(tx: Tx, projectId: string) {
  const ids = new Set([
    ...codingSessions(tx, projectId)
      .filter(goesOn)
      .map((session) => session.issueId),
    ...waitingIn(tx, projectId).map((entry) => entry.issueId),
  ]);
  if (!ids.size) return [];
  return tx
    .select({ id: issues.id, number: issues.number, title: issues.title })
    .from(issues)
    .where(eq(issues.projectId, projectId))
    .orderBy(asc(issues.number))
    .all()
    .filter((issue) => ids.has(issue.id));
}

/**
 * In the transaction that deletes the Project: what waits leaves the queue, what goes on is stopped, and no session
 * resumes or continues by itself. The stops go out after the commit, at once or when the device is back.
 */
export function leaveProject(
  tx: Tx,
  api: SessionsApi,
  projectId: string,
  timestamp: string,
): { events: WebEvent[]; stopped: { id: string; issueId: string }[]; sessionIds: string[] } {
  const events = waitingIn(tx, projectId).flatMap((entry) => cancelWaiting(tx, entry.issueId, timestamp, 'dropped'));
  const all = codingSessions(tx, projectId);
  for (const session of all) configurePolicy(tx, api, session, NO_POLICY);
  const stopped = all.filter((session) => goesOn(session) && onDevice(tx, session.id));
  for (const { id } of stopped) api.stop(tx, id);
  return { events, stopped: stopped.map(({ id, issueId }) => ({ id, issueId })), sessionIds: all.map(({ id }) => id) };
}

/** In the transaction that restores it: the main sessions take care of themselves again. Nothing starts. */
export function returnToProject(tx: Tx, api: SessionsApi, projectId: string, backgroundTimeoutMs: number): void {
  for (const run of projectRuns(tx, projectId, 'number')) {
    const main = isEnded(run) ? undefined : findSessionOfIssue(tx, run.id);
    if (main) configurePolicy(tx, api, main, activePolicy(backgroundTimeoutMs));
  }
}
