import type { DatabaseSync } from 'node:sqlite';
import { sql } from 'drizzle-orm';
import fc from 'fast-check';
import { describe, expect, it } from '@vibench/test-kit';
import { asMeta } from '../src/device/schema.ts';
import type { SessionsLog } from '../src/host.ts';
import type { ItemDetail } from '../src/items.ts';
import { asItems, asSessions, OWN_TABLES } from '../src/schema.ts';
import { commandText, createStepClearing, makesCommit } from '../src/step-details.ts';
import { deviceDb, type TestDb } from './support/db.ts';

// The input and output of old steps are cleared (kb/plans/2026-12-25-db-growth/index.md). It cannot be undone, so the
// rule is held against a model of it: what may go goes, and nothing else of the store changes by a byte.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const START = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (at: number) => new Date(at).toISOString();
const SMALL = { sessions: 2, steps: 3, bytes: 600 };
const CLEARED = '{"cleared":true}';

const commit = 'git add -A && git commit -m x';
/** The steps a session may have, and whether the clearing keeps them. */
const STEPS: Record<string, { detail: ItemDetail | null; summary?: string; stays?: true }> = {
  plain: { detail: { input: { command: 'pnpm test' }, result: { text: '18 pass', truncated: false } } },
  read: { detail: { input: { file_path: '/w/a.ts' }, result: { text: 'x'.repeat(200), truncated: false } } },
  long: { detail: { input: { command: 'cat a.log' }, result: { text: '长'.repeat(400), truncated: true } } },
  running: { detail: { input: { command: 'sleep 9' } } },
  noInput: { detail: { result: { text: 'late', truncated: false } } },
  looked: { detail: { input: { command: 'git status --short' }, result: { text: ' M a.ts', truncated: false } } },
  // Not run by a command: only the word is there.
  written: { detail: { input: { file_path: '/w/a.md', content: `run ${commit}` } } },
  none: { detail: null, stays: true },
  committed: {
    detail: { input: { command: commit }, result: { text: '[main 1a2b3c4] x', truncated: false } },
    stays: true,
  },
  agyCommitted: {
    detail: { input: { CommandLine: commit }, result: { text: '1a2b3c4', truncated: false } },
    stays: true,
  },
  // The original work report used the line and the whole input. Clearing still keeps these steps.
  described: {
    detail: { input: { command: 'git show 1a2b3c4', description: 'Show the commit' } },
    stays: true,
  },
  inTheLine: {
    detail: { input: { command: 'git  \\\n  status' } },
    summary: 'git status before the merge',
    stays: true,
  },
  // On a line of its own, which the input as JSON does not show as a word.
  onItsLine: { detail: { input: { command: 'cd /w\ngit commit -q --amend' } }, stays: true },
};
type StepName = string;

interface Session {
  id: string;
  /** null: it runs. */
  endedAt: number | null;
  steps: { id: number; name: StepName }[];
}

type RawRow = Record<string, string | number | null>;
const rawItems = (client: DatabaseSync) =>
  new Map((client.prepare('SELECT * FROM as_items').all() as RawRow[]).map((row) => [row.id as number, row]));

class Store {
  readonly test: TestDb;
  readonly sessions: Session[] = [];
  readonly logs: { message: string; fields?: Record<string, unknown> }[] = [];
  now = START;
  clear!: (now: Date, days: number) => boolean;
  private readonly batch: typeof SMALL | undefined;

  constructor(test: TestDb, batch?: typeof SMALL) {
    this.test = test;
    this.batch = batch;
    this.restart();
  }

  /** The process starts again on the same store. */
  restart(): void {
    const info = (message: string, fields?: Record<string, unknown>) =>
      void this.logs.push({ message, ...(fields ? { fields } : {}) });
    const log: SessionsLog = { info, warn: info, error: info };
    this.clear = createStepClearing({
      db: this.test.db,
      tables: OWN_TABLES,
      meta: asMeta,
      log,
      ...(this.batch ? { batch: this.batch } : {}),
    });
  }

  open(): Session {
    const id = `as_${this.sessions.length + 1}`;
    this.test.db
      .insert(asSessions)
      .values({
        id,
        owner: 'u',
        deviceId: 'mac',
        cwd: '/w',
        agent: 'claude',
        launch: {},
        observeGit: false,
        status: 'running',
        createdAt: iso(this.now),
        updatedAt: iso(this.now),
      })
      .run();
    const session: Session = { id, endedAt: null, steps: [] };
    this.sessions.push(session);
    return session;
  }

