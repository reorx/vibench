import type {
  CoordinatorArtifact,
  CoordinatorBlockSummary,
  CoordinatorDecision,
  CoordinatorDetail,
  CoordinatorEntryVNext,
  CoordinatorFlag,
  CoordinatorHandledFlag,
  CoordinatorMessageReview,
  CoordinatorQuestion,
  CoordinatorQuestionAnswerInput,
  CoordinatorQuestionGroupAnswerInput,
  CoordinatorOverviewCard,
  CoordinatorRef,
  CoordinatorRecap,
  CoordinatorSummary,
  CoordinatorTaskVNext,
  CoordinatorTaskDetail,
  CoordinatorWorkerState,
  AssistantTextItem,
  ToolCallItem,
  TurnEndItem,
  UserMessageItem,
} from '../../lib/api/types.ts';
import { onlyShelved, onlyRead } from '../../lib/coordinator-thread.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { checksInForce } from './checks.ts';

// Builders for the Coordinator's shapes in @vibench/http: only what differs from a plain default is
// written at the call. The Coordinator work page's story and the tests of lib/coordinator-*.ts use them.

type Base = Omit<CoordinatorEntryVNext, 'kind' | 'content'>;
type Body = Pick<CoordinatorEntryVNext, 'kind' | 'content'>;

/** Where an entry sits: only what it has is written. */
const placed = (fields: Partial<Base['placement']> = {}): Base['placement'] => ({
  inBatch: null,
  byBatch: null,
  byAttempt: null,
  held: null,
  heldDetail: null,
  ...fields,
});

function entry(seq: number, at: string, body: Body, extra: Partial<Base> = {}): CoordinatorEntryVNext {
  const base: Base = {
    seq,
    at,
    from: 'router',
    to: null,
    expects: null,
    links: [],
    session: null,
    inputSession: null,
    placement: placed(),
    turn: null,
    rejected: false,
  };
  return { ...base, ...extra, ...body } as CoordinatorEntryVNext;
}

export function workerMessage(
  seq: number,
  at: string,
  session: NonNullable<Base['session']>,
  turn: number,
  text: string,
  target?: NonNullable<Base['session']>,
) {
  return entry(
    seq,
    at,
    { kind: 'worker.message', content: { text } },
    {
      from: session.who,
      to: target?.who ?? 'router',
      expects: target ? 'info' : 'act',
      session,
      turn,
      links: target ? [session.who, target.who] : [session.who],
      inputSession: target ? { id: target.id, n: target.n } : null,
    },
  );
}

/** The user's words to the Router; `inBatch` once a batch took them. */
export function userSays(seq: number, at: string, text: string, inBatch: number | null = null): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'user.message', content: { text } },
    { from: 'user', to: 'router', expects: 'reply', placement: placed({ inBatch }) },
  );
}

/** The user reports a Flag as handled, with their note or the default one. */
export function userHandled(
  seq: number,
  at: string,
  handled: CoordinatorHandledFlag,
  text: string,
  inBatch: number | null = null,
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'user.message', content: { text, handled } },
    { from: 'user', to: 'router', expects: 'reply', links: [handled.flag], placement: placed({ inBatch }) },
  );
}

/** The user's words with what they point at: each kept, a target linked once. */
export function userPoints(said: CoordinatorEntryVNext, refs: CoordinatorRef[]): CoordinatorEntryVNext {
  if (said.kind !== 'user.message' || refs.length === 0) return said;
  return { ...said, content: { ...said.content, refs }, links: [...new Set(refs.map((ref) => ref.to))] };
}

/** The user's words with what they do with files. Shelving one with nothing said asks nothing of the Router. */
export function userReviews(
  said: CoordinatorEntryVNext,
  review: CoordinatorMessageReview[],
  resumes = false,
): CoordinatorEntryVNext {
  if (said.kind !== 'user.message' || review.length === 0) return said;
  const entry = {
    ...said,
    content: { ...said.content, review },
    links: [...new Set([...said.links, ...review.map(({ artifact }) => artifact)])],
  };
  return onlyShelved(entry) || (onlyRead(entry) && !resumes) ? { ...entry, expects: 'info' } : entry;
}

/** The user's words replying to the message at `to`. */
export function userReplies(
  seq: number,
  at: string,
  text: string,
  to: number,
  inBatch: number | null = null,
): CoordinatorEntryVNext {
  return userPoints(userSays(seq, at, text, inBatch), [{ to: `E:${to}` }]);
}

