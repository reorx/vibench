import { describe, expect, it } from '@vibench/test-kit';
import { crdNotices, type EntryRow } from '../src/schema.ts';
import { insertEntry, type NewEntry } from '../src/store.ts';
import { CoordinatorsError } from '../src/index.ts';
import { directWorld } from './support/direct.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { type Scripted, type Seam, scripted, seam, type WorldOptions } from './support/world.ts';

// The user stops the batch the Router is on (kb/plans/2026-12-23-router-interrupt/index.md): the batch ends
// interrupted, is not sent again, and what it left goes with the next one. The numbers in the names are the plan's
// acceptance criteria. The first half runs on both runs of the Router.

const MIN = 60_000;
const STATUS = { goal: 'a shop', summary: 'nothing yet', next: 'the cart', title: 'Shop' };

type Kind = 'harness' | 'scripted';

/** The test plays the Router the same way on both runs. */
interface Play {
  w: Seam | Scripted;
  id: string;
  say(text: string): Promise<number>;
  /** An entry of another origin for the Router (a Worker's reply, a clock's record). */
  add(entry: Partial<NewEntry>): Promise<number>;
  stop(batch?: number): { interrupting: boolean };
  call(tool: string, args?: unknown): ReturnType<Seam['call']>;
  /** The interrupts sent to the Router's sessions so far. */
  interrupts(): number;
  /** The turn ends interrupted. */
  stopped(): Promise<void>;
  reply(text: string): Promise<void>;
  /** The text of the last attempt sent. */
  sent(): string;
}

async function play(kind: Kind, options: WorldOptions = {}): Promise<Play> {
  const w = kind === 'harness' ? await seam(options) : await scripted(options);
  const id = w.create();
  const on = (harness: (w: Seam) => unknown, script: (w: Scripted) => unknown) =>
    'router' in w ? script(w) : harness(w);
  const open = (w: Scripted) => w.router.unplayed().at(-1)!;
  return {
    w,
    id,
    async say(text) {
      const seq = w.say(id, text);
      await w.settle();
      return seq;
    },
    async add(entry) {
      const seq = put(w, id, entry);
      await w.tick();
      return seq;
    },
    stop: (batch = w.batches(id).at(-1)!.n) => w.coordinators.interruptRouter(id, batch),
    call: (tool, args = {}) => ('router' in w ? w.call(w.router.sent.at(-1)!, tool, args) : w.call(id, tool, args)),
    interrupts: () => ('router' in w ? w.router.interrupts.length : w.runner.of('interrupt').length),
    async stopped() {
      await on(
        (h) => h.turn(id, { end: 'interrupted' }),
        (s) => s.router.play({ end: { failed: 'interrupted', sawTurnEnd: true } }, open(s)),
      );
      await w.settle();
    },
    async reply(text) {
      await on(
        (h) => h.turn(id, { reply: text }),
        (s) => s.router.play({ end: { replied: text } }, open(s)),
      );
      await w.settle();
    },
    sent: () => w.attempts(id).at(-1)!.text,
  };
}

function put(w: Seam | Scripted, id: string, entry: Partial<NewEntry>): number {
  return insertEntry(w.db, id, {
    at: w.clock.now().toISOString(),
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: 'act',
    links: [],
    content: { text: 'something to act on' },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
    ...entry,
  });
}

/** A Router at work on the user's first words, its session running. */
async function working(kind: Kind, options: WorldOptions = {}) {
  const p = await play(kind, options);
  const seq = await p.say('rebuild the search index at every release');
  if (!('router' in p.w)) await p.w.started(p.id);
  return { ...p, seq };
}

const records = (p: Pick<Play, 'w' | 'id'>) =>
  p.w.thread(p.id).filter((entry) => entry.content.event === 'router_interrupted');
const events = (p: Pick<Play, 'w' | 'id'>) => p.w.thread(p.id).map((entry) => entry.content.event ?? entry.kind);
const state = (p: Pick<Play, 'w' | 'id'>) => p.w.coordinator(p.id).routerState;
const notices = (p: Pick<Play, 'w' | 'id'>) =>
  p.w.db
    .select()
    .from(crdNotices)
    .all()
    .map((row) => row.event);
