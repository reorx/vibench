import { describe, expect, it } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import { flagCheckDue, flagCheckOf } from '../src/clocks/flag-check.ts';
import { DEFAULT_WORK_HOURS } from '../src/clocks/work-hours.ts';
import { routerBrief } from '../src/composer/brief.ts';
import { makeCtx } from '../src/context.ts';
import { crdNotices } from '../src/schema.ts';
import type { FlagCheckContent } from '../src/types.ts';
import { FakeDeviceFiles } from './support/files.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam, type WorldOptions } from './support/world.ts';

// The look at the open Flags in the user's working hours (kb/plans/2026-12-22-coordinator-self-check.md,
// acceptance criteria 11 to 15 for the Flags): the rule alone, then through the whole package.
// The hours: work-hours.test.ts.
// One Router, the scripted: that the harness does the same is both.test.ts.

const MIN = 60_000;
const HOUR = 60 * MIN;
const FAR = 100_000 * MIN;
/** The working hours are 9 to 13 and 15 to 23 there: five hours on, three of them have been worked. */
const T0 = '2026-12-01T10:00:00.000Z';
const at = (hours: number) => new Date(Date.parse(T0) + hours * HOUR).toISOString();

describe('the look at the Flags', () => {
  const limits = { flagCheckMs: 3 * HOUR, workHours: DEFAULT_WORK_HOURS, timeZone: 'UTC' };

  it.each([
    ['after 2 of the 3 hours', 0, 2, false],
    ['when the break begins, 3 hours after the last', 0, 3, false],
    ['in the break', 0, 4, false],
    ['when the break is over', 0, 5, true],
    ['at 23, an hour short', 10, 13, false],
    ['at night', 0, 17, false],
    ['the next morning, with the hour of the evening before', 12, 24, false],
    ['the next morning, an hour later', 12, 25, true],
    ['a clock set back since', 5, 0, false],
  ])('%s', (_, last, now, due) => expect(flagCheckDue(at(last), at(now), limits)).toBe(due));

  it('never without working hours', () => {
    expect(flagCheckDue(at(-1000), at(0), { ...limits, workHours: [] })).toBe(false);
  });

  const flag = (n: number, more: Partial<Parameters<typeof flagCheckOf>[0][number]> = {}) => ({
    n,
    createdAt: at(-50),
    updatedAt: at(-40),
    links: [] as string[],
    checkMutedUntil: null,
    ...more,
  });
  const tasks = [
    { n: 1, status: 'done' as const },
    { n: 2, status: 'dropped' as const },
    { n: 3, status: 'doing' as const },
  ];
  const found = (...flags: ReturnType<typeof flag>[]) => flagCheckOf(flags, tasks, at(5), limits);

  it('finds those with no update in the last 3 working hours', () => {
    expect(
      found(flag(1), flag(2, { updatedAt: at(0) }), flag(3, { updatedAt: at(0.1) }), flag(4, { updatedAt: at(4) })),
    ).toEqual([
      { n: 1, openedAt: at(-50), updatedAt: at(-40), stale: true, finished: [] },
      { n: 2, openedAt: at(-50), updatedAt: at(0), stale: true, finished: [] },
    ]);
  });

  it('finds those whose Tasks are all finished, updated just now or not, and names the Tasks', () => {
    const now = { updatedAt: at(5) };
    expect(
      found(
        flag(1, { ...now, links: ['T1', 'E:4', 'T2'] }),
        flag(2, { ...now, links: ['T1', 'T3'] }),
        flag(3, { ...now, links: ['E:4'] }),
        flag(4, { ...now, links: ['T9'] }),
      ),
    ).toEqual([
      {
        n: 1,
        openedAt: at(-50),
        updatedAt: at(5),
        stale: false,
        finished: [
          { n: 1, status: 'done' },
          { n: 2, status: 'dropped' },
        ],
      },
    ]);
  });

  it('leaves out the muted, until the mute is over', () => {
    const muted = (until: number) => flag(1, { links: ['T1'], checkMutedUntil: at(until) });
    expect(found(muted(5.1))).toEqual([]);
    expect(found(muted(5))).toHaveLength(1);
  });

  it('finds nothing where there is no Flag', () => expect(found()).toEqual([]));
});

