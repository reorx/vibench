import { configureAdvisor } from './support/advisor.ts';
import { it, expect } from '@vibench/test-kit';
import { fc } from './support/property.ts';
import { scripted, seam } from './support/world.ts';
import { manual, touched } from '../src/components/recap.ts';
import { recapMaterials } from '@vibench/prompts';
import { currentSession } from '../src/workers/sessions.ts';

it('hands off an unfinished Recap with instructions but removes it from subsequent briefs', async () => {
  const w = await scripted(),
    id = w.create();
  w.say(id, '/recap');
  await w.settle();
  const first = w.router.sent[0]!;
  expect(w.call(first, 'get_recap_materials').ok).toBe(true);
  w.router.play({ end: { failed: 'session_lost' } });
  await w.settle();
  await w.tick(1000);
  expect(w.router.sent.at(-1)!.sessionId).not.toBe(first.sessionId);
  const text = w.attempts(id).at(-1)!.text;
  expect(text).toContain('/recap');
  expect(text).toContain('The user asks for a recap');
  w.router.play({ end: { replied: 'failed to finish' } });
  await w.settle();
  w.router.unusable.add(w.router.sent.at(-1)!.sessionId);
  w.say(id, 'next');
  await w.settle();
  expect(w.attempts(id).at(-1)!.text).toContain('failed to finish');
  expect(w.attempts(id).at(-1)!.text).not.toContain('/recap');
});

it('reads only the latest successful card in display order and only as Router', async () => {
  const w = await seam(),
    id = w.create();
  configureAdvisor(w, id);
  const read = (sid?: string) => w.call(id, 'read', { id: '/recap' }, sid);
  const missing = { ok: false, reason: expect.stringMatching(/Unavailable.*\/recap/) };
  w.say(id, 'start');
  await w.settle();
  await w.started(id);
  expect(read()).toMatchObject(missing);
  await w.turn(id);
  for (const headline of ['old', 'new']) {
    w.say(id, '/recap');
    await w.settle();
    expect(w.call(id, 'get_recap_materials').ok).toBe(true);
    const item = (text: string) => ({ text, refs: ['E:1'] });
    expect(
      w.call(id, 'write_recap', { headline, outcome: item('start'), done: [item('last')], waiting: [item('first')] }),
    ).toMatchObject({ ok: true });
    if (headline === 'old') await w.turn(id);
  }
  expect(w.call(id, 'write_recap', { headline: 'rejected' }).ok).toBe(false);
  expect(w.call(id, 'open_worker', { name: 'guide', role: 'advisor', message: 'help' }).ok).toBe(true);
  const sid = currentSession(w.db, id, 'guide')!.sessionId;
  await w.started(id, { sessionId: sid });
  expect(read(sid)).toMatchObject(missing);
  expect(read()).toMatchObject({
    ok: true,
    text: expect.stringMatching(/\d{4}-.*new[\s\S]*1\. .*start[\s\S]*2\. .*first[\s\S]*3\. .*last/),
  });
});

it('marks only the command and preserves every character', async () => {
  const w = await scripted();
  const id = w.create();
  fc.assert(
    fc.property(
      fc.constantFrom('/recap', ' /recap', '/Recap', 'x /recap', '/recapxx'),
      fc.constantFrom('', ' ', '\n', '\t', '中'),
      fc.string(),
      (a, b, c) => {
        const text = a + b + c;
        w.say(id, text);
        const row = w.thread(id).at(-1)!;
        expect(row.content).toEqual({
          text,
          ...(text.startsWith('/recap') && (!text[6] || !text[6].trim()) ? { recap: true } : {}),
        });
      },
    ),
    {
      seed: 473,
      examples: [
        ['/recap', '', ''],
        ['/recap', ' ', 'abc'],
      ],
    },
  );
});

it('counts addressed messages but excludes other input and undelivered messages', () => {
  const row = { kind: 'user.message', content: { text: '@amy /recap' }, held: null, to: 'amy' } as const;
  expect(manual(row)).toBe(true);
  for (const change of [
    { kind: 'user.answer' as const },
    { content: { via: 'session' } },
    { content: { recap: true } },
    { held: 'attachments' as const },
    { held: 'worker' as const },
    { held: 'dropped' as const, heldDetail: { kind: 'cancelled' } },
  ])
    expect(manual({ ...row, ...change })).toBe(false);
});

