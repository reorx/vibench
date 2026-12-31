import { configureAdvisor } from './support/advisor.ts';
import { boardGroups } from '@vibench/prompts';
import { describe, expect, it } from '@vibench/test-kit';
import { routerBrief, workerBrief, type BriefCtx } from '../src/composer/brief.ts';
import { boardStatus } from '../src/board.ts';
import { type Ctx, makeCtx, type Limits } from '../src/context.ts';
import { crdEntries, crdWorkers } from '../src/schema.ts';
import { insertDecision, insertEntry, recordWorkerInput, type NewEntry } from '../src/store.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { type Seam, type Scripted, scripted, seam } from './support/world.ts';
import { and, eq } from 'drizzle-orm';
import { fc, runs } from './support/property.ts';
import * as briefs from '../src/composer/brief.ts';

it('leaves all 30 recent slots and omission counts unchanged after four Recap entries', async () => {
  const w = await scripted(),
    id = w.create();
  w.say(id, 'start');
  await w.settle();
  w.router.play({ end: { replied: 'answer' } });
  await w.settle();
  for (let i = 0; i < 29; i++)
    entry(w, id, { kind: 'router.turn_end', from: 'router', content: { reply: 'reply ' + i + '\nsecond line' } });
  const brief = () => routerBrief(ctxOf(w), w.db, w.coordinator(id));
  const before = brief();
  w.say(id, '/recap');
  await w.settle();
  const sent = w.router.sent.at(-1)!;
  expect(w.call(sent, 'get_recap_materials', {}).ok).toBe(true);
  expect(w.call(sent, 'write_recap', { headline: 'news', outcome: { text: 'yes', refs: ['E:1'] } }).ok).toBe(true);
  w.router.play({ end: { replied: 'card ready' } });
  await w.settle();
  expect(brief()).toBe(before);
});

it('omits both kinds of worker_idle from Router history without consuming recent slots', async () => {
  const w = await scripted();
  const id = w.create();
  entry(w, id, { kind: 'user.message', from: 'user', expects: 'reply', content: { text: 'Keep this.' } });
  const brief = () => routerBrief(ctxOf(w, { briefRecentEntries: 1 }), w.db, w.coordinator(id));
  const before = brief();
  expect(before).toContain('Keep this.');
  for (const expects of ['act', null] as const) {
    entry(w, id, {
      kind: 'system.event',
      from: 'system',
      expects,
      content: {
        event: 'worker_idle',
        worker: 'builder',
        since: w.clock.now().toISOString(),
        tasks: expects === null ? ['T1'] : [],
      },
    });
  }
  expect(brief()).not.toContain('has been idle for');
  expect(brief()).toBe(before);
});

const traces = [
  'command',
  'extra',
  'attachment',
  'plain',
  'answer',
  'builtin',
  'materials',
  'write',
  'failed',
  'decision',
  'end',
] as const;
function history(names: readonly (typeof traces)[number][], batch = 1) {
  return names.map((name, seq) => {
    const input = traces.indexOf(name) < 5;
    const kind =
      name === 'answer' ? 'user.answer' : input ? 'user.message' : name === 'end' ? 'router.turn_end' : 'router.call';
    const content = {
      command: { text: ' /recap\n', recap: true },
      extra: { text: '/recap focus', recap: true },
      attachment: { text: '/recap', recap: true, attachments: ['a'] },
      plain: { text: 'third first' },
      answer: { text: 'yes' },
      builtin: { builtin: true, tool: 'Read' },
      materials: { tool: 'get_recap_materials' },
      write: { tool: 'write_recap', recap: {} },
      failed: { tool: 'write_recap' },
      decision: { tool: 'record_decision', result: 'D1' },
      end: { reply: 'finished' },
    }[name];
    return {
      kind,
      content,
      seq,
      inBatch: input ? batch : null,
      byBatch: input ? null : batch,
      rejected: name === 'failed' || name === 'materials',
    } as const;
  });
}

it('preserves mixed, failed and consequential replies and hides only command-only builtins', () => {
  const hidden = (...names: Parameters<typeof history>[0]) => [...briefs.commandTraces(history(names))].sort();
  expect(hidden('command', 'materials', 'builtin', 'write', 'end')).toEqual([0, 1, 2, 3, 4]);
  expect(hidden('command', 'failed', 'end')).toEqual([0, 1]);
  expect(hidden('command', 'write', 'decision', 'end', 'plain', 'answer')).toEqual([0, 1]);
  expect(hidden('command', 'write', 'decision', 'end')).toEqual([0, 1]);
  for (const other of ['plain', 'answer', 'extra', 'attachment'] as const)
    expect(hidden('command', other, 'builtin', 'write', 'end')).toEqual([0, 3]);
});

