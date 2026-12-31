import { StatementSync } from 'node:sqlite';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from '@vibench/test-kit';
import { openRow } from '../src/control.ts';
import { asReplicaItems, asReplicaSessions, asReplicaSync } from '../src/remote/schema.ts';
import { asSessions } from '../src/schema.ts';
import { claude } from '../src/testing.ts';
import type { SessionsEvent } from '../src/types.ts';
import { deviceDb } from './support/db.ts';
import { AUTO } from './support/host.ts';
import { DEVICE, OWNER, ProxyWorld, replicaEvents, rowsOf } from './support/proxy.ts';
import { copyOf } from './support/db.ts';

// The proxy's rules one example each (sessions-on-device.md step 8「验」): the three tables of question 1, every
// rule of stopping, the answers it does not list, the commands gone over after the reconciliation, a store that
// changed, the missing sessions, a stale batch, a session the device lost.

async function world(options: { offlineGraceMs?: number } = {}): Promise<ProxyWorld> {
  const w = await ProxyWorld.create(options);
  w.connect();
  await w.settle();
  return w;
}

/** An open session that has started and finished a first turn. */
async function running(w: ProxyWorld, options: Parameters<ProxyWorld['open']>[0] = {}): Promise<string> {
  const id = w.open(options);
  await w.settle();
  w.started(id);
  w.emit(id, claude.turn({ reply: 'ready' }));
  await w.tick(5_000);
  return id;
}

const kinds = (events: SessionsEvent[]) => events.map((event) => event.kind);
const of = <K extends SessionsEvent['kind']>(events: SessionsEvent[], kind: K) =>
  events.filter((event): event is Extract<SessionsEvent, { kind: K }> => event.kind === kind);
const sendsOnDevice = (w: ProxyWorld, sessionId: string) =>
  w.device.runner.of('send', sessionId).map((command) => (command.payload as { inputId: string }).inputId);