const inBatch = (p: Pick<Play, 'w' | 'id'>, seq: number) =>
  p.w.thread(p.id).find((entry: EntryRow) => entry.seq === seq)!.inBatch;
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof CoordinatorsError) return { code: error.code, refusal: error.refusal };
    throw error;
  }
  throw new Error('not refused');
};

for (const kind of ['harness', 'scripted'] as const) {
  describe(`the user stops the Router (${kind})`, () => {
    it('1: words waiting go in a new batch as soon as the turn is over; the old one is interrupted, not sent again', async () => {
      const p = await working(kind);
      const next = await p.say('only when the schema changes');
      expect(p.stop()).toEqual({ interrupting: true });
      await p.w.settle();
      expect(p.interrupts()).toBe(1);
      // Asked, not over: the end is the turn's to say.
      expect(state(p)).toBe('processing');
      expect(p.w.batches(p.id)).toHaveLength(1);
      expect(p.w.coordinator(p.id).routerInterrupt).toMatchObject({ batch: 1, sentAt: expect.any(String) });
      await p.stopped();
      expect(p.w.batches(p.id).map((batch) => batch.state)).toEqual(['interrupted', 'processing']);
      expect(p.w.attempts(p.id)).toMatchObject([
        { batch: 1, outcome: 'interrupted', sawTurnEnd: true },
        { batch: 2, via: 'deliver', outcome: null },
      ]);
      expect(p.w.coordinator(p.id)).toMatchObject({ routerInterrupt: null, routerHoldUntil: null });
      expect(records(p)).toMatchObject([
        {
          expects: 'info',
          to: 'router',
          from: 'system',
          inBatch: 2,
          content: { batch: 1, words: [p.seq], calls: [], left: [] },
        },
      ]);
      expect(inBatch(p, next)).toBe(2);
      expect(p.sent()).toContain('only when the schema changes');
      expect(p.sent()).toContain(`E:${p.seq}`);
    });

    it('2: two messages and a Worker’s reply waiting go together, each once', async () => {
      const p = await working(kind);
      const first = await p.say('one more thing');
      const act = await p.add({ content: { text: 'a reply from a Worker' } });
      const second = await p.say('and another');
      p.stop();
      await p.stopped();
      expect([first, act, second].map((seq) => inBatch(p, seq))).toEqual([2, 2, 2]);
      for (const words of ['one more thing', 'a reply from a Worker', 'and another'])
        expect(p.sent().split(words)).toHaveLength(2);
      await p.reply('ok');
      expect(state(p)).toBe('idle');
      expect(p.w.batches(p.id)).toHaveLength(2);
    });

    it('3: nothing said: no batch for five minutes even with something to act on, then that, not the words again', async () => {
      const p = await working(kind);
      p.stop();
      await p.stopped();
      expect(state(p)).toBe('idle');
      expect(p.w.coordinator(p.id).routerHoldUntil).toBe(new Date(p.w.clock.at + 5 * MIN).toISOString());
      const [record] = records(p);
      // The record waits, but is none of the messages the page says are waiting.
      expect(p.w.coordinators.threadState(p.id)).toMatchObject({ pendingCount: 0, stableSeq: record!.seq - 1 });
      const act = await p.add({ content: { text: 'a reply from a Worker' } });
      expect(p.w.coordinators.threadState(p.id)).toMatchObject({ pendingCount: 1, stableSeq: record!.seq - 1 });
      await p.w.tick(5 * MIN - 1_000);
      expect(p.w.batches(p.id)).toHaveLength(1);
      await p.w.tick(1_000);
      expect(p.w.batches(p.id).map((batch) => batch.state)).toEqual(['interrupted', 'processing']);
      expect(inBatch(p, act)).toBe(2);
      expect(p.sent()).not.toContain('rebuild the search index');
      expect(p.sent()).toContain(`do not go on with E:${p.seq}`);
      expect(p.w.coordinator(p.id).routerHoldUntil).toBeNull();
    });

    it('3: nothing said and nothing to do: it stays idle after the five minutes', async () => {
      const p = await working(kind);
      p.stop();
      await p.stopped();
      await p.w.tick(6 * MIN);
      expect(p.w.batches(p.id)).toHaveLength(1);
      expect(state(p)).toBe('idle');
      // As usual from then on.
      await p.add({});
      expect(p.w.batches(p.id)).toHaveLength(2);
    });

    it('4: words within the five minutes go at once, with what waited', async () => {
      const p = await working(kind);
      p.stop();
      await p.stopped();
      const act = await p.add({});
      await p.w.tick(2 * MIN);
      expect(p.w.batches(p.id)).toHaveLength(1);
      const next = await p.say('only when the schema changes');
      expect([act, next].map((seq) => inBatch(p, seq))).toEqual([2, 2]);
      await p.reply('ok');
      await p.add({});
      expect(p.w.batches(p.id)).toHaveLength(3);
    });

    it('5: from the request on this batch writes nothing more, reads as before; the next batch writes', async () => {
      const p = await working(kind);
      expect(p.call('write_status', STATUS).ok).toBe(true);
      p.stop();
      const before = p.w.coordinator(p.id).summary;
      expect(p.call('write_status', { summary: 'too late' })).toEqual({
        ok: false,
        reason: 'The user stopped this turn. Do nothing more and end it now.',
      });
      expect(p.w.coordinator(p.id).summary).toBe(before);
      expect(p.w.thread(p.id).at(-1)).toMatchObject({ kind: 'router.call', rejected: true });
      expect(p.call('read_status').ok).toBe(true);
      await p.say('go on');
      await p.stopped();
      expect(p.call('write_status', { summary: 'in time' }).ok).toBe(true);
    });

    it('6: what else the batch had goes with the next one, through one interruption after another', async () => {
      const p = await play(kind);
      const words = await p.say('look at this');
      if (!('router' in p.w)) await p.w.started(p.id);
      await p.reply('ok');
      const act = await p.add({ content: { text: 'a reply from a Worker' } });
      p.stop();
      await p.stopped();
      // It wakes the Router once the wait for the user is over.
      expect(records(p)).toMatchObject([{ expects: 'act', links: [`E:${act}`], content: { words: [], left: [act] } }]);
      const more = await p.say('not now');
      p.stop();
      await p.stopped();
      expect(records(p)[1]).toMatchObject({
        expects: 'act',
        links: [`E:${act}`],
        content: { batch: 3, words: [more], left: [act] },
      });
      const last = await p.say('now');
      expect(p.sent()).toContain(`Still to handle from that turn: E:${act}.`);
      p.stop();
      await p.stopped();
      expect(records(p)[2]!.content).toMatchObject({ words: [more, last], left: [act] });
      expect(records(p)[2]!.content.words).not.toContain(words);
      await p.w.tick(5 * MIN);
      await p.reply('handled');
      await p.w.tick(5 * MIN);
      expect(state(p)).toBe('idle');
      expect(p.w.batches(p.id).map((batch) => batch.state)).toEqual([
        'done',
        'interrupted',
        'interrupted',
        'interrupted',
        'done',
      ]);
    });

    it('7: the calls that took effect are listed for the next batch, the refused and the reads are not', async () => {
      const p = await working(kind);
      expect(p.call('write_status', STATUS).ok).toBe(true);
      const call = p.w.thread(p.id).at(-1)!.seq;
      p.call('read_status');
      p.call('record_decision', {});
      p.stop();
      p.call('write_status', { summary: 'too late' });
      await p.stopped();
      expect(records(p)[0]!.content).toMatchObject({ calls: [call] });
      await p.say('go on');
      expect(p.sent()).toContain(`These calls took effect: E:${call} write_status.`);
    });

    it('8: no retry, no error on the Thread, nobody told', async () => {
      const p = await working(kind);
      p.stop();
      await p.stopped();
      for (let i = 0; i < 4; i++) await p.w.tick(MIN);
      expect(p.w.attempts(p.id)).toHaveLength(1);
      expect(events(p)).toEqual(['user.message', 'router_interrupted']);
      expect(notices(p)).toEqual([]);
    });

    it('8: a turn interrupted by nobody’s request is still tried again', async () => {
      const p = await working(kind);
      await p.stopped();
      expect(state(p)).toBe('stopped');
      await p.w.tick(1_000);
      expect(p.w.attempts(p.id)).toHaveLength(2);
    });

    it('10: the turn was over first: its reply as usual, the words waiting go on', async () => {
      const p = await working(kind);
      await p.say('only when the schema changes');
      p.stop();
      await p.reply('done already');
      expect(p.w.batches(p.id).map((batch) => batch.state)).toEqual(['done', 'processing']);
      expect(p.w.thread(p.id).filter((entry) => entry.kind === 'router.turn_end')).toHaveLength(1);
      expect(records(p)).toEqual([]);
      expect(p.w.coordinator(p.id)).toMatchObject({ routerInterrupt: null, routerHoldUntil: null });
      // The late click changes nothing.
      expect(p.stop(1)).toEqual({ interrupting: false });
      expect(p.call('write_status', STATUS).ok).toBe(true);
    });

    it('a turn that gave up because its writes were refused is interrupted, whatever it says at the end', async () => {
      const p = await working(kind);
      p.stop();
      p.call('write_status', STATUS);
      await p.reply('Stopped as asked.');
      expect(p.w.batches(p.id).map((batch) => batch.state)).toEqual(['interrupted']);
      expect(records(p)).toHaveLength(1);
    });

    it('asked twice is asked once', async () => {
      const p = await working(kind);
      p.stop();
      const asked = p.w.coordinator(p.id).routerInterrupt;
      p.w.clock.advance(1_000);
      expect(p.stop()).toEqual({ interrupting: true });
      await p.w.settle();
      expect(p.w.coordinator(p.id).routerInterrupt).toEqual(asked);
      expect(p.interrupts()).toBe(1);
    });

    it('not over in 15 seconds: a new session with a brief, and a record of the switch', async () => {
      const p = await working(kind);
      await p.say('only when the schema changes');
      p.stop();
      await p.w.settle();
      await p.w.tick(15_000);
      expect(p.w.batches(p.id)).toHaveLength(1);
      await p.w.tick(1_000);
      expect(p.w.batches(p.id).map((batch) => batch.state)).toEqual(['interrupted', 'processing']);
      expect(p.w.attempts(p.id)).toMatchObject([
        { outcome: 'interrupted', sawTurnEnd: false },
        { via: 'replace', routerSession: 2 },
      ]);
      expect(p.sent()).toContain('rebuild the search index at every release');
      expect(p.w.thread(p.id).filter((entry) => entry.content.event === 'session_switched')).toMatchObject([
        { expects: null, content: { who: 'router', reason: 'interrupted', from: 1, to: 2 } },
      ]);
    });

    it('nothing to stop: over already is no error, waiting or stopped is refused, ended too', async () => {
      const p = await play(kind);
      expect(p.stop(1)).toEqual({ interrupting: false });
      await p.say('hello');
      if (!('router' in p.w)) await p.w.started(p.id);
      expect(p.stop(7)).toEqual({ interrupting: false });
      await p.stopped();
      expect(state(p)).toBe('stopped');
      expect(refusal(() => p.stop(1))).toEqual({ code: 'not_allowed', refusal: 'router_not_processing' });
      p.w.coordinators.end(p.id);
      expect(refusal(() => p.stop(1))).toMatchObject({ refusal: 'coordinator_ended' });
    });

    it('ended before it stopped: reopened, the batch is not done again', async () => {
      const p = await working(kind);
      p.stop();
      p.w.coordinators.end(p.id);
      expect(p.w.batches(p.id).map((batch) => batch.state)).toEqual(['interrupted']);
      expect(p.w.coordinator(p.id)).toMatchObject({ routerInterrupt: null, routerHoldUntil: null });
      p.w.coordinators.reopen(p.id);
      await p.w.settle();
      await p.w.tick(6 * MIN);
      expect(p.w.batches(p.id)).toHaveLength(1);
      expect(state(p)).toBe('idle');
      await p.say('hello again');
      // Its session was stopped in the middle of a turn.
      expect(p.w.attempts(p.id)[1]).toMatchObject({ batch: 2, via: 'replace' });
    });

    it('reminders of what the stopped batch had come after the next one', async () => {
      const p = await play(kind);
      await p.say('hello');
      if (!('router' in p.w)) await p.w.started(p.id);
      await p.reply('hi');
      put(p.w, p.id, {
        kind: 'user.answer',
        from: 'user',
        to: 'router',
        expects: 'reply',
        links: ['Q1'],
        content: { answers: [{ n: 1, text: 'yes' }] },
      });
      await p.w.tick();
      p.stop();
      await p.stopped();
      await p.w.tick(5 * MIN);
      const before = notices(p).length;
      await p.reply('thank you');
      // The answer was the user's: they are told of the reply to it as they would have been.
      expect(notices(p).slice(before)).toEqual(['reply']);
    });
  });
}

