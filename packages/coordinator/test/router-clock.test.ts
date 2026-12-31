import { asc, eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import usageLimitHit from '../../../apps/server/test/fixtures/usage-limit-hit.json';
import { effectivePreference } from '../src/preference/effective.ts';
import { applyPreference } from '../src/preference/runtime.ts';
import { routerNeedsUser } from '../src/attention.ts';
import { crdNotices } from '../src/schema.ts';
import { recordNotice, updateCoordinator } from '../src/store.ts';
import type { SystemEventContent } from '../src/types.ts';
import { type Scripted, type Seam, scripted, seam, type WorldOptions } from './support/world.ts';

// S5 of kb/plans/coordinator/clocks-and-recovery.md (10a): the Router's automatic handling. A stopped
// Router is retried by tick, twice per batch between a person's actions (the table, then a new session),
// then given up with one notice; a turn that does not end in time is a failure; a usage limit's time
// continues the batch. Its cases 5, 6, 7 and the retry and usage-limit halves of 8.

const MINUTE = 60_000;

async function processing(options: WorldOptions = {}) {
  const w = await seam(options);
  const id = w.create();
  w.say(id, 'hello');
  await w.settle();
  await w.started(id);
  return { w, id, sessionId: w.current(id) };
}

const notices = (w: Seam | Scripted, id: string) =>
  w.db.select().from(crdNotices).where(eq(crdNotices.coordinatorId, id)).orderBy(asc(crdNotices.id)).all();

const records = (w: Seam | Scripted, id: string, event: SystemEventContent['event'] | 'session_switched') =>
  w.thread(id).filter((entry) => entry.kind === 'system.event' && (entry.content as { event: string }).event === event);

const retries = (w: Seam | Scripted, id: string) => w.batches(id).map((batch) => batch.autoRetries);

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('a stopped Router retried by itself (10a case 5)', () => {
  it('the same session, then a new one, then stopped for a person: the old session stopped, one notice', async () => {
    const { w, id, sessionId } = await processing();
    await w.turn(id, { end: 'error' });
    // The failure's own look retries nothing: tick does.
    expect(w.coordinator(id)).toMatchObject({ routerState: 'stopped', routerReason: { code: 'turn_error' } });
    expect(w.attempts(id)).toHaveLength(1);
    await w.tick(1_000);
    expect(w.attempts(id)[1]).toMatchObject({ via: 'deliver', routerSession: 1, outcome: null });
    expect(retries(w, id)).toEqual([1]);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null });
    expect(w.inputs(id, sessionId)).toHaveLength(2);

    await w.turn(id, { end: 'error' });
    await w.tick(1_000);
    // The second: a new session whatever the table says (the turn's end was seen, the session usable).
    expect(w.attempts(id)[2]).toMatchObject({ via: 'replace', routerSession: 2, outcome: null });
    expect(retries(w, id)).toEqual([2]);
    await w.started(id);
    const second = w.current(id);

    await w.turn(id, { end: 'error' });
    // In the failure's own transaction, without a tick: given up, the session retired, the notice.
    expect(w.coordinator(id)).toMatchObject({
      routerState: 'stopped',
      routerReason: { code: 'turn_error', final: true },
    });
    const stop = records(w, id, 'router_stopped').at(-1)!;
    expect(stop.content).toMatchObject({ reason: { code: 'turn_error', final: true }, batch: 1, attempt: 3 });
    expect(records(w, id, 'router_stopped').map((entry) => entry.content)).toMatchObject([
      { batch: 1, attempt: 1 },
      { batch: 1, attempt: 2 },
      { batch: 1, attempt: 3 },
    ]);
    expect(w.routerSessions(id).map((session) => session.endedAt !== null)).toEqual([true, true]);
    expect(w.runner.of('stop', second)).toHaveLength(1);
    expect(notices(w, id)).toEqual([
      expect.objectContaining({ event: 'router_stopped', ref: `E:${stop.seq}`, occurrence: 1 }),
    ]);
    expect(routerNeedsUser(w.db, id)).toBe(true);

    await w.tick(MINUTE);
    await w.tick(60 * MINUTE);
    expect(w.attempts(id)).toHaveLength(3);
    expect(notices(w, id)).toHaveLength(1);

    // A person's retry: the mark gone, two more automatic chances; no current session, so a new one.
    w.retry(id);
    await w.settle();
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null });
    expect(routerNeedsUser(w.db, id)).toBe(false);
    expect(retries(w, id)).toEqual([0]);
    expect(w.attempts(id)[3]).toMatchObject({ via: 'replace', routerSession: 3 });
    await w.started(id);
    await w.turn(id, { end: 'error' });
    await w.tick(1_000);
    expect(w.attempts(id)[4]).toMatchObject({ via: 'deliver', routerSession: 3 });
    await w.turn(id, { end: 'error' });
    await w.tick(1_000);
    expect(w.attempts(id)[5]).toMatchObject({ via: 'replace', routerSession: 4 });
    await w.started(id);
    await w.turn(id, { end: 'error' });
    expect(w.coordinator(id).routerReason).toMatchObject({ final: true });
    expect(w.attempts(id)).toHaveLength(6);
    expect(notices(w, id)).toHaveLength(2);

    // Ended: nobody is asked to act on it.
    w.coordinators.end(id);
    expect(routerNeedsUser(w.db, id)).toBe(false);
  });

  it('a session that did not start (KI-151): the first retry by itself takes a new session', async () => {
    const w = await seam();
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    await w.started(id, { mcp: 'failed' });
    expect(w.coordinator(id).routerState).toBe('stopped');
    await w.tick(1_000);
    expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
    expect(w.coordinator(id).routerState).toBe('processing');
  });

  it('a batch done: the next batch counts from zero', async () => {
    const { w, id } = await processing();
    await w.turn(id, { end: 'error' });
    await w.tick(1_000);
    await w.turn(id, { reply: 'done' });
    expect(w.coordinator(id).routerState).toBe('idle');
    expect(retries(w, id)).toEqual([1]);
    w.say(id, 'again');
    await w.settle();
    expect(retries(w, id)).toEqual([1, 0]);
  });

  it('stopped before the server restarted: the new one retries at its first tick, once', async () => {
    const w = await scripted();
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    w.router.play({ end: { failed: 'session_lost' } });
    w.coordinators.close();
    w.reopen().recover();
    await w.settle();
    expect(w.attempts(id)).toHaveLength(1);
    await w.tick(1_000);
    expect(w.attempts(id)).toHaveLength(2);
    expect(w.router.unplayed()).toEqual([expect.objectContaining({ batch: 1, n: 2, via: 'replace' })]);
    await w.tick(1_000);
    expect(w.attempts(id)).toHaveLength(2);
  });
});

