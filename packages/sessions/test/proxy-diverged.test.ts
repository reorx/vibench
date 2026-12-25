import { describe, expect, it } from '@vibench/test-kit';
import type { SessionsReplicaMessage } from '@vibench/protocol';
import { DEVICE, ProxyWorld, rowsOf } from './support/proxy.ts';
import { group2, group2Run } from './support/proxy-faults.ts';

// KI-152 (kb/known-issues.md): the server's database and the device's store both went back in time, to commits of
// two different histories with the same change numbers; the device's next partial frame is laid on the wrong base.
// Where it clashes with the replica (an item's ord or input id held by another item there) only that session is
// lost: read-only as a dead one, the rest of the device in step. Where it does not clash it is not caught.

type Row = Record<string, unknown>;

async function world(): Promise<{ w: ProxyWorld; a: string; b: string }> {
  const w = await ProxyWorld.create();
  w.connect();
  await w.settle();
  const a = w.open();
  const b = w.open();
  await w.settle();
  for (const id of [a, b]) {
    w.started(id);
    await w.settle();
    w.send(id, `hello ${id}`);
    await w.settle();
  }
  return { w, a, b };
}

/** A partial frame on the replica's base whose one new item takes an ord or an input id another item has there. */
function clashing(w: ProxyWorld, sessionId: string, clash: 'ord' | 'input'): SessionsReplicaMessage {
  const { replica } = rowsOf(w, sessionId);
  const taken = replica.items.find((item) => item.ord !== null && item.inputUuid !== null)!;
  const id = Math.max(...replica.items.map((item) => item.id as number)) + 1;
  const item: Row =
    clash === 'ord' ? { ...taken, id, inputUuid: '00000000-0000-4000-9000-000000000999' } : { ...taken, id, ord: null };
  const base = w.syncRow(sessionId)!.replicaSeq;
  return {
    kind: 'sessions.replica',
    sessionId,
    base,
    seq: base + 1,
    items: [item] as never,
    last: true,
    session: replica.session as never,
    reports: [],
  };
}

describe('a partial frame that clashes with the replica', () => {
  for (const clash of ['ord', 'input'] as const) {
    it(`by ${clash}: that session is lost, read-only as a dead one; nothing is thrown, the frame is not written`, async () => {
      const { w, a } = await world();
      const before = rowsOf(w, a).replica.items;
      const frame = clashing(w, a, clash);
      const { replies, rejected } = w.frameFrom(DEVICE, frame);
      expect(rejected).toBeUndefined();
      // The device is told the server does not know the session: it stops and detaches it (D25).
      expect(replies).toEqual([{ kind: 'sessions.replica.ack', sessionId: a, seq: frame.seq, unknown: true }]);
      expect(w.syncRow(a)).toMatchObject({ lost: true, dead: true, replicaSeq: frame.base });
      expect(w.proxy.get(a)).toMatchObject({ status: 'ended', dead: true });
      expect(rowsOf(w, a).replica.items).toEqual(before);
      expect(w.logs.filter((line) => line.level === 'warn' && /laid on another history/.test(line.message))).toEqual([
        {
          level: 'warn',
          message:
            'a replica frame is laid on another history of the session (both sides went back in time): it is lost',
          fields: expect.objectContaining({ deviceId: DEVICE, sessionId: a, base: frame.base, seq: frame.seq }),
        },
      ]);
      await w.settle();
      // The users are told as of a session the device lost: ended, and the recovery failed.
      const told = w
        .taken()
        .filter((event) => event.sessionId === a)
        .map((event) => event.kind);
      expect(told.slice(-2)).toEqual(['ended', 'recovery_failed']);
    });
  }

  it('the other sessions of the device go on: an input after it is delivered, the replica is the device rows', async () => {
    const { w, a, b } = await world();
    w.frameFrom(DEVICE, clashing(w, a, 'ord'));
    await w.settle();
    const input = w.send(b, 'after the clash');
    await w.settle();
    expect(w.proxy.input(b, input)?.delivery).toBe('delivered');
    expect(w.syncRow(b)).toMatchObject({ lost: false, dead: false });
    const rows = rowsOf(w, b);
    expect(rows.replica).toEqual(rows.device);
    expect(w.rejected).toEqual([]);
  });

  it('the device stops the lost session on its next frame of it and pushes it no more', async () => {
    const { w, a } = await world();
    w.frameFrom(DEVICE, clashing(w, a, 'ord'));
    w.emit(a, [{ name: 'session.message', payload: { message: { type: 'system', subtype: 'status', status: null } } }]);
    await w.settle();
    expect(w.device.runner.of('stop', a)).toHaveLength(1);
    expect(w.rejected).toEqual([]);
  });
});

describe('the seeds of the deep rollback run (VIBENCH_PROXY_SEEDS=60) that met KI-152', () => {
  it('1051: the clash is caught, the run holds (no uncaught error, every command at an end)', async () => {
    await group2(1051);
  });

  it('1045 (known, not caught): the replica stays apart from the device with the same numbers on both sides', async () => {
    // Both histories have the same items at change 28, told apart only by their times: no field the sync has shows
    // it. When this fails the case is caught: drop it, group2 covers seed 1045 then.
    const run = await group2Run(1045);
    const id = run.sessions.find((sessionId) => {
      const rows = rowsOf(run.w, sessionId);
      return !run.w.syncRow(sessionId)!.lost && JSON.stringify(rows.replica) !== JSON.stringify(rows.device);
    });
    expect(id).toBe('as_1');
    const rows = rowsOf(run.w, id!);
    const apart = rows.replica.items
      .filter((item, at) => JSON.stringify(item) !== JSON.stringify(rows.device.items[at]))
      .map((item) => item.id);
    expect(apart).toEqual([6, 11, 12]);
  });
});
