import { workerChoice } from '../preference/runtime.ts';
import { and, desc, eq } from 'drizzle-orm';
import { isBlank, workerRoleDefinition, WORKER_ROLES } from '@vibench/prompts';
import { crdEntries, crdWorkerSessions } from '../schema.ts';
import { refuse } from '../refusal.ts';
import type { AutoInput, InterruptResult, LaunchOptions } from '@vibench/sessions';
import type { AgentCatalog, CoordinatorsHost, Tx } from '../host.ts';
import { coordinatorRow, type Ctx } from '../context.ts';
import { BTW, isBtw } from '../components/btw.ts';
import { DEPUTY, isDeputy } from '../components/deputy.ts';
import { availableTask, assignedWorkerTasks, followUpInput, taskWorkers } from '../components/tasks.ts';
import type { CoordinatorRow, WorkerRow, WorktreeRow, TaskRow } from '../schema.ts';
import {
  archiveRegistration,
  setHeld,
  reactivateRegistration,
  insertAssignment,
  insertWorker,
  insertWorkerSession,
  recordWorkerInput,
  recordWorktreeUse,
  updateTask,
} from '../store.ts';
import type { AgentChoice } from '../types.ts';
import { readPiCall } from './pi-call.ts';
import { hasWaitingInputs, waitingForWorker } from '../entries.ts';
import {
  activeSession,
  currentSession,
  nextInputSwitch,
  openWorkerSession,
  sendToWorker,
  workerRow,
  workerSessions,
} from './sessions.ts';

interface Choice {
  agent?: AgentChoice['agent'];
  provider?: NonNullable<AgentChoice['provider']>;
  model?: string;
  effort?: string;
  role?: string;
}
interface Message {
  name: string;
  message: string;
  task?: number;
}
export interface NewWorker extends Message, Choice {
  /** Its directory; default: the project's. Not with a worktree. */
  cwd?: string;
  /** Its session is opened in this one. */
  worktree?: WorktreeRow;
  canWriteTasks?: boolean;
}
export interface WorkerComposer {
  open(input: { worker: WorkerRow; message: string; task?: TaskRow }): {
    text: string;
    launch: LaunchOptions;
    autoInput: AutoInput;
  };
  message(message: string, task?: TaskRow): string;
}
export function validName(name: string): boolean {
  return (
    name.length <= 32 &&
    /^[a-z]/.test(name) &&
    !/[^a-z0-9-]/.test(name) &&
    !name.endsWith('-') &&
    !/^[a-z][0-9]+$/.test(name) &&
    !['user', 'router', 'system'].includes(name)
  );
}
export function chooseAgent(
  base: AgentChoice,
  call: Choice,
  catalog: AgentCatalog | ((provider: AgentChoice['provider']) => AgentCatalog),
  fallback: AgentChoice = base,
): AgentChoice {
  const ask = typeof catalog === 'function' ? catalog : () => catalog;
  const input = readPiCall(base, call, ask(null).pi);
  const agent = input.agent ?? base.agent;
  if (input.provider && agent !== 'claude') refuse({ kind: 'unavailable_agent', choices: ['claude'] });
  const inherited = base.agent === 'claude' ? base.provider : fallback.agent === 'claude' ? fallback.provider : null;
  const provider = agent === 'claude' ? (input.provider ?? inherited ?? 'subscription') : null;
  const model = input.model ?? (agent === base.agent ? base.model : null);
  const effort =
    input.effort ??
    (agent === base.agent &&
    model === base.model &&
    provider === (base.agent === 'claude' ? (base.provider ?? 'subscription') : null)
      ? base.effort
      : null);
  const available = ask(provider);
  const models = available[agent];
  if (models === false)
    refuse({
      kind: 'unavailable_agent',
      // Not Pi: it is used only when the user or the configuration names it.
      choices: Object.keys(available).filter((a) => a !== 'pi' && available[a as AgentChoice['agent']] !== false),
    });
  if (models && model !== null && !Object.hasOwn(models, model))
    refuse({ kind: 'unknown_model', choices: Object.keys(models) });
  if (models && effort !== null) {
    const efforts = model === null ? Object.values(models).flat() : models[model]!;
    if (!efforts.includes(effort)) refuse({ kind: 'unsupported_effort', choices: [...new Set(efforts)] });
  }
  return { agent, provider, model, effort };
}
export function isCurrent(tx: Tx, id: string, name: string, sessionId: string) {
  return workerRow(tx, id, name)?.status === 'active' && currentSession(tx, id, name)?.sessionId === sessionId;
}
function deliver(
  ctx: Ctx,
  tx: Tx,
  id: string,
  name: string,
  text: string,
  origin: string,
  entry: number,
  task?: TaskRow,
) {
  const sent = sendToWorker(ctx, tx, id, name, text, { origin, seq: entry });
  if ('refusal' in sent) return sent;
  recordWorkerInput(tx, id, entry, sent.sessionId, sent.inputId);
  if (task) {
    const at = ctx.now();
    insertAssignment(tx, { coordinatorId: id, task: task.n, worker: name, entry, at });
    if (task.status === 'todo') updateTask(tx, id, task.n, { status: 'doing', statusSince: at, updatedAt: at });
  }
  return sent;
}
/** A Worker as it begins, with no role. */
export function newWorker(
  begins: Pick<WorkerRow, 'coordinatorId' | 'name' | 'cwd' | 'createdAt'> & { choice: AgentChoice },
): WorkerRow {
  const { choice, ...row } = begins;
  return {
    ...row,
    ...choice,
    worktree: null,
    provider: choice.provider ?? null,
    role: null,
    roleDescription: null,
    roleInstructions: null,
    readOnly: false,
    independentCheck: false,
    fullContext: false,
    canWriteTasks: false,
    status: 'active',
    archivedAt: null,
    pinnedAt: null,
    color: null,
    tasksAfter: null,
    takenOverAt: null,
    takeoverAsked: false,
    switchRequested: false,
    failStreak: 0,
    longTurnKey: null,
    longTurnCount: 0,
    longTurnNextAt: null,
    waitCheckedAt: null,
    waitCount: 0,
    stallKey: null,
    stallCount: 0,
    stallNextAt: null,
    idleRemindedFor: null,
  };
}

