import { configureAdvisor } from './support/advisor.ts';
import { expect, it } from '@vibench/test-kit';
import { claude, type NativeEvent } from '@vibench/sessions/testing';
import type { AgentCatalog } from '../src/host.ts';
import { updateCoordinator } from '../src/store.ts';
import type { AgentChoice } from '../src/types.ts';
import { type Seam, seam, type WorldOptions } from './support/world.ts';

// A Coordinator and its Workers on Pi: opened as asked for, and their use of the context, as Pi's own messages
// report it, is what moves them to a new session (kb/plans/2026-12-25-pi-support/coordinator.md「测试与验证」).

const catalog: AgentCatalog = {
  claude: { 'claude-opus-5-6': ['high'] },
  codex: false,
  agy: false,
  pi: { 'anthropic/claude-opus-5-6': ['off', 'high'], 'openai/gpt-6.2-sol': ['medium'] },
};
const onPi: AgentChoice = { agent: 'pi', model: 'anthropic/claude-opus-5-6', effort: 'high' };
/** The time after which a session with its turn over is free. */
const SETTLE = 4_000;

const message = (body: Record<string, unknown>, more: Record<string, unknown> = {}): NativeEvent => ({
  name: 'session.message',
  payload: { message: body, ...more },
});
const started: NativeEvent = {
  name: 'session.started',
  payload: { agentSessionId: 'pi-session', cwd: '/tmp/work', model: onPi.model!, effort: 'high' },
};
/** A turn as Pi's fixtures have it: one answer, and how much of the context there is in use after it. */
function turnOf(inputId: string, reply: string, used: number): NativeEvent[] {
  const answer = {
    role: 'assistant',
    content: [{ type: 'text', text: reply }],
    provider: 'anthropic',
    model: 'claude-opus-5-6',
    stopReason: 'stop',
    usage: { input: 10, output: 20, cacheRead: used - 30, cacheWrite: 0, totalTokens: used },
  };
  return [
    message({ type: 'vibench/turnStarted', turnId: `turn-${inputId}` }),
    message({ type: 'message_end', message: answer }, { contextWindow: 1_000_000 }),
    message({ type: 'vibench/turnEnded', turnId: `turn-${inputId}`, inputIds: [inputId], outcome: 'completed' }),
  ];
}
async function takeTurn(w: Seam, id: string, sessionId: string, reply: string, used: number) {
  await w.settle();
  w.device.emitAll(sessionId, turnOf(w.inputs(id, sessionId).at(-1)!.inputId, reply, used));
  await w.settle();
}

async function world(options: WorldOptions = {}) {
  const w = await seam({ agentCatalog: () => catalog, ...options });
  const id = w.create({ defaults: { router: { ...onPi, agent: 'claude' }, default: { ...onPi, effort: null } } });
  // Whether a new one may run on Pi is router-agents.ts's; one that does is what is asked here.
  const { defaults } = w.coordinator(id);
  w.db.transaction((tx) => updateCoordinator(tx, id, { defaults: { ...defaults, router: onPi } }));
  w.say(id, 'hello');
  await w.settle();
  const router = w.current(id);
  w.device.emit(router, started);
  await w.settle();
  return { w, id, router };
}

it.each([
  ['at the limit stays in its session', 300_000, false],
  ['over the limit goes on in a new one', 300_001, true],
])('a Coordinator on Pi %s', async (_, used, switched) => {
  const { w, id, router } = await world();
  expect(w.runner.of('start', router)[0]!.payload).toMatchObject({ agent: 'pi', model: onPi.model, effort: 'high' });
  await takeTurn(w, id, router, 'hi', used);
  await w.tick(SETTLE);
  w.say(id, 'next please');
  await w.settle();
  expect(w.current(id) !== router).toBe(switched);
  if (switched) w.device.emit(w.current(id), started);
  await w.settle();
  const [input] = w.inputs(id, w.current(id)).slice(-1);
  expect(input!.text).toContain('next please');
  expect(input!.text.startsWith('This is a new session of the Router.')).toBe(switched);
  expect(w.runner.of('start', w.current(id))[0]!.payload).toMatchObject({ agent: 'pi', model: onPi.model });
});

