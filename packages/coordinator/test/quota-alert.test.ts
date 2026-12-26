import { describe, expect, it } from '@vibench/test-kit';
import { makeCtx } from '../src/context.ts';
import { CoordinatorsError } from '../src/index.ts';
import type { AgentQuotaWindow } from '../src/host.ts';
import { effectivePreference } from '../src/preference/effective.ts';
import type { QuotaAlertRule } from '../src/preference/schema.ts';
import { updateCoordinator } from '../src/store.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { DEFAULTS, DEVICE, seam, type WorldOptions } from './support/world.ts';

// The quota alerts through the whole package (kb/plans/2026-12-23-quota-alert.md, acceptance criteria 2 to 8 and 10).
// Which alerts are due: quota-alert-of.test.ts. The words: clock-records.test.ts.

const MIN = 60_000;
const HOUR = 60 * MIN;
const FAR = 100_000 * MIN;
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const at = (hours: number) => new Date(T0 + hours * HOUR).toISOString();
const RESET = at(48);

type Kind = 'the harness' | 'the scripted Router';

const rule = (below: number, agent: QuotaAlertRule['agent'] = 'claude'): QuotaAlertRule => ({
  agent,
  below,
  instructions: `Below ${below}: no ${agent}.\n  As written.`,
});

/** A Coordinator with these rules whose Router has answered once; the other clocks are far away. */
async function world(kind: Kind, rules: QuotaAlertRule[] = [rule(5)], options: WorldOptions = {}) {
  const scripted = kind === 'the scripted Router' ? new ScriptedRouter() : undefined;
  const w = await seam(
    {
      ...{ clockEveryMs: 0, idleRemindMs: FAR, conversationIdleMs: FAR, quietMs: FAR, questionRemindMs: FAR },
      ...{ stallSilentMs: FAR, stallTurnMs: FAR, waitCheckMs: FAR, taskCheckMs: FAR, flagCheckMs: FAR },
      ...options,
    },
    scripted,
  );
  const quotas = new Map<string, AgentQuotaWindow>();
  const asked: string[] = [];
  w.host.agentQuota = (deviceId) => {
    asked.push(deviceId);
    return [...quotas.values()];
  };
  /** What a session on the device reports. */
  const left = (percent: number, window = 'seven_day', more: Partial<AgentQuotaWindow> = {}) =>
    quotas.set(window, {
      ...{ agent: 'claude', window, usedPercent: 100 - percent, resetsAt: RESET, exhausted: percent === 0 },
      ...more,
    });
  const preference = {
    ...effectivePreference([], {
      catalog: { claude: { sonnet: [] } },
      builtin: 'router: {models: [sonnet]}',
      appliedAt: '',
    }),
    quotaAlerts: rules,
  };
  const open = async (input: Parameters<typeof w.create>[0] = {}) => {
    const id = w.create({ preference, ...input });
    w.say(id, 'Start');
    await w.settle();
    if (!scripted) await w.started(id);
    await answer(id);
    return id;
  };
  /** The Router reads what it was sent and says that. */
  async function answer(id: string) {
    while (w.attempts(id).some((attempt) => attempt.endedAt === null)) {
      if (scripted) scripted.play({ end: { replied: 'done' } });
      else await w.turn(id, { reply: 'done' });
      await w.settle();
    }
  }
  const records = (id: string) =>
    w
      .thread(id)
      .filter((entry) => String(entry.content.event).startsWith('quota_'))
      .map(({ seq, to, expects, inBatch, content }) => ({ seq, to, expects, inBatch, content }));
  const events = (id: string) =>
    records(id).map(({ content }) => [content.event, content.window ?? content.on, content.below]);
  return { w, id: await open(), open, answer, records, events, left, quotas, asked };
}
type World = Awaited<ReturnType<typeof world>>;

const alertOf = (below: number, left: number, window = 'seven_day') => ({
  ...{ event: 'quota_alert', agent: 'claude', window, left, below, resetsAt: RESET },
  instructions: rule(below).instructions,
});

