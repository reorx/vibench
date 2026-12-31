// A batch run against a stand-in model: stopping anywhere loses nothing and nothing answered is asked again; no call
// goes out without a proxy or while Claude is paused.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@vibench/test-kit';
import { ROUTES } from '../src/api.ts';
import { countedRun } from '../src/db/read.ts';
import { importBundle } from '../src/import/bundle.ts';
import { proxyFor, shown } from '../src/run/config.ts';
import { HALTED, Runner } from '../src/run/runner.ts';
import { PROXY, rows, sent, until, world } from './run-support.ts';
import { batch, emptyBundle, question } from './support.ts';

const ask = (db: Parameters<(typeof ROUTES)[string]>[0], path: string, query: Record<string, string> = {}) =>
  ROUTES[path]!(db, new URLSearchParams(query)) as any;

describe('a batch run', () => {
  it('asks each Question once with the text the version sent, and is a practice that passes nothing', async () => {
    const w = world();
    const end = await w.end(w.runner.startBatch(w.order()));
    expect(end).toMatchObject({ status: 'done', done: 5, total: 5, errors: 0 });
    expect(end.usd).toBeCloseTo(0.05);
    expect(w.asked()).toEqual([1, 2, 3, 4, 5]);
    expect(w.calls()[0]!.input).toBe(sent(1));
    expect(w.calls()[0]!.system).toContain('You are sure from 77%.');
    expect(w.calls()[0]!.args).toEqual(
      expect.arrayContaining(['-p', '--safe-mode', '--strict-mcp-config', '--no-session-persistence']),
    );
    expect(countedRun(w.db, end.run)).toMatchObject({
      purpose: 'practice',
      batch: 'b',
      listed: 1,
      changed: 'made-up change',
      outcome: { label: '不作数', verdict: 'ref' },
    });
    const detail = ask(w.db, '/api/run', { id: end.run });
    expect(detail.arms[0].scores.answered.value).toBe(5);
  });

  it('keeps what came back when a call dies, and asks only that Question when taken up', async () => {
    const w = world();
    w.rules([{ match: 'c#Q3', outcomes: ['exit'] }]);
    const first = await w.end(w.runner.startBatch(w.order()));
    expect(first).toMatchObject({ status: 'stopped', done: 4, errors: 1 });
    expect(first.reason).toContain('1 次没跑成');
    expect(rows(w.db, first.run)[2]).toMatchObject({ error: 'call: 调用失败' });
    expect(rows(w.db, first.run)[2]!.raw).toContain('made-up crash');
    const again = await w.end(w.runner.resume(first.run));
    expect(again).toMatchObject({ status: 'done', done: 5 });
    expect(w.asked()).toEqual([1, 2, 3, 4, 5, 3]);
  });

  it('asks once more for a judgement in the wrong format, then counts the Question as not judged', async () => {
    const w = world();
    w.rules([
      { match: 'c#Q2', outcomes: ['garbage'] },
      { match: 'c#Q4', outcomes: ['garbage', 'garbage', 'ok'] },
    ]);
    const end = await w.end(w.runner.startBatch(w.order()));
    expect(end).toMatchObject({ status: 'done', done: 4, unjudged: 1 });
    expect(w.asked()).toEqual([1, 2, 2, 3, 4, 4, 5]);
    expect(rows(w.db, end.run).filter((r) => r.error)).toMatchObject([
      { key: 'c#Q2', raw: 'not a judgement' },
      { key: 'c#Q4', raw: 'not a judgement' },
      { key: 'c#Q4', attempt: 2, raw: 'not a judgement' },
    ]);
    expect(() => w.runner.resume(end.run)).toThrow('已经跑完');
  });

  it('takes the judgement in its place, whatever ID the model wrote', async () => {
    const w = world();
    w.rules([{ match: 'c#Q1', outcomes: ['wrong-id'] }]);
    const end = await w.end(w.runner.startBatch(w.order()));
    expect(rows(w.db, end.run)[0]).toMatchObject({ key: 'c#Q1', touches: 'dev', error: null });
    expect(w.asked()).toEqual([1, 2, 3, 4, 5]);
  });

  it('stops at once when the quota is used up, and goes on from there', async () => {
    const w = world();
    w.rules([{ match: 'c#Q3', outcomes: ['quota'] }]);
    const first = await w.end(w.runner.startBatch(w.order()));
    expect(first).toMatchObject({ status: 'stopped', done: 2 });
    expect(first.reason).toContain('额度用完');
    expect(w.asked()).toEqual([1, 2, 3]);
    await w.end(w.runner.resume(first.run));
    expect(w.asked()).toEqual([1, 2, 3, 3, 4, 5]);
  });

  it('stops after four calls in a row that gave nothing', async () => {
    const w = world();
    w.rules([1, 2, 3, 4].map((n) => ({ match: `c#Q${n}`, outcomes: ['exit'] })));
    const end = await w.end(w.runner.startBatch(w.order()));
    expect(end).toMatchObject({ status: 'stopped', done: 0, errors: 4 });
    expect(end.reason).toContain('连续 4 次出错');
    expect(w.asked()).toEqual([1, 2, 3, 4]);
  });

  it('can be stopped by hand, keeping the call under way', async () => {
    const w = world();
    w.rules([{ match: 'c#Q2', outcomes: ['hold'] }]);
    const started = w.runner.startBatch(w.order());
    await until(w.folder, 2);
    w.runner.stop(started.run);
    w.release();
    expect(await w.end(started)).toMatchObject({ status: 'stopped', done: 2, reason: '你停的' });
    expect(w.asked()).toEqual([1, 2]);
  });

  it('is one at a time', () => {
    const w = world();
    w.rules([{ match: 'c#Q1', outcomes: ['hold'] }]);
    w.runner.startBatch(w.order());
    expect(() => w.runner.startBatch(w.order())).toThrow('同时只跑一批');
  });

  it('wants to be told what changed, and to be confirmed above 15 USD', async () => {
    const w = world();
    expect(() => w.runner.startBatch(w.order({ changed: ' ' }))).toThrow('改了什么');
    w.db.run('UPDATE verdicts SET cost = 4');
    const model = 'some-model';
    expect(w.runner.quote(w.order({ model, again: true }))).toMatchObject({ calls: 5, usd: 20, needsConfirm: true });
    expect(() => w.runner.startBatch(w.order({ model, again: true }))).toThrow('超过 15');
    await w.end(w.runner.startBatch(w.order({ model, again: true, confirm: true })));
    expect(w.asked()).toHaveLength(5);
  });

  it('takes the answers other runs have for the same input, unless asked to ask again', async () => {
    const w = world();
    const order = w.order({ model: 'some-model' });
    // The rate of new runs is 77, the version ran at 70: another system prompt, another input.
    expect(w.runner.quote(order).reused).toBe(0);
    const first = await w.end(w.runner.startBatch(order));
    expect(w.runner.quote(order)).toMatchObject({ reused: 5, calls: 0, usd: 0 });
    const second = await w.end(w.runner.startBatch(order));
    expect(second).toMatchObject({ status: 'done', done: 5, usd: 0 });
    expect(rows(w.db, second.run)[0]).toMatchObject({ cost: 0 });
    expect(w.asked()).toHaveLength(5);
    await w.end(w.runner.startBatch({ ...order, again: true }));
    expect(w.asked()).toHaveLength(10);
    expect(first.run).not.toBe(second.run);
  });

  it('refuses a batch that has not been examined', () => {
    const bundle = emptyBundle();
    const shut = { key: 'c#Q9' };
    bundle.questions.push(question(shut));
    bundle.batches.push(batch('shut', [shut], { sealedAt: '2026-01-04T00:00:00.000Z' }));
    const w = world();
    importBundle(w.db, bundle);
    expect(() => w.runner.startBatch(w.order({ batch: 'shut' }))).toThrow('还没考');
    expect(() => w.runner.try({ key: shut.key, base: 'p:r', origin: '命令' })).toThrow('只给道数');
    expect(w.calls()).toEqual([]);
  });

  it('goes on after the service restarts, without asking again what was answered', async () => {
    const w = world();
    w.rules([{ match: 'c#Q3', outcomes: ['exit'] }]);
    const first = await w.end(w.runner.startBatch(w.order()));
    w.db.run("UPDATE runs SET status = 'running' WHERE id = ?", [first.run]);
    const next = new Runner(w.db, w.config);
    next.resumeInterrupted();
    expect(await next.finished(first.run)).toMatchObject({ status: 'done', done: 5 });
    expect(w.asked()).toEqual([1, 2, 3, 4, 5, 3]);
  });
});

