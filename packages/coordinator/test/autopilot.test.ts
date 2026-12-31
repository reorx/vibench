import { describe, expect, it } from '@vibench/test-kit';
import { CoordinatorsError } from '../src/index.ts';
import type { AgentCatalog } from '../src/host.ts';
import { dayFromHours } from '../src/autopilot/day.ts';
import { insertDay, insertQuestion } from '../src/store.ts';
import { CATALOG } from './support/deputy.ts';
import { scripted } from './support/world.ts';

// Host day, per-Coordinator override, clock and manual switches. Deputy effects have their own tests.

const MIN = 60_000;
const day = [
  { from: '01:00', rest: 'high' },
  { from: '08:00', rest: null },
] as const;
async function world(catalog: AgentCatalog = CATALOG) {
  const w = await scripted({ agentCatalog: () => catalog, clockEveryMs: 0 });
  const id = w.create();
  const other = w.create();
  const records = (of = id) => w.thread(of).filter(({ content }) => content.event === 'autopilot_switched');
  const hours = () => w.coordinators.setAutopilotDay([...day], w.coordinators.autopilotSettings().day);
  const set = (change: Parameters<typeof w.coordinators.setAutopilot>[1]) => w.coordinators.setAutopilot(id, change);
  await w.settle();
  return { w, id, other, records, set, hours };
}

describe('autopilot', () => {
  // Released off (kb/plans/2026-12-31-autopilot-launch/index.md): nobody's autopilot comes on until they move a slider.
  it('stays off through two rests, on a new host and on one whose hours were set before the release', async () => {
    for (const hours of [null, ['08:00-14:00', '15:00-01:00']]) {
      const { w, id, other, records } = await world();
      w.coordinators.close();
      if (hours) insertDay(w.db, dayFromHours(hours));
      const api = w.reopen();
      api.recover();
      const { day, coordinators } = api.autopilotSettings();
      expect(new Set(day.map(({ rest }) => rest))).toEqual(new Set([null, 'off']));
      expect(coordinators).toEqual([]);
      const parts = new Set<string>();
      for (let hour = 0; hour < 48; hour++) {
        await w.tick(60 * MIN);
        parts.add(api.currentAutopilot(w.coordinator(id)).part);
        for (const key of [id, other])
          expect(w.coordinator(key)).toMatchObject({ autopilotLevel: 'off', autopilotManual: null });
      }
      expect(parts).toEqual(new Set(['work', 'rest']));
      expect([...records(), ...records(other)]).toEqual([]);
    }
  });

  it('switches all open Coordinators at once, without starting a Router, skips missed boundaries', async () => {
    const { w, id, other, records, hours } = await world();
    const ended = w.create();
    w.coordinators.end(ended);
    hours();
    await w.tick(15 * 60 * MIN); // 01:00 UTC
    for (const key of [id, other]) {
      expect(w.coordinator(key).autopilotLevel).toBe('high');
      expect(records(key)).toMatchObject([
        { expects: 'info', content: { level: 'high', by: 'schedule', until: '2026-12-02T08:00:00.000Z' } },
      ]);
      expect(w.routerSessions(key)).toEqual([]);
    }
    expect(records(ended)).toEqual([]);
    await w.tick(31 * 60 * MIN);
    await w.tick();
    expect(records().map((r) => r.content.level)).toEqual(['high', 'off']);
  });

  it('keeps manual expiry across a change of day and midnight, follows again even at the same level', async () => {
    const { w, id, set, hours, records } = await world();
    await w.tick(870 * MIN);
    set({ level: 'high', minutes: 120 });
    hours();
    await w.tick(30 * MIN);
    expect(w.coordinator(id).autopilotManual?.until).toBe('2026-12-02T02:30:00.000Z');
    await w.tick(90 * MIN);
    expect(w.coordinator(id).autopilotManual).toBeNull();
    expect(records()).toHaveLength(1);
    set({ level: 'off' });
    expect(w.coordinator(id).autopilotManual?.until).toBe('2026-12-02T08:00:00.000Z');
    set({ follow: true });
    expect(w.coordinator(id).autopilotLevel).toBe('high');
    set({ level: 'mid' });
    set({ level: 'high' });
    expect(w.coordinator(id).autopilotManual).toBeNull();
  });

  it('reports a missing model once per rest, without waking the Router', async () => {
    const { w, id, hours, records } = await world({ claude: false, codex: false, agy: false });
    hours();
    await w.tick(15 * 60 * MIN);
    await w.tick(MIN);
    expect(w.coordinator(id).autopilotLevel).toBe('off');
    expect(records()).toMatchObject([{ expects: 'info', content: { reason: 'deputy_unavailable' } }]);
    expect(w.routerSessions(id)).toEqual([]);
    await w.tick(24 * 60 * MIN);
    expect(records()).toHaveLength(2);
  });

  it('rejects manual activation without a model or after End', async () => {
    const { w, id, set, records } = await world({ claude: false, codex: false, agy: false });
    expect(() => set({ level: 'low' })).toThrow('deputy');
    expect(records()).toEqual([]);
    w.coordinators.end(id);
    expect(() => set({ follow: true })).toThrow(CoordinatorsError);
  });
});

it('the Agents do not read the column of the deputy', async () => {
  const { w, id } = await world();
  const at = w.clock.now().toISOString();
  insertQuestion(w.db, {
    ...{ coordinatorId: id, n: 1, question: 'Which?', impact: 'It waits.', recommend: 'a' },
    ...{ options: [{ name: 'a' }, { name: 'b' }], forWorker: null, links: [], askedEntry: 1, proposedEntry: null },
    ...{ status: 'open', statusSince: at, answer: null, answeredBy: null, cancelledBy: null, cancelReason: null },
    ...{ deputy: null, feedback: null, createdAt: at, updatedAt: at },
  });
  w.say(id, 'Go on.');
  await w.settle();
  const caller = { coordinatorId: id, sessionId: w.routerSessions(id).at(-1)!.sessionId };
  const read = w.coordinators.callTool(caller, 'read', { id: 'Q1' }) as { text: string };
  expect(read.text).toContain('recommend: a');
  expect(read.text).not.toContain('deputy');
});