// One Router: that the harness does the same is both.test.ts.
describe('one alert, from its line to its end', () => {
  it('one below the line, for reference: no batch of its own, whole in the next one', async () => {
    const { w, id, left, records, answer, asked } = await world('the scripted Router', [rule(5)], {
      truncateLimit: 20,
    });
    left(6);
    await w.tick(MIN);
    expect(records(id)).toEqual([]);
    expect(asked).toContain(DEVICE);

    left(4);
    await w.tick(MIN);
    const alert = records(id);
    expect(alert).toEqual([
      { seq: expect.any(Number), to: null, expects: 'info', inBatch: null, content: alertOf(5, 4) },
    ]);
    expect(w.coordinator(id).quotaAlerted).toEqual({
      'claude/5/seven_day': { at: at(2 / 60), seq: alert[0]!.seq, resetsAt: RESET },
    });
    const batches = w.batches(id).length;
    left(2);
    await w.tick(HOUR);
    expect(records(id)).toHaveLength(1);
    expect(w.batches(id)).toHaveLength(batches);

    w.say(id, 'Go on');
    await w.settle();
    expect(w.batches(id)).toHaveLength(batches + 1);
    expect(w.batches(id).at(-1)!.text).toContain(rule(5).instructions);
    await answer(id);
    expect(records(id)[0]!.inBatch).toBe(batches + 1);
  });

  it('over at the reset, then due again', async () => {
    const { w, id, left, records, events } = await world('the scripted Router');
    left(4);
    await w.tick(MIN);
    await w.tick(48 * HOUR - 2 * MIN);
    expect(events(id)).toHaveLength(1);
    await w.tick(MIN);
    expect(records(id).at(-1)).toMatchObject({
      to: null,
      expects: 'info',
      content: {
        event: 'quota_recovered',
        agent: 'claude',
        window: 'seven_day',
        below: 5,
        alertSeq: records(id)[0]!.seq,
      },
    });
    expect(w.coordinator(id).quotaAlerted).toBeNull();
    await w.tick(HOUR);
    expect(events(id)).toHaveLength(2);
    left(3, 'seven_day', { resetsAt: at(200) });
    await w.tick(MIN);
    expect(events(id)).toEqual([
      ['quota_alert', 'seven_day', 5],
      ['quota_recovered', 'seven_day', 5],
      ['quota_alert', 'seven_day', 5],
    ]);
  });

  it('turned off with one in force: the Router is told, and nothing more comes', async () => {
    const { w, id, open, left, records, events, answer } = await world('the scripted Router', [rule(20), rule(5)]);
    const other = await open();
    left(18);
    await w.tick(MIN);
    left(4);
    await w.tick(MIN);
    const inForce = records(id).map(({ seq, content: { agent, window, below } }) => ({
      agent,
      window,
      below,
      alertSeq: seq,
    }));
    expect(inForce.map(({ below }) => below)).toEqual([20, 5]);

    w.coordinators.setQuotaAlerts(id, false, 'user-1');
    expect(records(id).at(-1)).toEqual({
      ...{ seq: expect.any(Number), to: 'router', expects: 'info', inBatch: null },
      content: { event: 'quota_alerts_switched', on: false, by: 'user-1', inForce },
    });
    expect(w.coordinator(id)).toMatchObject({ quotaAlerted: null, features: { quota_alerts: false } });
    const before = events(id).length;
    left(1, 'seven_day_opus');
    await w.tick(HOUR);
    expect(events(id)).toHaveLength(before);
    expect(events(other).at(-1)).toEqual(['quota_alert', 'seven_day_opus', 5]);

    w.say(id, 'Go on');
    await w.settle();
    expect(w.batches(id).at(-1)!.text).toContain(
      `${inForce.map(({ alertSeq }) => `E:${alertSeq}`)[1]} (Claude’s 7-day`,
    );
    await answer(id);
  });
});

describe('quota alerts', () => {
  const settled = async (t: World, hours = 1) => {
    await t.w.tick(hours * HOUR);
    return t.events(t.id);
  };

  it('the 5 hours alone run low: none; Fable’s 7 days: one that names them', async () => {
    const t = await world('the scripted Router');
    t.left(1, 'five_hour');
    t.left(50);
    expect(await settled(t)).toEqual([]);
    t.left(4, 'seven_day_overage_included');
    expect(await settled(t)).toEqual([['quota_alert', 'seven_day_overage_included', 5]]);
  });

  it('none without rules, in a snapshot of before, or without the host’s numbers', async () => {
    const t = await world('the scripted Router', []);
    t.left(1);
    expect(await settled(t)).toEqual([]);
    expect(t.asked).toEqual([]);
    const { quotaAlerts: _, ...before } = t.w.coordinator(t.id).preference!;
    for (const preference of [before, null]) {
      t.w.db.transaction((tx) => updateCoordinator(tx, t.id, { preference }));
      expect(await settled(t)).toEqual([]);
    }
    const blind = await world('the scripted Router');
    blind.w.host.agentQuota = undefined;
    expect(await settled(blind)).toEqual([]);
    expect([...t.w.logs, ...blind.w.logs].filter(({ level }) => level === 'error')).toEqual([]);
  });

  it('a Router on the Claude API: Claude’s rules are not looked at, the others are', async () => {
    const t = await world('the scripted Router', [rule(5), rule(5, 'codex')]);
    const id = await t.open({ defaults: { ...DEFAULTS, router: { ...DEFAULTS.router, provider: 'api' } } });
    t.left(1);
    t.left(1, 'codex:10080', { agent: 'codex' });
    await t.w.tick(MIN);
    expect(t.events(id)).toEqual([['quota_alert', 'codex:10080', 5]]);
    expect(t.events(t.id)).toHaveLength(2);
  });

  it('are looked at once a minute, whatever the clocks’ pace', async () => {
    const t = await world('the scripted Router');
    await t.w.tick(MIN);
    const before = t.asked.length;
    for (let i = 0; i < 24; i++) await t.w.tick(5_000);
    expect(t.asked.length - before).toBe(2);
    expect(() => makeCtx({ ...t.w.host, quotaAlertEveryMs: 0 })).toThrow('quotaAlertEveryMs');
  });

  it('a rule taken out of the file: its alert is forgotten without a word', async () => {
    const t = await world('the scripted Router');
    t.left(4);
    expect(await settled(t)).toHaveLength(1);
    const { preference } = t.w.coordinator(t.id);
    t.w.db.transaction((tx) => updateCoordinator(tx, t.id, { preference: { ...preference!, quotaAlerts: [] } }));
    expect(await settled(t, 50)).toHaveLength(1);
    expect(t.w.coordinator(t.id).quotaAlerted).toBeNull();
  });

  it('survives a restart: told once', async () => {
    const t = await world('the harness');
    t.left(4);
    expect(await settled(t)).toHaveLength(1);
    t.w.restart();
    await t.w.settle();
    expect(await settled(t)).toHaveLength(1);
  });
});

