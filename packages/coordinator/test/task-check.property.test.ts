import { describe, expect, it } from '@vibench/test-kit';
import { mayBeDue, type TaskCheckFacts, type TaskDue, taskCheckOf } from '../src/clocks/task-check.ts';
import { fc } from './support/property.ts';

// The check of every Task on its own (kb/plans/2026-12-22-coordinator-self-check.md): for any Tasks, dependencies,
// parents, Workers, Flags, Questions, reminders, mutes and times, against the pure function. Minutes everywhere.

const MIN = 60_000;
const AFTER = 20;
const CAP = 24 * 60;
const LIMITS = { taskCheckMs: AFTER * MIN, backoffCapMs: CAP * MIN };
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (minute: number) => new Date(T0 + minute * MIN).toISOString();
const minuteOf = (at: string) => (Date.parse(at) - T0) / MIN;

const COUNT = 6;
const WORKERS = ['ann', 'bob', 'cy'];
const LATEST = 200;
const time = fc.integer({ min: 0, max: LATEST }).map(iso);
const task = fc.integer({ min: 1, max: COUNT });
const some = <T>(of: fc.Arbitrary<T>) => fc.array(of, { maxLength: 2 });

/** Every edge points to an earlier Task, as create_task has it. */
const tasks = fc.tuple(
  ...Array.from({ length: COUNT }, (_, i) => {
    const earlier =
      i === 0 ? fc.constant<number[]>([]) : fc.uniqueArray(fc.integer({ min: 1, max: i }), { maxLength: 2 });
    return fc.record({
      n: fc.constant(i + 1),
      status: fc.constantFrom('todo', 'doing', 'submitted', 'done', 'dropped' as const),
      statusSince: time,
      dependsOn: earlier,
      parent: i === 0 ? fc.constant(null) : fc.option(fc.integer({ min: 1, max: i }), { nil: null }),
      checkCount: fc.nat({ max: 8 }),
      checkAt: fc.option(time, { nil: null }),
      checkMutedUntil: fc.option(fc.integer({ min: 0, max: 2 * LATEST }).map(iso), { nil: null, freq: 2 }),
    });
  }),
);

const facts: fc.Arbitrary<TaskCheckFacts> = fc.record({
  reopenedAt: fc.option(time, { nil: null }),
  tasks,
  assigned: fc.array(fc.record({ task, worker: fc.constantFrom(...WORKERS), at: time }), { maxLength: 6 }),
  workers: fc.tuple(
    ...WORKERS.map((name) =>
      fc.record({
        name: fc.constant(name),
        state: fc.constantFrom('at_work', 'idle', 'error', 'waiting', 'archived' as const),
        since: time,
        turnStartedAt: fc.option(time, { nil: null }),
      }),
    ),
  ),
  asks: fc.array(
    fc.record({ tasks: some(task), workers: some(fc.constantFrom(...WORKERS)), open: fc.boolean(), at: time }),
    { maxLength: 2 },
  ),
  flags: fc.array(fc.record({ tasks: some(task), blocks: fc.boolean(), at: time }), { maxLength: 2 }),
  reminders: fc.array(
    fc.record({
      text: some(task).map((ns) => ['Look at', ...ns.map((n) => 'T' + n), '.'].join(' ')),
      pending: fc.boolean(),
      at: time,
    }),
    { maxLength: 2 },
  ),
});

const unfinished = (status: string) => status === 'todo' || status === 'doing' || status === 'submitted';
const names = (text: string, n: number) => new RegExp(`T${n}(?!\\d)`).test(text);
const listed = (f: TaskCheckFacts, now: number) => taskCheckOf(f, LIMITS, iso(now));

/** Whether a Task is anyone's or waits for something, said from the facts one by one. */
function held(f: TaskCheckFacts, n: number): boolean {
  const own = f.tasks[n - 1]!;
  const with_ = f.assigned.filter((a) => a.task === n).map((a) => a.worker);
  return (
    !unfinished(own.status) ||
    own.dependsOn.some((dep) => unfinished(f.tasks[dep - 1]!.status)) ||
    f.workers.some((w) => with_.includes(w.name) && w.state === 'at_work') ||
    f.flags.some((flag) => flag.blocks && flag.tasks.includes(n)) ||
    f.asks.some((ask) => ask.open && (ask.tasks.includes(n) || ask.workers.some((name) => with_.includes(name)))) ||
    f.reminders.some((reminder) => reminder.pending && names(reminder.text, n))
  );
}

/** What nothing at all touches: the Tasks, without what was told of them, and nobody and nothing else. */
const bare = (f: TaskCheckFacts): TaskCheckFacts => ({
  ...f,
  tasks: f.tasks.map((t) => ({ ...t, checkCount: 0, checkAt: null, checkMutedUntil: null })),
  assigned: [],
  asks: [],
  flags: [],
  reminders: [],
});

