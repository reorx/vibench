import { configureAdvisor } from './support/advisor.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { boardStatus } from '../src/board.ts';
import { routerBrief, workerBrief } from '../src/composer/brief.ts';
import { type Limits, makeCtx } from '../src/context.ts';
import { crdDecisions } from '../src/schema.ts';
import { insertDecision } from '../src/store.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { fc, runs } from './support/property.ts';
import { scripted, seam } from './support/world.ts';

// The Decisions in the Status: the latest 20, oldest first, each with all of what was chosen, and how many
// are before them. The same in the four places the Status goes: read_status of the Router and of a Worker,
// the brief of a new Router session and the one of a new advisor session.

const SHOWN = 20;
const HEADING = '## Recent Decisions\n';

type World = Awaited<ReturnType<typeof scripted>> | Awaited<ReturnType<typeof seam>>;

function decide(w: World, id: string, chose: string[]): void {
  chose.forEach((text, n) =>
    insertDecision(w.db, {
      coordinatorId: id,
      n: n + 1,
      chose: text,
      why: `WHY-${n + 1}`,
      by: 'user',
      links: [],
      createdEntry: 1,
      createdAt: w.clock.now().toISOString(),
    }),
  );
}

/** The section as it is written: from its heading to the next one. */
function section(text: string): string {
  const from = text.indexOf(HEADING);
  expect(from).toBeGreaterThanOrEqual(0);
  const rest = text.slice(from + HEADING.length);
  return rest.slice(0, rest.indexOf('\n\n## '));
}

/** Reads the section back: a Decision begins at a D<n> at the start of a line, its other lines are indented. */
function readBack(text: string): { earlier: number | null; decisions: { id: string; chose: string }[] } {
  const [first, ...rest] = section(text).split(/^(?=D\d+ )/mu);
  const blocks = /^D\d+ /u.test(first!) ? [first!, ...rest] : rest;
  const note = blocks.length === rest.length ? first! : '';
  const counted = /^(\d+) earlier Decisions? /u.exec(note);
  return {
    earlier: counted ? Number(counted[1]) : null,
    decisions: blocks.map((block, n) => {
      const line = n < blocks.length - 1 ? block.slice(0, -1) : block;
      const space = line.indexOf(' ');
      return {
        id: line.slice(0, space),
        chose: line.slice(space + 1).replace(/(\r\n|[\n\r\p{Zl}\p{Zp}]) {2}/gu, '$1'),
      };
    }),
  };
}

const limits = (w: World, some: Partial<Limits> = {}) => {
  const ctx = makeCtx(w.host);
  return { ...ctx, limits: { ...ctx.limits, ...some } };
};

const breaks = ['\n', '\n\n', '\r\n', '\r', String.fromCharCode(0x2028), String.fromCharCode(0x2029)];
const pieces = fc.constantFrom(
  ...breaks,
  ...breaks.map((line) => `${line}D7 not a Decision`),
  '\n## tasks\nT1 doing',
  '\n3 earlier Decisions not shown.',
  '\n  - indented',
  '自动驾驶代定：',
  '用 Stripe。',
  'Done. ',
  ' ',
  '{{title}}',
  '$&',
  '😀',
);
const chose = fc
  .array(fc.oneof(pieces, fc.string({ unit: 'grapheme', maxLength: 12 })), { minLength: 1, maxLength: 8 })
  .map((parts) => parts.join(''))
  .filter((text) => text !== '');

describe('the Decisions in the Status', () => {
  it('any 0 to 60 of them: the latest 20, oldest first, all of what was chosen, the right count of the rest', async () => {
    const w = await scripted();
    const id = w.create();
    fc.assert(
      fc.property(fc.array(chose, { maxLength: 60 }), (all) => {
        w.db.delete(crdDecisions).run();
        decide(w, id, all);
        const coordinator = w.coordinator(id);
        const from = Math.max(0, all.length - SHOWN);
        const expected = {
          earlier: from || null,
          decisions: all.slice(from).map((text, n) => ({ id: `D${from + n + 1}`, chose: text })),
        };
        for (const text of [
          boardStatus(limits(w), w.db, coordinator, false).text,
          boardStatus(limits(w), w.db, coordinator, true).text,
          routerBrief(limits(w), w.db, coordinator),
        ]) {
          if (all.length) expect(readBack(text)).toEqual(expected);
          else expect(section(text)).toBe('None.');
          expect(text).not.toContain('WHY-');
        }
      }),
      { numRuns: runs(100) },
    );
  });

  it('word for word: a choice whose first line only says who chose, and the line for the earlier ones', async () => {
    const w = await scripted();
    const id = w.create();
    decide(w, id, [
      ...Array.from({ length: 20 }, (_, n) => `Choice ${n + 1}. The rest of it.`),
      '自动驾驶代定：\n1. 路由用 TanStack Router。\n\n2. 旧页面留到下一版再删。',
      'Ship on Friday.',
    ]);
    const text = section(boardStatus(limits(w), w.db, w.coordinator(id), false).text);
    await expect(`${text}\n`).toMatchFileSnapshot('./messages/recent-decisions.txt');
    w.db.delete(crdDecisions).run();
    decide(
      w,
      id,
      Array.from({ length: 21 }, () => 'x'),
    );
    expect(section(boardStatus(limits(w), w.db, w.coordinator(id), false).text)).toMatch(/^1 earlier Decision /u);
  });

  it('a budget far too small: all 20 are still in the first input of a new Router and of a new advisor', async () => {
    const w = await seam();
    const id = w.create();
    configureAdvisor(w, id);
    w.say(id, 'go');
    await w.settle();
    await w.started(id);
    expect(w.call(id, 'open_worker', { name: 'guide', role: 'advisor', message: 'Plan it.' })).toMatchObject({
      ok: true,
    });
    expect(currentSession(w.db, id, 'guide')).toBeDefined();
    const all = Array.from({ length: 25 }, (_, n) => `Choice ${n + 1}:\n${'c'.repeat(300)}. END-${n + 1}`);
    decide(w, id, all);
    const expected = all.slice(-SHOWN).map((text, n) => ({ id: `D${n + 6}`, chose: text }));
    const tight = limits(w, { briefBudgetChars: 100 });
    const advisor = workerBrief(tight, w.db, id, 'guide', { suffix: 'k2x9q0' });
    for (const brief of [routerBrief(tight, w.db, w.coordinator(id)), advisor])
      expect(readBack(brief)).toEqual({ earlier: 5, decisions: expected });
    // Its own list of all the Decisions is what gives way.
    expect(advisor).toContain('25 earlier Decisions left out.');
  });
});

describe('where a Decision stays one line', () => {
  it('list: every Decision, the first sentence of each', async () => {
    const w = await scripted();
    const id = w.create();
    w.say(id, 'go');
    await w.settle();
    decide(w, id, [
      ...Array.from({ length: 24 }, (_, n) => `Choice ${n + 1}. The rest of it.`),
      '自动驾驶代定：\n1. 路由用 TanStack Router。',
    ]);
    const lines = [...Array.from({ length: 24 }, (_, n) => `D${n + 1} Choice ${n + 1}.`), 'D25 自动驾驶代定：'];
    expect(w.call(w.router.sent[0]!, 'list', { what: 'decisions' })).toMatchObject({
      ok: true,
      text: lines.join('\n'),
    });
  });
});
