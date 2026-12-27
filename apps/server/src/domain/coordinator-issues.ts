import type { ActivityDataByKind, IssueState } from '@vibench/http';
import { creationReceipt, ownActivityPage } from './issues/activities.ts';
import { posix } from 'node:path';
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_ISSUE, attachmentName, uniqueAttachmentName } from '@vibench/connection/attachments';
import type { WebEventBus } from '../bus.ts';
import type { AdmissionCheck } from './issues/core.ts';
import { stageUpload } from './issues/attachments.ts';
import { checkComment, recordComment } from './issues/comments.ts';
import { projectRuns, runOf } from './issue-sessions/runs.ts';
import { createDeckIssue, setCoordinatorIssueState } from './deck/issue-writes.ts';
import { isBlank } from './text.ts';
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { ToolRejection, type CoordinatorRow, type HostTool, type ToolDef, type ToolContext, type Prepared } from '@vibench/coordinator';
import {
  coordinatorAuthorName, coordinatorComments, coordinatorPlan, deckIssue, deckIssueList, deckIssueToolText as words,
  type DeckIssueHistory, type DeckIssueInput,
} from '@vibench/prompts';
import type { SessionsApi } from '@vibench/sessions';
import type { Db, Tx } from '../db/client.ts';
import { ISSUE_STATES, issueItemVersions, devices, issueDependencies, issues, issueWorktrees } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import { agentComments, agentIssueId } from './issue-views/agent-api.ts';
import { AttachmentDeliveryError, deliverFile } from './attachment-delivery.ts';
import { fileText } from './files.ts';
import { issueTree, type Material } from './issue-materials.ts';

// Below Claude Code’s foreground character and default token limits (claude-code-behavior.md N17).
const INLINE_BYTES = 16 * 1024;
const issue = z.number().int().positive().describe(words.issue);
const readArgs = z.strictObject({ issue });
const fileArgs = z.strictObject({ issue, path: z.string().describe(words.path) });
const state = z.enum(ISSUE_STATES, { error: words.invalidStatus });
const listArgs = z.strictObject({ status: z.array(state).optional().describe(words.status) });
const stateArgs = z.strictObject({ issue, state: state.describe(words.state) });

function scope(row: CoordinatorRow) {
  return { projectId: row.hostTag, deviceId: row.deviceId, issueId: null, sessionId: null };
}

function rejection(error: unknown, number: number) {
  if (error instanceof AppError) {
    if (error.code === 'issue_not_found' || error.code === 'not_found') return new ToolRejection(words.missing(number));
    if (error.code === 'issue_admission_in_progress') return new ToolRejection(words.claiming(number));
  }
  return error;
}

