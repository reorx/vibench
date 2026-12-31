import { beginReviews, leftChoice, reviewsPlans } from '../autopilot/files.ts';
import { parseArtifactId } from '../components/artifacts.ts';
import { questions } from '../components/questions.ts';
import { patchQuestion } from '../store.ts';
import { settleGroups } from './deputy-tool.ts';
import { DEPUTY_REVIEWS, invalidReviewChoice, invalidAgain, reviewChoiceWhy } from '@vibench/prompts';
import type { Judgement } from '../components/deputy.ts';
import { isBlank, notifyRouterText, openRoleHelp } from '@vibench/prompts';
import { featureOn } from '../features.ts';
import { appendEntry } from '../control/thread.ts';
import { ENTRY_ID, entrySeq, isEntryId } from '../entry-id.ts';
import {
  askQuestions,
  proposeQuestions,
  releaseQuestions,
  cancelQuestion,
  openWorkerQuestionIds,
} from '../components/questions.ts';
import { isBtw } from '../components/btw.ts';
import { isDeputy, isProgramWorker, pendingJudgement, questionGroup } from '../components/deputy.ts';
import { requestReview, REVIEW_LIMIT, withdrawReview } from '../components/reviews.ts';
import { hasWaitingInputs } from '../entries.ts';
import { peerText, workerPeerMessage } from '@vibench/prompts';
import { askDeputy } from '../workers/deputy.ts';
import { currentSession, sendToWorker, workerRow } from '../workers/sessions.ts';
import { refuse } from '../refusal.ts';
import { z } from 'zod';
import {
  DEPUTY_LOOKS,
  QUESTION_LIMIT,
  proposedReceipt,
  devicePathReminder,
  openQuestionReminder,
  reviewRequested,
  reviewWithdrawn,
  workToolsText,
  unknownOpenWorkerArgs,
  workParam,
  taskNoteRecorded,
  workerOpened,
  assignmentWarning,
  flagResult,
  workerMessaged,
  workResult,
  workerMessage,
  workerInterrupted,
  worktreesLeft,
  worktreeStands,
} from '@vibench/prompts';
import { addWorkerNote, createTask, dropTask, setTaskStatus } from '../components/tasks.ts';
import { openFlag, updateFlag, flagRow, taskBlockers } from '../components/flags.ts';
import {
  openWorker,
  messageWorker,
  archiveWorker,
  interruptWorker,
  type NewWorker,
  workerToOpen,
} from '../workers/registry.ts';
import { workerComposer } from '../composer/first-input.ts';
import { type Ctx, coordinatorRow } from '../context.ts';
import type { Tx } from '../host.ts';
import type { CoordinatorRow, WorktreeRow } from '../schema.ts';
import { patchWorktree, recordWorkerInput } from '../store.ts';
import {
  checkDirectory,
  checkRequest,
  type MadeWorktree,
  makeWorktree,
  resolveRepo,
  usableWorktree,
} from '../worktrees/device.ts';
import { gitOf } from '../worktrees/lines.ts';
import { containsCwd, deviceWorktrees, worktreesOfWorker } from '../worktrees/records.ts';
import { ROUTER } from '../worktrees/usage.ts';
import { madeText } from './worktree-tools.ts';
import { mentionsDevicePath } from '../files/mentions.ts';
import { missingIds } from '../components/decisions.ts';
import { quoted } from './quotes.ts';
import { reject, ToolRejection, type ToolDef } from './table.ts';
const task = z.string().regex(/^T[1-9]\d*$/);
const num = (s: string) => Number(s.slice(1));
const optionalNum = (s: string | undefined) => (s === undefined ? undefined : num(s));
const taskId = (n: number) => 'T' + n;
/** Each argument with its words: those of its name, or of the one given for it. */
const describedArgs = <S extends z.ZodRawShape>(shape: S, words: Partial<Record<keyof S, string>> = {}) =>
  Object.fromEntries(
    Object.entries(shape).map(([key, value]) => [
      key,
      (value as z.ZodType).describe(workParam[words[key as keyof S] ?? key]!),
    ]),
  ) as unknown as S;
function openWorkerSchema<S extends z.ZodRawShape>(shape: S) {
  return z.strictObject(shape, {
    error: (issue) => (issue.code === 'unrecognized_keys' ? unknownOpenWorkerArgs(issue.keys) : undefined),
  });
}