it('重连时结束的历史会话不增加断线、报到、对齐的查询数', async () => {
  const w = await world();
  await running(w);
  const { db, client } = w.server;
  const row = db.select().from(asReplicaSessions).get()!;
  const reads: string[] = [];
  const spies = (['get', 'all'] as const).map((method) => {
    const run = StatementSync.prototype[method] as (...values: unknown[]) => unknown;
    return vi.spyOn(StatementSync.prototype, method).mockImplementation(function (
      this: StatementSync,
      ...values: never[]
    ) {
      reads.push(this.sourceSQL);
      return run.apply(this, values);
    } as never);
  });
  const count = () => {
    reads.length = 0;
    w.proxy.onDisconnect(DEVICE);
    const disconnect = reads.length;
    const sync = w.proxy.onHello(DEVICE, { sessionsStore: { state: 'unavailable' }, sync: [] });
    expect(sync.map((item) => item.sessionId)).toEqual([row.id]);
    const hello = reads.length - disconnect;
    w.proxy.onFrame(DEVICE, { kind: 'sessions.synced', missing: [] });
    return { disconnect, hello, synced: reads.length - disconnect - hello };
  };
  try {
    count(); // Confirm the initial open before comparing two idle connections.
    const before = count();
    for (let n = 0; n < 10; n++) {
      const id = 'old' + n;
      db.insert(asReplicaSessions)
        .values({ ...row, id, status: 'ended' })
        .run();
      db.insert(asReplicaSync).values({ sessionId: id, deviceId: DEVICE, origin: 'device' }).run();
    }
    expect(count()).toEqual(before);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  const plans = reads.flatMap((query) =>
    client
      .prepare('EXPLAIN QUERY PLAN ' + query)
      .all()
      .map((r) => r.detail),
  );
  for (const index of ['as_commands_unconfirmed', 'as_replica_sessions_open', 'as_commands_open'])
    expect(plans).toContainEqual(expect.stringContaining(index));
});

describe('onSynced', () => {
  it('the host hears of a device once it said sessions.synced: what it did while away is in the replica by then', async () => {
    const w = await world();
    const id = await running(w);
    expect(w.synced.map((each) => each.deviceId)).toEqual([DEVICE]);
    w.disconnect();
    w.emit(id, claude.turn({ reply: 'while away' }));
    await w.tick(5_000);
    w.connect();
    await w.settle();
    expect(w.synced).toHaveLength(2);
    expect(w.synced[1]).toEqual({ deviceId: DEVICE, turns: { [id]: 2 } });
  });

  it('the host failing on it is logged: the link stays up and the sessions go on (审阅组 7 S1)', async () => {
    const w = await world();
    const id = await running(w);
    w.syncedThrows = true;
    w.disconnect();
    w.connect();
    await w.settle();
    expect(w.synced).toHaveLength(2);
    expect(w.rejected).toEqual([]);
    expect(w.logs).toContainEqual(expect.objectContaining({ level: 'warn', message: 'the host failed on sessions.synced' }));
    w.emit(id, claude.turn({ reply: 'still here' }));
    await w.settle();
    expect(w.proxy.get(id)?.turnCount).toBe(2);
  });
});

describe('question 1, the situations', () => {
  it('a server restart: a command sent without an answer goes again; the device runs it once', async () => {
    const w = await world();
    const id = await running(w);
    w.holdAnswer = (name) => name === 'sessions.send';
    const input = w.send(id, 'once');
    await w.settle();
    expect(w.commandRows(id).at(-1)?.state).toBe('sent');
    w.holdAnswer = undefined;
    w.restartServer();
    await w.settle();
    expect(w.commandRows(id).at(-1)?.state).toBe('done');
    expect(w.commands.filter((command) => command.name === 'sessions.send')).toHaveLength(2);
    expect(sendsOnDevice(w, id)).toEqual([input]);
    expect(w.proxy.input(id, input)?.delivery).toBe('delivered');
  });

  it('a server restart: a pending command waits in the table and goes once the device is back', async () => {
    const w = await world();
    const id = await running(w);
    w.disconnect();
    const input = w.send(id, 'later');
    await w.settle();
    w.restartServer(w.server, { connect: false });
    expect(w.proxy.input(id, input)).toMatchObject({ item: null, delivery: 'queued' });
    w.connect();
    await w.settle();
    expect(sendsOnDevice(w, id)).toEqual([input]);
  });

  it('a device away: pending without end; after the grace one waiting, numbered below zero, with its inputs', async () => {
    const w = await world();
    const id = await running(w);
    w.disconnect();
    const first = w.send(id, 'one');
    const second = w.send(id, 'two');
    await w.settle();
    await w.tick(30_000);
    expect(of(w.taken(), 'waiting')).toEqual([]);
    await w.tick(1);
    await w.tick(600_000);
    const waits = of(w.taken(), 'waiting');
    expect(waits.map(({ wait, waitSeq, inputs }) => ({ wait, waitSeq, inputs }))).toEqual([
      { wait: 'device_offline', waitSeq: -1, inputs: [first, second] },
    ]);
    expect(w.proxy.get(id)?.wait).toMatchObject({ kind: 'device_offline', since: '2026-12-01T10:00:05.000Z' });
    expect(
      w
        .commandRows(id)
        .filter((row) => row.kind === 'send')
        .map((row) => row.state),
    ).toEqual(['pending', 'pending']);
    expect(w.proxy.input(id, first)).toMatchObject({ item: null, delivery: 'queued' });
    // Back: the device takes the wait over and ends it, with the proxy's number.
    w.connect();
    await w.tick(0);
    expect(w.commands.find((command) => command.name === 'sessions.send')?.payload).toMatchObject({
      wait: { since: '2026-12-01T10:00:05.000Z', waitSeq: -1 },
    });
    expect(of(w.taken(), 'resumed').map(({ wait, waitSeq }) => ({ wait, waitSeq }))).toEqual([
      { wait: 'device_offline', waitSeq: -1 },
    ]);
    expect(w.syncRow(id)?.offline).toBe(null);
    expect(sendsOnDevice(w, id)).toEqual([first, second]);
  });

  it('back before the grace: no wait goes with the command', async () => {
    const w = await world();
    const id = await running(w);
    w.disconnect();
    w.send(id, 'soon back');
    await w.tick(10_000);
    w.connect();
    await w.tick(0);
    expect(w.commands.find((command) => command.name === 'sessions.send')?.payload).not.toHaveProperty('wait');
    expect(kinds(w.taken())).not.toContain('waiting');
    expect(w.syncRow(id)?.offline).toBe(null);
  });

  it('an answer lost: again after 1, 2, 4 … 30 seconds, at once on a reconnect; the agent gets it once', async () => {
    const w = await world();
    const id = await running(w);
        let lost = 8;
    w.dropAnswer = (name) => name === 'sessions.send' && lost-- > 0;
    const input = w.send(id, 'only once');
    await w.settle();
    const times: number[] = [];
    const sent = () => w.commands.filter((command) => command.name === 'sessions.send').length;
    let seen = sent();
    const start = w.clock.at;
    for (let second = 0; second < 120 && lost > 0; second++) {
      await w.tick(1_000);
      if (sent() > seen) {
        times.push((w.clock.at - start) / 1_000);
        seen = sent();
      }
    }
    expect(times).toEqual([1, 3, 7, 15, 31, 61, 91]);
    w.dropAnswer = () => true;
    await w.tick(1_000);
    w.dropAnswer = undefined;
    // The wait before the next try is 30 s; a reconnect sends it at once.
    w.disconnect();
    w.connect();
    await w.settle();
    expect(w.commandRows(id).at(-1)?.state).toBe('done');
    expect(sendsOnDevice(w, id)).toEqual([input]);
    expect(w.proxy.input(id, input)?.delivery).toBe('delivered');
  });
});

describe('question 1, the answers', () => {
  for (const code of [
    'dispatcher_offline',
    'command_timeout',
    'dispatcher_disconnected',
    'shutting_down',
    'store_unavailable',
  ])
    it(`${code}: not there, sent again`, async () => {
      const w = await world();
      const id = await running(w);
      let once = true;
      w.answerWith = (name) => {
        if (name !== 'sessions.send' || !once) return undefined;
        once = false;
        return { ok: false, error: { code, message: code } };
      };
      const input = w.send(id, 'again');
      await w.settle();
      expect(w.commandRows(id).at(-1)?.state).toBe('pending');
      await w.tick(1_000);
      expect(w.commandRows(id).at(-1)?.state).toBe('done');
      expect(sendsOnDevice(w, id)).toEqual([input]);
    });

  for (const code of [
    'session_dead',
    'session_ended',
    'stop_requested',
    'invalid_command',
    'internal_error',
    'capability_unavailable',
    'a_code_added_later',
  ])
    it(`${code}: refused, not sent again; a send fails its input, an open its start`, async () => {
      const w = await world();
      const id = await running(w);
      w.answerWith = (name) => (name === 'sessions.send' ? { ok: false, error: { code, message: 'no' } } : undefined);
      const input = w.send(id, 'refused');
      await w.settle();
      await w.tick(60_000);
      expect(w.commandRows(id).at(-1)).toMatchObject({ state: 'failed', error: { code } });
      expect(of(w.taken(), 'input_failed').map(({ input: failed, error }) => ({ failed, code: error.code }))).toEqual([
        { failed: input, code },
      ]);
      expect(w.proxy.input(id, input)?.delivery).toBe('failed');
      expect(w.logs.some((line) => line.message === 'the device refused a sessions command')).toBe(true);

      // An open refused: start_failed, the replica's session dead; inputs behind it fail with it.
      w.answerWith = (name) => (name === 'sessions.open' ? { ok: false, error: { code, message: 'no' } } : undefined);
      w.disconnect();
      const other = w.open();
      const behind = w.send(other, 'behind the open');
      w.connect();
      await w.settle();
      const failed = of(w.taken(), 'start_failed').find((event) => event.sessionId === other);
      expect(failed).toMatchObject({ error: { code }, failed: [behind] });
      expect(w.proxy.get(other)).toMatchObject({ status: 'ended', dead: true, endReason: 'failed' });
      expect(w.proxy.input(other, behind)?.delivery).toBe('failed');
      expect(() => w.send(other, 'more')).toThrow();
      // A stop of it sends nothing: it never was on the device.
      const before = w.commandRows(other).length;
      w.stop(other);
      expect(w.commandRows(other)).toHaveLength(before);
    });

  it('an interrupt or a stop refused: only logged', async () => {
    const w = await world();
    const id = await running(w);
    w.answerWith = (name) =>
      name === 'sessions.interrupt' || name === 'sessions.stop'
        ? { ok: false, error: { code: 'internal_error', message: 'no' } }
        : undefined;
    w.device.runner.hold('send');
    w.send(id, 'work');
    await w.settle();
    expect(w.interrupt(id)).toBe('turn');
    w.stop(id);
    await w.settle();
    const before = w.taken().length;
    expect(
      w
        .commandRows(id)
        .slice(-2)
        .map((row) => [row.kind, row.state]),
    ).toEqual([
      ['interrupt', 'failed'],
      ['stop', 'failed'],
    ]);
    expect(w.taken()).toHaveLength(before);
  });

  it('session_not_found: the device lost the session', async () => {
    const w = await world();
    const id = await running(w);
    w.answerWith = (name) =>
      name === 'sessions.send' ? { ok: false, error: { code: 'session_not_found', message: 'none' } } : undefined;
        const input = w.send(id, 'nobody there');
    await w.settle();
    expect(w.syncRow(id)?.lost).toBe(true);
    // The input never reached the agent: it goes with recovery_failed, not in an input_failed of its own.
    expect(of(w.taken(), 'recovery_failed').at(-1)).toMatchObject({
      retryable: false,
      error: { code: 'device_store_lost' },
      inputs: [input],
    });
    expect(of(w.taken(), 'input_failed')).toEqual([]);
    expect(w.proxy.input(id, input)?.delivery).toBe('failed');
    expect(w.proxy.get(id)).toMatchObject({ status: 'ended', dead: true });
    expect(w.commandRows(id).at(-1)).toMatchObject({ state: 'failed', error: { code: 'device_store_lost' } });
      });
});

describe('question 1, what input reads (D27)', () => {
  it('the replica once the device has it; the command before that; undefined for none', async () => {
    const w = await world();
    const id = await running(w);
    w.disconnect();
    const input = w.send(id, 'read me');
    expect(w.proxy.input(id, input)).toEqual({
      inputId: input,
      item: null,
      delivery: 'queued',
      sentAt: null,
      turn: null,
      inferred: false,
      unattributed: false,
      origin: null,
    });
    expect(w.proxy.input(id, '00000000-0000-4000-8000-999999999999')).toBeUndefined();
    // Answered, the replica a moment behind: still queued, not unknown.
    w.connect();
    w.dropUp = (frame) => frame.kind === 'sessions.replica';
    await w.settle();
    expect(w.commandRows(id).at(-1)?.state).toBe('done');
    expect(w.proxy.input(id, input)).toMatchObject({ item: null, delivery: 'queued' });
    w.dropUp = undefined;
    w.disconnect();
    w.connect();
    await w.settle();
        expect(w.proxy.input(id, input)).toMatchObject({ delivery: 'delivered' });
    expect(w.proxy.input(id, input)?.item).toBeGreaterThan(0);
  });

  it('a busy session by the inputs on their way, an interrupt counts them', async () => {
    const w = await world();
    const id = await running(w);
    w.disconnect();
    expect(w.proxy.get(id)).toMatchObject({ working: false, interruptible: false, busySince: null });
    w.send(id, 'queued');
    expect(w.proxy.get(id)).toMatchObject({
      working: true,
      interruptible: true,
      busySince: '2026-12-01T10:00:05.000Z',
      quietSince: null,
    });
    expect(w.interrupt(id)).toBe('turn');
    expect(w.commandRows(id).map((row) => row.kind)).toEqual(['open', 'send', 'interrupt']);
  });

  it('an ended session with an input on its way reads as recovering', async () => {
    const w = await world();
    const id = await running(w);
    w.emit(id, [claude.ended('lost')]);
    await w.tick(5_000);
    w.disconnect();
    w.send(id, 'come back');
    expect(w.proxy.get(id)).toMatchObject({ status: 'ended', recovering: true, working: false });
  });
});

describe('the sessions from before phase 5 (question 10)', () => {
  it('legacy() says which: the migration’s, not one the device made or lost, nor one the proxy does not know', async () => {
    const w = await world();
    const now = w.clock.now().toISOString();
    w.server.db.transaction((tx) => {
      tx.insert(asReplicaSessions)
        .values({
          ...openRow({ owner: OWNER, deviceId: DEVICE, cwd: '/tmp/work', agent: 'claude' }, 'as_legacy', now),
          status: 'ended',
          endReason: 'lost',
          endedAt: now,
          dead: true,
        })
        .run();
      tx.insert(asReplicaSync).values({ sessionId: 'as_legacy', deviceId: DEVICE, origin: 'legacy', dead: true }).run();
    });
    const fresh = await running(w);
    w.answerWith = (name) =>
      name === 'sessions.interrupt' ? { ok: false, error: { code: 'session_not_found', message: 'none' } } : undefined;
    w.device.runner.hold('send');
    w.send(fresh, 'busy');
    await w.settle();
    w.interrupt(fresh);
    await w.settle();
    expect(w.syncRow(fresh)?.lost).toBe(true);
    expect(w.proxy.legacy('as_legacy')).toBe(true);
    expect(w.proxy.legacy(fresh)).toBe(false);
    expect(w.proxy.legacy('as_nowhere')).toBe(false);
  });
});

describe('stopping (question 1「停止和排着的命令」)', () => {
  it('a session from before phase 5 or one the device lost: no command', async () => {
    const w = await world();
    const now = w.clock.now().toISOString();
    w.server.db.transaction((tx) => {
      tx.insert(asReplicaSessions)
        .values({
          ...openRow({ owner: OWNER, deviceId: DEVICE, cwd: '/tmp/work', agent: 'claude' }, 'as_legacy', now),
          status: 'ended',
          endReason: 'lost',
          endedAt: now,
          dead: true,
        })
        .run();
      tx.insert(asReplicaSync).values({ sessionId: 'as_legacy', deviceId: DEVICE, origin: 'legacy' }).run();
    });
    w.stop('as_legacy');
    expect(() => w.send('as_legacy', 'no')).toThrow();
    const lost = await running(w);
    w.answerWith = (name) =>
      name === 'sessions.interrupt' ? { ok: false, error: { code: 'session_not_found', message: 'none' } } : undefined;
    w.device.runner.hold('send');
    w.send(lost, 'busy');
    await w.settle();
    w.interrupt(lost);
    await w.settle();
    expect(w.syncRow(lost)?.lost).toBe(true);
    const before = w.commandRows(lost).length;
    w.stop(lost);
    expect(w.commandRows('as_legacy')).toEqual([]);
    expect(w.commandRows(lost)).toHaveLength(before);
  });

  it('never-sent sends and interrupts before it fail (session_ended); sent ones go before the stop, in order', async () => {
    const w = await world();
    const id = await running(w);
    w.device.runner.hold('send');
    w.holdAnswer = (name) => name === 'sessions.send';
    const sent = w.send(id, 'sent');
    await w.settle();
    w.disconnect();
    const never = w.send(id, 'never sent');
    w.server.db.transaction((tx) => w.proxy.interrupt(tx, id));
    w.stop(id);
    expect(w.commandRows(id).map((row) => [row.kind, row.state])).toEqual([
            ['open', 'done'],
      ['send', 'sent'],
      ['send', 'failed'],
      ['interrupt', 'failed'],
      ['stop', 'pending'],
    ]);
    await w.settle();
    expect(of(w.taken(), 'input_failed').map(({ input, error }) => [input, error.code])).toEqual([
      [never, 'session_ended'],
    ]);
    expect(w.proxy.get(id)?.stopRequested).toBe(true);
    w.holdAnswer = undefined;
    w.connect();
    await w.settle();
    expect(w.commands.slice(-2).map((command) => command.name)).toEqual(['sessions.send', 'sessions.stop']);
    expect(sendsOnDevice(w, id)).toEqual([sent]);
  });

  it('an open never sent: stop goes with it, no process, one ended; an input after it brings it back', async () => {
    const w = await world();
    w.disconnect();
    const id = w.open();
    w.stop(id);
    expect(w.commandRows(id).map((row) => [row.kind, row.payload.stop])).toEqual([['open', true]]);
    w.connect();
    await w.settle();
    expect(w.device.runner.of('start', id)).toEqual([]);
    expect(of(w.taken(), 'ended').map(({ reason }) => reason)).toEqual(['stopped']);
    const input = w.send(id, 'back');
    await w.tick(1_000);
    expect(w.device.runner.of('start', id)).toHaveLength(1);
    w.started(id);
    await w.settle();
    expect(sendsOnDevice(w, id)).toEqual([input]);
  });

  it("the proxy's wait ends with the stop, without a resumed", async () => {
    const w = await world();
    const id = await running(w);
    w.disconnect();
        w.send(id, 'waits');
    await w.settle();
    await w.tick(31_000);
    expect(of(w.taken(), 'waiting')).toHaveLength(1);
    w.stop(id);
    expect(w.syncRow(id)?.offline).toBe(null);
    expect(w.proxy.get(id)?.wait).toBe(null);
    w.connect();
    await w.tick(0);
    expect(of(w.taken(), 'resumed')).toEqual([]);
  });

  it('stopped, brought back, stopped again: the second stop is run too, the process is gone', async () => {
    const w = await world();
    const id = await running(w);
    w.stop(id);
    await w.settle();
    w.emit(id, [claude.ended('stopped')]);
    await w.tick(1_000);
    w.send(id, 'again');
    await w.tick(1_000);
    w.started(id);
    await w.settle();
    w.stop(id);
    await w.settle();
    expect(w.device.runner.of('stop', id)).toHaveLength(2);
    w.emit(id, [claude.ended('stopped')]);
    await w.tick(1_000);
    expect(w.proxy.get(id)).toMatchObject({ status: 'ended', endReason: 'stopped' });
    expect(w.device.runner.device(DEVICE).sessions.get(id)?.alive).toBe(false);
  });
});

describe('after the reconciliation, the answered commands are gone over', () => {
  /** Runs `act` with the replica frames of the session lost, then the device's store goes back to before it. */
  async function lostWithStore(w: ProxyWorld, id: string, act: () => void): Promise<void> {
    const before = copyOf(w.store);
    w.dropUp = (frame) => frame.kind !== 'sessions.synced' && 'sessionId' in frame && frame.sessionId === id;
    act();
    await w.settle();
    w.dropUp = undefined;
    w.restartDevice(before);
    await w.tick(1_000);
  }

  it('a send answered and lost with the store: input_failed lost_on_device, not sent again', async () => {
    const w = await world();
    const id = await running(w);
    let input = '';
    await lostWithStore(w, id, () => {
      input = w.send(id, 'gone');
    });
    expect(w.commandRows(id).at(-1)).toMatchObject({
      kind: 'send',
      state: 'failed',
      confirmed: true,
      error: { code: 'lost_on_device' },
    });
    expect(of(w.taken(), 'input_failed').map(({ input: failed, error }) => [failed, error.code])).toEqual([
      [input, 'lost_on_device'],
    ]);
    expect(w.commands.filter((command) => command.name === 'sessions.send')).toHaveLength(1);
  });

  it('a stop lost with the store of a running session: put in line again, the session stays stopped', async () => {
    const w = await world();
    const id = await running(w, {});
    w.server.db.update(asReplicaSessions).set({ autoInput: AUTO }).where(eq(asReplicaSessions.id, id)).run();
    w.store.db.update(asSessions).set({ autoInput: AUTO }).where(eq(asSessions.id, id)).run();
    w.device.runner.hold('send');
    w.send(id, 'at work');
    await w.settle();
    await lostWithStore(w, id, () => w.stop(id));
    await w.tick(1_000);
    const stops = w.commandRows(id).filter((row) => row.kind === 'stop');
    expect(stops.map((row) => [row.state, row.confirmed])).toEqual([
      ['done', true],
      ['done', false],
    ]);
    expect(stops[0]!.key).not.toBe(stops[1]!.key);
    const device = rowsOf(w, id).device.session!;
    expect(device).toMatchObject({ status: 'ended', stopRequested: true });
    expect(w.device.runner.device(DEVICE).sessions.get(id)?.alive ?? false).toBe(false);
  });

  it('a stop of an ended session lost with the store: neither side lists it, the stop is put in line again', async () => {
    const w = await world();
    const id = await running(w);
    w.emit(id, [claude.ended('lost')]);
    await w.tick(5_000);
    await lostWithStore(w, id, () => w.stop(id));
    const stops = w.commandRows(id).filter((row) => row.kind === 'stop');
    expect(stops.map((row) => [row.state, row.confirmed])).toEqual([
      ['done', true],
      ['done', false],
    ]);
    const rows = rowsOf(w, id);
    expect(rows.device.session).toMatchObject({ status: 'ended', stopRequested: true });
    expect(rows.replica).toEqual(rows.device);
  });

  it('the server back to a commit, the device further back: the sends it had confirmed are gone over', async () => {
    const w = await world();
    const id = await running(w);
    const store = copyOf(w.store);
    const input = w.send(id, 'only on the device that went back');
    await w.settle();
    w.disconnect();
    w.connect();
    await w.settle();
    expect(w.commandRows(id).at(-1)).toMatchObject({ kind: 'send', state: 'done', confirmed: true });
    const server = copyOf(w.server);
    w.restartDevice(store);
    await w.tick(1_000);
    // The device goes on: a normal batch acknowledged clears its mark of going back, so the whole push after the
    // server's going back is not rolledBack.
    const next = w.send(id, 'after');
    await w.tick(1_000);
    w.started(id);
    w.emit(id, claude.turn({ inputs: [next], reply: 'ok' }));
    await w.tick(5_000);
    w.restartServer(server);
    await w.tick(1_000);
    expect(w.commandRows(id).at(-1)).toMatchObject({ state: 'failed', confirmed: true, error: { code: 'lost_on_device' } });
    expect(of(w.taken(), 'input_failed').map(({ input: failed, error }) => [failed, error.code])).toEqual([
      [input, 'lost_on_device'],
    ]);
    expect(w.proxy.input(id, input)?.delivery).toBe('failed');
    expect(w.proxy.get(id)).toMatchObject({ working: false, recovering: false });
  });

  it('an open answered and lost with the store: the device lost the session', async () => {
    const w = await world();
    let id = '';
    await lostWithStore(w, 'as_1', () => {
      id = w.open();
    });
    expect(w.syncRow(id)).toMatchObject({ lost: true });
    expect(kinds(w.taken().filter((event) => event.sessionId === id))).toEqual(['ended', 'recovery_failed']);
    expect(w.commandRows(id)[0]).toMatchObject({ kind: 'open', state: 'done', confirmed: true });
  });

  it('confirmed commands are not looked at again', async () => {
    const w = await world();
    const id = await running(w);
    const input = w.send(id, 'seen');
    await w.settle();
    w.disconnect();
    w.connect();
    await w.settle();
    expect(w.commandRows(id).map((row) => row.confirmed)).toEqual([true, true]);
    // The replica loses the item behind the proxy's back: a confirmed send is not failed for it.
    w.server.db.delete(asReplicaItems).where(eq(asReplicaItems.inputUuid, input)).run();
    w.disconnect();
    w.connect();
    await w.settle();
    expect(of(w.taken(), 'input_failed')).toEqual([]);
  });
});

describe('the device lost its record (question 7)', () => {
  it('another store: ended with the batch at work in handed, recovery_failed with the queued inputs and those on their way', async () => {
    const w = await world();
    const working = await running(w);
    const handed = w.send(working, 'at work');
    await w.settle();
    w.emit(working, claude.taken(handed, 'at work'));
    await w.settle();
    w.device.runner.hold('start');
    const starting = w.open();
    const queued = w.send(starting, 'queued on the device');
    await w.settle();
    expect(rowsOf(w, starting).replica.items.map((item) => item.delivery)).toEqual(['queued']);
    w.disconnect();
    const onItsWay = w.send(starting, 'still on its way');
    w.restartDevice(await deviceDb());
    await w.tick(1_000);
    const events = w.taken();
    const ended = of(events, 'ended').find((event) => event.sessionId === working)!;
    expect(ended).toMatchObject({ reason: 'lost', error: { code: 'device_store_lost' } });
    expect(ended.lastEnd.handed).toEqual([handed]);
    const failed = of(events, 'recovery_failed').find((event) => event.sessionId === starting)!;
    expect(failed).toMatchObject({ retryable: false, error: { code: 'device_store_lost' } });
    expect(failed.inputs).toEqual([queued, onItsWay]);
    expect(rowsOf(w, starting).replica.items.map((item) => item.delivery)).toEqual(['failed']);
    expect(w.proxy.get(starting)).toMatchObject({ status: 'ended', dead: true });
    // The new store does not get them: known false from now on.
    expect(w.device.runner.of('start')).toEqual([]);
    expect(
      w.proxy.onHello(DEVICE, {
        sessionsStore: { id: 'x', state: 'ready' },
        sync: [{ sessionId: working, changeSeq: 1 }],
      }),
    ).toEqual([{ sessionId: working, known: false, replicaSeq: 0, seenSeq: 0, eventId: 0 }]);
  });

  it('missing: an open still on its way is sent; an answered one is lost', async () => {
    const w = await world();
    // The same store, from before both sessions: the device answers both missing.
    const before = copyOf(w.store);
    const answered = await running(w);
    w.disconnect();
    const pending = w.open();
    w.restartDevice(before);
    await w.tick(1_000);
    expect(w.syncRow(answered)?.lost).toBe(true);
    expect(w.syncRow(pending)?.lost).toBe(false);
    expect(of(w.taken(), 'recovery_failed').map((event) => event.sessionId)).toEqual([answered]);
    expect(w.device.runner.of('start', pending)).toHaveLength(1);
    expect(w.commandRows(pending)[0]).toMatchObject({ kind: 'open', state: 'done' });
  });

  it('a lost session sends no command and its stop writes none', async () => {
    const w = await world();
    const id = await running(w);
    w.restartDevice(await deviceDb());
    await w.tick(1_000);
    expect(w.syncRow(id)?.lost).toBe(true);
    const before = w.commandRows(id).length;
    w.stop(id);
    expect(w.commandRows(id)).toHaveLength(before);
    expect(() => w.send(id, 'no')).toThrow();
  });
});

describe('the replica (question 3)', () => {
  it("a batch whose base is not the replica's is not stored, its last frame answered stale", async () => {
    const w = await world();
    const id = await running(w);
    const replicaSeq = w.syncRow(id)!.replicaSeq;
    const session = rowsOf(w, id).device.session!;
    w.down.length = 0;
    const frame = {
      kind: 'sessions.replica' as const,
      sessionId: id,
      base: replicaSeq - 1,
      seq: replicaSeq + 5,
      items: [],
    };
    const reply: unknown[] = [];
    // A frame of a batch that is not the last: not stored, not answered.
    (w as unknown as { reply: (m: unknown) => void }).reply = (message) => reply.push(message);
    w.proxy.onFrame(DEVICE, { ...frame, last: false });
    w.proxy.onFrame(DEVICE, { ...frame, last: true, session: { ...session, turnCount: 99 }, reports: [] });
    expect(reply).toEqual([
      {
        kind: 'sessions.replica.ack',
        sessionId: id,
        seq: replicaSeq + 5,
        stale: { replicaSeq, seenSeq: replicaSeq, eventId: w.syncRow(id)!.eventId },
      },
    ]);
    expect(w.proxy.get(id)?.turnCount).toBe(1);
    expect(w.syncRow(id)?.replicaSeq).toBe(replicaSeq);
  });

  it('the server back to a moment the session was in the recovery queue: listed at the reconnection, the replica is the device again', async () => {
    const w = await world();
    const id = await running(w);
    // Claude is paused (its process ends, halted); an input puts the session in the recovery queue, where it
    // waits for the pause to end.
    w.device.runner.device(DEVICE).halt();
    await w.tick(1_000);
    w.send(id, 'waits for the pause');
    await w.tick(1_000);
    expect(rowsOf(w, id).replica.session?.recovering).not.toBe(null);
    const server = copyOf(w.server);
    // Then it is stopped: out of the queue, ended; the device's rows all acknowledged.
    w.stop(id);
    await w.tick(5_000);
    expect(w.device.sessions.get(id)).toMatchObject({ status: 'ended', recovering: false, stopRequested: true });
    w.restartServer(server);
    await w.tick(1_000);
    const rows = rowsOf(w, id);
    expect(rows.replica).toEqual(rows.device);
    expect(w.proxy.get(id)).toEqual(w.device.sessions.get(id));
  });

  it('a whole push replaces by ranges: each frame lands without a clash, the replica ends as the device', async () => {
    const w = await world();
    const id = await running(w);
    const copy = copyOf(w.store);
    for (let n = 0; n < 3; n++) {
      const input = w.send(id, `before ${n}`);
      await w.settle();
      w.emit(
        id,
        claude.turn({ inputs: [input], talk: Array.from({ length: 150 }, (_, at) => `line ${at}`), reply: 'ok' }),
      );
      await w.tick(5_000);
    }
    // Back to the copy: the same ords and inputs come again under other numbers (another session numbers too).
    // The replica is ahead of the device now: it pushes the session whole, in frames of at most 200 items.
    const full: number[] = [];
    w.dropUp = (frame) => {
      if (frame.kind === 'sessions.replica' && frame.full) full.push(frame.items.length);
      return false;
    };
    w.restartDevice(copy);
    await w.tick(1_000);
    for (let n = 0; n < 2; n++) {
      const input = w.send(id, `after ${n}`);
      await w.settle();
      w.emit(
        id,
        claude.turn({ inputs: [input], talk: Array.from({ length: 220 }, (_, at) => `again ${at}`), reply: 'ok' }),
      );
      await w.tick(5_000);
    }
    expect(full.length).toBeGreaterThan(0);
    expect(w.rejected).toEqual([]);
    const rows = rowsOf(w, id);
    expect(rows.replica).toEqual(rows.device);
  });
});

describe('replica events', () => {
  it("each device event is stored once and handed over once, the proxy's own beside them", async () => {
    const w = await world();
    const id = await running(w);
    w.disconnect();
    w.connect();
    await w.settle();
    const events = replicaEvents(w, id);
    expect(new Set(events.map((event) => event.dedupeKey)).size).toBe(events.length);
    expect(w.taken().map((event) => event.id)).toEqual(events.map((event) => event.id));
  });
});
