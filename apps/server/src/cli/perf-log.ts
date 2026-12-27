/**
 * What the installed Server's own log says about its speed: the time of every route, and the stalls of its main
 * thread. Only reads ~/.vibench/logs/server.log*. How to read it: kb/docs/server-cli.md「看 Server 的日志」.
 *
 *   pnpm perf:log [--since <time>] [--until <time>] [--all] [--json] [--logs <directory>]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveVibenchHome } from '@vibench/home';
import { API_ROUTES } from '../http/api-contract.ts';
import type { StallLine } from '@vibench/perf';
import { quantile, table } from './table.ts';
export { readRecords } from '@vibench/perf';
export { summary, errors, hour, day } from '../../../../packages/perf/src/summary.ts';

export interface LogLine {
  at: number;
  message: string;
  fields: Record<string, unknown>;
}

interface Access {
  at: number;
  /** The method and the route without IDs. */
  route: string;
  ms: number;
  /** How the request came: the browser entrance, or the tunnel of a phone or another computer. */
  tunnel: boolean;
  fields: Record<string, unknown>;
}

export interface RouteTimes {
  route: string;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  totalMs: number;
}

export interface TunnelTimes extends RouteTimes {
  handleP50: number;
  gzipP50: number;
  kbP50: number;
  cut: number;
}

export interface Stall {
  at: number;
  ms: number;
  /** Who ran, or for an inferred one, who waited. */
  names: string[];
}

export interface LogReport {
  from: number;
  to: number;
  web: RouteTimes[];
  tunnel: TunnelTimes[];
  /** The Server's own lines (src/stalls.ts), with what each name took in all of them. */
  recorded: { stalls: Stall[]; byName: { name: string; stalls: number; ms: number }[] };
  /** From the access lines, also in logs from before the Server wrote its own. */
  inferred: Stall[];
}

/** One line of server.log: launchd's time, then the logger's JSON. Anything else (a stack trace) is skipped. */
export function parseLine(line: string): LogLine | undefined {
  const start = line.indexOf('{');
  if (start < 0) return undefined;
  try {
    const { ts, message, level: _, ...fields } = JSON.parse(line.slice(start)) as Record<string, unknown>;
    const at = Date.parse(String(ts));
    return Number.isNaN(at) ? undefined : { at, message: String(message), fields };
  } catch {
    return undefined;
  }
}

const patterns = API_ROUTES.map(({ method, path }) => ({ method: String(method), path, parts: path.split('/') }));
const known = new Map<string, string>();

/** The route of a path in an access line; the one with the fewest parameters when several match. */
export function routeOf(method: string, path: string): string {
  const key = `${method} ${path}`;
  let route = known.get(key);
  if (!route) known.set(key, (route = `${method} ${patternOf(method, path)}`));
  return route;
}

function patternOf(method: string, path: string): string {
  if (path.startsWith('/assets/')) return '/assets/*';
  if (!path.startsWith('/api/')) return '（页面）';
  const parts = path.split('/');
  const parameters = (pattern: string[]) => pattern.filter((part) => part.startsWith(':')).length;
  const [found] = patterns
    .filter(
      (p) =>
        p.method === method &&
        p.parts.length === parts.length &&
        p.parts.every((part, i) => part.startsWith(':') || part === parts[i]),
    )
    .sort((a, b) => parameters(a.parts) - parameters(b.parts));
  // Not in the contract any more: its IDs would make a route of each.
  return found?.path ?? parts.map((part) => (/^[a-z]+_[0-9A-Za-z]{8,}$/.test(part) ? ':id' : part)).join('/');
}

export function accessOf({ at, message, fields }: LogLine): Access | undefined {
  if ((message !== 'web' && message !== 'tunnel') || typeof fields.access !== 'string') return undefined;
  const [, method, path, ms] = /^(\S+) (.+) \S+ (\d+)ms(?: \S+)?$/.exec(fields.access) ?? [];
  // A push channel is open for hours: its time says nothing.
  if (!method || !path || path.endsWith('/stream')) return undefined;
  const tunnel = message === 'tunnel';
  return { at, route: tunnel ? `${method} ${path}` : routeOf(method, path), ms: Number(ms), tunnel, fields };
}

