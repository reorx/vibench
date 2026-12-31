import { crdNotices } from '@vibench/coordinator';
import type {
  CoordinatorMessageResponseVNext,
  CoordinatorSearchResponse,
  CoordinatorThreadPageVNext,
} from '@vibench/http';
import { HANDLED_DEFAULT_NOTE } from '@vibench/prompts';
import { expect, it } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import { deckAttention, deckCoordinators, deckStats } from '../src/domain/deck/reads.ts';
import { coordinatorProject } from './support/coordinator.ts';
import { fc } from './support/property.ts';
import { reviewing } from './support/reviews.ts';

// The user reports a Flag as handled (kb/plans/2026-12-24-flag-handled/index.md). What becomes of the report is
// packages/coordinator's (test/flag-handled.test.ts); here the route, and that everywhere the user is told what waits
// for them agrees.

const title = '在 Safari 上试一次';

async function setup() {
  const env = await coordinatorProject();
  const t = await reviewing(env);
  expect(t.call('create_task', { title: 'Release', content: 'Release it.' }).ok).toBe(true);
  expect(t.call('open_flag', { title, impact: '发布等它', blocking: true, links: ['T1'] }).ok).toBe(true);
  const { server } = env;
  const post = (body: Record<string, unknown>) =>
    server.api.post<CoordinatorMessageResponseVNext>(`${t.path}/messages`, body);
  const flag = () => env.host.detail(t.id, env.user).flags[0]!;
  return { ...env, ...t, post, flag };
}

it('shelves once per sendId, rejects stale actions, and preserves the original wait on undo', async () => {
  const t = await setup();
  const shelve = { flag: 'F1', on: true };
  const since = t.flag().canActSince;
  const message = { text: '', shelve, sendId: 'shelf' };
  for (const more of [
    { handled: 'F1' },
    { to: 'builder' },
    { refs: [{ to: 'E:1' }] },
    { attachments: ['missing'] },
    { via: 'session' },
    { to: 'builder', reactivate: true },
  ])
    expect(await t.post({ ...message, ...more })).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid_message' } },
    });
  expect((await t.post({ text: '', shelve: { ...shelve, flag: 'F2' } })).status).toBe(404);
  const first = await t.post(message);
  expect(first).toMatchObject({
    status: 201,
    body: { entry: { expects: 'info', content: { shelved: { ...shelve, title } } } },
  });
  const { seq, at } = first.body.entry;
  expect((await t.post(message)).body.entry.seq).toBe(seq);
  expect(t.flag()).toMatchObject({ blocking: true, shelved: { entry: seq, at }, canActSince: since });
  expect(await t.post({ text: '', shelve })).toMatchObject({
    status: 409,
    body: { error: { code: 'flag_not_waiting' } },
  });
  const undo = { text: '', shelve: { ...shelve, on: false } };
  expect((await t.post({ ...undo, text: 'note' })).status).toBe(400);
  expect((await t.post(undo)).status).toBe(201);
  expect(t.flag()).toMatchObject({ shelved: null, canActSince: since });
  expect(await t.post(undo)).toMatchObject({ status: 409, body: { error: { code: 'flag_not_shelved' } } });
  const text = '  等下再说  ';
  expect((await t.post({ shelve, text })).body.entry.content).toMatchObject({ text });
  const found = await t.server.api.post<CoordinatorSearchResponse>(`${t.path}/search`, {
    query: '等下',
    scope: 'mine',
  });
  expect(found.body.hits).toMatchObject([{ shelved: { ...shelve, title } }]);
});

it('takes the report as a message, marks the Flag, and answers the same one for the same sendId', async () => {
  const t = await setup();
  expect(t.flag()).toMatchObject({ n: 1, reported: null });
  const first = await t.post({ handled: 'F1', text: '', sendId: 'one' });
  const handled = { flag: 'F1', title };
  const content = { text: HANDLED_DEFAULT_NOTE, handled };
  expect(first).toMatchObject({ status: 201, body: { entry: { links: ['F1'], to: 'router', content } } });
  const { seq, at } = first.body.entry;
  expect(t.flag()).toMatchObject({ status: 'open', blocking: true, reported: { entry: seq, at, checking: false } });
  expect((await t.post({ handled: 'F1', text: '', sendId: 'one' })).body.entry.seq).toBe(seq);

  const long = await t.post({ handled: 'F1', text: 'x'.repeat(80_000) });
  expect(long.status).toBe(201);
  const { entries } = (await t.server.api.get<CoordinatorThreadPageVNext>(`${t.path}/thread`)).body;
  expect(entries.filter((entry) => entry.kind === 'user.message').slice(-2)).toMatchObject([
    { seq, content },
    { truncated: true, content: { handled } },
  ]);
  const search = { query: '验证', scope: 'mine' };
  const found = await t.server.api.post<CoordinatorSearchResponse>(`${t.path}/search`, search);
  expect(found.body.hits).toMatchObject([{ seq, links: ['F1'], handled }]);
});

