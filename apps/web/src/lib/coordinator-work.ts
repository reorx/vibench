import { MESSAGE_WORKER, NOTIFY, shownTool, stepWords } from './worker-steps.ts';
import type {
  AssistantTextItem,
  AuthMismatchItem,
  CoordinatorFlag,
  CoordinatorQuestion,
  CoordinatorTaskVNext,
  Item,
  SessionRetry,
  ToolCallItem,
  TurnEndItem,
  UserMessageItem,
} from './api/types.ts';
import { openQuestions } from './coordinator-question.ts';
import { brokenTurnWords, firstLine, stallLength, switchWords } from './coordinator-thread.ts';
import type { WorkerView } from './coordinator-view.ts';
import { formatClock, formatSpan, formatWhen, tokenCount } from './format.ts';
import { agentLabel, modelInWords, serverMessageLine } from './labels.ts';
import { contextMeter, contextWords } from './session-facts.ts';
import { retryWords } from './retrying.ts';
import { shortModel } from './session-card.ts';
import { providerErrorWords, SIGNAL_BOX_AGENTS } from './device-error.ts';
import { endsBlock } from './timeline.ts';
import { isTurn, toBlocks } from './turns.ts';

// The left column and the Workers column of the Coordinator work page
// (kb/docs/coordinator/ui/02-work.md「左栏」, 03-workers.md): what goes in which group, in which order,
// and what each row says.

