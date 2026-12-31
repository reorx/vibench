// The service runs; the page and the commands only order. A batch run or a trial is planned, written down, and its calls
// go to a pool; each is kept as it comes back, so a stop at any point is taken up from the Questions not yet answered.
import type { Database } from 'bun:sqlite';
import { dirname, join } from 'node:path';
import { BadRequest, hiddenBatch, hiddenKey, NotFound } from '../db/read.ts';
import { inputSha } from '../db/write.ts';
import { currentSet } from '../labels/labels.ts';
import { parseAnswers } from './answer.ts';
import { engineOf, halted, proxyFor, shown, type Engine, type RunConfig } from './config.ts';
import { freeLock, takeLock } from './lock.ts';
import { askModel } from './model.ts';
import { mustBatch, mustKeys } from './must.ts';
import { Pool } from './pool.ts';
import * as record from './record.ts';
import * as setup from './setup.ts';
import { addWalk, WALK_CALLS, walkJobs, walkStates } from './walk.ts';

export const HALTED = 'Claude 已暂停';
/** So many calls in a row without a judgement stop a run. */
export const ERRORS_IN_A_ROW = 4;
/** A run expected to cost more has to be confirmed once more. */
export const CONFIRM_ABOVE_USD = 15;
const TYPICAL: Record<Engine, { usd: number; ms: number }> = {
  claude: { usd: 0.033, ms: 6000 },
  agy: { usd: 0, ms: 10_000 },
};
export const NEON = 'gemini-4-neon-high';

/** USD and seconds of one call of a model: what its calls took so far, else what one usually does. */
export function oneCall(db: Database, model: string): { usd: number; seconds: number } {
  const taken = record.typical(db, model);
  const usual = TYPICAL[engineOf(model)];
  return { usd: taken.usd ?? usual.usd, seconds: (taken.ms ?? usual.ms) / 1000 };
}

export interface BatchOrder {
  /** A batch by ID, or the must-pass list as it is now. */
  batch?: string;
  must?: boolean;
  prompt: string;
  /** The wording as edited from `prompt`; kept as a draft once it runs. */
  text?: string;
  model?: string;
  /** Ask again also where another run has the answer to the same input. */
  again?: boolean;
  /** What was changed in this wording; required to start. */
  changed?: string;
  confirm?: boolean;
  origin: string;
}

export interface Quote {
  questions: number;
  /** Put together in the present format: the version never answered them. */
  built: number;
  /** Taken from another run's answer to the same input. */
  reused: number;
  calls: number;
  /** The calls of the walk (walk.ts), made with every must-pass run; not among `calls`, but in `usd` and `minutes`. */
  walk: number;
  usd: number;
  minutes: number;
  model: string;
  prompt: { id: string; name: string };
  proxy: string;
  needsConfirm: boolean;
}

export interface TryOrder {
  key: string;
  /** A wording by ID or name. */
  base: string;
  /** The wording as edited; kept as a draft when it differs. */
  text?: string;
  times?: number;
  /** The arm whose conditions to use, the one being looked at. */
  arm?: string;
  model?: string;
  origin: string;
}

export interface Progress {
  run: string;
  arm: string;
  purpose: 'practice' | 'must' | 'try';
  title: string;
  total: number;
  /** Judged. */
  done: number;
  /** Came back in the wrong format twice. */
  unjudged: number;
  /** Calls that gave nothing, in this process. */
  errors: number;
  usd: number;
  conversations: number;
  status: 'running' | 'stopped' | 'done';
  reason: string | null;
  proxy: string;
  /** The calls of the walk, counted apart from the Questions above; null: this run makes none. */
  walk: { total: number; done: number; unjudged: number } | null;
}

interface Live extends Progress {
  jobs: record.Job[];
  conditions: setup.Conditions;
  inARow: number;
  finished: Promise<Progress>;
}

const stamp = (now: Date) => now.toISOString().replace(/\D/g, '').slice(0, 14);
const newId = (kind: string, now: Date) => `${kind}-${stamp(now)}-${crypto.randomUUID().slice(0, 4)}`;

export class Runner {
  private readonly pools: Record<Engine, Pool>;
  private readonly lives = new Map<string, Live>();
  private readonly watchers = new Set<() => void>();
  private readonly lockFile: string;

