import { eq } from 'drizzle-orm';
import { switchRequestedText } from '@vibench/prompts';
import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import usageLimitHit from '../../../apps/server/test/fixtures/usage-limit-hit.json';
import { CoordinatorsError } from '../src/host.ts';
import { crdNotices } from '../src/schema.ts';
import type { SessionSwitchedContent } from '../src/types.ts';
import { type Seam, seam } from './support/world.ts';
import { fc } from './support/property.ts';

// S6 of kb/plans/coordinator/clocks-and-recovery.md (10a): switching the Router's session. A planned switch
// (the user asked, or the session used more than contextLimit) happens when something is sent to the Router
// and its session is free; the new session's first input is the Router's brief, the batch and the calls
// already done. switchRouterSession by the Router's state: none, next, or now (stopped). Its case 2 (the
// mode-change sentence is S7's) and the switch half of 8.

const MINUTE = 60_000;
const BRIEF_HEAD = 'This is a new session of the Router.';

async function processing() {
  const w = await seam();
  const id = w.create();
  w.say(id, 'hello');
  await w.settle();
  await w.started(id);
  return { w, id, first: w.current(id) };
}

/** The session settles (free) settleMs after its turn. */
const SETTLE = 4_000;

/** The Router answered "hello" and is idle, its first session running and free. */
async function idle() {
  const world = await processing();
  await world.w.turn(world.id, { reply: 'hi' });
  await world.w.tick(SETTLE);
  expect(world.w.coordinator(world.id).routerState).toBe('idle');
  return world;
}

/** The context usage of a session, as the agent last reported it. */
function usage(w: Seam, sessionId: string, used: number | null, estimated = false) {
  w.client.prepare('UPDATE as_sessions SET context_usage = ? WHERE id = ?').run(
    used === null
      ? null
      : JSON.stringify({
          usedTokens: used,
          windowTokens: 1_000_000,
          model: 'claude-opus-5-5',
          at: new Date(w.clock.at - MINUTE).toISOString(),
          cacheTtlMinutes: 60,
          ...(estimated ? { estimated: true } : {}),
        }),
    sessionId,
  );
}

/** A Router session's mode, and in-project where it runs, set in the data (S7 gives the ways to get there). */
function setMode(w: Seam, id: string, n: number, mode: 'isolated' | 'in-project') {
  if (mode === 'in-project')
    w.client.prepare('UPDATE as_sessions SET cwd = ? WHERE id = ?').run(w.coordinator(id).cwd, w.current(id));
  w.client.prepare('UPDATE crd_router_sessions SET mode = ? WHERE coordinator_id = ? AND n = ?').run(mode, id, n);
}

const switches = (w: Seam, id: string) =>
  w
    .thread(id)
    .filter(
      (entry) => entry.kind === 'system.event' && (entry.content as { event: string }).event === 'session_switched',
    );

const switchRouter = (w: Seam, id: string) => w.coordinators.switchRouterSession(id, 'user-1').switched;

/** The user's requests for a new Router session on the Thread (switch_requested, walkthrough fixes A2). */
const requests = (w: Seam, id: string) =>
  w
    .thread(id)
    .filter(
      (entry) => entry.kind === 'system.event' && (entry.content as { event: string }).event === 'switch_requested',
    );

const notices = (w: Seam, id: string) => w.db.select().from(crdNotices).where(eq(crdNotices.coordinatorId, id)).all();

async function sayAndSettle(w: Seam, id: string, text: string) {
  w.say(id, text);
  await w.settle();
}

it('keeps a fresh Router on its first /recap even after Server restart', async () => {
  const { w, id, first } = await idle();
  await w.restart();
  await sayAndSettle(w, id, '/recap');
  expect(w.current(id)).toBe(first);
  expect(switches(w, id)).toEqual([]);
});