/** How long, short enough for the right edge of a row: 39m, 1h45m, 2h02m, 3d. */
export function shortSpan(since: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, '0')}m`;
  return `${Math.floor(hours / 24)}d`;
}

/** The state an icon and a group go by: the Worker's state, or archived. */
export type WorkerKey = 'waiting_user' | 'error' | 'working' | 'waiting_system' | 'idle' | 'archived';

const GROUPS: { key: WorkerKey; label: string }[] = [
  // Two reasons wait for the user (prd.md 5.6): a Question asked for it, a talk not handed back.
  { key: 'waiting_user', label: '等你' },
  { key: 'error', label: '出错' },
  { key: 'working', label: '工作中' },
  { key: 'waiting_system', label: '等系统' },
  { key: 'idle', label: '空闲' },
  { key: 'archived', label: '已归档' },
];

type WorkerStanding = Pick<WorkerView, 'status' | 'state'>;

export function workerKey(worker: WorkerStanding): WorkerKey {
  if (worker.status === 'archived') return 'archived';
  const state = worker.state?.state;
  return GROUPS.some((group) => group.key === state) ? (state as WorkerKey) : 'idle';
}

/** The state in a Worker's session head: its group's name, but waiting for the user says for what. */
export function stateWords(worker: WorkerStanding): string {
  const key = workerKey(worker);
  if (key === 'waiting_user' && worker.state?.state === 'waiting_user')
    return { conversation: '等你接着说，或者交回 Coordinator', question: '等你回答', review: '等你审阅' }[
      worker.state.waitingFor
    ];
  return GROUPS.find((group) => group.key === key)!.label;
}

/**
 * Groups in the order that asks for attention first; empty groups are left out, archived ones last.
 * Archived ones go from the latest archived down; the rest keep the order they came in.
 */
export function workerGroups<W extends WorkerStanding & Pick<WorkerView, 'pinnedAt' | 'archivedAt'>>(
  workers: readonly W[],
) {
  const pinned = (w: W) => w.status !== 'archived' && !!w.pinnedAt;
  const top = workers.filter(pinned).sort((a, b) => a.pinnedAt!.localeCompare(b.pinnedAt!));
  const rest = workers.filter((w) => !pinned(w));
  const latestArchived = (a: W, b: W) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? '');
  return [
    { key: 'pinned' as const, label: '置顶', workers: top },
    ...GROUPS.map(({ key, label }) => {
      const members = rest.filter((worker) => workerKey(worker) === key);
      return { key, label, workers: key === 'archived' ? members.sort(latestArchived) : members };
    }),
  ].filter((group) => group.workers.length > 0);
}

const FIRST: Partial<Record<WorkerKey, number>> = { waiting_user: 0, error: 1, working: 2 };

/** The Workers in place, for a narrow column of icons: who waits for the user, then errors, then who works. */
export function railWorkers<W extends WorkerStanding>(workers: readonly W[]): W[] {
  const place = (worker: W) => FIRST[workerKey(worker)] ?? 3;
  return workers.filter((worker) => worker.status !== 'archived').sort((a, b) => place(a) - place(b));
}

/** Tasks in its hands: given to it and not over yet. */
export function workerTasks(name: string, tasks: readonly CoordinatorTaskVNext[]): CoordinatorTaskVNext[] {
  return tasks.filter((task) => task.workers.includes(name) && task.status !== 'done' && task.status !== 'dropped');
}

/**
 * The second line of a Task in a Worker's session head: who wrote its latest note, how long ago, its first line;
 * null without a note.
 */
export function taskNoteLine(task: Pick<CoordinatorTaskVNext, 'latestNote'>, now: Date): string | null {
  const note = task.latestNote;
  return note ? `${note.by ?? 'Coordinator'} · ${formatWhen(note.at, now)} · ${firstLine(note.text)}` : null;
}

/** A Task's latest note with who wrote it, 「builder：写了一半」; the Router's own have no `by`. */
export function latestNote(task: Pick<CoordinatorTaskVNext, 'latestNote'>): string | null {
  const note = task.latestNote;
  return note ? `${note.by ?? 'Coordinator'}：${note.text}` : null;
}

/** Written before a Decision's reason when it was not the user's; the user's own carry nothing. */
export function decisionMark(decision: { by: string }): 'agent' | null {
  return decision.by === 'user' ? null : 'agent';
}

/**
 * The model a Worker was opened with, short, for a place that has its maker's mark; the agent's name when no model is
 * set. Pi's without the provider (anthropic/claude-opus-5-6: opus-5-6): the Worker's card has the ID in full.
 */
export function workerModelName({ agent, model }: Pick<WorkerView, 'agent' | 'model'>): string {
  if (!model) return agentLabel(agent);
  return shortModel(agent === 'pi' ? model.slice(model.lastIndexOf('/') + 1) : model);
}

/** The same in words alone, Pi named before its model, and the effort. */
export function workerModel(worker: Pick<WorkerView, 'agent' | 'model' | 'effort'>): { model: string; effort: string } {
  const name = workerModelName(worker);
  return { model: worker.model ? modelInWords(worker.agent, name) : name, effort: worker.effort ?? '默认' };
}

/** What a Worker's name says on hover: the same, and how full its context is; null when not known. */
export function workerFacts(worker: Parameters<typeof workerModel>[0] & Pick<WorkerView, 'contextUsage'>) {
  const { model, effort } = workerModel(worker);
  const usage = worker.contextUsage;
  const context = usage === null || usage.percent === null ? null : contextWords(usage);
  return { setup: `${model} · ${effort}`, context };
}

/** The step a Worker is on: the tool, what it is at, and for how long. */
export interface WorkerStep {
  tool: string;
  detail: string;
  span: string;
}

/** An activity is written as the tool's name, a space, the call's summary. */
export function workerStep(activity: { text: string; since: string }, now: Date): WorkerStep {
  const [, tool = '', detail = ''] = /^(\S*)\s*([\s\S]*)$/.exec(activity.text)!;
  const words = stepWords({ name: tool, summary: detail });
  const compact =
    words.kind === 'run' ||
    tool === 'fileChange' ||
    tool === 'imageView' ||
    words.tool === NOTIFY ||
    words.tool === MESSAGE_WORKER;
  return {
    tool: compact ? words.tool : shownTool(tool),
    detail: compact ? [words.object, ...(words.added ? [`+${words.added} −${words.removed}`] : [])].join(' ') : detail,
    span: formatSpan(now.getTime() - new Date(activity.since).getTime()),
  };
}

/** The latest public progress text in this turn. Undefined means the page may start mid-turn. */
export function workerThought(items: readonly Item[]): string | null | undefined {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (endsBlock(item)) return null;
    if (item.kind === 'assistant_text' && typeof item.text === 'string') {
      const line = firstLine(item.text).trim();
      if (line) return line;
    }
  }
  return undefined;
}

/** 「等后台任务 · 12 分钟」; `long`: the time, amber then, is how long the oldest task has run, past the first check. */
export interface BackgroundWait {
  words: string;
  span: string;
  long: boolean;
}

/** The words for a session looked at (`viewing`, its id) that is not the one the Worker has now (review B2). */
function whoseSession(worker: Pick<WorkerView, 'currentSession'>, viewing?: string): string {
  const current = worker.currentSession;
  return viewing !== undefined && current && viewing !== current.id ? `会话 ${current.n}（当前）` : '';
}

/**
 * A Worker whose turn is over and whose background tasks still run, counted from the turn's end; null
 * otherwise. It is never called stalled, however long (T61). Over or not is read from `interruptible`, true
 * all through a turn, not from the times: a turn can begin in the millisecond the last one ended (KI-160).
 * The Server gives the `turn` line only to such a wait whose oldest task is past the first check (20 minutes).
 * It is counted from that task's start then: each answer to a check ends a turn, which would start it over.
 */
export function backgroundWait(
  worker: Pick<
    WorkerView,
    'status' | 'state' | 'interruptible' | 'backgroundTasks' | 'lastTurnEndedAt' | 'stalled' | 'currentSession'
  >,
  now: Date,
  viewing?: string,
): BackgroundWait | null {
  if (!waitsForBackground(worker)) return null;
  const long = worker.stalled?.line === 'turn';
  return {
    words: `${whoseSession(worker, viewing)}等后台任务`,
    span: formatSpan(now.getTime() - Date.parse(long ? worker.stalled!.since : worker.lastTurnEndedAt!)),
    long,
  };
}

/** Its turn is over and background tasks still run: the rule behind `backgroundWait`. */
export function waitsForBackground(
  worker: Pick<WorkerView, 'status' | 'state' | 'interruptible' | 'backgroundTasks' | 'lastTurnEndedAt'>,
): boolean {
  return (
    worker.status !== 'archived' &&
    worker.state?.state === 'working' &&
    !worker.interruptible &&
    (worker.backgroundTasks ?? 0) > 0 &&
    worker.lastTurnEndedAt !== null
  );
}

/** What a Worker at work tries the model again over (lib/retrying.ts), null when it does not. */
export function workerRetry(worker: WorkerStanding & Pick<WorkerView, 'retrying'>): SessionRetry | null {
  return workerKey(worker) === 'working' ? worker.retrying : null;
}

/** The second line of a Worker that tries the model again; `RetryLine` has the words and the time. */
export interface WorkerRetryLine {
  retrying: SessionRetry;
}

/** What a Worker waits for that no person has to do: 「等额度，14:00 恢复」; null when it waits for nothing of the kind. */
export function systemWait(state: WorkerView['state']): string | null {
  if (state?.state !== 'waiting_system') return null;
  const { reason } = state;
  if (reason.kind === 'usage_limit') {
    const at = reason.continueAt ?? reason.resetsAt;
    return at ? `等额度，${formatClock(at)} 恢复` : '等额度';
  }
  return reason.kind === 'device_offline' ? '等设备上线' : 'Claude 暂停中';
}

/**
 * The second line of a Worker's row, the first that applies: the open Question asked for it, a talk with the
 * user not handed back, what it submitted that waits to be reviewed, why it waits for the system, why it failed,
 * that it waits for its background tasks, that it tries the model again, the step it is on while working, the
 * latest note of its Task (the list has no line of its own for notes, D293), the Router's last words to it.
 */
export function workerLine(
  worker: Pick<WorkerView, 'name' | 'activity' | 'lastMessage' | 'failing' | 'failStreak' | 'retrying'> &
    Parameters<typeof backgroundWait>[0],
  {
    tasks,
    questions = [],
    review = null,
    now,
  }: {
    tasks: readonly CoordinatorTaskVNext[];
    questions?: readonly CoordinatorQuestion[];
    /** What of it waits to be reviewed, in words (lib/coordinator-reviews.ts workerReview). */
    review?: string | null;
    now: Date;
  },
): string | WorkerStep | BackgroundWait | WorkerRetryLine | null {
  const state = worker.state;
  const asked =
    worker.status === 'archived'
      ? undefined
      : openQuestions(questions).find((question) => question.forWorker === worker.name);
  if (asked) return `Q${asked.n} ${asked.question}`;
  if (worker.status !== 'archived' && state?.state === 'waiting_user' && state.waitingFor === 'conversation')
    return '你已接管，等你接着说';
  if (review && worker.status !== 'archived' && state?.state === 'waiting_user' && state.waitingFor === 'review')
    return review;
  const waits = worker.status === 'archived' ? null : systemWait(state);
  if (waits) return waits;
  // Failed too many times in a row: said before any other error, the program no longer starts it.
  if (worker.status !== 'archived' && worker.failing) return `连着失败 ${worker.failStreak} 次，已停止自动拉起`;
  if (worker.status !== 'archived' && state?.state === 'error') return errorText(state.reason);
  if (worker.status !== 'archived' && state?.state === 'working') {
    const wait = backgroundWait(worker, now);
    if (wait) return wait;
    const retrying = workerRetry(worker);
    if (retrying) return { retrying };
    return worker.activity ? workerStep(worker.activity, now) : null;
  }
  const note = workerTasks(worker.name, tasks).find((task) => task.latestNote)?.latestNote;
  if (note) return note.text;
  return worker.lastMessage ? firstLine(worker.lastMessage.text) : null;
}

/**
 * A row of a Worker the Server says is stalled (`stalled`, only ever while it works): 「停滞」 before its
 * second line and its time in amber (03-workers.md, frame ⑨). An archived one is not marked, nor one that
 * only waits for its background tasks (`backgroundWait`).
 */
export function workerStalled(worker: Pick<WorkerView, 'stalled'> & Parameters<typeof waitsForBackground>[0]): boolean {
  return worker.status !== 'archived' && worker.stalled !== null && !waitsForBackground(worker);
}

/** What a Worker's chip says on the phone, with no time: the list and the session have it. */
export function chipWords(worker: Parameters<typeof workerStalled>[0] & Pick<WorkerView, 'retrying' | 'agent'>): string {
  if (waitsForBackground(worker)) return '等后台任务';
  const retrying = workerRetry(worker);
  if (retrying) return retryWords(retrying, worker.agent).short;
  return workerStalled(worker) ? '停滞' : stateWords(worker);
}

/**
 * Behind the state in a Worker's session head: 「停滞 · 15 分钟没有输出」, 「这一轮已经跑了 72 分钟」, else
 * null. The stall is the current session's: looking at one it switched away from (`viewing`, its id), the
 * words name the current one (review B2). Null while it only waits for its background tasks: `backgroundWait`
 * has the words for that.
 */
export function stallNote(
  worker: Pick<WorkerView, 'longTurnSince' | 'currentSession'> & Parameters<typeof workerStalled>[0],
  now: Date,
  viewing?: string,
): string | null {
  if (worker.status === 'archived' || waitsForBackground(worker)) return null;
  const whose = whoseSession(worker, viewing);
  if (!worker.stalled)
    return worker.longTurnSince ? `${whose}${stallLength('turn', worker.longTurnSince, now.toISOString())}` : null;
  const { line, since } = worker.stalled;
  return `${whose}停滞 · ${stallLength(line, since, now.toISOString())}`;
}

type ErrorReason = Extract<NonNullable<WorkerView['state']>, { state: 'error' }>['reason'];

/** Why a Worker's session failed: the provider's words for its error, its message, else the kind. */
function errorText(reason: ErrorReason): string {
  return (
    providerErrorWords(reason.error?.code, SIGNAL_BOX_AGENTS) ??
    reason.error?.message ??
    (reason.kind === 'start_failed' ? '没有启动起来' : '进程出错退出')
  );
}

/** The error note of a Worker that failed too many times in a row (`failing`), or null. */
export function workerFailingNote(worker: Pick<WorkerView, 'failing' | 'failStreak' | 'state'>): string | null {
  if (!worker.failing) return null;
  const last = worker.state?.state === 'error' ? `（最近一次：${errorText(worker.state.reason)}）` : '';
  // The user's own words clear the count and start it again (D281).
  return `这个 Worker 连着失败了 ${worker.failStreak} 次${last}，程序不会再拉它起来。可以让 Coordinator 另开一个 Worker 接手，再归档它。在下面对它说话，它会重新开始。`;
}

// The server predicts the next input. A full bar alone does not imply a switch.
function switchFeedback(worker: WorkerView) {
  const why = worker.nextInputSwitch ?? (worker.switchRequested ? 'requested' : null);
  const busy = worker.state?.state === 'working' ? '等这一轮做完，' : '';
  switch (why) {
    case 'requested':
      return { notice: '', request: `已要求换会话。${busy}下一条消息会带着简报进入新会话。` };
    case 'dead':
      return { notice: '原会话不能用了，下一条消息会进入新会话。', request: '' };
    case 'moved':
      return { notice: '项目换了文件夹，下一条消息会进入新会话。', request: '' };
    case 'cache_expired':
      return { notice: '缓存已过期，下一条消息会进入新会话。', request: '' };
    case 'tokens':
      return { notice: '下次派活或 @ 时换会话，直聊继续用当前会话。', request: '' };
    default:
      return { notice: '', request: '' };
  }
}

export function workerInfoLine(worker: WorkerView) {
  const { model } = workerModel(worker);
  const effort = worker.observedEffort;
  const percent = worker.contextUsage?.percent ?? null;
  const label = ['查看 Worker 信息', model, `Effort ${effort ?? '未知'}`];
  if (percent !== null) label.push(`上下文 ${percent}%`);
  return {
    model: worker.agent === 'claude' ? model.replace(/^(fable|opus|sonnet|haiku)(?:-\d+)+$/, '$1') : model,
    effort,
    percent,
    label: label.join('，'),
  };
}

export function workerContextCard(worker: WorkerView, now: Date, ended = false) {
  const { contextUsage: usage, contextSwitch: limits } = worker;
  const blocked = ended || worker.status === 'archived' || worker.failing;
  const meter = contextMeter(usage, blocked ? null : (limits?.tokens ?? null), now);
  const card = {
    ...meter,
    blocked,
    cache: '',
    notice: '',
    request: '',
  };
  if (blocked) {
    const rule = ended
      ? 'Coordinator 已结束。Reopen 后可以继续。'
      : worker.status === 'archived'
        ? '这个 Worker 已归档。重新启用后，会接着用原来的会话。'
        : '连着失败，已停止自动拉起。请查看会话顶部的出错说明。';
    return { ...card, rule };
  }
  const feedback = switchFeedback(worker);
  if (!limits) {
    return { ...card, ...feedback, rule: '这个 Worker 不会因为上下文用量自动换会话。原会话无法恢复时才会换。' };
  }
  const limit = tokenCount(limits.tokens, 'exact');
  const rule = meter.outside
    ? `窗口容量只有 ${tokenCount(usage!.windowTokens!, 'exact')} token，达不到 ${limit} token 的阈值。单看用量不会换会话。`
    : `超过 ${limit} token 后，等 Worker 空闲，Coordinator 下次派活或你在 Coordinator 栏 @${worker.name} 时会换会话。直接在这里说话会继续用原会话。`;
  const cache = `提示词缓存过期且用量超过 ${tokenCount(limits.cacheTokens, 'exact')} token 后，下一条消息会进入新会话，直接说也一样。`;
  return { ...card, ...feedback, rule, cache };
}

/** The user can ask for a new session: an active full-context Worker not asked for one already, not at its failure cap. */
export function canSwitchWorker(
  worker: Pick<WorkerView, 'fullContext' | 'status' | 'switchRequested' | 'failing'>,
): boolean {
  return worker.fullContext && worker.status === 'active' && !worker.switchRequested && !worker.failing;
}

/** A session in the Worker's session picker: the current one, or one switched away from and why. */
export function workerSessionOption(session: WorkerView['sessions'][number], currentId: string | null): string {
  if (session.id === currentId) return `会话 ${session.n}（当前）`;
  return session.endedReason ? `会话 ${session.n} · 已换（${switchWords(session.endedReason)}）` : `会话 ${session.n}`;
}

export interface TaskRow {
  task: CoordinatorTaskVNext;
  depth: number;
}

/** Tasks not over as a tree by `parent`; done and dropped ones folded away in 「已完成 N」. */
export function taskRows(tasks: readonly CoordinatorTaskVNext[]): { open: TaskRow[]; finished: TaskRow[] } {
  const over = (task: CoordinatorTaskVNext) => task.status === 'done' || task.status === 'dropped';
  const open = tasks.filter((task) => !over(task));
  const ids = new Set(open.map((task) => task.n));
  const rows: TaskRow[] = [];
  const add = (task: CoordinatorTaskVNext, depth: number) => {
    rows.push({ task, depth });
    for (const child of open) if (child.parent === task.n) add(child, depth + 1);
  };
  for (const task of open.filter((task) => task.parent === null || !ids.has(task.parent))) add(task, 0);
  return { open: rows, finished: tasks.filter(over).map((task) => ({ task, depth: 0 })) };
}

/** A Task's second line in the left column: the blocking Flag that names it, its latest note, whom it is given to. */
export function taskLine(
  task: CoordinatorTaskVNext,
  flags: readonly CoordinatorFlag[],
): { blockedBy: number | null; text: string } {
  const flag = flags.find((each) => each.status === 'open' && each.blocking && each.links.includes(`T${task.n}`));
  const given = task.workers.length > 0 ? `交给 ${task.workers.join('、')}` : null;
  const text = [latestNote(task), given].filter(Boolean).join(' · ');
  return { blockedBy: flag?.n ?? null, text };
}

export function flagRows(flags: readonly CoordinatorFlag[]): CoordinatorFlag[] {
  const open = flags.filter((flag) => flag.status === 'open');
  return [...open.filter((flag) => flag.blocking), ...open.filter((flag) => !flag.blocking)];
}

// A Worker's session (03-workers.md「session 的内容」), turn by turn: what it was given, the steps
// folded into one line, the reply that ends the turn. Turns go by the persisted `Item.turn`, so a
// turn split across pages is one turn again once the older page is in, whatever number of inputs it
// took. What has no turn (an input no turn handled yet, the session getting ready) stays in the
// block of the register it sits in (`toBlocks`), as the Workbench's session pane draws it.

/**
 * What an input in a Worker's session says besides its words: the user's own (no `origin`: said in the session
 * or with `@name`), under the bubble; the brief of a new session, the hand-back's request, the wait check and what was
 * asked on the side, the program's, above it. The Router's and the first input go unmarked.
 */
export function workerInputNote(
  item: Pick<UserMessageItem, 'origin'>,
): { text: string; place: 'above' | 'below' } | null {
  if (item.origin === undefined || item.origin === null) return { text: '你直接说的', place: 'below' };
  if (
    item.origin === 'coordinator_brief' ||
    item.origin === 'coordinator_handback' ||
    item.origin === 'coordinator_worker' ||
    item.origin === 'coordinator_wait_check' ||
    item.origin === 'coordinator_questions' ||
    item.origin === 'coordinator_btw'
  )
    return { text: serverMessageLine(item.origin, 'delivered'), place: 'above' };
  return null;
}

/** Inputs and runs of steps in the order they came. */
type TurnPart =
  | { kind: 'input'; item: UserMessageItem }
  | { kind: 'auth_mismatch'; item: AuthMismatchItem }
  | { kind: 'steps'; id: number; steps: (ToolCallItem | AssistantTextItem)[] };

export interface SessionTurn {
  /** The lowest item id in it: stable while newer items arrive. */
  key: number;
  /** The persisted turn number; null while nothing in it has one. */
  turn: number | null;
  parts: TurnPart[];
  reply: AssistantTextItem | null;
  ended: boolean;
  /** How it ended other than by coming to its end, or null. */
  broke: string | null;
  /** The step it is on, while the turn is not over. */
  running: ToolCallItem | null;
}

export function sessionTurns(items: readonly Item[]): SessionTurn[] {
  const groups = new Map<string, Item[]>();
  for (const block of toBlocks([...items])) {
    // The turn the block's own work belongs to: a user's message may have been handled by a later one.
    const own = block.find((item) => item.kind !== 'user_message' && item.turn != null)?.turn ?? null;
    for (const item of block) {
      const turn = item.turn ?? own;
      const key = turn === null ? `block:${block[0]!.id}` : `turn:${turn}`;
      const group = groups.get(key);
      if (group) group.push(item);
      else groups.set(key, [item]);
    }
  }
  const turns: SessionTurn[] = [];
  for (const group of groups.values()) {
    const turn = turnOf(group.sort((a, b) => a.id - b.id));
    if (turn.parts.length > 0 || turn.reply || turn.broke) turns.push(turn);
  }
  return turns.sort((a, b) => a.key - b.key);
}

function turnOf(items: Item[]): SessionTurn {
  const turn: SessionTurn = {
    key: items[0]!.id,
    turn: items.find((item) => item.turn != null)?.turn ?? null,
    parts: [],
    reply: null,
    ended: false,
    broke: null,
    running: null,
  };
  for (const item of items) {
    // The server numbers the mark of a stopped or lost process with the turn not over yet: content
    // after it means the turn went on (a reopen, a release, a recovery), whatever the mark said.
    if (isTurn([item])) {
      turn.ended = false;
      turn.broke = null;
    }
    if (item.kind === 'user_message') turn.parts.push({ kind: 'input', item: item as UserMessageItem });
    else if (item.kind === 'auth_mismatch') turn.parts.push({ kind: 'auth_mismatch', item: item as AuthMismatchItem });
    else if (item.kind === 'tool_call' || item.kind === 'assistant_text') {
      const step = item as ToolCallItem | AssistantTextItem;
      const last = turn.parts.at(-1);
      if (last?.kind === 'steps') last.steps.push(step);
      else turn.parts.push({ kind: 'steps', id: step.id, steps: [step] });
    } else if (endsBlock(item)) {
      turn.ended = true;
      // A turn_end says how the turn came out; a process's mark only adds to it.
      turn.broke = item.kind === 'turn_end' ? brokeWords(item) : (brokeWords(item) ?? turn.broke);
    }
  }
  const last = turn.parts.at(-1);
  const final = last?.kind === 'steps' ? last.steps.at(-1) : undefined;
  if (turn.ended && last?.kind === 'steps' && final?.kind === 'assistant_text') {
    turn.reply = final as AssistantTextItem;
    last.steps.pop();
    if (last.steps.length === 0) turn.parts.pop();
  }
  if (!turn.ended) {
    const calls = turn.parts.flatMap((part) => (part.kind === 'steps' ? part.steps : []));
    const call = calls.findLast((step): step is ToolCallItem => step.kind === 'tool_call');
    turn.running = call?.state === 'running' ? call : null;
  }
  return turn;
}

function brokeWords(item: Item): string | null {
  if (item.kind === 'session_interrupted') return '进程中断了';
  if (item.kind !== 'turn_end') return null;
  const { outcome, errorText } = item as TurnEndItem;
  return brokenTurnWords(outcome, errorText ?? null);
}

/** The preamble can change. Undelivered words may instead be included inside the next session's brief. */
export function peerItem(entry: { at: string; content: { text: string } }, items: readonly Item[]) {
  let best: Item | undefined;
  let exact = false;
  let distance = Infinity;
  const text = entry.content.text;
  for (const item of items) {
    if (item.kind !== 'user_message' || typeof item.text !== 'string' || !item.text.includes(text)) continue;
    const ends = item.text.endsWith('\n' + text);
    const delta = Math.abs(Date.parse(item.createdAt) - Date.parse(entry.at));
    if ((ends && !exact) || (ends === exact && delta < distance)) {
      best = item;
      exact = ends;
      distance = delta;
    }
  }
  return best;
}
