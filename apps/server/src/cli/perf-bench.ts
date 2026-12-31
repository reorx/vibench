/**
 * Measures the Server's reads and its regular checks on a throwaway copy of a database, with the real services: no
 * device, nothing sent out, a listener on this Mac only for the requests it makes itself. How to read it: kb/docs/server-cli.md「量 Server 的读取」.
 *
 *   pnpm perf:bench [--only <text>] [--sql <text>] [--rounds 10] [--json] [--db <database>]
 *   pnpm perf:bench --against <another checkout>     both checkouts in turns on the same copy
 *   pnpm perf:bench --make-copy <file>               only the copy, to measure the same data later with --copy <file>
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { API_VERSION, API_VERSION_HEADER, TUNNEL_VERSION, TUNNEL_VERSION_HEADER } from '@vibench/connection/version';
import { resolveVibenchHome } from '@vibench/home';
import { z } from 'zod';
import { loadConfig } from '../config.ts';
import { openDatabase, openDatabaseReadOnly } from '../db/client.ts';
import {
  deckAttention,
  deckCoordinators,
  deckIssueEvents,
  deckIssues,
  deckProjects,
  deckStats,
} from '../domain/deck/reads.ts';
import { listByProject } from '../domain/issue-views/issue.ts';
import { listRefs } from '../domain/issue-views/refs.ts';
import type { Logger } from '../logger.ts';
import { usage } from '@vibench/perf';
import { type Runtime, createRuntime } from '../runtime.ts';
import { cloneCopy, makeCopy, temporaryDirectory } from './perf-copy.ts';
import { quantile, table } from './table.ts';

/** Not measured: the first rounds compile the code and fill the page cache. */
const WARM_UP = 2;
const MINUTE_MS = 60_000;
const CLOCKS = 'tick coordinators + clocks';

// ---- what runs on the database ----

export interface Statement {
  sql: string;
  runs: number;
  prepares: number;
  prepareMs: number;
  runMs: number;
  rows: number;
}

/** Counts and times every statement of every connection of this process, until stop(). */
export function startMeter() {
  let statements = new Map<string, Statement>();
  const sqlOf = new WeakMap<object, string>();
  const of = (sql: string) => {
    let found = statements.get(sql);
    if (!found) statements.set(sql, (found = { sql, runs: 0, prepares: 0, prepareMs: 0, runMs: 0, rows: 0 }));
    return found;
  };
  const { prepare } = DatabaseSync.prototype;
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string, ...rest: never[]) {
    const at = performance.now();
    const statement = prepare.call(this, sql, ...rest);
    const line = of(sql);
    line.prepareMs += performance.now() - at;
    line.prepares++;
    sqlOf.set(statement, sql);
    return statement;
  };
  const methods = StatementSync.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const originals = (['all', 'get', 'run'] as const).map((name) => [name, methods[name]!] as const);
  for (const [name, original] of originals)
    methods[name] = function (this: object, ...args: unknown[]) {
      const at = performance.now();
      const result = original.apply(this, args);
      const line = of(sqlOf.get(this) ?? '(prepared before the meter)');
      line.runMs += performance.now() - at;
      line.runs++;
      line.rows += Array.isArray(result) ? result.length : result === undefined ? 0 : 1;
      return result;
    };
  return {
    take(): Statement[] {
      const taken = [...statements.values()];
      statements = new Map();
      return taken;
    },
    stop() {
      DatabaseSync.prototype.prepare = prepare;
      for (const [name, original] of originals) methods[name] = original;
    },
  };
}

// ---- what is measured ----

export interface Measured {
  name: string;
  /** Per round: the average of what the statements did, the middle (and the longest) of the times. */
  firstReadMb: number | null;
  queries: number;
  distinct: number;
  prepares: number;
  prepareMs: number;
  runMs: number;
  cpuMs: number;
  p50Ms: number;
  maxMs: number;
  kb: number;
  statements: Statement[];
}

export interface Report {
  rounds: number;
  load: number;
  /** Which Coordinators the names in the cases stand for. */
  coordinators: { label: string; id: string; workers: number; entries: number }[];
  cases: Measured[];
}

/** How the Server's own errors start on stderr: with --against each checkout runs its own perf:bench, old ones too. */
const SERVER_ERROR = 'Server 报错：';

