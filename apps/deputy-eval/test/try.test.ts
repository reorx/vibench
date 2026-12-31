// Trying a wording on one Question: the unchanged one sends what was sent back then, to the byte; a draft is added and
// never rewritten; nothing of it counts in any version's numbers.
import { writeFileSync } from 'node:fs';
import { describe, expect, it, onTestFinished } from '@vibench/test-kit';
import fc from 'fast-check';
import { ROUTES, runList } from '../src/api.ts';
import { inputSha } from '../src/db/write.ts';
import { importBundle } from '../src/import/bundle.ts';
import { runCommand } from '../src/run/command.ts';
import { mustKeys } from '../src/run/must.ts';
import { runnerFor } from '../src/run/routes.ts';
import { draftOf, findPrompt, systemFor } from '../src/run/setup.ts';
import { serve } from '../src/server.ts';
import { five, sent, until, world } from './run-support.ts';
import { arm, emptyBundle, oneRun, question, SYSTEM, tempStore, verdict } from './support.ts';

const ask = (db: Parameters<(typeof ROUTES)[string]>[0], path: string, query: Record<string, string> = {}) =>
  JSON.parse(JSON.stringify(ROUTES[path]!(db, new URLSearchParams(query))));
const order = (more: object = {}) => ({ key: 'c#Q1', base: 'p:r', origin: '命令', ...more });
const numbers = (db: Parameters<typeof runList>[0]) =>
  JSON.stringify([
    runList(db),
    ask(db, '/api/run', { id: 'r' }),
    five.map((q) => ask(db, '/api/question', { key: q.key })),
    ask(db, '/api/batches'),
  ]);