/**
 * The user's words in a Worker's own session (`via: 'session'`): to no one else, expecting nothing (hidden from
 * the Router). `opens` on the first words of a talk.
 */
export function userTalks(
  seq: number,
  at: string,
  name: string,
  text: string,
  opens = false,
  inputSession: Base['inputSession'] = null,
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'user.message', content: { text, via: 'session', ...(opens && { opens: true as const }) } },
    { from: 'user', to: name, inputSession },
  );
}

/** The user's words to a Worker from the Router's box (`@name`): for the Router's reference, in a batch once one took them. */
export function userMentions(
  seq: number,
  at: string,
  name: string,
  text: string,
  inBatch: number | null = null,
  inputSession: Base['inputSession'] = null,
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'user.message', content: { text } },
    { from: 'user', to: name, expects: 'info', placement: placed({ inBatch }), inputSession },
  );
}

/** The user's answer to Question `n`: to the Router, in a batch once one took it. */
export function userAnswers(
  seq: number,
  at: string,
  n: number,
  answer: CoordinatorQuestionAnswerInput,
  inBatch: number | null = null,
): CoordinatorEntryVNext & { kind: 'user.answer' } {
  return entry(
    seq,
    at,
    { kind: 'user.answer', content: answer },
    { from: 'user', to: 'router', expects: 'reply', links: [`Q${n}`], placement: placed({ inBatch }) },
  ) as CoordinatorEntryVNext & { kind: 'user.answer' };
}

/**
 * The user's submission of a group: each open Question of it answered or skipped, by `n`. `links` are
 * those Questions.
 */
export function userGroupAnswers(
  seq: number,
  at: string,
  answers: ReadonlyArray<CoordinatorQuestionGroupAnswerInput['answers'][number] | { n: number; skipped: true }>,
  inBatch: number | null = null,
  note?: string,
  changed: { n: number; from: string }[] = [],
): CoordinatorEntryVNext & { kind: 'user.answer' } {
  return entry(
    seq,
    at,
    {
      kind: 'user.answer',
      content: { answers: [...answers], ...(note?.trim() && { note }), ...(changed.length > 0 && { changed }) },
    },
    {
      from: 'user',
      to: 'router',
      expects: 'reply',
      links: answers.map(({ n }) => `Q${n}`),
      placement: placed({ inBatch }),
    },
  ) as CoordinatorEntryVNext & { kind: 'user.answer' };
}

/**
 * The Questions of one `ask_user` call, numbered from `from`: they share the call's seq as
 * `askedEntry`, the Worker asked for and the time.
 */
export function questionGroup(
  from: number,
  shared: Partial<CoordinatorQuestion> & Pick<CoordinatorQuestion, 'askedEntry'>,
  each: ReadonlyArray<readonly [words: string, fields?: Partial<CoordinatorQuestion>]>,
): CoordinatorQuestion[] {
  return each.map(([words, fields], index) => question(from + index, words, { ...shared, ...fields }));
}

/** An open Question; `askedEntry` is the seq of the Router's `ask_user` call. */
export function question(n: number, words: string, fields: Partial<CoordinatorQuestion> = {}): CoordinatorQuestion {
  const at = fields.createdAt ?? '2026-12-03T09:00:00.000Z';
  return {
    n,
    question: words,
    impact: '',
    options: [{ name: '是' }, { name: '否' }],
    recommend: '是',
    forWorker: null,
    sources: [],
    materials: [],
    about: { worker: fields.forWorker ?? null, task: null },
    links: [],
    proposedEntry: null,
    askedEntry: 1,
    status: 'open',
    statusSince: at,
    answer: null,
    answeredBy: null,
    cancelledBy: null,
    cancelReason: null,
    deputy: null,
    createdAt: at,
    updatedAt: at,
    ...fields,
  };
}

type Deputy = Pick<CoordinatorQuestion, 'deputy'>;

/** The deputy has the Question now. */
export const judging = (): Deputy => ({
  deputy: { touches: null, missing: null, state: 'judging', why: null, sure: null, entry: null },
});

/** The deputy left it to the user; without words it came to nothing. */
export const left = (why: string | null = null, sure: number | null = null): Deputy => ({
  deputy: { touches: null, missing: null, state: 'left', why, sure, entry: null },
});