  step(session: Session, name: StepName): number {
    const { detail, summary = name } = STEPS[name]!;
    const { id } = this.test.db
      .insert(asItems)
      .values({
        sessionId: session.id,
        kind: 'tool_call',
        toolUseId: `c${session.steps.length}`,
        data: { kind: 'tool_call', toolUseId: `c${session.steps.length}`, name: 'Bash', summary, state: 'done' },
        detail,
        turn: 1,
        createdAt: iso(this.now),
        updatedAt: iso(this.now + 5),
      })
      .returning({ id: asItems.id })
      .get();
    session.steps.push({ id, name });
    return id;
  }

  /** What is said between the steps, and what an item of another kind has in its detail: never cleared. */
  say(session: Session): void {
    this.test.db
      .insert(asItems)
      .values([
        {
          sessionId: session.id,
          kind: 'assistant_text',
          data: { kind: 'assistant_text', text: 'done' },
          createdAt: iso(this.now),
          updatedAt: iso(this.now),
        },
        {
          sessionId: session.id,
          kind: 'compaction',
          data: { kind: 'compaction', state: 'done', trigger: 'manual' } as never,
          detail: { summary: 'what was before' },
          createdAt: iso(this.now),
          updatedAt: iso(this.now),
        },
      ])
      .run();
  }

  setEnd(session: Session, endedAt: number | null): void {
    session.endedAt = endedAt;
    this.test.client
      .prepare('UPDATE as_sessions SET status = ?, ended_at = coalesce(?, ended_at) WHERE id = ?')
      .run(endedAt === null ? 'running' : 'ended', endedAt === null ? null : iso(endedAt), session.id);
  }

  /** Until it has nothing more to do; the time stands still meanwhile. */
  clearAll(days: number): void {
    for (let n = 0; this.clear(new Date(this.now), days); n++)
      if (n > 500) throw new Error('it never comes to its end');
  }

  /** The steps the rule lets go now. */
  due(days: number): number[] {
    if (days <= 0) return [];
    return this.sessions
      .filter(({ endedAt }) => endedAt !== null && endedAt <= this.now - days * DAY)
      .flatMap(({ steps }) => steps.filter(({ name }) => !STEPS[name]!.stays).map(({ id }) => id));
  }
}

/** A store past its first day with the rule. */
async function old(batch?: typeof SMALL): Promise<Store> {
  const store = new Store(await deviceDb(), batch);
  store.clear(new Date(store.now), 7);
  store.now += DAY;
  return store;
}

const detailOf = (store: Store, id: number) => rawItems(store.test.client).get(id)!.detail;

