import { describe, expect, it, vi } from '@vibench/test-kit';
import type { CommandPayload } from '@vibench/protocol';
import type { LocalCommandPayload } from '../src/runner.ts';
import type { DeviceCommandName } from '../src/device/sync.ts';
import { claude, fail } from '../src/testing.ts';
import {
  DEVICE,
  deviceRows,
  eventFrames,
  input,
  openOf,
  replicaFrames,
  replicaRows,
  started,
  syncOf,
  turn,
  world,
  type World,
} from './support/device.ts';
import { AUTO } from './support/host.ts';

// The device's side of the sessions (sessions-on-device.md step 6「验」), against a server that answers by
// script (support/replica-server.ts): the four commands once by their keys, going over the welcome when the
// device connects (question 3), the Claude API keys of the starts (D19) and the retention periods.

const DAY = 24 * 60 * 60_000;

it('the device tick searches by key or scans only partial indexes on sessions', async () => {
  const w = await world();
  w.server.config = { ...w.server.config, idleTimeoutMs: 60_000 };
  w.connect();
  await w.settle();
  const { client } = w.store;
  const prepare = vi.spyOn(client, 'prepare');
  w.device.tick();
  const queries = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes('as_sessions'));
  prepare.mockRestore();
  w.device.close();

  const partial = client.prepare('SELECT name FROM pragma_index_list(?) WHERE partial = 1').all('as_sessions');
  const plans = queries.flatMap((sql) => {
    const params = Array(sql.split('?').length - 1).fill(null);
    return client
      .prepare('EXPLAIN QUERY PLAN ' + sql)
      .all(...params)
      .map((row) => String(row.detail));
  });
  expect(plans.some((plan) => plan.includes('as_sessions'))).toBe(true);
  expect(
    plans.filter(
      (plan) => plan.startsWith('SCAN as_sessions') && !partial.some(({ name }) => plan.endsWith('INDEX ' + name)),
    ),
  ).toEqual([]);
});

/** What the device's store holds of the sessions, raw. */
function dump(w: World) {
  const all = (query: string) => w.store.client.prepare(query).all();
  return {
    sessions: all('SELECT * FROM as_sessions ORDER BY id'),
    items: all('SELECT * FROM as_items ORDER BY id'),
    outbox: all('SELECT * FROM as_outbox ORDER BY id'),
    applied: all('SELECT * FROM as_applied ORDER BY session_id, key'),
    secrets: all('SELECT * FROM as_secrets ORDER BY session_id'),
  };
}

const count = (w: World, table: string, sessionId: string) =>
  (w.store.client.prepare(`SELECT count(*) AS n FROM ${table} WHERE session_id = ?`).get(sessionId) as { n: number }).n;

/** The frames the device sent from this index on. */
const since = (w: World, from: number) => w.device.sent.slice(from);

async function connected(): Promise<World> {
  const w = await world();
  w.connect();
  await w.settle();
  return w;
}

