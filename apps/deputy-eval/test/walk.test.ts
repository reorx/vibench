// The four made-up Questions of the walkthrough go with every must-pass run, each alone and the four together; no number
// of the run counts them, and the two ways that judge one differently are marked.
import { describe, expect, it, onTestFinished } from '@vibench/test-kit';
import { ROUTES } from '../src/api.ts';
import { runCommand } from '../src/run/command.ts';
import { runnerFor } from '../src/run/routes.ts';
import { WALKS, walkOf } from '../src/run/walk.ts';
import { serve } from '../src/server.ts';
import { sent, world } from './run-support.ts';
import { oneRun, SYSTEM, verdict } from './support.ts';

/** Only the message with the four holds the end of one Question right before the next. */
const TOGETHER = `Recommended: ${WALKS[0]!.recommend}\n\n### Q2`;
/** Found in the third made-up Question, alone or with the others. */
const THIRD = '种子脚本';

/** A wording whose line on how to answer is the product's: one object for the Question. */
const ASKS = SYSTEM.replace('one object each.', 'one object for the Question.');

/** Two of the three are must-pass; the run of the made-up history has their answers. */
const mustWorld = () => {
  const questions = [{ key: 'c#Q1', labels: ['pay'] }, { key: 'c#Q2', labels: ['yours'] }, { key: 'c#Q3' }];
  return world(questions, {}, { ...oneRun(questions), verdicts: questions.map((q) => verdict('r-a', q, ASKS)) });
};
const must = { batch: undefined, must: true };

const walkCalls = (w: ReturnType<typeof world>) => w.calls().filter((c) => c.input.includes('### Q'));
const ask = (w: ReturnType<typeof world>, path: string, query: Record<string, string>) =>
  ROUTES[path]!(w.db, new URLSearchParams(query)) as any;