describe('the input and output of old steps', () => {
  it('goes 7 days after the session ended, not before; the step keeps its line, its state and its times', async () => {
    const s = await old();
    const session = s.open();
    const id = s.step(session, 'plain');
    s.say(session);
    s.setEnd(session, s.now);
    const before = rawItems(s.test.client);
    s.now += 7 * DAY - 1;
    s.clearAll(7);
    expect(rawItems(s.test.client)).toEqual(before);
    s.now += 1;
    s.clearAll(7);
    expect(rawItems(s.test.client)).toEqual(new Map(before).set(id, { ...before.get(id)!, detail: CLEARED }));
    expect(s.logs).toEqual([
      {
        message: 'cleared the input and output of old steps',
        fields: { sessions: 1, steps: 1, bytes: String(before.get(id)!.detail).length },
      },
    ]);
  });

  it('stays while the session runs, and counts again from its next end', async () => {
    const s = await old();
    const session = s.open();
    const first = s.step(session, 'plain');
    s.setEnd(session, s.now);
    s.now += 6 * DAY;
    s.setEnd(session, null);
    s.now += 30 * DAY;
    s.clearAll(7);
    expect(detailOf(s, first)).not.toBe(CLEARED);
    s.setEnd(session, s.now);
    s.now += 6 * DAY;
    s.clearAll(7);
    expect(detailOf(s, first)).not.toBe(CLEARED);
    s.now += DAY;
    s.clearAll(7);
    expect(detailOf(s, first)).toBe(CLEARED);
  });

  it('a session cleared and taken up again has its new steps cleared after it ended again', async () => {
    const s = await old();
    const session = s.open();
    s.step(session, 'plain');
    s.setEnd(session, s.now);
    s.now += 8 * DAY;
    s.clearAll(7);
    s.setEnd(session, null);
    const next = s.step(session, 'read');
    s.setEnd(session, s.now);
    s.clearAll(7);
    expect(detailOf(s, next)).not.toBe(CLEARED);
    s.now += 7 * DAY;
    s.clearAll(7);
    expect(detailOf(s, next)).toBe(CLEARED);
  });

  it('nothing goes on the first day of the rule, whatever the days; it begins by itself when that is over', async () => {
    const s = new Store(await deviceDb());
    const session = s.open();
    const id = s.step(session, 'plain');
    s.setEnd(session, s.now - 100 * DAY);
    expect(s.clear(new Date(s.now), 7)).toBe(true);
    s.now += DAY - 1;
    s.restart();
    expect(s.clear(new Date(s.now), 1)).toBe(true);
    expect(detailOf(s, id)).not.toBe(CLEARED);
    s.now += 1;
    s.clearAll(7);
    expect(detailOf(s, id)).toBe(CLEARED);
  });

  it('0 days: nothing goes, ever; the first day is counted all the same, and other days go by at once', async () => {
    const s = new Store(await deviceDb());
    const session = s.open();
    const id = s.step(session, 'plain');
    s.setEnd(session, s.now - 100 * DAY);
    expect(s.clear(new Date(s.now), 0)).toBe(false);
    s.now += 400 * DAY;
    expect(s.clear(new Date(s.now), 0)).toBe(false);
    expect(detailOf(s, id)).not.toBe(CLEARED);
    // Longer than there have been days: nothing is that old.
    s.clearAll(2 ** 31 - 1);
    expect(detailOf(s, id)).not.toBe(CLEARED);
    s.clearAll(501);
    expect(detailOf(s, id)).not.toBe(CLEARED);
    s.clearAll(30);
    expect(detailOf(s, id)).toBe(CLEARED);
  });

  it('a batch is small: 256 steps, or about 2 MiB; a larger step goes by itself', async () => {
    const s = await old();
    const many = s.open();
    for (let n = 0; n < 300; n++) s.step(many, 'plain');
    s.setEnd(many, s.now - 20 * DAY);
    const large = s.open();
    for (let n = 0; n < 4; n++) s.step(large, 'plain');
    s.setEnd(large, s.now - 10 * DAY);
    const sizes = [700_000, 1_500_000, 5_000_000, 10];
    for (const [n, { id }] of large.steps.entries())
      s.test.db.run(sql`UPDATE as_items SET detail = json_object('input', ${'x'.repeat(sizes[n]!)}) WHERE id = ${id}`);
    const left = () => s.sessions.map(({ steps }) => steps.filter(({ id }) => detailOf(s, id) !== CLEARED).length);
    const seen = [left()];
    while (s.clear(new Date(s.now), 7)) seen.push(left());
    seen.push(left());
    expect(seen).toEqual([
      [300, 4],
      [44, 4],
      [0, 2],
      [0, 1],
      [0, 0],
    ]);
  });
});

describe('the commands that make commits', () => {
  it('makesCommit: git, then one of the words, on any line', () => {
    for (const text of [
      commit,
      'cd /w\ngit commit',
      'git -C /w merge x',
      'git stash && git rebase',
      'git pull --ff-only',
    ])
      expect([text, makesCommit(text)]).toEqual([text, true]);
    for (const text of ['git status', 'commit git', 'digit commit', 'git committed', 'gh pr merge', ''])
      expect([text, makesCommit(text)]).toEqual([text, false]);
  });

  it('the work report reads only the command, including newlines, in either spelling', async () => {
    const s = new Store(await deviceDb());
    const session = s.open();
    for (const name of ['committed', 'agyCommitted', 'onItsLine', 'described', 'inTheLine', 'written', 'none'])
      s.step(session, name);
    expect(
      s.test.db
        .select({ text: commandText(asItems) })
        .from(asItems)
        .orderBy(asItems.id)
        .all(),
    ).toEqual([
      { text: commit },
      { text: commit },
      { text: 'cd /w\ngit commit -q --amend' },
      { text: 'git show 1a2b3c4' },
      { text: 'git  \\\n  status' },
      { text: null },
      { text: null },
    ]);
  });

  it('JSON escaping and tool descriptions cannot change which commands make commits', async () => {
    const s = new Store(await deviceDb());
    s.step(s.open(), 'inTheLine');
    const db = s.test.db;
    fc.assert(
      fc.property(fc.constantFrom('command', 'CommandLine'), fc.string(), fc.boolean(), (key, prefix, commits) => {
        const command = commits ? `echo "${prefix}"\ngit commit -m 'ok'` : 'git log --stat';
        db.update(asItems)
          .set({ detail: { input: { [key]: command, description: 'Show commit history' } } })
          .run();
        const { text } = db
          .select({ text: commandText(asItems) })
          .from(asItems)
          .get()!;
        expect(text).toBe(command);
        expect(makesCommit(text!)).toBe(commits);
      }),
      { seed: 20261229 },
    );
  });
});

/** What happens to a store, in any order. */
type Move =
  | { do: 'wait'; hours: number }
  | { do: 'open'; steps: StepName[] }
  | { do: 'work'; at: number; steps: StepName[] }
  | { do: 'end'; at: number }
  | { do: 'resume'; at: number }
  | { do: 'batches'; count: number; days: number }
  | { do: 'all'; days: number }
  | { do: 'restart' };