/** The Worker an open would make, and its Task: refuses what cannot be opened. Writes nothing. */
export function workerToOpen(
  { host }: Ctx,
  tx: Tx,
  id: string,
  input: NewWorker,
): { coordinator: CoordinatorRow; worker: WorkerRow; task?: TaskRow } {
  const coordinator = coordinatorRow(tx, id);
  if (coordinator?.status !== 'open') refuse({ kind: 'coordinator_closed' });
  const { name, message, role } = input;
  // The deputy's name is only kept from new Workers: one that has it already is still called by it (validName).
  if (!validName(name) || name === DEPUTY || name === BTW) refuse({ kind: 'invalid_name' });
  if (workerRow(tx, id, name)) refuse({ kind: 'duplicate_name' });
  if (!message.trim()) refuse({ kind: 'empty_brief' });
  const cwd = input.worktree?.path ?? input.cwd ?? coordinator.cwd;
  if (!cwd.startsWith('/')) refuse({ kind: 'relative_cwd' });
  const task = input.task === undefined ? undefined : availableTask(tx, id, input.task);
  const configured = coordinator.preference?.roles.find((r) => r.name === role);
  const names: readonly string[] = coordinator.preference?.roles.map((r) => r.name) ?? WORKER_ROLES;
  if (role !== undefined && !names.includes(role)) refuse({ kind: 'unknown_role', names: [...names] });
  const choice = chooseAgent(
    workerChoice(coordinator.defaults, role),
    input,
    (provider) => host.agentCatalog?.(coordinator.deviceId, coordinator.createdBy, provider) ?? {},
    coordinator.defaults.default,
  );
  const createdAt = host.now().toISOString();
  const behavior = configured ?? workerRoleDefinition(role);
  if (coordinator.preference?.broadcast) {
    const expected = chooseAgent(workerChoice(coordinator.defaults, role), {}, {}, coordinator.defaults.default);
    if (
      choice.agent !== expected.agent ||
      choice.model !== expected.model ||
      choice.effort !== expected.effort ||
      choice.provider !== expected.provider ||
      (input.canWriteTasks !== undefined && input.canWriteTasks !== behavior.canWriteTasks)
    )
      refuse({ kind: 'copy_override' });
  }
  const worker: WorkerRow = {
    ...newWorker({ coordinatorId: id, name, cwd, createdAt, choice }),
    worktree: input.worktree?.repoPath === coordinator.cwd ? input.worktree.name : null,
    role: role ?? null,
    roleDescription: configured?.description ?? null,
    roleInstructions: configured?.instructions ?? null,
    readOnly: behavior.readOnly,
    independentCheck: behavior.independentCheck,
    fullContext: behavior.fullContext,
    canWriteTasks: input.canWriteTasks ?? behavior.canWriteTasks,
  };
  return { coordinator, worker, task };
}