/** A Coordinator opened at T0 whose Router has answered. The other clocks are far away. */
async function world(options: WorldOptions = {}) {
  const scripted = new ScriptedRouter();
  const w = await seam(
    {
      clockEveryMs: 0,
      idleRemindMs: FAR,
      conversationIdleMs: FAR,
      quietMs: FAR,
      questionRemindMs: FAR,
      stallSilentMs: FAR,
      stallTurnMs: FAR,
      waitCheckMs: FAR,
      taskCheckMs: FAR,
      ...options,
    },
    scripted,
  );
  const id = w.create();
  w.say(id, 'Start');
  await w.settle();
  /** The Router reads what it was sent, says that and does nothing. */
  const answer = async (reply = 'done') => {
    while (w.attempts(id).some((attempt) => attempt.endedAt === null)) {
      scripted.play({ end: { replied: reply } });
      await w.settle();
    }
  };
  await answer();
  const call = (tool: string, args: unknown) => {
    const result = w.call(id, tool, args);
    expect(result).toMatchObject({ ok: true });
    return result.ok ? result.text : '';
  };
  /** To that many hours after T0, with a round at every half hour; the Router answers what it gets unless told not to. */
  const until = async (hours: number, { busy = false } = {}) => {
    const end = Date.parse(at(hours));
    while (w.clock.at < end) {
      const next = (Math.floor(w.clock.at / (HOUR / 2)) + 1) * (HOUR / 2);
      await w.tick(Math.min(next, end) - w.clock.at);
      if (!busy) await answer();
    }
  };
  const records = () =>
    w
      .thread(id)
      .filter((entry) => entry.content.event === 'flag_check')
      .map((entry) => ({ ...entry, content: entry.content as unknown as FlagCheckContent }));
  return {
    w,
    id,
    answer,
    call,
    until,
    records,
    task: (title: string) => call('create_task', { title, content: title }),
    flag: (title: string, links: string[] = []) =>
      call('open_flag', { title, impact: 'Later', blocking: false, links }),
    update: (flag: string) => call('update_flag', { id: flag, state: 'Looked at it.' }),
    /** Every record: when, in hours after T0, and the Flags in it. */
    told: () =>
      records().map((entry) => [
        (Date.parse(entry.at) - Date.parse(T0)) / HOUR,
        entry.content.flags.map((f) => f.id).join(' '),
      ]),
  };
}

