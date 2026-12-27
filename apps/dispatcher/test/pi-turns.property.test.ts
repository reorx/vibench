// Which turn an input belongs to, when a turn begins and ends, and what an interrupt leaves behind
// (kb/plans/2026-12-25-pi-support/device-session.md「回合」「打断」): the rules for any order of things, then the
// orders that were measured one by one.
import { describe, expect, it } from 'bun:test';
import type { JsonObject } from '@vibench/protocol';
import { Turns, type PiAnswer } from '../src/agents/pi/turns.ts';
import { PiModel } from './support/pi-model.ts';

/** Numbers in [0, 1) that are the same on every run (mulberry32). */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Ended {
  turnId: string;
  inputIds: string[];
  outcome: string;
  error?: { message: string };
}

/** Lets everything that is due run: the turns wait on promises, the clock is the test's. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

class Wire {
  readonly written: JsonObject[] = [];
  readonly reported: JsonObject[] = [];
  readonly timers = new Set<{ ms: number; then: () => void }>();
  private readonly waiting = new Map<string, (answer: PiAnswer) => void>();
  readonly turns: Turns;

  constructor(private readonly send: (line: JsonObject) => void = () => {}) {
    this.turns = new Turns({
      request: (command, answered) => {
        const line = { id: `q${this.written.length + 1}`, ...command };
        this.waiting.set(line.id, answered);
        this.written.push(line);
        this.send(line);
        return Promise.resolve();
      },
      report: (message) => void this.reported.push(message),
      after: (ms, then) => {
        const timer = { ms, then };
        this.timers.add(timer);
        return () => void this.timers.delete(timer);
      },
    });
  }

  /** A line of Pi, as rpc.ts and updates.ts hand it on. */
  line(line: JsonObject): void {
    if (line.type !== 'response') {
      const { role } = (line.message ?? {}) as JsonObject;
      const shown = role === 'assistant' || ['compaction_start', 'compaction_end'].includes(String(line.type));
      return this.turns.take(line, shown ? line : undefined);
    }
    const answered = this.waiting.get(String(line.id))!;
    this.waiting.delete(String(line.id));
    answered(line.success ? { data: (line.data ?? {}) as JsonObject } : { error: String(line.error) });
  }

  /** The timers of ms go off. */
  elapse(ms: number): void {
    for (const timer of [...this.timers]) if (timer.ms <= ms && this.timers.delete(timer)) timer.then();
  }

  /** The response to the last command of a type. */
  answer(type: string, data: JsonObject = {}, error?: string): void {
    const { id } = this.written.filter((line) => line.type === type).at(-1)!;
    this.line({ id, type: 'response', command: type, success: !error, data, error });
  }

  get ended(): Ended[] {
    return this.reported.filter(({ type }) => type === 'vibench/turnEnded') as unknown as Ended[];
  }
  get openTurn(): string | undefined {
    const last = this.reported.filter(({ turnId }) => turnId).at(-1);
    return last?.type === 'vibench/turnStarted' ? String(last.turnId) : undefined;
  }
  get kinds(): string[] {
    return this.reported.map(({ type }) => String(type));
  }
  sent(type: string): JsonObject[] {
    return this.written.filter((line) => line.type === type);
  }
}

interface Played {
  wire: Wire;
  pi: PiModel;
  sent: string[];
  accepted: Set<string>;
  rejected: Set<string>;
  /** The turn open when the user interrupted, and how many inputs had come by then. */
  interrupts: { turnId?: string; inputs: number }[];
}

const TEXTS = ['ok', 'ok', 'go on', '/skill:review', 'line\nbreak', '/handled', '/refused', ''];