describe('the commands, once each by their key', () => {
  it('each of the four, again and out of order, leaves the store as running it once did, and answers the same', async () => {
    const w = await connected();
    w.server.expect('as_1');
    const commands: [DeviceCommandName, CommandPayload<DeviceCommandName>][] = [
      ['sessions.open', openOf('as_1')],
      ['sessions.send', { sessionId: 'as_1', inputId: w.uuid(), text: 'first' }],
      ['sessions.interrupt', { sessionId: 'as_1', commandId: w.uuid() }],
      ['sessions.stop', { sessionId: 'as_1', commandId: w.uuid() }],
    ];
    // Each after the one before has gone its way: the open's start is out before the stop comes.
    const answers = [];
    for (const [name, payload] of commands) {
      answers.push(w.device.command(name, payload));
      await w.settle();
    }
    expect(answers.every((answer) => answer.ok)).toBe(true);
    const once = dump(w);
    const order = w.device.runner.order('as_1');
    expect(order).toEqual(['start', 'stop']);
    for (const replay of [
      [3, 0, 2, 1],
      [1, 1, 0, 3, 2],
      [2, 3, 3, 0, 1, 1],
    ]) {
      for (const at of replay) expect(w.device.command(...commands[at]!)).toEqual(answers[at]);
      await w.settle();
      expect(dump(w)).toEqual(once);
      expect(w.device.runner.order('as_1')).toEqual(order);
    }
  });

  it('an open with stop starts no process and ends the session once; a send later brings it back', async () => {
    const w = await connected();
    w.server.expect('as_1');
    expect(w.device.command('sessions.open', openOf('as_1', { stop: true })).ok).toBe(true);
    await w.settle();
    expect(w.device.runner.of('start')).toHaveLength(0);
    expect(w.server.events.map((event) => event.event)).toEqual(['ended']);
    expect(input(w, 'as_1', w.uuid()).ok).toBe(true);
    await w.settle();
    expect(w.device.runner.of('start', 'as_1')).toHaveLength(1);
  });

  it('a session stopped twice is stopped twice: the second stop has a key of its own', async () => {
    const w = await connected();
    await started(w, 'as_1');
    const first = { sessionId: 'as_1', commandId: w.uuid() };
    w.device.command('sessions.stop', first);
    await w.settle();
    expect(w.device.runner.of('stop', 'as_1')).toHaveLength(1);
    w.emit('as_1', [claude.ended('stopped')]);
    await w.settle();
    input(w, 'as_1', w.uuid());
    await w.settle();
    expect(w.device.runner.of('start', 'as_1')).toHaveLength(2);
    w.emit('as_1', [claude.started()]);
    await w.settle();
    w.device.command('sessions.stop', { sessionId: 'as_1', commandId: w.uuid() });
    w.device.command('sessions.stop', first);
    await w.settle();
    expect(w.device.runner.of('stop', 'as_1')).toHaveLength(2);
  });

  it('a refused command keeps nothing: the protocol code, and the same command runs once it can', async () => {
    const w = await connected();
    const inputId = w.uuid();
    expect(input(w, 'as_9', inputId)).toEqual({
      ok: false,
      error: { code: 'session_not_found', message: 'no session as_9' },
    });
    expect(count(w, 'as_applied', 'as_9')).toBe(0);
    w.server.expect('as_9');
    w.device.command('sessions.open', openOf('as_9'));
    expect(input(w, 'as_9', inputId).ok).toBe(true);
    expect(count(w, 'as_applied', 'as_9')).toBe(2);
  });
});