function tool<S extends z.ZodRawShape>(
  name: keyof typeof workToolsText,
  shape: S,
  handler: ToolDef<z.infer<z.ZodObject<S>>>['handler'],
  words?: Partial<Record<keyof S, string>>,
  more?: Pick<ToolDef<z.infer<z.ZodObject<S>>>, 'waits' | 'prepare' | 'onDemand'>,
): ToolDef {
  const described = describedArgs(shape, words);
  return {
    name,
    description: workToolsText[name],
    args: name === 'open_worker' ? openWorkerSchema(described) : z.object(described),
    scope: 'local',
    sideEffect: true,
    handler,
    ...more,
  } as ToolDef;
}
export function workerMessageTool(ctx: Ctx): ToolDef<{ name: string; message: string }> {
  return {
    name: 'message_worker',
    description: peerText.description,
    args: z.strictObject({
      name: z.string().describe(peerText.name),
      message: z
        .string()
        .refine((text) => !isBlank(text), notifyRouterText.blank)
        .describe(peerText.message),
    }),
    scope: 'local',
    sideEffect: true,
    silentWorkerWrite: true,
    for: (_, coordinator) => featureOn(coordinator, 'worker_messages'),
    handler(tx, { caller, worker, turn }, { name, message }) {
      const id = caller.coordinatorId;
      const from = worker!.name;
      const target = workerRow(tx, id, name);
      const refused = (reason: Parameters<typeof peerText.refused>[1]) => ({
        committedRefusal: peerText.refused(name, reason),
      });
      if (name === from) return refused('self');
      // The deputy is in no list of theirs.
      if (!target || isProgramWorker(target)) return refused('missing');
      if (target.status === 'archived') return refused('archived');
      if (!currentSession(tx, id, name)) return refused('session');
      if (target.takenOverAt) return refused('taken');
      if (hasWaitingInputs(tx, id, name)) return refused('waiting');
      // Send before appending so a refusal retains failure observations but no message or settling link.
      const sent = sendToWorker(ctx, tx, id, name, workerPeerMessage(from, message), { origin: 'coordinator_worker' });
      if ('refusal' in sent) return refused(sent.refusal.kind);
      const seq = appendEntry(ctx, tx, id, {
        at: ctx.now(),
        kind: 'worker.message',
        from,
        to: name,
        expects: 'info',
        links: [from, name],
        content: { text: message },
        sessionId: caller.sessionId,
        turn,
        byBatch: null,
        byAttempt: null,
        source: null,
      });
      recordWorkerInput(tx, id, seq, sent.sessionId, sent.inputId);
      return { text: peerText.queued(name) };
    },
  };
}

export function notifyRouterTool(ctx: Ctx): ToolDef<{ message: string }> {
  return {
    name: 'notify_router',
    description: notifyRouterText.description(true),
    describe(coordinator) {
      return { ...this, description: notifyRouterText.description(featureOn(coordinator, 'worker_messages')) };
    },
    args: z.strictObject({
      message: z
        .string()
        .refine((text) => !isBlank(text), notifyRouterText.blank)
        .describe(notifyRouterText.message),
    }),
    scope: 'local',
    sideEffect: true,
    silentWorkerWrite: true,
    for: (_, coordinator) => featureOn(coordinator, 'notify_router'),
    handler(tx, { caller, worker, turn }, { message }) {
      const name = worker!.name;
      appendEntry(ctx, tx, caller.coordinatorId, {
        at: ctx.now(),
        kind: 'worker.message',
        from: name,
        to: 'router',
        expects: 'act',
        links: [name],
        content: { text: message },
        sessionId: caller.sessionId,
        turn,
        byBatch: null,
        byAttempt: null,
        source: null,
      });
      return { text: notifyRouterText.recorded };
    },
  };
}

export function workerNoteTool(ctx: Ctx): ToolDef {
  return {
    ...tool('add_task_note', { task, note: z.string() }, (tx, { caller, worker }, a) => {
      addWorkerNote(tx, caller.coordinatorId, num(a.task), worker!.name, a.note, ctx.now());
      ctx.changed(caller.coordinatorId);
      return { text: taskNoteRecorded };
    }),
    silentWorkerWrite: true,
  };
}
const string = z.string(),
  opt = string.optional();