/** The deputy took `option`, the recommended one, as entry `entry` says. */
export const decided = (
  option: string,
  why: string,
  sure: number,
  entry: number,
): Deputy & Pick<CoordinatorQuestion, 'status' | 'answer' | 'answeredBy'> => ({
  deputy: { touches: null, missing: null, state: 'decided', why, sure, entry },
  status: 'answered',
  answer: { option },
  answeredBy: 'deputy',
});

/**
 * A tool the Router called while handling batch `byBatch` (null: in no block), as the Server records it
 * (packages/coordinator tools/table.ts): a write keeps the words it answered (`result`), a read only the
 * IDs it returned (`returned`, the same as `links`).
 */
export function routerCall(
  seq: number,
  at: string,
  byBatch: number | null,
  tool: string,
  args: Record<string, unknown>,
  links: string[] = [],
  { read = false, result = 'ok' }: { read?: boolean; result?: string } = {},
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'router.call', content: read ? { tool, args, returned: links } : { tool, args, result } },
    { placement: placed(byBatch === null ? {} : { byBatch, byAttempt: 1 }), links },
  );
}

/** The user's `/recap` (API 124), as the Server marks it. */
export function userRecap(seq: number, at: string, text: string, inBatch: number | null = null): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'user.message', content: { text, recap: true } },
    { from: 'user', to: 'router', expects: 'reply', placement: placed({ inBatch }) },
  );
}

/** The user's `/overview` (API 139), as the Server marks it. */
export function userOverview(
  seq: number,
  at: string,
  text = '/overview',
  inBatch: number | null = null,
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'user.message', content: { text, overview: true } },
    { from: 'user', to: 'router', expects: 'reply', placement: placed({ inBatch }) },
  );
}

/** The Router read what an Overview is written from. */
export function overviewMaterials(seq: number, at: string, byBatch: number): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'router.call', content: { tool: 'get_overview_materials', args: {}, returned: [] } },
    { placement: placed({ byBatch, byAttempt: 1 }) },
  );
}

/** The Router wrote an Overview; `card` is what the Server parsed and saved with it. */
export function overviewWritten(
  seq: number,
  at: string,
  byBatch: number,
  card: CoordinatorOverviewCard,
  args: Record<string, unknown> = { lines: '…' },
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'router.call', content: { tool: 'write_overview', args, result: 'ok', overview: card } },
    { placement: placed({ byBatch, byAttempt: 1 }) },
  );
}

/** The Router read what happened between two entries. */
export function recapMaterials(
  seq: number,
  at: string,
  byBatch: number,
  recap: { from: number; until: number },
  args: Record<string, unknown> = {},
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'router.call', content: { tool: 'get_recap_materials', args, returned: [], recap } },
    { placement: placed({ byBatch, byAttempt: 1 }) },
  );
}

/** The Router wrote the Recap. */
export function recapWritten(
  seq: number,
  at: string,
  byBatch: number,
  written: CoordinatorRecap,
  recap: { from: number; until: number },
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'router.call', content: { tool: 'write_recap', args: { ...written }, result: 'ok', recap } },
    { placement: placed({ byBatch, byAttempt: 1 }) },
  );
}

/**
 * A call the Server refused, the Router's (`from: 'router'`) or a Worker's: nothing linked, why in
 * `rejection`, no `result` or `returned`.
 */
export function refusedCall(
  seq: number,
  at: string,
  from: string,
  tool: string,
  args: Record<string, unknown>,
  rejection: string,
  byBatch: number | null = null,
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: from === 'router' ? 'router.call' : 'worker.call', content: { tool, args, rejection } },
    { from, rejected: true, placement: placed(byBatch === null ? {} : { byBatch, byAttempt: 1 }) },
  );
}

/** The Router's reply that ends batch `byBatch`. */
export function routerReply(seq: number, at: string, byBatch: number, reply: string): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'router.turn_end', content: { reply } },
    { placement: placed({ byBatch, byAttempt: 1 }) },
  );
}

/** A record of the system to the Router (expects `act`); `inBatch` once a batch took it. */
export function systemEvent(
  seq: number,
  at: string,
  content: Extract<CoordinatorEntryVNext, { kind: 'system.event' }>['content'],
  inBatch: number | null = null,
  links: string[] = [],
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'system.event', content },
    { from: 'system', to: 'router', expects: 'act', placement: placed({ inBatch }), links },
  );
}

export interface WorkerReplyOptions {
  inBatch?: number | null;
  task?: string;
  git?: { branch: string | null; head: string | null; dirty: number; headChanged: boolean | null } | null;
  role?: string | null;
}