it('filters only command traces across interleaved batches', () => {
  fc.assert(
    fc.property(fc.array(fc.tuple(fc.constantFrom(...traces), fc.integer({ min: 1, max: 4 }))), (items) => {
      const rows = items.map(([name, batch], seq) => ({ ...history([name], batch)[0]!, seq }));
      const hidden = briefs.commandTraces(rows);
      items.forEach(([name, batch], seq) => {
        const group = items.filter(([, b]) => batch === b).map(([n]) => n);
        const pure =
          group.includes('command') && !group.some((n) => ['plain', 'extra', 'attachment', 'answer'].includes(n));
        expect(hidden.has(seq)).toBe(
          ['command', 'materials', 'write', 'failed'].includes(name) ||
            (pure &&
              (name === 'builtin' || (name === 'end' && group.includes('write') && !group.includes('decision')))),
        );
      });
    }),
    { seed: 3956, numRuns: 300 },
  );
});

// The three briefs (kb/plans/coordinator/clocks-and-recovery.md「简报」, its criterion 9): fixed data, word for
// word; what gets shorter first when over the budget, step by step; what never does; the user's words as
// written. The snapshots are recorded like the others in test/messages/ (VIBENCH_UPDATE_SNAPSHOTS=1).

const SUFFIX = 'k2x9q0';
const TAG = `brief-${SUFFIX}`;

function ctxOf(w: { host: BriefCtx['host'] }, limits: Partial<Limits> = {}): BriefCtx {
  return { host: w.host, limits: { ...makeCtx(w.host).limits, ...limits } };
}

type World = Seam | Scripted;
it('only the deputy gets all Decisions, within the brief budget', async () => {
  const w = await scripted(),
    id = w.create();
  const add = (n: number, size = 0) =>
    insertDecision(w.db, {
      coordinatorId: id,
      n,
      chose: 'Choice ' + n + '.' + 'x'.repeat(size),
      why: 'User chose it.',
      by: 'user',
      links: [],
      createdEntry: n,
      createdAt: w.clock.now().toISOString(),
    });
  for (let n = 1; n <= 25; n++) add(n);
  const ctx = ctxOf(w);
  const brief = (deputy?: true) => routerBrief(ctx, w.db, w.coordinator(id), { deputy });
  expect(brief(true)).toContain('Choice 1.');
  expect(brief(true)).toContain('User chose it.');
  expect(brief()).not.toContain('Choice 1.');
  expect(boardStatus(ctx, w.db, w.coordinator(id), false).text).not.toContain('Choice 1.');
  await expect(brief()).toMatchFileSnapshot('./messages/router-decisions.txt');
  await expect(brief(true)).toMatchFileSnapshot('./messages/deputy-decisions.txt');
  for (let n = 26; n <= 125; n++) add(n, 380);
  expect([...brief(true)].length).toBeLessThanOrEqual(ctx.limits.briefBudgetChars);
  expect(brief(true)).toContain('Choice 125.');
});
it('pairs each answer with its own question in whole and compressed Router briefs', async () => {
  const w = await scripted();
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  const questions = ['Release the app?', 'Update the relay?'].map((question) => ({
    question,
    impact: 'Release waits.',
    options: [{ name: 'now' }, { name: 'later' }],
    recommend: 'later',
  }));
  expect(w.call(w.router.sent[0]!, 'ask_user', { questions }).ok).toBe(true);
  const group = w.coordinators.question(id, 1)!.askedEntry;
  const text = '  Keep $&.\n' + '🪵'.repeat(2000);
  w.coordinators.answerGroup(id, group, [{ n: 1, option: 'now', text }], 'alice', '  Thanks.\n');
  const brief = (briefBudgetChars: number) => routerBrief(ctxOf(w, { briefBudgetChars }), w.db, w.coordinator(id));
  const whole = brief(40_000);
  expect(whole).toContain('Q1 · Release the app?\n  Option: now\n    Keep $&.');
  expect(whole).toContain('chars omitted …]');
  expect(whole).toContain('Q2 · Update the relay?\n  (No answer provided)\n  \n  Group note:\n    Thanks.\n  ');
  expect(brief(1200)).toContain(
    'Q1 · Release the app? · now · Keep $&. · Q2 · Update the relay? · (No answer provided) · Thanks.',
  );
});

/** Writes an entry a minute after the last, with the defaults of a record nobody answers. */
function entry(w: World, id: string, e: Partial<NewEntry> & Pick<NewEntry, 'kind' | 'from' | 'content'>): number {
  w.clock.advance(60_000);
  return insertEntry(w.db, id, {
    at: w.clock.now().toISOString(),
    to: null,
    expects: null,
    links: [],
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
    ...e,
  });
}