describe('not known whether the input arrived (10a case 5)', () => {
  const uncertain = async () => {
    const w = await seam();
    w.runner.next('send', { ok: false, error: { code: 'command_timeout', message: 'no answer' } });
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    await w.started(id);
    expect(w.coordinator(id).routerReason).toMatchObject({ code: 'uncertain' });
    return { w, id };
  };

  it('its reply comes within the grace: taken, no retry', async () => {
    const { w, id } = await uncertain();
    await w.tick(30_000);
    expect(w.attempts(id)).toHaveLength(1);
    await w.turn(id, { reply: 'it did arrive' });
    expect(w.coordinator(id).routerState).toBe('idle');
    await w.tick(MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    expect(w.routerSessions(id)).toHaveLength(1);
  });

  it('no reply within the grace: a new session', async () => {
    const { w, id } = await uncertain();
    await w.tick(59_000);
    expect(w.attempts(id)).toHaveLength(1);
    await w.tick(2_000);
    expect(w.attempts(id)).toEqual([
      expect.objectContaining({ n: 1, outcome: 'uncertain', endedAt: expect.any(String) }),
      expect.objectContaining({ n: 2, via: 'replace', routerSession: 2, endedAt: null }),
    ]);
    expect(retries(w, id)).toEqual([1]);
  });

  it('uncertain with both retries used: given up by tick after the grace, the notice on its record', async () => {
    const w = await scripted();
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    for (let i = 0; i < 2; i++) {
      w.router.play({ end: { failed: 'turn_error', sawTurnEnd: true } });
      await w.settle();
      await w.tick(1_000);
    }
    expect(retries(w, id)).toEqual([2]);
    w.router.play({ end: { uncertain: true } });
    await w.settle();
    await w.tick(59_000);
    expect(w.coordinator(id).routerReason).not.toHaveProperty('final');
    expect(notices(w, id)).toEqual([]);
    await w.tick(2_000);
    const stop = records(w, id, 'router_stopped').at(-1)!;
    expect(w.coordinator(id)).toMatchObject({
      routerState: 'stopped',
      routerReason: { code: 'uncertain', final: true, entry: stop.seq },
    });
    expect(w.routerSessions(id).every((session) => session.endedAt !== null)).toBe(true);
    expect(notices(w, id)).toEqual([expect.objectContaining({ ref: `E:${stop.seq}` })]);
    await w.tick(MINUTE);
    expect(w.attempts(id)).toHaveLength(3);
  });
});

describe('a person and reopen give the batch its two chances again', () => {
  it('reopen resends the batch it ended in, counting from zero', async () => {
    const w = await scripted();
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    for (let i = 0; i < 2; i++) {
      w.router.play({ end: { failed: 'turn_error', sawTurnEnd: true } });
      await w.settle();
      await w.tick(1_000);
    }
    expect(retries(w, id)).toEqual([2]);
    w.coordinators.end(id);
    w.coordinators.reopen(id);
    await w.settle();
    expect(w.attempts(id)).toHaveLength(4);
    expect(retries(w, id)).toEqual([0]);
    w.router.play({ end: { failed: 'turn_error', sawTurnEnd: true } }, w.router.unplayed().at(-1));
    await w.settle();
    expect(w.coordinator(id).routerReason).not.toHaveProperty('final');
    await w.tick(1_000);
    expect(w.attempts(id)).toHaveLength(5);
  });

  it('given up before the end: reopen leaves it for a person', async () => {
    const w = await scripted();
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    for (let i = 0; i < 3; i++) {
      w.router.play({ end: { failed: 'turn_error', sawTurnEnd: true } });
      await w.settle();
      await w.tick(1_000);
    }
    expect(w.coordinator(id).routerReason).toMatchObject({ final: true });
    w.coordinators.end(id);
    w.coordinators.reopen(id);
    await w.settle();
    await w.tick(MINUTE);
    expect(w.attempts(id)).toHaveLength(3);
    expect(w.coordinator(id).routerReason).toMatchObject({ final: true });
    expect(routerNeedsUser(w.db, id)).toBe(true);
  });
});

describe('a turn that does not end in time (10a case 6)', () => {
  it('over the limit from the hand-over: stopped and retried in a new session at once; the old one counts for nothing', async () => {
    const { w, id, sessionId } = await processing();
    await w.tick(30 * MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    await w.tick(1_000);
    expect(w.attempts(id)).toEqual([
      expect.objectContaining({ n: 1, outcome: 'failed', reason: 'turn_timeout', sawTurnEnd: false }),
      expect.objectContaining({ n: 2, via: 'replace', routerSession: 2, outcome: null }),
    ]);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null });
    expect(retries(w, id)).toEqual([1]);
    expect(records(w, id, 'router_stopped').map((entry) => entry.content)).toEqual([
      { event: 'router_stopped', reason: { code: 'turn_timeout' }, batch: 1, attempt: 1 },
    ]);
    expect(w.runner.of('stop', sessionId)).toHaveLength(1);
    const before = w.thread(id).length;
    expect(w.call(id, 'record_decision', { chose: 'late', why: 'stale' }, sessionId)).toMatchObject({ ok: false });
    expect(w.thread(id)).toHaveLength(before);
    // Its turn's end, after the stop: nothing of it is taken (R12, a result late after the timeout).
    await w.turn(id, { sessionId, reply: 'too late' });
    expect(w.thread(id)).toHaveLength(before);
    expect(w.attempts(id)).toHaveLength(2);
    expect(w.coordinator(id).routerState).toBe('processing');
    expect(notices(w, id)).toEqual([]);
  });

  it('no retry left: given up in the same transaction, the notice on the timeout record', async () => {
    const { w, id } = await processing();
    await w.turn(id, { end: 'error' });
    await w.tick(1_000);
    await w.turn(id, { end: 'error' });
    await w.tick(1_000);
    await w.started(id);
    await w.tick(31 * MINUTE);
    const stop = records(w, id, 'router_stopped').at(-1)!;
    expect(stop.content).toMatchObject({ reason: { code: 'turn_timeout', final: true }, batch: 1, attempt: 3 });
    expect(w.coordinator(id)).toMatchObject({ routerState: 'stopped', routerReason: { final: true, entry: stop.seq } });
    expect(w.routerSessions(id).every((session) => session.endedAt !== null)).toBe(true);
    expect(notices(w, id)).toEqual([expect.objectContaining({ ref: `E:${stop.seq}` })]);
  });

  it('the input kept on an unreachable device: not counted; from its hand-over once it goes', async () => {
    const w = await seam({ offlineGraceMs: 240 * MINUTE });
    const id = w.create();
    w.device.disconnect();
    w.say(id, 'hello');
    await w.settle();
    await w.tick(31 * MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    expect(w.coordinator(id).routerState).toBe('processing');
    w.device.connect(w.sessions);
    await w.settle();
    await w.started(id);
    await w.tick(30 * MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    await w.tick(1_000);
    expect(w.attempts(id)[0]).toMatchObject({ reason: 'turn_timeout' });
  });

  it('handed over, then the device unreachable: not counted while it is', async () => {
    const { w, id } = await processing({ offlineGraceMs: 240 * MINUTE });
    w.device.disconnect();
    await w.tick(60 * MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    expect(w.coordinator(id).routerState).toBe('processing');
  });

  it('the replica still catching up: not counted', async () => {
    const { w, id } = await processing();
    const sessions = w.host.sessions!;
    const get = sessions.get;
    sessions.get = (sessionId, tx) => {
      const state = get(sessionId, tx);
      return state && { ...state, replaying: true };
    };
    await w.tick(31 * MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    sessions.get = get;
    await w.tick(1_000);
    expect(w.attempts(id)[0]).toMatchObject({ reason: 'turn_timeout' });
  });

  it('the server restarted: a whole limit from the restart, not from before it', async () => {
    const { w, id } = await processing();
    await w.tick(29 * MINUTE);
    w.restart();
    await w.settle();
    await w.tick(2 * MINUTE);
    await w.tick(28 * MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    await w.tick(1_000);
    expect(w.attempts(id)[0]).toMatchObject({ reason: 'turn_timeout' });
  });

  it('its turn ended, the event still on its way: not counted; the reply taken when it comes', async () => {
    const { w, id } = await processing();
    w.hold();
    await w.turn(id, { reply: 'finished long ago' });
    await w.tick(31 * MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    await w.release();
    expect(w.coordinator(id).routerState).toBe('idle');
    expect(w.attempts(id)).toEqual([expect.objectContaining({ outcome: 'replied' })]);
  });
});

describe('the usage limit (10a case 7), from the recorded sample at a fixed time', () => {
  const message = (body: Record<string, unknown>) => ({ name: 'session.message' as const, payload: { message: body } });

  /** The Router's turn ends on the usage limit: the sample's observation (reset as given, or none), its turn. */
  async function hit(w: Seam, id: string, resetsAt: Date | null, rateLimitType = 'five_hour') {
    const sessionId = w.current(id);
    if (resetsAt) {
      const observed = usageLimitHit['85'];
      w.device.emit(
        sessionId,
        message({
          ...observed,
          rate_limit_info: { ...observed.rate_limit_info, rateLimitType, resetsAt: resetsAt.getTime() / 1000 },
        }),
      );
    }
    const input = w.inputs(id, sessionId).at(-1)!.inputId;
    w.device.emitAll(sessionId, [
      ...claude.taken(input),
      message(usageLimitHit['94']),
      // The sample names its input in user_message_uuid; the turn lists it as claude does when it handled it.
      message({ ...usageLimitHit['95'], user_message_uuid: input, user_message_uuids: [input] }),
    ]);
    await w.settle();
  }

  const inHours = (w: Seam, hours: number) => new Date(w.clock.at + hours * 60 * MINUTE);
  const until = (w: Seam, id: string) => Date.parse(w.coordinator(id).routerReason!.until!);

  it('an Opus-only refusal permits Sonnet; a missing launch directory records just the failure', async () => {
    for (const missing of [false, true]) {
      const catalog = { claude: { 'claude-opus-5-5': [], 'claude-sonnet-5-6': [] } };
      const w = await seam({ agentCatalog: () => catalog });
      const preference = effectivePreference([], {
        catalog,
        builtin: 'router: {models: [opus, sonnet]}',
        appliedAt: 'start',
      });
      const id = w.create(applyPreference(preference, 'subscription'));
      w.say(id, '开始');
      await w.settle();
      await w.started(id);
      if (missing) w.host.routerDir = () => undefined;
      w.twice = true;
      await hit(w, id, inHours(w, 1), 'seven_day_opus');
      expect(w.attempts(id)).toHaveLength(2);
      expect(records(w, id, 'router_waiting')).toHaveLength(0);
      expect(records(w, id, 'session_switched')).toHaveLength(missing ? 0 : 1);
      if (missing) expect(w.coordinator(id).routerReason?.code).toBe('start_failed');
      else expect(w.sessions.get(w.current(id))?.model).toBe('claude-sonnet-5-6');
    }
  });

  for (const [models, expected] of [
    ['sonnet', 'gpt-6.3-astra'],
    ['opus, sonnet, sol:high', 'gpt-6.2-sol'],
    ['sol, sonnet', null],
  ] as const) {
    it(`continues from Sonnet in [${models}] only with an eligible successor`, async () => {
      const catalog = {
        claude: { 'claude-sonnet-5-6': ['high'], 'claude-opus-5-5': ['high'] },
        codex: { 'gpt-6.3-astra': ['medium'], 'gpt-6.2-sol': ['high'] },
      };
      const w = await seam({ agentCatalog: () => catalog });
      const preference = effectivePreference(
        [],
        {
          builtin: `router: {models: [${models}]}\nworker: {models: [opus]}`,
          catalog,
          appliedAt: 'start',
        },
        models.includes(',') ? { models: ['sonnet:high'] } : undefined,
      );
      const id = w.create(applyPreference(preference, 'subscription'));
      w.say(id, '整理未完成的工作');
      await w.settle();
      await w.started(id);
      await hit(w, id, inHours(w, 2));
      if (!expected) {
        expect(w.coordinator(id).routerState).toBe('waiting');
        return;
      }
      expect(w.coordinator(id).routerState).toBe('processing');
      expect(w.attempts(id)).toHaveLength(2);
      expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', batch: 1, routerSession: 2 });
      expect(records(w, id, 'router_waiting')).toHaveLength(0);
      expect(records(w, id, 'session_switched').map((e) => e.content)).toMatchObject([
        {
          reason: 'usage_limit',
          from: 1,
          to: 2,
          who: 'router',
          fromModel: { model: 'claude-sonnet-5-6' },
          toModel: { model: expected, effort: expected.includes('astra') ? 'medium' : 'high' },
        },
      ]);
      expect(w.coordinator(id).defaults.router.model).toBe('claude-sonnet-5-6');
      expect(notices(w, id)).toEqual([]);
      await w.started(id);
      expect(w.inputs(id, w.current(id))[0]!.text.split('整理未完成的工作')).toHaveLength(2);
    });
  }

  it('waiting with its time once the turn is handled; at the time the batch goes on in the same session, not a retry', async () => {
    const { w, id, sessionId } = await processing();
    await hit(w, id, inHours(w, 5));
    expect(w.coordinator(id)).toMatchObject({
      routerState: 'waiting',
      routerReason: { code: 'usage_limit', manual: false, rearms: 0, until: expect.any(String) },
    });
    expect(w.inputs(id, sessionId)).toHaveLength(1);
    expect(w.routerSessions(id)).toHaveLength(1);
    expect(notices(w, id)).toEqual([]);

    await w.tick(until(w, id) - w.clock.at - 1_000);
    expect(w.attempts(id)).toHaveLength(1);
    await w.tick(1_000);
    expect(w.attempts(id)[1]).toMatchObject({ via: 'deliver', routerSession: 1, outcome: null });
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null });
    expect(retries(w, id)).toEqual([0]);
    await w.settle();
    expect(w.inputs(id, sessionId)).toHaveLength(2);
    await w.tick(1_000);
    expect(w.attempts(id)).toHaveLength(2);
  });

  it('the time come and the user retrying at once: the batch goes once, whichever is first', async () => {
    const first = await processing();
    await hit(first.w, first.id, inHours(first.w, 5));
    first.w.clock.advance(until(first.w, first.id) - first.w.clock.at);
    first.w.retry(first.id);
    await first.w.tick(0);
    expect(first.w.attempts(first.id)).toHaveLength(2);
    expect(first.w.inputs(first.id, first.sessionId)).toHaveLength(2);

    const second = await processing();
    await hit(second.w, second.id, inHours(second.w, 5));
    await second.w.tick(until(second.w, second.id) - second.w.clock.at);
    expect(refusal(() => second.w.retry(second.id))).toMatchObject({ code: 'not_allowed' });
    expect(second.w.attempts(second.id)).toHaveLength(2);
    expect(second.w.inputs(second.id, second.sessionId)).toHaveLength(2);
  });

  it('for a person (no reset time, beyond a day): never sent by itself, one notice on the waiting record', async () => {
    for (const [resetsAt, manualReason] of [
      [null, 'reset_unknown'],
      [48, 'beyond_horizon'],
    ] as const) {
      const { w, id } = await processing();
      await hit(w, id, resetsAt === null ? null : inHours(w, resetsAt));
      const wait = records(w, id, 'router_waiting').at(-1)!;
      expect(w.coordinator(id)).toMatchObject({
        routerState: 'waiting',
        routerReason: { code: 'usage_limit', manual: true, manualReason, entry: wait.seq },
      });
      expect(notices(w, id)).toEqual([
        expect.objectContaining({ event: 'router_stopped', ref: `E:${wait.seq}`, occurrence: 1 }),
      ]);
      expect(routerNeedsUser(w.db, id)).toBe(true);
      await w.tick(72 * 60 * MINUTE);
      expect(w.attempts(id)).toHaveLength(1);
      expect(notices(w, id)).toHaveLength(1);
    }
  });

  it('hit four times in a row: the first three go on by themselves without a notice; the fourth is for a person', async () => {
    const { w, id } = await processing();
    for (const rearms of [0, 1, 2]) {
      await hit(w, id, inHours(w, 1));
      expect(w.coordinator(id).routerReason).toMatchObject({ manual: false, rearms });
      await w.tick(until(w, id) - w.clock.at);
      expect(w.coordinator(id).routerState).toBe('processing');
      await w.settle();
    }
    expect(notices(w, id)).toEqual([]);
    expect(retries(w, id)).toEqual([0]);
    await hit(w, id, inHours(w, 1));
    expect(w.coordinator(id).routerReason).toMatchObject({ manual: true, manualReason: 'rearm_cap' });
    expect(notices(w, id)).toHaveLength(1);
    await w.tick(3 * 60 * MINUTE);
    expect(w.attempts(id)).toHaveLength(4);
  });

  it('ended and reopened while waiting: nothing sent at reopen; the first tick after the time sends it', async () => {
    const { w, id } = await processing();
    await hit(w, id, inHours(w, 5));
    w.coordinators.end(id);
    await w.tick(60 * MINUTE);
    w.coordinators.reopen(id);
    await w.settle();
    expect(w.attempts(id)).toHaveLength(1);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'waiting', routerReason: { code: 'usage_limit' } });
    await w.tick(until(w, id) - w.clock.at);
    expect(w.attempts(id)[1]).toMatchObject({ via: 'deliver', routerSession: 1 });
  });

  it('the time come with the device offline (10a case 8): claimed, the words kept; waiting for the device; back, they go once', async () => {
    const { w, id, sessionId } = await processing();
    await hit(w, id, inHours(w, 5));
    w.device.disconnect();
    await w.tick(until(w, id) - w.clock.at);
    expect(w.attempts(id)).toHaveLength(2);
    const sent = w.runner.of('send', sessionId).length;
    await w.tick(31_000);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'waiting', routerReason: { code: 'device_offline' } });
    expect(w.runner.of('send', sessionId)).toHaveLength(sent);
    w.device.connect(w.sessions);
    await w.settle();
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null });
    expect(w.attempts(id)).toHaveLength(2);
    expect(w.inputs(id, sessionId)).toHaveLength(2);
  });
});