const steps = fc.array(fc.constantFrom(...Object.keys(STEPS)), { maxLength: 9, size: 'max' });
const days = fc.constantFrom(0, 1, 3, 7, 7, 7, 14, 30);
const at = fc.nat(5);
const move: fc.Arbitrary<Move> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({ do: fc.constant('wait' as const), hours: fc.constantFrom(1, 12, 24, 72, 168, 400) }),
  },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('open' as const), steps }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('work' as const), at, steps }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('end' as const), at }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('resume' as const), at }) },
  {
    weight: 3,
    arbitrary: fc.record({ do: fc.constant('batches' as const), count: fc.integer({ min: 1, max: 4 }), days }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('all' as const), days }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('restart' as const) }) },
);

const explore = Number(process.env.VIBENCH_PROPERTY_RUNS);
const runs = explore > 0 ? { numRuns: explore } : { seed: 20261225, numRuns: 150 };

describe('for anything that happens to a store', () => {
  it('exactly what is due goes, whole batches or a few at a time, and nothing else changes by a byte', async () => {
    const met = { cleared: 0, kept: 0, tooEarly: 0 };
    await fc.assert(
      fc.asyncProperty(fc.array(move, { minLength: 6, maxLength: 30, size: 'max' }), async (moves) => {
        const s = new Store(await deviceDb(), SMALL);
        /** The first time the rule ran at all; its first day is counted from there. */
        let from: number | undefined;
        /** Each row as it was written, and the steps that were due as batches ran. */
        const written = new Map<number, RawRow>();
        const may = new Set<number>();
        const must = new Set<number>();
        const wrote = () => {
          for (const [id, row] of rawItems(s.test.client)) if (!written.has(id)) written.set(id, row);
        };
        const ran = (given: number, whole: boolean) => {
          const over = from !== undefined && s.now - from >= DAY;
          from ??= s.now;
          if (!over) return;
          for (const id of s.due(given)) {
            may.add(id);
            if (whole) must.add(id);
          }
        };
        for (const m of moves) {
          const session = 'at' in m ? s.sessions[m.at] : undefined;
          switch (m.do) {
            case 'wait':
              s.now += m.hours * HOUR;
              break;
            case 'open': {
              const opened = s.open();
              for (const name of m.steps) s.step(opened, name);
              s.say(opened);
              break;
            }
            case 'work':
              if (session?.endedAt === null) for (const name of m.steps) s.step(session, name);
              break;
            case 'end':
              if (session?.endedAt === null) s.setEnd(session, s.now);
              break;
            case 'resume':
              if (session && session.endedAt !== null) s.setEnd(session, null);
              break;
            case 'batches':
              wrote();
              for (let n = 0; n < m.count; n++) {
                ran(m.days, false);
                s.clear(new Date(s.now), m.days);
              }
              break;
            case 'all':
              wrote();
              ran(m.days, true);
              if (from !== undefined && s.now - from < DAY) s.clear(new Date(s.now), m.days);
              else s.clearAll(m.days);
              break;
            case 'restart':
              s.restart();
          }
          wrote();
          for (const [id, row] of rawItems(s.test.client)) {
            const cleared = row.detail === CLEARED;
            expect([id, { ...row, detail: null }]).toEqual([id, { ...written.get(id)!, detail: null }]);
            if (cleared) expect([id, may.has(id)]).toEqual([id, true]);
            else {
              expect([id, row.detail]).toEqual([id, written.get(id)!.detail]);
              expect([id, must.has(id)]).toEqual([id, false]);
            }
          }
        }
        // Once more over it all: the same rows, whatever batches it took.
        s.now += DAY;
        ran(7, false);
        s.clear(new Date(s.now), 7);
        s.now += DAY;
        s.clearAll(7);
        const settled = rawItems(s.test.client);
        const due = new Set(s.due(7));
        for (const id of due) expect([id, settled.get(id)!.detail]).toEqual([id, CLEARED]);
        s.restart();
        s.clearAll(7);
        expect(rawItems(s.test.client)).toEqual(settled);
        const all = s.sessions.flatMap((session) => session.steps.map((step) => ({ ...step, session })));
        met.cleared += due.size;
        met.kept += all.filter(({ name, session }) => STEPS[name]!.stays && session.endedAt !== null).length;
        met.tooEarly += all.filter(({ id, name }) => !STEPS[name]!.stays && settled.get(id)!.detail !== CLEARED).length;
      }),
      runs,
    );
    expect(Math.min(...Object.values(met))).toBeGreaterThan(50);
  });
});
