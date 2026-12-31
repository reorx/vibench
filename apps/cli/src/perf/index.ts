import { SESSION_CLI as CLI } from '../display-command.ts';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { API_ROUTES } from '@vibench/server/src/http/api-contract.ts';
import { quantile } from '@vibench/server/src/cli/table.ts';
import { resolveVibenchHome } from '@vibench/home';
import {
  accessOf,
  day,
  errors,
  hour,
  parseLine,
  readRecords,
  summary,
  type LogLine,
} from '@vibench/server/src/cli/perf-log.ts';
import { readCaptures } from './captures.ts';
import type { Capture, Legacy } from '../../../../packages/perf/src/summary.ts';
import type { Readings } from '../../../../packages/perf/src/targets.ts';
import type { MinuteRecord, PerfRecord, StallRecord } from '../../../../packages/perf/src/types.ts';
import { adminPaths, adminHome } from '../admin/home.ts';
import { COMPILED } from '../version.ts';
import { CliError } from '../client.ts';
import { render } from './report.ts';
import { duration, frames, milliseconds, record } from './record.ts';
import { memory } from './memory.ts';

const usage = [
  `${CLI} perf [slow [编号] | compare [版本 [版本]] | errors | report [--open]] [--since 32h|7d|30d|时间] [--until 时间] [--json]`,
  `${CLI} perf record [--device [设备ID]] [--seconds 30] [--json]`,
  `${CLI} perf memory [--device [设备ID]] [--json]`,
].join('\n');
const commands = ['', 'slow', 'compare', 'errors', 'report', 'record', 'memory'];
const empty = '这一版还没有记录';

const routes = new Set<string>(API_ROUTES.map((r) => r.method + ' ' + r.path));
function oldName(name: string) {
  return routes.has(name) || /^(tick|push) [a-z. ]+$/.test(name) ? name : '其他操作';
}
function oldRows(lines: LogLine[], cut: number) {
  const rows: (Legacy | StallRecord)[] = [];
  for (const line of lines) {
    if (line.at >= cut) continue;
    const base = { at: line.at, v: '旧日志', source: 'server' } as const;
    const a = accessOf(line);
    rows.push({ ...base, kind: 'legacy', web: !a?.tunnel, name: a ? oldName(a.route) : '', ms: a?.ms ?? 0 });
    if (line.message === 'main thread stalled' && Array.isArray(line.fields.work)) {
      const f = line.fields;
      rows.push({
        ...base,
        kind: 'stall',
        ms: Number(f.ms),
        cpuMs: Number(f.cpuMs),
        pageReads: Number(f.pageReads),
        work: (f.work as StallRecord['work']).map((w) => ({ name: oldName(w.name), count: w.count, ms: w.ms })),
        coreWaitMs: typeof f.coreWaitMs === 'number' ? f.coreWaitMs : null,
        diskReadMb: typeof f.diskReadMb === 'number' ? f.diskReadMb : null,
        stack: null,
        load: 0,
        unnamedMs: 0,
        open: [],
        sql: [],
      });
    }
  }
  return rows;
}
type Agent = {
  values: Readings;
  missingPiRequests?: number;
  writeMs?: number;
  escapes?: { escaped: number; total: number } | null;
};
function startOfRecords(rows: PerfRecord[], to: number) {
  return (
    rows.find((r) => r.source === 'server' && (r.kind === 'minute' || r.kind === 'stall' || r.kind === 'stallHit'))
      ?.at ?? to
  );
}

function describe(c: ReturnType<typeof summary>['coverage']) {
  const legacy = c.legacyHours ? '，另有旧日志 ' + num(c.legacyHours) + ' 小时' : '';
  const note = c.sampled ? '。旧版只抽样记录不足一秒的停顿，可能漏计，睡醒后时间也可能偏移。' : '';
  return (
    '超标停顿 ' + c.stalls + ' 次，覆盖 ' + c.minutes + ' 分钟' + legacy + '，合计 ' + num(c.hours) + ' 小时' + note
  );
}