it('refuses a Flag that is not there and anything beside the note', async () => {
  const t = await setup();
  expect(await t.post({ handled: 'F2', text: '' })).toMatchObject({
    status: 404,
    body: { error: { code: 'not_found' } },
  });
  for (const more of [
    { to: 'builder' },
    { refs: [{ to: 'E:1' }] },
    { review: [{ artifact: 'A1-1', verdict: 'lgtm' }] },
  ])
    expect(await t.post({ handled: 'F1', text: '好了', ...more })).toMatchObject({ status: 400 });
  expect((await t.post({ handled: 'T1', text: '好了' })).status).toBe(400);
  expect((await t.post({ text: ' ' })).status).toBe(400);
  expect(t.flag().reported).toBeNull();
});

it('the page, the list, the Deck and the notices agree on which Flags wait (property, fixed seed)', async () => {
  const t = await setup();
  const { server, host, user, coordinators, id } = t;
  const { db } = server.runtime;
  server.runtime.coordinatorNotices.halt();
  const FLAGS = 3;
  for (let n = 2; n <= FLAGS; n++)
    expect(t.call('open_flag', { title: '第 ' + n, impact: '等', blocking: true, links: ['T1'] }).ok).toBe(true);
  const n = fc.integer({ min: 1, max: FLAGS });
  const step = fc.oneof(
    { weight: 4, arbitrary: fc.record({ op: fc.constant('report' as const), n }) },
    { weight: 4, arbitrary: fc.record({ op: fc.constant('cancel' as const), n }) },
    { weight: 4, arbitrary: fc.record({ op: fc.constant('block' as const), n, blocking: fc.boolean() }) },
  );
  const reported = new Map<number, number>();
  const seen = new Set<number>();
  fc.assert(
    fc.property(fc.array(step, { minLength: 6, maxLength: 12 }), (steps) => {
      for (const { n, ...step } of steps) {
        server.clock.advance(1000);
        if (step.op === 'report') {
          reported.set(n, host.say(id, { text: '', handled: 'F' + n }, user).entry.seq);
        } else if (step.op === 'cancel') {
          if (reported.has(n)) host.cancelMessage(id, reported.get(n)!);
          reported.delete(n);
        } else expect(t.call('update_flag', { id: 'F' + n, blocking: step.blocking }).ok).toBe(true);

        const now = server.clock.now();
        const { flags, summary } = host.detail(id, user);
        const waiting = flags.filter((f) => f.status === 'open' && f.blocking && !reported.has(f.n)).map((f) => f.n);
        seen.add(waiting.length);
        const told = (rows: { kind: string; n?: number }[]) =>
          rows.flatMap((row) => (row.kind === 'flag' ? [row.n!] : [])).sort();
        expect(told(summary.attention)).toEqual(waiting);
        const listed = host.list(user).coordinators.find((c) => c.id === id)!;
        expect(listed.attention).toEqual(summary.attention);
        expect(told(deckAttention(db, {}, now).rows as { kind: string }[])).toEqual(waiting);
        const row = deckCoordinators(db, {}, now).rows.find((r) => r.id === id)!;
        expect([row.attentionCount, listed.attentionCount]).toEqual([waiting.length, waiting.length]);
        expect(deckStats(db, {}, now).totals.waitingCount).toBe(waiting.length);
        const alive = db
          .select()
          .from(crdNotices)
          .where(eq(crdNotices.coordinatorId, id))
          .all()
          .filter((x) => x.event === 'flag' && coordinators.notices.check(id, x.id, now) === 'live');
        expect(alive.map((x) => Number(x.ref.slice(1))).sort()).toEqual(waiting);
      }
    }),
    { numRuns: Number(process.env.VIBENCH_PROPERTY_RUNS) || 10, endOnFailure: true },
  );
  expect([...seen].sort()).toEqual([0, 1, 2, 3]);
});