describe('who ends the wait for the user', () => {
  it('an answer does; words to a Worker and a file only shelved do not', async () => {
    const t = await directWorld();
    t.w.say(t.id, 'hello');
    await t.w.settle();
    t.w.coordinators.interruptRouter(t.id, t.w.batches(t.id).at(-1)!.n);
    t.router.play({ end: { failed: 'interrupted', sawTurnEnd: true } }, t.router.unplayed()[0]!);
    await t.w.settle();
    const batches = t.w.batches(t.id).length;
    t.w.say(t.id, '@notes translate the second paragraph');
    put(t.w, t.id, {
      kind: 'user.message',
      from: 'user',
      to: 'router',
      expects: 'info',
      content: { text: '' },
    });
    await t.reply('Second one done.');
    await t.w.tick(MIN);
    expect(t.w.batches(t.id)).toHaveLength(batches);
    put(t.w, t.id, {
      kind: 'user.answer',
      from: 'user',
      to: 'router',
      expects: 'reply',
      links: ['Q1'],
      content: { answers: [{ n: 1, text: 'yes' }] },
    });
    await t.w.tick(1_000);
    expect(t.w.batches(t.id)).toHaveLength(batches + 1);
    expect(t.turnEnds().at(-1)!.inBatch).toBe(batches + 1);
  });

  it('files still on their way: it stops, then waits for them; they go once they are there', async () => {
    const device = new FakeDeviceFiles();
    const files = new FakeFiles();
    const t = await directWorld({ deviceFiles: device, files });
    t.w.say(t.id, 'hello');
    await t.w.settle();
    device.hold('deliver');
    const seq = t.w.coordinators.say(t.id, 'as in this picture', { attachments: [files.keep(t.id, 'a.md', 'bytes')] });
    t.w.coordinators.interruptRouter(t.id, t.w.batches(t.id).at(-1)!.n);
    t.router.play({ end: { failed: 'interrupted', sawTurnEnd: true } }, t.router.unplayed()[0]!);
    await t.w.settle();
    expect(t.entry(seq).inBatch).toBeNull();
    device.release('deliver');
    await t.w.settle();
    expect(t.entry(seq).inBatch).toBe(t.w.batches(t.id).at(-1)!.n);
  });
});