function timesOf(accesses: Access[]): { times: RouteTimes; accesses: Access[] }[] {
  const byRoute = Map.groupBy(accesses, (access) => access.route);
  return [...byRoute]
    .map(([route, own]) => {
      const ms = own.map((access) => access.ms);
      const times: RouteTimes = {
        route,
        count: ms.length,
        p50: quantile(ms, 0.5),
        p95: quantile(ms, 0.95),
        p99: quantile(ms, 0.99),
        max: ms.reduce((a, b) => Math.max(a, b), 0),
        totalMs: ms.reduce((a, b) => a + b, 0),
      };
      return { times, accesses: own };
    })
    .sort((a, b) => b.times.totalMs - a.times.totalMs);
}

function tunnelTimes({ times, accesses }: { times: RouteTimes; accesses: Access[] }): TunnelTimes {
  const middle = (key: string) =>
    quantile(
      accesses.map(({ fields }) => Number(fields[key] ?? 0)),
      0.5,
    );
  return {
    ...times,
    handleP50: middle('handleMs'),
    gzipP50: middle('gzipMs'),
    kbP50: middle('bytes') / 1024,
    cut: accesses.filter(({ fields }) => fields.cut).length,
  };
}

/**
 * Stalls as the access lines show them: a while without any line, then several at once, of requests that had waited.
 * The way the numbers in kb/plans/2026-12-22-server-speed.md were counted; keep it, or they compare to nothing.
 */
function inferStalls(lines: LogLine[], accesses: Map<LogLine, Access>): Stall[] {
  const stalls: Stall[] = [];
  for (let i = 1; i < lines.length; i++) {
    const { at } = lines[i]!;
    const gap = at - lines[i - 1]!.at;
    if (gap < 700 || gap > 40_000) continue;
    const waited = lines
      .slice(i, i + 40)
      .filter((line) => line.at - at < 80)
      .flatMap((line) => accesses.get(line) ?? [])
      .filter(({ ms }) => ms >= 400);
    if (!waited.length) continue;
    // No longer than the gap: one of them may have waited for a device before.
    const ms = Math.min(gap, Math.max(...waited.map((access) => access.ms)));
    stalls.push({ at, ms, names: [...new Set(waited.map((access) => access.route))] });
  }
  return stalls;
}

function recordedStalls(lines: LogLine[]): LogReport['recorded'] {
  const found = lines
    .filter((line) => line.message === 'main thread stalled')
    .map((line) => ({ at: line.at, line: line.fields as unknown as StallLine }));
  const byName = new Map<string, { name: string; stalls: number; ms: number }>();
  const add = (name: string, ms: number) => {
    const total = byName.get(name) ?? { name, stalls: 0, ms: 0 };
    byName.set(name, { name, stalls: total.stalls + 1, ms: total.ms + ms });
  };
  for (const { line } of found) {
    for (const { name, ms } of line.work) add(name, ms);
    // Up to 100 ms of it is the idle time before.
    if (line.unnamedMs > 100) add('（没有名字）', line.unnamedMs);
  }
  return {
    stalls: found.map(({ at, line }) => ({
      at,
      ms: line.ms,
      names: [
        [
          `CPU ${line.cpuMs}ms`,
          ...(line.diskReadMb == null ? [] : [`读盘 ${line.diskReadMb} MB`]),
          ...(line.coreWaitMs == null ? [] : [`等 CPU ${line.coreWaitMs}ms`]),
          `换页 ${line.pageReads}，负载 ${line.load}`,
        ].join('，'),
        ...line.work.map(({ name, ms, count }) => `${name} ${ms}ms${count > 1 ? ` ×${count}` : ''}`),
        ...(line.unnamedMs > 100 ? [`没有名字 ${line.unnamedMs}ms`] : []),
      ],
    })),
    byName: [...byName.values()].sort((a, b) => b.ms - a.ms),
  };
}

export function readReport(lines: LogLine[]): LogReport {
  const sorted = lines.toSorted((a, b) => a.at - b.at);
  const accesses = new Map(
    sorted.flatMap((line) => {
      const access = accessOf(line);
      return access ? [[line, access] as const] : [];
    }),
  );
  const all = [...accesses.values()];
  return {
    from: sorted[0]?.at ?? 0,
    to: sorted.at(-1)?.at ?? 0,
    web: timesOf(all.filter((access) => !access.tunnel)).map(({ times }) => times),
    tunnel: timesOf(all.filter((access) => access.tunnel)).map(tunnelTimes),
    recorded: recordedStalls(sorted),
    inferred: inferStalls(sorted, accesses),
  };
}

// ---- the command ----

const local = (at: number) => new Date(at).toLocaleString('sv-SE');
const BUCKETS: [string, number][] = [
  ['0.25–0.4 秒', 250],
  ['0.4–1 秒', 400],
  ['1–2 秒', 1000],
  ['2–5 秒', 2000],
  ['5 秒以上', 5000],
];