  constructor(
    readonly db: Database,
    readonly config: RunConfig,
  ) {
    this.pools = { claude: new Pool(config.concurrency.claude), agy: new Pool(config.concurrency.agy) };
    this.lockFile = join(dirname(db.filename), 'batch.lock');
  }

  watch(listener: () => void): () => void {
    this.watchers.add(listener);
    return () => this.watchers.delete(listener);
  }

  /** Every run this process took up, the newest first. */
  progress(): Progress[] {
    return [...this.lives.values()]
      .map(({ jobs: _jobs, conditions: _conditions, inARow: _inARow, finished: _finished, ...p }) => p)
      .reverse();
  }

  /** The trials of one Question that are under way here: they have no answer yet to be found by. */
  trying(key: string): string[] {
    return [...this.lives.values()]
      .filter((l) => l.purpose === 'try' && l.status === 'running' && l.jobs[0]?.key === key)
      .map((l) => l.run);
  }

  /** The end of a run this process has taken up. */
  finished(run: string): Promise<Progress> {
    const live = this.lives.get(run);
    if (!live) throw new NotFound(`这个服务没在跑它：${run}`);
    return live.finished;
  }

  private batchRunning = () => [...this.lives.values()].find((l) => l.purpose !== 'try' && l.status === 'running');

  private keysOf(order: BatchOrder): string[] {
    if (order.must === !!order.batch) throw new BadRequest('跑必过题或一批题，二选一');
    if (order.must) return mustKeys(this.db);
    const batch = order.batch!;
    if (!this.db.query('SELECT 1 FROM batches WHERE id = ?').get(batch)) throw new NotFound(`没有这批题：${batch}`);
    if (hiddenBatch(this.db, batch)) throw new BadRequest('这批还没考，只能走考试流程');
    const items = this.db.query('SELECT key FROM batch_items WHERE batch = ? ORDER BY key').all(batch);
    return (items as { key: string }[]).map((i) => i.key).filter((key) => !hiddenKey(this.db, key));
  }

  /** The wording, the conditions of the main judgement and what goes out for each Question. */
  private plan(order: BatchOrder, keep: boolean) {
    const from = setup.findPrompt(this.db, order.prompt);
    const prompt =
      order.text === undefined
        ? from
        : keep
          ? setup.draftOf(this.db, from, order.text)
          : setup.withText(from, order.text);
    const version = setup.conditionsOf(this.db, prompt);
    const conditions: setup.Conditions = {
      ...setup.MAIN,
      model: order.model ?? setup.MAIN.model,
      preferences: null,
      format: version.format,
      decisions: true,
      arm: version.arm,
    };
    const calls = this.keysOf(order).map((key) => {
      const { system, input, built } = setup.buildCall(this.db, prompt, key, conditions);
      const job = { key, nth: 1, system, input };
      const from = order.again ? null : record.findAnswer(this.db, job, conditions);
      return { job, built, from };
    });
    if (!calls.length) throw new BadRequest('这批题是空的');
    return { prompt, conditions, calls };
  }

  quote(order: BatchOrder): Quote {
    const { prompt, conditions, calls } = this.plan(order, false);
    const engine = engineOf(conditions.model);
    const one = oneCall(this.db, conditions.model);
    const paid = calls.filter((c) => !c.from).length;
    const walk = order.must ? WALK_CALLS : 0;
    const usd = (paid + walk) * one.usd;
    const ms = (paid + walk) * one.seconds * 1000;
    return {
      questions: calls.length,
      built: calls.filter((c) => c.built).length,
      reused: calls.length - paid,
      calls: paid,
      walk,
      usd,
      minutes: ms / this.config.concurrency[engine] / 60_000,
      model: conditions.model,
      prompt: { id: prompt.id, name: prompt.name },
      proxy: shown(proxyFor(this.config, engine)),
      needsConfirm: usd > CONFIRM_ABOVE_USD,
    };
  }

  /** Refuses before anything is written when no call could go out. */
  private ready(model: string): string {
    const proxy = proxyFor(this.config, engineOf(model));
    if (halted(this.config)) throw new BadRequest(HALTED);
    return proxy;
  }

