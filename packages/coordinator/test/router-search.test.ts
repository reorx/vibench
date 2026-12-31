import { configureAdvisor } from './support/advisor.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { windows } from '../src/composer/search.ts';
import { insertEntry, type NewEntry } from '../src/store.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { directWorld, NAME } from './support/direct.ts';
import { neighbour } from './support/leak.ts';
import { fc, runs } from './support/property.ts';
import { type Scripted, scripted, seam } from './support/world.ts';

// Looking back in a Thread (kb/plans/2026-12-22-message-search/router-search-tool.md): what the Router's and an
// advisor's `search`, `list` around an entry and the reads of another Coordinator return. What may be found at all
// is in search.test.ts, what must not be in direct-leak.test.ts, the words in messages.test.ts.

const entry = (kind: NewEntry['kind'], content: NewEntry['content'], more: Partial<NewEntry> = {}): NewEntry => ({
  at: '2026-12-10T10:00:00.000Z',
  kind,
  from: kind.startsWith('user') ? 'user' : kind.startsWith('router') ? 'router' : 'build',
  to: null,
  expects: 'info',
  links: [],
  content,
  byBatch: null,
  byAttempt: null,
  sessionId: null,
  turn: null,
  source: null,
  ...more,
});
const said = (text: string, more: Partial<NewEntry> = {}) => entry('user.message', { text }, more);
/** Hidden from the Router, and what every test's end takes for so (support/hidden.ts). */
const cancelled = (text: string) =>
  said(text, { held: 'dropped', heldDetail: { kind: 'cancelled', at: '2026-12-10T10:00:01.000Z' } });

/** A Coordinator whose Router has a session, its first words entry 1; then the entries given. */
async function router(w: Scripted, entries: NewEntry[], title?: string) {
  const id = w.create();
  w.say(id, 'Begin.');
  await w.settle();
  const caller = w.router.unplayed().at(-1)!;
  if (title) w.client.prepare('UPDATE crd_coordinators SET title = ? WHERE id = ?').run(title, id);
  for (const each of entries) insertEntry(w.db, id, each);
  const call = (tool: string, args: unknown) => w.coordinators.callToolAsync(caller, tool, args);
  const text = async (tool: string, args: unknown) => {
    const result = await call(tool, args);
    if (!result.ok) throw new Error(result.reason);
    return result.text;
  };
  return { id, call, text };
}

/** The entries of a result: the number of each line and whether it is marked, and the breaks between stretches. */
const rows = (text: string) =>
  text.split('\n').flatMap((line) => {
    if (line === '--') return ['--'];
    const [, mark, seq] = /^(> )?(\d+) /.exec(line) ?? [];
    return seq ? [(mark ?? '') + seq] : [];
  });
const refusal = (result: { ok: boolean; reason?: string }) => (result.ok ? '' : result.reason);