it('refreshes a pre-recap session once and explains the switch without notifying', async () => {
  const { w, id, first } = await idle();
  w.client.prepare('UPDATE crd_router_sessions SET recap_tools = 0 WHERE session_id = ?').run(first);
  const before = notices(w, id);
  await sayAndSettle(w, id, '/recap');
  expect(switches(w, id)).toMatchObject([{ expects: null, content: { reason: 'recap', from: 1, to: 2 } }]);
  expect(notices(w, id)).toEqual(before);
  await w.started(id);
  await w.turn(id, { reply: 'ok' });
  await w.tick(SETTLE);
  await sayAndSettle(w, id, '/recap');
  expect(w.routerSessions(id)).toHaveLength(2);
});

describe('the current Router session’s threshold', () => {
  it('accepts precisely the whole thousands inside the window and always allows clearing', async () => {
    const { w, id, first: sessionId } = await idle();
    const current = () => w.routerSessions(id)[0]!.contextLimitOverride;
    const save = (windowTokens: number | null, tokens: number | null) =>
      w.coordinators.setRouterSwitchThreshold(id, {
        sessionId,
        expectedOverrideTokens: current(),
        windowTokens,
        tokens,
      });
    const window = fc.integer({ min: 1, max: 1_100 }).map((k) => k * 1_000);
    fc.assert(
      fc.property(window, fc.constantFrom(-1, 0, 1, 1_000), fc.constantFrom(0, 1, 300, -1), (base, offset, k) => {
        const capacity = base + offset;
        const target = k === -1 ? base : k * 1_000;
        const observation = { usedTokens: null, windowTokens: capacity, at: w.clock.now().toISOString() };
        w.client
          .prepare('UPDATE as_sessions SET context_usage = ? WHERE id = ?')
          .run(JSON.stringify(observation), sessionId);
        if (target >= 1_000 && target <= Math.floor((capacity - 1) / 1_000) * 1_000) {
          save(capacity, target);
          expect(current()).toBe(target === 300_000 ? null : target);
        } else {
          expect(() => save(capacity, target)).toThrow(CoordinatorsError);
        }
        usage(w, sessionId, null);
        save(null, null);
        expect(current()).toBeNull();
      }),
      { seed: 20261220, numRuns: 80 },
    );
  });

  it('raises the line across restart, lowers it during a reply, and switches once on the next idle delivery', async () => {
    const { w, id, first } = await idle();
    const save = (expectedOverrideTokens: number | null, tokens: number) =>
      w.coordinators.setRouterSwitchThreshold(id, {
        sessionId: first,
        expectedOverrideTokens,
        windowTokens: 1_000_000,
        tokens,
      });
    usage(w, first, 312_000);
    const before = w.thread(id);
    save(null, 320_000);
    await w.restart();
    expect(w.thread(id)).toEqual(before);
    await sayAndSettle(w, id, 'stay');
    expect(w.current(id)).toBe(first);
    save(320_000, 120_000);
    expect(w.runner.of('stop', first)).toEqual([]);
    await w.turn(id, { reply: 'still here' });
    await w.tick(SETTLE);
    expect(w.attempts(id)).toHaveLength(2);
    expect(w.coordinator(id).routerSwitch).toBe(false);
    for (const [used, estimated] of [
      [120_000, false],
      [120_001, true],
    ] as const) {
      usage(w, first, used, estimated);
      await sayAndSettle(w, id, 'again');
      expect(w.current(id)).toBe(first);
      await w.turn(id, { reply: 'ok' });
      await w.tick(SETTLE);
    }
    usage(w, first, 120_001);
    await sayAndSettle(w, id, 'now');
    expect(w.routerSessions(id).map((row) => row.contextLimitOverride)).toEqual([120_000, null]);
    expect(requests(w, id)).toEqual([]);
    expect(switches(w, id)).toMatchObject([{ content: { reason: 'tokens', usedTokens: 120_001 } }]);
    await w.started(id);
    expect(w.inputs(id)[0]!.text.startsWith(BRIEF_HEAD)).toBe(true);
  });

  it.each([false, true])('a reusable retry checks the new line unless forced (forced=%s)', async (forced) => {
    const { w, id, first } = await processing();
    await w.turn(id, { end: 'error' });
    // Only the device clock advances: let the session settle before the Coordinator retries.
    w.clock.advance(SETTLE);
    w.sessions.tick();
    await w.settle();
    expect(w.sessions.get(first)!.working).toBe(false);
    usage(w, first, 100_001);
    w.coordinators.setRouterSwitchThreshold(id, {
      sessionId: first,
      expectedOverrideTokens: null,
      windowTokens: 1_000_000,
      tokens: 100_000,
    });
    if (forced) expect(switchRouter(w, id)).toBe('now');
    else expect(w.retry(id)).toEqual({ via: 'replace' });
    expect(switches(w, id)).toMatchObject([{ content: { reason: forced ? 'requested' : 'tokens' } }]);
  });
});