/** The time the copy was made at, as far as its Coordinators know: every run on one copy measures the same work. */
function timeOf(path: string): Date {
  const db = openDatabaseReadOnly(path);
  try {
    const at = db.prepare('SELECT max(at) AS at FROM crd_entries').get()?.at;
    return at ? new Date(String(at)) : new Date();
  } finally {
    db.close();
  }
}

function openRuntime(path: string, now: () => Date): Runtime {
  const config = loadConfig({
    VIBENCH_DISPATCHER_SECRET: 'perf-bench',
    VIBENCH_DB_PATH: path,
    VIBENCH_PORT: '0',
    VIBENCH_ARTIFACT_RETENTION_DAYS: '0',
    VIBENCH_STEP_DETAIL_RETENTION_DAYS: '0',
    VIBENCH_MIGRATION_BACKUP: 'off',
    VIBENCH_UPDATE_CHECK: 'false',
    VIBENCH_AUTO_RESUME: 'false',
  });
  const logger: Logger = {
    info() {},
    warn() {},
    error: (message, fields) => console.error(SERVER_ERROR + message, fields ?? ''),
  };
  return createRuntime({ ...config, relayStateDir: undefined }, { logger, now, agentSessions: { tickMs: 0 } });
}

/** The open Coordinators with the most Workers, the third of them, and the smallest. */
function chooseCoordinators(db: DatabaseSync): Report['coordinators'] {
  const open = db
    .prepare(
      `SELECT c.id,
        (SELECT count(*) FROM crd_workers w WHERE w.coordinator_id = c.id) AS workers,
        (SELECT count(*) FROM crd_entries e WHERE e.coordinator_id = c.id) AS entries
      FROM crd_coordinators c WHERE c.status = 'open' ORDER BY workers DESC, entries DESC, c.id`,
    )
    .all() as { id: string; workers: number; entries: number }[];
  const chosen = [
    { label: 'big', row: open[0] },
    { label: 'mid', row: open.length > 3 ? open[2] : undefined },
    { label: 'small', row: open.length > 1 ? open.at(-1) : undefined },
  ];
  return chosen.flatMap(({ label, row }) => (row ? [{ label, ...row }] : []));
}

/** On a migrated disposable copy only. Each INSERT reads its original rows once, before adding the copies. */
export function grow(db: DatabaseSync, id: string, factor: number) {
  const max = (table: string, key = 'n') =>
    Number(db.prepare(`SELECT max(${key}) AS n FROM ${table} WHERE coordinator_id=?`).get(id)!.n);
  const seq = 'copy_no * ' + max('crd_entries', 'seq');
  const task = 'copy_no * ' + max('crd_tasks');
  const session = (field: string) => `'as_grow_' || copy_no || '_' || "${field}"`;
  const clone = (table: string, replace: Record<string, string>, where = 'coordinator_id=?') => {
    const fields = db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => String(row.name));
    const expressions = fields.map((key) => replace[key] ?? `"${key}"`);
    db.prepare(`WITH RECURSIVE copies(copy_no) AS (SELECT 1 UNION ALL SELECT copy_no+1 FROM copies WHERE copy_no+1 < ?)
      INSERT INTO ${table} SELECT ${expressions.join(',')} FROM ${table} CROSS JOIN copies WHERE ${where}`).run(
      factor,
      id,
    );
  };
  db.exec('PRAGMA temp_store=MEMORY; BEGIN');
  try {
    const sessions =
      '(SELECT session_id FROM crd_worker_sessions WHERE coordinator_id=?2 UNION SELECT session_id FROM crd_router_sessions WHERE coordinator_id=?2)';
    clone('as_replica_sessions', { id: session('id') }, 'id IN ' + sessions);
    clone('as_replica_sync', { session_id: session('session_id') }, 'session_id IN ' + sessions);
    for (const table of ['crd_worker_sessions', 'crd_router_sessions'])
      clone(table, { n: 'n + copy_no * ' + max(table), session_id: session('session_id') });
    clone('crd_entries', {
      seq: 'seq + ' + seq,
      send_id: session('send_id'),
      session_id: session('session_id'),
      input_session: session('input_session'),
    });
    clone('crd_tasks', {
      n: 'n + ' + task,
      parent: 'parent + ' + task,
      created_entry: 'created_entry + ' + seq,
      approval_entry: 'approval_entry + ' + seq,
      depends_on: `(SELECT json_group_array(value + ${task}) FROM json_each(depends_on))`,
    });
    clone('crd_task_notes', { task: 'task + ' + task });
    clone('crd_assignments', { task: 'task + ' + task, entry: 'entry + ' + seq });
    clone('crd_questions', {
      n: 'n + copy_no * ' + max('crd_questions'),
      asked_entry: 'asked_entry + ' + seq,
      proposed_entry: 'proposed_entry + ' + seq,
    });
    db.exec('COMMIT');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}