it('keeps exactly the changed objects and every user line under pressure', () => {
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.constantFrom('T', 'Q', 'F', 'D', 'A'), fc.integer({ min: 1, max: 99 }), fc.boolean()), {
        minLength: 1,
        maxLength: 60,
      }),
      (rows) => {
        const ids = touched(
          rows.map(([prefix, n, read]) => ({
            kind: 'router.call',
            links: [prefix + n],
            content: read ? { returned: [prefix + n] } : { result: 'ok' },
            rejected: false,
          })),
        );
        expect([...ids]).toEqual([
          ...new Set(rows.filter((r) => !r[2]).map(([p, n]) => p + n + (p === 'A' ? '-1' : ''))),
        ]);
        const lines = Array.from({ length: 240 }, (_, i) => ({
          id: 'E:' + (i + 1),
          who: i % 10 ? 'worker' : 'user',
          text: 'x'.repeat(200),
          worker: !!(i % 10),
        }));
        const result = recapMaterials(
          1,
          240,
          null,
          [...ids].map((id) => ({ id, text: 'long '.repeat(50), open: false })),
          lines,
        );
        expect(result.length).toBeLessThanOrEqual(12000);
        for (const id of ids) expect(result).toContain(id + ' ');
        for (const l of lines.filter((l) => !l.worker)) expect(result).toContain(l.id + ' user');
      },
    ),
    { seed: 559, numRuns: 20 },
  );
});

it('uses the last successful start, only once even after failure and replacement', async () => {
  const w = await scripted();
  const id = w.create();
  w.say(id, 'agy');
  await w.settle();
  const get = 'get_recap_materials',
    write = 'write_recap';
  expect(w.call(w.router.sent[0]!, get, {}).ok).toBe(false);
  w.router.play({ end: { replied: 'answer' } });
  await w.settle();
  w.say(id, '/recap');
  w.say(id, '/recap again');
  await w.settle();
  const sent = w.router.sent.at(-1)!;
  expect(sent.via).toBe('deliver');
  const call = (tool: string, args = {}) => w.call(sent, tool, args);
  const card = { headline: 'news', outcome: { text: 'yes', refs: ['E:1'] } };
  expect(call(write, card).ok).toBe(false);
  for (const args of [
    {},
    { since_entry: 'E:1' },
    { since_message: 'agy' },
    { since_time: '2000-01-01T08:00+08:00' },
    { since_time: '2000-01-01T00:00Z' },
    {},
  ])
    expect(call(get, args).ok).toBe(true);
  for (const args of [
    { since_entry: 'E:999' },
    { since_time: '2999-01-01T00:00Z' },
    { since_message: '/recap' },
    { since_entry: 'E:1', since_message: 'agy' },
  ])
    expect(call(get, args).ok).toBe(false);
  expect(call(write, { headline: 'x' }).ok).toBe(false);
  expect(call(write, { ...card, outcome: { text: 'x', refs: ['T99'] } }).ok).toBe(false);
  expect(call(write, card).ok).toBe(true);
  expect(w.thread(id).at(-1)!.content).toMatchObject({ recap: { from: 1, until: 4 }, args: card });
  expect(call(write, card).ok).toBe(false);
  const marker = 'The user asks for a recap';
  expect(w.batches(id).at(-1)!.text).toContain(marker);
  expect(JSON.stringify([w.thread(id), call('read', { id: 'E:4' })])).not.toContain(marker);
  w.router.play({ end: { failed: 'session_lost' } });
  await w.settle();
  await w.tick(1000);
  const retry = w.router.sent.at(-1)!;
  expect(retry.n).toBe(2);
  expect(w.call(retry, write, card).ok).toBe(false);
  w.router.play({ end: { replied: 'finished' } });
  await w.settle();
  expect(w.coordinator(id).settledReply?.preview).toBe('answer');
  w.router.unusable.add(retry.sessionId);
  w.say(id, 'next');
  await w.settle();
  expect(w.attempts(id).at(-1)!.text).not.toContain(marker);
});