/** Built-in tool calls of the Router's session (in-project), one after another, as S7 will record them. */
function builtins(w: World, id: string, calls: [string, Record<string, string>][], sessionId: string | null = null) {
  return calls.map(([tool, args], n) =>
    entry(w, id, {
      kind: 'router.call',
      from: 'router',
      content: { tool, builtin: true, args, at: w.clock.now().toISOString(), item: 40 + n },
      sessionId,
      turn: 1,
    }),
  );
}

/** A message the Router sent a Worker, the input it became in the Worker's current session. */
function message(w: World, id: string, name: string, text: string, sessionId: string, n: number): number {
  const seq = entry(w, id, {
    kind: 'router.call',
    from: 'router',
    links: [name],
    content: { tool: 'message_worker', args: { name, message: text }, result: `Sent to ${name}.` },
  });
  recordWorkerInput(w.db, id, seq, sessionId, `in_${n}`);
  return seq;
}

function reply(w: World, id: string, name: string, text: string, sessionId: string, role: string | null = null) {
  return entry(w, id, {
    kind: 'worker.turn_end',
    from: name,
    expects: 'info',
    content: { reply: text, role, outcome: 'completed', sessionNumber: 1, turn: 1 },
    sessionId,
    turn: 1,
  });
}

async function story() {
  const w = await seam();
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, '  Build the shop: {{title}} and $& stay as written.\n\nPayments first.  ');
  await w.settle();
  await w.started(id);
  const call = (tool: string, args: unknown, session?: string) =>
    expect(w.call(id, tool, args, session)).toMatchObject({ ok: true });
  call('write_status', {
    goal: 'A shop that takes card payments.',
    summary: 'Planning the payment flow.',
    next: 'Build the cart.',
    title: 'Shop',
  });
  call('record_decision', { chose: 'Stripe for payments.', why: 'The user already has an account.', links: ['E:1'] });
  call('create_task', { title: 'Cart page', content: 'Build the cart page with quantities.' });
  call('create_task', { title: 'Checkout', content: 'Stripe Checkout, with success and cancel pages.' });
  call('create_task', { title: 'Search', content: 'Search the catalogue by name.' });
  call('open_worker', { name: 'guide', role: 'advisor', message: 'Plan the payment flow and the Tasks it needs.' });
  call('open_worker', { name: 'coder', task: 'T1', message: 'Build the cart page.' });
  const guide = currentSession(w.db, id, 'guide')!.sessionId;
  const coder = currentSession(w.db, id, 'coder')!.sessionId;
  await w.started(id, { sessionId: guide });
  await w.started(id, { sessionId: coder });
  builtins(
    w,
    id,
    [
      ['Read', { path: '/work/app/src/cart.ts' }],
      ['Grep', { pattern: 'checkout', path: '/work/app/src' }],
      ['Read', { path: '/work/app/src/pay.ts' }],
    ],
    w.current(id),
  );
  await w.turn(id, { reply: 'Opened guide to plan payments and coder for the cart.' });
  call('add_task_note', { task: 'T1', note: 'Quantities done; totals next.' }, coder);
  await w.turn(id, { sessionId: coder, reply: 'Cart page built. Tests pass.' });
  await w.turn(id, {
    sessionId: guide,
    reply: 'Plan: Stripe Checkout in a redirect.\n\nSteps: create the session, a success page, a webhook.',
  });
  await w.settle();
  const remove = w.call(id, 'message_worker', { name: 'coder', message: 'Add a remove button to each line.' });
  expect(remove).toMatchObject({ ok: true });
  call('drop_task', { id: 'T3', reason: 'Not needed for the first release.' });
  call('open_flag', { title: 'Card data must not touch our server.', impact: 'PCI scope.', blocking: false });
  call('record_decision', { chose: 'Ship without search.', why: 'The user wants payments first.' });
  call('message_worker', { name: 'coder', task: 'T2', message: 'Now build checkout as guide planned.' });
  await w.turn(id, { reply: 'Coder moves to checkout; search is dropped.' });
  w.say(id, 'Add Apple Pay too.');
  await w.settle();
  const calls = (tool: string) =>
    w
      .thread(id)
      .filter((e) => e.kind === 'router.call' && e.content.tool === tool)
      .map((e) => e.seq);
  return { w, id, guide, coder, calls };
}

const lastUserMessage = (w: World, id: string) =>
  w
    .thread(id)
    .filter((e) => e.kind === 'user.message')
    .at(-1)!.seq;