/** One read over HTTP, as the page makes it: the login, the routing and the JSON are in it, and this end's reading. */
function httpRead(runtime: Runtime, port: number, user: string) {
  const headers = {
    cookie: `vibench_session=${runtime.auth.startLogin(user, null)}`,
    [API_VERSION_HEADER]: String(API_VERSION),
    [TUNNEL_VERSION_HEADER]: String(TUNNEL_VERSION),
  };
  return async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
    if (!response.ok) throw new Error(`GET ${path}: ${response.status}`);
    return await response.text();
  };
}

const AGAIN = '再刷新一次，没有新内容';
const REPLY = '再刷新一次，刚有 Worker 交回';

/** Prime only the application cache. Read identical rows from a second file so this clone stays cold. */
export function primeRefresh(runtime: Runtime, base: string, read: () => unknown) {
  const { db } = runtime;
  const source = openDatabase(base, { backup: false });
  const { select, selectDistinct } = db;
  try {
    db.select = source.select.bind(source);
    db.selectDistinct = source.selectDistinct.bind(source);
    read();
  } finally {
    db.select = select;
    db.selectDistinct = selectDistinct;
    source.$client.close();
  }
}

/** Repeat the last Worker reply on the disposable copy. No device or Agent is involved. */
function nextReply(client: DatabaseSync, id: string) {
  const insert =
    client.prepare(`INSERT INTO crd_entries(coordinator_id,seq,at,kind,"from",links,content,session_id,turn)
    SELECT coordinator_id, (SELECT max(seq)+1 FROM crd_entries WHERE coordinator_id=?), at,kind,"from",links,content,session_id,turn+1
    FROM crd_entries WHERE coordinator_id=? AND kind='worker.turn_end' ORDER BY seq DESC LIMIT 1`);
  return () => insert.run(id, id);
}