  startBatch(order: BatchOrder, now = new Date()): Progress {
    const changed = order.changed?.trim();
    if (!changed) throw new BadRequest('写一句这次改了什么');
    const running = this.batchRunning();
    if (running) throw new BadRequest(`同时只跑一批，正在跑：${running.title}`);
    const quote = this.quote(order);
    const proxy = this.ready(quote.model);
    if (quote.needsConfirm && !order.confirm)
      throw new BadRequest(`预计 ${quote.usd.toFixed(2)} 美元，超过 ${CONFIRM_ABOVE_USD}，要再确认一次`);
    if (!takeLock(this.lockFile)) throw new BadRequest('同时只跑一批，另一个服务正在跑');
    try {
      return this.begin(order, changed, proxy, now);
    } catch (error) {
      freeLock(this.lockFile);
      throw error;
    }
  }

  private begin(order: BatchOrder, changed: string, proxy: string, now: Date): Progress {
    const purpose = order.must ? ('must' as const) : ('practice' as const);
    const id = newId('run', now);
    const live = this.db.transaction(() => {
      const must = order.must ? mustBatch(this.db, now) : null;
      const batch = must?.batch ?? order.batch!;
      const { prompt, conditions, calls } = this.plan(order, true);
      const name = (this.db.query('SELECT name FROM batches WHERE id = ?').get(batch) as { name: string }).name;
      const title = `${prompt.name}，跑${name}`;
      const labelSet = must?.labelSet ?? currentSet(this.db, batch);
      const protocol = record.runProtocol(this.db);
      const run = { id, title, purpose, batch, labelSet, protocol, changed, origin: order.origin };
      record.addRun(this.db, run, prompt.id, conditions, now);
      for (const c of calls) if (c.from) record.takeAnswer(this.db, record.armOf(id), c.job, c.from.arm);
      const jobs = [...calls.map((c) => c.job), ...this.walk(purpose, prompt, conditions)];
      return this.live(run, conditions, jobs, proxy);
    })();
    return this.launch(live);
  }

  /** Takes a stopped or interrupted batch run up again, asking only what has no answer. */
  resume(run: string, now = new Date()): Progress {
    const running = this.batchRunning();
    if (running) throw new BadRequest(`同时只跑一批，正在跑：${running.title}`);
    const live = this.takeUp(run);
    this.ready(live.conditions.model);
    if (!takeLock(this.lockFile)) throw new BadRequest('同时只跑一批，另一个服务正在跑');
    record.setStatus(this.db, run, 'running', null, now);
    return this.launch(live);
  }

  private takeUp(run: string): Live {
    const row = this.db
      .query(
        `SELECT r.title, r.purpose, r.batch, r.status, a.prompt, a.model, a.effort, a.rate, a.preferences, a.format,
           a.decisions FROM runs r JOIN arms a ON a.run = r.id AND a.id = ?
         WHERE r.id = ? AND r.purpose IN ('practice', 'must') AND r.origin IN ('页面', '命令')`,
      )
      .get(record.armOf(run), run) as
      | (Omit<setup.Conditions, 'decisions' | 'arm'> & {
          title: string;
          purpose: 'practice' | 'must';
          batch: string;
          status: string;
          prompt: string;
          decisions: number;
        })
      | null;
    if (!row) throw new NotFound(`没有可以接着跑的：${run}`);
    if (row.status === 'done') throw new BadRequest('这次已经跑完了');
    const { title, purpose, batch, status: _status, prompt: ref, decisions, ...rest } = row;
    const prompt = setup.findPrompt(this.db, ref);
    const conditions = { ...rest, decisions: decisions === 1, arm: setup.conditionsOf(this.db, prompt).arm };
    const jobs = this.keysOf({ batch, prompt: ref, origin: '' }).map((key) => {
      const { system, input } = setup.buildCall(this.db, prompt, key, conditions);
      return { key, nth: 1, system, input };
    });
    jobs.push(...this.walk(purpose, prompt, conditions));
    return this.live({ id: run, title, purpose }, conditions, jobs, proxyFor(this.config, engineOf(rest.model)));
  }