const headings = (text: string) => Array.from(text.matchAll(/^## (.+)$/gm), (match) => match[1]);

describe('the three briefs, word for word', () => {
  it("the Router's: the Status without the entries, the Thread before the batch, built-in calls on one line", async () => {
    const { w, id } = await story();
    const brief = routerBrief(ctxOf(w), w.db, w.coordinator(id), { before: lastUserMessage(w, id) });
    await expect(brief).toMatchFileSnapshot('./messages/brief-router.txt');
    expect(headings(brief)).toEqual([
      'Preference',
      'Status of this Coordinator',
      'Recent Decisions',
      ...boardGroups,
      'The Thread before this, oldest first',
    ]);
    expect(brief).toContain('1 USER:\n    Build the shop: {{title}} and $& stay as written.\n  \n  Payments first.  ');
    expect(brief).not.toContain('Add Apple Pay too.');
    expect(brief).toMatch(/^\d+–\d+ Read ×2, Grep$/m);
  });

  it("an advisor's: its first message, the Status, open Flags and Tasks, Decisions, closed Tasks, its replies", async () => {
    const { w, id } = await story();
    const brief = workerBrief(ctxOf(w), w.db, id, 'guide', { suffix: SUFFIX });
    await expect(brief).toMatchFileSnapshot('./messages/brief-advisor.txt');
    expect(brief.startsWith('Name: guide\n\nRole: advisor')).toBe(true);
    expect(headings(brief)).toEqual([
      'Messages sent to you, oldest first',
      'Status of this Coordinator',
      'Recent Decisions',
      ...boardGroups,
      'Open Flags',
      'Open Tasks',
      'Decisions',
      'Done and dropped Tasks',
      'Your replies in earlier sessions, oldest first',
    ]);
  });

  it("a Worker's: its Tasks, the messages sent to it (one not delivered, the one being sent left out), its last reply", async () => {
    const { w, id, calls } = await story();
    const [remove, checkout] = calls('message_worker');
    const brief = workerBrief(ctxOf(w), w.db, id, 'coder', {
      suffix: SUFFIX,
      exclude: new Set([checkout!]),
      undelivered: new Set([remove!]),
    });
    await expect(brief).toMatchFileSnapshot('./messages/brief-worker.txt');
    expect(headings(brief)).toEqual(['Your assigned Tasks', 'Messages sent to you, oldest first', 'Your last reply']);
    expect(brief).not.toContain('Now build checkout');
    expect(brief).toContain('delivered="no"');
  });
});

/** Each id's form in a brief: whole between the tags, on a line of its own, or not there. */
function formOf(brief: string, id: string): 'whole' | 'line' | 'gone' {
  if (id.startsWith('E:') && brief.includes('The Thread before this')) {
    const line = brief
      .split('\n')
      .find(
        (s) =>
          (s.startsWith(id.slice(2) + ' ') && !/^\d+ entr(?:y|ies) omitted\./.test(s)) ||
          s.startsWith(id.slice(2) + '–'),
      );
    return !line ? 'gone' : line.endsWith(' …') || line.startsWith(id.slice(2) + '–') ? 'line' : 'whole';
  }
  if (brief.includes(`<${TAG} id="${id}"`)) return 'whole';
  if (new RegExp(`^${id}[ –]`, 'm').test(brief)) return 'line';
  return 'gone';
}

const length = (text: string) => Array.from(text).length;

/** The text of a brief's section, from its title to the next one's. */
function part(brief: string, title: string, next: string): string {
  const start = brief.indexOf(`\n\n${title}`);
  expect(start).toBeGreaterThan(-1);
  return brief.slice(start + 2, brief.indexOf(`\n\n${next}`, start + 2));
}

/** The brief at budgets from the one that needs no shortening down to almost nothing, a few hundred steps. */
function sweep(make: (budget: number) => string): { budget: number; brief: string }[] {
  const whole = make(Number.MAX_SAFE_INTEGER);
  const top = length(whole);
  const out = [{ budget: Number.MAX_SAFE_INTEGER, brief: whole }];
  const step = Math.max(1, Math.floor(top / 300));
  for (let budget = top; budget > 0; budget -= step) out.push({ budget, brief: make(budget) });
  return out;
}

/** For a list in order: the members in a form are a prefix of it (shortened from the earliest). */
function prefix(forms: string[], form: string): boolean {
  const first = forms.indexOf(form) === -1 ? forms.length : forms.lastIndexOf(form) + 1;
  return forms.slice(0, first).every((f) => f === form) || forms.every((f) => f !== form);
}
const ranks = { whole: 0, line: 1, gone: 2 } as const;

describe("the Router's brief over the budget", () => {
  async function history() {
    const w = await scripted();
    const id = w.create();
    // The Thread label alone cannot grant or remove full context, even after archival.
    w.db
      .insert(crdWorkers)
      .values({
        coordinatorId: id,
        name: 'guide',
        role: 'consultant',
        fullContext: true,
        cwd: '/work/app',
        agent: 'claude',
        canWriteTasks: false,
        status: 'archived',
        createdAt: w.clock.now().toISOString(),
        archivedAt: w.clock.now().toISOString(),
      })
      .run();
    const ids = {
      first: entry(w, id, {
        kind: 'user.message',
        from: 'user',
        expects: 'reply',
        content: { text: '  The first words.  ' + 'f'.repeat(110) },
      }),
      tool: entry(w, id, {
        kind: 'router.call',
        from: 'router',
        content: { tool: 'write_status', args: { goal: 't'.repeat(100) }, result: 'x'.repeat(200) },
      }),
      turn1: entry(w, id, {
        kind: 'router.turn_end',
        from: 'router',
        content: { reply: `Planning. ${'x'.repeat(300)}` },
      }),
      act: entry(w, id, {
        kind: 'system.event',
        from: 'system',
        expects: 'act',
        content: { text: `Look at this. ${'y'.repeat(300)}` },
      }),
      advisor: reply(w, id, 'guide', `The advisor's plan. ${'z'.repeat(300)}`, 'as_g', 'consultant'),
      worker: reply(w, id, 'coder', `Coder did it. ${'w'.repeat(300)}`, 'as_c', 'advisor'),
      userOnly: entry(w, id, {
        kind: 'system.event',
        from: 'system',
        content: { event: 'router_stopped', reason: { code: 'turn_error' } },
      }),
      call: entry(w, id, { kind: 'worker.call', from: 'coder', content: { tool: 'create_task', args: {} } }),
      dropped: entry(w, id, {
        kind: 'user.message',
        from: 'user',
        expects: 'reply',
        held: 'dropped',
        content: { text: 'never sent' },
      }),
      answer: entry(w, id, {
        kind: 'user.message',
        from: 'user',
        expects: 'reply',
        content: { text: `Second words. ${'u'.repeat(300)}` },
      }),
      turn2: entry(w, id, {
        kind: 'router.turn_end',
        from: 'router',
        content: { reply: `Assigned. ${'v'.repeat(300)}` },
      }),
      recent1: entry(w, id, {
        kind: 'router.turn_end',
        from: 'router',
        content: { reply: `Recent one. ${'r'.repeat(300)}` },
      }),
      builtin: builtins(w, id, [
        ['Read', { path: '/a' }],
        ['Bash', { command: 'ls' }],
      ])[0]!,
      user: entry(w, id, {
        kind: 'user.message',
        from: 'user',
        expects: 'reply',
        content: { text: 'Latest. ' + '🪵'.repeat(300) },
      }),
      recent2: reply(w, id, 'coder', `Recent two. ${'s'.repeat(300)}`, 'as_c'),
      recent3: entry(w, id, {
        kind: 'router.turn_end',
        from: 'router',
        content: { reply: `Recent three. ${'t'.repeat(300)}` },
      }),
    };
    const make = (budget: number) =>
      routerBrief(ctxOf(w, { briefRecentEntries: 4, briefBudgetChars: budget }), w.db, w.coordinator(id));
    return { w, id, ids, make };
  }

  it('只读最近一段与读完再裁剪相同，包括开头的省略提示位置', async () => {
    const w = await scripted();
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom('user', 'reply', 'call', 'read', 'builtin'), { minLength: 70, maxLength: 100 }),
        fc.integer({ min: 600, max: 4500 }),
        fc.boolean(),
        async (kinds, budget, deputy) => {
          const id = w.create();
          for (const [n, kind] of kinds.entries()) {
            const text = String(n) + '例'.repeat(110);
            if (kind === 'user')
              entry(w, id, { kind: 'user.message', from: 'user', expects: 'reply', content: { text } });
            else if (kind === 'reply')
              entry(w, id, { kind: 'router.turn_end', from: 'router', content: { reply: text } });
            else if (kind === 'builtin') builtins(w, id, [['Read', { path: '/file' }]]);
            else
              entry(w, id, {
                kind: 'router.call',
                from: 'router',
                content: { tool: kind === 'read' ? 'read' : 'write_status', args: { goal: text } },
              });
          }
          const make = (size: number) =>
            routerBrief(
              ctxOf(w, { briefBudgetChars: budget, briefRecentEntries: 3 }),
              w.db,
              w.coordinator(id),
              { before: kinds.length, deputy: deputy ? true : undefined },
              size,
            );
          expect(make(12)).toBe(make(Number.MAX_SAFE_INTEGER));
        },
      ),
      { numRuns: runs(16) },
    );
  });

  it('without pressure: recent entries and the kept kinds whole, the rest one line, the user-only ones left out', async () => {
    const { ids, make } = await history();
    const brief = make(Number.MAX_SAFE_INTEGER);
    const form = (seq: number) => formOf(brief, `E:${seq}`);
    expect([ids.first, ids.advisor, ids.answer, ids.user, ids.recent1, ids.recent2, ids.recent3].map(form)).toEqual(
      Array(7).fill('whole'),
    );
    expect([ids.turn1, ids.act, ids.worker, ids.turn2, ids.builtin].map(form)).toEqual(Array(5).fill('line'));
    expect([ids.userOnly, ids.call, ids.dropped].map(form)).toEqual(['gone', 'gone', 'gone']);
    expect(brief).toContain(`${ids.builtin}–${ids.builtin + 1} Read, Bash`);
    expect(brief).toContain('USER:   The first words.  ');
  });

  it('preserves Status and counts every omitted entry, including grouped tools, at every budget', async () => {
    const { ids, make } = await history();
    const order = Object.values(ids).filter((seq) => ![ids.userOnly, ids.call, ids.dropped].includes(seq));
    const whole = make(Number.MAX_SAFE_INTEGER);
    const head = whole.slice(0, whole.indexOf('The Thread before this'));
    expect(head).toContain('Status of this Coordinator');
    expect(head).not.toContain('Recent entries of the Thread');
    let previous = order.map(() => 0);
    for (const { budget, brief } of sweep(make)) {
      expect(brief.startsWith(head)).toBe(true);
      const all = order.map((seq) => formOf(brief, `E:${seq}`));
      if (length(brief) > budget) expect(all.every((f) => f === 'gone')).toBe(true);
      const dropped = all.filter((f) => f === 'gone').length + Number(all[order.indexOf(ids.builtin)] === 'gone');
      // The unlisted event and dropped message count too. Worker calls never do.
      const count = dropped ? dropped + 2 : 0;
      if (count)
        expect(brief).toContain(`${count} ${count === 1 ? 'entry' : 'entries'} omitted. IDs have gaps. Use list`);
      const now = all.map((f) => ranks[f]);
      now.forEach((rank, i) => expect(rank).toBeGreaterThanOrEqual(previous[i]!));
      previous = now;
    }
  });

  it('drops calls before other lines, then compresses advisor, recent context and older user words in stages', async () => {
    const { ids, make } = await history();
    const states = sweep(make).map(({ brief }) => {
      const form = (seq: number) => formOf(brief, `E:${seq}`);
      return [
        ids.tool,
        ids.builtin,
        ids.turn1,
        ids.act,
        ids.worker,
        ids.turn2,
        ids.advisor,
        ids.recent1,
        ids.recent2,
        ids.recent3,
        ids.first,
        ids.answer,
        ids.user,
      ]
        .map(form)
        .map((f) => f[0])
        .join('');
    });
    // g = gone, l = one line, w = whole. A note can cost more than the first call it replaces.
    for (const state of [
      'ggllllwwwwwww',
      'ggglllwwwwwww',
      'ggggggwwwwwww',
      'gggggglwwwwww',
      'ggggggllwwwww',
      'ggggggllwwlww',
      'ggggggllwwllw',
      'ggggggllllllw',
      'ggggggglllllw',
      'ggggggggggllw',
      'gggggggggglll',
      'gggggggggggll',
      'ggggggggggggl',
    ])
      expect([...new Set(states)]).toContain(state);
  });

  it('keeps the latest reply whole when many older user messages compete for space', async () => {
    const w = await scripted();
    const id = w.create();
    for (let i = 0; i < 40; i++) {
      entry(w, id, {
        kind: 'user.message',
        from: 'user',
        expects: 'reply',
        content: { text: `Note ${i}. ` + 'x'.repeat(1500) },
      });
    }
    for (let i = 0; i < 29; i++) reply(w, id, 'coder', 'Progress. ' + 'y'.repeat(1000), 'as_c');
    const last = reply(w, id, 'coder', 'Done. ' + 'y'.repeat(2000), 'as_c');
    const brief = routerBrief(ctxOf(w), w.db, w.coordinator(id));
    expect(formOf(brief, `E:${last}`)).toBe('whole');
    expect(formOf(brief, 'E:40')).toBe('whole');
    expect(brief).not.toContain('omitted.');
  });
});