describe('connecting: going over the welcome (question 3)', () => {
  it('A ≤ R (an acknowledgement lost on the way): the server has it up to R, only what came after goes, the observations once', async () => {
    const w = await connected();
    await started(w, 'as_1');
    w.emit('as_1', [claude.rateLimit(new Date(w.clock.at + DAY), 'allowed')]);
    await w.settle();
    expect(w.server.reports).toHaveLength(1);
    // Away, a row and an observation; back, they go in one batch, which lands; its acknowledgement is
    // lost, and the connection with it.
    w.device.disconnect();
    w.emit('as_1', [claude.text('one'), claude.rateLimit(new Date(w.clock.at + DAY), 'allowed')]);
    await w.settle();
    w.device.dropDown = (message) => message.kind === 'sessions.replica.ack';
    w.connect();
    await w.settle();
    w.device.disconnect();
    w.device.dropDown = undefined;
    const r = w.server.cursor('as_1').replicaSeq;
    expect(syncOf(w.store.db, 'as_1')!.ackedSeq).toBeLessThan(r);
    expect(w.server.reports).toHaveLength(2);
    // Something new while it is away.
    w.emit('as_1', [claude.text('two')]);
    await w.settle();
    expect(w.device.sync.settled()).toBe(false);
    const from = w.device.sent.length;
    w.connect();
    await w.settle();
    const frames = replicaFrames(since(w, from), 'as_1');
    expect(frames.some((frame) => frame.full)).toBe(false);
    expect(frames[0]!.base).toBe(r);
    const two = deviceRows(w.store.db, 'as_1').items.at(-1)!;
    expect(frames.flatMap((frame) => frame.items.map((item) => item.id))).toEqual([two.id]);
    expect(w.server.reports).toHaveLength(2);
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
  });

  it('R < A (the server went back): the whole session again, and the events acknowledged after E', async () => {
    const w = await connected();
    await started(w, 'as_1');
    const early = w.server.snapshot();
    const inputId = w.uuid();
    input(w, 'as_1', inputId);
    await w.settle();
    await turn(w, 'as_1', [inputId]);
    await w.tick(5_000);
    const uids = w.server.events.map((event) => event.uid);
    expect(uids.length).toBeGreaterThan(early.events.length);
    w.device.disconnect();
    w.server.restore(early);
    const from = w.device.sent.length;
    const framesFrom = w.server.frames.length;
    w.connect();
    await w.settle();
    const frames = replicaFrames(since(w, from), 'as_1');
    expect(frames.at(-1)).toMatchObject({ full: true, last: true });
    // sessions.synced only once the server has it all: the commands may come after it.
    const got = w.server.frames.slice(framesFrom).map((frame) => frame.kind);
    expect(got.at(-1)).toBe('sessions.synced');
    expect(got.filter((kind) => kind === 'sessions.event')).toHaveLength(uids.length - early.events.length);
    expect(frames.at(-1)).not.toHaveProperty('rolledBack');
    expect(w.server.events.map((event) => event.uid)).toEqual(uids);
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
    expect(w.server.synced.at(-1)).toEqual([]);
    expect(w.server.violations).toEqual([]);
  });

  it('S > B (the device went back): the whole session with rolledBack; cut off midway, connected again, still so', async () => {
    const w = await connected();
    await started(w, 'as_1');
    w.emit(
      'as_1',
      Array.from({ length: 250 }, (_, at) => claude.text(`line ${at}`)),
    );
    await w.settle();
    const before = w.copy();
    const inputId = w.uuid();
    input(w, 'as_1', inputId);
    await w.settle();
    await turn(w, 'as_1', [inputId]);
    expect(w.server.cursor('as_1').replicaSeq).toBe(syncOf(w.store.db, 'as_1')!.changeSeq);
    w.restart(before);
    w.device.dropUp = (frame) => frame.kind === 'sessions.replica' && frame.last;
    let from = w.device.sent.length;
    w.connect();
    await w.settle();
    const cut = replicaFrames(since(w, from), 'as_1');
    expect(cut.length).toBeGreaterThan(1);
    expect(cut.every((frame) => frame.full)).toBe(true);
    w.device.disconnect();
    w.device.dropUp = undefined;
    expect(syncOf(w.store.db, 'as_1')!.bootSeq).not.toBeNull();
    from = w.device.sent.length;
    w.connect();
    await w.settle();
    expect(replicaFrames(since(w, from), 'as_1').find((frame) => frame.last)).toMatchObject({
      full: true,
      rolledBack: true,
    });
    expect(syncOf(w.store.db, 'as_1')!.bootSeq).toBeNull();
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
  });

  it('the store went back and the start wrote before connecting: still rolled back; the new events have new uids', async () => {
    const w = await connected();
    await started(w, 'as_1');
    const before = w.copy();
    const inputId = w.uuid();
    input(w, 'as_1', inputId);
    await w.settle();
    await turn(w, 'as_1', [inputId]);
    await w.tick(5_000);
    const old = [...w.server.events];
    // The Dispatcher starts on the older store: the process is gone, its end and the tidy-up are written
    // (attachLocal) before it connects.
    w.restart(before);
    expect(syncOf(w.store.db, 'as_1')!.changeSeq).toBeGreaterThan(syncOf(w.store.db, 'as_1')!.bootSeq!);
    const from = w.device.sent.length;
    w.connect();
    await w.settle();
    expect(replicaFrames(since(w, from), 'as_1').find((frame) => frame.last)).toMatchObject({
      full: true,
      rolledBack: true,
    });
    const ended = eventFrames(since(w, from), 'as_1').find((frame) => frame.event === 'ended')!;
    const reused = old.find((event) => event.id === ended.id);
    expect(reused).toBeDefined();
    expect(reused!.uid).not.toBe(ended.uid);
    expect(w.server.events).toContainEqual(ended);
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
    expect(w.server.violations).toEqual([]);
  });

  it('a batch only its first frames landed of, then the device went back: rolled back, the copy as the device', async () => {
    const w = await connected();
    await started(w, 'as_1');
    const before = w.copy();
    w.device.disconnect();
    w.emit(
      'as_1',
      Array.from({ length: 250 }, (_, at) => claude.text(`line ${at}`)),
    );
    await w.settle();
    w.device.dropUp = (frame) => frame.kind === 'sessions.replica' && frame.last;
    w.connect();
    await w.settle();
    expect(w.server.cursor('as_1').partialSeq).not.toBeNull();
    expect(w.server.items('as_1').length).toBeGreaterThan(deviceRows(before.db, 'as_1').items.length);
    w.restart(before);
    const from = w.device.sent.length;
    w.connect();
    await w.settle();
    expect(replicaFrames(since(w, from), 'as_1').find((frame) => frame.last)).toMatchObject({
      full: true,
      rolledBack: true,
    });
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
    expect(w.server.cursor('as_1').partialSeq).toBeNull();
  });

  it('a session not listed changes later and its base is not the server’s: stale; gone over again, its events wait for it', async () => {
    const w = await connected();
    await started(w, 'as_1');
    const early = w.server.snapshot();
    const first = w.uuid();
    input(w, 'as_1', first);
    await w.settle();
    await turn(w, 'as_1', [first]);
    w.device.command('sessions.stop', { sessionId: 'as_1', commandId: w.uuid() });
    await w.settle();
    w.emit('as_1', [claude.ended('stopped')]);
    await w.tick(5_000);
    // The server went back to before most of it, and thinks the session over: neither side lists it.
    w.device.disconnect();
    w.server.restore(early);
    w.server.cursor('as_1').open = false;
    w.connect();
    await w.settle();
    expect(w.server.synced).toHaveLength(2);
    const from = w.device.sent.length;
    const framesFrom = w.server.frames.length;
    w.server.delayReplies = true;
    const second = w.uuid();
    input(w, 'as_1', second);
    await w.settle();
    w.emit('as_1', [claude.started(), ...claude.turn({ inputs: [second], reply: 'again' })]);
    await w.settle();
    // The batch went on from a number the server does not have; nothing of the events went yet.
    expect(replicaFrames(since(w, from), 'as_1')).toHaveLength(1);
    expect(eventFrames(since(w, from), 'as_1')).toHaveLength(0);
    w.server.release();
    await w.tick(5_000);
    const frames = w.server.frames.slice(framesFrom);
    const fullAt = frames.findIndex((frame) => frame.kind === 'sessions.replica' && frame.full && frame.last);
    const firstEvent = frames.findIndex((frame) => frame.kind === 'sessions.event');
    expect(fullAt).toBeGreaterThan(-1);
    expect(firstEvent).toBeGreaterThan(fullAt);
    expect(w.server.violations).toEqual([]);
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
  });

  it('known false, or listed by the hello and left out of the welcome: stopped, detached, not recovered', async () => {
    const w = await connected();
    await started(w, 'as_1');
    await started(w, 'as_2');
    w.device.disconnect();
    w.server.cursor('as_1').known = false;
    w.server.omit.add('as_2');
    const from = w.device.sent.length;
    w.connect();
    await w.settle();
    expect(
      w.device.runner
        .of('stop')
        .map((command) => command.target)
        .sort(),
    ).toEqual(['as_1', 'as_2']);
    expect(syncOf(w.store.db, 'as_1')!.detached).toBe(true);
    expect(syncOf(w.store.db, 'as_2')!.detached).toBe(true);
    w.emit('as_1', [claude.ended('stopped')]);
    w.emit('as_2', [claude.ended('stopped')]);
    await w.tick(5_000);
    expect(since(w, from).filter((frame) => 'sessionId' in frame)).toEqual([]);
    // A crash and a new start: they are not listed and do not come back.
    w.restart();
    const hello = w.device.sync.hello();
    expect(hello.sync).toEqual([]);
    w.connect();
    await w.tick(5_000);
    expect(w.device.runner.of('start')).toHaveLength(0);
  });

  it('no boot mark, and the server saw rows past C (a batch it only half landed): the whole session as rolled back', async () => {
    const w = await connected();
    await started(w, 'as_1');
    expect(syncOf(w.store.db, 'as_1')!.bootSeq).toBeNull();
    w.device.disconnect();
    const c = syncOf(w.store.db, 'as_1')!.changeSeq;
    w.server.cursor('as_1').partialSeq = c + 5;
    const from = w.device.sent.length;
    w.connect();
    await w.settle();
    const frames = replicaFrames(since(w, from), 'as_1');
    expect(frames.at(-1)).toMatchObject({ full: true, last: true, rolledBack: true });
  });

  it('an acknowledgement saying unknown: the session is stopped and detached', async () => {
    const w = await connected();
    await started(w, 'as_1');
    w.server.cursor('as_1').known = false;
    w.emit('as_1', [claude.text('more')]);
    await w.settle();
    expect(syncOf(w.store.db, 'as_1')!.detached).toBe(true);
    expect(w.device.runner.of('stop', 'as_1')).toHaveLength(1);
  });

  it('an event acknowledged as unknown while going over the backlog: sessions.synced goes at once, not at the next tick', async () => {
    const w = await connected();
    await started(w, 'as_1');
    w.device.disconnect();
    await turn(w, 'as_1', []);
    w.server.delayReplies = true;
    w.connect();
    await w.settle();
    expect(w.server.synced).toEqual([[]]);
    // The batch is acknowledged; the server forgets the session before its event comes.
    w.server.release();
    w.server.cursor('as_1').known = false;
    await w.settle();
    expect(syncOf(w.store.db, 'as_1')!.detached).toBe(true);
    expect(w.server.synced).toEqual([[], []]);
  });

  it('a detached session that ends while the device is away keeps nothing to push: settled', async () => {
    const w = await connected();
    await started(w, 'as_1');
    w.server.cursor('as_1').known = false;
    w.emit('as_1', [claude.text('more')]);
    await w.settle();
    expect(syncOf(w.store.db, 'as_1')!.detached).toBe(true);
    w.device.disconnect();
    w.emit('as_1', [claude.ended('stopped')]);
    await w.settle();
    expect(w.device.sync.settled()).toBe(true);
  });

  it('the sessions of the welcome the device does not have are missing in sessions.synced', async () => {
    const w = await world();
    w.server.expect('as_9');
    w.connect();
    await w.settle();
    expect(w.server.synced).toEqual([['as_9']]);
  });

  it('nothing to push: sessions.synced all the same, and the server can be reached from then on', async () => {
    const w = await world();
    expect(w.device.sync.host.serverReachable()).toBe(false);
    w.connect();
    await w.settle();
    expect(w.server.synced).toEqual([[]]);
    expect(w.device.sync.host.serverReachable()).toBe(true);
    expect(w.device.sync.settled()).toBe(true);
    w.device.disconnect();
    expect(w.device.sync.host.serverReachable()).toBe(false);
  });

  it('a whole push where an order or an input id moved to another number in the frame: no unique index broken', async () => {
    const w = await connected();
    await started(w, 'as_1');
    input(w, 'as_1', w.uuid());
    await w.settle();
    const before = w.copy();
    const moved = w.uuid();
    w.emit('as_1', [claude.text('x')]);
    input(w, 'as_1', moved);
    await w.settle();
    const old = w.server.items('as_1').find((item) => item.inputUuid === moved)!;
    w.restart(before);
    input(w, 'as_1', moved);
    await w.settle();
    const now = deviceRows(w.store.db, 'as_1').items.find((item) => item.inputUuid === moved)!;
    expect(now.id).not.toBe(old.id);
    expect(now.ord).toBe(old.ord);
    w.connect();
    await w.settle();
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
  });

  it('a whole push of an empty session: one last frame, no item, no event', async () => {
    const w = await connected();
    w.server.expect('as_1');
    const early = w.server.snapshot();
    w.device.command('sessions.open', openOf('as_1'));
    await w.settle();
    expect(deviceRows(w.store.db, 'as_1').items).toEqual([]);
    w.device.disconnect();
    w.server.restore(early);
    const from = w.device.sent.length;
    w.connect();
    await w.settle();
    expect(replicaFrames(since(w, from), 'as_1')).toEqual([
      expect.objectContaining({ full: true, last: true, after: 0, items: [], eventId: 0 }),
    ]);
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
  });

  it('a normal acknowledgement clears the boot mark: a plain server restart after it pushes nothing whole', async () => {
    const w = await connected();
    await started(w, 'as_1');
    w.device.command('sessions.stop', { sessionId: 'as_1', commandId: w.uuid() });
    await w.settle();
    w.emit('as_1', [claude.ended('stopped')]);
    await w.tick(5_000);
    w.server.cursor('as_1').open = false;
    w.restart();
    expect(syncOf(w.store.db, 'as_1')!.bootSeq).not.toBeNull();
    w.connect();
    await w.settle();
    // Not listed on either side: the mark stays until a batch of it is taken.
    expect(syncOf(w.store.db, 'as_1')!.bootSeq).not.toBeNull();
    input(w, 'as_1', w.uuid());
    await w.settle();
    expect(syncOf(w.store.db, 'as_1')!.bootSeq).toBeNull();
    w.device.disconnect();
    const from = w.device.sent.length;
    w.connect();
    await w.settle();
    expect(replicaFrames(since(w, from), 'as_1').some((frame) => frame.full)).toBe(false);
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
  });
});