describe('8: whatever became of a batch asked to stop, it is over', () => {
  const ends: Record<string, (w: Scripted) => void> = {
    'its session is lost': (w) => w.router.play({ end: { failed: 'session_lost' } }),
    'its turn ends in an error': (w) => w.router.play({ end: { failed: 'turn_error', sawTurnEnd: true } }),
    'it hits the usage limit': (w) => w.router.play({ end: { failed: 'usage_limit', sawTurnEnd: true } }),
    'nobody knows whether it arrived': (w) => w.router.play({ end: { uncertain: true } }),
    'its session does not start': (w) => w.router.play({ end: { failed: 'start_failed' } }),
  };
  for (const [name, end] of Object.entries(ends))
    it(name, async () => {
      const p = await working('scripted');
      p.stop();
      end(p.w as Scripted);
      await p.w.settle();
      expect(p.w.batches(p.id).map((batch) => batch.state)).toEqual(['interrupted']);
      expect(state(p)).toBe('idle');
      for (let i = 0; i < 4; i++) await p.w.tick(MIN);
      expect(p.w.attempts(p.id)).toHaveLength(1);
      expect(events(p)).toEqual(['user.message', 'router_interrupted']);
      expect(notices(p)).toEqual([]);
      const { sawTurnEnd } = p.w.attempts(p.id)[0]!;
      await p.say('go on');
      // Whether the old session still has that turn on hand is only known when its end was seen.
      expect(p.w.attempts(p.id)[1]!.via).toBe(sawTurnEnd ? 'deliver' : 'replace');
    });
});