/** A Worker's turn end, sent to the Router. */
export function workerReply(
  seq: number,
  at: string,
  name: string,
  reply: string,
  { inBatch = null, task, git = null, role = null }: WorkerReplyOptions = {},
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    {
      kind: 'worker.turn_end',
      content: {
        workerSession: `as_${name}`,
        reply,
        outcome: 'completed',
        error: null,
        git,
        contextUsage: null,
        backgroundTasks: 0,
        tasks: [],
        role,
        cwd: '/Users/me/code/vibench',
        sessionNumber: 1,
        turn: 1,
        inferred: [],
        unattributed: false,
      },
    },
    { from: name, to: 'router', expects: 'reply', placement: placed({ inBatch }), links: task ? [task] : [] },
  );
}

/** What the user asks on the side: the Router's box with `/btw`, or in the session of the Worker that answered (`via`). */
export function userAsks(
  seq: number,
  at: string,
  name: string,
  text: string,
  { session = null, via }: { session?: Base['inputSession']; via?: 'session' } = {},
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'user.message', content: { text, btw: true, ...(via && { via }) } },
    { from: 'user', to: name, inputSession: session },
  );
}

/** The turn that ends the questions at `asked`: an answer the Router reads along with its next batch, or none. */
export function btwReply(
  seq: number,
  at: string,
  name: string,
  reply: string,
  asked: readonly number[],
  {
    inBatch = null,
    outcome = 'completed',
    error = null,
  }: { inBatch?: number | null; outcome?: 'completed' | 'interrupted' | 'usage_limit' | 'error'; error?: string | null } = {},
): CoordinatorEntryVNext {
  const said = workerReply(seq, at, name, reply, { inBatch, role: 'btw' });
  if (said.kind !== 'worker.turn_end') return said;
  const answered = outcome === 'completed';
  return {
    ...said,
    ...(answered ? { expects: 'info' } : { to: null, expects: null }),
    session: { id: `as_${name}`, n: 1, who: name },
    content: { ...said.content, outcome, error, btw: { asked: asked.map((n) => `E:${n}`) } },
  };
}

/** The record that no turn answers the questions at `asked`. */
export function btwFailed(
  seq: number,
  at: string,
  name: string,
  asked: readonly number[],
  reason: 'start_failed' | 'dead' | 'ended',
  error?: string,
): CoordinatorEntryVNext {
  return {
    ...systemEvent(
      seq,
      at,
      { event: 'btw_failed', worker: name, asked: asked.map((n) => `E:${n}`), reason, ...(error && { error }) },
      null,
      [name],
    ),
    to: null,
    expects: null,
  };
}

/**
 * A Worker's write, as the Server records it: shown to the user only, between blocks. `links` has the
 * Worker's name first, then what the write touched (`ids`); `result` is the words it answered.
 */
export function workerWrite(
  seq: number,
  at: string,
  name: string,
  tool: string,
  args: Record<string, unknown>,
  result: string,
  ids: string[],
): CoordinatorEntryVNext {
  return entry(
    seq,
    at,
    { kind: 'worker.call', content: { tool, args, result } },
    { from: name, links: [name, ...ids] },
  );
}

/** A Worker creating or dropping Tasks. */
export function workerTaskOp(
  seq: number,
  at: string,
  name: string,
  tool: 'create_task' | 'drop_task',
  ids: string[],
): CoordinatorEntryVNext {
  return workerWrite(seq, at, name, tool, {}, ids.join(', '), ids);
}

/** A Worker's `submit_artifact`: shown in its session only. `ids` empty for one that was refused. */
export function workerSubmit(seq: number, at: string, name: string, ids: string[]): CoordinatorEntryVNext {
  return ids.length === 0
    ? refusedCall(seq, at, name, 'submit_artifact', {}, 'The file is not there.')
    : workerWrite(seq, at, name, 'submit_artifact', {}, `Submitted ${ids.join(', ')}.`, ids);
}

/** An Artifact a Worker submitted: a page of `home.html`, unless said otherwise. */
/** A page says itself what it is; `fields.kind` is what the Worker said of any other file. */
const kindOf = (page: CoordinatorArtifact['page'] | undefined) =>
  page ? (page.kind === 'plan' ? ('plan' as const) : ('result' as const)) : null;

