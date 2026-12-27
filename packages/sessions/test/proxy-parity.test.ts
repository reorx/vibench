import { describe, expect, it } from '@vibench/test-kit';
import type { AgentId } from '@vibench/protocol';
import type { SessionsApi } from '../src/sessions.ts';
import type { SessionsDb } from '../src/host.ts';
import type { RequestReply, SessionsEvent } from '../src/types.ts';
import { claude, type FakeRunner, type NativeEvent } from '../src/testing.ts';
import { type FixtureName, loadFixture } from './support/fixtures.ts';
import { DEVICE, OWNER, rig } from './support/host.ts';
import { ProxyWorld } from './support/proxy.ts';

// The parity of the proxy (sessions-on-device.md step 8, the phase's main test): one script of a user's (open,
// send, interrupt, stop, the agent's events played from the recordings) runs twice, straight on the package and
// on the proxy linked to the fake device. What the user sees after each step is the same: the events it took,
// each session's get, items and inputs. The proxy is only later: each step waits for the link to drain. Two
// things differ by design and are evened out before comparing: the proxy's own waits are numbered below zero
// (each waitSeq becomes its order of appearance in the session), and an input the device has not made an item
// for yet has item null (compared only where the script reads at once, D27).

/** One of the two runs, as the script sees it. */
interface Side {
  readonly name: string;
  sessions(): SessionsApi;
  db(): SessionsDb;
  /** The fake runner on the device (holds, pending commands, the processes). */
  runner(): FakeRunner;
  taken(): SessionsEvent[];
  settle(): Promise<void>;
  tick(ms?: number): Promise<void>;
  /** The device goes away from the server, and comes back. */
  offline(): void;
  online(): void;
}

async function direct(): Promise<Side> {
  const r = await rig();
  return {
    name: 'package',
    sessions: () => r.sessions,
    db: () => r.db,
    runner: () => r.runner,
    taken: () => r.taken,
    settle: async () => {
      for (let i = 0; i < 3; i++) await r.settle();
    },
    tick: (ms = 0) => r.tick(ms),
    offline: () => r.runner.device(DEVICE).disconnect(),
    online: () => {
      r.runner.device(DEVICE).connect(r.sessions);
    },
  };
}