describe('the context used over contextLimit (10a case 2, first sentence)', () => {
  it('the next batch goes to a new session in the old one’s mode: the brief first, one record for the user', async () => {
    const { w, id, first } = await idle();
    usage(w, first, 300_001);
    // The program's switch keeps the mode of the session it replaces, not the coordinator's setting.
    setMode(w, id, 1, 'in-project');
    const before = w.thread(id).length;
    await sayAndSettle(w, id, 'next please');
    expect(w.attempts(id)[1]).toMatchObject({ batch: 2, via: 'replace', routerSession: 2 });
    expect(w.runner.of('stop', first)).toHaveLength(1);
    expect(w.routerSessions(id).map((s) => [s.n, s.mode, s.endedAt !== null])).toEqual([
      [1, 'in-project', true],
      [2, 'in-project', false],
    ]);
    await w.started(id);
    const [input] = w.inputs(id);
    expect(input!.text.startsWith(BRIEF_HEAD)).toBe(true);
    // The brief has the earlier Thread; the batch's own words come after it, once.
    expect(input!.text).toContain('hi');
    expect(input!.text.split('next please')).toHaveLength(2);
    expect(w.thread(id)).toHaveLength(before + 2);
    const [record] = switches(w, id);
    expect(record).toMatchObject({ from: 'system', to: null, expects: null, inBatch: null });
    expect(record!.content as unknown as SessionSwitchedContent).toEqual({
      event: 'session_switched',
      who: 'router',
      reason: 'tokens',
      usedTokens: 300_001,
      from: 1,
      to: 2,
    });
    await w.turn(id, { reply: 'ok' });
    expect(w.coordinator(id).routerState).toBe('idle');
  });

  it.each([
    ['under the line', 110_000, false],
    ['at the line', 300_000, false],
    ['an estimate', 500_000, true],
    ['not read', null, false],
  ] as const)('%s: the same session, nothing recorded', async (_name, used, estimated) => {
    const { w, id, first } = await idle();
    usage(w, first, used, estimated);
    await sayAndSettle(w, id, 'next');
    expect(w.attempts(id)[1]).toMatchObject({ via: 'deliver', routerSession: 1 });
    expect(w.routerSessions(id)).toHaveLength(1);
    expect(switches(w, id)).toEqual([]);
  });
});