  /** The made-up Questions go along with a must-pass run, under the system prompt of its Questions. */
  private walk(purpose: Live['purpose'], prompt: setup.Prompt, conditions: setup.Conditions): record.Job[] {
    if (purpose !== 'must') return [];
    return walkJobs(setup.systemFor(this.db, prompt, conditions), conditions.rate ?? setup.MAIN.rate);
  }

  /** Where every call of a run stands, those of the walk with it. */
  private states(live: Live): Map<string, record.State> {
    return new Map([...record.statesOf(this.db, live.arm), ...walkStates(this.db, live.run)]);
  }

  /** After a restart: a batch run that was under way goes on. Trials are not taken up again. */
  resumeInterrupted(now = new Date()): void {
    const rows = this.db
      .query(
        `SELECT id, purpose FROM runs WHERE status = 'running' AND origin IN ('页面', '命令')
           AND purpose IN ('practice', 'must', 'try') ORDER BY started_at DESC`,
      )
      .all() as { id: string; purpose: string }[];
    const ours = rows.filter((r) => !this.lives.has(r.id));
    const [newest, ...older] = ours.filter((r) => r.purpose !== 'try');
    for (const r of [...older, ...ours.filter((r) => r.purpose === 'try')])
      record.setStatus(this.db, r.id, 'stopped', '服务中断了', now);
    if (newest) this.tryResume(newest.id, now);
  }

  /** A start of the service never fails for a run that cannot go on; the run says why. */
  private tryResume(run: string, now: Date): void {
    try {
      this.resume(run, now);
    } catch (error) {
      if (!(error instanceof BadRequest)) throw error;
      // Another service has it: leave it to that one.
      if (!error.message.includes('另一个服务')) record.setStatus(this.db, run, 'stopped', error.message, now);
    }
  }

  stop(run: string): Progress {
    const live = this.lives.get(run);
    if (!live || live.status !== 'running') throw new NotFound(`没有在跑：${run}`);
    live.reason ??= '你停的';
    this.changed();
    return this.progress().find((p) => p.run === run)!;
  }

  try(order: TryOrder, now = new Date()) {
    const { key } = order;
    if (hiddenKey(this.db, key)) throw new NotFound('这批还没考，只给道数');
    if (!this.db.query('SELECT 1 FROM questions WHERE key = ?').get(key)) throw new NotFound(`没有这道题：${key}`);
    const times = order.times ?? 1;
    if (!Number.isInteger(times) || times < 1 || times > 5) throw new BadRequest('跑 1 到 5 遍');
    const from = setup.findPrompt(this.db, order.base);
    const version = setup.conditionsOf(this.db, from, key, order.arm);
    const conditions = { ...version, model: order.model ?? version.model };
    const proxy = this.ready(conditions.model);
    const id = newId('try', now);
    const planned = this.db.transaction(() => {
      const prompt = order.text === undefined ? from : setup.draftOf(this.db, from, order.text, now);
      const { system, input, built } = setup.buildCall(this.db, prompt, key, conditions);
      const title = `试跑 ${prompt.name}`;
      const run = { id, title, purpose: 'try' as const, batch: null, labelSet: null, protocol: null };
      record.addRun(this.db, { ...run, changed: '单题试跑', origin: order.origin }, prompt.id, conditions, now);
      const jobs = Array.from({ length: times }, (_, i) => ({ key, nth: i + 1, system, input }));
      const same = this.db
        .query(
          `SELECT 1 FROM verdicts v JOIN arms a ON a.id = v.arm JOIN runs r ON r.id = a.run
           WHERE v.input_sha = ? AND v.key = ? AND r.purpose != 'try'`,
        )
        .get(inputSha(system, input), key);
      return { prompt, built, same: !!same, live: this.live(run, conditions, jobs, proxy) };
    })();
    this.launch(planned.live);
    const usd = times * oneCall(this.db, conditions.model).usd;
    return {
      run: id,
      arm: record.armOf(id),
      prompt: { id: planned.prompt.id, name: planned.prompt.name },
      built: planned.built,
      /** Some version was judged on this very input. */
      sameAsBefore: planned.same,
      usd,
      proxy: shown(proxy),
    };
  }