describe('frames', () => {
  it('a batch goes in frames of at most 200 items and 1 MiB, in the order of the items, the session with the last', async () => {
    const w = await connected();
    await started(w, 'as_1');
    w.device.disconnect();
    w.emit('as_1', [
      ...Array.from({ length: 450 }, (_, at) => claude.text(`line ${at}`)),
      ...Array.from({ length: 3 }, (_, at) => claude.text(`${at}`.repeat(400_000))),
    ]);
    await w.settle();
    const from = w.device.sent.length;
    w.connect();
    await w.settle();
    const frames = replicaFrames(since(w, from), 'as_1');
    expect(frames.length).toBeGreaterThan(3);
    const ids = frames.flatMap((frame) => frame.items.map((item) => item.id));
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    for (const frame of frames) {
      expect(frame.items.length).toBeLessThanOrEqual(200);
      if (frame.items.length > 1) expect(new TextEncoder().encode(JSON.stringify(frame.items)).length).toBeLessThanOrEqual(1024 * 1024 + 1024);
      expect(frame.last).toBe(frame === frames.at(-1));
      expect('session' in frame).toBe(frame.last);
    }
    expect(replicaRows(w, 'as_1')).toEqual(deviceRows(w.store.db, 'as_1'));
  });

  it('a row too large for a frame goes without its detail, then with its long texts cut; the store keeps it whole', async () => {
    const w = await connected();
    await started(w, 'as_1');
    const huge = 'x'.repeat(9 * 1024 * 1024);
    w.emit('as_1', [claude.text(huge)]);
    await w.settle();
    const kept = deviceRows(w.store.db, 'as_1').items.at(-1)!;
    expect(JSON.stringify(kept.data)).toContain(huge);
    const pushed = replicaFrames(w.device.sent, 'as_1').flatMap((frame) => frame.items).find((item) => item.id === kept.id)!;
    expect(pushed.detail).toBeNull();
    const size = new TextEncoder().encode(JSON.stringify(pushed)).length;
    expect(size).toBeLessThan(2 * 1024 * 1024);
    expect(JSON.stringify(pushed.data)).toContain('cut on the device');
  });
});