describe('search', () => {
  it('gives the latest hits in the order of the Thread, each with who, when and the words around', async () => {
    const w = await scripted();
    const { text } = await router(w, [
      said('字'.repeat(60) + '文档站' + '字'.repeat(200)),
      entry('worker.turn_end', { reply: '写完了。\n文档站上线' }, { from: 'docs' }),
      entry('router.call', { tool: 'create_task', args: { title: '文档站', content: 'a' } }, { links: ['T40'] }),
      entry('worker.call', { tool: 'create_task', args: { title: '再改文档站' } }, { links: ['build', 'T41'] }),
      entry('router.turn_end', { reply: 'nothing about it' }),
    ]);
    const found = await text('search', { query: '文档站' });
    expect(found).toContain('Found 4 entries with "文档站": 1 USER, 1 ROUTER, 1 @build, 1 @docs.');
    expect(rows(found)).toEqual(['2', '3', '4', '5']);
    expect(found).toMatch(/^2 \d\d-\d\d \d\d:\d\d USER: … 字+文档站字+ …$/m);
    expect(found).toMatch(/^3 .* @docs: 写完了。 文档站上线$/m);
    expect(found).toMatch(/^4 .* create_task\(文档站 a\) → T40$/m);
    expect(found).toMatch(/^5 .* @build create_task\(再改文档站\) → T41$/m);
    const line = found.split('\n').find((each) => each.startsWith('2 '))!;
    expect(Array.from(line).length).toBeLessThan(160);
    expect(rows(await text('search', { query: '文档站', limit: 2 }))).toEqual(['4', '5']);
    expect(rows(await text('search', { query: '文档站', limit: 2, before: 'E:4' }))).toEqual(['2', '3']);
    expect(rows(await text('search', { query: '文档站', from: '@docs' }))).toEqual(['3']);
    expect(rows(await text('search', { query: '文档站', from: 'USER' }))).toEqual(['2']);
    expect(await text('search', { query: '没有这个' })).toContain('No entries match "没有这个"');
  });

  it('does not find its own calls, nor the words of the one being made', async () => {
    const w = await scripted();
    const { text } = await router(w, [said('the glossary')]);
    for (let n = 0; n < 3; n++) expect(rows(await text('search', { query: 'glossary' }))).toEqual(['2']);
    // They are in the Thread like every call.
    expect(await text('list', { what: 'entries' })).toContain('search({"query":"glossary"}) → E:2');
  });

  it('shows what is around each hit once, with a mark on the hits and a break between stretches', async () => {
    const w = await scripted();
    const at = new Set([4, 5, 9, 14]);
    const { text } = await router(
      w,
      Array.from({ length: 14 }, (_, n) => said(at.has(n + 2) ? 'the hit' : 'word ' + (n + 2))),
    );
    expect(rows(await text('search', { query: 'hit', context: 1 }))).toEqual([
      '3',
      '> 4',
      '> 5',
      '6',
      '--',
      '8',
      '> 9',
      '10',
      '--',
      '13',
      '> 14',
      '15',
    ]);
    // Touching stretches are one; the search before is an entry after the last.
    expect(rows(await text('search', { query: 'hit', context: 2 }))).toEqual([
      '2',
      '3',
      '> 4',
      '> 5',
      '6',
      '7',
      '8',
      '> 9',
      '10',
      '11',
      '12',
      '13',
      '> 14',
      '15',
      '16',
    ]);
  });

  it('refuses arguments that do not go together, or say nothing', async () => {
    const w = await scripted();
    const { call } = await router(w, []);
    for (const [args, reason] of [
      [{ query: ' \u3000' }, 'query'],
      [{ query: 'a b c d e f g h i' }, 'query'],
      [{ query: 'a', since: '18 December' }, 'since'],
      [{ query: 'a', until: '2026-02-30' }, 'until'],
      [{ query: 'a', context: 6 }, 'context'],
      [{ query: 'a', limit: 31 }, 'limit'],
      [{ query: 'a', before: '12' }, 'before'],
      [{ query: 'a', project: true, coordinator: 'crd_1' }, 'project'],
      [{ query: 'a', project: true, context: 1 }, 'project'],
      [{ query: 'a', project: true, before: 'E:3' }, 'project'],
    ] as const)
      expect(refusal(await call('search', args)), JSON.stringify(args)).toContain(reason);
  });

  it('for any Thread: in order, once each, every hit marked, nothing far from one, never too long, none lost by paging', async () => {
    const w = await scripted();
    // Mostly entries without the word, so that something is left out between the hits.
    const kind = fc.oneof(
      { weight: 5, arbitrary: fc.constantFrom('other', 'call') },
      {
        weight: 2,
        arbitrary: fc.constantFrom('hit', 'hidden', 'worker.call', 'worker.call hit', 'long hit', 'system'),
      },
    );
    const made: Record<string, () => NewEntry> = {
      hit: () => said('a hit'),
      'long hit': () => said('字'.repeat(150) + 'hit' + '字'.repeat(150)),
      other: () => said('字'.repeat(170)),
      hidden: () => cancelled('a hit'),
      call: () => entry('router.call', { tool: 'archive_worker', args: { name: 'hit' } }),
      'worker.call': () => entry('worker.call', { tool: 'create_task', args: { title: 'other' } }),
      'worker.call hit': () => entry('worker.call', { tool: 'create_task', args: { title: 'a hit' } }),
      system: () => entry('system.event', { event: 'note', text: 'a hit' }),
    };
    let [stretches, pagesInAll] = [0, 0];
    await fc.assert(
      fc.asyncProperty(
        fc.array(kind, { maxLength: 90, size: 'max' }),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 1, max: 30 }),
        async (kinds, context, limit) => {
          const { id, text } = await router(
            w,
            kinds.map((each) => made[each]!()),
          );
          const hits = kinds.flatMap((each, n) => (each.endsWith('hit') ? [n + 2] : []));
          const listed = [1, ...kinds.flatMap((each, n) => (/^(hidden|worker\.call.*)$/.test(each) ? [] : [n + 2]))];
          const seen: number[] = [];
          for (let before: string | undefined, more = hits.length > 0; more; ) {
            // The searches made so far are entries too, after all the others.
            const last = w.thread(id).at(-1)!.seq;
            const calls = Array.from({ length: last - kinds.length - 1 }, (_, n) => kinds.length + 2 + n);
            const page = await text('search', { query: 'hit', context, limit, ...(before ? { before } : {}) });
            const lines = rows(page).filter((row) => row !== '--');
            const seqs = lines.map((row) => Number(row.replace('> ', '')));
            const marked = lines.flatMap((row) =>
              row.startsWith('> ') || !context ? [Number(row.replace('> ', ''))] : [],
            );
            expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
            expect(page.split('\n').length).toBeLessThanOrEqual(60);
            expect(marked.length).toBeGreaterThan(0);
            expect(marked.length).toBeLessThanOrEqual(limit);
            for (const seq of seqs) {
              const order = [...new Set([...listed, ...calls, ...marked])].sort((a, b) => a - b);
              const place = order.indexOf(seq);
              expect(place).toBeGreaterThanOrEqual(0);
              expect(marked.some((hit) => Math.abs(order.indexOf(hit) - place) <= context)).toBe(true);
            }
            stretches += rows(page).filter((row) => row === '--').length;
            pagesInAll++;
            seen.unshift(...marked);
            expect(seen.length).toBeLessThanOrEqual(hits.length);
            before = /search with before "(E:\d+)"/.exec(page)?.[1];
            more = before !== undefined;
          }
          expect(seen).toEqual(hits);
          w.coordinators.end(id);
        },
      ),
      { numRuns: runs(100) },
    );
    expect(stretches).toBeGreaterThan(40);
    expect(pagesInAll).toBeGreaterThan(80);
  });

  it('puts together the stretches that overlap or touch, and only those', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 60 }), { maxLength: 40 }),
        fc.uniqueArray(fc.integer({ min: 1, max: 60 }), { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 0, max: 5 }),
        (listed, hits, context) => {
          const order = [...new Set([...listed, ...hits])].sort((a, b) => a - b);
          const near = order.filter((_, n) => hits.some((hit) => Math.abs(order.indexOf(hit) - n) <= context));
          const found = windows(listed, hits, context);
          expect(found.flat()).toEqual(near);
          for (const [n, stretch] of found.entries()) {
            const from = order.indexOf(stretch[0]!);
            expect(stretch).toEqual(order.slice(from, from + stretch.length));
            // With something left out between it and the one before.
            if (n) expect(from).toBeGreaterThan(order.indexOf(found[n - 1]!.at(-1)!) + 1);
          }
        },
      ),
    );
  });
});