export function artifact(n: number, title: string, fields: Partial<CoordinatorArtifact> = {}): CoordinatorArtifact {
  const name = fields.name ?? 'home.html';
  return {
    n,
    title,
    worker: 'search-web',
    sessionNumber: 1,
    turn: 1,
    version: 1,
    clearedAt: null,
    files: [],
    turnEndEntry: null,
    forUser: null,
    kind: kindOf(fields.page),
    follows: null,
    followedBy: [],
    about: null,
    page: null,
    unopened: false,
    entry: n,
    path: `/Users/me/code/vibench/design/${name}`,
    name,
    mime: 'text/html',
    size: 2048,
    fileId: `cfl_a${n}${(fields.version ?? 1) > 1 ? `_${fields.version}` : ''}`,
    createdAt: '2026-12-03T09:00:00.000Z',
    ...fields,
  };
}

export type DemoTask = CoordinatorTaskDetail & CoordinatorTaskVNext;

/** `note` is the Router's one note; `notes` says every author's. */
export function task(
  n: number,
  title: string,
  { note, ...fields }: Partial<DemoTask> & { note?: string } = {},
): DemoTask {
  const at = fields.createdAt ?? '2026-12-03T09:00:00.000Z';
  return {
    n,
    title,
    content: '',
    parent: null,
    dependsOn: [],
    evidence: [],
    page: null,
    status: 'todo',
    statusSince: at,
    notes: note ? [{ by: null, at, text: note }] : [],
    latestNote: fields.notes?.at(-1) ?? (note ? { by: null, at, text: note } : null),
    summary: Array.from(fields.content ?? '')
      .slice(0, 200)
      .join(''),
    createdBy: 'router',
    createdEntry: 1,
    approvalEntry: null,
    approval: fields.status === 'done' ? { kind: 'coordinator', by: null, staleSince: null } : null,
    droppedReason: null,
    createdAt: at,
    updatedAt: at,
    ready: true,
    workers: [],
    checkMute: null,
    ...fields,
  };
}

export function flag(n: number, title: string, fields: Partial<CoordinatorFlag> = {}): CoordinatorFlag {
  const at = fields.createdAt ?? '2026-12-03T09:00:00.000Z';
  return {
    n,
    title,
    impact: '',
    blocking: false,
    blockingSince: null,
    canActSince: fields.blocking ? (fields.blockingSince ?? at) : null,
    shelved: null,
    state: null,
    status: 'open',
    statusSince: at,
    links: [],
    createdEntry: 1,
    createdAt: at,
    updatedAt: at,
    checkMute: null,
    reported: null,
    ...fields,
  };
}

export function decision(
  n: number,
  chose: string,
  why: string,
  fields: Partial<CoordinatorDecision> = {},
): CoordinatorDecision {
  return { n, chose, why, by: 'user', links: [], createdEntry: 1, createdAt: '2026-12-03T09:00:00.000Z', ...fields };
}

export function worker(
  name: string,
  state: CoordinatorWorkerState | null,
  fields: Partial<WorkerView> = {},
): WorkerView {
  const session = { n: 1, id: `as_${name}` };
  return {
    name,
    role: null,
    cwd: '/Users/me/code/vibench',
    worktree: null,
    agent: 'claude',
    provider: fields.agent && fields.agent !== 'claude' ? null : 'subscription',
    model: 'claude-opus-5-5',
    effort: 'high',
    readOnly: false,
    independentCheck: false,
    fullContext: false,
    pinnedAt: null,
    archivedAt: null,
    color: null,
    contextSwitch: fields.fullContext ? { tokens: 400000, cacheTokens: 30000 } : null,
    canWriteTasks: false,
    status: 'active',
    switchRequested: false,
    state,
    takeover: null,
    takeoverAsked: false,
    interruptible: false,
    failStreak: 0,
    failing: false,
    nextInputSwitch: null,
    stalled: null,
    longTurnSince: null,
    authSource: null,
    authMismatch: false,
    retrying: null,
    currentSession: fields.status === 'archived' ? null : session,
    sessions: [{ ...session, startedAt: '2026-12-03T09:00:00.000Z', endedAt: null, endedReason: null }],
    activity: null,
    lastMessage: null,
    backgroundTasks: null,
    observedEffort: null,
    lastTurnEndedAt: null,
    lastActivityAt: null,
    contextUsage: null,
    ...fields,
  };
}

export function blockSummary(
  n: number,
  state: string,
  fields: Partial<CoordinatorBlockSummary> = {},
): CoordinatorBlockSummary {
  const none = { count: 0, firstSeq: null, lastSeq: null };
  return {
    n,
    createdAt: '2026-12-03T01:00:00.000Z',
    state,
    inputs: none,
    outputs: none,
    replySeq: null,
    attempts: [],
    attemptCount: 0,
    ...fields,
  };
}