describe('the Claude API key of a start (D19)', () => {
  const apiOpen = (sessionId: string) =>
    openOf(sessionId, { options: { provider: 'api', claudeCredentialUserId: `user-of-${sessionId}` } });
  const keyFor = (w: World) => {
    w.server.claudeApi = (request) => ({
      kind: 'sessions.claude_api',
      requestId: request.requestId,
      claudeAuth: { mode: 'api_key', apiKey: `key-of-${request.sessionId}` },
      version: 'v1',
    });
  };
  const requests = (w: World) => w.device.sent.filter((frame) => frame.kind === 'sessions.claude_api.request');
  const keyOf = (w: World, sessionId: string) =>
    (w.device.runner.of('start', sessionId)[0]?.payload as LocalCommandPayload<'session.start'> | undefined)?.claudeAuth;

  it('is asked for each session by its id right before its start, and taken by that start alone', async () => {
    const w = await connected();
    keyFor(w);
    for (const id of ['as_1', 'as_2']) {
      w.server.expect(id);
      w.device.command('sessions.open', apiOpen(id));
    }
    await w.settle();
    expect(
      requests(w)
        .map((frame) => (frame as { sessionId: string }).sessionId)
        .sort(),
    ).toEqual(['as_1', 'as_2']);
    expect(keyOf(w, 'as_1')).toEqual({ mode: 'api_key', apiKey: 'key-of-as_1' });
    expect(keyOf(w, 'as_2')).toEqual({ mode: 'api_key', apiKey: 'key-of-as_2' });
    expect(w.device.sync.host.resolveClaudeApi(DEVICE, 'user-of-as_1', 'as_1').ok).toBe(false);
  });

  /** A key that came while Claude was paused, so the start did not take it. */
  async function untaken() {
    let paused = false;
    const w = await world({ claudeBlocked: () => paused });
    w.connect();
    await w.settle();
    keyFor(w);
    w.server.delayReplies = true;
    w.server.expect('as_1');
    w.device.command('sessions.open', apiOpen('as_1'));
    await w.settle();
    expect(requests(w)).toHaveLength(1);
    paused = true;
    w.server.release();
    await w.settle();
    expect(w.device.runner.of('start')).toHaveLength(0);
    return { w, unpause: () => (paused = false) };
  }

  it('kept for 30 s', async () => {
    const { w, unpause } = await untaken();
    await w.tick(29_000);
    unpause();
    await w.tick(0);
    expect(keyOf(w, 'as_1')).toEqual({ mode: 'api_key', apiKey: 'key-of-as_1' });
    expect(requests(w)).toHaveLength(1);
  });

  it('forgotten after 30 s, and asked for again', async () => {
    const { w, unpause } = await untaken();
    await w.tick(30_000);
    expect(w.device.sync.host.resolveClaudeApi(DEVICE, null, 'as_1').ok).toBe(false);
    unpause();
    await w.tick(0);
    expect(requests(w)).toHaveLength(2);
  });

  it('past 30 s it is gone even before the device’s tick: not ready, not taken', async () => {
    const { w } = await untaken();
    w.clock.advance(30_000);
    expect(w.device.sync.host.claudeApiReady('as_1')).toBe(false);
    expect(w.device.sync.host.resolveClaudeApi(DEVICE, null, 'as_1').ok).toBe(false);
    expect(requests(w)).toHaveLength(2);
  });

  it('an answer for a session no longer waiting for its start is not kept', async () => {
    const w = await connected();
    keyFor(w);
    w.server.delayReplies = true;
    w.server.expect('as_1');
    w.device.command('sessions.open', apiOpen('as_1'));
    await w.settle();
    expect(requests(w)).toHaveLength(1);
    w.device.command('sessions.stop', { sessionId: 'as_1', commandId: w.uuid() });
    w.server.release();
    await w.settle();
    expect(w.device.sync.host.resolveClaudeApi(DEVICE, null, 'as_1').ok).toBe(false);
  });

  it('forgotten once the session no longer waits for its start', async () => {
    const { w } = await untaken();
    w.device.command('sessions.stop', { sessionId: 'as_1', commandId: w.uuid() });
    await w.tick(0);
    expect(w.device.sync.host.resolveClaudeApi(DEVICE, null, 'as_1').ok).toBe(false);
  });

  it('forgotten when the connection goes', async () => {
    const { w } = await untaken();
    w.device.disconnect();
    expect(w.device.sync.host.resolveClaudeApi(DEVICE, null, 'as_1').ok).toBe(false);
  });
});

