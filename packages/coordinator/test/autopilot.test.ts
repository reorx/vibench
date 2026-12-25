import { describe, expect, it } from '@vibench/test-kit';
import { CoordinatorsError } from '../src/index.ts';
import type { AgentCatalog } from '../src/host.ts';
import { insertQuestion } from '../src/store.ts';
import { CATALOG } from './support/deputy.ts';
import { scripted } from './support/world.ts';

// The switch of autopilot and how long a file waits (kb/plans/2026-12-24-autopilot/deputy.md「数据变动」): two columns
// of the Coordinator's row and the record on its Thread. What goes by them has tests of its own: the deputy
// (deputy.test.ts) and the clock of the files.

const MIN = 60_000;
const OFF = { autopilotSince: null, autopilotReviewMinutes: 30 };

async function world(catalog: AgentCatalog = CATALOG) {
  const w = await scripted({ agentCatalog: () => catalog });
  const id = w.create();
  const other = w.create();
  const changes: string[] = [];
  w.coordinators.onChange((changed) => changes.push(changed));
  const set = (change: { on?: boolean; reviewMinutes?: number | null }) =>
    w.coordinators.setAutopilot(id, change, 'user-1');
  /** The two columns, and whether the pages were told to read again since the last look. */
  const now = async (of = id) => {
    await w.settle();
    const { autopilotSince, autopilotReviewMinutes } = w.coordinator(of);
    return { autopilotSince, autopilotReviewMinutes, told: changes.splice(0) };
  };
  const at = () => w.clock.now().toISOString();
  /** The records of the switch on the Thread. */
  const records = () => w.thread(id).flatMap(({ content }) => (content.event === 'autopilot_switched' ? [content] : []));
  await now();
  return { w, id, other, set, now, at, records };
}

describe('setAutopilot', () => {
  it('a new Coordinator has it off, with 30 minutes', async () => {
    const { now } = await world();
    expect(await now()).toEqual({ ...OFF, told: [] });
  });

  it('on from this moment, off again: one record each, and no other Coordinator changes', async () => {
    const { w, id, other, set, now, at, records } = await world();
    const before = w.thread(id).length;
    w.clock.advance(MIN);
    set({ on: true });
    expect(await now()).toEqual({ autopilotSince: at(), autopilotReviewMinutes: 30, told: [id] });
    w.clock.advance(MIN);
    set({ on: false });
    expect(await now()).toEqual({ ...OFF, told: [id] });
    expect(records()).toEqual([
      { event: 'autopilot_switched', on: true, by: 'user-1' },
      { event: 'autopilot_switched', on: false, by: 'user-1' },
    ]);
    expect(w.thread(id)).toHaveLength(before + 2);
    expect(w.thread(other)).toEqual([]);
    expect(await now(other)).toEqual({ ...OFF, told: [] });
  });

  it('the minutes changed while on count from now; changed while off, it stays off', async () => {
    const { w, id, set, now, at, records } = await world();
    set({ reviewMinutes: 60 });
    expect(await now()).toEqual({ autopilotSince: null, autopilotReviewMinutes: 60, told: [id] });
    set({ on: true });
    expect(await now()).toEqual({ autopilotSince: at(), autopilotReviewMinutes: 60, told: [id] });
    w.clock.advance(5 * MIN);
    set({ reviewMinutes: 10 });
    expect(await now()).toEqual({ autopilotSince: at(), autopilotReviewMinutes: 10, told: [id] });
    w.clock.advance(5 * MIN);
    set({ reviewMinutes: null });
    expect(await now()).toEqual({ autopilotSince: at(), autopilotReviewMinutes: null, told: [id] });
    w.clock.advance(5 * MIN);
    set({ on: false, reviewMinutes: 120 });
    expect(await now()).toEqual({ autopilotSince: null, autopilotReviewMinutes: 120, told: [id] });
    // The minutes alone are no switch.
    expect(records()).toHaveLength(2);
  });

  it('as it is already: the moment stays, nobody is told', async () => {
    const { w, set, now, at, records } = await world();
    set({ on: false });
    set({ reviewMinutes: 30 });
    set({});
    expect(await now()).toEqual({ ...OFF, told: [] });
    set({ on: true, reviewMinutes: null });
    const since = at();
    await now();
    w.clock.advance(MIN);
    set({ on: true });
    set({ reviewMinutes: null });
    set({ on: true, reviewMinutes: null });
    expect(await now()).toEqual({ autopilotSince: since, autopilotReviewMinutes: null, told: [] });
    expect(records()).toHaveLength(1);
  });

  it('refused without a model for the deputy: it stays off, and so do the minutes', async () => {
    const { set, now, records } = await world({ claude: false, codex: false, agy: false });
    expect(() => set({ on: true, reviewMinutes: 10 })).toThrow('deputy');
    expect(await now()).toEqual({ ...OFF, told: [] });
    expect(records()).toEqual([]);
    set({ reviewMinutes: 10 });
    expect(await now()).toMatchObject({ autopilotSince: null, autopilotReviewMinutes: 10 });
  });

  it('the end turns it off and keeps the minutes, a reopen leaves it so; refused while ended', async () => {
    const { w, id, set, now, records } = await world();
    set({ on: true, reviewMinutes: 120 });
    w.coordinators.end(id);
    expect(records().at(-1)).toEqual({ event: 'autopilot_switched', on: false, by: 'system' });
    const ended = { autopilotSince: null, autopilotReviewMinutes: 120 };
    expect(await now()).toMatchObject(ended);
    let refused: unknown;
    try {
      set({ on: true });
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(CoordinatorsError);
    expect(refused).toMatchObject({ refusal: 'coordinator_ended' });
    w.coordinators.reopen(id);
    expect(await now()).toMatchObject(ended);
    expect(() => w.coordinators.setAutopilot('crd_none', { on: true }, 'user-1')).toThrow('no coordinator');
  });
});

it('the Agents do not read the column of the deputy', async () => {
  const { w, id } = await world();
  const at = w.clock.now().toISOString();
  insertQuestion(w.db, {
    ...{ coordinatorId: id, n: 1, question: 'Which?', impact: 'It waits.', recommend: 'a' },
    ...{ options: [{ name: 'a' }, { name: 'b' }], forWorker: null, links: [], askedEntry: 1, proposedEntry: null },
    ...{ status: 'open', statusSince: at, answer: null, answeredBy: null, cancelledBy: null, cancelReason: null },
    ...{ deputy: null, createdAt: at, updatedAt: at },
  });
  w.say(id, 'Go on.');
  await w.settle();
  const caller = { coordinatorId: id, sessionId: w.routerSessions(id).at(-1)!.sessionId };
  const read = w.coordinators.callTool(caller, 'read', { id: 'Q1' }) as { text: string };
  expect(read.text).toContain('recommend: a');
  expect(read.text).not.toContain('deputy');
});
