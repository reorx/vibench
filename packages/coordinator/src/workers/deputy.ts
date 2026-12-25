import { and, desc, eq } from 'drizzle-orm';
import type { SessionState } from '@vibench/sessions';
import { DEPUTY, giveUp, judgingQuestions } from '../components/deputy.ts';
import { deputyFirstInput, deputyNextInput } from '../composer/deputy.ts';
import { deputyLaunch } from '../composer/launch.ts';
import { coordinatorRow, type Ctx } from '../context.ts';
import type { Tx } from '../host.ts';
import { deputyChoice } from '../preference/runtime.ts';
import { crdWorkers, type QuestionRow, type WorkerRow } from '../schema.ts';
import { insertWorker, insertWorkerSession, recordWorkerInput, resetFailStreak } from '../store.ts';
import type { AgentChoice } from '../types.ts';
import { archiveWorker, newWorker, reactivate } from './registry.ts';
import { currentSession, openWorkerSession, sendToWorker, workerRow, workerSessions } from './sessions.ts';
import { switchWorkerSession } from './switch.ts';

// The deputy as a Worker (kb/plans/2026-12-24-autopilot/deputy.md): opened with the first Question, kept while autopilot
// is on, archived when it is off. Whatever goes wrong with it, the Questions become the user's and nothing else fails.

/** Why the deputy cannot be asked now. */
class DeputyRefused extends Error {}

/** The Coordinator's deputy, archived or not; the active one, or the last there was. */
export function deputyRow(tx: Tx, id: string): WorkerRow | undefined {
  const rows = tx
    .select()
    .from(crdWorkers)
    .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.role, DEPUTY)))
    .orderBy(desc(crdWorkers.createdAt), desc(crdWorkers.name))
    .all()
    .filter(({ roleDescription }) => roleDescription === null);
  return rows.find(({ status }) => status === 'active') ?? rows[0];
}

/**
 * Sends these Questions, which it is to judge, to the deputy. entry: the ask_user that asked them, or the record of
 * autopilot turned on. When it cannot be opened or sent to, they are the user's in the same transaction. Returns
 * whether it looks at them.
 */
export function askDeputy(ctx: Ctx, tx: Tx, id: string, asked: readonly QuestionRow[], entry: number): boolean {
  if (!asked.length) return false;
  // Caught here and not by the caller: the Router asked the user, and that must stand without a deputy.
  try {
    tx.transaction((savepoint) => send(ctx, savepoint, id, asked, entry));
    return true;
  } catch (error) {
    ctx.log.warn('the deputy could not be asked: its Questions are left to the user', {
      coordinatorId: id,
      questions: asked.map(({ n }) => n),
      error: String(error),
    });
    giveUp(tx, id, asked, ctx.now());
    return false;
  }
}

function send(ctx: Ctx, tx: Tx, id: string, asked: readonly QuestionRow[], entry: number): void {
  const deputy = deputyRow(tx, id);
  const choice = deputyChoice(ctx, coordinatorRow(tx, id)!);
  if (!choice) throw new DeputyRefused('no usable model');
  const { sessionId, inputId } = !deputy
    ? open(ctx, tx, id, choice, asked, entry)
    : deputy.status === 'active'
      ? sendNext(ctx, tx, id, deputy, asked, entry)
      : bringBack(ctx, tx, id, deputy, choice, asked, entry);
  recordWorkerInput(tx, id, entry, sessionId, inputId);
}

function open(ctx: Ctx, tx: Tx, id: string, choice: AgentChoice, asked: readonly QuestionRow[], entry: number) {
  const coordinator = coordinatorRow(tx, id)!;
  const at = ctx.now();
  const worker: WorkerRow = {
    ...newWorker({
      ...{ coordinatorId: id, name: freeName(tx, id), cwd: coordinator.cwd },
      ...{ createdAt: at, choice },
    }),
    role: DEPUTY,
    readOnly: true,
    fullContext: true,
  };
  const text = deputyFirstInput(ctx, tx, coordinator, { judging: asked, before: entry });
  const sessionId = openWorkerSession(ctx.host, tx, coordinator, worker, deputyLaunch(tx, coordinator, worker));
  insertWorker(tx, worker);
  insertWorkerSession(tx, { coordinatorId: id, name: worker.name, n: 1, sessionId, startedAt: at, endedAt: null });
  const inputId = workerSessions(ctx.host).send(tx, sessionId, text, { origin: 'coordinator_questions' });
  return { sessionId, inputId };
}

/** Names are permanent: a Worker called deputy from before the name was kept for it has it for good. */
function freeName(tx: Tx, id: string): string {
  let name = DEPUTY;
  for (let n = 2; workerRow(tx, id, name); n++) name = `${DEPUTY}-${n}`;
  return name;
}

/** A person turned autopilot on for this: its failures in a row do not count (human), each ends with the user. */
function sendNext(ctx: Ctx, tx: Tx, id: string, { name }: WorkerRow, asked: readonly QuestionRow[], entry: number) {
  const text = deputyNextInput(ctx, tx, coordinatorRow(tx, id)!, currentSession(tx, id, name)!, { asked, entry });
  const sent = sendToWorker(ctx, tx, id, name, text, { origin: 'coordinator_questions', human: 'addressed' });
  if ('refusal' in sent) throw new DeputyRefused(sent.refusal.kind);
  return sent;
}

/** With the models as they are set now: another one takes a new session. */
function bringBack(
  ctx: Ctx,
  tx: Tx,
  id: string,
  deputy: WorkerRow,
  { agent, provider, model, effort }: AgentChoice,
  asked: readonly QuestionRow[],
  entry: number,
) {
  const { name } = deputy;
  reactivate(tx, id, name, entry);
  resetFailStreak(tx, id, name);
  const same =
    deputy.agent === agent && deputy.provider === provider && deputy.model === model && deputy.effort === effort;
  if (same) return sendNext(ctx, tx, id, deputy, asked, entry);
  const { sessionId } = currentSession(tx, id, name)!;
  return switchWorkerSession(ctx, tx, id, name, { from: sessionId, reason: 'requested' })!;
}

/** Autopilot is off, or the Coordinator ends. */
export function archiveDeputy(ctx: Ctx, tx: Tx, id: string): void {
  const deputy = deputyRow(tx, id);
  if (deputy?.status === 'active') archiveWorker(ctx.host, tx, id, deputy.name, 'user');
}

/**
 * After something of its session ended: with nothing more on hand there, no judgement is coming for what it still
 * has, so that is the user's now and not only when its time is over.
 */
export function deputyStopped(ctx: Ctx, tx: Tx, id: string, facts: SessionState | undefined): void {
  if (facts && !facts.dead && (facts.working || facts.status === 'starting' || facts.recovering)) return;
  giveUp(tx, id, judgingQuestions(tx, id), ctx.now());
}
