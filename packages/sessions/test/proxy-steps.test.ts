import { describe, expect, it } from '@vibench/test-kit';
import { claude, type NativeEvent } from '../src/testing.ts';
import { copyOf, type TestDb } from './support/db.ts';
import { ProxyWorld, rowsOf } from './support/proxy.ts';

// The input and output of old steps are cleared on the device and on the server, each by itself (step-details.ts):
// whichever comes first, and whatever breaks meanwhile, both end with the same rows.

const DAY = 24 * 60 * 60_000;
const CLEARED = { cleared: true };
/** More than one batch. */
const STEPS = 300;
const COMMIT = 150;

const step = (n: number): NativeEvent[] => [
  claude.toolCall(`c${n}`, 'Bash', { command: n === COMMIT ? 'git commit -m x' : `pnpm test ${n}` }),
  claude.toolResult(`c${n}`, `${n} pass`),
];

let made: Promise<{ server: TestDb; store: TestDb; at: number; id: string }> | undefined;
/** Both databases with a session of STEPS steps that ended 8 days ago, past their first day, nothing cleared yet. */
async function make() {
  const w = await ProxyWorld.create({ stepDetailDays: 0 });
  w.connect();
  await w.tick();
  const id = w.open();
  await w.settle();
  w.started(id);
  const input = w.send(id, 'work');
  await w.settle();
  w.emit(id, Array.from({ length: STEPS }, (_, n) => step(n)).flat());
  w.emit(id, claude.turn({ inputs: [input], reply: 'done' }));
  await w.settle();
  w.stop(id);
  await w.settle();
  w.emit(id, [claude.ended('stopped')]);
  await w.settle();
  await w.tick(8 * DAY);
  return { server: w.server, store: w.store, at: w.clock.at, id };
}

/** Those databases, a copy of each for every test, with both sides started on them. */
async function ended(stepDetailDays = 7): Promise<{ w: ProxyWorld; id: string; before: ReturnType<typeof rowsOf> }> {
  made ??= make();
  const { server, store, at, id } = await made;
  const w = await ProxyWorld.create({ stepDetailDays });
  // The ids given out before are not given again.
  for (let n = 0; n < 5_000; n++) w.uuid();
  w.clock.at = at;
  w.restartDevice(copyOf(store), { connect: false });
  w.restartServer(copyOf(server));
  await w.settle();
  const before = rowsOf(w, id);
  expect(before.replica).toEqual(before.device);
  expect(before.device.session).toMatchObject({ status: 'ended' });
  expect(clearedOf(before.device)).toBe(0);
  return { w, id, before };
}

const clearedOf = (rows: { items: Record<string, unknown>[] }) =>
  rows.items.filter((item) => JSON.stringify(item.detail) === JSON.stringify(CLEARED)).length;

/** Time goes by until both sides are done: all but the commit cleared, the same rows, nothing else changed. */
async function expectCleared(w: ProxyWorld, id: string, before: ReturnType<typeof rowsOf>): Promise<void> {
  for (let n = 0; n < 6; n++) await w.tick(1_000);
  const { device, replica } = rowsOf(w, id);
  expect(replica).toEqual(device);
  expect(clearedOf(replica)).toBe(STEPS - 1);
  const whole = new Map(before.device.items.map((item) => [item.id, item.detail]));
  expect(device.items.map((item) => ({ ...item, detail: whole.get(item.id) }))).toEqual(before.device.items);
  expect(device.items.find((item) => item.toolUseId === `c${COMMIT}`)!.detail).toEqual({
    input: { command: 'git commit -m x' },
    result: { text: `${COMMIT} pass`, truncated: false },
  });
  expect(w.rejected).toEqual([]);
  expect(w.violations).toEqual([]);
}