export function openWorker(ctx: Ctx, tx: Tx, id: string, input: NewWorker, entry: number, composer: WorkerComposer) {
  const { coordinator, worker, task } = workerToOpen(ctx, tx, id, input);
  const { name, createdAt: at } = worker;
  const { text, launch, autoInput } = composer.open({ worker, message: input.message, task });
  const sessionId = openWorkerSession(ctx.host, tx, coordinator, worker, { launch, autoInput });
  insertWorker(tx, worker);
  insertWorkerSession(tx, { coordinatorId: id, name, n: 1, sessionId, startedAt: at, endedAt: null });
  if (input.worktree) {
    const { deviceId, repoPath, name: worktree } = input.worktree;
    recordWorktreeUse(tx, { deviceId, repoPath, worktree, coordinatorId: id, worker: name, how: 'opened', at });
  }
  const sent = deliver(ctx, tx, id, name, text, 'coordinator_first_input', entry, task);
  if ('refusal' in sent) refuse(sent.refusal);
  return { ...sent, worker };
}
/** The Router's to message, interrupt and archive: neither one the user has taken over nor the deputy. */
function requireManaged(tx: Tx, id: string, name: string) {
  const worker = workerRow(tx, id, name);
  if (worker && isBtw(worker)) refuse({ kind: 'unknown_worker' });
  if (worker && isDeputy(worker)) refuse({ kind: 'deputy_worker' });
  if (worker?.takenOverAt) refuse({ kind: 'worker_taken_over' });
}

export function messageWorker(
  ctx: Ctx,
  tx: Tx,
  id: string,
  input: Message,
  entry: number,
  compose: WorkerComposer['message'],
) {
  requireManaged(tx, id, input.name);
  const task = input.task === undefined ? undefined : availableTask(tx, id, input.task);
  if (hasWaitingInputs(tx, id, input.name)) refuse({ kind: 'worker_input_pending' });
  const last = task && !isBlank(input.message) && followUpInput(tx, id, input.name, task.n);
  const followUp =
    last &&
    currentSession(tx, id, input.name)?.sessionId === last.session &&
    workerSessions(ctx.host).input(last.session, last.input, tx)?.delivery === 'delivered' &&
    !nextInputSwitch(ctx, tx, id, input.name);
  const assignment = followUp ? undefined : task;
  return deliver(ctx, tx, id, input.name, compose(input.message, assignment), 'coordinator_router', entry, assignment);
}
export function reactivate(tx: Tx, id: string, name: string, seq: number) {
  const latest = tx
    .select({ sessionId: crdWorkerSessions.sessionId })
    .from(crdWorkerSessions)
    .where(and(eq(crdWorkerSessions.coordinatorId, id), eq(crdWorkerSessions.name, name)))
    .orderBy(desc(crdWorkerSessions.n))
    .limit(1)
    .get();
  if (!latest) throw new Error(`Archived Worker ${name} has no session`);
  reactivateRegistration(tx, id, name, seq, latest.sessionId);
}

export function archiveWorker(
  host: CoordinatorsHost,
  tx: Tx,
  id: string,
  name: string,
  by: 'router' | 'user' = 'router',
) {
  if (by === 'router') requireManaged(tx, id, name);
  const session = activeSession(tx, id, name);
  const tasks = assignedWorkerTasks(tx, id, name).filter((t) => t.status !== 'done' && t.status !== 'dropped');
  const blocked = tasks.filter((t) => {
    if (t.status !== 'doing' && t.status !== 'submitted') return false;
    const implementers = taskWorkers(tx, id, t.n, { implementersOnly: true });
    return implementers.length === 1 && implementers[0] === name;
  });
  if (blocked.length) refuse({ kind: 'last_implementer', tasks: blocked.map((t) => t.n) });
  workerSessions(host).stop(tx, session);
  const at = host.now().toISOString();
  for (const entry of tx.select({ seq: crdEntries.seq }).from(crdEntries).where(waitingForWorker(id, name)).all())
    setHeld(tx, id, entry.seq, 'dropped', { kind: 'worker_archived', code: 'worker_archived', at });
  archiveRegistration(tx, id, name, at);
  return tasks.map((t) => t.n);
}
/**
 * Interrupts the turn of the Worker's current session, if there is one (coordinator-interactions.md「打断」):
 * the sessions package's answer as it is. turn: its command is out; background_only, idle, not_running: no
 * command. An archived Worker is refused (archived_worker). The user's command and the Router's tool both
 * come here; what the turn ended as is its own record's.
 */
export function interruptWorker(
  host: CoordinatorsHost,
  tx: Tx,
  id: string,
  name: string,
  by: 'router' | 'user' = 'router',
): InterruptResult {
  if (by === 'router') requireManaged(tx, id, name);
  return workerSessions(host).interrupt(tx, activeSession(tx, id, name));
}
