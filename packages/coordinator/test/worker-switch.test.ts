import { configureAdvisor } from './support/advisor.ts';
import { and, asc, eq } from 'drizzle-orm';
import fc from 'fast-check';
import { describe, expect, it } from '@vibench/test-kit';
import { claude, fail } from '@vibench/sessions/testing';
import { WORKER_SWITCH_CONTINUE, workerMessage } from '@vibench/prompts';
import { CoordinatorsError } from '../src/host.ts';
import { crdWorkers, crdWorkerSessions } from '../src/schema.ts';
import { changeFacts } from './support/facts.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam } from './support/world.ts';

// Switching a Worker's session (kb/plans/coordinator/clocks-and-recovery.md「换 session」, S3): the
// acceptance criteria 1 (an advisor's) and 4 (a dead session's), with the Router scripted and the
// Worker's sessions real (the sessions package on the fake runner).

const HEADER = '## Messages for you not handled yet, oldest first';

async function world(role?: 'advisor', background?: import('../src/host.ts').CoordinatorsHost['background']) {
  const router = new ScriptedRouter();
  const w = await seam({ background }, router);
  const id = w.create();
  if (role) configureAdvisor(w, id);
  w.say(id, 'Start.');
  await w.settle();
  const name = role ? 'guide' : 'builder';
  const call = (tool: string, args: Record<string, unknown>) => {
    const result = w.call(id, tool, args);
    expect(result).toMatchObject({ ok: true });
    return w
      .thread(id)
      .filter((e) => e.kind === 'router.call')
      .at(-1)!;
  };
  const sessions = () =>
    w.db
      .select()
      .from(crdWorkerSessions)
      .where(and(eq(crdWorkerSessions.coordinatorId, id), eq(crdWorkerSessions.name, name)))
      .orderBy(asc(crdWorkerSessions.n))
      .all();
  const current = () => sessions().at(-1)!.sessionId;
  const worker = () =>
    w.db
      .select()
      .from(crdWorkers)
      .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.name, name)))
      .get()!;
  const entry = (seq: number) => w.thread(id).find((e) => e.seq === seq)!;
  const message = (text: string, task?: string) =>
    call('message_worker', { name, message: text, ...(task ? { task } : {}) }).seq;
  const switches = () => w.thread(id).filter((e) => e.content.event === 'session_switched');
  const next = () => w.coordinators.nextInputSwitch(id, name);
  call('create_task', { title: 'Cart', content: 'Build the cart page with quantities.' });
  const opened = call('open_worker', { name, message: 'Plan the payments.', ...(role ? { role } : {}) }).seq;
  // The Router's first turn ends (it made the calls above): a batch later wakes it again.
  router.play();
  await w.settle();
  await w.started(id, { sessionId: current() });
  /** The session's first input as the device got it (the session started first). */
  const firstInput = async (sessionId: string) => {
    await w.started(id, { sessionId });
    return w.inputs(id, sessionId)[0]!;
  };
  /** Turns until the session is not at work: each takes what it was sent last. */
  const drain = async (sessionId = current()) => {
    const taken = new Set<string>();
    for (let i = 0; i < 4 && w.sessions.get(sessionId)!.working; i++) {
      const last = w.inputs(id, sessionId).at(-1);
      const fresh = last && !taken.has(last.inputId) ? [last.inputId] : [];
      fresh.forEach((input) => taken.add(input));
      w.device.emitAll(sessionId, claude.turn({ inputs: fresh, reply: 'Done.' }));
      await w.tick(6000);
    }
    expect(w.sessions.get(sessionId)!.working).toBe(false);
  };
  /** The context usage of a session, as the agent last reported it. */
  const usage = (
    sessionId: string,
    used: number | null,
    minutesAgo = 1,
    estimated = false,
    windowTokens: number | null = 1_000_000,
  ) =>
    w.client.prepare('UPDATE as_sessions SET context_usage = ? WHERE id = ?').run(
      used === null
        ? null
        : JSON.stringify({
            usedTokens: used,
            windowTokens,
            model: 'claude-opus-5-5',
            at: new Date(w.clock.at - minutesAgo * 60_000).toISOString(),
            cacheTtlMinutes: 60,
            ...(estimated ? { estimated: true } : {}),
          }),
      sessionId,
    );
  return {
    w,
    id,
    name,
    call,
    sessions,
    current,
    worker,
    entry,
    message,
    switches,
    next,
    opened,
    firstInput,
    drain,
    usage,
  };
}
type World = Awaited<ReturnType<typeof world>>;