function spread(stalls: Stall[], hours: number): string {
  const counts = BUCKETS.map(([label, from], i) => {
    const to = BUCKETS[i + 1]?.[1] ?? Infinity;
    return [label, stalls.filter(({ ms }) => ms >= from && ms < to).length] as const;
  });
  const seconds = stalls.filter(({ ms }) => ms >= 1000).length;
  const long = stalls.filter(({ ms }) => ms >= 400).length;
  return [
    `0.4 秒以上 ${long} 次，每小时 ${(long / hours).toFixed(1)} 次`,
    `1 秒以上 ${seconds} 次，每小时 ${(seconds / hours).toFixed(1)} 次`,
    ...counts.filter(([, n]) => n).map(([label, n]) => `${label} ${n} 次`),
  ].join('；');
}

function longest(stalls: Stall[]): string[] {
  return stalls
    .toSorted((a, b) => b.ms - a.ms)
    .slice(0, 10)
    .map(({ at, ms, names }) => `  ${local(at)}  ${(ms / 1000).toFixed(1)} 秒  ${names.slice(0, 6).join('；')}`);
}

export function printReport(report: LogReport, all: boolean): string {
  const hours = Math.max((report.to - report.from) / 3_600_000, 1 / 60);
  const shown = <T>(rows: T[]) => (all ? rows : rows.slice(0, 20));
  const times = (r: RouteTimes) => [
    r.route,
    ...[r.count, r.p50, r.p95, r.p99, r.max].map(String),
    (r.totalMs / 1000).toFixed(1),
  ];
  const head = ['次数', 'p50 ms', 'p95 ms', 'p99 ms', '最长 ms', '总共 秒'];
  const lines = [
    `${local(report.from)} 到 ${local(report.to)}，${hours.toFixed(1)} 小时`,
    '',
    `本机入口的请求，按总耗时排（${shown(report.web).length}/${report.web.length} 个接口，推送通道不算）`,
    table([['', ...head], ...shown(report.web).map(times)]),
  ];
  if (report.tunnel.length)
    lines.push(
      '',
      `经隧道来的请求（${shown(report.tunnel).length}/${report.tunnel.length} 个接口），用时算到发完`,
      table([
        ['', ...head, '处理 p50', '压缩 p50', 'KB p50', '没发完'],
        ...shown(report.tunnel).map((r) => [
          ...times(r),
          String(r.handleP50),
          String(r.gzipP50),
          r.kbP50.toFixed(1),
          String(r.cut),
        ]),
      ]),
    );
  const { stalls, byName } = report.recorded;
  lines.push('', `主线程停顿，Server 自己记的：${stalls.length ? spread(stalls, hours) : '没有'}`);
  if (stalls.length)
    lines.push(
      table([
        ['', '出现在几次停顿里', '共 秒'],
        ...shown(byName).map((n) => [n.name, String(n.stalls), (n.ms / 1000).toFixed(1)]),
      ]),
      '最长的几次',
      ...longest(stalls),
    );
  lines.push('', `主线程停顿，从请求的时间推断：${report.inferred.length ? spread(report.inferred, hours) : '没有'}`);
  if (report.inferred.length) lines.push('最长的几次，和当时在等的请求', ...longest(report.inferred));
  return lines.join('\n');
}

function timeOption(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const at = Date.parse(value);
  if (Number.isNaN(at)) throw new Error(`--${name} 需要一个时间，例如 2026-12-22T14:00`);
  return at;
}

function main(): void {
  const { values } = parseArgs({
    options: {
      logs: { type: 'string' },
      since: { type: 'string' },
      until: { type: 'string' },
      all: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const directory = values.logs ?? join(resolveVibenchHome(process.env, homedir()), 'logs');
  const since = timeOption('since', values.since, -Infinity);
  const until = timeOption('until', values.until, Infinity);
  const lines = readdirSync(directory)
    .filter((name) => /^server\.log(\.\d+)?$/.test(name))
    .flatMap((name) => readFileSync(join(directory, name), 'utf8').split('\n'))
    .flatMap((line) => parseLine(line) ?? [])
    .filter(({ at }) => at >= since && at <= until);
  if (!lines.length) throw new Error(`${directory} 里没有这段时间的日志`);
  const report = readReport(lines);
  console.log(values.json ? JSON.stringify(report) : printReport(report, values.all));
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