function casesOf(
  runtime: Runtime,
  port: number,
  coordinators: Report['coordinators'],
  clock: { advance(ms: number): Date },
) {
  const { db, coordinator, agentSessions, reportRewriter, coordinatorNotices } = runtime;
  const client = db.$client as DatabaseSync;
  const user = client.prepare('SELECT id FROM users LIMIT 1').get()?.id as string | undefined;
  const project = client.prepare('SELECT projectId AS id FROM issues GROUP BY 1 ORDER BY count(*) DESC LIMIT 1').get()
    ?.id as string | undefined;
  const [big] = coordinators;
  const cases: [name: string, run: () => unknown, prepare?: () => void][] = [];
  if (user)
    for (const { id, label } of coordinators)
      cases.push([`GET /api/coordinators/:id (${label})`, () => coordinator.overview(id, user)]);
  if (user) cases.push(['GET /api/coordinators', () => coordinator.list(user)]);
  if (big)
    cases.push(
      ['push coordinator.updated (big)', () => coordinator.updated(big.id)],
      ['GET /api/coordinators/:id/thread (big, latest)', () => coordinator.thread(big.id, { limit: 50 })],
      [
        'GET /api/coordinators/:id/thread (big, older)',
        () => coordinator.thread(big.id, { before: Math.ceil(big.entries / 2), limit: 50 }),
      ],
    );
  cases.push(
    ['GET /api/deck/coordinators', () => deckCoordinators(db)],
    ['GET /api/deck/projects', () => deckProjects(db)],
    ['GET /api/deck/attention', () => deckAttention(db)],
    ['GET /api/deck/issue-events', () => deckIssueEvents(db)],
    ['GET /api/deck/stats', () => deckStats(db)],
  );
  if (project)
    cases.push(
      ['GET /api/deck/issues (open)', () => deckIssues(db, { projectId: project, group: 'open', limit: 50 })],
      ['GET /api/deck/issues (closed)', () => deckIssues(db, { projectId: project, group: 'closed', limit: 50 })],
      ['GET /api/projects/:projectId/issues', () => listByProject(db, project)],
      ['GET /api/projects/:projectId/issues/refs', () => listRefs(db, project)],
    );
  if (user) {
    const read = httpRead(runtime, port, user);
    for (const { id, label } of coordinators)
      if (label !== 'mid') cases.push([`HTTP GET /api/coordinators/:id (${label})`, () => read(`/api/coordinators/${id}`)]);
    cases.push(['HTTP GET /api/deck/stats', () => read('/api/deck/stats')]);
  }
  // The four the Server runs every second (runtime.ts), on the copy: what they write goes with it.
  cases.push(
    ['tick sessions', () => agentSessions.sessions.tick()],
    ['tick work report', () => reportRewriter.tick()],
    ['tick coordinators', () => coordinator.coordinators.tick()],
    [CLOCKS, () => coordinator.coordinators.tick(clock.advance(MINUTE_MS))],
    ['tick notices', () => coordinatorNotices.tick()],
  );
  if (user && big) {
    const refresh = () => coordinator.overview(big.id, user, {});
    cases.push([AGAIN, refresh]);
    if (
      client.prepare("SELECT 1 FROM crd_entries WHERE coordinator_id=? AND kind='worker.turn_end' LIMIT 1").get(big.id)
    )
      cases.push([REPLY, refresh, nextReply(client, big.id)]);
  }
  return cases;
}

/** What it takes to send: an HTTP case answers with the text itself. */
export function bytesOf(result: unknown): number {
  return Buffer.byteLength(typeof result === 'string' ? result : (JSON.stringify(result) ?? ''));
}

async function measure(
  meter: ReturnType<typeof startMeter>,
  name: string,
  run: () => unknown,
  rounds: number,
  prepare?: () => void,
): Promise<Omit<Measured, 'firstReadMb'>> {
  let result: unknown;
  for (let i = 0; i < WARM_UP; i++) result = await run();
  // What the last case left is collected before this one is measured.
  (globalThis as { Bun?: { gc(sync: boolean): void } }).Bun?.gc(true);
  meter.take();
  const samples: Statement[] = [];
  const times: number[] = [];
  const cpuTimes: number[] = [];
  for (let i = 0; i < rounds; i++) {
    // Lets Ctrl-C through.
    await setImmediate();
    if (prepare) {
      // The setup SQL must not be counted as part of the read.
      prepare();
      meter.take();
    }
    const cpu = process.cpuUsage();
    const at = performance.now();
    result = await run();
    times.push(performance.now() - at);
    if (prepare) samples.push(...meter.take());
    const { user, system } = process.cpuUsage(cpu);
    cpuTimes.push((user + system) / 1000);
  }
  const totals = new Map<string, Statement>();
  for (const s of [...samples, ...meter.take()]) {
    const old = totals.get(s.sql);
    if (!old) totals.set(s.sql, s);
    else for (const key of ['runs', 'prepares', 'prepareMs', 'runMs', 'rows'] as const) old[key] += s[key];
  }
  const statements = [...totals.values()];
  const perRound = (of: (statement: Statement) => number) =>
    statements.reduce((sum, statement) => sum + of(statement), 0) / rounds;
  return {
    name,
    queries: perRound((s) => s.runs),
    distinct: statements.length,
    prepares: perRound((s) => s.prepares),
    prepareMs: perRound((s) => s.prepareMs),
    runMs: perRound((s) => s.runMs),
    // Of the whole process: the middle round leaves out the ones the compiler or the collector ran in.
    cpuMs: quantile(cpuTimes, 0.5),
    p50Ms: quantile(times, 0.5),
    maxMs: Math.max(...times),
    kb: bytesOf(result) / 1024,
    statements: statements
      .map((s) => ({
        ...s,
        runs: s.runs / rounds,
        prepares: s.prepares / rounds,
        prepareMs: s.prepareMs / rounds,
        runMs: s.runMs / rounds,
        rows: s.rows / rounds,
      }))
      .sort((a, b) => b.runMs + b.prepareMs - a.runMs - a.prepareMs),
  };
}

