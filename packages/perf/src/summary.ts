import { BUCKETS_MS, type MinuteRecord, type SlowRecord, type PerfRecord, type StallRecord } from './types.ts';
import { evaluate, type Readings } from './targets.ts';

export const hour = 3600000,
  day = 24 * hour;
const refresh = 'GET /api/coordinators/:id';
export const labels: Record<string, string> = {
  [refresh]: '刷新 Coordinator 页面',
  'tick coordinators': '例行检查 Coordinator',
  'push coordinator.updated': '通知网页有更新',
  'tick sessions': '例行检查会话',
  'tick notices': '例行检查通知',
  'tick work report': '更新工作报告',
  'GET /api/items/:id': '读取条目',
  'GET /api/devices/:id/agents': '读取设备的 Agent 列表',
  'PUT /api/coordinators/:id/presence': '更新 Coordinator 在线状态',
  'PUT /api/coordinators/:id/read': '标记 Coordinator 已读',
  'POST /api/coordinators/:id/preference/reload': '重新加载 Coordinator 偏好',
  'POST /api/attachments': '上传附件',
  'fs.stat': '查看文件信息',
  'agent.inspect': '查看 Agent',
  'device.check': '检查设备',
  'permission.check': '检查权限',
  'perf.memory': '统计对象数量',
  'perf.record': '按需录制',
  'agent check failed': '检查 Agent 失败',
  'HTTP error': '请求失败',
  startup: '启动并连接',
  opening: '打开网页',
  coordinator: '切换 Coordinator',
  worker: '打开 Worker',
  message: '发消息到显示',
  search: '搜索',
  reconnect: '断线到补齐',
  longtask: '网页长任务',
  event: '网页交互',
  script: '脚本错误',
  upload: '上传附件',
  tick: '例行检查',
  receive: '接收数据',
  handle: '处理请求',
  save: '等磁盘',
  device: '等设备',
  gzip: '压缩',
  send: '发送数据',
  road: '网络',
  draw: '页面绘制',
  queue: '排队',
  agent: '等 Agent',
  config: '读取配置',
  open: '打开设备库',
  read: '顺序读取设备库',
  check: '检查设备库',
  backup: '备份',
  migrate: '迁移',
  processes: '核对进程',
  sessions: '恢复会话',
  connect: '连接',
  handshake: '握手',
  align: '对齐会话',
  hello: '登记设备',
  'command failed': '命令失败',
};
const sources = { server: 'Server', page: '网页', device: '设备' };
// Only registered vocabulary from Recorder. Never pass through log payloads or untemplated paths.
export function label(name: string) {
  if (name === '其他操作') return name;
  if (Object.hasOwn(labels, name)) return labels[name]!;
  return /^(?:[a-zA-Z][a-zA-Z ._-]{0,68}|(?:GET|POST|PUT|PATCH|DELETE) \/api(?:\/:?[a-zA-Z-]+)+)$/.test(name)
    ? name
    : '其他操作';
}
type Part = { name: string; ms: number };
export function breakdown(r: SlowRecord) {
  const spans = [
    ...r.spans.map(([key, start, ms]) => ({ start, end: start + ms, name: label(key) })),
    ...r.blocked.map(([start, ms, by]) => ({ start, end: start + ms, name: 'Vibench 卡住 · ' + label(by) })),
  ];
  const points = [
    ...new Set([0, r.ms, ...spans.flatMap((s) => [s.start, s.end]).filter((x) => x > 0 && x < r.ms)]),
  ].sort((a, b) => a - b);
  const parts: Part[] = [];
  for (let i = 1; i < points.length; i++) {
    const start = points[i - 1]!,
      ms = points[i]! - start;
    const name = spans.findLast((s) => s.start <= start && s.end > start)?.name ?? '未分段';
    if (parts.at(-1)?.name === name) parts.at(-1)!.ms += ms;
    else parts.push({ name, ms });
  }
  return parts;
}
export function errors(rows: MinuteRecord[], end: number) {
  const totals = new Map<string, number>();
  const groups = new Map<
    string,
    { operation: string; code: string; name: string; message: string; source: string; counts: number[]; key: string }
  >();
  for (const r of rows) {
    const i = Math.floor((end - 1 - r.at) / day);
    if (i < 0 || i >= 8) continue;
    const prefix = r.source + ' ';
    for (const map of [r.req, r.cmd, r.work]) {
      for (const [name, [n]] of Object.entries(map)) {
        const k = prefix + (map === r.req ? name.slice(2) : name) + ':' + i;
        totals.set(k, (totals.get(k) ?? 0) + n);
      }
    }
    for (const e of r.err) {
      const op = e.operation ?? e.name;
      if (op === 'fs.stat' && ['path_not_found', 'not_a_file', 'ENOENT'].includes(e.code)) continue;
      const key = prefix + op;
      const id = JSON.stringify([key, e.name, e.code, e.message]);
      const group = groups.get(id) ?? {
        key,
        source: sources[r.source],
        operation: label(op),
        code: label(e.code),
        name: e.name ? label(e.name) : '',
        message: label(e.message),
        counts: Array<number>(8).fill(0),
      };
      group.counts[i] = group.counts[i]! + e.count;
      groups.set(id, group);
    }
  }
  return [...groups.values()]
    .filter((g) => g.counts[0])
    .map(({ counts, key, ...rest }) => {
      const rates = counts.map((n, i) => n / (totals.get(key + ':' + i) || Infinity));
      const count = counts[0]!,
        total = totals.get(key + ':0') ?? 0,
        peak = Math.max(...counts.slice(1)),
        peakRate = Math.max(...rates.slice(1));
      const rate = total ? rates[0]! : null;
      const status = !peak
        ? '新出现'
        : count >= 100 && count >= 2 * peak && rate && peakRate && rate >= 2 * peakRate
          ? '变多'
          : '';
      return { ...rest, count, total, rate, peak, peakRate, status };
    })
    .sort((a, b) => b.count - a.count);
}