export function aggregate(
  rows: PerfRecord[],
  lines: LogLine[],
  from: number,
  to: number,
  agent?: Agent,
  captures: Capture[] = [],
) {
  const cut = startOfRecords(rows, to);
  const all = [...oldRows(lines, cut), ...rows].sort((a, b) => a.at - b.at);
  const data = summary(all, from, to, agent?.values, captures);
  return {
    ...data,
    coverageText: describe(data.coverage),
    versions: data.versions.map((v) => ({ ...v, coverageText: describe(v.coverage) })),
    targets: data.targets.map((t) =>
      t.key === 'request' && agent?.missingPiRequests
        ? {
            ...t,
            missingPiRequests: agent.missingPiRequests,
            name: t.name + '（' + agent.missingPiRequests + ' 个 Pi 未记录请求时间）',
          }
        : t,
    ),
    writeMs: agent?.writeMs,
    escapes: agent?.escapes,
    errors: errors(
      rows.filter((r): r is MinuteRecord => r.kind === 'minute'),
      to,
    ),
  };
}
export type Data = ReturnType<typeof aggregate>;

type Start = { agent: string; role: string; situation: string; ready: number; request?: number };

// Pool individual samples, never the medians of differently sized groups.
export function workerReadings(starts: Start[]) {
  let missingPiRequests = 0;
  const ready: number[] = [],
    request: number[] = [];
  for (const s of starts) {
    if (s.role !== 'worker' || s.situation !== 'new') continue;
    if (s.agent === 'codex' || s.agent === 'pi') ready.push(s.ready);
    if (s.agent === 'pi' && s.request == null) missingPiRequests++;
    if ((s.agent === 'claude' || s.agent === 'pi') && s.request != null) request.push(s.request);
  }
  const values: Readings = {};
  if (ready.length) values.ready = { n: ready.length, value: quantile(ready, 0.5) };
  if (request.length) values.request = { n: request.length, value: quantile(request, 0.5) };
  return { values, missingPiRequests };
}

async function measureAgents(root: string, from: number, to: number) {
  const { database: db, logs } = adminPaths(root);
  const log = join(logs, 'dispatcher.log');
  const { measure, measureDispatcher, deviceStorePaths } = await import(
    '@vibench/server/src/cli/agent-latency.ts' as string
  );
  const agent: Agent = { values: {} };
  function add(key: keyof Readings, s?: { p50: number; n: number } | null) {
    if (s) agent.values[key] = { value: s.p50, n: s.n };
  }
  add('connect', measureDispatcher(log, (at: number) => at >= to - 7 * day && at < to).connected);
  if (!existsSync(db)) return agent;
  const deviceDbs = deviceStorePaths({ VIBENCH_HOME: root }).paths;
  const report = measure({ db, log, deviceDbs }, { since: from, until: to }, (starts: Start[]) => {
    const workers = workerReadings(starts);
    Object.assign(agent.values, workers.values);
    agent.missingPiRequests = workers.missingPiRequests;
  });
  add('dispatch', report.router.open);
  agent.writeMs = report.router.writeArgs?.p50;
  agent.escapes = report.router.escapes;
  return agent;
}

