import type { Limits } from './issue-bench.ts';
import { type AskedQuestion, composeReply } from '@vibench/prompts';
import type { FakeDispatcher } from './fake-dispatcher.ts';
import { type TestServer, getItems, startSession, startTestServer } from './harness.ts';
import { emitPlan, exitPlanMode, planVersionPath } from './plans.ts';
import { REQUEST_ID, emitQuestion, livePlanQuestion } from './questions.ts';

// Server and Dispatcher restarts for restart-auto-resume.test.ts.

export const CLAUDE_SESSION_ID = '2017d63b-280b-49a1-85d9-1d572a218838';

export const assistantText = (text: string) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'text', text }] },
});

export const toolUse = (id: string, name: string, input: Record<string, unknown> = {}) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
});

/**
 * The dispatcher process is gone and a new one connects, on the same device store: the processes of the old
 * one went with it.
 */
export function restartDispatcher(
  server: TestServer,
  dispatcher: FakeDispatcher,
  prepare?: (dispatcher: FakeDispatcher) => void,
): Promise<FakeDispatcher> {
  dispatcher.terminate();
  return server.connectDispatcher({ restarted: true, ...(prepare ? { prepare } : {}) });
}

/** The dispatcher was killed: the new one resends nothing but the end it made up for the vanished process. */
export async function killDispatcher(
  server: TestServer,
  dispatcher: FakeDispatcher,
  sessionId: string,
  lostSeq: number,
  prepare?: (dispatcher: FakeDispatcher) => void,
): Promise<FakeDispatcher> {
  // The device finds the process gone as it starts and reports it itself: an ended.lost by hand would end it twice.
  void lostSeq;
  const restarted = await restartDispatcher(server, dispatcher, prepare);
  await restarted.waitForAck(sessionId, 0);
  return restarted;
}

/** claude of the session reports that it is ready again, the way it does after a resume. */
export async function reportStarted(dispatcher: FakeDispatcher, sessionId: string): Promise<void> {
  // A session on the device has its seqs from its package.
  const event = dispatcher.emit('event.session.started', { sessionId });
  await dispatcher.waitForAck(sessionId, event.seq);
}

export async function requestItem(server: TestServer, sessionId: string, requestId: string): Promise<any> {
  const items = await getItems(server, sessionId);
  return items.find((item) => item.kind === 'request' && item.requestId === requestId);
}

export interface Asked {
  server: TestServer;
  dispatcher: FakeDispatcher;
  issue: any;
  sessionId: string;
  input: ReturnType<typeof livePlanQuestion>['input'];
  /** Where answers to the question go. */
  path: string;
}

/**
 * The message answering a question claude no longer waits for (@vibench/prompts): every question of
 * input by its index, with what was submitted.
 */
export function detachedAnswerText(
  input: Asked['input'],
  submitted: { answers: { question: number; labels: string[]; custom?: string }[]; comment?: string },
): string {
  const questions: AskedQuestion[] = input.questions.map((question, index) => ({
    id: String(index),
    question: question.question,
    labels: question.options.map((option) => option.label),
    multiSelect: question.multiSelect,
  }));
  const answers = submitted.answers.map((answer) => ({ ...answer, question: String(answer.question) }));
  const given = submitted.comment === undefined ? { answers } : { answers, comment: submitted.comment };
  return composeReply({ kind: 'answers', agent: 'claude', detached: true, questions, answers: given });
}

/** What a restart test may change about the server: auto-resume, how long a stop is waited for. */
export interface RestartOptions {
  autoResume?: boolean;
  /** How long the device engine waits for a session to stop before it starts another (stop-waits-for-end). */
  stopWaitMs?: number;
  /** The time limits of the service, when the test lets them run out. */
  timers?: Limits;
}

function startServer({ stopWaitMs, timers, ...config }: RestartOptions): Promise<TestServer> {
  return startTestServer(config, undefined, {
    issueSessions: { ...(stopWaitMs === undefined ? {} : { stopWaitMs }), ...(timers && { timers }) },
  });
}

/** A plan mode session in which claude called AskUserQuestion and waits: seq 1 to 3. */
export async function askQuestion(options: RestartOptions = {}): Promise<Asked> {
  const fixture = livePlanQuestion();
  const server = await startServer(options);
  const { dispatcher, issue, sessionId } = await startSession(server, { planMode: true });
  dispatcher.emitMessage(sessionId, toolUse(fixture.toolUseId, 'AskUserQuestion', fixture.input));
  emitQuestion(dispatcher, sessionId, fixture);
  await dispatcher.waitForAck(sessionId, 3);
  const path = `/api/sessions/${sessionId}/requests/${REQUEST_ID}/answer`;
  return { server, dispatcher, issue, sessionId, input: fixture.input, path };
}

export interface Planned {
  server: TestServer;
  dispatcher: FakeDispatcher;
  issue: any;
  sessionId: string;
  /** The first version of the issue's plan: /api/issues/:issueId/items/:itemId/versions/1 */
  path: string;
}

/** A plan mode session in which claude asks to leave plan mode with the real plan: seq 1 to 3. */
export async function planWaiting(options: RestartOptions = {}): Promise<Planned> {
  const server = await startServer(options);
  const { dispatcher, issue, sessionId } = await startSession(server, { planMode: true });
  dispatcher.emitMessage(sessionId, toolUse(exitPlanMode().toolUseId, 'ExitPlanMode'));
  emitPlan(dispatcher, sessionId);
  await dispatcher.waitForAck(sessionId, 3);
  return { server, dispatcher, issue, sessionId, path: await planVersionPath(server, issue.id) };
}