describe('search in the project', () => {
  it('tells how many each Coordinator has, this one first, with the latest three; then one of them alone', async () => {
    const w = await scripted();
    const old = await router(
      w,
      [1, 2, 3, 4].map((n) => said('docs site ' + n)),
      '发布 1.0',
    );
    w.client
      .prepare("UPDATE crd_coordinators SET status = 'ended', ended_at = '2026-12-15T04:00:00.000Z' WHERE id = ?")
      .run(old.id);
    const none = await router(w, [said('other things')], 'Nothing here');
    const open = await router(w, [said('docs site', { at: '2026-12-20T04:00:00.000Z' })]);
    const mine = await router(w, [said('the docs site')], 'Mine');
    const text = await mine.text('search', { query: 'docs site', project: true });
    expect(text).toContain('"docs site" in this project: 6 entries in 3 Coordinators.');
    const places = ['This Coordinator: 1', `${open.id} (untitled) (open): 1`, `${old.id} "发布 1.0" (ended 12-15): 4`];
    expect(places.map((place) => text.indexOf(place))).toEqual(
      places.map((place) => text.indexOf(place)).toSorted((a, b) => a - b),
    );
    for (const place of places) expect(text).toContain(place);
    expect(text).not.toContain(none.id);
    expect(rows(text)).toEqual(['2', '2', '3', '4', '5']);
    // The calls of this Coordinator keep the numbers of its own entries only.
    expect(w.thread(mine.id).at(-1)!.links).toEqual(['E:2']);

    const alone = await mine.text('search', { query: 'docs site', coordinator: old.id, limit: 1, context: 1 });
    expect(rows(alone)).toEqual(['4', '> 5']);
    expect(alone).toContain(old.id);
    expect(alone).toContain(`search with before "E:5", coordinator "${old.id}"`);
    expect(w.thread(mine.id).at(-1)!.links).toEqual([]);
    expect(rows(await mine.text('list', { what: 'entries', around: 'E:3', limit: 3, coordinator: old.id }))).toEqual([
      '2',
      '> 3',
      '4',
    ]);
    expect(await mine.text('read', { id: 'E:5', coordinator: old.id })).toContain('docs site 4');
    expect(w.thread(mine.id).at(-1)!.links).toEqual([]);
    // Nothing was written there.
    expect(w.thread(old.id)).toHaveLength(5);
    expect(refusal(await mine.call('search', { query: 'a', coordinator: 'crd_none' }))).toContain('crd_none');
  });

  it('stays within a page however many Coordinators have the words, and says how many are left', async () => {
    const w = await scripted();
    for (let n = 0; n < 45; n++) await router(w, [said('a hit'), said('a hit'), said('a hit')], 'Work ' + n);
    const { text } = await router(w, []);
    const found = await text('search', { query: 'hit', project: true });
    expect(found.split('\n').length).toBeLessThanOrEqual(60);
    expect(found).toContain('135 entries in 45 Coordinators');
    const named = found.match(/^crd_\d+ /gm)!.length;
    expect(named).toBeGreaterThan(15);
    expect(found).toContain(`${45 - named} more Coordinators`);
  });
});

