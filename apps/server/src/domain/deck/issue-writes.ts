import type {
  DeckCreateIssueInput, DeckIssueWriteResponse, DeckPlannedInput, DeckStateInput, DeckUpdateIssueInput,
  IssueState, IssueStateActor,
} from '@vibench/http';
import type { WebEvent } from '../../bus.ts';
import type { Tx } from '../../db/client.ts';
import { invalidRequest, notFound } from '../../errors.ts';
import { recordOwnActivity } from '../issues/activities.ts';
import { checkEditRevision, issueChanged } from '../issues/changes.ts';
import { type AdmissionCheck, closeIssue, issueByNumber, reopenIssue, requireIssue, updatePlanned } from '../issues/core.ts';
import { createRecord, editRecord } from '../issues/records.ts';
import { requireLiveProject } from '../queries.ts';
import { coordinatorScope } from './relations.ts';
import '../issue-subscriptions.ts';

type Author = Extract<IssueStateActor, { type: 'coordinator' }>;

/** The caller owns the transaction. Publish these events only after the outermost commit. */
function result(tx: Tx, id: string, changed: boolean, events: WebEvent[]) {
  const { projectId, number, state, planned, updatedAt, endedAt } = requireIssue(tx, id);
  const issue: DeckIssueWriteResponse = { id, projectId, number, state, planned, updatedAt, endedAt };
  if (changed) events.push({ type: 'deck.changed', projectId, issueIds: [id] });
  return { issue, changed, events };
}

function checkScope(tx: Tx, projectId: string, by: Author) {
  if (coordinatorScope(tx, by.coordinatorId).hostTag !== projectId) throw notFound('Issue');
}

export function createDeckIssue(
  tx: Tx, input: DeckCreateIssueInput, userId: string, now: Date, by?: Author, activityId?: string,
) {
  if (by) checkScope(tx, input.projectId, by);
  requireLiveProject(tx, input.projectId);
  const { id, events } = createRecord(tx, input.projectId, input, now, { ownerId: userId, by, activityId });
  events.push(...issueChanged(tx, id, now.toISOString(), 'refreshed'));
  return result(tx, id, true, events);
}

function editing(tx: Tx, id: string, expectedUpdatedAt: string) {
  const issue = requireIssue(tx, id);
  requireLiveProject(tx, issue.projectId);
  if (!expectedUpdatedAt) throw invalidRequest('请提供编辑时的 Issue 更新时间');
  checkEditRevision(issue.updatedAt, expectedUpdatedAt);
  return issue;
}

export function updateDeckIssue(tx: Tx, id: string, input: DeckUpdateIssueInput, userId: string, now: Date) {
  const issue = editing(tx, id, input.expectedUpdatedAt);
  const changes = editRecord(tx, issue, input, userId, now);
  if (!changes.length) return result(tx, id, false, []);
  const at = now.toISOString();
  const activity = recordOwnActivity(tx, { issueId: id, kind: 'edited', data: { changes } }, at);
  return result(tx, id, true, [...issueChanged(tx, id, at, 'edited'), ...activity.webEvents]);
}

export function setDeckPlanned(tx: Tx, id: string, input: DeckPlannedInput, now: Date) {
  const issue = editing(tx, id, input.expectedUpdatedAt);
  if (input.planned === issue.planned) return result(tx, id, false, []);
  return result(tx, id, true, updatePlanned(tx, id, input.planned, now.toISOString()));
}

function setState(tx: Tx, id: string, state: IssueState, by: IssueStateActor, now: Date, isAdmitting: AdmissionCheck) {
  const at = now.toISOString();
  const change = state === 'open'
    ? reopenIssue(tx, id, at, { by })
    : closeIssue(tx, id, state, at, { by, isAdmitting });
  return result(tx, id, change.id !== undefined, change.webEvents);
}

export function setDeckState(tx: Tx, id: string, input: DeckStateInput, now: Date, isAdmitting: AdmissionCheck) {
  editing(tx, id, input.expectedUpdatedAt);
  return setState(tx, id, input.state, { type: 'user' }, now, isAdmitting);
}

export function setCoordinatorIssueState(
  tx: Tx, projectId: string, number: number, state: IssueState, by: Author, now: Date, isAdmitting: AdmissionCheck,
) {
  checkScope(tx, projectId, by);
  const issue = issueByNumber(tx, projectId, number);
  if (!issue) throw notFound('Issue');
  return setState(tx, issue.id, state, by, now, isAdmitting);
}