async function play(seed: number, meddling: boolean): Promise<Played> {
  const next = random(seed);
  const draw = (below: number) => Math.floor(next() * below);
  const stdout: JsonObject[] = [];
  const pi = new PiModel({ draw, out: (line) => void stdout.push(line), meddling });
  const wire = new Wire((line) => pi.write(line));
  const { turns } = wire;
  const played: Played = { wire, pi, sent: [], accepted: new Set(), rejected: new Set(), interrupts: [] };
  // Some users do not say anything for a while.
  const calm = 1 + draw(8);
  let pending = 0;
  const watch = (promise: Promise<void>) => {
    pending += 1;
    void promise.catch(() => {}).finally(() => (pending -= 1));
  };
  const send = () => {
    const key = `in_${played.sent.length}`;
    played.sent.push(key);
    const sending = turns.send({ id: key, command: { type: 'prompt', message: TEXTS[draw(TEXTS.length)]!, key } });
    watch(
      sending.then(
        () => void played.accepted.add(key),
        () => void played.rejected.add(key),
      ),
    );
  };
  const interrupt = () => {
    played.interrupts.push({ turnId: wire.openTurn, inputs: played.sent.length });
    watch(turns.interrupt());
  };
  const compact = () => watch(turns.compact());
  for (let step = 0; step < 90 || stdout.length || !pi.quiet || pending; step++) {
    if (step > 4000) throw new Error(`seed ${seed} does not come to rest`);
    const lively = step < 90;
    const moves = pi.moves(lively);
    if (stdout.length) moves.push(...Array(3).fill(() => wire.line(stdout.shift()!)));
    if (lively && draw(calm) === 0) moves.push(send, send, interrupt, ...(draw(3) ? [] : [compact]));
    // The time a compaction gets to be refused is over, sooner or later than Pi says anything.
    if (wire.timers.size) moves.push(() => wire.elapse(1000));
    moves[draw(moves.length)]?.();
    await breathe();
  }
  return played;
}

/** in_2 before in_10. */
const inOrder = (a: string, b: string) => Number(a.slice(3)) - Number(b.slice(3));

describe('any order of inputs, interrupts, compactions, runs of its own and the three dispositions', () => {
  const seeds = Array.from({ length: 1000 }, (_, i) => 20261225 + i);
  const seen = { interrupted: 0, again: 0, own: 0, handled: 0, joined: 0, compactions: 0, stopped: 0 };

  it('every input ends in one turn, the one whose run took it', async () => {
    for (const seed of seeds) {
      const meddling = seed % 2 === 0;
      const { wire, pi, sent, accepted, rejected, interrupts } = await play(seed, meddling);
      const { ended } = wire;
      const at = (what: unknown) => [seed, what];

      // Accepted: at the end of exactly one turn. Rejected: of none, and Pi had refused it.
      const inTurns = ended.flatMap(({ inputIds }) => inputIds);
      expect(at([...inTurns].sort())).toEqual(at([...accepted].sort()));
      for (const key of rejected) expect(at(pi.refused.includes(key))).toEqual(at(true));
      expect(at(accepted.size + rejected.size)).toEqual(at(sent.length));

      // Turns do not overlap, and each one that began has its end.
      let open: unknown;
      for (const { type, turnId } of wire.reported) {
        if (type === 'vibench/turnStarted') expect(at(open)).toEqual(at(undefined));
        if (type === 'vibench/turnEnded') expect(at(turnId)).toEqual(at(open));
        if (type === 'vibench/turnStarted') open = turnId;
        if (type === 'vibench/turnEnded') open = undefined;
      }
      expect(at(open)).toEqual(at(undefined));

      // A turn has the inputs its run took; those no run was made of are turns by themselves.
      const alone = new Set([...pi.handled, ...pi.refused]);
      const inTurn = (keys: string[]) => (meddling ? [...keys].sort(inOrder) : keys);
      const turns = ended.map(({ inputIds }) => inTurn(inputIds.filter((key) => !alone.has(key))));
      const runs = pi.runs.map(({ took }) => inTurn(took));
      expect(at(turns.filter((keys) => keys.length))).toEqual(at(runs.filter((keys) => keys.length)));
      // Nothing overtakes what was sent before it, unless an extension leaves inputs in the queue of a run it stops.
      const order = runs.flat();
      if (!meddling) expect(at(order)).toEqual(at([...order].sort(inOrder)));

      // What a run took is told as recorded once, in its turn, before the end; what no run took never is.
      const recorded = new Map<unknown, string[]>();
      for (const { type, turnId, inputIds } of wire.reported) {
        if (type === 'vibench/inputsRecorded')
          recorded.set(turnId, [...(recorded.get(turnId) ?? []), ...(inputIds as string[])]);
        if (type === 'vibench/turnEnded')
          expect(at(inTurn(recorded.get(turnId) ?? []))).toEqual(
            at(inTurn((inputIds as string[]).filter((key) => !alone.has(key)))),
          );
      }

      // What came after an interrupt is not in the turn that was open then.
      for (const { turnId, inputs } of interrupts) {
        const turn = ended.find((end) => end.turnId === turnId);
        expect(at(turn?.inputIds.filter((key) => sent.indexOf(key) >= inputs) ?? [])).toEqual(at([]));
      }

      // Pi gets the user's text again, not what it had made of it, and never an abort without the queue emptied.
      for (const { message } of wire.sent('prompt')) expect(TEXTS).toContain(message as string);
      wire.written.forEach(({ type }, index) => {
        if (type === 'abort') expect(at(wire.written[index - 1]?.type)).toEqual(at('clear_queue'));
      });

      seen.interrupted += ended.filter(({ outcome }) => outcome === 'interrupted').length;
      seen.again += wire.sent('prompt').length - sent.length;
      seen.own += ended.filter(({ inputIds }) => !inputIds.length).length;
      seen.handled += pi.handled.length;
      seen.joined += ended.filter(({ inputIds }) => inputIds.length > 1).length;
      seen.compactions += wire.sent('compact').length;
      seen.stopped += ended.filter(({ error }) => error?.message.startsWith('Pi 停下')).length;
    }
    // The draws reached every case.
    for (const [what, count] of Object.entries(seen)) expect([what, count > 50 || count]).toEqual([what, true]);
  }, 60_000);
});