export type Legacy = {
  kind: 'legacy';
  source: 'server';
  v: '旧日志';
  at: number;
  ms: number;
  name: string;
  web: boolean;
};
type Row = PerfRecord | Legacy;
type SourceTime = { at: number; source: 'server' | 'device' };
type Snapshot = SourceTime & { objects: Record<string, number> };
export type Capture =
  | Snapshot
  | (SourceTime & { coverageMs: number; seconds?: number; stack: NonNullable<StallRecord['stack']> });

function objectChanges(snapshots: Snapshot[]) {
  const result: { name: string; count: number; delta: number | null }[] = [];
  for (const source of ['server', 'device'] as const) {
    const series = snapshots.filter((s) => s.source === source).sort((a, b) => a.at - b.at);
    if (!series.length) continue;
    const first = series[0]!.objects,
      last = series.at(-1)!.objects;
    const names = new Set([...Object.keys(first), ...Object.keys(last)]);
    const types = [...names]
      .filter((name) => /^[\w.$<> ]+$/.test(name))
      .map((name) => {
        const count = Object.hasOwn(last, name) ? last[name]! : 0;
        const previous = Object.hasOwn(first, name) ? first[name]! : 0;
        return { name: sources[source] + ' · ' + name, count, delta: series.length > 1 ? count - previous : null };
      });
    result.push(...types.sort((a, b) => (b.delta ?? 0) - (a.delta ?? 0) || b.count - a.count).slice(0, 10));
  }
  return result;
}
// Startup spans are sequential. Keep repeated phases and zeroes. A concurrent stall
// explains part of a phase but must not reduce the time shown for that phase.
function startups(rows: Row[]) {
  return rows
    .filter((r): r is SlowRecord => r.kind === 'startup' && r.source === 'device')
    .sort((a, b) => b.at - a.at)
    .map(({ at, ms, cut, spans }) => {
      const parts: Part[] = [];
      let cursor = 0;
      for (const [key, offset, duration, parent] of spans) {
        if (parent !== -1) continue;
        if (offset > cursor) parts.push({ name: '未分段', ms: offset - cursor });
        parts.push({ name: key === 'sessions' ? '读取会话记录' : label(key), ms: duration });
        cursor = offset + duration;
      }
      if (cursor < ms) parts.push({ name: '未分段', ms: ms - cursor });
      return { at, ms, cut, parts };
    });
}
function serverStats(rows: Row[]) {
  const reads: number[] = [],
    buckets = Array<number>(BUCKETS_MS.length + 1).fill(0);
  let requests = 0,
    stallMs = 0,
    stalls = 0,
    minutes = 0,
    sampled = false,
    memory: number | undefined,
    first = Infinity,
    last = -Infinity;
  for (const r of rows) {
    if (r.source !== 'server') continue;
    if (r.kind === 'legacy') {
      first = Math.min(first, r.at);
      last = Math.max(last, r.at);
      if (!r.name) continue;
      requests++;
      if (r.web && r.name === refresh) reads.push(r.ms);
    } else if (r.kind === 'stall' || r.kind === 'stallHit') {
      if (r.kind === 'stall' && r.v !== '旧日志' && !r.clock) sampled = true;
      if (r.ms >= 400) stalls++;
      if (r.kind === 'stall' && r.v === '旧日志') stallMs += r.ms;
    } else if (r.kind === 'minute') {
      minutes++;
      if (r.allStalls400 !== true) sampled = true;
      stallMs += r.stall[1];
      memory = r.memMb ?? memory;
      for (const [n] of Object.values(r.req)) requests += n;
      r.req['w ' + refresh]?.[3].forEach((n, i) => (buckets[i] = buckets[i]! + n));
    }
  }
  const approx = buckets.some(Boolean);
  const values: Readings = {};
  const legacyHours = Math.max(0, last - first) / hour;
  const hours = minutes / 60 + legacyHours;
  const coverage = { stalls, minutes, legacyHours, hours, sampled };
  if (hours) values.stalls = { value: stalls / hours, n: stalls };
  if (memory != null) values.memory = { value: memory, n: 1 };
  if (approx) {
    for (const ms of reads) {
      const i = BUCKETS_MS.findIndex((x) => ms <= x);
      buckets[i < 0 ? BUCKETS_MS.length : i]!++;
    }
    const n = buckets.reduce((a, b) => a + b, 0);
    let left = Math.floor(n / 2);
    const bin = buckets.findIndex((count) => (left -= count) < 0);
    values.refresh = { value: BUCKETS_MS[bin] ?? 2501, n, approx: true };
  } else if (reads.length)
    values.refresh = { value: reads.sort((a, b) => a - b)[Math.floor(reads.length / 2)]!, n: reads.length };
  return { values, coverage, hours, requests, stallMs, stallPer1000: requests ? stallMs / requests : null };
}