/** A new file per case, before either the OS or SQLite has cached this read. Startup is not measured. */
async function firstRead(base: string, name: string, coordinators: Report['coordinators'], start: Date) {
  const dir = mkdtempSync(base + '-case-');
  try {
    const path = join(dir, 'cold.sqlite');
    cloneCopy(base, path);
    let time = start;
    const runtime = openRuntime(path, () => time);
    try {
      const port = name.startsWith('HTTP ') ? (await runtime.listen()).port : 0;
      const cases = casesOf(runtime, port, coordinators, { advance: (ms) => (time = new Date(time.getTime() + ms)) });
      const [, run, prepare] = cases.find(([label]) => label === name)!;
      if (name === AGAIN || name === REPLY) primeRefresh(runtime, base, run);
      prepare?.();
      const before = usage().diskBytes;
      await run();
      const after = usage().diskBytes;
      return before === null || after === null ? null : (after - before) / 1e6;
    } finally {
      await runtime.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Measures on `path` itself, which is migrated and written to: give it a copy. */
export async function bench(
  path: string,
  { rounds, only, cold = true }: { rounds: number; only?: string; cold?: boolean },
): Promise<Report> {
  const start = timeOf(path);
  let time = start;
  const clock = { advance: (ms: number) => (time = new Date(time.getTime() + ms)) };
  const runtime = openRuntime(path, () => time);
  const meter = startMeter();
  try {
    const { port } = await runtime.listen();
    const coordinators = chooseCoordinators(runtime.db.$client as DatabaseSync);
    const cases = casesOf(runtime, port, coordinators, clock).filter(([name]) => !only || name.includes(only));
    const measured: Measured[] = [];
    // Freeze the migrated database once, including its WAL. Cloning the original would repeat the
    // migrations for each read, warming precisely the data we want to measure.
    const base = !cold || usage().diskBytes === null ? null : join(temporaryDirectory(), 'migrated.sqlite');
    if (base) makeCopy(path, base);
    for (const [name, run, prepare] of cases) {
      const firstReadMb = base ? await firstRead(base, name, coordinators, start) : null;
      measured.push({ ...(await measure(meter, name, run, rounds, prepare)), firstReadMb });
    }
    return { rounds, load: loadavg()[0]!, coordinators, cases: measured };
  } finally {
    meter.stop();
    await runtime.close();
  }
}

// Only fixed case labels and numbers leave the measurement. Never serialize Report or its SQL here.
const saved = z.object({
  coordinators: z.array(z.object({ label: z.string(), workers: z.number(), entries: z.number() })),
  cases: z.array(
    z.object({
      name: z.string(),
      queries: z.number(),
      rows: z.number(),
      firstReadMb: z.number().nullable(),
      cpuMs: z.number(),
    }),
  ),
});
type Saved = z.infer<typeof saved>;

export function savedReport(report: Report): Saved {
  return saved.parse({
    coordinators: report.coordinators,
    cases: growthItems(report),
  });
}

function change(a: number, b: number) {
  const delta = a ? +(((b - a) * 100) / a).toFixed(2) : null;
  return `${+a.toFixed(4)}→${+b.toFixed(4)}` + (delta === null ? '' : `（${delta > 0 ? '+' : ''}${delta}%）`);
}

export function compareSaved(before: Saved, after: Saved) {
  const notes: string[] = [];
  const reference: string[] = [];
  const details: string[] = [];
  const metrics = [
    ['queries', '查询'],
    ['rows', '行数'],
    ['firstReadMb', '第一次读 MB'],
    ['cpuMs', 'CPU ms'],
  ] as const;
  for (const item of after.cases) {
    const old = before.cases.find((c) => c.name === item.name);
    if (!old) continue;
    const columns = [];
    for (const [key, label] of metrics) {
      const a = old[key],
        b = item[key];
      if (a === null || b === null) continue;
      const text = label + ' ' + change(a, b);
      columns.push(text);
      // On the same code CPU rose 90% and the amount read with advancing clocks varied by 32%.
      const noisy = key === 'cpuMs' || (key === 'firstReadMb' && item.name === CLOCKS);
      if (b > a && b * 10 >= a * 13) {
        const list = noisy ? reference : notes;
        list.push(item.name + ' ' + text);
      }
    }
    details.push(item.name + '  ' + columns.join('  '));
  }
  if (!notes.length) notes.push(details.length ? '可判断的指标没有一项增加 30% 或更多' : '没有共同项目');
  else notes.unshift('增加 30% 或更多');
  if (reference.length) notes.push('仅供参考：' + reference.join('，'));
  for (const { name } of after.cases) if (!before.cases.some((c) => c.name === name)) notes.push('新增 ' + name);
  for (const { name } of before.cases) if (!after.cases.some((c) => c.name === name)) notes.push('缺少 ' + name);
  for (const c of after.coordinators) {
    const old = before.coordinators.find((item) => item.label === c.label);
    if (old) notes.push(`${c.label} 记录 ${change(old.entries, c.entries)}，Worker ${change(old.workers, c.workers)}`);
  }
  return { summary: notes.join('；'), details: details.join('\n') };
}

type GrowthItem = Pick<Measured, 'name' | 'queries' | 'p50Ms' | 'cpuMs'> & { rows: number };
function growthItems(report: Report): GrowthItem[] {
  return report.cases.map((c) => ({ ...c, rows: c.statements.reduce((sum, s) => sum + s.rows, 0) }));
}

export function growthReport(before: GrowthItem[], after: GrowthItem[], factor: number) {
  const size = factor === 3 ? '三倍' : factor + ' 倍';
  const lines = [['读取', '指标', '现在', size, '倍数']];
  const alerts: string[] = [];
  for (const item of after) {
    const old = before.find((c) => c.name === item.name);
    if (!old) continue;
    for (const [key, label] of [
      ['queries', '查询'],
      ['rows', '行数'],
      ['p50Ms', '用时 ms'],
      ['cpuMs', 'CPU ms'],
    ] as const) {
      const a = old[key],
        b = item[key];
      const ratio = a ? (b / a).toFixed(2) : '—';
      const flag = key !== 'cpuMs' && b > 0 && b >= 2 * a;
      const show = (n: number) => String(+n.toFixed(3));
      lines.push([item.name, label, show(a), show(b), ratio + (flag ? ' *' : '')]);
      if (flag) alerts.push(`${item.name} ${label} ${show(a)}→${show(b)}` + (a ? `（${ratio} 倍）` : ''));
    }
  }
  return { summary: size + '数据：' + (alerts.join('，') || '没有指标达到两倍'), details: table(lines) };
}

// ---- the command ----

const ms = (value: number) => value.toFixed(value < 10 ? 2 : 1);
const count = (value: number) => String(Math.round(value));

export function printReport(report: Report, sql?: string): string {
  const lines = [
    report.coordinators.map((c) => `${c.label}: ${c.id}，${c.workers} 个 Worker，${c.entries} 条`).join('\n'),
    `每项先热身 ${WARM_UP} 轮，再量 ${report.rounds} 轮；次数和毫秒数都是每轮的，CPU 取中位。1 分钟负载 ${report.load.toFixed(1)}`,
    '',
    table([
      [
        '',
        '查询',
        'SQL 种数',
        'CPU ms',
        '中位 ms',
        '最长 ms',
        'prepare 次数',
        'prepare ms',
        '执行 ms',
        'KB',
        '第一次读 MB',
      ],
      ...report.cases.map((c) => [
        c.name,
        count(c.queries),
        count(c.distinct),
        ms(c.cpuMs),
        ms(c.p50Ms),
        ms(c.maxMs),
        count(c.prepares),
        ms(c.prepareMs),
        ms(c.runMs),
        c.kb.toFixed(1),
        c.firstReadMb?.toFixed(1) ?? '-',
      ]),
    ]),
  ];
  for (const { name, statements } of sql ? report.cases.filter((c) => c.name.includes(sql)) : []) {
    const costly = statements.slice(0, 15);
    const numbers = table([
      ['次数', 'prepare ms', '执行 ms', '行'],
      ...costly.map((s) => [count(s.runs), ms(s.prepareMs), ms(s.runMs), count(s.rows)]),
    ]).split('\n');
    lines.push('', `${name} 最贵的语句`, ...numbers.map((line, i) => (i ? `${line}  ${shortSql(costly[i - 1]!.sql)}` : line)));
  }
  return lines.join('\n');
}

function shortSql(sql: string): string {
  return sql
    .replace(/\s+/g, ' ')
    .replace(/select .*? from/i, 'select … from')
    .slice(0, 240);
}

/** The middle of each number over the runs of one checkout. */
function middle(reports: Report[], name: string, of: (c: Measured) => number): number {
  return quantile(
    reports.flatMap((r) => r.cases.filter((c) => c.name === name).map(of)),
    0.5,
  );
}

export function printComparison(before: Report[], after: Report[]): string {
  const names = after[0]!.cases.map((c) => c.name).filter((name) => before[0]!.cases.some((c) => c.name === name));
  const columns: [string, (c: Measured) => number, (value: number) => string][] = [
    ['查询', (c) => c.queries, count],
    ['CPU ms', (c) => c.cpuMs, ms],
    ['中位 ms', (c) => c.p50Ms, ms],
  ];
  // Older checkouts do not report physical reads.
  if ([...before, ...after].every((report) => report.cases.every((c) => c.firstReadMb != null)))
    columns.push(['第一次读 MB', (c) => c.firstReadMb!, (value) => value.toFixed(1)]);
  const loads = [...before, ...after].map((r) => r.load);
  return [
    `两边交替各跑 ${after.length} 次，每个数取 ${after.length} 次的中位。1 分钟负载 ${Math.min(...loads).toFixed(1)}–${Math.max(...loads).toFixed(1)}`,
    '',
    table([
      ['', ...columns.flatMap(([title]) => [`${title} 前`, '后', '后/前'])],
      ...names.map((name) => [
        name,
        ...columns.flatMap(([, of, print]) => {
          const [a, b] = [middle(before, name, of), middle(after, name, of)];
          return [print(a), print(b), a ? (b / a).toFixed(2) : '-'];
        }),
      ]),
    ]),
  ].join('\n');
}

/** Only one at a time on this Mac: two would spoil each other's times. SQLite's lock goes with its process. */
async function waitForTurn(): Promise<void> {
  const lock = new DatabaseSync(join(tmpdir(), 'vibench-perf-bench.lock'));
  process.on('exit', () => lock.close());
  for (let tries = 0; !takes(lock); tries++) {
    if (tries === 0) console.error('另一个 perf:bench 正在跑，等它结束……');
    // Not SQLite's own waiting: that holds the thread, and Ctrl-C with it.
    await setTimeout(500);
  }
}

function takes(lock: DatabaseSync): boolean {
  try {
    lock.exec('BEGIN EXCLUSIVE');
    return true;
  } catch (error) {
    if (/locked|busy/i.test(String(error))) return false;
    throw error;
  }
}

/**
 * One run of a checkout's own perf:bench on a clone of the copy. It ends with this process, also by Ctrl-C. Work that
 * failed is work not measured: a checkout older than the copy's tables would look fast.
 */
async function runCheckout(checkout: string, copy: string, options: string[]): Promise<Report> {
  const server = join(checkout, 'apps', 'server');
  const running = promisify(execFile)(
    process.execPath,
    [join(server, 'src', 'cli', 'perf-bench.ts'), '--copy', copy, '--json', ...options],
    { cwd: server, env: { ...process.env, VIBENCH_PERF_BENCH_TURN: '1' }, maxBuffer: 1 << 28 },
  );
  const stop = () => void running.child.kill();
  process.on('exit', stop);
  try {
    const { stdout, stderr } = await running;
    const at = stderr.indexOf(SERVER_ERROR);
    if (at >= 0) {
      const errors = stderr.split(SERVER_ERROR).length - 1;
      throw new Error(
        `${checkout} 量的时候 Server 报错 ${errors} 次，有的检查没做完，读数不能比较，已停下。最先的报错：\n${stderr.slice(at, at + 2000)}`,
      );
    }
    return JSON.parse(stdout) as Report;
  } finally {
    process.off('exit', stop);
  }
}

async function compare(checkout: string, copy: string, options: string[]) {
  const own = resolve(import.meta.dirname, '..', '..', '..', '..');
  const before: Report[] = [];
  const after: Report[] = [];
  for (let i = 0; i < 3; i++) {
    before.push(await runCheckout(checkout, copy, options));
    after.push(await runCheckout(own, copy, options));
    console.error(`跑完第 ${i + 1} 次，共 3 次`);
  }
  return { before, after };
}

async function measureGrowth(path: string, report: Report, factor: number, only?: string) {
  const big = report.coordinators[0];
  if (!big) return { summary: '跳过放大，没有打开的 Coordinator', details: '' };
  const { $client } = openDatabase(path, { backup: false, logger: { info() {}, warn() {}, error() {} } });
  try {
    grow($client, big.id, factor);
    $client.exec('PRAGMA journal_mode=DELETE');
  } finally {
    $client.close();
  }
  const larger = await bench(path, { rounds: report.rounds, only, cold: false });
  return growthReport(growthItems(report), growthItems(larger), factor);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      db: { type: 'string' },
      save: { type: 'string' },
      grow: { type: 'string' },
      compare: { type: 'string' },
      copy: { type: 'string' },
      'make-copy': { type: 'string' },
      against: { type: 'string' },
      only: { type: 'string' },
      sql: { type: 'string' },
      rounds: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  // Against another checkout there are three runs of each.
  const rounds = Number(values.rounds ?? (values.against ? 5 : 10));
  if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('--rounds 需要正整数');
  const factor = Number(values.grow);
  if (
    values.grow !== undefined &&
    (!Number.isSafeInteger(factor) || factor < 2 || values.against || values['make-copy'])
  )
    throw Error('--grow 需要至少为 2 的整数，不能和 --against、--make-copy 一起用');
  const source = values.db ?? join(resolveVibenchHome(process.env, homedir()), 'data', 'vibench.sqlite');
  if ((values.save || values.compare) && (values.against || values['make-copy']))
    throw Error('--save、--compare 不能和 --against、--make-copy 一起用');
  if (values['make-copy']) {
    makeCopy(source, resolve(values['make-copy']));
    console.log(`副本在 ${resolve(values['make-copy'])}。里面是真实数据，用完请删掉。`);
    return;
  }
  const against = values.against && resolve(values.against);
  if (against && !existsSync(join(against, 'apps', 'server', 'src', 'cli', 'perf-bench.ts')))
    throw new Error(`${against} 里没有 perf:bench，先把 master 合进去`);
  if (!process.env.VIBENCH_PERF_BENCH_TURN) await waitForTurn();
  const directory = temporaryDirectory();
  const path = join(directory, 'copy.sqlite');
  if (values.copy) cloneCopy(resolve(values.copy), path);
  else makeCopy(source, path);
  if (against) {
    const options = ['--rounds', String(rounds), ...(values.only ? ['--only', values.only] : [])];
    const { before, after } = await compare(against, path, options);
    console.log(values.json ? JSON.stringify({ before, after }) : printComparison(before, after));
    return;
  }
  const larger = join(directory, 'larger.sqlite');
  if (factor) cloneCopy(path, larger);
  const only = values.only ?? values.sql;
  const report = await bench(path, { rounds, only });
  if (factor || values.save || values.compare) {
    const current = savedReport(report);
    if (values.save) writeFileSync(values.save, JSON.stringify(current, null, 2) + '\n', { flag: 'wx' });
    const comparison = values.compare
      ? compareSaved(saved.parse(JSON.parse(readFileSync(values.compare, 'utf8'))), current)
      : undefined;
    if (factor) {
      const result = await measureGrowth(larger, report, factor, only);
      console.log(
        values.json
          ? JSON.stringify({ ...comparison, growth: result.summary, growthDetails: result.details })
          : [comparison?.summary, comparison?.details, result.summary, result.details].filter(Boolean).join('\n'),
      );
      return;
    }
    if (comparison)
      return console.log(values.json ? JSON.stringify(comparison) : comparison.summary + '\n' + comparison.details);
    if (values.json) return console.log(JSON.stringify(current));
  }
  console.log(values.json ? JSON.stringify(report) : printReport(report, values.sql));
}

if (import.meta.main) {
  try {
    await main();
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