describe('the orders that were measured', () => {
  const prompt = (message: string, more: JsonObject = {}) => ({ id: message, command: { type: 'prompt', message, ...more } });
  /** An input Pi has answered. */
  async function sent(wire: Wire, message: string, disposition: string): Promise<void> {
    const sending = wire.turns.send(prompt(message));
    await breathe();
    if (disposition === 'queued') wire.line({ type: 'queue_update', steering: [message], followUp: [] });
    wire.answer('prompt', { disposition });
    await sending;
  }
  const settle = (wire: Wire, aborted = false) => wire.line({ type: 'agent_settled', aborted });
  const says = (wire: Wire, stopReason: string, errorMessage?: string) =>
    wire.line({ type: 'message_end', message: { role: 'assistant', stopReason, errorMessage } });
  const codeOf = (promise: Promise<unknown>) => promise.then(() => 'done', (error) => error.code);

  it('an input is taken when a compaction before its run begins; the next is answered first and joins its turn', async () => {
    const wire = new Wire();
    const first = wire.turns.send(prompt('one'));
    await breathe();
    wire.line({ type: 'compaction_start', reason: 'threshold' });
    await first;
    await sent(wire, 'two', 'queued');
    wire.line({ type: 'queue_update', steering: [], followUp: [] });
    wire.line({ id: 'q1', type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
    says(wire, 'stop');
    settle(wire);
    expect(wire.ended.map(({ inputIds, outcome }) => [inputIds, outcome])).toEqual([[['one', 'two'], 'completed']]);
  });

  it('an input is recorded with its message, one in the queue once it has left it', async () => {
    const wire = new Wire();
    const recorded = () => wire.reported.filter(({ type }) => type === 'vibench/inputsRecorded').map((m) => m.inputIds);
    const written = (steering: string[]) => {
      wire.line({ type: 'queue_update', steering, followUp: [] });
      wire.line({ type: 'message_end', message: { role: 'user', content: 'x' } });
    };
    await sent(wire, 'one', 'started');
    wire.line({ type: 'agent_start' });
    expect(recorded()).toEqual([]);
    wire.line({ type: 'message_end', message: { role: 'user', content: 'one' } });
    await sent(wire, 'two', 'queued');
    says(wire, 'toolUse');
    expect(recorded()).toEqual([['one']]);
    written([]);
    says(wire, 'stop');
    expect(recorded()).toEqual([['one'], ['two']]);
    settle(wire);
    expect(wire.ended).toMatchObject([{ inputIds: ['one', 'two'], outcome: 'completed' }]);
  });

  it('an input refused after its compaction ends the turn that had begun, with the words of Pi', async () => {
    const wire = new Wire();
    const first = wire.turns.send(prompt('one'));
    await breathe();
    wire.line({ type: 'compaction_start', reason: 'threshold' });
    await first;
    wire.answer('prompt', {}, 'No API key found');
    expect(wire.ended).toMatchObject([{ inputIds: ['one'], outcome: 'error', error: { message: 'No API key found' } }]);
  });

  it('an input refused at once fails, and is in no turn', async () => {
    const wire = new Wire();
    const sending = wire.turns.send(prompt('one'));
    await breathe();
    wire.answer('prompt', {}, 'No API key found');
    await expect(sending).rejects.toThrow('No API key found');
    expect(wire.reported).toEqual([]);
  });

  it('without an answer for 25 s nobody knows; one that comes later still says which turn it is in', async () => {
    const wire = new Wire();
    const sending = codeOf(wire.turns.send(prompt('one')));
    await breathe();
    wire.elapse(25_000);
    expect(await sending).toBe('send_unknown');
    wire.answer('prompt', { disposition: 'started' });
    says(wire, 'stop');
    settle(wire);
    expect(wire.ended).toMatchObject([{ inputIds: ['one'], outcome: 'completed' }]);
  });

  it.each([
    [[['error', '529: overloaded'], ['stop']], false, undefined],
    [[['toolUse']], false, undefined],
    [[['stop'], ['error', '401: {"error":"no"}']], false, '401: {"error":"no"}'],
    [[['length']], false, '到了模型的输出上限'],
    [[], false, 'Pi 没有得到模型的回答'],
    [[['stop']], true, 'Pi 停下了这个回合，不是在 Vibench 里打断的'],
  ] as [string[][], boolean, string | undefined][])('the last answer decides: %j', async (answers, aborted, error) => {
    const wire = new Wire();
    await sent(wire, 'one', 'started');
    wire.line({ type: 'agent_start' });
    for (const [reason, words] of answers) says(wire, reason!, words);
    settle(wire, aborted);
    const { outcome, error: told } = wire.ended[0]!;
    expect([outcome, told?.message]).toEqual([error ? 'error' : 'completed', error]);
  });

  it('nothing goes out to interrupt a session that does nothing, and once for one that is being interrupted', async () => {
    const wire = new Wire();
    await wire.turns.interrupt();
    expect(wire.written).toEqual([]);
    await sent(wire, 'one', 'started');
    await wire.turns.interrupt();
    await wire.turns.interrupt();
    expect(wire.written.map(({ type }) => type)).toEqual(['prompt', 'clear_queue', 'abort']);
  });

  it('what an interrupt takes from the queue goes out again as it was given, pictures too, before what came later', async () => {
    const wire = new Wire();
    await sent(wire, 'one', 'started');
    const images = [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }];
    const sending = wire.turns.send(prompt('/skill:review', { images }));
    await breathe();
    wire.line({ type: 'queue_update', steering: ['<skill>'], followUp: [] });
    wire.answer('prompt', { disposition: 'queued' });
    await sending;
    await wire.turns.interrupt();
    const later = wire.turns.send(prompt('later'));
    wire.answer('clear_queue', { steering: ['<skill>', 'of an extension'], followUp: [] });
    settle(wire, true);
    await breathe();
    wire.answer('prompt', { disposition: 'started' });
    await breathe();
    wire.answer('prompt', { disposition: 'queued' });
    await later;
    expect(wire.sent('prompt').slice(2)).toMatchObject([{ message: '/skill:review', images }, { message: 'later' }]);
    says(wire, 'stop');
    settle(wire);
    expect(wire.ended.map(({ inputIds, outcome }) => [inputIds, outcome])).toEqual([
      [['one'], 'interrupted'],
      [['/skill:review', 'later'], 'completed'],
    ]);
  });

  it('inputs whose text in the queue Pi has not told are taken back by their number', async () => {
    const wire = new Wire();
    await sent(wire, 'one', 'started');
    for (const text of ['two', 'three']) {
      const sending = wire.turns.send(prompt(text));
      await breathe();
      wire.answer('prompt', { disposition: 'queued' });
      await sending;
    }
    await wire.turns.interrupt();
    wire.answer('clear_queue', { steering: ['something else'], followUp: [] });
    settle(wire, true);
    await breathe();
    expect(wire.ended[0]!.inputIds).toEqual(['one', 'two']);
    expect(wire.sent('prompt').at(-1)).toMatchObject({ message: 'three' });
  });

  it('a turn that came to its end before Pi read the interrupt is completed', async () => {
    const wire = new Wire();
    await sent(wire, 'one', 'started');
    says(wire, 'stop');
    await wire.turns.interrupt();
    wire.answer('clear_queue', { steering: [], followUp: [] });
    wire.answer('abort');
    settle(wire);
    expect(wire.ended).toMatchObject([{ inputIds: ['one'], outcome: 'completed' }]);
  });

  it('an input after an interrupt waits 25 s for the turn to end, and is then given up unsent', async () => {
    const wire = new Wire();
    await sent(wire, 'one', 'started');
    await wire.turns.interrupt();
    const later = codeOf(wire.turns.send(prompt('later')));
    await breathe();
    wire.elapse(25_000);
    expect(await later).toBe('agent_timeout');
    expect(wire.sent('prompt').length).toBe(1);
  });

  it('a compaction is a turn without inputs; what is sent meanwhile waits for its end, however long', async () => {
    const wire = new Wire();
    const compacting = wire.turns.compact();
    await breathe();
    wire.line({ type: 'compaction_start', reason: 'manual' });
    expect(wire.reported).toEqual([]);
    wire.elapse(250);
    await compacting;
    expect(wire.kinds).toEqual(['vibench/turnStarted', 'compaction_start']);
    const later = wire.turns.send(prompt('later'));
    await breathe();
    wire.elapse(60_000);
    expect(wire.sent('prompt')).toEqual([]);
    wire.line({ type: 'compaction_end', reason: 'manual', aborted: false });
    wire.answer('compact');
    await breathe();
    wire.answer('prompt', { disposition: 'started' });
    await later;
    expect(wire.ended).toMatchObject([{ inputIds: [], outcome: 'completed' }]);
  });

  it('a compaction Pi refuses at once fails with its words, and nothing is shown of it', async () => {
    const wire = new Wire();
    const compacting = wire.turns.compact();
    await breathe();
    const words = 'Nothing to compact (session too small)';
    wire.line({ type: 'compaction_start', reason: 'manual' });
    wire.line({ type: 'compaction_end', reason: 'manual', aborted: false, errorMessage: `Compaction failed: ${words}` });
    wire.answer('compact', {}, words);
    // What comes with it in one piece is not taken for a part of it.
    wire.line({ type: 'agent_start' });
    await expect(compacting).rejects.toThrow(`Pi refused to compact: ${words}`);
    expect(wire.kinds).toEqual(['vibench/turnStarted']);
    expect(wire.timers.size).toBe(0);
  });

  it('a compaction can be interrupted while an input waits for it; the input goes out after', async () => {
    const wire = new Wire();
    const compacting = wire.turns.compact();
    await breathe();
    wire.line({ type: 'compaction_start', reason: 'manual' });
    wire.elapse(250);
    await compacting;
    const later = wire.turns.send(prompt('later'));
    await breathe();
    await wire.turns.interrupt();
    wire.answer('clear_queue', { steering: [], followUp: [] });
    wire.line({ type: 'compaction_end', reason: 'manual', aborted: true });
    wire.answer('compact', {}, 'Compaction cancelled');
    wire.answer('abort');
    await breathe();
    wire.answer('prompt', { disposition: 'started' });
    await later;
    expect(wire.ended).toMatchObject([{ inputIds: [], outcome: 'interrupted' }]);
  });

  it('a compaction of an extension is a turn as well, and an input waits for its end', async () => {
    const wire = new Wire();
    wire.line({ type: 'compaction_start', reason: 'manual' });
    const later = wire.turns.send(prompt('later'));
    await breathe();
    expect(wire.sent('prompt')).toEqual([]);
    wire.line({ type: 'compaction_end', reason: 'manual', aborted: false });
    await breathe();
    wire.answer('prompt', { disposition: 'started' });
    await later;
    expect(wire.ended).toMatchObject([{ inputIds: [], outcome: 'completed' }]);
  });

  it('no compaction while a turn is open', async () => {
    const wire = new Wire();
    await sent(wire, 'one', 'started');
    expect(await codeOf(wire.turns.compact())).toBe('invalid_command');
    expect(wire.sent('compact')).toEqual([]);
  });

  it('the process goes: the open turn gets no end, what waits is told, nothing goes out any more', async () => {
    const wire = new Wire();
    await sent(wire, 'one', 'started');
    const waiting = codeOf(wire.turns.send(prompt('two')));
    await breathe();
    wire.turns.abandon();
    expect(await waiting).toBe('send_unknown');
    expect(await codeOf(wire.turns.send(prompt('three')))).toBe('session_not_found');
    await wire.turns.interrupt();
    expect(wire.ended).toEqual([]);
    expect(wire.written.length).toBe(2);
    expect(wire.timers.size).toBe(0);
  });

  it('an answer Pi has not given before ends the session instead of being guessed at', async () => {
    const wire = new Wire();
    void wire.turns.send(prompt('one')).catch(() => {});
    await breathe();
    expect(() => wire.answer('prompt', { disposition: 'postponed' })).toThrow('postponed');
  });
});