describe('the device out of reach (10a case 8)', () => {
  it('stopped by the pause mid-turn: one automatic retry made, its start kept; waiting; lifted, it goes, one attempt more', async () => {
    const { w, id } = await processing();
    w.device.halt();
    await w.settle();
    expect(w.coordinator(id).routerReason).toMatchObject({ code: 'session_halted' });
    await w.tick(1_000);
    expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
    expect(retries(w, id)).toEqual([1]);
    expect(w.runner.of('start')).toHaveLength(1);
    await w.tick(31_000);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'waiting', routerReason: { code: 'claude_halted' } });
    expect(routerNeedsUser(w.db, id)).toBe(false);
    w.device.unhalt();
    await w.tick(1_000);
    expect(w.runner.of('start')).toHaveLength(2);
    await w.started(id);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null });
    expect(w.attempts(id)).toHaveLength(2);
    expect(notices(w, id)).toEqual([]);
  });

  it('lost while offline: retried by itself, its start kept; waiting; back, it goes once', async () => {
    const { w, id } = await processing();
    w.hold();
    w.device.crash();
    w.device.connect(w.sessions);
    await w.settle();
    w.device.disconnect();
    await w.release();
    await w.tick(1_000);
    expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
    const starts = w.runner.of('start').length;
    await w.tick(31_000);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'waiting', routerReason: { code: 'device_offline' } });
    w.device.connect(w.sessions);
    await w.settle();
    expect(w.runner.of('start')).toHaveLength(starts + 1);
    await w.started(id);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null });
    expect(w.attempts(id)).toHaveLength(2);
  });
});