describe('a session not free is not switched (the table: 还要它空着吗)', () => {
  it('background tasks still running: the batch goes to the same session, the request stays; free: the next one switches', async () => {
    const { w, id, first } = await idle();
    w.device.emit(first, claude.background(1));
    await w.settle();
    usage(w, first, 300_001);
    expect(switchRouter(w, id)).toBe('next');
    await sayAndSettle(w, id, 'while busy');
    expect(w.attempts(id)[1]).toMatchObject({ via: 'deliver', routerSession: 1 });
    expect(w.coordinator(id).routerSwitch).toBe(true);
    await w.turn(id, { reply: 'ok', background: 0 });
    await w.tick(SETTLE);
    expect(w.coordinator(id).routerState).toBe('idle');
    await sayAndSettle(w, id, 'now free');
    expect(w.attempts(id)[2]).toMatchObject({ via: 'replace', routerSession: 2 });
    expect(w.coordinator(id).routerSwitch).toBe(false);
    // The user's request is the reason recorded, over the tokens.
    expect(switches(w, id).map((e) => (e.content as unknown as SessionSwitchedContent).reason)).toEqual(['requested']);
  });

  it('the tokens alone, while a turn of its own is running: not switched', async () => {
    const { w, id, first } = await idle();
    w.device.emit(first, claude.text('thinking on my own'));
    await w.settle();
    expect(w.sessions.get(first)!.inTurn).toBe(true);
    usage(w, first, 300_001);
    await sayAndSettle(w, id, 'next');
    expect(w.attempts(id)[1]).toMatchObject({ via: 'deliver', routerSession: 1 });
  });

  it('asked for, while a turn of its own is running: switched without waiting for that turn', async () => {
    const { w, id, first } = await idle();
    w.device.emit(first, claude.text('a turn that does not end'));
    await w.settle();
    expect(switchRouter(w, id)).toBe('next');
    await sayAndSettle(w, id, 'next');
    expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
    expect(w.runner.of('stop', first)).toHaveLength(1);
    // That turn's late end and its calls count for nothing: the session is not the current one.
    const before = w.thread(id).length;
    expect(w.call(id, 'record_decision', { chose: 'Late', why: 'late' }, first)).toMatchObject({ ok: false });
    w.device.emitAll(first, [claude.result({ reply: 'late' })]);
    await w.settle();
    expect(w.thread(id)).toHaveLength(before);
    expect(w.coordinator(id).routerState).toBe('processing');
  });
});