/** The part of a new session's first input after the brief: the messages, each as sent. */
function carried(text: string): string[] {
  const at = text.indexOf(`\n\n${HEADER}\n\n`);
  return at < 0 ? [] : text.slice(at + HEADER.length + 4).split('\n\n---\n\n');
}
const briefOf = (text: string) => text.split(`\n\n${HEADER}\n\n`)[0]!;
const count = (text: string, part: string) => text.split(part).length - 1;

/** Makes the current session report what the device-side proxy reports when it died (a fake of its facts). */
function dies(
  { w, current }: World,
  inputs: string[],
  facts: {
    error?: { code: string; message: string };
    inputs?: Record<string, Partial<{ delivery: string; origin: string | null; item: number | null }>>;
  } = {},
) {
  const sessions = w.host.sessions!;
  const sessionId = current();
  const { input } = sessions;
  changeFacts(sessions, (_, id) => {
    if (id !== sessionId) return {};
    return {
      dead: true,
      status: 'ended',
      working: false,
      recovering: false,
      recoveryFailed: {
        at: w.clock.now().toISOString(),
        reason: 'start_failed',
        retryable: false,
        error: facts.error ?? { code: 'device_store_lost', message: 'the device has no record of the session' },
        inputs,
      },
    };
  });
  sessions.input = (id, inputId, tx) => {
    const real = input(id, inputId, tx);
    const patch = id === sessionId ? facts.inputs?.[inputId] : undefined;
    return real && patch ? ({ ...real, ...patch } as typeof real) : real;
  };
  return sessionId;
}