describe('list around an entry', () => {
  it('gives those before and after it, more of one side where the other ends', async () => {
    const w = await scripted();
    const { text, call } = await router(w, [
      ...Array.from({ length: 9 }, (_, n) => said('word ' + (n + 2))),
      cancelled('hidden'),
      said('word 12'),
    ]);
    const around = async (ref: string, limit?: number) =>
      rows(await text('list', { what: 'entries', around: ref, ...(limit ? { limit } : {}) }));
    // The last entry before any call: all the others come from before it.
    expect(await around('E:12', 5)).toEqual(['7', '8', '9', '10', '> 12']);
    expect(await around('E:5', 5)).toEqual(['3', '4', '> 5', '6', '7']);
    expect(await around('E:5', 4)).toEqual(['4', '> 5', '6', '7']);
    expect(await around('E:1', 5)).toEqual(['> 1', '2', '3', '4', '5']);
    expect(await around('E:9', 1)).toEqual(['> 9']);
    // The calls made so far are entries too.
    expect(await around('E:12', 3)).toEqual(['10', '> 12', '13']);
    const page = await text('list', { what: 'entries', around: 'E:5', limit: 3 });
    expect(page).toContain('list with before "E:4"');
    expect(page).toContain('list with around "E:6"');
    expect(await text('list', { what: 'entries', around: 'E:1', limit: 2 })).not.toContain('before');
    for (const ref of ['E:11', 'E:9999'])
      expect(refusal(await call('list', { what: 'entries', around: ref }))).toBe(
        refusal(await call('list', { what: 'entries', around: 'E:8888' }))!.replace('E:8888', ref),
      );
    for (const args of [
      { what: 'entries', around: 'E:2', before: 'E:4' },
      { what: 'tasks', around: 'E:2' },
      { what: 'tasks', coordinator: 'crd_1' },
    ])
      expect(refusal(await call('list', args)), JSON.stringify(args)).toContain('around');
  });

  it('lists the calls of Workers only when one is asked for, and reads it', async () => {
    const w = await scripted();
    const { text } = await router(w, [
      said('go'),
      entry('worker.call', { tool: 'create_task', args: { title: 'Docs' } }, { links: ['build', 'T1'] }),
      said('and then'),
    ]);
    expect(rows(await text('list', { what: 'entries' }))).toEqual(['1', '2', '4']);
    expect(rows(await text('list', { what: 'entries', around: 'E:3', limit: 3 }))).toEqual(['2', '> 3', '4']);
    expect(rows(await text('list', { what: 'entries', around: 'E:2', limit: 3 }))).toEqual(['1', '> 2', '4']);
    expect(await text('read', { id: 'E:3' })).toContain('Docs');
  });
});