const question = z.object({
  question: string.describe(workParam.question!),
  impact: string.describe(workParam.impact!),
  options: z.array(z.object({ name: string, description: opt })).describe(workParam.options!),
  recommend: string.describe(workParam.recommend!),
});
const group = z.array(question).min(1).max(QUESTION_LIMIT);
const questionId = z.string().regex(/^Q[1-9]\d*$/);
const routerGroup = z
  .array(
    question.extend({
      from_review: z
        .strictObject({ id: z.string().regex(/^A[1-9]\d*-[1-9]\d*$/), item: z.string().regex(/^C[1-9]\d*$/) })
        .optional()
        .describe(workParam.from_review!),
    }),
  )
  .min(1)
  .max(QUESTION_LIMIT);
const artifactVersions = z
  .array(z.string().regex(/^A[1-9]\d*-[1-9]\d*$/))
  .min(1)
  .max(REVIEW_LIMIT);

/** The reminder for the Questions just recorded that name a path on the device; '' for none. */
function pathReminder(
  ctx: Ctx,
  tx: Tx,
  id: string,
  inputs: z.infer<typeof group>,
  refs: string[],
  by: 'router' | 'worker',
  workerCwd?: string,
): string {
  const { cwd, deviceId } = coordinatorRow(tx, id)!;
  const directories = [cwd, workerCwd, ctx.host.deviceHome?.(deviceId)].filter((d) => d !== undefined);
  const found = refs.filter((_, i) => {
    const { question, impact, options } = inputs[i]!;
    const texts = [question, impact, ...options.flatMap((o) => [o.name, o.description ?? ''])];
    return texts.some((text) => mentionsDevicePath(text, directories));
  });
  return found.length ? devicePathReminder(found, by) : '';
}

/** With autopilot on, the Questions just asked go to the deputy; the words that say so, '' when they do not. */
function deputyLooks(
  ctx: Ctx,
  tx: Tx,
  id: string,
  entry: number,
  again?: string,
  inputs?: z.infer<typeof routerGroup>,
): string {
  const rows = questionGroup(tx, id, entry);
  const level = coordinatorRow(tx, id)!.autopilotLevel;
  const returned = questions(tx, id).filter((q) => q.cancelledBy === 'deputy');
  const previous = again ? returned.find((q) => q.n === num(again)) : undefined;
  if (again && (!previous || rows.length !== 1 || inputs?.[0]?.from_review)) throw new ToolRejection(invalidAgain);
  const known = new Map<number, Judgement>();
  for (const [i, row] of rows.entries()) {
    const ref = inputs?.[i]?.from_review;
    if (ref) {
      const choice = leftChoice(tx, id, ref.id, ref.item);
      if (!choice) throw new ToolRejection(invalidReviewChoice);
      // A file judgement supplies no confidence. Treat it conservatively on a later raise.
      known.set(row.n, {
        n: row.n,
        why: reviewChoiceWhy(ref.id, ref.item),
        sure: 0,
        touches: choice.touches,
        missing: choice.missing,
      });
      continue;
    }
    const prior = previous ?? returned.findLast((q) => q.question === row.question);
    if (prior) {
      row.deputy = { ...(row.deputy ?? { state: 'left', why: null, sure: null }), again: prior.n };
      patchQuestion(tx, id, row.n, { deputy: row.deputy });
    }
  }
  if (known.size)
    settleGroups(
      ctx,
      tx,
      id,
      level,
      rows.filter((q) => known.has(q.n)),
      known,
    );
  const asked = rows.filter((row) => pendingJudgement(row) && !known.has(row.n));
  return askDeputy(ctx, tx, id, asked, entry) && level !== 'off' ? DEPUTY_LOOKS : '';
}

export function proposeQuestionsTool(ctx: Ctx): ToolDef {
  return tool('propose_questions', { questions: group }, (tx, { caller, seq, worker }, a) => {
    if (worker!.takenOverAt) refuse({ kind: 'worker_taken_over', proposing: true });
    const refs = proposeQuestions(tx, caller.coordinatorId, a.questions, worker!.name, seq, ctx.now());
    const reminder = pathReminder(ctx, tx, caller.coordinatorId, a.questions, refs, 'worker', worker!.cwd);
    return { text: proposedReceipt(refs) + (reminder && ' ' + reminder), links: refs };
  });
}