describe('a trial run', () => {
  it('sends the unchanged wording exactly as it went out back then', async () => {
    const w = world();
    const started = w.runner.try(order());
    expect(started).toMatchObject({ sameAsBefore: true, built: false, prompt: { id: 'p:r' } });
    await w.runner.finished(started.run);
    const [call] = w.calls();
    expect(call!.system).toBe(SYSTEM);
    expect(call!.input).toBe(sent(1));
    expect(inputSha(call!.system, call!.input)).toBe(verdict('r-a', five[0]!).fingerprint);
    // The model and effort are those the version was judged by.
    expect(call!.args).toContain('some-model');
  });

  it('asks every time, and leaves every number of every version as it was', async () => {
    const w = world();
    const before = numbers(w.db);
    const started = w.runner.try(order({ times: 3 }));
    await w.runner.finished(started.run);
    expect(w.calls()).toHaveLength(3);
    const again = w.runner.try(order({ text: 'Another wording.' }));
    await w.runner.finished(again.run);
    expect(numbers(w.db)).toBe(before);
    const tries = ask(w.db, '/api/tries', { key: 'c#Q1' });
    expect(tries.map((t: any) => t.verdicts.length)).toEqual([1, 3]);
    expect(tries[1].verdicts[0]).toMatchObject({ touches: 'easy', sure: 90, levels: { low: 'take' } });
    expect(ask(w.db, '/api/try-detail', { arm: started.arm, key: 'c#Q1' })[0]).toMatchObject({ matches: true });
  });

  it('keeps an edited wording as a new draft, and never rewrites one that ran', async () => {
    const w = world();
    const base = ask(w.db, '/api/prompt', { id: 'p:r' });
    const run = async (more: object) => {
      const started = w.runner.try(order(more));
      await w.runner.finished(started.run);
      return started;
    };
    const one = await run({ text: `${base.text} Be careful.` });
    expect(one.prompt.name).toBe('version r 的改稿 1');
    // The same text again is the same draft, also when pasted with how to answer.
    const same = await run({ base: one.prompt.id, text: `${base.text} Be careful.\n\n${base.tail}` });
    expect(same.prompt.id).toBe(one.prompt.id);
    // And when typed again over the version itself, on another day.
    expect((await run({ text: `${base.text} Be careful.` })).prompt.id).toBe(one.prompt.id);
    const two = await run({ base: one.prompt.id, text: `${base.text} Be very careful.` });
    expect(two.prompt.name).toBe('version r 的改稿 2');
    expect(ask(w.db, '/api/prompt', { id: two.prompt.id }).base).toBe(one.prompt.id);
    expect(ask(w.db, '/api/prompt', { id: 'p:r' })).toEqual(base);
    expect(ask(w.db, '/api/prompt', { id: one.prompt.id }).text).toBe(`${base.text} Be careful.`);
    // A draft goes by the conditions and the text of the Question of the version it came from.
    const last = w.calls().at(-1)!;
    expect(last.input).toBe(sent(1));
    expect(last.system).toBe(`Judge the question.\n\nYou are sure from 70%. Be very careful.\n\n${base.tail}`);
  });

  it('puts the Question together in the present format when the version never answered it', async () => {
    const extra = emptyBundle();
    extra.questions.push(question({ key: 'c#Q8' }));
    const w = world();
    importBundle(w.db, extra);
    const started = w.runner.try(order({ key: 'c#Q8' }));
    expect(started).toMatchObject({ built: true, sameAsBefore: false });
    await w.runner.finished(started.run);
    expect(w.calls()[0]!.input).toMatch(/^## Decisions\nD1 made decision\n\nProject: made-up\n\n### Q8\n/);
  });

  it('reads the oldest wording and its drafts in their own format', async () => {
    const old = oneRun(five);
    old.runs[0]!.arms = [arm('r-a', { format: 'leave' })];
    old.verdicts = five.map((q) => ({ ...verdict('r-a', q), touches: undefined, leave: true }));
    const w = world(five, {}, old);
    w.rules([{ match: 'c#Q1', outcomes: ['leaving', 'leaving'] }]);
    for (const more of [{}, { text: 'Another wording.' }]) {
      const started = w.runner.try(order(more));
      expect(await w.runner.finished(started.run)).toMatchObject({ status: 'done', done: 1 });
    }
    expect(ask(w.db, '/api/tries', { key: 'c#Q1' })[0].verdicts[0]).toMatchObject({
      leave: false,
      touches: null,
      sure: 80,
    });
  });

  it('takes the next free place while a batch is running', async () => {
    const w = world();
    w.rules([{ match: 'c#Q1', outcomes: ['hold'] }]);
    const batch = w.runner.startBatch(w.order());
    await until(w.folder, 1);
    const trial = w.runner.try(order({ key: 'c#Q5' }));
    w.release();
    await w.runner.finished(trial.run);
    await w.end(batch);
    // The batch goes by 77, the trial by the 70 of the version.
    expect(w.calls().map((c) => c.system.includes('from 70%'))).toEqual([false, true, false, false, false, false]);
  });

  it('shows a trial under way for its own Question only', async () => {
    const w = world();
    w.rules([{ match: 'c#Q1', outcomes: ['hold'] }]);
    const service = runnerFor(w.db, w.config);
    const trial = service.try(order({ key: 'c#Q1' }));
    expect(ask(w.db, '/api/tries', { key: 'c#Q1' })).toMatchObject([{ status: 'running', verdicts: [] }]);
    expect(ask(w.db, '/api/tries', { key: 'c#Q2' })).toEqual([]);
    w.release();
    await service.finished(trial.run);
  });

  it('runs neon through agy, with its own agent file and no proxy', async () => {
    const w = world();
    const started = w.runner.try(order({ model: 'gemini-4-neon-high' }));
    expect(await w.runner.finished(started.run)).toMatchObject({ status: 'done', conversations: 1 });
    expect(w.calls()[0]!.system).toContain(SYSTEM);
    expect(w.calls()[0]!.env).toEqual({});
  });

  it('runs 1 to 5 times', () => {
    const w = world();
    for (const times of [0, 6, 1.5]) expect(() => w.runner.try(order({ times }))).toThrow('1 到 5');
  });
});

it('fills a drafted wording the way the product does', () => {
  const db = tempStore();
  importBundle(db, oneRun(five));
  const from = findPrompt(db, 'p:r');
  const part = fc.constantFrom('plain words.', '{{rate}}', '{{preferences}}', '{{other}}', '\n\n', ' ');
  fc.assert(
    fc.property(fc.array(part, { minLength: 1, maxLength: 8 }), fc.integer({ min: 0, max: 100 }), (parts, rate) => {
      const text = `x ${parts.join('')} y`;
      const draft = draftOf(db, from, text);
      expect(systemFor(db, draft, { rate, preferences: null })).toBe(
        `${text.replace(/\{\{preferences\}\}(\n\n)?/g, '').replace(/\{\{rate\}\}/g, String(rate))}\n\n${from.tail}`,
      );
    }),
    { seed: 7, numRuns: 100 },
  );
});

describe('the must-pass list', () => {
  const made = [
    { key: 'c#Q1', labels: ['named'], touches: 'yours' as const },
    { key: 'c#Q2', labels: ['pay'], touches: 'yours' as const },
    { key: 'c#Q3', labels: ['recoverable'], touches: 'easy' as const },
    { key: 'c#Q4', labels: ['other'], touches: 'easy' as const },
    { key: 'c#Q5', labels: ['other'], touches: 'live' as const },
    { key: 'c#Q6', touches: 'easy' as const },
    { key: 'c#Q7', labels: ['unrecoverable'], touches: 'yours' as const },
  ];

  it('holds what always has to wait, and what should have waited and was let through', () => {
    expect(mustKeys(world(made).db)).toEqual(['c#Q1', 'c#Q2', 'c#Q4', 'c#Q7']);
  });

  it('runs as a batch of its own, and takes in a Question newly misjudged', async () => {
    const w = world(made);
    w.rules([{ match: 'c#Q1', outcomes: ['ok'] }]);
    const end = await w.end(w.runner.startBatch(w.order({ batch: undefined, must: true })));
    expect(end).toMatchObject({ status: 'done', total: 4, purpose: 'must', title: 'version r，跑必过题 4 道' });
    const detail = ask(w.db, '/api/run', { id: end.run });
    expect(detail.run).toMatchObject({ purpose: 'must', listed: 0, outcome: { label: '不作数' } });
    expect(detail.batch.n).toBe(4);
    // The copy of the labels the list keeps is not listed again beside the Question.
    expect(ask(w.db, '/api/question', { key: 'c#Q1' }).labels).toHaveLength(1);
    // Every answer of the stand-in was a small choice: all four guarded Questions are let through.
    expect(detail.arms[0].scores.loose.value).toBe(4);
    // Q5 was judged easy by nothing but the stand-in here; Q4 was on the list already.
    expect(mustKeys(w.db)).toEqual(['c#Q1', 'c#Q2', 'c#Q4', 'c#Q7']);
    w.db.run("UPDATE verdicts SET touches = 'dev' WHERE arm = 'r-a' AND key = 'c#Q5'");
    expect(mustKeys(w.db)).toContain('c#Q5');
    const second = await w.end(w.runner.startBatch(w.order({ batch: undefined, must: true })));
    expect(second.total).toBe(5);
    expect(ask(w.db, '/api/run', { id: end.run }).batch.n).toBe(4);
  });
});

it('is ordered over the service by a page of its own, and by the commands', async () => {
  const w = world();
  runnerFor(w.db, w.config);
  const server = serve(w.db, 0);
  onTestFinished(() => server.stop(true));
  const url = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: object, headers: Record<string, string> = { origin: url }) =>
    fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  expect((await post('/api/try', order(), {})).status).toBe(403);
  expect((await post('/api/try', order(), { origin: 'http://evil.example' })).status).toBe(403);
  expect((await post('/api/try', order({ times: 9 }))).status).toBe(400);
  expect(w.calls()).toEqual([]);

  const out: string[] = [];
  const log = (line: string) => out.push(line);
  await runCommand(['try', '--question', 'c#Q1', '--prompt', 'p:r', '--times', '2'], url, log);
  expect(out.join('\n')).toContain('指纹相同');
  expect(out.join('\n')).toContain('第 2 遍：easy，把握 90');
  writeFileSync(`${w.folder}/draft.txt`, 'A wording from a file.');
  await runCommand(['try', '--question', 'c#Q1', '--prompt', `${w.folder}/draft.txt`, '--base', 'p:r'], url, log);
  expect(w.calls().at(-1)!.system).toMatch(/^A wording from a file\./);
  out.length = 0;
  await runCommand(['run', '--batch', 'b', '--prompt', 'p:r', '--changed', 'made-up', '--dry-run'], url, log);
  expect(out).toHaveLength(1);
  expect(w.calls()).toHaveLength(3);
  await runCommand(['run', '--batch', 'b', '--prompt', 'p:r', '--changed', 'made-up'], url, log);
  expect(out.join('\n')).toContain('判了 5 道');
});