it('reads of another Coordinator its entries and records, and nothing else', async () => {
  const t = await directWorld({ task: true });
  const { w, id } = t;
  const other = await neighbour(t);
  expect(w.call(id, 'record_decision', { chose: 'SQLite', why: 'one file' }).ok).toBe(true);
  expect(w.call(id, 'open_flag', { title: 'Licence', impact: 'waits', blocking: false }).ok).toBe(true);
  const read = (ref: string) => w.call(other, 'read', { id: ref, coordinator: id });
  for (const [ref, text] of [
    ['T1', 'Translate the README.'],
    ['D1', 'SQLite'],
    ['F1', 'Licence'],
    ['E:1', 'Start'],
  ] as const) {
    expect(read(ref)).toMatchObject({ ok: true, text: expect.stringContaining(text) });
    expect(read(ref)).toMatchObject({ ok: true, text: expect.stringContaining(id) });
  }
  // Its Workers, reminders and saved cards are of a Coordinator at work.
  expect(w.call(id, 'set_reminder', { after_minutes: 5, text: 'later' }).ok).toBe(true);
  for (const ref of [NAME, 'R1', '/recap', '/overview', 'T9', 'E:9999'])
    expect(refusal(read(ref)), ref).toBe(
      refusal(w.call(other, 'read', { id: ref === NAME ? 'x' : ref }))!.replace(/x(?=\.)/, ref),
    );
});

it('is for the Router and the advisors, not for the other Workers', async () => {
  const w = await seam();
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, 'go');
  await w.settle();
  await w.started(id);
  const tools = (sessionId: string) =>
    Object.fromEntries(
      w.coordinators.toolsFor({ coordinatorId: id, sessionId }).map((tool) => [tool.name, JSON.stringify(tool)]),
    );
  const session = (name: string) => {
    expect(w.call(id, 'open_worker', { name, role: name, message: 'go' }).ok).toBe(true);
    return currentSession(w.db, id, name)!.sessionId;
  };
  for (const of of [tools(w.current(id)), tools(session('advisor'))]) {
    expect(of).toHaveProperty('search');
    expect(of.list).toContain('around');
    expect(of.list).toContain('entries');
    expect(of.read).toContain('coordinator');
  }
  const plan = tools(session('plan'));
  expect(plan).not.toHaveProperty('search');
  expect(plan.list).not.toMatch(/around|entries/);
  expect(plan.read).not.toContain('Another Coordinator');
});

it('never finds what a Worker wrote in its session on the way to its reply', async () => {
  const t = await directWorld();
  const { w, id } = t;
  const other = await neighbour(t);
  expect(w.call(id, 'message_worker', { name: NAME, message: 'Next.' }).ok).toBe(true);
  await w.settle();
  const input = t.lastInput().inputId;
  w.device.emitAll(t.session(), [
    ...claude.taken(input),
    claude.text('halfway: qzx-working'),
    claude.text('All done.'),
    claude.result({ inputs: [input], reply: 'All done.' }),
  ]);
  await w.settle();
  for (const [caller, args] of [
    [id, {}],
    [id, { project: true }],
    [other, { project: true }],
    [other, { coordinator: id }],
  ] as const) {
    expect(
      await w.coordinators.callToolAsync({ coordinatorId: caller, sessionId: w.current(caller) }, 'search', {
        query: 'qzx-working',
        ...args,
      }),
    ).toMatchObject({
      ok: true,
      text: expect.stringContaining('No entries match'),
    });
    expect(
      await w.coordinators.callToolAsync({ coordinatorId: caller, sessionId: w.current(caller) }, 'search', {
        query: 'All done.',
        ...args,
      }),
    ).toMatchObject({
      ok: true,
      text: expect.not.stringContaining('No entries match'),
    });
  }
  expect((await w.coordinators.search(id, { query: 'qzx-working', scope: 'all' }, 'router')).totals.all).toBe(0);
});