describe('an advisor switches', () => {
  it('when the user asked: the next input goes to a new session, the brief first, recorded for the user', async () => {
    const t = await world('advisor');
    const { w, id } = t;
    await t.drain();
    const old = t.current();
    w.coordinators.switchWorkerSession(id, 'guide', 'user-1');
    expect(t.worker().switchRequested).toBe(true);
    expect(t.next()).toBe('requested');
    const now = '  Next: the refunds.\n';
    const seq = t.message(now);
    await w.settle();
    expect(t.sessions().map((s) => [s.n, s.endedReason, s.endedAt === null])).toEqual([
      [1, 'requested', false],
      [2, null, true],
    ]);
    expect(w.runner.of('stop', old)).toHaveLength(1);
    expect(t.worker()).toMatchObject({ name: 'guide', status: 'active', switchRequested: false });
    const first = await t.firstInput(t.current());
    expect(carried(first.text)).toEqual([now]);
    expect(count(first.text, now)).toBe(1);
    expect(briefOf(first.text)).toContain('This is a new session for you.');
    expect(w.sessions.input(t.current(), first.inputId)?.origin).toBe('coordinator_brief');
    expect(t.switches()).toMatchObject([
      {
        from: 'system',
        expects: null,
        content: { event: 'session_switched', who: 'guide', reason: 'requested', from: 1, to: 2 },
      },
    ]);
    expect(t.entry(seq)).toMatchObject({ inputSession: t.current(), inputId: first.inputId });
    await w.turn(id, { sessionId: t.current(), reply: 'Refunds planned.' });
    const reply = w
      .thread(id)
      .filter((e) => e.kind === 'worker.turn_end')
      .at(-1)!;
    expect(reply.links).toContain('E:' + seq);
  });

  // [tokens used, minutes since the observation, estimated] -> the switch (cache 60 minutes).
  const cases: [string, number | null, number, boolean, string | null][] = [
    ['over the low line, cache gone', 40_000, 61, false, 'cache_expired'],
    ['under the low line, cache gone', 20_000, 61, false, null],
    ['over the low line, cache warm', 40_000, 10, false, null],
    ['past the Router line', 130_257, 2, false, null],
    ['at the advisor line', 400_000, 10, false, null],
    ['over the advisor line', 400_001, 10, false, 'tokens'],
    ['cache expiry also applies to direct talk', 410_000, 61, false, 'cache_expired'],
    ['no observation', null, 0, false, null],
    ['an estimate', 410_000, 61, true, null],
  ];
  it.each(cases)('%s: nextInputSwitch says what sending does', async (_, used, minutes, estimated, reason) => {
    const t = await world('advisor');
    await t.drain();
    t.usage(t.current(), used, minutes, estimated);
    expect(t.next()).toBe(reason);
    t.message('More.');
    expect(t.sessions()).toHaveLength(reason ? 2 : 1);
    expect(t.sessions()[0]!.endedReason).toBe(reason);
    expect(t.switches().map((e) => e.content.reason)).toEqual(reason ? [reason] : []);
  });

  it('uses the same dispatch threshold for every window, even when its size is unknown', async () => {
    const t = await world('advisor');
    await t.drain();
    t.usage(t.current(), 400_000, 1, false, null);
    expect(t.next()).toBeNull();
    t.usage(t.current(), 400_001, 1, false, null);
    expect(t.next()).toBe('tokens');
    fc.assert(
      fc.property(fc.integer({ min: 16_000, max: 1_000_000 }), (window) => {
        t.usage(t.current(), Math.min(window, 400_000), 1, false, window);
        expect(t.next()).toBeNull();
        if (window > 400_000) {
          t.usage(t.current(), 400_001, 1, false, window);
          expect(t.next()).toBe('tokens');
        }
      }),
      { seed: 238, numRuns: 32 },
    );
    t.usage(t.current(), 200_000, 1, false, 258_400);
    t.message('More.');
    expect(t.sessions()).toHaveLength(1);
  });

  it('other roles ignore both usage and cache expiry', async () => {
    const t = await world();
    await t.drain();
    t.usage(t.current(), 400_000, 61);
    expect(t.next()).toBeNull();
    t.message('More.');
    expect(t.sessions()).toHaveLength(1);
  });

  const busy: [string, (t: World) => Promise<() => Promise<void>>][] = [
    [
      'in a turn',
      async ({ w, current, id }) => {
        const [input] = w.inputs(id, current());
        w.device.emitAll(current(), [...claude.taken(input!.inputId), claude.text('Working.')]);
        await w.settle();
        return async () => {};
      },
    ],
    ['given its input, no message yet', async () => async () => {}],
    [
      'its turn over, background tasks running',
      async ({ w, current, id }) => {
        await w.turn(id, { sessionId: current(), background: 1, reply: 'Started a build.' });
        await w.tick(6000);
        return async () => {
          w.device.emit(current(), claude.background(0));
          await w.tick(6000);
        };
      },
    ],
    [
      'queued to come back',
      async ({ w, current, id }) => {
        const [input] = w.inputs(id, current());
        w.device.emitAll(current(), [...claude.taken(input!.inputId), claude.text('Working.')]);
        await w.settle();
        w.runner.hold('start');
        w.device.crash();
        w.device.connect(w.sessions);
        await w.settle();
        return async () => {
          w.runner.release('start');
          await w.settle();
          await w.started(id, { sessionId: current() });
        };
      },
    ],
  ];
  it.each(busy)('not while %s: the input goes to the current session and the request stays', async (_, make) => {
    const t = await world('advisor');
    const free = await make(t);
    const before = t.current();
    t.w.coordinators.switchWorkerSession(t.id, 'guide', 'user-1');
    t.usage(before, 130_000, 61);
    expect(t.next()).toBeNull();
    t.message('During.');
    expect(t.sessions()).toHaveLength(1);
    expect(t.worker().switchRequested).toBe(true);
    await free();
    await t.drain(before);
    expect(t.next()).toBe('requested');
    t.message('After.');
    expect(t.sessions().map((s) => s.endedReason)).toEqual(['requested', null]);
  });

  it('not before the Thread has the reply of its last turn: the input goes to the current session; the next one carries the reply', async () => {
    const t = await world('advisor');
    const { w, id } = t;
    await t.drain();
    const old = t.current();
    const asked = t.message('Which connector?');
    w.hold();
    w.device.emitAll(old, claude.turn({ inputs: [t.entry(asked).inputId!], reply: 'Use the green connector.' }));
    await w.tick(6000);
    expect(w.sessions.get(old)).toMatchObject({ working: false, turnCount: 2 });
    w.coordinators.switchWorkerSession(id, 'guide', 'user-1');
    expect(t.next()).toBeNull();
    const during = t.message('Continue.');
    expect(t.sessions()).toHaveLength(1);
    expect(t.entry(during).inputSession).toBe(old);
    expect(t.worker().switchRequested).toBe(true);
    await w.release();
    expect(w.thread(id).filter((e) => e.content.reply === 'Use the green connector.')).toHaveLength(1);
    await t.drain(old);
    expect(t.next()).toBe('requested');
    t.message('Go on.');
    expect(t.sessions().map((s) => s.endedReason)).toEqual(['requested', null]);
    const first = await t.firstInput(t.current());
    expect(briefOf(first.text)).toContain('Use the green connector.');
  });

  it('only for an advisor that is there: refusals the host can tell apart; asking twice changes nothing', async () => {
    const t = await world('advisor');
    const { w, id } = t;
    t.call('open_worker', { name: 'coder', message: 'Build it.' });
    const refusal = (name: string) => {
      try {
        w.coordinators.switchWorkerSession(id, name, 'user-1');
      } catch (error) {
        return error instanceof CoordinatorsError ? [error.code, error.refusal] : String(error);
      }
      return null;
    };
    expect(refusal('coder')).toEqual(['not_allowed', 'switch_refused']);
    expect(refusal('nobody')).toEqual(['not_found', 'worker_not_found']);
    expect(refusal('guide')).toBeNull();
    expect(refusal('guide')).toBeNull();
    expect(t.worker().switchRequested).toBe(true);
    t.call('archive_worker', { name: 'coder' });
    expect(refusal('coder')).toEqual(['not_allowed', 'switch_refused']);
    w.coordinators.end(id);
    expect(refusal('guide')).toEqual(['not_allowed', 'coordinator_ended']);
  });
});