describe('on the sessions package', () => {
  /** The Router's first session is not running yet. */
  async function starting() {
    const w = await seam();
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    return { w, id };
  }

  it('9: asked while the session starts: the interrupt goes once it runs', async () => {
    const { w, id } = await starting();
    expect(w.coordinators.interruptRouter(id, 1)).toEqual({ interrupting: true });
    await w.settle();
    expect(w.runner.of('interrupt')).toHaveLength(0);
    expect(w.coordinator(id).routerInterrupt).toMatchObject({ batch: 1, sentAt: null });
    await w.tick(20_000);
    // Not sent yet: the 15 seconds have not begun.
    expect(w.coordinator(id).routerState).toBe('processing');
    await w.started(id);
    expect(w.runner.of('interrupt')).toHaveLength(1);
    expect(w.runner.order(w.current(id)).slice(-2)).toEqual([expect.stringMatching(/^send:/), 'interrupt']);
    await w.turn(id, { end: 'interrupted' });
    expect(w.batches(id)).toMatchObject([{ state: 'interrupted' }]);
  });

  it('the device away: it says it is stopping, the time away is not counted, it stops when the device is back', async () => {
    const w = await seam({ offlineGraceMs: 1_000 });
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    await w.started(id);
    w.device.disconnect();
    w.coordinators.interruptRouter(id, 1);
    await w.settle();
    for (let i = 0; i < 5; i++) await w.tick(10_000);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'processing', routerInterrupt: { batch: 1 } });
    w.device.connect(w.sessions);
    await w.settle();
    await w.tick(10_000);
    expect(w.runner.of('interrupt')).toHaveLength(1);
    expect(w.batches(id)).toMatchObject([{ state: 'processing' }]);
    await w.turn(id, { end: 'interrupted' });
    expect(w.batches(id)).toMatchObject([{ state: 'interrupted' }]);
  });

  it('the words never left for the device: it stops once the device is back', async () => {
    const w = await seam({ offlineGraceMs: 1_000 });
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    await w.started(id);
    await w.turn(id, { reply: 'hi' });
    w.device.disconnect();
    w.say(id, 'go');
    await w.settle();
    w.coordinators.interruptRouter(id, 2);
    await w.tick(5_000);
    expect(w.coordinator(id)).toMatchObject({ routerState: 'waiting', routerReason: { code: 'device_offline' } });
    expect(w.coordinator(id).routerInterrupt).toMatchObject({ batch: 2 });
    await w.tick(60_000);
    w.device.connect(w.sessions);
    await w.settle();
    await w.tick(1_000);
    expect(w.coordinator(id).routerState).toBe('processing');
    expect(w.runner.of('interrupt')).toHaveLength(1);
    await w.turn(id, { end: 'interrupted' });
    expect(w.batches(id).at(-1)).toMatchObject({ state: 'interrupted' });
    expect(w.attempts(id)).toHaveLength(2);
  });

  it('the server restarts between the request and the interrupt: it goes after the restart', async () => {
    const { w, id } = await starting();
    w.coordinators.interruptRouter(id, 1);
    w.restart();
    await w.settle();
    await w.started(id);
    await w.tick(1_000);
    expect(w.runner.of('interrupt')).toHaveLength(1);
    await w.turn(id, { end: 'interrupted' });
    expect(w.batches(id)).toMatchObject([{ state: 'interrupted' }]);
  });

  it('a session that is late to stop after it was replaced counts for nothing', async () => {
    const w = await seam();
    const id = w.create();
    w.say(id, 'hello');
    await w.settle();
    await w.started(id);
    const old = w.current(id);
    const input = w.inputs(id)[0]!.inputId;
    w.coordinators.interruptRouter(id, 1);
    await w.settle();
    await w.tick(16_000);
    w.say(id, 'go on');
    await w.settle();
    await w.turn(id, { sessionId: old, inputs: [input], end: 'interrupted' });
    expect(w.batches(id).map((batch) => batch.state)).toEqual(['interrupted', 'processing']);
    expect(w.current(id)).not.toBe(old);
  });
});