describe('the clean-up of events after 7 days and commands after 30 days', () => {
  it('ended sessions lose their events and commands, keep their credential unless dead; the others keep all; a cleared one comes back as before', async () => {
    const w = await connected();
    await started(w, 'as_1');
    const first = w.uuid();
    input(w, 'as_1', first);
    await w.settle();
    await turn(w, 'as_1', [first]);
    w.device.command('sessions.stop', { sessionId: 'as_1', commandId: w.uuid() });
    await w.settle();
    w.emit('as_1', [claude.ended('stopped')]);
    await started(w, 'as_2');
    w.device.runner.next('start', fail('spawn_failed'));
    w.server.expect('as_3');
    w.device.command('sessions.open', openOf('as_3'));
    await w.settle();
    await w.tick(0);
    const dead = w.store.client.prepare('SELECT dead FROM as_sessions WHERE id = ?').get('as_3') as { dead: number };
    expect(dead.dead).toBe(1);
    expect(count(w, 'as_secrets', 'as_3')).toBe(0);
    for (const id of ['as_1', 'as_2']) {
      expect(count(w, 'as_events', id)).toBeGreaterThan(0);
      expect(count(w, 'as_applied', id)).toBeGreaterThan(0);
    }
    await w.tick(7 * DAY - 60_000);
    expect(count(w, 'as_events', 'as_1')).toBeGreaterThan(0);
    await w.tick(DAY);
    expect(count(w, 'as_events', 'as_1')).toBe(0);
    await w.tick(22 * DAY);
    expect(count(w, 'as_applied', 'as_1')).toBeGreaterThan(0);
    await w.tick(DAY);
    expect(count(w, 'as_applied', 'as_1')).toBe(0);
    expect(count(w, 'as_secrets', 'as_1')).toBe(1);
    expect(count(w, 'as_events', 'as_2')).toBeGreaterThan(0);
    expect(count(w, 'as_applied', 'as_2')).toBeGreaterThan(0);
    expect(count(w, 'as_secrets', 'as_2')).toBe(1);
    // Spoken to again: it comes back, numbering its events on from its row.
    const lastSeq = (
      w.store.client.prepare('SELECT last_seq FROM as_sessions WHERE id = ?').get('as_1') as {
        last_seq: number;
      }
    ).last_seq;
    const again = w.uuid();
    input(w, 'as_1', again);
    await w.settle();
    const start = w.device.runner.of('start', 'as_1').at(-1)!.payload as LocalCommandPayload<'session.start'>;
    expect(start.firstSeq).toBe(lastSeq + 1);
    w.emit('as_1', [claude.started()]);
    await w.settle();
    await turn(w, 'as_1', [again], 'back');
    expect(w.device.sessions.input('as_1', again)?.delivery).toBe('delivered');
    expect(count(w, 'as_events', 'as_1')).toBeGreaterThan(0);
  });

  it('after a restart the first one waits until nothing is on its way back, then is done once; the next a day later', async () => {
    const cleared: unknown[] = [];
    const log = { info: (message: string, data?: unknown) => void (message === 'cleared old raw events' && cleared.push(data)), warn() {}, error() {} };
    const w = await world({ log });
    w.connect();
    await w.settle();
    for (const id of ['as_old', 'as_later']) {
      await started(w, id);
      w.device.command('sessions.stop', { sessionId: id, commandId: w.uuid() });
      await w.settle();
      w.emit(id, [claude.ended('stopped')]);
      await w.settle();
      if (id === 'as_old') await w.tick(DAY);
    }
    for (const id of ['as_1', 'as_2']) {
      await started(w, id, { options: { autoInput: AUTO } });
      input(w, id, w.uuid());
      await w.settle();
    }
    // as_old ended over 7 days ago, as_later an hour short of it; as_1 and as_2 were at work when the device went down.
    w.store.client.exec(`UPDATE as_sessions SET ended_at = '${new Date(w.clock.now().getTime() - 8 * DAY).toISOString()}' WHERE id = 'as_old'`);
    w.store.client.exec(`UPDATE as_sessions SET ended_at = '${new Date(w.clock.now().getTime() - 7 * DAY + 3_600_000).toISOString()}' WHERE id = 'as_later'`);
    cleared.length = 0;
    w.restart();
    const back = () => w.store.client.prepare("SELECT id FROM as_sessions WHERE recovering IS NOT NULL OR status = 'starting'").all().length;
    // Before the server is there: both are held in the queue.
    await w.tick(1000);
    await w.tick(1000);
    expect(back()).toBe(2);
    expect(count(w, 'as_events', 'as_old')).toBeGreaterThan(0);
    w.connect();
    await w.settle();
    for (const left of [2, 1]) {
      await w.tick(1000);
      // The start that is out has no outcome yet, the other waits behind it.
      expect(back()).toBe(left);
      expect(count(w, 'as_events', 'as_old')).toBeGreaterThan(0);
      const [{ id }] = w.store.client.prepare("SELECT id FROM as_sessions WHERE status = 'starting'").all() as [{ id: string }];
      w.emit(id, [claude.started()]);
      await w.settle();
    }
    expect(back()).toBe(0);
    await w.tick(1000);
    expect(count(w, 'as_events', 'as_old')).toBe(0);
    expect(cleared).toHaveLength(1);
    await w.tick(DAY - 60_000);
    expect(count(w, 'as_events', 'as_later')).toBeGreaterThan(0);
    await w.tick(60_000);
    expect(count(w, 'as_events', 'as_later')).toBe(0);
    expect(cleared).toHaveLength(2);
  });
});