async function proxied(): Promise<Side> {
  const w = await ProxyWorld.create();
  w.connect();
  await w.settle();
  return {
    name: 'proxy',
    sessions: () => w.proxy,
    db: () => w.server.db,
    runner: () => w.device.runner,
    taken: () => w.taken(),
    settle: () => w.settle(),
    tick: (ms = 0) => w.tick(ms),
    offline: () => w.disconnect(),
    online: () => w.connect(),
  };
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(900_000 + n).padStart(12, '0')}`;

/** What the user sees: events without their outbox ids, waits numbered by appearance; each session's reads. */
/**
 * late: the texts of inputs sent while the device was away. The device makes their items when it gets them, so
 * their createdAt, and the busySince of the stretch they began, are the device's later time (decision 8 of the
 * brief: such an input shows on the session's timeline once the device is back). Left out of the comparison.
 */
function snapshot(
  side: Side,
  sessionIds: string[],
  inputIds: string[],
  options: { items?: boolean; late?: string[] } = {},
) {
  const late = new Set(options.late ?? []);
  const order = new Map<string, number>();
  const waitNo = (sessionId: string, waitSeq: number) => {
    const key = `${sessionId}:${waitSeq}`;
    if (!order.has(key)) order.set(key, [...order.keys()].filter((k) => k.startsWith(`${sessionId}:`)).length + 1);
    return order.get(key)!;
  };
  const events = side.taken().map((event) => {
    const { id: _id, ...rest } = event as SessionsEvent & { waitSeq?: number };
        if ('waitSeq' in rest && typeof rest.waitSeq === 'number') rest.waitSeq = waitNo(event.sessionId, rest.waitSeq);
    if (late.size && rest.kind === 'settled') return { ...rest, busySince: 'late' };
    return rest;
  });
  const sessions = side.sessions();
  return {
    events,
    sessions: sessionIds.map((id) => ({
      state: sessions.get(id),
      turn: sessions.currentTurn(id),
            items:
        options.items === false
          ? undefined
          : sessions
              .items(id, { detail: true, limit: 1000 })
              .items.map((item) => (late.has(item.text as string) ? { ...item, createdAt: 'late' } : item)),
            // Without the items, an input's item is left out too: the device may not have made it yet (question 3, end).
      inputs: inputIds.map((input) => {
        const state = sessions.input(id, input);
        return state && options.items === false ? { ...state, item: undefined } : state;
      }),
      // The words each input went with (clocks-and-recovery.md S1): the proxy's from the command until the device
      // made its item, the same at every step.
      texts: inputIds.map((input) => sessions.inputText(id, input)),
    })),
  };
}

function open(side: Side, options: { agent?: AgentId; observeGit?: boolean; ask?: boolean } = {}): string {
  return side.db().transaction((tx) =>
    side.sessions().open(tx, {
      owner: OWNER,
      deviceId: DEVICE,
      cwd: '/tmp/work',
      agent: options.agent ?? 'claude',
      observeGit: options.observeGit ?? false,
      launch: {
        mcpServers: [{ name: 'coordinator', path: '/mcp/coordinator' }],
        // An Issue's kind of session (phase 6): its requests asked about, its own lines written.
        ...(options.ask ? { requests: 'ask' as const } : {}),
      },
      ...(options.ask ? { policy: { statusItems: true } } : {}),
    }),
  );
}

const send = (side: Side, sessionId: string, text: string, inputId: string) =>
  side.db().transaction((tx) => side.sessions().send(tx, sessionId, text, { inputId }));
const stop = (side: Side, sessionId: string) => side.db().transaction((tx) => side.sessions().stop(tx, sessionId));
const emit = (side: Side, sessionId: string, events: NativeEvent[]) =>
  side.runner().device(DEVICE).emitAll(sessionId, events);

/** Plays a recording as play.ts does, with input ids of the script's, a snapshot after each step. */
async function playOn(side: Side, name: FixtureName): Promise<unknown[]> {
  const fixture = loadFixture(name);
  const sessionId = open(side, { agent: fixture.agent });
  await side.settle();
  side.runner().hold('send');
  side.runner().hold('interrupt');
  const inputs: Record<string, string> = {};
  const swaps = new Map<string, string>();
  const shots: unknown[] = [];
  let n = 0;
  for (const step of fixture.steps) {
    if ('send' in step) {
      const id = uuid(++n);
      inputs[step.send] = send(side, sessionId, step.text, id);
      if (step.inputId) swaps.set(step.inputId, id);
    } else if ('receipt' in step) {
      side
        .runner()
        .pending('send')
        .find((command) => (command.payload as { inputId: string }).inputId === inputs[step.receipt])
        ?.resolve();
    } else if ('interrupt' in step) {
      side.db().transaction((tx) => side.sessions().interrupt(tx, sessionId));
    } else if ('interruptReceipt' in step) {
      side.runner().pending('interrupt')[0]?.resolve();
    } else if ('event' in step) {
      let payload = JSON.stringify(step.event.payload);
      for (const [recorded, mine] of swaps) payload = payload.replaceAll(recorded, mine);
      emit(side, sessionId, [{ name: step.event.name, payload: JSON.parse(payload) as Record<string, unknown> }]);
    }
    await side.settle();
    shots.push(snapshot(side, [sessionId], Object.values(inputs)));
  }
  side.runner().release('send');
  side.runner().release('interrupt');
  await side.tick(10_000);
  shots.push(snapshot(side, [sessionId], Object.values(inputs)));
  stop(side, sessionId);
  await side.settle();
  emit(side, sessionId, [claude.ended('stopped')]);
  await side.tick(10_000);
  shots.push(snapshot(side, [sessionId], Object.values(inputs)));
  return shots;
}

async function both<T>(script: (side: Side) => Promise<T>): Promise<{ package: T; proxy: T }> {
  return { package: await script(await direct()), proxy: await script(await proxied()) };
}

describe('the proxy and the package show the user the same', () => {
  const recordings: FixtureName[] = [
    'claude-idle',
    'claude-mid-turn',
    'claude-two-at-once',
    'claude-error',
    'claude-interrupt-tool',
    'claude-interrupt-early',
    'claude-background',
    'claude-task-outputs',
    'claude-replies',
    'claude-resume-lost-task',
    'codex-turns',
    'codex-interrupt',
    'codex-no-phase',
    'agy-tools',
    'agy-mid-turn',
    'agy-interrupt',
    'agy-background',
    'pi-tools',
    'pi-mid-turn',
    'pi-interrupt',
    'pi-compact',
    'pi-retry',
  ];
  for (const name of recordings)
    it(`the recording ${name}, step by step`, async () => {
      const runs = await both((side) => playOn(side, name));
      expect(runs.proxy.length).toBe(runs.package.length);
      for (const [at, shot] of runs.package.entries()) expect([at, runs.proxy[at]]).toEqual([at, shot]);
    });

  it('two inputs to the same session, read at once (D27)', async () => {
    const runs = await both(async (side) => {
      const id = open(side);
      await side.settle();
      emit(side, id, [claude.started()]);
      emit(side, id, claude.turn({ reply: 'ready' }));
      await side.tick(5_000);
      const first = uuid(1);
      const second = uuid(2);
      send(side, id, 'one', first);
      send(side, id, 'two', second);
      // At once: what Router is told back (sendToWorker reads busySince right after its send).
      const sessions = side.sessions();
      const state = sessions.get(id)!;
      const now = {
        state,
        inputs: [first, second].map((input) => ({ ...sessions.input(id, input)!, item: undefined })),
      };
      await side.settle();
      emit(side, id, claude.turn({ inputs: [first, second], reply: 'both' }));
      await side.tick(5_000);
      return { now, after: snapshot(side, [id], [first, second]) };
    });
    expect(runs.proxy.now.state.working).toBe(true);
    expect(runs.proxy.now.state.interruptible).toBe(true);
    expect(runs.proxy.now).toEqual(runs.package.now);
    expect(runs.proxy.after).toEqual(runs.package.after);
  });

  it('opened and stopped while the device is away, then an input', async () => {
    const runs = await both(async (side) => {
      side.offline();
      const id = open(side);
      await side.settle();
      stop(side, id);
      await side.settle();
      const input = uuid(1);
      send(side, id, 'after the stop', input);
      await side.settle();
      side.online();
      await side.settle();
      const back = snapshot(side, [id], [input]);
      emit(side, id, [claude.started()]);
      await side.settle();
      emit(side, id, claude.turn({ inputs: [input], reply: 'here' }));
      await side.tick(5_000);
      return { back, after: snapshot(side, [id], [input]) };
    });
    expect(runs.proxy.after.events.map((event) => event.kind)).toContain('ended');
    expect(runs.proxy.back).toEqual(runs.package.back);
    expect(runs.proxy.after).toEqual(runs.package.after);
  });

  it('away longer than the grace, back with the gate open: the device ends the wait', async () => {
    const runs = await both(async (side) => {
      const id = open(side);
      await side.settle();
      emit(side, id, [claude.started()]);
      emit(side, id, claude.turn({ reply: 'ready' }));
      await side.tick(5_000);
      side.offline();
      const input = uuid(1);
      send(side, id, 'while away', input);
      await side.settle();
      await side.tick(31_000);
      const away = snapshot(side, [id], [input], { items: false });
      side.online();
      await side.tick(0);
            emit(side, id, claude.turn({ inputs: [input], reply: 'back' }));
      await side.tick(5_000);
      return { away, after: snapshot(side, [id], [input], { late: ['while away'] }) };
    });
    const kinds = runs.proxy.after.events.map((event) => event.kind);
    expect(kinds).toContain('waiting');
    expect(kinds).toContain('resumed');
    expect(runs.proxy.away).toEqual(runs.package.away);
    expect(runs.proxy.after).toEqual(runs.package.after);
  });

  it('away longer than the grace, back while Claude is paused: claude_halted, then one resumed', async () => {
    const runs = await both(async (side) => {
      const id = open(side);
      await side.settle();
      emit(side, id, [claude.started()]);
      emit(side, id, claude.turn({ reply: 'ready' }));
      await side.tick(5_000);
      // Ended (its process gone): an input brings it back through the recovery queue.
      emit(side, id, [claude.ended('lost')]);
      await side.tick(5_000);
      side.offline();
      const input = uuid(1);
      send(side, id, 'while away', input);
      await side.settle();
      await side.tick(31_000);
            side.runner().device(DEVICE).halt();
      side.online();
      await side.settle();
      await side.tick(1_000);
      const halted = snapshot(side, [id], [input], { items: false });
      side.runner().device(DEVICE).unhalt();
      await side.tick(1_000);
      emit(side, id, [claude.started()]);
      await side.settle();
            emit(side, id, claude.turn({ inputs: [input], reply: 'back' }));
      await side.tick(5_000);
      return { halted, after: snapshot(side, [id], [input], { late: ['while away'] }) };
    });
    const waits = runs.proxy.after.events.flatMap((event) =>
      event.kind === 'waiting' || event.kind === 'resumed' ? [`${event.kind}:${event.wait}:${event.waitSeq}`] : [],
    );
    expect(waits).toEqual(['waiting:device_offline:1', 'waiting:claude_halted:2', 'resumed:claude_halted:2']);
    expect(runs.proxy.halted).toEqual(runs.package.halted);
    expect(runs.proxy.after).toEqual(runs.package.after);
  });
});

describe('the commands of phase 6, the same on both (issue-on-sessions.md step A6)', () => {
  const QUESTION = {
    questions: [
      {
        question: 'Which colour?',
        header: 'Colour',
        options: [
          { label: 'Red', description: 'red' },
          { label: 'Blue', description: 'blue' },
        ],
        multiSelect: false,
      },
    ],
  };
  const answerOf = (n: number, native: Record<string, unknown> | null, text: string): RequestReply => ({
    inputId: uuid(n),
    native,
    message: { text, origin: 'question_answer', interrupt: false },
    submission: { answers: [{ question: 'Which colour?', labels: [text] }] },
  });
  const PLAN = { kind: 'plan' as const, native: false, via: 'reporter' as const, plan: { plan: '1. change' } };

  /** An asking session past a first turn. */
  async function asking(side: Side): Promise<string> {
    const id = open(side, { ask: true });
    await side.settle();
    emit(side, id, [claude.started()]);
    emit(side, id, claude.turn({ reply: 'ready' }));
    await side.tick(5_000);
    return id;
  }

  it('a question answered natively, a plan added and answered with words, a configure, a compaction, a release', async () => {
    const runs = await both(async (side) => {
      const id = await asking(side);
      const shots: unknown[] = [];
      const inputs: string[] = [];
      const shot = () => shots.push(snapshot(side, [id], inputs));
      // claude asks; the user answers; claude goes on with the answer.
      emit(side, id, [
        claude.toolCall('tu_q', 'AskUserQuestion', QUESTION),
        { name: 'session.request', payload: { requestId: 'req-q', name: 'AskUserQuestion', input: QUESTION, toolUseId: 'tu_q' } },
      ]);
      await side.settle();
      shot();
      const first = answerOf(1, { answers: { 'Which colour?': 'Red' } }, 'Red');
      side.db().transaction((tx) => side.sessions().answer(tx, id, 'req-q', first));
      await side.settle();
      shot();
      emit(side, id, claude.turn({ reply: 'red it is' }));
      await side.tick(5_000);
      shot();
      // The Reporter's plan on the timeline; answered with words, which go as an input.
      side.db().transaction((tx) => side.sessions().addRequest(tx, id, { requestId: 'plan-1', request: PLAN as never }));
      await side.settle();
      shot();
      const second = answerOf(2, null, 'change step 2');
      inputs.push(second.inputId);
      side.db().transaction((tx) => side.sessions().answer(tx, id, 'plan-1', second));
      await side.settle();
      shot();
      emit(side, id, claude.turn({ inputs: [second.inputId], reply: 'changed' }));
      await side.tick(5_000);
      shot();
      side.db().transaction((tx) => side.sessions().configure(tx, id, { afterHalt: 'wait' }));
      await side.settle();
      shot();
      side.db().transaction((tx) => side.sessions().compact(tx, id));
      await side.settle();
      shot();
      emit(side, id, [
        { name: 'session.message', payload: { message: { type: 'system', subtype: 'status', status: 'compacting' } } },
        {
          name: 'session.message',
          payload: {
            message: {
              type: 'system',
              subtype: 'compact_boundary',
              compact_metadata: { trigger: 'manual', pre_tokens: 9000, post_tokens: 900 },
            },
          },
        },
        claude.result(),
      ]);
      await side.tick(5_000);
      shot();
      side.db().transaction((tx) => side.sessions().release(tx, id));
      await side.settle();
      shot();
      emit(side, id, [claude.ended('stopped')]);
      await side.tick(5_000);
      shot();
      return shots;
    });
    const kinds = (runs.proxy.at(-1) as { events: SessionsEvent[] }).events.map((event) => event.kind);
    for (const kind of ['request', 'request_closed', 'input_delivered'] as const) expect(kinds).toContain(kind);
    expect(runs.proxy.length).toBe(runs.package.length);
    for (const [at, shot] of runs.package.entries()) expect([at, runs.proxy[at]]).toEqual([at, shot]);
  });

  it('a question asked, the session stopped while the device is away: the question cancelled on both', async () => {
    const runs = await both(async (side) => {
      const id = await asking(side);
      emit(side, id, [
        claude.toolCall('tu_q', 'AskUserQuestion', QUESTION),
        { name: 'session.request', payload: { requestId: 'req-q', name: 'AskUserQuestion', input: QUESTION, toolUseId: 'tu_q' } },
      ]);
      await side.settle();
      side.offline();
      stop(side, id);
      await side.settle();
      side.online();
      await side.settle();
      emit(side, id, [claude.ended('stopped')]);
      await side.tick(5_000);
      const before = snapshot(side, [id], []);
      return { before };
    });
    expect(runs.proxy.before).toEqual(runs.package.before);
  });
});