describe('the check of every Task (property, fixed seed)', () => {
  it('a Flag naming Tasks in its text has the same effect as linking them', () => {
    fc.assert(
      fc.property(facts, task, (f, n) => {
        const flag = { blocks: true, at: iso(0) };
        const text = `等T${n}，PORT1 和 T20`;
        const base = bare(f);
        expect(listed({ ...base, flags: [{ ...flag, tasks: [], text }] }, LATEST + AFTER)).toEqual(
          listed({ ...base, flags: [{ ...flag, tasks: [n] }] }, LATEST + AFTER),
        );
      }),
    );
  });

  it('never lists one that is done, waits for another, is someone’s, is blocked or muted', () => {
    fc.assert(
      fc.property(facts, fc.integer({ min: 0, max: 3 * LATEST }), (f, now) => {
        for (const { n, since } of listed(f, now)) {
          expect(held(f, n)).toBe(false);
          expect(now - minuteOf(since)).toBeGreaterThanOrEqual(AFTER);
          const { checkMutedUntil, checkAt } = f.tasks[n - 1]!;
          if (checkMutedUntil && minuteOf(checkMutedUntil) > now) {
            // Only a turn begun since ends a mute before its time.
            const with_ = f.assigned.filter((a) => a.task === n).map((a) => a.worker);
            const turns = f.workers.filter((w) => with_.includes(w.name) && w.turnStartedAt);
            expect(turns.some((w) => checkAt === null || w.turnStartedAt! > checkAt)).toBe(true);
          }
        }
      }),
    );
  });

  it('lists every other one once AFTER has passed since the last thing that happened to it', () => {
    fc.assert(
      fc.property(facts, (f) => {
        // Long past every time in the facts and every mute, and past the longest backoff.
        const now = 2 * LATEST + CAP + AFTER;
        const due = new Set(listed(f, now).map((t) => t.n));
        for (const { n } of f.tasks) {
          if (held(f, n)) continue;
          const below = f.tasks.filter((t) => t.parent === n && unfinished(t.status));
          if (!below.length) expect(due.has(n)).toBe(true);
          // Its parts are in the way, or one of them waits for it.
          else if (!due.has(n)) expect(below.length).toBeGreaterThan(0);
        }
      }),
    );
  });

  it('read a part at a time leaves none out and lists the same: nothing open or settled, what is open, the rest', () => {
    fc.assert(
      fc.property(facts, fc.integer({ min: 0, max: 3 * LATEST }), (f, now) => {
        const due = listed(f, now);
        const parts = (open: boolean, after: number) => ({
          asks: f.asks.filter((ask) => ask.open === open && minuteOf(ask.at) > after),
          flags: f.flags.filter((flag) => flag.blocks === open && minuteOf(flag.at) > after),
          reminders: f.reminders.filter((r) => r.pending === open && minuteOf(r.at) > after),
        });
        const none = { ...f, asks: [], flags: [], reminders: [] };
        const open = { ...f, ...parts(true, -1) };
        for (const read of [none, open])
          expect(mayBeDue(read, LIMITS, iso(now)).map(({ n }) => n)).toEqual(
            expect.arrayContaining(due.map(({ n }) => n)),
          );
        const left = mayBeDue(open, LIMITS, iso(now));
        const settled = parts(false, Math.min(...left.map(({ since }) => minuteOf(since))));
        const read = {
          ...f,
          asks: [...open.asks, ...settled.asks],
          flags: [...open.flags, ...settled.flags],
          reminders: [...open.reminders, ...settled.reminders],
        };
        expect(listed(read, now)).toEqual(due);
      }),
    );
  });

  it('there is always one to list while any is unfinished and nothing holds any', () => {
    fc.assert(
      fc.property(facts, (f) => {
        const open = f.tasks.filter((t) => unfinished(t.status));
        const due = listed(bare(f), LATEST + AFTER);
        expect(due.length > 0).toBe(open.length > 0);
      }),
    );
  });

  it('of a chain of dependencies lists only the first not done', () => {
    fc.assert(
      fc.property(facts, fc.integer({ min: 0, max: 3 * LATEST }), (f, now) => {
        // None done before the one it depends on.
        const open = f.tasks.findIndex((t) => unfinished(t.status));
        const chain = f.tasks.map((t, i) => ({
          ...t,
          parent: null,
          dependsOn: i === 0 ? [] : [i],
          status: open >= 0 && i > open ? ('todo' as const) : t.status,
        }));
        const due = listed({ ...f, tasks: chain }, now);
        expect(due.length).toBeLessThanOrEqual(1);
        if (due.length) expect(due[0]!.n).toBe(chain.find((t) => unfinished(t.status))!.n);
      }),
    );
  });

  it('tells of the same start again after AFTER × 2^k, up to the cap, and counts from one for a new start', () => {
    interface Spell {
      /** Minutes until something happens to it again. */
      length: number;
    }
    // A cap near enough to be met: the fifth time and on.
    const cap = 200;
    const spells: fc.Arbitrary<Spell[]> = fc.array(fc.record({ length: fc.integer({ min: 1, max: 900 }) }), {
      minLength: 1,
      maxLength: 4,
    });
    fc.assert(
      fc.property(spells, (all) => {
        const own = { n: 1, status: 'todo' as const, dependsOn: [], parent: null, checkMutedUntil: null };
        let told: { checkCount: number; checkAt: string | null } = { checkCount: 0, checkAt: null };
        let start = 0;
        for (const { length } of all) {
          const times: { at: number; due: TaskDue }[] = [];
          for (let now = start; now < start + length; now++) {
            const f = {
              reopenedAt: null,
              tasks: [{ ...own, ...told, statusSince: iso(start) }],
              assigned: [],
              workers: [],
              asks: [],
              flags: [],
              reminders: [],
            };
            const [due] = taskCheckOf(f, { ...LIMITS, backoffCapMs: cap * MIN }, iso(now));
            if (!due) continue;
            times.push({ at: now, due });
            told = { checkCount: due.count, checkAt: iso(now) };
          }
          times.forEach(({ at, due }, k) => {
            expect(due.count).toBe(k + 1);
            expect(due.since).toBe(iso(start));
            const before = k === 0 ? start : times[k - 1]!.at;
            expect(at).toBe(before + Math.min(AFTER * 2 ** k, cap));
          });
          if (length > AFTER) expect(times.length).toBeGreaterThan(0);
          start += length;
        }
      }),
    );
  });
});