describe('the input and output of old steps', () => {
  /** as_old ended 8 days ago with one step; as_1 was at work when the device went down. */
  async function old(): Promise<World> {
    const w = await world();
    w.server.config = { ...w.server.config, stepDetailDays: 7 };
    w.connect();
    await w.settle();
    await started(w, 'as_old');
    w.emit('as_old', [claude.toolCall('c1', 'Bash', { command: 'pnpm test' }), claude.toolResult('c1', 'pass')]);
    w.device.command('sessions.stop', { sessionId: 'as_old', commandId: w.uuid() });
    await w.settle();
    w.emit('as_old', [claude.ended('stopped')]);
    await w.settle();
    await w.tick(0);
    w.clock.advance(8 * DAY);
    await started(w, 'as_1', { options: { autoInput: AUTO } });
    input(w, 'as_1', w.uuid());
    await w.settle();
    w.restart();
    return w;
  }
  const kept = (w: World) =>
    (w.store.client.prepare("SELECT value FROM as_meta WHERE key = 'step_detail_days'").get() as { value: string }).value;
  const detail = (w: World) => deviceRows(w.store.db, 'as_old').items.find((item) => item.kind === 'tool_call')!.detail;

  it('waits after a restart until nothing is on its way back, then goes, on the server’s copy too', async () => {
    const w = await old();
    for (let n = 0; n < 3; n++) await w.tick(1_000);
    expect(detail(w)).toMatchObject({ result: { text: 'pass' } });
    w.connect();
    await w.settle();
    await w.tick(1_000);
    expect(detail(w)).toMatchObject({ result: { text: 'pass' } });
    w.emit('as_1', [claude.started()]);
    await w.settle();
    await w.tick(1_000);
    expect(detail(w)).toEqual({ cleared: true });
    expect(replicaRows(w, 'as_old')).toEqual(deviceRows(w.store.db, 'as_old'));
  });

  it('stays by the days of the last welcome, which the store keeps', async () => {
    const w = await old();
    expect(kept(w)).toBe('7');
    w.server.config = { ...w.server.config, stepDetailDays: 0 };
    w.connect();
    await w.settle();
    expect(kept(w)).toBe('0');
    w.emit('as_1', [claude.started()]);
    await w.settle();
    for (let n = 0; n < 3; n++) await w.tick(DAY);
    expect(detail(w)).toMatchObject({ result: { text: 'pass' } });
  });
});