describe('switchRouterSession by the Router’s state', () => {
  it('no session yet: none, nothing noted', async () => {
    const w = await seam();
    const id = w.create();
    expect(switchRouter(w, id)).toBe('none');
    expect(w.coordinator(id).routerSwitch).toBe(false);
    expect(w.thread(id)).toEqual([]);
  });

  it('idle, nothing waiting: next puts one record on the Thread for the user only; it starts nothing', async () => {
    const { w, id } = await idle();
    const before = w.thread(id).length;
    const noticesBefore = notices(w, id).length;
    expect(switchRouter(w, id)).toBe('next');
    expect(w.thread(id)).toHaveLength(before + 1);
    const [record] = requests(w, id);
    expect(record).toMatchObject({
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: null,
      links: [],
      inBatch: null,
      content: { event: 'switch_requested', who: 'router' },
    });
    // Asked again while the request waits: no second record.
    expect(switchRouter(w, id)).toBe('next');
    expect(requests(w, id)).toHaveLength(1);
    await w.settle();
    await w.tick(SETTLE);
    expect(w.batches(id)).toHaveLength(1);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'idle', routerSwitch: true });
    expect(notices(w, id)).toHaveLength(noticesBefore);
  });

  it('the record is not in the new session’s brief; the Router reads it with its tools as one sentence', async () => {
    const { w, id } = await idle();
    switchRouter(w, id);
    const [record] = requests(w, id);
    await sayAndSettle(w, id, 'go on');
    expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
    await w.started(id);
    const brief = w.inputs(id)[0]!.text;
    expect(brief.startsWith(BRIEF_HEAD)).toBe(true);
    expect(brief).not.toContain('switch_requested');
    expect(brief).not.toContain(switchRequestedText());
    expect(w.batches(id)[1]!.text).not.toContain(switchRequestedText());
    const listed = w.call(id, 'list', { what: 'entries' }) as { ok: true; text: string };
    const line = listed.text.split('\n').find((l) => l.startsWith(`${record!.seq} SYSTEM: `));
    expect(line).toContain(switchRequestedText());
    expect(line).not.toContain('{');
    const read = w.call(id, 'read', { id: `E:${record!.seq}` }) as { ok: true; text: string };
    expect(read.text).toContain(switchRequestedText());
    expect(read.text).not.toContain('"event"');
  });

  it('idle: next; asked again changes nothing; the next batch in a new session in the coordinator’s mode now', async () => {
    const { w, id, first } = await idle();
    setMode(w, id, 1, 'in-project');
    expect(switchRouter(w, id)).toBe('next');
    expect(switchRouter(w, id)).toBe('next');
    expect(w.coordinator(id).routerSwitch).toBe(true);
    expect(w.attempts(id)).toHaveLength(1);
    expect(w.runner.of('stop', first)).toEqual([]);
    await sayAndSettle(w, id, 'go on');
    expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
    // A switch the user asked for takes the coordinator's setting.
    expect(w.routerSessions(id)[1]!.mode).toBe('isolated');
    expect(w.coordinator(id).routerSwitch).toBe(false);
    expect(switches(w, id).map((e) => e.content)).toEqual([
      { event: 'session_switched', who: 'router', reason: 'requested', from: 1, to: 2 },
    ]);
    await w.started(id);
    expect(w.inputs(id)[0]!.text.startsWith(BRIEF_HEAD)).toBe(true);
  });

  it('processing: next; the batch finishes in its session, the next batch goes to a new one', async () => {
    const { w, id, first } = await processing();
    expect(switchRouter(w, id)).toBe('next');
    // The record comes after the batch being processed, which goes on in its session.
    expect(requests(w, id).map((e) => [e.seq, e.inBatch])).toEqual([[w.thread(id).at(-1)!.seq, null]]);
    expect(w.runner.of('stop', first)).toEqual([]);
    await w.turn(id, { reply: 'hi' });
    await w.tick(SETTLE);
    expect(w.attempts(id)).toEqual([expect.objectContaining({ outcome: 'replied', routerSession: 1 })]);
    await sayAndSettle(w, id, 'more');
    expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
  });

  it('waiting for the device, its input kept: next; it goes in its session, the next batch in a new one', async () => {
    const { w, id, first } = await idle();
    w.device.disconnect();
    await sayAndSettle(w, id, 'while away');
    await w.tick(31_000);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'waiting', routerReason: { code: 'device_offline' } });
    expect(switchRouter(w, id)).toBe('next');
    w.device.connect(w.sessions);
    await w.settle();
    await w.turn(id, { reply: 'back' });
    await w.tick(SETTLE);
    expect(w.coordinator(id).routerState).toBe('idle');
    expect(w.inputs(id, first)).toHaveLength(2);
    expect(w.routerSessions(id)).toHaveLength(1);
    await sayAndSettle(w, id, 'after');
    expect(w.attempts(id).at(-1)).toMatchObject({ batch: 3, via: 'replace', routerSession: 2 });
  });

  describe('waiting on the usage limit: next; the batch goes on in a new session', () => {
    const message = (body: Record<string, unknown>) => ({
      name: 'session.message' as const,
      payload: { message: body },
    });

    async function hit(w: Seam, id: string) {
      const sessionId = w.current(id);
      const observed = usageLimitHit['85'];
      const resetsAt = new Date(w.clock.at + 5 * 60 * MINUTE);
      w.device.emit(
        sessionId,
        message({ ...observed, rate_limit_info: { ...observed.rate_limit_info, resetsAt: resetsAt.getTime() / 1000 } }),
      );
      const input = w.inputs(id, sessionId).at(-1)!.inputId;
      w.device.emitAll(sessionId, [
        ...claude.taken(input),
        message(usageLimitHit['94']),
        message({ ...usageLimitHit['95'], user_message_uuid: input, user_message_uuids: [input] }),
      ]);
      await w.settle();
      expect(w.coordinator(id)).toMatchObject({
        routerState: 'waiting',
        routerReason: { code: 'usage_limit', manual: false },
      });
    }

    it('at the time', async () => {
      const { w, id, first } = await processing();
      await hit(w, id);
      expect(switchRouter(w, id)).toBe('next');
      await w.tick(Date.parse(w.coordinator(id).routerReason!.until!) - w.clock.at);
      expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
      expect(w.inputs(id, first)).toHaveLength(1);
      expect(w.coordinator(id).routerSwitch).toBe(false);
      expect(switches(w, id)).toHaveLength(1);
      // Not counted as a retry.
      expect(w.batches(id)[0]!.autoRetries).toBe(0);
    });

    it('retried by hand', async () => {
      const { w, id } = await processing();
      await hit(w, id);
      expect(switchRouter(w, id)).toBe('next');
      await w.tick(SETTLE);
      expect(w.retry(id)).toEqual({ via: 'replace' });
      expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
      expect(switches(w, id)).toHaveLength(1);
    });
  });

  it('stopped: now, a retry in a new session with the brief, the batch and the calls done; a person’s action', async () => {
    const { w, id, first } = await processing();
    w.call(id, 'record_decision', { chose: 'Stripe', why: 'they use it' });
    await w.turn(id, { end: 'error' });
    expect(w.coordinator(id)).toMatchObject({ routerState: 'stopped', routerReason: { code: 'turn_error' } });
    // The package's first automatic retry already counted.
    await w.tick(1_000);
    await w.turn(id, { end: 'error' });
    expect(w.batches(id)[0]!.autoRetries).toBe(1);
    expect(switchRouter(w, id)).toBe('now');
    await w.settle();
    expect(w.attempts(id).at(-1)).toMatchObject({ via: 'replace', routerSession: 2, outcome: null });
    expect(w.attempts(id).filter((a) => a.outcome === null)).toHaveLength(1);
    expect(w.batches(id)[0]!.autoRetries).toBe(0);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null, routerSwitch: false });
    expect(w.runner.of('stop', first)).toHaveLength(1);
    await w.started(id);
    const text = w.inputs(id)[0]!.text;
    expect(text.startsWith(BRIEF_HEAD)).toBe(true);
    expect(text).toContain('hello');
    expect(text).toContain('record_decision');
    expect(switches(w, id).map((e) => e.content)).toEqual([
      { event: 'session_switched', who: 'router', reason: 'requested', from: 1, to: 2 },
    ]);
    // Switched at once: only the switch, no request waiting for the next batch.
    expect(requests(w, id)).toEqual([]);
  });

  it('given up, the old session retired: now, not none; then the package retries twice again', async () => {
    const { w, id } = await processing();
    for (let i = 0; i < 2; i++) {
      await w.turn(id, { end: 'error' });
      await w.tick(1_000);
      if (i === 1) await w.started(id);
    }
    await w.turn(id, { end: 'error' });
    expect(w.coordinator(id).routerReason).toMatchObject({ final: true });
    expect(w.routerSessions(id).every((s) => s.endedAt !== null)).toBe(true);
    expect(switchRouter(w, id)).toBe('now');
    expect(requests(w, id)).toEqual([]);
    expect(w.attempts(id).at(-1)).toMatchObject({ via: 'replace', routerSession: 3, outcome: null });
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerReason: null });
    expect(switches(w, id).map((e) => e.content)).toMatchObject([{ reason: 'requested', from: 2, to: 3 }]);
    await w.started(id);
    // A person's action: two automatic retries again, then given up again.
    await w.turn(id, { end: 'error' });
    expect(w.coordinator(id).routerReason?.final).toBeUndefined();
    await w.tick(1_000);
    await w.turn(id, { end: 'error' });
    await w.tick(1_000);
    expect(w.batches(id)[0]!.autoRetries).toBe(2);
    await w.started(id);
    await w.turn(id, { end: 'error' });
    expect(w.coordinator(id).routerReason).toMatchObject({ final: true });
  });

  // clocks-and-recovery.md「换 session」(the risk 「in-project 的 Router 自己开的回合不结束时」): the request is
  // the way out of a turn of its own that does not end. Writing the record looks once more, so the words
  // held by that turn go to a new session now instead of at the next write or tick.
  it('in-project, a turn of its own running and words held by it: recorded, and the held batch goes to a new session at once', async () => {
    const { w, id, first } = await idle();
    setMode(w, id, 1, 'in-project');
    w.device.emit(first, claude.text('a turn that does not end'));
    await w.settle();
    expect(w.sessions.get(first)!.inTurn).toBe(true);
    await sayAndSettle(w, id, 'held');
    expect(w.batches(id)).toHaveLength(1);
    expect(switchRouter(w, id)).toBe('next');
    await w.settle();
    expect(w.attempts(id)[1]).toMatchObject({ batch: 2, via: 'replace', routerSession: 2 });
    expect(w.runner.of('stop', first)).toHaveLength(1);
    const [request] = requests(w, id);
    const [switched] = switches(w, id);
    expect(switched!.content).toEqual({ event: 'session_switched', who: 'router', reason: 'requested', from: 1, to: 2 });
    expect(request!.seq).toBeLessThan(switched!.seq);
    expect(w.coordinator(id).routerSwitch).toBe(false);
  });

  it('ended: refused as any write is', async () => {
    const { w, id } = await idle();
    w.coordinators.end(id);
    let error: unknown;
    try {
      switchRouter(w, id);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CoordinatorsError);
    expect(error).toMatchObject({ code: 'not_allowed', refusal: 'coordinator_ended' });
  });
});