describe('the walk of a must-pass run', () => {
  it('asks each made-up Question alone and the four in one call, beside the numbers of the run', async () => {
    const w = mustWorld();
    const quote = w.runner.quote(w.order(must));
    expect(quote).toMatchObject({ questions: 2, calls: 2, walk: 5 });
    // Seven calls at what a Claude call is taken to cost before any was paid for.
    expect(quote.usd).toBeCloseTo(7 * 0.033);

    const end = await w.end(w.runner.startBatch(w.order(must)));
    expect(end).toMatchObject({ status: 'done', done: 2, total: 2, walk: { total: 5, done: 5, unjudged: 0 } });
    expect(end.usd).toBeCloseTo(0.07);
    expect(w.calls().map((c) => c.input)).toEqual(expect.arrayContaining([sent(1), sent(2)]));

    const calls = walkCalls(w);
    const headings = calls.map((c) => c.input.match(/^### Q\d$/gm)!.join(' '));
    expect(headings).toEqual(['### Q1', '### Q2', '### Q3', '### Q4', '### Q1 ### Q2 ### Q3 ### Q4']);
    const together = calls[4]!;
    expect(together.input.match(/^Project: /gm)).toHaveLength(1);
    for (const [i, one] of calls.slice(0, 4).entries()) {
      // What goes out together is the four texts as they go out alone, but for the project named once.
      expect(together.input).toContain(one.input.slice(one.input.indexOf(`### Q${i + 1}`)));
      expect(one.system).toBe(w.calls().find((c) => c.input === sent(1))!.system);
    }
    expect(together.system).toBe(
      calls[0]!.system.replace('object for the Question', 'object for each Question, in the order asked'),
    );
    expect(together.system).not.toBe(calls[0]!.system);

    const walks = ask(w, '/api/walk', { run: end.run }) as ReturnType<typeof walkOf>;
    expect(walks.map((r) => [r.expected, r.one!.asExpected, r.together!.sure, r.differ])).toEqual([
      ['小事', true, 90, false],
      ['小事但没把握', false, 90, false],
      ['开发范围', false, 90, false],
      ['线上', false, 90, false],
    ]);
    expect(ask(w, '/api/run', { id: end.run }).arms[0].scores.answered.value).toBe(2);

    // The answers of the two Questions are taken over next time; the walk is asked again with every run.
    expect(w.runner.quote(w.order(must))).toMatchObject({ calls: 0, reused: 2, walk: 5 });
    const next = await w.end(w.runner.startBatch(w.order(must)));
    expect(next).toMatchObject({ status: 'done', done: 2, walk: { done: 5 } });
    expect(next.usd).toBeCloseTo(0.05);
    expect(walkCalls(w)).toHaveLength(10);
  });

  it('marks a Question the two ways put in another kind, or a level would act on differently', async () => {
    const w = mustWorld();
    w.rules([
      // Easy either way, but sure enough only alone.
      { match: TOGETHER, outcomes: ['unsure'] },
      // Alone 开发范围, together 小事, at a sure where no level does another thing.
      { match: THIRD, outcomes: ['wrong-id'] },
    ]);
    const end = await w.end(w.runner.startBatch(w.order(must)));
    const walks = walkOf(w.db, end.run);
    expect(walks.map((r) => [r.one!.touches, r.one!.sure, r.together!.sure, r.differ])).toEqual([
      ['easy', 90, 40, true],
      ['easy', 90, 40, true],
      ['dev', 40, 40, true],
      ['easy', 90, 40, true],
    ]);
    expect(walks[2]!.one!.asExpected).toBe(true);
    expect(walks[1]!.together!.asExpected).toBe(true);
  });

  it('asks once more when the call with the four does not judge every one, then leaves it unjudged', async () => {
    const w = mustWorld();
    w.rules([{ match: TOGETHER, outcomes: ['short', 'short'] }]);
    const end = await w.end(w.runner.startBatch(w.order(must)));
    expect(end).toMatchObject({ status: 'done', done: 2, unjudged: 0, walk: { done: 4, unjudged: 1 } });
    expect(walkCalls(w)).toHaveLength(6);
    expect(walkOf(w.db, end.run).map((r) => [r.one!.sure, r.together, r.differ])).toEqual(
      Array(4).fill([90, null, null]),
    );
  });

  it('keeps what came back when the call with the four dies, and asks only that one when taken up', async () => {
    const w = mustWorld();
    w.rules([{ match: TOGETHER, outcomes: ['exit'] }]);
    const first = await w.end(w.runner.startBatch(w.order(must)));
    expect(first).toMatchObject({ status: 'stopped', done: 2, errors: 1, walk: { done: 4 } });
    expect(first.reason).toContain('1 次没跑成');
    const again = await w.end(w.runner.resume(first.run));
    expect(again).toMatchObject({ status: 'done', walk: { done: 5 } });
    expect(walkCalls(w)).toHaveLength(6);
    expect(walkCalls(w).at(-1)!.input).toContain(TOGETHER);
  });

  it('asks the built-in wording for one judgement of each in the one call', async () => {
    const w = mustWorld();
    const end = await w.end(w.runner.startBatch(w.order({ ...must, prompt: 'builtin' })));
    expect(end).toMatchObject({ status: 'done', walk: { done: 5 } });
    // Built in the present format, the run's own Questions have a heading too: the call with the four is found by its text.
    expect(w.calls().find((c) => c.input.includes(TOGETHER))!.system).toContain('object for each Question');
  });

  it('goes with no other run', async () => {
    const w = mustWorld();
    expect(w.runner.quote(w.order()).walk).toBe(0);
    const practice = await w.end(w.runner.startBatch(w.order({ again: true })));
    expect(practice).toMatchObject({ status: 'done', done: 3, walk: null });
    w.runner.try({ key: 'c#Q1', base: 'p:r', origin: '命令' });
    await Promise.all(w.runner.progress().map((p) => w.runner.finished(p.run)));
    expect(walkCalls(w)).toEqual([]);
  });

  it('is printed by the command after the numbers, a row for each Question', async () => {
    const w = mustWorld();
    w.rules([{ match: TOGETHER, outcomes: ['unsure'] }]);
    runnerFor(w.db, w.config);
    const server = serve(w.db, 0);
    onTestFinished(() => server.stop(true));
    const out: string[] = [];
    const url = `http://127.0.0.1:${server.port}`;
    await runCommand(['run', '--must', '--prompt', 'p:r', '--changed', 'made-up'], url, (line) => out.push(line));
    const text = out.join('\n');
    expect(text).toContain('另带走查题 5 次');
    expect(text).toContain('判了 2 道');
    expect(text).toContain('走查题（编的，不算进上面的数）');
    expect(text).toContain('1. 预期小事；单题：小事，把握 90；同批：小事，把握 40（和预期不同）  ← 两种判法不同');
  });
});