/** What a call made, then what there is to say of it. */
function sentences(made: string, ...more: string[]): string {
  const said = more.filter(Boolean).join(' ');
  return said ? `${made}. ${said}` : made;
}

const taskWrite = (def: ToolDef): ToolDef => ({ ...def, taskWrite: true });
const newTask = {
  title: z.string(),
  content: z.string(),
  parent: task.optional(),
  depends_on: z.array(task).optional(),
};
const quote = z.array(z.string().regex(ENTRY_ID).refine(isEntryId)).optional();
/** Only the Router quotes: it has the entries' numbers. */
const quotingTask = { ...newTask, quote };
const QUOTING_WORDS = { content: 'quotedContent' };
type NewTask = z.infer<z.ZodObject<typeof quotingTask>>;

/** Creates the Task a call describes. args: as they are kept, what was quoted written into the content. */
function addTask(
  ctx: Ctx,
  tx: Tx,
  id: string,
  { quote, ...given }: NewTask,
  { entry, by }: { entry: number; by: string },
) {
  const args = { ...given, content: quoted(tx, id, given.content, quote) };
  const row = createTask(tx, id, {
    ...args,
    parent: optionalNum(args.parent),
    dependsOn: args.depends_on?.map(num),
    entry,
    at: ctx.now(),
    by,
  });
  return { task: taskId(row.n), args };
}

function createTaskTool(ctx: Ctx, quotes: boolean): ToolDef {
  const handler: ToolDef<NewTask>['handler'] = (tx, { caller, seq, worker }, a) => {
    const { task, args } = addTask(ctx, tx, caller.coordinatorId, a, { entry: seq, by: worker?.name ?? 'router' });
    return { text: task, links: [task], ...(a.quote && { args }) };
  };
  return taskWrite(
    quotes ? tool('create_task', quotingTask, handler, QUOTING_WORDS) : tool('create_task', newTask, handler),
  );
}

const dropTaskTool = (ctx: Ctx) =>
  taskWrite(
    tool(
      'drop_task',
      { id: task, reason: z.string().optional() },
      (tx, { caller }, a) => {
        const dropped = dropTask(tx, caller.coordinatorId, num(a.id), a.reason ?? null, ctx.now());
        return {
          text: workResult(
            'dropped',
            dropped.map((t) => [taskId(t.n), ...t.workers].join(' ')),
          ),
          links: dropped.map((t) => taskId(t.n)),
        };
      },
      undefined,
      { onDemand: true },
    ),
  );

/** The Task writes a Worker may be given. */
export const workerTaskTools = (ctx: Ctx): ToolDef[] => [createTaskTool(ctx, false), dropTaskTool(ctx)];

const newWorker = {
  name: string,
  message: string,
  quote,
  role: z.string().optional(),
  task: task.optional(),
  new_task_title: newTask.title.optional(),
  new_task_content: newTask.content.optional(),
  new_task_parent: newTask.parent,
  new_task_depends_on: newTask.depends_on,
  new_task_quote: quote,
  worktree: opt,
  new_worktree: opt,
  repo: opt,
  cwd: opt,
  agent: z.enum(['claude', 'codex', 'agy', 'pi']).optional(),
  provider: z.enum(['subscription', 'api']).optional(),
  model: opt,
  effort: opt,
  can_write_tasks: z.boolean().optional(),
};
type NewWorkerArgs = z.infer<z.ZodObject<typeof newWorker>>;
const NEW_WORKER_WORDS = {
  new_task_content: 'quotedContent',
  new_task_parent: 'parent',
  new_task_depends_on: 'depends_on',
  new_task_quote: 'quote',
};

/** Pi is spoken of where it can run. A call that names it elsewhere is told by the handler that it cannot. */
const shownNewWorker = (pi: boolean, preference: CoordinatorRow['preference'] = null) =>
  openWorkerSchema({
    ...(pi
      ? describedArgs(newWorker, { ...NEW_WORKER_WORDS, agent: 'agentOrPi', model: 'modelOrPi' })
      : describedArgs({ ...newWorker, agent: newWorker.agent.unwrap().exclude(['pi']).optional() }, NEW_WORKER_WORDS)),
    ...(preference && { role: z.string().optional().describe(openRoleHelp(preference.roles)) }),
  });

