import { effectivePreference } from '../src/preference/effective.ts';
import { asc, eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { crdDecisions, crdNotices } from '../src/schema.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { type Scripted, type Seam, scripted, seam, threadShape } from './support/world.ts';

// kb/plans/coordinator/coordinator-loop.md「测试与验证」: the same story on both environments must leave
// the same Thread, Status and Decisions. That is the proof that K18's two runs of the Router can be
// swapped: the control layer cannot tell the harness from the scripted Router.

const STATUS = { goal: 'a shop', summary: 'nothing yet', next: 'the cart', title: 'Shop' };
const DECISION = { chose: 'Stripe', why: 'they use it', links: ['E:1'] };

function outcome(w: Seam | Scripted, id: string) {
  const coordinator = w.coordinator(id);
  return {
    thread: threadShape(w.thread(id)),
    status: {
      title: coordinator.title,
      titleSetBy: coordinator.titleSetBy,
      goal: coordinator.goal,
      summary: coordinator.summary,
      next: coordinator.next,
    },
    router: { state: coordinator.routerState, reason: coordinator.routerReason },
    decisions: w.db
      .select()
      .from(crdDecisions)
      .where(eq(crdDecisions.coordinatorId, id))
      .orderBy(asc(crdDecisions.n))
      .all()
      .map(({ chose, why, by, links, createdEntry }) => ({ chose, why, by, links, createdEntry })),
    attempts: w.attempts(id).map(({ batch, n, via, outcome, sawTurnEnd, routerSession }) => ({
      batch,
      n,
      via,
      outcome,
      sawTurnEnd,
      routerSession,
    })),
    batches: w.batches(id).map(({ n, state, autoRetries }) => ({ n, state, autoRetries })),
    routerSessions: w.routerSessions(id).map(({ n, endedAt }) => ({ n, ended: endedAt !== null })),
    notices: w.db
      .select()
      .from(crdNotices)
      .where(eq(crdNotices.coordinatorId, id))
      .orderBy(asc(crdNotices.id))
      .all()
      .map(({ event, ref, occurrence, payload }) => ({ event, ref, occurrence, payload })),
  };
}

describe('one story, both runs of the Router', () => {
  it('uses the same per-session threshold on both runs without changing another Coordinator', async () => {
    const harness = await seam({ contextLimit: 130000 });
    const script = await scripted({ contextLimit: 130000 });
    for (const w of [harness, script]) {
      for (const custom of [true, false]) {
        const preference = effectivePreference([], {
          catalog: { claude: { sonnet: [] }, codex: false },
          builtin: 'coordinator: {models: [sonnet], context_limit: ' + (custom ? 160000 : 150000) + '}',
          appliedAt: 'today',
        });
        const id = w.create({ preference });
        expect(w.coordinators.routerContextLimit(w.coordinator(id), null).tokens).toBe(custom ? 160000 : 150000);
        w.say(id, 'hello');
        await w.settle();
        const sessionId = w.routerSessions(id)[0]!.sessionId;
        if (w === harness) {
          await harness.started(id);
          await harness.turn(id, { reply: 'ok' });
          const usage = { usedTokens: 140_000, windowTokens: 1_000_000, at: new Date(w.clock.at).toISOString() };
          harness.client
            .prepare('UPDATE as_sessions SET context_usage = ? WHERE id = ?')
            .run(JSON.stringify(usage), sessionId);
        } else {
          script.router.play({ end: { replied: 'ok' } }, script.router.sent.at(-1)!);
          script.router.usedTokens.set(sessionId, 140_000);
        }
        await w.settle();
        await w.tick(4_000);
        if (custom)
          w.coordinators.setRouterSwitchThreshold(id, {
            sessionId,
            expectedOverrideTokens: null,
            windowTokens: 1_000_000,
            tokens: 120_000,
          });
        w.say(id, 'next');
        await w.settle();
        expect(w.attempts(id)[1]!.via).toBe(custom ? 'replace' : 'deliver');
      }
    }
  });

  it('say, two calls, a reply: the same Thread, Status and Decisions', async () => {
    const harness = await seam();
    const a = harness.create();
    harness.say(a, 'hello');
    await harness.settle();
    await harness.started(a);
    expect(harness.call(a, 'write_status', STATUS)).toMatchObject({ ok: true });
    expect(harness.call(a, 'record_decision', DECISION)).toMatchObject({ ok: true });
    await harness.turn(a, { reply: 'set up' });

    const script = await scripted();
    const b = script.create();
    script.say(b, 'hello');
    await script.settle();
    script.router.play({
      calls: [
        { tool: 'write_status', args: STATUS },
        { tool: 'record_decision', args: DECISION },
      ],
      end: { replied: 'set up' },
    });
    await script.settle();

    expect(outcome(script, b)).toEqual(outcome(harness, a));
    expect(outcome(harness, a).thread).toHaveLength(4);
    expect(outcome(harness, a).router.state).toBe('idle');
  });

  it('a batch failing three times (10a): the same session, a new one, given up with one notice, on both', async () => {
    const harness = await seam();
    const a = harness.create();
    harness.say(a, 'hello');
    await harness.settle();
    await harness.started(a);
    await harness.turn(a, { end: 'error', errorText: 'API Error: 500' });
    await harness.tick(1_000);
    await harness.turn(a, { end: 'error', errorText: 'API Error: 500' });
    await harness.tick(1_000);
    await harness.started(a);
    await harness.turn(a, { end: 'error', errorText: 'API Error: 500' });
    await harness.tick(1_000);

    const script = await scripted();
    const b = script.create();
    script.say(b, 'hello');
    await script.settle();
    for (let i = 0; i < 3; i++) {
      script.router.play({ end: { failed: 'turn_error', sawTurnEnd: true, error: 'API Error: 500' } });
      await script.settle();
      await script.tick(1_000);
    }

    expect(outcome(script, b)).toEqual(outcome(harness, a));
    expect(outcome(harness, a).router).toMatchObject({ state: 'stopped', reason: { code: 'turn_error', final: true } });
    expect(outcome(harness, a).attempts.map((attempt) => attempt.via)).toEqual(['deliver', 'deliver', 'replace']);
    expect(outcome(harness, a).notices).toHaveLength(1);
  });

  it('a turn over its time (10a): stopped and retried in a new session at once, on both', async () => {
    const harness = await seam();
    const a = harness.create();
    harness.say(a, 'hello');
    await harness.settle();
    await harness.started(a);
    await harness.tick(31 * 60_000);

    const script = await scripted();
    const b = script.create();
    script.say(b, 'hello');
    await script.settle();
    await script.tick(31 * 60_000);

    expect(outcome(script, b)).toEqual(outcome(harness, a));
    expect(outcome(harness, a).attempts).toMatchObject([{ outcome: 'failed' }, { via: 'replace', outcome: null }]);
  });

  // Every check of the clocks in one story: the tests of each (flag-check, task-check, file-check, wait and
  // quota-alert) run on the scripted Router only, because of this one.
  it('a day of checks (a waiting Worker, Tasks, a Flag, a file, the quota): the same records and batches, on both', async () => {
    const harness = await dayOfChecks('harness');
    const script = await dayOfChecks('scripted');
    expect(script).toEqual(harness);

    const events = harness.thread.map((entry) => (entry as { content: { event?: string } }).content.event);
    for (const event of ['worker_wait_check', 'task_check', 'flag_check', 'file_check', 'quota_alert', 'quota_recovered'])
      expect(events.filter((e) => e === event).length, event).toBeGreaterThan(0);
    expect(harness.batches.length).toBeGreaterThan(5);
    expect(harness.router.state).toBe('idle');
  });
});

/** From 10 to 22 o'clock, the Router slow: it answers every half hour. What it was given is in it, word for word. */
async function dayOfChecks(kind: 'harness' | 'scripted') {
  const router = kind === 'scripted' ? new ScriptedRouter() : undefined;
  const far = 100_000 * 60_000;
  const device = new FakeDeviceFiles();
  const w = await seam(
    {
      ...{ clockEveryMs: 0, idleRemindMs: far, conversationIdleMs: far, stallSilentMs: far, stallTurnMs: far },
      ...{ deviceFiles: device, files: new FakeFiles(), deviceHome: '/home' },
    },
    router,
  );
  let left = 50;
  w.host.agentQuota = () => [
    {
      ...{ agent: 'claude', window: 'seven_day', usedPercent: 100 - left, exhausted: false },
      resetsAt: '2026-12-03T10:00:00.000Z',
    },
  ];
  const preference = {
    ...effectivePreference([], {
      catalog: { claude: { sonnet: [] } },
      builtin: 'router: {models: [sonnet]}',
      appliedAt: '',
    }),
    quotaAlerts: [{ agent: 'claude' as const, below: 5, instructions: 'Save it.' }],
  };
  const id = w.create({ preference });
  const answer = async () => {
    while (w.attempts(id).some((attempt) => attempt.endedAt === null)) {
      if (router) router.play({ end: { replied: 'read' } });
      else await w.turn(id, { reply: 'read' });
      await w.settle();
    }
  };
  const call = (tool: string, args: unknown) => expect(w.call(id, tool, args)).toMatchObject({ ok: true });

  w.say(id, 'Start');
  await w.settle();
  if (!router) await w.started(id);
  await answer();
  call('create_task', { title: 'Build', content: 'Build it.' });
  call('create_task', { title: 'Later', content: 'Not begun.' });
  call('open_flag', { title: 'Slow builds', impact: 'Later', blocking: false, links: ['T1'] });
  call('open_worker', { name: 'builder', message: 'Build it.', task: 'T1' });
  await w.settle();
  const sessionId = w.coordinators.worker(id, 'builder')!.sessions[0]!.sessionId;
  await w.started(id, { sessionId });
  device.write('/work/app/shots.md', '# Shots');
  const file = { kind: 'other', path: 'shots.md', title: 'Shots', for_user: 'The words on the button' };
  expect(await w.coordinators.callToolAsync({ coordinatorId: id, sessionId }, 'submit_artifact', file)).toMatchObject({
    ok: true,
  });
  /** The Worker's turn on what it was sent last, over with its background task still running. */
  let replied = 0;
  const reply = async () => {
    const inputs = w.inputs(id, sessionId);
    if (inputs.length === replied) return;
    replied = inputs.length;
    w.device.emitAll(sessionId, claude.turn({ inputs: [inputs.at(-1)!.inputId], reply: `Waiting, ${replied}.` }));
    await w.settle();
  };
  const running = { task_id: 'ci', description: 'Wait for ci', start_time: w.clock.at };
  w.device.emit(sessionId, {
    name: 'session.message',
    payload: { message: { type: 'system', subtype: 'background_tasks_changed', tasks: [running] } },
  });
  await reply();
  await answer();

  for (let round = 1; round <= 12 * 6; round++) {
    if (round === 6) left = 4;
    if (round === 40) left = 60;
    if (round === 27) w.say(id, 'Are you there?');
    await w.tick(10 * 60_000);
    await reply();
    if (round % 3 === 0) await answer();
  }
  // The Router's own session takes an id on the harness only.
  const same = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(/\bas_\d+/g, 'as_n')) as T;
  return same({ ...outcome(w, id), given: w.batches(id).map(({ text }) => text) });
}