function materialPath(leaf: Material) {
  if (leaf.role === 'plan') return 'plan/v' + leaf.version;
  const name = leaf.name.replace(/[%#/\x00-\x1f\x7f]/g, encodeURIComponent);
  if (leaf.role === 'attachment') return 'attachments/' + name;
  if (leaf.role === 'legacy') return `legacy-artifacts/v${leaf.version}/${name}`;
  if (leaf.role === 'artifact') return `artifacts/${leaf.number}/${name}`;
  const prefix = `${leaf.kind}s/${leaf.number}/`;
  if (leaf.role === 'evidence') return prefix + 'evidence/' + name;
  return prefix + (leaf.role === 'report' ? 'report' : 'verification-plan');
}

function directory(tx: Tx, issueId: string) {
  const leaves = new Map<string, Material>();
  const tree = issueTree(tx, issueId, { full: true, type: null }, (leaf) => {
    const path = materialPath(leaf);
    // A repeated upload name must never hide an earlier file. Literal % is escaped above.
    let key = path;
    for (let n = 2; leaves.has(key); n++) key = path + '%~' + n;
    leaves.set(key, leaf);
  });
  return { tree, leaves };
}

async function snapshot(sessions: SessionsApi, row: CoordinatorRow, issueId: string, name: string, text: string) {
  const bytes = Buffer.from(text);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const result = await sessions.deliverFiles(row.deviceId, issueId, [
    { id: sha256, name, mime: 'text/markdown', size: bytes.length, sha256, read: () => bytes },
  ]);
  if (!result.ok) throw new ToolRejection(words.failed(result.error.code + ': ' + result.error.message));
  return result.value[0]!.path;
}

// Only the Issue's own table can distinguish older closures from execution-only events.
function issueHistory(tx: Tx, id: string): DeckIssueHistory[] {
  const result: DeckIssueHistory[] = [];
  let previous: IssueState = 'open';
  for (const { createdAt: at, kind, data } of ownActivityPage(tx, id, undefined, Number.MAX_SAFE_INTEGER).reverse()) {
    if (kind === 'coordinator_started' || kind === 'coordinator_ended') {
      const event = data as ActivityDataByKind[typeof kind];
      result.push({ at, kind, title: event.title, ...('reopened' in event && { reopened: event.reopened }) });
    } else if (kind === 'state_changed') {
      const { from, to, by } = data as ActivityDataByKind['state_changed'];
      result.push({ at, kind, from, to, by: by.type === 'coordinator' ? coordinatorAuthorName(by) : by.type });
      previous = to;
    } else if (kind === 'accepted' || kind === 'cancelled' || kind === 'reopened') {
      if (kind === 'accepted' && (data as ActivityDataByKind['accepted']).stage === 'to_merge') continue;
      const to = kind === 'accepted' ? 'done' : kind === 'cancelled' ? 'dropped' : 'open';
      if (previous !== to) result.push({ at, kind: 'state_changed', from: previous, to });
      previous = to;
    }
  }
  return result;
}

function issueInput(tx: Tx, id: string): DeckIssueInput {
  const { number, title, state, description, extraRequirements, workspace, projectId } = runOf(tx, id);
  const worktree = tx.select({ branch: issueWorktrees.branch, target: issueWorktrees.target, path: issueWorktrees.path })
    .from(issueWorktrees).where(eq(issueWorktrees.issueId, id)).get() ?? null;
  const dependsOn = tx.select({ number: issues.number, title: issues.title, state: issues.state })
    .from(issueDependencies).innerJoin(issues, eq(issues.id, issueDependencies.dependsOnIssueId))
    .where(and(eq(issueDependencies.issueId, id), eq(issues.projectId, projectId))).orderBy(issues.id).all();
  return { number, title, state, description, extraRequirements, workspace, worktree, dependsOn, history: issueHistory(tx, id) };
}

async function readIssue(db: Db, sessions: SessionsApi, row: CoordinatorRow, id: string) {
  const { tree, leaves } = directory(db, id);
  const paths = [...leaves.keys()];
  const issue = issueInput(db, id);
  const comments = coordinatorComments(agentComments(db, id));
  const full = deckIssue(issue, comments, tree, paths);
  if (Buffer.byteLength(full) <= INLINE_BYTES) return full;

  // If the directory or description alone fills the budget, keep the whole Issue accessible.
  const wholeIssue = async () => words.delivered(await snapshot(sessions, row, id, 'issue.md', full));
  const preview = (lines: string[], path: string) =>
    deckIssue(issue, lines, tree, paths, words.comments(comments.length, path));
  if (!comments.length || Buffer.byteLength(preview([], '')) > INLINE_BYTES) return wholeIssue();
  const path = await snapshot(sessions, row, id, 'comments.md', comments.join('\n'));
  let remaining = INLINE_BYTES - Buffer.byteLength(preview([], path));
  if (remaining < 0) return wholeIssue();
  let start = comments.length;
  while (start > 0) {
    remaining -= Buffer.byteLength(comments[start - 1]!) + 1; // newline before each comment
    if (remaining < 0) break;
    start--;
  }
  return preview(comments.slice(start), path);
}

async function readMaterial(
  db: Db,
  gateway: DispatcherGateway,
  sessions: SessionsApi,
  row: CoordinatorRow,
  issueId: string,
  leaf: Material,
): Promise<string> {
  if (leaf.role === 'plan') {
    const version = db.select().from(issueItemVersions).where(eq(issueItemVersions.id, leaf.id)).get()!;
    const render = (body: string) => coordinatorPlan(leaf.state, body, version.annotations, version.comment);
    const full = render(version.content);
    if (Buffer.byteLength(full) <= INLINE_BYTES) return full;
    const name = 'plan-' + leaf.id + '.md';
    if (Buffer.byteLength(render(words.delivered(''))) <= INLINE_BYTES) {
      const path = await snapshot(sessions, row, issueId, name, version.content);
      const result = render(words.delivered(path));
      if (Buffer.byteLength(result) <= INLINE_BYTES) return result;
    }
    return words.delivered(await snapshot(sessions, row, issueId, name, full));
  }
  if (!/\.html?$/i.test(leaf.name)) {
    const text = fileText(db, leaf.id);
    if (text !== null && Buffer.byteLength(text) <= INLINE_BYTES) return text;
  }
  return words.delivered(await deliverFile(db, gateway, row.deviceId, issueId, leaf.id));
}

const commentArgs = z.strictObject({ issue, text: z.string().describe(words.text) });
const createArgs = z.strictObject({
  title: z.string().describe(words.title),
  description: z.string().describe(words.description),
});
const workerArgs = createArgs.extend({
  attachments: z.array(z.string().min(1)).max(ATTACHMENTS_PER_ISSUE).optional().describe(words.attachments),
});

function author({ coordinator, worker, caller }: ToolContext) {
  return {
    type: 'coordinator' as const, coordinatorId: coordinator.id, title: coordinator.title,
    worker: worker?.name ?? null, sessionId: caller.sessionId,
  };
}

interface PreparedFiles {
  deadline: number;
  files: { name: string; bytes: Buffer; sha256: string }[];
}

function writeTools(db: Db, sessions: SessionsApi, bus: WebEventBus, now: () => Date, isAdmitting: AdmissionCheck): HostTool[] {
  const setState: ToolDef<z.infer<typeof stateArgs>> = {
    scope: 'local',
    name: 'set_issue_state',
    description: words.setState,
    args: stateArgs,
    sideEffect: true,
    onDemand: true,
    handler(transaction, context, { issue, state }) {
      try {
        const { events, changed } = setCoordinatorIssueState(
          transaction as Tx, context.coordinator.hostTag, issue, state, author(context), now(), isAdmitting,
        );
        if (changed) context.afterCommit(() => bus.publish(events));
        return { text: words.stateSet(issue, state, changed), links: ['#' + issue] };
      } catch (error) {
        throw rejection(error, issue);
      }
    },
  };

  const comment: ToolDef<z.infer<typeof commentArgs>> = {
    scope: 'local',
    name: 'comment_issue',
    description: words.comment,
    args: commentArgs,
    sideEffect: true,
    handler(transaction, context, { issue, text }) {
      const tx = transaction as Tx;
      try {
        const id = agentIssueId(tx, scope(context.coordinator), issue);
        checkComment(text);
        const { webEvents } = recordComment(tx, id, { text, author: author(context) }, now().toISOString());
        context.afterCommit(() => bus.publish([
          ...webEvents, { type: 'deck.changed', projectId: context.coordinator.hostTag, issueIds: [id] },
        ]));
        return { text: words.commented(issue), links: ['#' + issue] };
      } catch (error) {
        if (error instanceof AppError && error.code === 'invalid_request') throw new ToolRejection(error.message);
        throw rejection(error, issue);
      }
    },
  };

  const create: ToolDef<z.infer<typeof createArgs>> = {
    scope: 'local',
    name: 'create_issue',
    description: words.create,
    args: createArgs,
    sideEffect: true,
    handler(transaction, context, { title, description }, prepared) {
      if (isBlank(title) || isBlank(description)) throw new ToolRejection(words.blank);
      const tx = transaction as Tx;
      const { createdBy, hostTag } = context.coordinator;
      const snapshot = prepared as PreparedFiles | undefined;
      const files = snapshot?.files ?? [];
      // The creation activity doubles as a durable receipt. Its key survives edits and server restarts.
      const key = [hostTag, context.caller.sessionId, context.turn, title, description, files.map(f => [f.name, f.sha256])];
      const activityId = 'act_' + createHash('sha256').update(JSON.stringify(key)).digest('hex');
      const receipt = creationReceipt(tx, activityId);
      const answer = (n: number) => ({ text: words.created(n), links: ['#' + n] });
      if (receipt) return answer(receipt.number);
      const at = now();
      if (snapshot && at.getTime() >= snapshot.deadline) throw new ToolRejection(words.timeout);
      try {
        const attachments = files.map(({ name, bytes }) =>
          stageUpload(tx, { name, bytes, ownerId: createdBy, width: null, height: null }, at).id);
        const { issue, events } = createDeckIssue(
          tx, { projectId: hostTag, title, description, attachments }, createdBy, at, author(context), activityId,
        );
        context.afterCommit(() => bus.publish(events));
        return answer(issue.number);
      } catch (error) {
        if (error instanceof AppError && error.code === 'issue_limit') throw new ToolRejection(words.limit);
        if (error instanceof AppError) throw new ToolRejection(error.message);
        throw error;
      }
    },
  };
  const workerCreate: ToolDef<z.infer<typeof workerArgs>> = {
    ...create,
    args: workerArgs,
    onDemand: true,
    async prepare({ coordinator, worker }, { title, description, attachments = [] }): Promise<Prepared<PreparedFiles>> {
      if (isBlank(title) || isBlank(description)) return { ok: false, reason: words.blank };
      // The MCP relay waits 60 s. Leave time to bind the files, commit and send the answer.
      const deadline = now().getTime() + 50_000;
      const files: PreparedFiles['files'] = [];
      for (const input of attachments) {
        const { deviceId } = coordinator;
        let path = input;
        if (path.startsWith('~/')) {
          const home = db.select({ home: devices.home }).from(devices).where(eq(devices.id, deviceId)).get()?.home;
          if (!home) return { ok: false, reason: words.unreadable(input, 'home_unknown') };
          path = posix.join(home, path.slice(2));
        }
        path = posix.resolve(worker!.cwd, path);
        const deadlineMs = deadline - now().getTime();
        if (deadlineMs <= 0) return { ok: false, reason: words.timeout };
        const read = await sessions.readFile(deviceId, path, { maxBytes: ATTACHMENT_MAX_BYTES, deadlineMs });
        if (!read.ok) return { ok: false, reason: words.unreadable(input, read.error.message) };
        const name = uniqueAttachmentName(attachmentName(posix.basename(path)), files.map(f => f.name));
        files.push({ name, bytes: Buffer.from(read.value.bytes), sha256: read.value.sha256 });
      }
      return { ok: true, value: { deadline, files } };
    },
  };
  return [
    { tool: comment, for: 'all' }, { tool: setState, for: 'all' },
    { tool: create, for: 'router' }, { tool: workerCreate, for: 'workers' },
  ];
}

export function coordinatorIssueTools(
  db: Db, gateway: DispatcherGateway, sessions: SessionsApi, bus: WebEventBus, now: () => Date,
  isAdmitting: AdmissionCheck,
): HostTool[] {
  const list: ToolDef<z.infer<typeof listArgs>> = {
    scope: 'local',
    name: 'list_issues',
    description: words.list,
    args: listArgs,
    sideEffect: false,
    handler(transaction, { coordinator }, { status }) {
      // The host supplies this very connection. The package erases the SQLite driver type.
      const rows = projectRuns(transaction as Tx, coordinator.hostTag, 'number')
        .filter(row => !status || status.includes(row.state))
        .map(({ number, title, state, attentionReason, updatedAt }) => ({
          number, title, state, attention: attentionReason, updatedAt,
        }));
      return { text: deckIssueList(rows), links: [] };
    },
  };
  const prepareRead = async (
    coordinator: CoordinatorRow,
    issue: number,
    path?: string,
  ): Promise<Prepared<{ id: string; text: string }>> => {
    try {
      const id = agentIssueId(db, scope(coordinator), issue);
      if (path === undefined) return { ok: true, value: { id, text: await readIssue(db, sessions, coordinator, id) } };
      const leaf = directory(db, id).leaves.get(path);
      if (!leaf) return { ok: false, reason: words.noMaterial(issue) };
      const text = await readMaterial(db, gateway, sessions, coordinator, id, leaf);
      return { ok: true, value: { id, text } };
    } catch (error) {
      const reason = rejection(error, issue);
      if (reason instanceof ToolRejection) return { ok: false, reason: reason.message };
      const code = error instanceof AttachmentDeliveryError ? error.error.code + ': ' : '';
      return { ok: false, reason: words.failed(code + String(error)) };
    }
  };
  const finishRead: ToolDef<z.infer<typeof readArgs>>['handler'] = (tx, { coordinator }, { issue }, prepared) => {
    const { id, text } = prepared as { id: string; text: string };
    try {
      if (agentIssueId(tx as Tx, scope(coordinator), issue) !== id) throw new ToolRejection(words.missing(issue));
    } catch (error) {
      throw rejection(error, issue);
    }
    return { text, links: ['#' + issue] };
  };
  const read: ToolDef<z.infer<typeof readArgs>> = {
    scope: 'local',
    name: 'read_issue',
    description: words.read,
    args: readArgs,
    sideEffect: false,
    prepare: ({ coordinator }, { issue }) => prepareRead(coordinator, issue),
    handler: finishRead,
  };
  const file: ToolDef<z.infer<typeof fileArgs>> = {
    scope: 'local',
    name: 'read_issue_file',
    onDemand: true,
    description: words.file,
    args: fileArgs,
    sideEffect: false,
    prepare: ({ coordinator }, { issue, path }) => prepareRead(coordinator, issue, path),
    handler: finishRead,
  };
  return [
    ...[list, read, file].map((tool) => ({ tool, for: 'all' as const })),
    ...writeTools(db, sessions, bus, now, isAdmitting),
  ];
}