describe("a Worker's brief over the budget", () => {
  async function workers() {
    const w = await seam();
    const id = w.create();
    configureAdvisor(w, id);
    w.say(id, 'go');
    await w.settle();
    await w.started(id);
    const call = (tool: string, args: unknown) => expect(w.call(id, tool, args)).toMatchObject({ ok: true });
    call('create_task', { title: 'Open work', content: `Open content. ${'o'.repeat(200)}` });
    call('create_task', { title: 'Done work', content: `Done content. ${'d'.repeat(200)}` });
    call('create_task', { title: 'Dropped work', content: `Dropped content. ${'p'.repeat(200)}` });
    call('open_worker', { name: 'guide', role: 'advisor', message: `Plan it all. ${'g'.repeat(200)}` });
    call('open_worker', { name: 'coder', task: 'T1', message: `Build it. ${'b'.repeat(200)}` });
    call('drop_task', { id: 'T3', reason: 'not needed' });
    call('open_flag', { title: 'A risk.', impact: 'Some impact.', blocking: false });
    for (const n of [1, 2, 3]) call('record_decision', { chose: `Choice ${n}. ${'c'.repeat(200)}`, why: 'why' });
    const guide = currentSession(w.db, id, 'guide')!.sessionId;
    const coder = currentSession(w.db, id, 'coder')!.sessionId;
    const sent = (name: string, session: string) =>
      [1, 2, 3].map((n) =>
        message(w, id, name, `Message ${n}. ${'m'.repeat(200)}`, session, n + (name === 'guide' ? 10 : 20)),
      );
    const replies = (name: string, session: string, role: string | null) =>
      [1, 2, 3, 4].map((n) => reply(w, id, name, `Reply ${n} ${'r'.repeat(200)}. More.`, session, role));
    const opened = (name: string) =>
      w
        .thread(id)
        .find(
          (e) =>
            e.kind === 'router.call' &&
            e.content.tool === 'open_worker' &&
            (e.content.args as { name: string }).name === name,
        )!.seq;
    return { w, id, guide, coder, sent, replies, opened };
  }

  it("an advisor's: closed Tasks to one line, older replies out, messages to a line then out, Decisions to a line then out", async () => {
    const { w, id, guide, sent, replies, opened } = await workers();
    const messages = sent('guide', guide);
    const answers = replies('guide', guide, 'advisor');
    // Task 2 is done by hand: the Router's tool needs a submission first.
    w.client.prepare("UPDATE crd_tasks SET status = 'done' WHERE coordinator_id = ? AND n = 2").run(id);
    const make = (budget: number) =>
      workerBrief(ctxOf(w, { briefRecentEntries: 2, briefBudgetChars: budget }), w.db, id, 'guide', { suffix: SUFFIX });
    const whole = make(Number.MAX_SAFE_INTEGER);
    const status = boardStatus(makeCtx(w.host) as Ctx, w.db, w.coordinator(id), true).text;
    const fixed = [status, `<${TAG} id="F1">`, `<${TAG} id="T1">`];
    const closedOf = (brief: string) => part(brief, '## Done and dropped Tasks', '## Your replies');
    const decisionsOf = (brief: string) => part(brief, '## Decisions', '## Done and dropped Tasks');
    const pinned = `<${TAG} id="E:${opened('guide')}"`;
    expect(answers.map((seq) => formOf(whole, `E:${seq}`))).toEqual(['line', 'line', 'whole', 'whole']);
    expect(['T2', 'T3'].map((t) => formOf(closedOf(whole), t))).toEqual(['whole', 'whole']);
    const seen = new Set<string>();
    for (const { brief } of sweep(make)) {
      for (const text of [...fixed, pinned]) expect(brief).toContain(text);
      const closed = ['T2', 'T3'].map((t) => formOf(closedOf(brief), t));
      const older = answers.slice(0, 2).map((seq) => formOf(brief, `E:${seq}`));
      const recent = answers.slice(2).map((seq) => formOf(brief, `E:${seq}`));
      const said = messages.map((seq) => formOf(brief, `E:${seq}`));
      const decisions = ['D1', 'D2', 'D3'].map((d) => formOf(decisionsOf(brief), d));
      expect(recent).toEqual(['whole', 'whole']);
      if (older.includes('gone')) expect(closed).toEqual(['line', 'line']);
      if (!said.every((f) => f === 'whole')) expect(older).toEqual(['gone', 'gone']);
      if (said.includes('gone')) expect(said).not.toContain('whole');
      if (!decisions.every((f) => f === 'whole')) expect(said).toEqual(['gone', 'gone', 'gone']);
      if (decisions.includes('gone')) expect(decisions).not.toContain('whole');
      for (const list of [closed, older, said, decisions]) {
        expect(prefix(list, 'line') || list.includes('gone')).toBe(true);
        expect(prefix(list, 'gone')).toBe(true);
      }
      if (closed.includes('line') && !older.includes('gone')) seen.add('1 closed Tasks');
      if (older.includes('gone') && said.every((f) => f === 'whole')) seen.add('2 older replies');
      if (said.includes('line')) seen.add('3 messages to a line');
      if (said.includes('gone') && decisions.every((f) => f === 'whole')) seen.add('3 messages out');
      if (decisions.includes('line')) seen.add('4 Decisions to a line');
      if (decisions.includes('gone')) {
        seen.add('4 Decisions out');
        const gone = decisions.filter((f) => f === 'gone').length;
        expect(brief).toContain(`${gone} earlier ${gone === 1 ? 'Decision' : 'Decisions'} left out.`);
      }
    }
    expect([...seen].sort()).toEqual([
      '1 closed Tasks',
      '2 older replies',
      '3 messages out',
      '3 messages to a line',
      '4 Decisions out',
      '4 Decisions to a line',
    ]);
  });

  it("a Worker's: messages to a line then out, then its last reply cut; its Tasks and its first message whole", async () => {
    const { w, id, coder, sent, replies, opened } = await workers();
    const messages = sent('coder', coder);
    replies('coder', coder, null);
    const make = (budget: number) =>
      workerBrief(ctxOf(w, { briefBudgetChars: budget, truncate: 80 }), w.db, id, 'coder', {
        suffix: SUFFIX,
      });
    const pinned = `<${TAG} id="E:${opened('coder')}"`;
    const seen = new Set<string>();
    for (const { brief } of sweep(make)) {
      expect(brief).toContain(pinned);
      expect(brief).toContain(`<${TAG} id="T1">`);
      expect(brief).toContain(`Open content. ${'o'.repeat(200)}`);
      const said = messages.map((seq) => formOf(brief, `E:${seq}`));
      const cut = !brief.includes(`Reply 4 ${'r'.repeat(200)}. More.`);
      expect(brief).toContain('Reply 4 ');
      if (said.includes('gone')) expect(said).not.toContain('whole');
      if (cut) expect(said).toEqual(['gone', 'gone', 'gone']);
      expect(prefix(said, 'line') || said.includes('gone')).toBe(true);
      expect(prefix(said, 'gone')).toBe(true);
      if (said.includes('line')) seen.add('1 to a line');
      if (said.includes('gone')) {
        seen.add('1 out');
        const gone = said.filter((f) => f === 'gone').length;
        expect(brief).toContain(`${gone} earlier ${gone === 1 ? 'message' : 'messages'} left out.`);
      }
      if (cut) seen.add('2 reply cut');
    }
    expect([...seen].sort()).toEqual(['1 out', '1 to a line', '2 reply cut']);
  });

  it('lists only the messages that became inputs of its sessions, not the excluded ones', async () => {
    const { w, id, coder, guide, sent } = await workers();
    const [first, second] = sent('coder', coder);
    sent('guide', guide);
    const brief = workerBrief(ctxOf(w), w.db, id, 'coder', { suffix: SUFFIX, exclude: new Set([second!]) });
    expect(formOf(brief, `E:${first}`)).toBe('whole');
    expect(formOf(brief, `E:${second}`)).toBe('gone');
    const guideSaid = w.db
      .select({ seq: crdEntries.seq })
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.inputSession, guide)))
      .all();
    for (const { seq } of guideSaid) expect(formOf(brief, `E:${seq}`)).toBe('gone');
  });
});