describe('the device out of reach at the switch (10a case 8, the switch)', () => {
  it.each(['offline', 'claude paused'] as const)(
    '%s: the new session’s start is kept; in reach, it goes and the batch goes on, no attempt more',
    async (how) => {
      const { w, id } = await idle();
      expect(switchRouter(w, id)).toBe('next');
      const starts = w.runner.of('start').length;
      if (how === 'offline') w.device.disconnect();
      else w.device.halt();
      await sayAndSettle(w, id, 'while away');
      expect(w.attempts(id)[1]).toMatchObject({ via: 'replace', routerSession: 2 });
      await w.tick(31_000);
      expect(w.runner.of('start')).toHaveLength(starts);
      expect(w.coordinator(id)).toMatchObject({
        routerState: 'waiting',
        routerReason: { code: how === 'offline' ? 'device_offline' : 'claude_halted' },
      });
      if (how === 'offline') w.device.connect(w.sessions);
      else w.device.unhalt();
      await w.tick(1_000);
      expect(w.runner.of('start')).toHaveLength(starts + 1);
      await w.started(id);
      expect(w.inputs(id)).toHaveLength(1);
      await w.turn(id, { reply: 'back' });
      expect(w.coordinator(id).routerState).toBe('idle');
      expect(w.attempts(id).filter((attempt) => attempt.batch === 2)).toHaveLength(1);
      expect(switches(w, id)).toHaveLength(1);
    },
  );
});

describe('a retry in a new session (10a case 11, third sentence, on the seam)', () => {
  it('the session lost: the new session’s first input is the brief, not only a Status', async () => {
    const { w, id } = await idle();
    await sayAndSettle(w, id, 'second');
    w.call(id, 'record_decision', { chose: 'Postgres', why: 'it is there' });
    w.device.crash();
    w.device.connect(w.sessions);
    await w.settle();
    await w.tick(1_000);
    expect(w.attempts(id).at(-1)).toMatchObject({ via: 'replace', routerSession: 2 });
    await w.started(id);
    const text = w.inputs(id)[0]!.text;
    expect(text.startsWith(BRIEF_HEAD)).toBe(true);
    // The earlier batch and its reply are in the brief; the batch is after it once; the call done too.
    expect(text).toContain('hello');
    expect(text.split('second')).toHaveLength(2);
    expect(text).toContain('record_decision');
    // A switch by a retry is not recorded: the stop has its record.
    expect(switches(w, id)).toEqual([]);
  });
});