it.each([
  ['at the limit stays in its session', 400_000, [null]],
  ['over the limit goes on in a new one', 400_001, ['tokens', null]],
])('a Worker on Pi that reads the whole Thread %s', async (_, used, ended) => {
  const { w, id, router } = await world();
  configureAdvisor(w, id);
  const opened = w.call(id, 'open_worker', {
    name: 'reader',
    role: 'advisor',
    model: 'pi/opus:high',
    message: 'Read it.',
  });
  expect(opened).toMatchObject({
    ok: true,
    text: expect.stringContaining('Pi follows the read-only request through instructions only'),
  });
  await w.settle();
  const reader = () => w.coordinators.worker(id, 'reader')!;
  const first = reader().sessions[0]!.sessionId;
  expect(w.runner.of('start', first)[0]!.payload).toMatchObject({ agent: 'pi', model: onPi.model, effort: 'high' });
  w.device.emit(first, started);
  await takeTurn(w, id, first, 'Read.', used);
  await takeTurn(w, id, router, 'Thanks.', 20_000);
  await w.tick(SETTLE);
  expect(w.call(id, 'message_worker', { name: 'reader', message: 'And this?' }).ok).toBe(true);
  await w.settle();
  expect(reader().sessions.map((session) => session.endedReason)).toEqual(ended);
  const now = reader().sessions.at(-1)!.sessionId;
  if (now !== first) w.device.emit(now, started);
  await w.settle();
  expect(w.inputs(id, now).at(-1)!.text).toContain('And this?');
  expect(w.runner.of('start', now)[0]!.payload).toMatchObject({ agent: 'pi', model: onPi.model, effort: 'high' });
});

it.each([
  ['Pi has the message in its session: the Worker goes on, nothing is sent again', true, []],
  ['Pi went before it had it: the Router is told to look and send it again', false, [true]],
])('the device stops in a turn of a Worker, %s', async (_, recorded, resend) => {
  const { w, id } = await world();
  expect(w.call(id, 'open_worker', { name: 'alpha', message: 'Do the four steps.' }).ok).toBe(true);
  await w.settle();
  const alpha = w.coordinators.worker(id, 'alpha')!.sessions[0]!.sessionId;
  w.device.emit(alpha, started);
  await w.settle();
  const { inputId } = w.inputs(id, alpha)[0]!;
  w.device.emit(alpha, message({ type: 'vibench/turnStarted', turnId: 't' }));
  if (recorded) w.device.emit(alpha, message({ type: 'vibench/inputsRecorded', turnId: 't', inputIds: [inputId] }));
  await w.settle();
  w.device.emit(alpha, claude.ended('shutdown'));
  await w.settle();
  const told = w.thread(id).flatMap(({ kind, content }) => {
    const { event, resendHanded } = content as { event?: string; resendHanded?: boolean };
    return kind === 'system.event' && event === 'ended' ? [resendHanded] : [];
  });
  expect(told).toEqual(resend);
});

it('opens what was asked for: Pi by its name, Claude Code for a name without it', async () => {
  const { w, id } = await world();
  const open = (name: string, args: Record<string, unknown>) =>
    w.call(id, 'open_worker', { name, message: 'go', ...args });
  const choice = (name: string) => {
    const { agent, model, effort } = w.coordinators.worker(id, name)!;
    return [agent, model, effort];
  };
  expect(open('sol', { model: 'pi/sol:medium' }).ok).toBe(true);
  expect(choice('sol')).toEqual(['pi', 'openai/gpt-6.2-sol', 'medium']);
  expect(open('role', {}).ok).toBe(true);
  expect(choice('role')).toEqual(['pi', onPi.model, null]);
  expect(open('opus', { model: 'opus' })).toMatchObject({
    ok: false,
    reason: expect.stringContaining('pass model pi/opus'),
  });
  expect(open('opus', { agent: 'claude', model: 'claude-opus-5-6' }).ok).toBe(true);
  expect(choice('opus')[0]).toBe('claude');
});
