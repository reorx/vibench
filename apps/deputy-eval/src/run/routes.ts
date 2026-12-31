// The interface of running: the writes (server.ts lets only the same origin reach them), the reads of trials, and the
// progress of what this service is running, pushed as it changes.
import type { Database } from 'bun:sqlite';
import { z } from 'zod';
import { BadRequest, NotFound } from '../db/read.ts';
import { runConfig, type RunConfig } from './config.ts';
import * as reads from './reads.ts';
import { Runner, type Progress } from './runner.ts';
import { walkOf } from './walk.ts';

const runners = new WeakMap<Database, Runner>();

/** The one runner of a database. config: tests put their own model programs here. */
export function runnerFor(db: Database, config?: RunConfig): Runner {
  let runner = runners.get(db);
  if (!runner) runners.set(db, (runner = new Runner(db, config ?? runConfig())));
  return runner;
}

const batch = {
  batch: z.string().optional(),
  must: z.boolean().optional(),
  prompt: z.string(),
  text: z.string().optional(),
  model: z.string().optional(),
  again: z.boolean().optional(),
  changed: z.string().optional(),
  confirm: z.boolean().optional(),
};
const origin = z.enum(['页面', '命令']).default('页面');
const batchOrder = z.strictObject({ ...batch, origin });
const tryOrder = z.strictObject({
  key: z.string(),
  base: z.string(),
  text: z.string().optional(),
  times: z.int().optional(),
  arm: z.string().optional(),
  model: z.string().optional(),
  origin,
});
const oneRun = z.strictObject({ run: z.string() });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new BadRequest('请求的内容不对');
  return parsed.data;
}

export const runWrites: Record<string, (db: Database, body: unknown) => unknown> = {
  '/api/run-quote': (db, body) => runnerFor(db).quote(parse(batchOrder, body)),
  '/api/run-batch': (db, body) => runnerFor(db).startBatch(parse(batchOrder, body)),
  '/api/run-resume': (db, body) => runnerFor(db).resume(parse(oneRun, body).run),
  '/api/run-stop': (db, body) => runnerFor(db).stop(parse(oneRun, body).run),
  '/api/try': (db, body) => runnerFor(db).try(parse(tryOrder, body)),
};

function need(q: URLSearchParams, name: string): string {
  const value = q.get(name);
  if (!value) throw new NotFound(`缺参数 ${name}`);
  return value;
}

export const runReads: Record<string, (db: Database, q: URLSearchParams) => unknown> = {
  '/api/jobs': (db) => runnerFor(db).progress(),
  '/api/wordings': (db) => reads.promptChoices(db),
  '/api/walk': (db, q) => walkOf(db, need(q, 'run')),
  '/api/tries': (db, q) => {
    const key = need(q, 'key');
    return reads.triesOf(db, key, runnerFor(db).trying(key));
  },
  '/api/try-detail': (db, q) => reads.trialDetail(db, need(q, 'arm'), need(q, 'key')),
  '/api/try-start': (db, q) => reads.tryStart(db, need(q, 'key'), need(q, 'prompt'), q.get('arm') ?? undefined),
};

/** Server-sent events: the whole list of runs, at once and then on every change. */
export function progressStream(db: Database, request: Request, server: { timeout(r: Request, s: number): void }) {
  const runner = runnerFor(db);
  // A run can be quiet for longer than the server lets a connection be.
  server.timeout(request, 0);
  const encoder = new TextEncoder();
  let unwatch = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = () => {
        const runs: Progress[] = runner.progress();
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(runs)}\n\n`));
        } catch {
          // The reader is gone; the runs go on without it.
          unwatch();
        }
      };
      unwatch = runner.watch(send);
      request.signal.addEventListener('abort', () => unwatch());
      send();
    },
    cancel: () => unwatch(),
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
}
