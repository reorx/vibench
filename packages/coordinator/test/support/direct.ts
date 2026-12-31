import { configureAdvisor } from './advisor.ts';
import { expect } from '@vibench/test-kit';
import { claude, codex } from '@vibench/sessions/testing';
import type { SayOptions } from '../../src/index.ts';
import type { EntryRow } from '../../src/schema.ts';
import { changeFacts } from './facts.ts';
import { ScriptedRouter } from './scripted-router.ts';
import { seam, type WorldOptions } from './world.ts';

// A coordinator with one Worker the user talks to (kb/plans/coordinator/coordinator-interactions.md「直通」
// 「在会话里直接谈」, G1a): the Router has read its first reply and is idle. The clocks are far away unless
// told. For the tests of the direct-talk batch (G1a to G3) and its leak test.

export const MIN = 60_000;
const FAR = 1_000 * 60 * MIN;
/** The sessions package's settle: a Worker is idle this long after its turn ends. */
export const SETTLE = 3_000;
export const NAME = 'notes';

export interface DirectOptions extends WorldOptions {
  agent?: 'claude' | 'codex';
  role?: 'advisor';
  /** The Worker is opened on a Task (T1, created first). */
  task?: boolean;
}

export async function directWorld(options: DirectOptions = {}) {
  const { agent = 'claude', role, task, ...world } = options;
  const router = new ScriptedRouter();
  const w = await seam(
    {
      clockEveryMs: 0,
      idleRemindMs: FAR,
      quietMs: FAR,
      stallSilentMs: FAR,
      stallTurnMs: FAR,
      questionRemindMs: FAR,
      taskCheckMs: FAR,
      ...world,
    },
    router,
  );
  const id = w.create();
  if (role) configureAdvisor(w, id);
  w.say(id, 'Start');
  await w.settle();
  /** The Router answers every attempt not played yet. */
  const answer = async () => {
    for (const sent of router.unplayed()) router.play({}, sent);
    await w.settle();
  };
  if (task) expect(w.call(id, 'create_task', { title: 'Translate', content: 'Translate the README.' }).ok).toBe(true);
  const opened = w.call(id, 'open_worker', {
    name: NAME,
    message: 'Read the README.',
    ...(agent === 'codex' ? { agent } : {}),
    ...(role ? { role } : {}),
    ...(task ? { task: 'T1' } : {}),
  });
  expect(opened.ok).toBe(true);
  await answer();
  const worker = () => w.coordinators.worker(id, NAME)!;
  /** The Worker's current session. */
  const session = () => worker().sessions.at(-1)!.sessionId;
  if (agent === 'codex') w.device.emit(session(), codex.started());
  else await w.started(id, { sessionId: session() });
  await w.settle();
  const lastInput = () => w.inputs(id, session()).at(-1)!;
  let codexTurns = 0;
  /** A Codex turn starts (its inputs are the ones sent so far and not in a turn). */
  const codexTurn = () => `turn-${++codexTurns}`;
  /** A whole turn of the Worker: it takes the inputs (default: the last one sent) and replies. */
  const reply = async (
    text: string,
    turn: { inputs?: string[]; end?: 'completed' | 'error' | 'interrupted' | 'usage_limit' } = {},
  ) => {
    // The input goes to the device after the commit.
    await w.settle();
    if (agent === 'codex') w.device.emitAll(session(), codex.turn({ reply: text, turnId: codexTurn() }));
    else
      w.device.emitAll(
        session(),
        claude.turn({ inputs: turn.inputs ?? [lastInput().inputId], reply: text, end: turn.end }),
      );
    await w.settle();
  };
  await reply('Read it.');
  await answer();
  await w.tick(SETTLE);
  const thread = () => w.thread(id);
  const entry = (seq: number) => thread().find((e) => e.seq === seq)!;
  /** The input an entry went to the Worker as. */
  const sent = (seq: number) => entry(seq).inputId!;
  const records = (event: string) => thread().filter((e) => e.content.event === event);
  /** The user's words said in the Worker's session. */
  const speak = (text: string, more: SayOptions = {}) =>
    w.coordinators.say(id, text, { to: NAME, via: 'session', takenOver: !!worker().takeover, ...more });
  const take = () => w.coordinators.takeOver(id, NAME);
  const release = () => w.coordinators.handBack(id, NAME, false);
  const sayIn = (text: string, more: SayOptions = {}) => {
    if (!worker().takeover && !more.reactivate) take();
    return speak(text, more);
  };
  /** The attempts made to the Router so far: it was woken that many times. */
  const attempts = () => w.attempts(id).length;
  const turnEnds = (): EntryRow[] => thread().filter((e) => e.kind === 'worker.turn_end');
  return {
    w,
    id,
    router,
    answer,
    worker,
    session,
    lastInput,
    reply,
    codexTurn,
    thread,
    entry,
    sent,
    records,
    sayIn,
    speak,
    take,
    release,
    attempts,
    turnEnds,
  };
}

export type DirectWorld = Awaited<ReturnType<typeof directWorld>>;

/**
 * The Worker's current session as the device-side proxy reports it once the device lost it: dead, not
 * coming back, these inputs listed as not delivered (each one's delivery as given). Its recovery_failed is
 * still to come: `failure` is its payload, for `inject`.
 */
export function dies(t: DirectWorld, inputs: string[] = [], delivery: Record<string, string> = {}) {
  const sessions = t.w.host.sessions!;
  const sessionId = t.session();
  const failure = {
    at: t.w.clock.now().toISOString(),
    reason: 'start_failed' as const,
    retryable: false,
    error: { code: 'device_store_lost', message: 'the device has no record of the session' },
    inputs,
  };
  const { input } = sessions;
  changeFacts(sessions, (_, id) =>
    id === sessionId ? { dead: true, status: 'ended', working: false, recovering: false, recoveryFailed: failure } : {},
  );
  sessions.input = (id, inputId, tx) => {
    const real = input(id, inputId, tx);
    const patch = id === sessionId ? delivery[inputId] : undefined;
    return real && patch ? ({ ...real, delivery: patch } as typeof real) : real;
  };
  return { sessionId, failure };
}