function pause(r: StallRecord) {
  const cause =
    r.cpuMs >= r.ms * 0.7
      ? '计算'
      : r.diskReadMb || r.pageReads
        ? '可能在等磁盘'
        : (r.coreWaitMs ?? 0) > r.ms * 0.3
          ? '等 CPU'
          : '原因未知';
  return [{ name: 'Vibench 卡住 · ' + cause, ms: r.ms }];
}
// Old access timestamps are completion times. Overlap indicates a concurrent
// pause, not proof the request spent the entire interval waiting on it.
function legacyParts(r: Legacy, stalls: StallRecord[]) {
  const start = r.at - r.ms;
  const parts: Part[] = [];
  let cursor = start;
  for (const stall of stalls) {
    if (stall.at <= cursor || stall.at - stall.ms >= r.at) continue;
    const a = Math.max(cursor, stall.at - stall.ms),
      b = Math.min(r.at, stall.at);
    if (a > cursor) parts.push({ name: '旧日志未分段', ms: a - cursor });
    parts.push({ name: '同时卡住 · ' + label(stall.work[0]?.name ?? 'unknown'), ms: b - a });
    cursor = b;
  }
  if (cursor < r.at) parts.push({ name: '旧日志未分段', ms: r.at - cursor });
  return parts;
}
function slowest(rows: Row[]) {
  const stalls = rows.filter((r): r is StallRecord => r.kind === 'stall' && r.v === '旧日志');
  const sampled = rows.filter((r): r is StallRecord => r.kind === 'stall' && r.ms >= 1000 && r.v !== '旧日志');
  const timed = rows.filter(
    (r): r is SlowRecord | StallRecord | Legacy =>
      'ms' in r && r.kind !== 'stallHit' && r.ms >= 0 && (r.kind !== 'legacy' || r.ms >= 300),
  );
  return timed
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 15)
    .map((r, i) => {
      const stall = r.kind === 'stall';
      const parts = stall ? pause(r) : r.kind === 'legacy' ? legacyParts(r, stalls) : breakdown(r);
      const work = stall ? r.work.slice(0, 8).map((w) => ({ name: label(w.name), ms: w.ms })) : [];
      const samples = sampled
        .filter((s) => {
          if (stall) return s === r;
          return (
            r.kind !== 'legacy' &&
            s.source === r.source &&
            s.v === r.v &&
            s.clock === r.clock &&
            r.blocked.some(([offset, ms]) => {
              const start = (r.mono ?? r.at) + offset;
              const end = s.mono ?? s.at;
              return start < end && start + ms > end - s.ms;
            })
          );
        })
        .map(({ at, ms, stack }) => ({
          at,
          ms,
          stack:
            stack
              ?.filter(([fn, file]) => /^[\w.$<>]+$/.test(fn) && /^(?:[\w.-]+|node:sqlite)$/.test(file))
              .slice(0, 10) ?? null,
        }));
      return {
        number: i + 1,
        at: r.at,
        ms: r.ms,
        source: sources[r.source],
        name: stall ? '主线程停顿' : label(r.name),
        parts,
        work,
        samples,
        ...(stall ? { cpuMs: r.cpuMs, diskReadMb: r.diskReadMb, coreWaitMs: r.coreWaitMs } : {}),
      };
    });
}
function top(map: Map<string, number>) {
  return [...map]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name, value]) => ({ name, value }));
}
function costs(rows: Row[], sql: Map<string, string>, captures: Capture[]) {
  const queries = new Map<string, number>(),
    programs = new Map<string, number>(),
    pages = new Map<string, number[]>();
  const snapshots = captures.filter((r): r is Snapshot => 'objects' in r);
  const recordings = captures
    .flatMap((r) => ('stack' in r ? [{ ...r, source: sources[r.source] }] : []))
    .sort((a, b) => b.at - a.at);
  for (const r of rows) {
    if (r.kind === 'stall')
      for (const [fn, , , pct] of r.stack ?? []) {
        if (r.cpuMs > 0 && /^[\w.$<>]+$/.test(fn)) programs.set(fn, (programs.get(fn) ?? 0) + (r.cpuMs * pct) / 100);
      }
    if (r.kind !== 'minute') continue;
    for (const [key, [, ms]] of Object.entries(r.sql)) {
      const name = sql.get(key) ?? '未记录查询模板';
      queries.set(name, (queries.get(name) ?? 0) + ms);
    }
    if (r.objects && r.source !== 'page') snapshots.push({ at: r.at, source: r.source, objects: r.objects });
    if (r.source === 'page')
      for (const [key, [n, ms]] of Object.entries(r.work)) {
        const p = pages.get(label(key)) ?? [0, 0];
        p[0]! += n;
        p[1]! += ms;
        pages.set(label(key), p);
      }
  }
  return {
    queries: top(queries),
    programs: top(programs),
    objects: objectChanges(snapshots),
    recordings,
    pages: [...pages].map(([name, p]) => ({ name, n: p[0]!, ms: p[1]! / p[0]! })),
  };
}
export function summary(all: Row[], from: number, to: number, agent: Readings = {}, captures: Capture[] = []) {
  const sql = new Map<string, string>();
  for (const r of all)
    if (r.kind === 'sql')
      for (const [hash, text] of Object.entries(r.text)) {
        sql.set(hash, text.replace(/'[^']*'|\/\*[\s\S]*?\*\/|--[^\n]*/g, '?').slice(0, 240));
      }
  const version = (v: string) => (v === '旧日志' || /^\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?$/.test(v) ? v : '开发版');
  const rows = all.filter((r) => r.kind !== 'sql' && r.at >= from && r.at < to);
  const versions = [
    ...Map.groupBy(
      rows.filter((r) => r.source === 'server'),
      (r) => version(r.v),
    ),
  ].map(([v, list]) => ({ v, ...serverStats(list) }));
  const hours = [
    ...Map.groupBy(
      rows.filter((r) => r.source === 'server'),
      (r) => Math.floor(r.at / hour) * hour,
    ),
  ].map(([at, list]) => {
    const { values, stallMs } = serverStats(list);
    return {
      at,
      v: version(list.at(-1)!.v),
      stall: stallMs / 1000,
      refresh: values.refresh?.value,
      memory: values.memory?.value,
    };
  });
  const { values, coverage } = serverStats(rows);
  const targets = evaluate({ ...values, ...agent }, versions.at(-2)?.v === '旧日志' ? {} : versions.at(-2)?.values);
  const worst = targets.filter((t) => t.missed).sort((a, b) => b.value! / b.limit - a.value! / a.limit);
  const title = worst.length
    ? worst.length + ' 项没有达到目标，偏差最大的是' + worst[0]!.name
    : targets.some((t) => t.missed === false)
      ? '已能判断的项目都达到目标'
      : '还没有足够的记录判断是否达到目标';
  return {
    from,
    to,
    title,
    coverage,
    targets,
    versions,
    hours,
    startups: startups(rows),
    slow: slowest(rows),
    ...costs(
      rows,
      sql,
      captures.filter((r) => r.at >= from && r.at < to),
    ),
  };
}