const num = (n: number) => Number(n.toFixed(2));
export function output(data: Data, cmd: string, args: string[], json: boolean, file = '') {
  if (cmd === 'report') return json ? JSON.stringify({ file }) : file;
  if (cmd === 'slow') {
    const list = args.length ? data.slow.filter((r) => r.number === Number(args[0])) : data.slow;
    if (args.length && !list.length) throw new CliError('没有这一条慢操作');
    if (json) return JSON.stringify(args.length ? list[0] : list);
    return (
      list
        .map((r) =>
          [
            r.number +
              '. ' +
              new Date(r.at).toLocaleString('sv-SE') +
              ' ' +
              r.source +
              ' ' +
              r.name +
              ' ' +
              milliseconds(r.ms) +
              ' 毫秒',
            ...(args.length
              ? [...r.parts, ...r.work].map((p) => '  ' + p.name + ' ' + milliseconds(p.ms) + ' 毫秒')
              : []),
            ...(args.length
              ? r.samples.flatMap((s) => [
                  '  停顿 ' + milliseconds(s.ms) + ' 毫秒，发现于 ' + new Date(s.at).toLocaleString('sv-SE'),
                  ...frames(s.stack).map((line) => '    ' + line),
                ])
              : []),
          ].join('\n'),
        )
        .join('\n') || empty
    );
  }
  if (cmd === 'compare') {
    const selected = args.length
      ? [...new Set([args[0], args[1] ?? data.versions.at(-1)?.v])]
      : data.versions.slice(-2).map((v) => v.v);
    const list = selected.flatMap((v) => data.versions.find((r) => r.v === v) ?? []);
    if (args.length && list.length !== selected.length) throw new CliError('这段时间没有指定版本的记录');
    return json
      ? JSON.stringify(list)
      : list
          .map(
            (r) =>
              r.v +
              '　' +
              r.requests +
              ' 次请求　每千次卡住 ' +
              (r.stallPer1000 == null ? '—' : num(r.stallPer1000)) +
              ' 秒　刷新中位 ' +
              (r.values.refresh?.approx ? '分档上界 ' : '') +
              (r.values.refresh?.value == null ? '—' : milliseconds(r.values.refresh.value)) +
              ' 毫秒　' +
              r.coverageText,
          )
          .join('\n') || empty;
  }
  if (cmd === 'errors')
    return json
      ? JSON.stringify(data.errors)
      : data.errors
          .map((r) =>
            [
              r.source,
              r.operation,
              r.name,
              r.message,
              r.code,
              r.count + ' 次',
              r.rate === null ? '比例未知' : num(100 * r.rate) + '%',
              r.status,
            ].join(' '),
          )
          .join('\n') || empty;
  const { title, targets, from, to, pages, writeMs, escapes } = data;
  if (json)
    return JSON.stringify({
      title,
      targets,
      from,
      to,
      pages,
      writeMs,
      escapes,
      coverage: data.coverage,
      coverageText: data.coverageText,
    });
  return [
    title,
    data.coverageText,
    ...targets.map(
      (t) =>
        t.name +
        '　' +
        (t.approx ? '分档上界 ' : '') +
        (t.value == null ? '—' : t.unit === '毫秒' ? milliseconds(t.value) : num(t.value)) +
        ' / ' +
        t.limit +
        ' ' +
        t.unit +
        '　' +
        t.status,
    ),
    ...pages.map((p) => p.name + '　' + p.n + ' 次，平均 ' + milliseconds(p.ms) + ' 毫秒'),
  ].join('\n');
}
function logsBefore(dir: string, from: number, to: number) {
  if (!existsSync(dir) || from >= to) return [];
  const list: LogLine[] = [];
  for (const name of readdirSync(dir).filter((n) => /^server\.log(\.\d+)?$/.test(n))) {
    for (const text of readFileSync(join(dir, name), 'utf8').split('\n')) {
      const line = parseLine(text);
      if (line && line.at >= from && line.at < to) list.push(line);
    }
  }
  return list;
}

export function deviceError(device: true | string, code: string) {
  const label = device === true ? '本机设备' : '设备「' + device + '」';
  switch (code) {
    case 'dispatcher_offline':
      return label + '离线，请确认设备已开机并连上主机后重试';
    case 'dispatcher_disconnected':
      return label + '已断开连接，请等设备恢复在线后重试';
    case 'command_timeout':
      return '等待' + label + '答复超时，请检查设备的网络和负载后重试';
    case 'sampler_unavailable':
      return label + '的采样器不可用，请检查设备版本并升级到最新版后重试';
    case 'closing':
      return label + '正在关闭，请等设备重新上线后重试';
    default:
      return undefined;
  }
}