  private live(
    run: { id: string; title: string; purpose: Live['purpose'] },
    conditions: setup.Conditions,
    jobs: record.Job[],
    proxy: string,
  ): Live {
    return {
      run: run.id,
      arm: record.armOf(run.id),
      purpose: run.purpose,
      title: run.title,
      total: jobs.filter((j) => !j.walk).length,
      walk: jobs.some((j) => j.walk) ? { total: jobs.filter((j) => j.walk).length, done: 0, unjudged: 0 } : null,
      done: 0,
      unjudged: 0,
      errors: 0,
      usd: 0,
      conversations: 0,
      status: 'running',
      reason: null,
      proxy: shown(proxy),
      jobs,
      conditions,
      inARow: 0,
      finished: undefined as never,
    };
  }

  private changed(): void {
    for (const listener of this.watchers) listener();
  }

  private count(live: Live): void {
    const found = this.states(live);
    const of = (walk: boolean) => {
      const states = live.jobs.filter((j) => !!j.walk === walk).map((j) => record.stateOf(found, j));
      return {
        done: states.filter((s) => s === 'answered').length,
        unjudged: states.filter((s) => s === 'unjudged').length,
      };
    };
    Object.assign(live, of(false), record.totalsOf(this.db, live.run));
    if (live.walk) live.walk = { total: live.walk.total, ...of(true) };
  }

  private launch(live: Live): Progress {
    // A run taken up again moves to the end, as the newest.
    this.lives.delete(live.run);
    this.lives.set(live.run, live);
    this.count(live);
    const found = this.states(live);
    const todo = live.jobs.filter((j) => record.stateOf(found, j) === 'open');
    const pool = this.pools[engineOf(live.conditions.model)];
    // One call that throws stops the run, but the others under way are waited for and kept.
    const calls = todo.map((job) =>
      pool
        .run(live.purpose === 'try', () => this.judge(live, job))
        .catch((error: unknown) => {
          console.error(error);
          live.reason ??= '程序出错，见服务的输出';
        }),
    );
    live.finished = Promise.all(calls).then(() => this.finish(live));
    this.changed();
    return this.progress().find((p) => p.run === live.run)!;
  }

  /** One Question until it has a judgement or there is no point in asking again now. */
  private async judge(live: Live, job: record.Job): Promise<void> {
    const { model, effort, format } = live.conditions;
    while (!live.reason) {
      if (halted(this.config)) {
        live.reason = HALTED;
        break;
      }
      const reply = await askModel(this.config, { model, effort, system: job.system, input: job.input });
      if (reply.status === 'halted') {
        live.reason = HALTED;
        break;
      }
      const judged = reply.status === 'ok' ? parseAnswers(format, reply.text, job.walk?.ns.length ?? 1) : null;
      if (job.walk) addWalk(this.db, live.run, job, reply, judged);
      else record.addCall(this.db, live.arm, job, reply, judged && judged[0]!);
      this.count(live);
      if (judged) live.inARow = 0;
      else {
        live.errors++;
        live.inARow++;
        const said =
          reply.status === 'ok' ? '返回的格式不对' : reply.text.split('\n').slice(0, 3).join(' ').slice(0, 300);
        if (reply.status === 'quota') live.reason ??= `额度用完了：${said}`;
        else if (live.inARow >= ERRORS_IN_A_ROW) live.reason ??= `连续 ${ERRORS_IN_A_ROW} 次出错：${said}`;
      }
      this.changed();
      // Only a wrong format is asked again at once, and only once; a call that failed waits for the run to be taken up.
      if (reply.status !== 'ok' || record.stateOf(this.states(live), job) !== 'open') break;
    }
    this.changed();
  }

  private finish(live: Live, now = new Date()): Progress {
    this.count(live);
    const open = (c: { total: number; done: number; unjudged: number }) => c.total - c.done - c.unjudged;
    const left = open(live) + (live.walk ? open(live.walk) : 0);
    live.status = left ? 'stopped' : 'done';
    live.reason = left ? (live.reason ?? `有 ${left} 次没跑成，可以接着跑`) : null;
    record.setStatus(this.db, live.run, live.status, live.reason, now);
    if (live.purpose !== 'try') {
      if (!left) record.setOutcome(this.db, live.run, live.purpose);
      freeLock(this.lockFile);
    }
    this.changed();
    return this.progress().find((p) => p.run === live.run)!;
  }
}