/** What a call opens: the quotes written out, its Task created. */
function workerInput(ctx: Ctx, tx: Tx, id: string, given: NewWorkerArgs, entry: number) {
  const {
    quote,
    new_task_title: title,
    new_task_content: content,
    new_task_parent: parent,
    new_task_depends_on: depends_on,
    new_task_quote: taskQuote,
    ...a
  } = given;
  let new_task: NewTask | undefined;
  if ([title, content, parent, depends_on, taskQuote].some((value) => value !== undefined)) {
    if (title === undefined || content === undefined) refuse({ kind: 'incomplete_task' });
    new_task = { title, content, parent, depends_on, quote: taskQuote };
  }
  if (a.task && new_task) refuse({ kind: 'two_tasks' });
  const message = quoted(tx, id, a.message, quote);
  const created = new_task && addTask(ctx, tx, id, new_task, { entry, by: 'router' });
  const task = created?.task ?? a.task;
  const input: NewWorker = {
    ...a,
    message,
    task: optionalNum(task),
    worktree: undefined,
    canWriteTasks: a.can_write_tasks,
  };
  return { input, task, created, args: { ...a, message, ...(created && { task, new_task: created.args }) } };
}

/** Runs it and takes back all it wrote: what it refuses is thrown. */
function tryOut(ctx: Ctx, run: (tx: Tx) => void): void {
  const undo = new Error('undone');
  try {
    ctx.db.transaction((tx) => {
      run(tx);
      throw undo;
    });
  } catch (error) {
    if (error !== undo) throw error;
  }
}

/** The worktree its session is opened in: the new one, or the one named. */
function worktreeOf(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow, a: NewWorkerArgs, made?: MadeWorktree) {
  if ([a.worktree, a.new_worktree, a.cwd].filter((place) => place !== undefined).length > 1)
    refuse({ kind: 'worktree_place' });
  if (made) return made.row;
  const maker = { coordinator, by: ROUTER, repo: a.repo };
  if (a.worktree !== undefined) return usableWorktree(ctx, tx, maker, a.worktree);
  if (a.cwd === undefined) return;
  let root: WorktreeRow | undefined;
  for (const row of deviceWorktrees(tx, coordinator.deviceId)) {
    if (!containsCwd(row.path, a.cwd)) continue;
    checkDirectory(ctx, row, 'router');
    if (row.repoPath === coordinator.cwd && row.path === a.cwd) root = row;
  }
  return root && usableWorktree(ctx, tx, maker, root.name);
}

/** Its Task is known only once the Worker is opened with it. */
function recordTask(tx: Tx, worktree: WorktreeRow, task: number | undefined): void {
  if (task !== undefined) patchWorktree(tx, worktree, { task });
}

function openWorkerTool(ctx: Ctx): ToolDef {
  const def = openWorkerCall(ctx);
  if (def.scope !== 'local') throw new Error('open_worker must be local');
  return {
    ...def,
    shown: shownNewWorker(false),
    describe: ({ deviceId, preference }) => ({
      ...def,
      shown: shownNewWorker(!!ctx.host.agentCatalog?.(deviceId).pi, preference),
    }),
  };
}

function warning(tx: Tx, id: string, task?: string) {
  return task ? assignmentWarning(task, taskBlockers(tx, id).get(task)) : '';
}

const openWorkerCall = (ctx: Ctx) =>
  tool(
    'open_worker',
    newWorker,
    (tx, { caller, coordinator, seq }, a, prepared) => {
      const id = caller.coordinatorId;
      const { made, repo } = (prepared ?? {}) as { made?: MadeWorktree; repo?: string };
      const worktree = worktreeOf(ctx, tx, coordinator, { ...a, repo }, made);
      const { input, task, created, args } = workerInput(ctx, tx, id, a, seq);
      if (made) recordTask(tx, made.row, input.task);
      const { worker } = openWorker(ctx, tx, id, { ...input, worktree }, seq, workerComposer(tx, id, ctx.host));
      const only = worker.readOnly && worker.agent !== 'claude' ? worker.agent : undefined;
      return {
        text:
          [workerOpened(a.name, only, created?.task), ...(made ? [madeText(made)] : [])].join(' ') +
          warning(tx, id, task),
        links: [a.name, ...(task ? [task] : [])],
        ...(a.quote || created ? { args } : {}),
      };
    },
    NEW_WORKER_WORDS,
    {
      waits: (a) => a.new_worktree !== undefined || a.repo !== undefined,
      // What can be told before is told before: a worktree made for a Worker that is not opened stays.
      async prepare({ coordinator }, a) {
        if (a.repo !== undefined && a.new_worktree === undefined && a.worktree === undefined)
          refuse({ kind: 'worktree_repo_place' });
        const repo = await resolveRepo(ctx, coordinator, a.repo);
        if (a.new_worktree === undefined) return { ok: true, value: { repo } };
        const maker = { coordinator, by: ROUTER, repo };
        const request = { name: a.new_worktree! };
        worktreeOf(ctx, ctx.db, coordinator, a);
        checkRequest(ctx, maker, request);
        tryOut(ctx, (tx) => workerToOpen(ctx, tx, coordinator.id, workerInput(ctx, tx, coordinator.id, a, 0).input));
        return {
          ok: true,
          value: { made: await makeWorktree(ctx, maker, request) },
          stands: worktreeStands(request.name),
        };
      },
    },
  );