describe('old steps are cleared on both sides, the same in the end', () => {
  it('each at its own pace, a batch a second', async () => {
    const { w, id, before } = await ended();
    await w.tick(1_000);
    expect(clearedOf(rowsOf(w, id).device)).toBe(255);
    expect(clearedOf(rowsOf(w, id).replica)).toBe(255);
    await expectCleared(w, id, before);
    // Nothing goes over the link once it is done.
    const sent = w.device.sent.length;
    await w.tick(DAY);
    await w.tick(1_000);
    expect(w.device.sent).toHaveLength(sent);
  });

  it('the device first: what it pushes is the server’s copy too', async () => {
    const { w, id, before } = await ended();
    for (let n = 0; n < 3; n++) {
      w.clock.advance(1_000);
      w.device.tick();
      await w.settle();
    }
    expect(clearedOf(rowsOf(w, id).replica)).toBe(STEPS - 1);
    await expectCleared(w, id, before);
  });

  it('the server first, the device away: what it still has is cleared once it goes on, connected or not', async () => {
    const { w, id, before } = await ended();
    w.disconnect();
    for (let n = 0; n < 3; n++) {
      w.clock.advance(1_000);
      w.proxy.tick();
    }
    expect([clearedOf(rowsOf(w, id).device), clearedOf(rowsOf(w, id).replica)]).toEqual([0, STEPS - 1]);
    for (let n = 0; n < 3; n++) {
      w.clock.advance(1_000);
      w.device.tick();
    }
    expect(clearedOf(rowsOf(w, id).device)).toBe(STEPS - 1);
    w.connect();
    await expectCleared(w, id, before);
  });

  it.each<[string, (w: ProxyWorld) => void]>([
    ['the link goes down', (w) => w.connect()],
    ['the server restarts', (w) => w.restartServer()],
    ['the device restarts', (w) => w.restartDevice()],
  ])('%s half way, the frames of the first batch lost', async (_, happens) => {
    const { w, id, before } = await ended();
    w.dropUp = () => true;
    await w.tick(1_000);
    expect(clearedOf(rowsOf(w, id).device)).toBe(255);
    w.dropUp = undefined;
    happens(w);
    await expectCleared(w, id, before);
  });

  it('the device’s store goes back to before it was cleared: its whole push fills the replica, then goes again', async () => {
    const { w, id, before } = await ended();
    const store = copyOf(w.store);
    await expectCleared(w, id, before);
    // The session is one of those gone over again: the server has more of it than this store.
    w.restartDevice(store);
    await expectCleared(w, id, before);
  });

  it('the server’s database goes back to before it was cleared: it clears its own again', async () => {
    const { w, id, before } = await ended();
    const server = copyOf(w.server);
    await expectCleared(w, id, before);
    w.restartServer(server);
    await expectCleared(w, id, before);
  });
});

describe('the days the server is set to', () => {
  it('count on the device from its next welcome, without a restart of its own; 0 clears nothing', async () => {
    const { w, id, before } = await ended(0);
    for (let n = 0; n < 3; n++) await w.tick(DAY);
    expect(rowsOf(w, id)).toEqual(before);
    w.stepDetailDays = 30;
    w.restartServer();
    await w.settle();
    await w.tick(1_000);
    expect(rowsOf(w, id)).toEqual(before);
    w.stepDetailDays = 3;
    w.restartServer();
    await w.settle();
    await expectCleared(w, id, before);
  });

  it('are kept on the device: it goes on with the last ones while the server is away', async () => {
    const { w, id } = await ended();
    w.disconnect();
    w.restartDevice(w.store, { connect: false });
    for (let n = 0; n < 3; n++) {
      w.clock.advance(1_000);
      w.device.tick();
    }
    expect(clearedOf(rowsOf(w, id).device)).toBe(STEPS - 1);
  });

  it('a device that was never told any clears nothing', async () => {
    const { w, id } = await ended();
    w.disconnect();
    w.store.client.exec("DELETE FROM as_meta WHERE key = 'step_detail_days'");
    w.restartDevice(w.store, { connect: false });
    for (let n = 0; n < 3; n++) {
      w.clock.advance(DAY);
      w.device.tick();
    }
    expect(clearedOf(rowsOf(w, id).device)).toBe(0);
  });
});

describe('a cleared session goes on', () => {
  it('takes an input and works as before; a late result of a cleared step leaves it cleared', async () => {
    const { w, id, before } = await ended();
    await expectCleared(w, id, before);
    const input = w.send(id, 'go on');
    await w.settle();
    w.started(id);
    await w.settle();
    w.emit(id, [claude.toolResult('c1', 'late')]);
    w.emit(id, step(STEPS));
    w.emit(id, claude.turn({ inputs: [input], reply: 'went on' }));
    await w.settle();
    await w.tick(DAY);
    const { device, replica } = rowsOf(w, id);
    expect(replica).toEqual(device);
    expect(w.proxy.input(id, input)?.delivery).toBe('delivered');
    const detail = (n: number) => replica.items.find((item) => item.toolUseId === `c${n}`)!.detail;
    expect(detail(1)).toEqual(CLEARED);
    expect(detail(STEPS)).toMatchObject({ result: { text: `${STEPS} pass` } });
  });
});
