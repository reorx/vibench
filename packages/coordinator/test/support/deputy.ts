import { and, asc, eq } from 'drizzle-orm';
import { expect } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import type { LocalCommandPayload } from '@vibench/sessions';
import type { ToolResult } from '../../src/index.ts';
import type { AgentCatalog } from '../../src/host.ts';
import { crdNotices, crdWorkers, crdWorkerSessions } from '../../src/schema.ts';
import { ScriptedRouter } from './scripted-router.ts';
import { seam, type WorldOptions } from './world.ts';

// A Coordinator with autopilot on (kb/plans/2026-12-24-autopilot/deputy.md): the Router is scripted, the deputy's
// sessions are real (the sessions package on the fake runner) and the test plays the deputy. The other clocks are far
// away unless told.

export const MIN = 60_000;
const FAR = 100_000 * MIN;
/** The sessions package's settle: a session is free this long after its turn ends. */
export const SETTLE = 3_000;

export const CATALOG: AgentCatalog = { claude: { 'claude-opus-5-6': ['medium', 'high'] }, codex: false, agy: false };

export const question = (n: number) => ({
  question: `Question ${n}?`,
  impact: `Part ${n} waits.`,
  options: [{ name: 'a', description: 'First route' }, { name: 'b' }],
  recommend: 'a',
});

export interface Judged {
  id: string;
  why?: string;
  touches?: 'easy' | 'dev' | 'live' | 'yours';
  missing?: string;
  sure?: number;
}

export interface DeputyOptions extends WorldOptions {
  /** Not turned on yet. */
  off?: boolean;
}

export async function deputyWorld({ off, ...options }: DeputyOptions = {}) {
  const router = new ScriptedRouter();
  const catalog = { now: CATALOG };
  const w = await seam(
    {
      clockEveryMs: 0,
      idleRemindMs: FAR,
      quietMs: FAR,
      stallSilentMs: FAR,
      stallTurnMs: FAR,
      questionRemindMs: FAR,
      taskCheckMs: FAR,
      agentCatalog: () => catalog.now,
      ...options,
    },
    router,
  );
  const id = w.create();
  const other = w.create();
  w.say(id, 'Start');
  await w.settle();
  /** The Router answers every attempt not played yet; what the attempts were given. */
  const answer = async () => {
    const texts = router.unplayed().map((sent) => {
      router.play({}, sent);
      return sent.text;
    });
    await w.settle();
    return texts;
  };
  await answer();
  const set = (change: Parameters<typeof w.coordinators.setAutopilot>[1]) => w.coordinators.setAutopilot(id, change);
  const rows = () =>
    w.db
      .select()
      .from(crdWorkers)
      .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.role, 'deputy')))
      .orderBy(asc(crdWorkers.createdAt), asc(crdWorkers.name))
      .all();
  const deputy = () => rows().at(-1);
  const sessions = () =>
    w.db
      .select()
      .from(crdWorkerSessions)
      .where(and(eq(crdWorkerSessions.coordinatorId, id), eq(crdWorkerSessions.name, deputy()?.name ?? '')))
      .orderBy(asc(crdWorkerSessions.n))
      .all();
  const session = () => sessions().at(-1)!.sessionId;
  const call = (tool: string, args: unknown): ToolResult => w.call(id, tool, args);
  const did = (tool: string, args: unknown): string => {
    const result = call(tool, args);
    if (!result.ok) throw new Error(`${tool}: ${result.reason}`);
    return result.text;
  };
  /** ask_user with these many Questions; what it returned. */
  const ask = async (count = 1) => {
    const first = w.coordinators.questions(id).length + 1;
    const text = did('ask_user', { questions: Array.from({ length: count }, (_, i) => question(first + i)) });
    await w.settle();
    return text;
  };
  /** The deputy's session is up, so what waited for that is sent. */
  const up = async () => {
    const sessionId = session();
    if (w.sessions.get(sessionId)!.status === 'starting') await w.started(id, { sessionId });
    await w.settle();
    return sessionId;
  };
  /** It is in the turn of the last thing it was sent. */
  const begin = async () => {
    const sessionId = await up();
    w.device.emitAll(sessionId, claude.taken(w.inputs(id, sessionId).at(-1)!.inputId));
    await w.settle();
  };
  const judge = (judged: Judged[], sessionId = session()) =>
    w.coordinators.callTool({ coordinatorId: id, sessionId }, 'answer_questions', {
      answers: judged.map(({ id: n, why = `Because of ${n}.`, touches = 'easy', sure = 90, missing }) => ({
        id: n,
        why,
        touches,
        missing,
        sure,
      })),
    });
  /** The turn of what it was sent last ends, and the session is free. */
  const finish = async (reply = '', end: 'completed' | 'error' | 'interrupted' = 'completed') => {
    await w.turn(id, { sessionId: session(), reply, end });
    await w.tick(SETTLE);
  };
  /** The whole of one look: started, judged, over. */
  const look = async (judged: Judged[]) => {
    await begin();
    const result = judge(judged);
    await finish();
    return result;
  };
  const inputs = () => w.inputs(id, session()).map(({ text }) => text);
  const start = (sessionId = session()) =>
    w.runner.of('start', sessionId).at(-1)!.payload as LocalCommandPayload<'session.start'>;
  const questions = () => w.coordinators.questions(id);
  const states = () =>
    questions().map(({ status, answeredBy, deputy: made }) => [status, answeredBy, made && made.state]);
  const records = (event: string) => w.thread(id).filter((e) => e.content.event === event);
  const notices = () =>
    w.db.select().from(crdNotices).where(eq(crdNotices.coordinatorId, id)).orderBy(asc(crdNotices.id)).all();
  const questionNotices = () => notices().filter(({ event }) => event === 'question');
  /** Of the notices of Questions: the first Question and how many. */
  const told = () =>
    questionNotices().map(({ payload }) => [
      (payload as { question: string }).question,
      (payload as { count: number }).count,
    ]);
  const speak = (text: string, more: object = {}) =>
    w.coordinators.say(id, text, { to: deputy()!.name, via: 'session', takenOver: false, ...more });
  /** The package's warnings and errors. */
  const logged = () => w.logs.filter(({ level }) => level !== 'info').map(({ message }) => message);
  if (!off) set({ level: 'low' });
  await w.settle();
  if (!off) await answer();
  const only = () => {
    expect(rows()).toHaveLength(1);
    return deputy()!;
  };
  return {
    ...{ w, id, other, router, catalog, set, answer, call, did, ask, up, begin, judge, finish, look, speak },
    ...{
      rows,
      deputy,
      only,
      sessions,
      session,
      inputs,
      start,
      questions,
      states,
      records,
      notices,
      questionNotices,
      told,
      logged,
    },
  };
}

export type DeputyWorld = Awaited<ReturnType<typeof deputyWorld>>;