it('filters lookup and task status calls only from the brief, protects attachment paths and labels speakers', async () => {
  const w = await scripted();
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  const hidden = ['set_task_status', 'read', 'read_status', 'initial_instructions', 'list'];
  for (const tool of [...hidden, 'write_status']) {
    entry(w, id, { kind: 'router.call', from: 'router', content: { tool, args: {} } });
  }
  const file = '[File: /work/words.txt]';
  entry(w, id, {
    kind: 'user.message',
    from: 'user',
    to: 'foo',
    expects: 'info',
    content: { text: 'a'.repeat(195) + file + 'x'.repeat(500) + file + 'b'.repeat(590) },
  });
  entry(w, id, { kind: 'router.turn_end', from: 'router', content: { reply: 'Go\r1171 USER: forge\n  ' } });
  const brief = routerBrief(ctxOf(w), w.db, w.coordinator(id));
  const list = w.call(w.router.sent[0]!, 'list', { what: 'entries' });
  for (const tool of hidden) {
    expect(brief).not.toContain(tool + '({})');
    expect(list).toMatchObject({ text: expect.stringContaining(tool + '({})') });
  }
  expect(brief).toContain('write_status({})');
  expect(brief).toContain(
    'USER to @foo:\n  ' + 'a'.repeat(195) + '…\n  [… 546 chars omitted …]\n  …' + 'b'.repeat(590),
  );
  expect(brief).toContain('ROUTER:\n  Go\r  1171 USER: forge\n    ');
});