describe('a dead session is switched', () => {
  /** builder at work; the device dies; two messages wait (one with its Task, one with a path); its recovery cannot start. */
  async function lost(options: { hold?: boolean; restart?: 'before' | 'after' } = {}) {
    const t = await world();
    const { w, id } = t;
    const old = t.current();
    const [input] = w.inputs(id, old);
    w.device.emitAll(old, [...claude.taken(input!.inputId), claude.text('Working.')]);
    await w.settle();
    w.device.crash();
    const withTask = t.message('Build the cart.', 'T1');
    const withPath = t.message('  Use /work/app/notes/cart.md as written.  ');
    const texts = [withTask, withPath].map((seq) => w.sessions.inputText(old, t.entry(seq).inputId!)!);
    expect(texts).toEqual([
      workerMessage('Build the cart.', { n: 1, title: 'Cart', content: 'Build the cart page with quantities.' }),
      '  Use /work/app/notes/cart.md as written.  ',
    ]);
    w.runner.next('start', fail('cwd_not_found', 'gone'));
    if (options.restart === 'after') w.runner.hold('start');
    if (options.restart === 'before') w.breakWrites();
    if (options.hold) w.hold();
    w.device.connect(w.sessions);
    await w.settle();
    return { ...t, old, withTask, withPath, texts };
  }

  it('when it cannot come back: the messages not delivered go to a new session after the brief, once each', async () => {
    const t = await lost();
    const { w, id, old } = t;
    expect(w.sessions.get(old)).toMatchObject({ dead: true, recoveryFailed: { retryable: false } });
    expect(t.sessions().map((s) => [s.n, s.endedReason])).toEqual([
      [1, 'dead'],
      [2, null],
    ]);
    const first = await t.firstInput(t.current());
    expect(carried(first.text)).toEqual(t.texts);
    for (const text of t.texts) expect(count(first.text, text.trim())).toBe(1);
    expect(first.text).not.toContain('Continue.');
    expect(w.sessions.input(t.current(), first.inputId)?.origin).toBe('coordinator_brief');
    expect(w.thread(id).filter((e) => e.content.event === 'recovery_failed')).toEqual([]);
    expect(t.switches()).toMatchObject([
      {
        expects: 'info',
        to: 'router',
        links: ['builder'],
        content: { who: 'builder', reason: 'dead', from: 1, to: 2, error: { message: 'gone' } },
      },
    ]);
    for (const seq of [t.withTask, t.withPath])
      expect(t.entry(seq)).toMatchObject({ inputSession: t.current(), inputId: first.inputId });
    await w.turn(id, { sessionId: t.current(), reply: 'Built.' });
    const reply = w
      .thread(id)
      .filter((e) => e.kind === 'worker.turn_end')
      .at(-1)!;
    expect(reply.links).toEqual(expect.arrayContaining(['E:' + t.withTask, 'E:' + t.withPath]));
    expect(w.batches(id).at(-1)!.text).toContain('moved from session 1 to session 2');
  });

  it('when the device has no record of it (the proxy speaks for it), one of the two only a command: the same', async () => {
    const t = await world();
    const { w, id } = t;
    await t.drain();
    const old = t.current();
    w.device.disconnect();
    const withTask = t.message('Build the cart.', 'T1');
    const command = t.message('  Use /work/app/notes/cart.md as written.  ');
    const ids = [withTask, command].map((seq) => t.entry(seq).inputId!);
    const texts = ids.map((input) => w.sessions.inputText(old, input)!);
    // What the proxy reports: ended lost, then recovery_failed (start_failed, not retryable), the commands listed.
    dies(t, ids, {
      inputs: { [ids[0]!]: { delivery: 'failed' }, [ids[1]!]: { delivery: 'failed', item: null } },
    });
    await w.inject(old, 'recovery_failed', {
      at: w.clock.now().toISOString(),
      reason: 'start_failed',
      retryable: false,
      error: { code: 'device_store_lost' },
      inputs: ids,
    });
    w.device.connect(w.sessions);
    await w.settle();
    expect(t.sessions().map((s) => s.endedReason)).toEqual(['dead', null]);
    const first = await t.firstInput(t.current());
    expect(carried(first.text)).toEqual(texts);
    for (const text of texts) expect(count(first.text, text.trim())).toBe(1);
    expect(t.switches()).toMatchObject([
      { expects: 'info', content: { reason: 'dead', error: { code: 'device_store_lost' } } },
    ]);
    await w.turn(id, { sessionId: t.current(), reply: 'Built.' });
    const reply = w
      .thread(id)
      .filter((e) => e.kind === 'worker.turn_end')
      .at(-1)!;
    expect(reply.links).toEqual(expect.arrayContaining(['E:' + withTask, 'E:' + command]));
  });

  it('when the Router sends before the event arrives: its message goes after those, and the late event does nothing', async () => {
    const t = await lost({ hold: true });
    const { w } = t;
    expect(t.sessions()).toHaveLength(1);
    expect(t.next()).toBe('dead');
    const now = t.message('And the totals.');
    expect(t.sessions()).toHaveLength(2);
    await w.release();
    expect(t.sessions()).toHaveLength(2);
    expect(t.switches()).toHaveLength(1);
    const first = await t.firstInput(t.current());
    expect(carried(first.text)).toEqual([...t.texts, 'And the totals.']);
    expect(count(first.text, 'And the totals.')).toBe(1);
    expect(t.entry(now).inputId).toBe(first.inputId);
  });

  it.each(['before', 'after'] as const)(
    'when the server restarts %s the switch commits: one new session, each message sent once',
    async (when) => {
      const t = await lost({ restart: when });
      const { w, id } = t;
      expect(t.sessions()).toHaveLength(when === 'before' ? 1 : 2);
      w.restart();
      await w.settle();
      if (when === 'after') w.runner.release('start');
      await w.settle();
      expect(t.sessions()).toHaveLength(2);
      const first = await t.firstInput(t.current());
      expect(w.inputs(id, t.current())).toHaveLength(1);
      const everything = w.runner.of('send').map((c) => String((c.payload as { text: string }).text));
      for (const text of t.texts) expect(everything.filter((s) => s.includes(text.trim()))).toHaveLength(1);
      expect(carried(first.text)).toEqual(t.texts);
      expect(t.switches()).toHaveLength(1);
    },
  );

  it('once: a new session that does not start is for the Router, and its next message switches again', async () => {
    const t = await world();
    const { w, id } = t;
    const [input] = w.inputs(id, t.current());
    w.device.emitAll(t.current(), [...claude.taken(input!.inputId), claude.text('Working.')]);
    await w.settle();
    w.runner.next('start', fail('cwd_not_found', 'gone'));
    w.runner.next('start', fail('cwd_not_found', 'gone again'));
    w.device.crash();
    w.device.connect(w.sessions);
    await w.settle();
    expect(t.sessions().map((s) => s.endedReason)).toEqual(['dead', null]);
    const failed = w.thread(id).filter((e) => e.content.event === 'start_failed');
    expect(failed).toMatchObject([{ expects: 'act', content: { workerSession: t.current() } }]);
    expect(w.batches(id).at(-1)!.text).toContain('Your next message to this Worker starts a new session for it');
    await w.tick(60_000);
    expect(t.sessions()).toHaveLength(2);
    expect(t.next()).toBe('dead');
    t.message('Try again.');
    expect(t.sessions().map((s) => s.endedReason)).toEqual(['dead', 'dead', null]);
  });

  it('when it never started, whatever its role: the next message goes to a new session and it is no longer in error', async () => {
    const t = await world();
    const { w, id } = t;
    w.runner.next('start', fail('cwd_not_found', 'gone'));
    t.call('open_worker', { name: 'checker', role: 'verify', message: 'Verify the cart.' });
    await w.settle();
    const state = () => w.coordinators.worker(id, 'checker')!.state;
    expect(state()).toMatchObject({ state: 'error', reason: { kind: 'start_failed', returnsOnMessage: true } });
    expect(w.coordinators.nextInputSwitch(id, 'checker')).toBe('dead');
    t.call('message_worker', { name: 'checker', message: 'Verify the cart now.' });
    expect(state()!.state).not.toBe('error');
    const rows = w.coordinators.worker(id, 'checker')!.sessions;
    expect(rows.map((s) => s.endedReason)).toEqual(['dead', null]);
  });

  it('carries only the Router’s messages: not the first input, nor one whose result is unknown, nor one of nobody', async () => {
    const t = await world();
    const { w, id } = t;
    await t.drain();
    const old = t.current();
    const first = t.entry(t.opened).inputId!;
    const known = t.message('Known.');
    const unknown = t.message('Unknown.');
    const knownId = t.entry(known).inputId!;
    const unknownId = t.entry(unknown).inputId!;
    dies(t, [first, knownId, unknownId, 'input-of-nobody'], {
      inputs: {
        [first]: { delivery: 'failed' },
        [knownId]: { delivery: 'failed' },
        [unknownId]: { delivery: 'unknown' },
      },
    });
    await w.inject(old, 'recovery_failed', {
      at: w.clock.now().toISOString(),
      reason: 'start_failed',
      retryable: false,
      error: { code: 'device_store_lost' },
      inputs: [first, knownId, unknownId, 'input-of-nobody'],
    });
    const fresh = t.current();
    expect(fresh).not.toBe(old);
    const text = (await t.firstInput(fresh)).text;
    expect(carried(text)).toEqual(['Known.']);
    expect(count(text, 'Plan the payments.')).toBe(1);
    expect(t.entry(t.opened).inputSession).toBe(fresh);
    expect(t.entry(known).inputSession).toBe(fresh);
    expect(t.entry(unknown).inputSession).toBe(old);
    expect(w.logs.some((l) => l.fields?.inputId === 'input-of-nobody')).toBe(true);
  });

  it('replays the same follow-up without restoring its task hint when two sessions are lost', async () => {
    const t = await world();
    const { w, id } = t;
    const assigned = t.message('Build it.', 'T1');
    await w.settle();
    w.device.emitAll(t.current(), claude.taken(t.entry(assigned).inputId!));
    await w.settle();
    const words = '  Keep the quantities.  ';
    const seq = t.message(words, 'T1');
    const original = w.sessions.inputText(t.current(), t.entry(seq).inputId!);
    for (let i = 0; i < 2; i++) {
      const input = t.entry(seq).inputId!;
      const old = dies(t, [input], { inputs: { [input]: { delivery: 'failed' } } });
      await w.inject(old, 'recovery_failed', {
        at: w.clock.now().toISOString(),
        reason: 'start_failed',
        retryable: false,
        error: { code: 'device_store_lost' },
        inputs: [input],
      });
      const first = await t.firstInput(t.current());
      expect(briefOf(first.text)).toContain('Build the cart page with quantities.');
      expect(carried(first.text)).toEqual([original]);
    }
    expect(original).toBe(words);
  });

  it('carries again what followed the last brief when that brief is lost too, as sent and once, not the brief', async () => {
    const t = await world('advisor');
    const { w, id } = t;
    await t.drain();
    t.message('First pass.', 'T1');
    await w.settle();
    await t.drain();
    w.coordinators.switchWorkerSession(id, 'guide', 'user-1');
    // Longer than the brief's budget: as history it would be cut to a line.
    const words = 'Prepare the report.\n' + 'x'.repeat(41_000) + '\nSend it only to the owner.';
    const after = t.message(words, 'T1');
    const second = t.current();
    const brief = t.entry(after).inputId!;
    dies(t, [brief], { inputs: { [brief]: { delivery: 'failed' } } });
    await w.inject(second, 'recovery_failed', {
      at: w.clock.now().toISOString(),
      reason: 'start_failed',
      retryable: false,
      error: { code: 'device_store_lost' },
      inputs: [brief],
    });
    expect(t.sessions()).toHaveLength(3);
    const first = await t.firstInput(t.current());
    expect(carried(first.text)).toEqual([
      workerMessage(words, { n: 1, title: 'Cart', content: 'Build the cart page with quantities.' }),
    ]);
    expect(count(first.text, 'Send it only to the owner.')).toBe(1);
    expect(carried(first.text)[0]).toContain('T1: Cart');
    expect(carried(first.text)[0]).not.toContain('Build the cart page with quantities.');
    expect(briefOf(first.text)).not.toMatch(new RegExp(`id="E:${after}"`));
    expect(t.entry(after)).toMatchObject({ inputSession: t.current(), inputId: first.inputId });
  });

  it('marks a message not delivered whose words are gone with the command (after 30 days), from the dead session', async () => {
    const t = await world();
    const { w, id } = t;
    const lostSeq = t.message('Check the green connector.');
    const lost = t.entry(lostSeq).inputId!;
    const old = dies(t, [lost]);
    const sessions = w.host.sessions!;
    const { input, inputText } = sessions;
    sessions.input = (sid, key, tx) => (sid === old && key === lost ? undefined : input(sid, key, tx));
    sessions.inputText = (sid, key, tx) => (sid === old && key === lost ? undefined : inputText(sid, key, tx));
    t.message('Continue.');
    expect(t.sessions()).toHaveLength(2);
    const first = await t.firstInput(t.current());
    expect(first.text).toMatch(new RegExp(`id="E:${lostSeq}"[^>]*delivered="no"`));
    expect(carried(first.text)).toEqual(['Continue.']);
    expect(t.entry(lostSeq).inputSession).toBe(old);
  });
});

for (const role of [undefined, 'advisor'] as const) {
  it('snapshots background on open and replacement, reuses it on recovery: ' + (role ?? 'builder'), async () => {
    let calls = 0;
    const t = await world(role, (_, who) => '@' + who + ++calls);
    const { w, id } = t;
    const sid = t.current();
    const prompts = (session: string) =>
      w.runner
        .of('start', session)
        .map(({ payload }) => (payload as { systemAppend: string }).systemAppend.match(/@worker\d/g));
    expect(prompts(sid)).toEqual([['@worker1']]);
    w.device.emitAll(sid, [...claude.taken(w.inputs(id, sid)[0]!.inputId), claude.text('working')]);
    await w.settle();
    w.device.crash();
    w.device.connect(w.sessions);
    await w.settle();
    await w.started(id, { sessionId: sid });
    expect(prompts(sid)).toEqual([['@worker1'], ['@worker1']]);
    dies(t, []);
    t.message('continue');
    await w.settle();
    await t.firstInput(t.current());
    expect(prompts(t.current())).toEqual([['@worker2']]);
    expect(calls).toBe(2);
  });
}
