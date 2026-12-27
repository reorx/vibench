import { getTableColumns } from 'drizzle-orm';
import fc from 'fast-check';
import { expect, it } from '@vibench/test-kit';
import { asReplicaSessions } from '../src/remote/schema.ts';
import { claude } from '../src/testing.ts';
import type { SessionChange } from '../src/types.ts';
import { DEVICE, ProxyWorld, rowsOf } from './support/proxy.ts';

// What onChange says of a frame of the device (SessionChange.session): the screens are pushed nothing when it says
// the session is as it was and names no item. So it may never say so of a change that shows. The columns are the
// table's own: one added later is covered without a word here.

const explore = Number(process.env.VIBENCH_PROPERTY_RUNS);
const options = explore > 0 ? { numRuns: explore } : { seed: 20261222, numRuns: 4 };

type Row = Record<string, unknown>;

/** Moved by every event of the Agent, shown nowhere. */
const COUNTERS = ['lastSeq', 'updatedAt'];
/** Which session it is: a frame that says otherwise is refused. */
const IDENTITY = ['id', 'owner', 'deviceId'];

const time = fc.integer({ min: 0, max: 7200 }).map((s) => new Date(Date.UTC(2026, 11, 1, 8) + s * 1000).toISOString());
const words: Record<string, fc.Arbitrary<unknown>> = {
  status: fc.constantFrom('starting', 'running', 'ended'),
  agent: fc.constantFrom('claude', 'codex', 'agy', 'pi'),
};
/** The JSON columns whose insides the reads look at; any other gets an object with a time in it. */
const shapes: Record<string, fc.Arbitrary<unknown>> = {
  pendingDeclines: fc.array(fc.constantFrom('a', 'b'), { maxLength: 2 }),
  policy: fc.boolean().map((statusItems) => ({ afterHalt: 'resume', tasks: null, statusItems })),
  launch: fc.boolean().map((ask) => (ask ? { requests: 'ask' } : {})),
  backgroundTaskDetails: fc.array(
    fc.record({ taskId: fc.constant('t'), description: fc.string(), startedAt: time, timedOut: fc.boolean() }),
    { maxLength: 2 },
  ),
  backgroundStop: fc.record({ at: time, minutes: fc.nat(90), tasks: fc.constant([]) }),
  contextUsage: fc.record({
    usedTokens: fc.nat(200_000),
    windowTokens: fc.constant(200_000),
    model: fc.constant('claude-sonnet-5-5'),
    at: time,
  }),
  usage: fc.record({
    phase: fc.constantFrom('waiting', 'continuing'),
    hitAt: time,
    resetsAt: fc.constant(null),
    window: fc.constant(null),
    continueAt: fc.constant(null),
    manualReason: fc.constant(null),
    rearms: fc.nat(2),
    turn: fc.constant(1),
  }),
};

const columns = getTableColumns(asReplicaSessions);
const names = Object.keys(columns).filter((name) => !COUNTERS.includes(name) && !IDENTITY.includes(name));

function valueOf(name: string): fc.Arbitrary<unknown> {
  const column = columns[name as keyof typeof columns];
  const value =
    words[name] ??
    shapes[name] ??
    {
      SQLiteText: fc.oneof(time, fc.constantFrom('one', 'two')),
      SQLiteInteger: fc.nat(5),
      SQLiteBoolean: fc.boolean(),
      SQLiteTextJson: fc.record({ since: time, at: time, cause: fc.constantFrom('one', 'two') }),
    }[column.columnType as string]!;
  return column.notNull ? value : fc.option(value, { nil: null });
}

const step = fc.record({
  columns: fc
    .uniqueArray(fc.constantFrom(...names), { maxLength: 2 })
    .chain((keys) => fc.record(Object.fromEntries(keys.map((key) => [key, valueOf(key)])))),
  item: fc.constantFrom('none', 'none', 'none', 'same', 'updated', 'created'),
});

async function running(): Promise<{ w: ProxyWorld; id: string }> {
  const w = await ProxyWorld.create();
  w.connect();
  await w.settle();
  const id = w.open();
  await w.settle();
  w.started(id);
  w.emit(id, claude.turn({ reply: 'ready' }));
  await w.tick(5_000);
  return { w, id };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Four draws a test: all eighty in one go past its five seconds on a busy machine.
const firsts = Array.from({ length: 20 }, (_, nth) => nth * 4);
it.each(firsts)('from draw %i: a frame says what changed: any column but the counters, any item; and never nothing when a read says otherwise', async (from) => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 5 }), async (steps) => {
      const { w, id } = await running();
      const told: SessionChange[] = [];
      w.proxy.onChange((change) => told.push(change));
      for (const [n, { columns: changed, item }] of steps.entries()) {
        const { session, items } = rowsOf(w, id).replica;
        const last = items.at(-1)!;
        const text = { kind: 'assistant_text', text: `new ${n}` };
        const sent: Row[] =
          item === 'none'
            ? []
            : item === 'same'
              ? [last]
              : item === 'updated'
                ? [{ ...last, updatedAt: `2026-12-01T12:00:0${n}.000Z` }]
                : [{ ...last, id: (last.id as number) + 1, ord: null, inputUuid: null, kind: text.kind, data: text }];
        const before = w.proxy.get(id);
        const { replicaSeq } = w.syncRow(id)!;
        const out = w.frameFrom(DEVICE, {
          kind: 'sessions.replica',
          sessionId: id,
          base: replicaSeq,
          seq: replicaSeq + 1,
          items: sent,
          last: true,
          session: {
            ...session,
            lastSeq: (session!.lastSeq as number) + 1,
            updatedAt: `2026-12-01T11:00:0${n}.000Z`,
            ...changed,
          },
          reports: [],
        } as never);
        expect(out.rejected).toBeUndefined();
        const newItem = item === 'updated' || item === 'created';
        const shows = newItem || Object.entries(changed).some(([key, value]) => !same(session![key], value));
        expect(told.splice(0)).toEqual([
          {
            sessionId: id,
            owner: session!.owner as string,
            created: item === 'created' ? [sent[0]!.id as number] : [],
            updated: item === 'updated' ? [sent[0]!.id as number] : [],
            session: shows,
          },
        ]);
        if (!shows) expect(w.proxy.get(id)).toEqual(before);
      }
      w.proxy.close();
    }),
    // A path of one number starts at that draw of the seed's.
    { ...options, path: String(from) },
  );
});

it('the replica gone over again after the device came back: a live session is told of, its replaying is over', async () => {
  const { w, id } = await running();
  w.disconnect();
  const told: { session: boolean; replaying: boolean | undefined }[] = [];
  w.proxy.onChange(({ sessionId, session }) => {
    if (sessionId === id) told.push({ session, replaying: w.proxy.get(id)?.replaying });
  });
  w.connect();
  await w.settle();
  expect(told.at(-1)).toEqual({ session: true, replaying: false });
});