describe('the switch', () => {
  it('off and on with nothing in force: kept on the Thread for the user, not there for the Router’s tools', async () => {
    const t = await world('the scripted Router');
    const { w, id } = t;
    // A row of before has no key: on.
    expect(w.coordinator(id).features.quota_alerts).toBeUndefined();
    w.coordinators.setQuotaAlerts(id, true, 'user-1');
    expect(t.records(id)).toEqual([]);

    w.coordinators.setQuotaAlerts(id, false, 'user-1');
    w.coordinators.setQuotaAlerts(id, false, 'user-1');
    t.left(4);
    await w.tick(HOUR);
    w.coordinators.setQuotaAlerts(id, true, 'user-2');
    const [off, on, ...rest] = t.records(id);
    const switched = { event: 'quota_alerts_switched', inForce: [] };
    expect(off).toMatchObject({ to: null, expects: null, content: { ...switched, on: false, by: 'user-1' } });
    expect(on).toMatchObject({ to: null, expects: null, content: { ...switched, on: true, by: 'user-2' } });
    expect(rest).toEqual([]);

    w.say(id, 'What is there?');
    await w.settle();
    const caller = { coordinatorId: id, sessionId: w.routerSessions(id).at(-1)!.sessionId };
    const read = w.coordinators.callTool(caller, 'read', { id: `E:${off!.seq}` });
    const missing = w.coordinators.callTool(caller, 'read', { id: 'E:999' });
    expect(read).toMatchObject({ ok: false });
    expect(JSON.stringify(read).replace(`E:${off!.seq}`, 'E:999')).toBe(JSON.stringify(missing));
    const list = w.coordinators.callTool(caller, 'list', { what: 'entries' }) as { text: string };
    expect(list.text).toMatch(/^1 USER: Start$/m);
    expect(list.text).not.toMatch(new RegExp(`^(${off!.seq}|${on!.seq}) `, 'm'));
    expect(w.batches(id).at(-1)!.text).not.toContain('quota');
    await t.answer(id);
  });

  it('on again below the line: due at once, not a minute later', async () => {
    const t = await world('the scripted Router');
    t.left(4);
    await t.w.tick(MIN);
    t.w.coordinators.setQuotaAlerts(t.id, false, 'user-1');
    await t.w.tick(5_000);
    t.w.coordinators.setQuotaAlerts(t.id, true, 'user-1');
    await t.w.tick(1_000);
    expect(t.events(t.id)).toEqual([
      ['quota_alert', 'seven_day', 5],
      ['quota_alerts_switched', false, undefined],
      ['quota_alerts_switched', true, undefined],
      ['quota_alert', 'seven_day', 5],
    ]);
  });

  it('is kept when the preference changes, and refused once the Coordinator ended', async () => {
    const { w, id } = await world('the scripted Router');
    w.coordinators.setQuotaAlerts(id, false, 'user-1');
    w.coordinators.switchRouterModel(id, { model: { agent: 'claude', model: 'sonnet', effort: null } }, 'user-1');
    expect(w.coordinator(id).features.quota_alerts).toBe(false);
    w.coordinators.end(id);
    let refused: unknown;
    try {
      w.coordinators.setQuotaAlerts(id, true, 'user-1');
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(CoordinatorsError);
    expect(refused).toMatchObject({ refusal: 'coordinator_ended' });
    expect(() => w.coordinators.setQuotaAlerts('crd_none', true, 'user-1')).toThrow('no coordinator');
  });
});