/** The Router's. */
export function workTools(ctx: Ctx): ToolDef[] {
  return [
    tool(
      'ask_user',
      {
        questions: routerGroup.optional(),
        again: questionId.optional(),
        release: z.array(questionId).min(1).max(QUESTION_LIMIT).optional(),
        for_worker: opt,
      },
      (tx, { caller, seq, attempt }, a) => {
        const id = caller.coordinatorId;
        if (a.release) {
          if (a.questions || a.again || a.for_worker !== undefined) refuse({ kind: 'question_mode' });
          const refs = releaseQuestions(tx, id, a.release.map(num), seq, ctx.now(), (db, sid, item) =>
            ctx.router.inputDelivered(db, sid, item),
          );
          return { text: sentences(refs.join(', '), deputyLooks(ctx, tx, id, seq)), links: refs };
        }
        if (!a.questions) refuse({ kind: 'question_mode' });
        const worker = a.for_worker === undefined ? undefined : workerRow(tx, id, a.for_worker);
        if (a.for_worker !== undefined) {
          if (!worker) refuse({ kind: 'unknown_worker' });
          if (isBtw(worker)) refuse({ kind: 'unknown_worker' });
          if (isDeputy(worker)) refuse({ kind: 'deputy_worker' });
          if (worker.status !== 'active') refuse({ kind: 'archived_worker' });
        }
        const refs = askQuestions(
          tx,
          id,
          a.questions.map(({ from_review: _, ...input }) => input),
          a.for_worker ?? null,
          seq,
          ctx.now(),
          (db, sid, item) => ctx.router.inputDelivered(db, sid, item),
          attempt?.batch,
        );
        const reminder = pathReminder(ctx, tx, id, a.questions, refs, 'router', worker?.cwd);
        return {
          text: sentences(refs.join(', '), deputyLooks(ctx, tx, id, seq, a.again, a.questions), reminder),
          links: refs,
        };
      },
    ),
    tool('cancel_question', { id: questionId, reason: string }, (tx, { caller }, a) => {
      cancelQuestion(tx, caller.coordinatorId, num(a.id), a.reason, ctx.now());
      return { text: a.id, links: [a.id] };
    }),
    tool(
      'request_review',
      { artifacts: artifactVersions, note: z.string().max(300).optional() },
      (tx, { caller, seq, coordinator }, a) => {
        const id = caller.coordinatorId;
        const { newer, shelved } = requestReview(tx, id, a, seq, ctx.now());
        const files = reviewsPlans(coordinator.autopilotLevel)
          ? beginReviews(
              tx,
              id,
              ctx.now(),
              a.artifacts.map((ref) => parseArtifactId(ref)!.n),
            )
          : [];
        if (files.length) askDeputy(ctx, tx, id, [], seq, files);
        return {
          text: sentences(reviewRequested(a.artifacts, newer, shelved), files.length ? DEPUTY_REVIEWS : ''),
          links: a.artifacts,
        };
      },
      { note: 'reviewNote' },
    ),
    tool(
      'withdraw_review',
      { artifacts: artifactVersions, reason: string },
      (tx, { caller, seq }, a) => {
        withdrawReview(tx, caller.coordinatorId, a, seq);
        return { text: reviewWithdrawn(a.artifacts), links: a.artifacts };
      },
      { artifacts: 'withdrawnArtifacts' },
      { onDemand: true },
    ),
    openWorkerTool(ctx),
    tool(
      'message_worker',
      { name: string, message: string, quote, task: task.optional() },
      (tx, { caller, seq }, { quote, ...a }) => {
        const id = caller.coordinatorId;
        const args = { ...a, message: quoted(tx, id, a.message, quote) };
        const result = messageWorker(ctx, tx, id, { ...args, task: optionalNum(a.task) }, seq, workerMessage);
        if ('refusal' in result) return { committedRefusal: result.refusal };
        return {
          text: workerMessaged(a.name, result.working) + warning(tx, id, a.task),
          links: [a.name, ...(a.task ? [a.task] : [])],
          ...(quote && { args }),
        };
      },
      { task: 'messageTask' },
    ),
    // No turn to interrupt: a committed refusal, a call refused like any other (not among a retry's done calls).
    tool('interrupt_worker', { name: string }, (tx, { caller }, a) => {
      const outcome = interruptWorker(ctx.host, tx, caller.coordinatorId, a.name);
      if (outcome === 'turn') return { text: workerInterrupted(a.name), links: [a.name] };
      return {
        committedRefusal: { kind: outcome === 'background_only' ? 'worker_background_only' : 'worker_not_working' },
      };
    }),
    tool('archive_worker', { name: string }, (tx, { caller }, a) => {
      const tasks = archiveWorker(ctx.host, tx, caller.coordinatorId, a.name).map(taskId);
      const refs = openWorkerQuestionIds(tx, caller.coordinatorId, a.name);
      const left = worktreesOfWorker(tx, coordinatorRow(tx, caller.coordinatorId)!, a.name);
      return {
        text:
          workResult('archived', tasks, taskBlockers(tx, caller.coordinatorId)) +
          openQuestionReminder(refs) +
          worktreesLeft(left.map((row) => ({ name: row.name, ...gitOf(row) }))),
        links: [a.name, ...tasks, ...refs],
      };
    }),
    createTaskTool(ctx, true),
    dropTaskTool(ctx),
    tool(
      'set_task_status',
      {
        id: task,
        status: z.enum(['submitted', 'done']).optional(),
        note: opt,
        approval_entry: z.string().regex(ENTRY_ID).refine(isEntryId).optional(),
      },
      (tx, { caller }, a) => {
        const ready = setTaskStatus(
          tx,
          caller.coordinatorId,
          num(a.id),
          { status: a.status, note: a.note, approvalEntry: entrySeq(a.approval_entry ?? '') },
          ctx.now(),
        ).map(taskId);
        return { text: workResult('ready', ready, taskBlockers(tx, caller.coordinatorId)), links: [a.id, ...ready] };
      },
    ),
    tool(
      'open_flag',
      {
        title: string,
        impact: string,
        blocking: z.boolean(),
        can_act_now: z.boolean().optional(),
        state: opt,
        links: z.array(string).optional(),
      },
      (tx, { caller, seq }, a) => {
        const entryRefs = (a.links ?? []).filter(isEntryId);
        const missing = missingIds(tx, caller.coordinatorId, entryRefs);
        if (missing.length) reject({ kind: 'not_found', ids: missing });
        const flag = openFlag(tx, caller.coordinatorId, { ...a, at: ctx.now(), entry: seq });
        const id = 'F' + flag.n;
        return { text: a.can_act_now === undefined ? flagResult(id, !!flag.canActSince, true) : id, links: [id] };
      },
    ),
    tool(
      'update_flag',
      {
        id: z.string().regex(/^F[1-9]\d*$/),
        impact: opt,
        blocking: z.boolean().optional(),
        can_act_now: z.boolean().optional(),
        state: opt,
        checking: z.boolean().optional(),
        status: z.literal('closed').optional(),
      },
      (tx, { caller, seq }, a) => {
        const { id, ...patch } = a;
        updateFlag(tx, caller.coordinatorId, num(id), patch, ctx.now(), seq);
        const f = flagRow(tx, caller.coordinatorId, num(id))!;
        const hint =
          patch.can_act_now === undefined && f.status === 'open' && f.shelvedEntry === null && f.reportedEntry === null;
        return { text: hint ? flagResult(id, !!f.canActSince, patch.blocking !== undefined) : id, links: [id] };
      },
    ),
  ];
}