export function summaryOf(id: string, fields: Partial<CoordinatorSummary> = {}): CoordinatorSummary {
  const at = fields.createdAt ?? '2026-12-03T01:00:00.000Z';
  return {
    id,
    projectId: 'p-vibench',
    readSeq: null,
    settledReply: null,
    deviceId: 'dev_local',
    title: null,
    state: 'open',
    createdAt: at,
    endedAt: null,
    lastActivityAt: null,
    lastUserAt: at,
    started: false,
    router: { state: 'idle', reason: null, since: at },
    activeWorkerCount: 0,
    workingWorkerCount: 0,
    attention: [],
    attentionCount: 0,
    autopilot: false,
    noticeMute: null,
    deputySeenSeq: null,
    deputyUnseen: null,
    ...fields,
  };
}

/** An overview with nothing in it yet, around its summary. */
export function detailOf(summary: CoordinatorSummary, fields: Partial<CoordinatorDetail> = {}): CoordinatorDetail {
  const choice = { agent: 'claude' as const, model: 'claude-sonnet-5', effort: null };
  return {
    rev: 1,
    summary,
    meta: {
      preference: null,
      ownGuidelines: [],
      projectId: summary.projectId,
      deviceId: summary.deviceId,
      cwd: '~/code/vibench',
      state: summary.state,
      createdAt: summary.createdAt,
      endedAt: summary.endedAt,
      title: summary.title,
      titleSetBy: null,
      routerMode: 'isolated',
      features: { notify_router: false, worker_messages: true, quota_alerts: true },
      defaults: { router: choice, default: choice },
      checks: checksInForce(null),
      autopilot: {
        level: summary.autopilot ? 'low' : 'off',
        by: 'schedule',
        part: 'work',
        next: 'off',
        until: summary.createdAt,
      },
    },
    status: { goal: null, summary: null, next: null, updatedAt: null },
    tasks: [],
    decisions: [],
    flags: [],
    reviews: [],
    workers: [],
    workerStates: [],
    router: {
      ...summary.router,
      needsUser: summary.attention.some(({ kind }) => kind === 'router'),
      autoRetries: 0,
      switchRequested: false,
      interrupting: false,
      holdUntil: null,
      session: null,
      sessions: [],
      authSource: null,
      authMismatch: false,
      retrying: null,
      currentBlock: null,
      pending: { count: 0 },
    },
    questions: [],
    reminders: [],
    lastSeq: null,
    stableSeq: null,
    overviewCard: { previous: null },
    recap: { last: null, earlier: [], previous: null },
    artifacts: [],
    readSeq: summary.readSeq,
    ...fields,
  };
}

export const working = (since: string): CoordinatorWorkerState => ({ state: 'working', reason: null, since });
export const idle = (since: string): CoordinatorWorkerState => ({ state: 'idle', reason: null, since });

// Items of a Worker's session, as GET /api/sessions/:sessionId/items returns them: `turn` counts the
// session's turns, one up after each end.

type ItemBase = Pick<UserMessageItem, 'id' | 'sessionId' | 'seq' | 'createdAt' | 'updatedAt'>;

/** Items of one session; `id` grows from `from` in the order they are made, as the server's does. */
export function itemsOf(sessionId: string, from = 0, ended = 0) {
  let id = from;
  let turn = ended + 1;
  const base = (at: string): ItemBase & { turn: number } => ({
    id: ++id,
    sessionId,
    seq: null,
    turn,
    createdAt: at,
    updatedAt: at,
  });
  return {
    input: (at: string, text: string): UserMessageItem => ({
      ...base(at),
      kind: 'user_message',
      text,
      delivery: 'delivered',
      origin: 'coordinator_router',
    }),
    step: (at: string, name: string, summary: string, state: ToolCallItem['state'] = 'done'): ToolCallItem => ({
      ...base(at),
      kind: 'tool_call',
      toolUseId: `tu_${id + 1}`,
      name,
      summary,
      state,
    }),
    text: (at: string, text: string): AssistantTextItem => ({ ...base(at), kind: 'assistant_text', text }),
    end: (at: string): TurnEndItem => {
      const item: TurnEndItem = { ...base(at), kind: 'turn_end', outcome: 'completed', subtype: 'success' };
      turn += 1;
      return item;
    },
  };
}