export async function perf(argv: string[]) {
  let device: true | string | undefined;
  if (argv.includes('--help') || argv.includes('-h')) return console.log(usage);
  try {
    const { positionals, values } = parseArgs({
      args: argv.map((arg, i) =>
        arg === '--device' && (!argv[i + 1] || argv[i + 1]!.startsWith('-')) ? '--device=' : arg,
      ),
      allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        open: { type: 'boolean' },
        since: { type: 'string' },
        until: { type: 'string' },
        seconds: { type: 'string' },
        device: { type: 'string' },
      },
    });
    const [cmd = '', ...args] = positionals;
    device = values.device === '' ? true : values.device;
    const sampling = cmd === 'record' || cmd === 'memory';
    if (
      !commands.includes(cmd) ||
      (device && !sampling) ||
      (typeof device === 'string' && !/^[^\s\p{Cc}]{1,100}$/u.test(device)) ||
      (cmd !== 'record' && values.seconds !== undefined) ||
      (sampling && (values.since !== undefined || values.until !== undefined)) ||
      args.length > (cmd === 'slow' ? 1 : cmd === 'compare' ? 2 : 0) ||
      (values.open && cmd !== 'report')
    )
      throw new CliError(usage, 2);
    if (sampling) {
      const seconds = duration(values.seconds);
      const { relay, perf: dir } = adminPaths(
        adminHome({ env: process.env, osHome: homedir(), execPath: process.execPath, compiled: COMPILED }),
      );
      const result =
        cmd === 'record'
          ? await record(relay, seconds, !!values.json, device)
          : await memory(relay, dir, !!values.json, device);
      return console.log(result);
    }
    const to = values.until ? Date.parse(values.until) : Date.now();
    const since = values.since ?? (cmd === 'compare' ? '30d' : '32h');
    const from = /^\d+[hd]$/.test(since)
      ? to - parseInt(since) * (since.endsWith('h') ? hour : day)
      : Date.parse(since);
    if (!(from < to)) throw new CliError(usage, 2);
    const root =
      COMPILED && process.execPath.endsWith('/bin/vibench')
        ? adminHome({ env: process.env, osHome: homedir(), execPath: process.execPath, compiled: true })
        : resolveVibenchHome(process.env, homedir());
    const { logs } = adminPaths(root);
    const start = cmd === 'report' ? Math.min(from, to - 30 * day) : from;
    const readFrom = cmd === 'errors' ? to - 8 * day : start;
    const rows = await readRecords(join(logs, 'perf'), { from: readFrom, to });
    const lines = cmd === 'errors' ? [] : logsBefore(logs, start, startOfRecords(rows, to));
    const agent = !cmd || cmd === 'report' ? await measureAgents(root, from, to) : undefined;
    const captures = cmd === 'report' ? await readCaptures(join(logs, 'perf'), start, to) : [];
    const data = aggregate(rows, lines, from, to, agent, captures);
    let file = '';
    if (cmd === 'report') {
      const ranges = [...new Set([from, to - 32 * hour, to - 7 * day, to - 30 * day])];
      const html = render(
        ranges.map((t) =>
          t === from ? data : aggregate(rows, lines, t, to, { values: { connect: agent?.values.connect } }, captures),
        ),
      );
      file = 'vibench-perf-' + Date.now() + '.html';
      writeFileSync(file, html, { mode: 0o600, flag: 'wx' });
      if (values.open && Bun.spawnSync(['open', file], { stdout: 'ignore', stderr: 'ignore' }).exitCode)
        throw new CliError('请手动打开 ' + file);
    }
    console.log(output(data, cmd, args, !!values.json, file));
  } catch (e) {
    if (e instanceof CliError) throw e;
    if (argv.includes('record') || argv.includes('memory')) {
      const errors = new Map([
        ['recording_busy', '已有一段录制正在进行，请等它结束'],
        ['sampler_unavailable', 'Server 未开启采样或采样器不可用'],
        ['record_write_failed', '无法写入性能记录，请检查记录目录和可用空间'],
        ['capacity', '性能记录空间不足'],
        ['closing', 'Server 正在关闭'],
        ['invalid_message', '这版 Server 不支持该命令'],
      ]);
      if (e instanceof Error && !('code' in e && String(e.code).startsWith('ERR_PARSE_ARGS')))
        throw new CliError(
          (device ? deviceError(device, e.message) : undefined) ??
            errors.get(e.message) ??
            '请在运行 Server 的主机上使用安装版命令，并确认 Server 已启动',
        );
    }
    if (e instanceof TypeError && 'code' in e && String(e.code).startsWith('ERR_PARSE_ARGS'))
      throw new CliError(usage, 2);
    throw new CliError('无法生成性能统计，请检查本机记录、数据库和当前目录的权限');
  }
}