describe('the check of the Flags', () => {
  it('11: every 3 working hours while nobody updates one; the break and the night are not working time', async () => {
    const t = await world();
    t.flag('Slow builds');
    await t.until(5, { busy: true });
    expect(t.records()).toMatchObject([
      {
        at: at(5),
        kind: 'system.event',
        from: 'system',
        to: null,
        expects: 'act',
        links: ['F1'],
        content: {
          event: 'flag_check',
          everyMs: 3 * HOUR,
          flags: [{ id: 'F1', openedAt: T0, updatedAt: T0, stale: true, finished: [] }],
        },
      },
    ]);
    const { text } = t.w.attempts(t.id).at(-1)!;
    expect(text).toContain('- F1 · the user cannot act yet · open for 5 hours');
    expect(text).toContain('call mute_check with the Flag, how long and why');
    await t.until(48);
    // At 15, 18 and 21, then at 10 with the last hour of the evening before, and from there as on the first day.
    expect(t.told()).toEqual([
      [5, 'F1'],
      [8, 'F1'],
      [11, 'F1'],
      [24, 'F1'],
      [29, 'F1'],
      [32, 'F1'],
      [35, 'F1'],
      [48, 'F1'],
    ]);
  });

  it('11: one updated between two looks is told at the next look after it went 3 working hours without', async () => {
    const t = await world();
    t.flag('Slow builds');
    t.flag('Old Node');
    await t.until(4);
    t.update('F1');
    await t.until(8);
    expect(t.told()).toEqual([
      [5, 'F2'],
      [8, 'F1 F2'],
    ]);
    t.call('update_flag', { id: 'F2', status: 'closed' });
    await t.until(11);
    expect(t.told().at(-1)).toEqual([11, 'F1']);
  });

  it('12: one whose Tasks are all finished is told at the next look, updated just before or not, and marked', async () => {
    const t = await world();
    for (const title of ['Build', 'Look', 'Write']) t.task(title);
    t.flag('Slow builds', ['T1', 'T2']);
    t.flag('Old Node', ['T1', 'T3']);
    await t.until(4.5);
    t.call('set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:1' });
    t.call('drop_task', { id: 'T2' });
    t.update('F1');
    t.update('F2');
    await t.until(5);
    expect(t.told()).toEqual([[5, 'F1']]);
    const finished = [
      { id: 'T1', status: 'done' },
      { id: 'T2', status: 'dropped' },
    ];
    expect(t.records()[0]!.content.flags[0]).toMatchObject({ updatedAt: at(4.5), stale: false, finished });
    // No line of its own for the finished: the last Task done just after a look waits for the next.
    t.call('update_flag', { id: 'F1', status: 'closed' });
    await t.until(5.5);
    t.call('set_task_status', { id: 'T3', status: 'done', approval_entry: 'E:1' });
    await t.until(7.5);
    expect(t.told()).toHaveLength(1);
    await t.until(8);
    expect(t.told()).toEqual([
      [5, 'F1'],
      [8, 'F2'],
    ]);
  });

  it('13: all updated or muted: no record, and the Router is left alone; the mute over, told at the next look', async () => {
    const t = await world();
    t.flag('Slow builds');
    t.flag('Old Node');
    t.call('mute_check', { id: 'F2', minutes: 9 * 60, reason: 'The release is out by then.' });
    await t.until(4);
    t.update('F1');
    const batches = t.w.batches(t.id).length;
    await t.until(5);
    expect(t.told()).toEqual([]);
    expect(t.w.batches(t.id)).toHaveLength(batches);
    // The look that found nothing counts as one: the next is 3 working hours later, not as soon as there is something.
    await t.until(7.5);
    t.call('update_flag', { id: 'F1', status: 'closed' });
    await t.until(10.5);
    expect(t.told()).toEqual([]);
    await t.until(11);
    expect(t.told()).toEqual([[11, 'F2']]);
    const { text } = t.w.attempts(t.id).at(-1)!;
    expect(text).toContain('muted once · last reason: "The release is out by then."');
    expect(text).toContain('Before muting again, verify');
  });

  it('no Flag: nothing written, and one opened later is not looked at at once', async () => {
    const t = await world();
    t.task('Build');
    t.call('set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:1' });
    await t.until(6);
    t.flag('Slow builds', ['T1']);
    await t.until(7.5);
    expect(t.told()).toEqual([]);
    await t.until(8);
    expect(t.told()).toEqual([[8, 'F1']]);
  });

  it('a Coordinator reopened counts from there', async () => {
    const t = await world();
    t.flag('Slow builds');
    t.w.coordinators.end(t.id);
    await t.until(24);
    t.w.coordinators.reopen(t.id);
    await t.w.settle();
    await t.until(26.5, { busy: true });
    expect(t.told()).toEqual([]);
    await t.until(29, { busy: true });
    expect(t.told()).toEqual([[29, 'F1']]);
  });

  it('14: other hours and another span in the file: from the next reading of it on; never the Router’s to set', async () => {
    const files = new FakeDeviceFiles();
    const t = await world({ deviceFiles: files, deviceHome: '/home' });
    t.w.host.agentCatalog = () => ({ claude: { sonnet: [] }, codex: false });
    const reload = async (settings: string) => {
      files.write('/home/.agents/coordinator.yaml', `coordinator: {models: [sonnet], ${settings}}`);
      return t.w.coordinators.reloadPreference(t.id);
    };
    t.flag('Slow builds');
    await t.until(0.5);
    await reload('work_hours: ["13:00-14:30"], checks: {flag_every: 1h}');
    await t.until(24);
    expect(t.told()).toEqual([[4, 'F1']]);
    await reload('work_hours: []');
    await t.until(48);
    expect(t.told()).toHaveLength(1);
    // Read again without either: the defaults.
    await reload('notify: false');
    await t.until(48.5);
    expect(t.told()).toEqual([
      [4, 'F1'],
      [48.5, 'F1'],
    ]);
    await expect(reload('work_hours: ["9-13"]')).rejects.toThrow('coordinator.work_hours.0');
    for (const router of [{ work_hours: [] }, { checks: { flag_every: '24h' } }]) {
      const caller = { coordinatorId: t.id, sessionId: t.w.current(t.id) };
      const set = await t.w.coordinators.callToolAsync(caller, 'set_preference', { router });
      expect(set).toMatchObject({ ok: false });
    }
  });

  it('goes by the clock of the host’s zone', async () => {
    const t = await world({ timeZone: 'Asia/Shanghai' });
    t.flag('Slow builds');
    // 18:00 there: three hours on it is 21:00.
    await t.until(3);
    expect(t.told()).toEqual([[3, 'F1']]);
  });

  it('15: what the Router says to it is no notice, even with nothing left to do', async () => {
    const t = await world();
    t.flag('Slow builds');
    const notices = () => t.w.db.select().from(crdNotices).where(eq(crdNotices.coordinatorId, t.id)).all();
    const before = notices();
    await t.until(5, { busy: true });
    expect(t.told()).toEqual([[5, 'F1']]);
    t.call('update_flag', { id: 'F1', status: 'closed' });
    await t.answer('F1 no longer held, so it is closed.');
    expect(t.w.thread(t.id).at(-1)!.kind).toBe('router.turn_end');
    expect(notices()).toEqual(before);
  });
});

it('stirs nothing: the quiet goes on with its own count', async () => {
  const quiets = async (flagCheckMs: number) => {
    const t = await world({ quietMs: 2 * HOUR, flagCheckMs });
    t.task('Build');
    t.flag('Slow builds');
    await t.until(12);
    const { length } = t.records();
    return { length, counts: t.w.thread(t.id).flatMap(({ content }) => (content.event === 'quiet' ? [content.count] : [])) };
  };
  const alone = await quiets(FAR);
  const both = await quiets(HOUR);
  expect(alone).toEqual({ length: 0, counts: [1, 2] });
  expect(both.length).toBeGreaterThan(5);
  expect(both.counts).toEqual(alone.counts);
});

it('a new Router session is not told of an old one: its brief has the Flags as they are', async () => {
  const t = await world();
  t.flag('Slow builds');
  await t.until(5);
  expect(t.told()).toHaveLength(1);
  const brief = routerBrief(makeCtx(t.w.host), t.w.db, t.w.coordinator(t.id));
  expect(brief).toContain('Slow builds');
  expect(brief).not.toContain('Flag check');
});