describe('the proxy', () => {
  it('goes to the model program, in place of any inherited one', async () => {
    const w = world();
    await w.end(w.runner.startBatch(w.order()));
    expect(w.calls()[0]!.env).toEqual({ HTTP_PROXY: PROXY, HTTPS_PROXY: PROXY, NO_PROXY: '', ALL_PROXY: '' });
    expect(shown('http://me:secret@127.0.0.1:8')).toBe('http://127.0.0.1:8');
  });

  it('is read from the dev Dispatcher when the environment has none, and nothing runs without one', () => {
    const w = world(undefined, { env: { PATH: process.env.PATH } });
    expect(() => w.runner.startBatch(w.order())).toThrow('没配代理');
    expect(() => w.runner.try({ key: 'c#Q1', base: 'p:r', origin: '命令' })).toThrow('没配代理');
    expect(w.calls()).toEqual([]);
    expect(countedRuns(w.db)).toBe(1);
    writeFileSync(w.config.devConfig, 'claude_proxy = "http://127.0.0.1:8"\n');
    expect(proxyFor(w.config, 'claude')).toBe('http://127.0.0.1:8');
    writeFileSync(w.config.devConfig, 'claude_proxy = "none"\n');
    expect(proxyFor(w.config, 'claude')).toBe('none');
    writeFileSync(w.config.devConfig, 'server_url = "http://x"\n');
    expect(() => proxyFor(w.config, 'claude')).toThrow('没配代理');
  });
});

describe('a paused Claude', () => {
  it('gets no call at all', () => {
    const w = world();
    writeFileSync(w.config.haltFile, '');
    expect(() => w.runner.startBatch(w.order())).toThrow(HALTED);
    expect(() => w.runner.try({ key: 'c#Q1', base: 'p:r', origin: '命令' })).toThrow(HALTED);
    expect(w.calls()).toEqual([]);
  });

  it('ends the call under way and sends no further one', async () => {
    const w = world();
    w.rules([{ match: 'c#Q2', outcomes: ['hold'] }]);
    const started = w.runner.startBatch(w.order());
    await until(w.folder, 2);
    writeFileSync(join(w.folder, 'halt'), '');
    expect(await w.end(started)).toMatchObject({ status: 'stopped', done: 1, reason: HALTED });
    expect(w.asked()).toEqual([1, 2]);
  });
});

const countedRuns = (db: Parameters<typeof ask>[0]) =>
  (db.query('SELECT count(*) AS n FROM runs').get() as { n: number }).n;