describe('recordNotice', () => {
  it('the same thing twice: one row, no error', async () => {
    const w = await scripted();
    const id = w.create();
    const notice = {
      coordinatorId: id,
      event: 'router_stopped' as const,
      ref: 'E:3',
      occurrence: 1,
      payload: { code: 'turn_error' as const, batch: 1, attempt: 3 },
      at: '2026-12-01T10:00:00.000Z',
    };
    w.db.transaction((tx) => {
      recordNotice(tx, notice);
      recordNotice(tx, notice);
    });
    w.db.transaction((tx) => recordNotice(tx, notice));
    expect(notices(w, id)).toEqual([
      expect.objectContaining({ id: 1, event: 'router_stopped', ref: 'E:3', occurrence: 1 }),
    ]);
    w.db.transaction((tx) => recordNotice(tx, { ...notice, occurrence: 2 }));
    expect(notices(w, id).map((row) => row.id)).toEqual([1, 2]);
  });
});

describe('what the clock does not send again (review B)', () => {
  const uncertain = async () => {
    const w = await seam();
    w.runner.next('send', { ok: false, error: { code: 'command_timeout', message: 'no answer' } });
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    await w.started(id);
    expect(w.coordinator(id).routerReason).toMatchObject({ code: 'uncertain' });
    return { w, id, sessionId: w.current(id), input: w.inputs(id)[0]!.inputId };
  };

  it('uncertain, a turn listing its input ended within the grace, its event still on its way: not retried after the grace; the reply taken (B1)', async () => {
    const { w, id, sessionId, input } = await uncertain();
    w.hold();
    await w.turn(id, { reply: 'already done' });
    expect(w.sessions.input(sessionId, input)).toMatchObject({ turn: 1, inferred: false });
    await w.tick(61_000);
    await w.tick(MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    await w.release();
    expect(w.attempts(id)).toEqual([expect.objectContaining({ outcome: 'replied' })]);
    expect(w.coordinator(id).routerState).toBe('idle');
    expect(w.thread(id).filter((entry) => entry.kind === 'router.turn_end')).toEqual([
      expect.objectContaining({ byBatch: 1, byAttempt: 1, content: expect.objectContaining({ reply: 'already done' }) }),
    ]);
  });

  it('uncertain, the turn only inferred to have taken its input: retried after the grace as before (B1)', async () => {
    const { w, id, sessionId, input } = await uncertain();
    w.device.emitAll(sessionId, claude.turn({ inputs: [input], listInputs: false, reply: 'probably for you' }));
    await w.settle();
    expect(w.sessions.input(sessionId, input)).toMatchObject({ inferred: true });
    await w.tick(61_000);
    expect(w.attempts(id)).toHaveLength(2);
    expect(retries(w, id)).toEqual([1]);
  });

  it('stopped before the end, not given up yet: reopen and the ticks after it, a restart too, leave it for a person (B5)', async () => {
    const { w, id } = await processing();
    await w.turn(id, { end: 'error' });
    expect(w.coordinator(id)).toMatchObject({ routerState: 'stopped', routerReason: { code: 'turn_error' } });
    w.coordinators.end(id);
    expect(routerNeedsUser(w.db, id)).toBe(false);
    w.coordinators.reopen(id);
    await w.settle();
    await w.tick(1_000);
    await w.tick(MINUTE);
    await w.restart();
    await w.tick(MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'stopped', routerReason: { code: 'turn_error', final: true } });
    expect(routerNeedsUser(w.db, id)).toBe(true);
    w.retry(id);
    await w.settle();
    expect(w.attempts(id)).toHaveLength(2);
    expect(retries(w, id)).toEqual([0]);
  });

  it('a stop on its first automatic retry, then end and reopen: no third attempt until a person retries (B5)', async () => {
    const { w, id } = await processing();
    await w.turn(id, { end: 'error' });
    await w.tick(1_000);
    await w.turn(id, { end: 'error' });
    expect(retries(w, id)).toEqual([1]);
    w.coordinators.end(id);
    w.coordinators.reopen(id);
    await w.settle();
    await w.tick(MINUTE);
    expect(w.attempts(id)).toHaveLength(2);
    expect(notices(w, id)).toEqual([]);
  });

  it('a row ended before 10a (stopped, not final): reopen after a restart leaves it for a person too (B5, recheck)', async () => {
    const { w, id } = await processing();
    await w.turn(id, { end: 'error' });
    const stoppedFor = w.coordinator(id).routerReason;
    w.coordinators.end(id);
    // What end wrote before it began to mark final.
    updateCoordinator(w.db, id, { routerReason: stoppedFor });
    await w.restart();
    w.coordinators.reopen(id);
    await w.settle();
    await w.tick(1_000);
    await w.tick(MINUTE);
    expect(w.attempts(id)).toHaveLength(1);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'stopped', routerReason: { code: 'turn_error', final: true } });
    expect(routerNeedsUser(w.db, id)).toBe(true);
    expect(notices(w, id)).toEqual([]);
  });
});
