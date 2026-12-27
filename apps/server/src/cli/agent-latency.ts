/**
 * Measures how long an Agent takes to start working, a Router to hand out work, the Dispatcher to come back and each
 * tool to run, from what is already recorded: the Server's database, the device stores, the Dispatcher's log and
 * Claude and Pi transcripts. Reads only; keeps nothing. What each number means: kb/docs/server-cli.md「量 Agent 的快慢」.
 *
 *   pnpm agent:latency [--since <time>] [--until <time>] [--json]
 *                      [--db <database>] [--device-db <store>] [--log <dispatcher.log>] [--transcripts <directory>]
 *
 * It prints numbers, Agents, tools and IDs, never what somebody wrote, a path or a project's name.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { resolveVibenchHome, vibenchPaths } from '@vibench/home';
import { openDatabaseReadOnly } from '../db/client.ts';
import { deviceStorePaths } from './session-inspect.ts';
export { deviceStorePaths };
import { quantile, table } from './table.ts';

export interface Sources {
  /** The Server's database. */
  db: string;
  /** The stores of this machine's Dispatchers. */
  deviceDbs: string[];
  /** The Dispatcher's log; the rotated ones beside it are read too. */
  log: string;
  /** Where Claude and Pi transcripts are now, when not where the device store says. */
  transcripts?: string;
}

/** Milliseconds. What began in it is measured. */
export interface Range {
  since?: number;
  until?: number;
}

/** Milliseconds. */
export interface Spread {
  n: number;
  p50: number;
  p90: number;
  p95: number;
  max: number;
}

/** new: the session's first input. resume: its process had to be started again. idle, busy: the process was running. */
export type Situation = 'new' | 'resume' | 'idle' | 'busy';

/** Null where nothing was recorded to measure it by. */
export interface StartGroup {
  /** worker, router, or the owner of any other session: issue, reporter. */
  role: string;
  agent: string;
  situation: Situation;
  inputs: number;
  /** From the input being queued to the process having it. */
  ready: Spread | null;
  /** From there to the request to the model. */
  request: Spread | null;
  /** From the request to the first part of the answer. */
  output: Spread | null;
  /** From the input being queued to the first part of the answer. */
  total: Spread | null;
}

export interface Report {
  since: string | null;
  until: string | null;
  starts: StartGroup[];
  router: {
    /** From a batch to its first open_worker or message_worker. */
    dispatch: Spread | null;
    /** From a batch to the first Worker opened for a Task made in it. */
    open: Spread | null;
    /** Of those with a create_task of its own: from the last one to the open_worker. */
    extraTrip: Spread | null;
    /** How many made the Task and opened the Worker in one call. */
    oneCall: number;
    writeArgs: Spread | null;
    escapes: { escaped: number; total: number } | null;
  };
  /** From starting to the first connection; null when it never got one. */
  dispatcher: { connected: Spread | null; starts: { at: string; ms: number | null }[] };
  /** Claude's, the ones that took longest in all first. `time` covers the calls whose start is recorded. */
  tools: { tool: string; calls: number; time: Spread | null; totalMs: number }[];
  /** Sessions whose transcript is gone. */
  missingTranscripts: number;
}

type Row = Record<string, unknown>;

// ---- claude's transcript ----

export interface Request {
  at: number;
  output?: number;
}

export interface Call {
  name?: string;
  /** When claude had written the call, when the tool started, when its result was there. */
  worker?: string;
  writeMs?: number;
  escaped?: boolean;
  asked?: number;
  start?: number;
  end?: number;
}

export interface Transcript {
  /** By the uuid of an input: the first request after it. */
  requests: Map<string, Request>;
  calls: Map<string, Call>;
}

/** Only what is on record: `api-request` for a request, `call-started` for the start of a tool. */
export function readTranscript(lines: Iterable<string>, router = true): Transcript {
  const answers = new Map<string, { chars: number; chinese: number; tokens?: number; opens: Call[] }>();
  const requests = new Map<string, Request>();
  const calls = new Map<string, Call>();
  // Requests and answers: a record can hold one more than once, an answer has a line for each of its blocks.
  const seen = new Set<string>();
  let waiting: string[] = [];
  let current: Request | undefined;
  const callOf = (id: string) => {
    let call = calls.get(id);
    if (!call) calls.set(id, (call = {}));
    return call;
  };
  const input = (uuid: string | undefined) => {
    if (uuid && !requests.has(uuid)) waiting.push(uuid);
  };

  for (const text of lines) {
    const line = parsed(text);
    if (!line || line.isSidechain) continue;
    const at = Date.parse(line.timestamp);
    if (line.type === 'api-request') {
      if (!isConversation(line.querySource) || seen.has(line.id)) continue;
      seen.add(line.id);
      current = { at };
      for (const uuid of waiting) requests.set(uuid, current);
      waiting = [];
    } else if (line.type === 'call-started') {
      const call = callOf(line.toolUseId);
      call.name ??= line.name;
      call.start ??= at;
    } else if (line.type === 'attachment') {
      input(line.attachment?.source_uuid);
    } else if (line.type === 'assistant' && !line.isApiErrorMessage) {
      if (!seen.has(line.message.id) && current) current.output ??= at;
      seen.add(line.message.id);
      if (line.uuid && seen.has(line.uuid)) continue;
      if (line.uuid) seen.add(line.uuid);
      const { id, usage } = line.message;
      let answer = answers.get(id);
      if (!answer) answers.set(id, (answer = { chars: 0, chinese: 0, opens: [] }));
      const thinking = usage?.output_tokens_details?.thinking_tokens;
      if (typeof thinking === 'number' && typeof usage.output_tokens === 'number')
        answer.tokens = usage.output_tokens - thinking;
      for (const block of blocks(line)) {
        if (block.type !== 'tool_use' && block.type !== 'text') continue;
        const words = !router ? undefined : block.type === 'text' ? block.text : JSON.stringify(block.input);
        if (words) {
          answer.chars += [...words].length;
          answer.chinese += words.match(/[\u3000-\u9fff\uff00-\uffef]/g)?.length ?? 0;
        }
        if (block.type !== 'tool_use') continue;
        const call = callOf(block.id);
        call.name ??= block.name;
        call.asked ??= at;
        if (block.name === 'mcp__coordinator__open_worker' || block.name === 'open_worker') {
          call.worker = block.input?.name;
          if (typeof line.toolInputStreamMs === 'number') call.writeMs = line.toolInputStreamMs;
          answer.opens.push(call);
        }
      }
    } else if (line.type === 'user') {
      const results = blocks(line).filter((block) => block.type === 'tool_result');
      for (const block of results) callOf(block.tool_use_id).end ??= at;
      if (!results.length) input(line.uuid);
    }
  }
  // Claude reports usage for the whole answer, even when each block has a line of its own.
  for (const { chars, chinese, tokens, opens } of answers.values()) {
    if (tokens === undefined || chinese < 200 || chinese < 0.4 * chars) continue;
    for (const call of opens) call.escaped = tokens / chars >= 1.6;
  }
  return { requests, calls };
}

// biome-ignore lint/suspicious/noExplicitAny: claude's own format, read by the few fields it is used for.
type Line = any;

/** Null for a line claude is still writing, or was writing when it was killed. */
function parsed(text: string): Line {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function blocks(line: Line): Line[] {
  const content = line.message?.content;
  return Array.isArray(content) ? content : [];
}

/** Not the ones for a title, a summary or a sub agent. */
function isConversation(querySource: string | undefined): boolean {
  return querySource === undefined || querySource === 'sdk' || querySource.startsWith('repl');
}

/** What was sent, megabytes of it. */
const BULK = Buffer.from('{"type":"api-request-');

/** The lines of a file but the bulky ones, a piece of the file at a time: a transcript can have a hundred megabytes. */
function* linesOf(path: string, chunkSize = 1 << 20): Generator<string> {
  const fd = openSync(path, 'r');
  try {
    let buffer = Buffer.allocUnsafe(chunkSize);
    // The beginning of a line whose end was not read yet.
    let held = 0;
    for (let read = 1; read > 0; ) {
      if (held === buffer.length) buffer = Buffer.concat([buffer], buffer.length * 2);
      read = readSync(fd, buffer, held, buffer.length - held, null);
      const length = held + read;
      let from = 0;
      for (let to = buffer.indexOf(10, held); to >= 0 && to < length; to = buffer.indexOf(10, from)) {
        if (!buffer.subarray(from, from + BULK.length).equals(BULK)) yield buffer.toString('utf8', from, to);
        from = to + 1;
      }
      buffer.copyWithin(0, from, length);
      held = length - from;
    }
  } finally {
    closeSync(fd);
  }
}

// ---- sessions ----

interface Session {
  id: string;
  role: string;
  agent: string;
  transcript: string | null;
}

/** One input of a session, times in milliseconds. */
interface Start {
  role: string;
  agent: string;
  situation: Situation;
  ready: number;
  request?: number;
  output?: number;
  total?: number;
}

/** After one of these, and nothing since, the Agent is waiting for an input. */
const WAITING = new Set(['turn_end', 'session_started', 'session_ended', 'session_interrupted']);
const OUTPUT = new Set(['assistant_text', 'tool_call', 'request']);
/** The device writes the input and the start of the process it causes a moment apart, in either order. */
const SAME_MOMENT_MS = 500;

function readSessions(store: DatabaseSync, roles: Map<string, string>): Session[] {
  const rows = store.prepare('SELECT id, agent, owner, transcript_path FROM as_sessions').all() as Row[];
  return rows.map((row) => ({
    id: String(row.id),
    role: roles.get(String(row.id)) ?? String(row.owner),
    agent: String(row.agent),
    transcript: row.transcript_path as string | null,
  }));
}

/** Only a new Pi session has this marker. Stop at the first reply in older transcripts. */
function piRequest(path: string, sent: number): number | undefined {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return;
  for (const text of linesOf(path, 16 * 1024)) {
    const line = parsed(text);
    if (line?.type === 'message' && line.message?.role === 'assistant') break;
    if (line?.type !== 'custom' || line.customType !== 'vibench-first-request') continue;
    const at = time(line.timestamp);
    return at >= sent ? at - sent : undefined;
  }
}

/** Goes from input to input by the indexes: reading every item of a store takes a minute on a busy machine. */
function startsReader(store: DatabaseSync, transcripts?: string) {
  const inputsOf = store.prepare(
    'SELECT id, input_uuid, created_at, sent_at FROM as_items WHERE session_id = ? AND input_uuid IS NOT NULL',
  );
  const before = store.prepare(
    'SELECT kind, created_at FROM as_items WHERE session_id = ? AND id < ? ORDER BY id DESC LIMIT 1',
  );
  const after = store.prepare('SELECT kind, created_at FROM as_items WHERE session_id = ? AND id > ? ORDER BY id');

  /** The first item after an input that `wanted` takes, not looking past one that `enough` takes. */
  const next = (session: string, input: number, wanted: (item: Row) => boolean, enough: (item: Row) => boolean) => {
    for (const item of after.iterate(session, input) as Iterable<Row>) {
      if (wanted(item)) return item;
      if (enough(item)) return undefined;
    }
    return undefined;
  };

  return (session: Session, requests: Transcript['requests'], within: (at: number) => boolean): Start[] => {
    const { id, role, agent } = session;
    const inputs = (inputsOf.all(id) as Row[])
      .filter((row) => row.sent_at !== null)
      .sort((a, b) => Number(a.id) - Number(b.id));
    return inputs.flatMap((row, index) => {
      const created = time(row.created_at);
      if (!within(created)) return [];
      const sent = time(row.sent_at);
      const input = Number(row.id);
      const previous = before.get(id, input) as Row | undefined;
      const isStart = (item: Row) =>
        item.kind === 'session_started' &&
        time(item.created_at) >= created - SAME_MOMENT_MS &&
        time(item.created_at) <= sent + SAME_MOMENT_MS;
      const situation: Situation =
        index === 0
          ? 'new'
          : (previous && isStart(previous)) ||
              next(id, input, isStart, (item) => time(item.created_at) > sent + SAME_MOMENT_MS)
            ? 'resume'
            : !previous || WAITING.has(String(previous.kind))
              ? 'idle'
              : 'busy';
      const start: Start = { role, agent, situation, ready: sent - created };
      if (agent === 'pi' && situation === 'new') {
        const path = transcriptOf(session, transcripts);
        if (path) start.request = piRequest(path, sent);
      }
      const request = requests.get(String(row.input_uuid));
      if (request) start.request = request.at - sent;
      if (request?.output) {
        start.output = request.output - request.at;
        start.total = request.output - created;
      }
      // Outside Claude, only the total is available for output. A busy agent may answer something else.
      if (agent !== 'claude' && situation !== 'busy') {
        const output = next(
          id,
          input,
          (item) => OUTPUT.has(String(item.kind)) && time(item.created_at) >= sent,
          () => false,
        );
        if (output) start.total = time(output.created_at) - created;
      }
      return [start];
    });
  };
}

const ROLES = ['worker', 'router', 'issue'];
const SITUATIONS: Situation[] = ['new', 'resume', 'idle', 'busy'];

function groupStarts(starts: Start[]): StartGroup[] {
  const rank = (role: string) => (ROLES.includes(role) ? ROLES.indexOf(role) : ROLES.length);
  return [...Map.groupBy(starts, (start) => `${start.role} ${start.agent} ${start.situation}`).values()]
    .map((group) => {
      const { role, agent, situation } = group[0]!;
      const of = (part: 'ready' | 'request' | 'output' | 'total') => spread(group.map((start) => start[part]));
      return {
        role,
        agent,
        situation,
        inputs: group.length,
        ready: of('ready'),
        request: of('request'),
        output: of('output'),
        total: of('total'),
      };
    })
    .sort(
      (a, b) =>
        rank(a.role) - rank(b.role) ||
        a.role.localeCompare(b.role) ||
        a.agent.localeCompare(b.agent) ||
        SITUATIONS.indexOf(a.situation) - SITUATIONS.indexOf(b.situation),
    );
}

function groupTools(calls: Call[]): Report['tools'] {
  return [...Map.groupBy(calls, (call) => call.name ?? '?')]
    .map(([tool, group]) => {
      const times = group.flatMap(({ start, end }) => (start && end ? [end - start] : []));
      return { tool, calls: group.length, time: spread(times), totalMs: times.reduce((sum, ms) => sum + ms, 0) };
    })
    .sort((a, b) => b.totalMs - a.totalMs || b.calls - a.calls);
}

// ---- the Router ----

const DISPATCH = ['open_worker', 'message_worker'];

function measureRouter(db: DatabaseSync, within: (at: number) => boolean) {
  const openings = new Map<string, { began: number; end: number; call?: Call }>();
  const batches = new Map<string, number>();
  for (const row of db.prepare('SELECT coordinator_id, n, created_at FROM crd_batches').all() as Row[])
    batches.set(`${row.coordinator_id} ${row.n}`, time(row.created_at));
  const calls = db
    .prepare(`
      SELECT coordinator_id, by_batch, at, links, json_extract(content, '$.tool') AS tool,
             json_extract(content, '$.args.name') AS worker,
             json_extract(content, '$.args.task') AS task, json_type(content, '$.args.new_task') AS new_task
      FROM crd_entries
      WHERE kind = 'router.call' AND by_batch IS NOT NULL AND rejected = 0
        AND json_extract(content, '$.tool') IN ('create_task', 'open_worker', 'message_worker')
      ORDER BY coordinator_id, seq`)
    .all() as Row[];

  const dispatch: number[] = [];
  const open: number[] = [];
  const extraTrip: number[] = [];
  let oneCall = 0;
  for (const [key, group] of Map.groupBy(calls, (call) => `${call.coordinator_id} ${call.by_batch}`)) {
    const began = batches.get(key);
    if (began === undefined || !within(began)) continue;
    const at = (call: Row) => time(call.at);
    const first = group.find((call) => DISPATCH.includes(String(call.tool)));
    if (first) dispatch.push(at(first) - began);

    const made = new Set<unknown>();
    let lastMade: Row | undefined;
    for (const call of group) {
      if (call.tool === 'create_task') {
        lastMade = call;
        // The new Task is the first of the links.
        made.add(JSON.parse(String(call.links))[0]);
      } else if (call.tool === 'open_worker' && (call.new_task || made.has(call.task))) {
        open.push(at(call) - began);
        openings.set(`${call.coordinator_id} ${call.worker}`, { began, end: at(call) });
        if (call.new_task) oneCall++;
        else extraTrip.push(at(call) - at(lastMade!));
        break;
      }
    }
  }
  return { dispatch: spread(dispatch), open: spread(open), extraTrip: spread(extraTrip), oneCall, openings };
}

// ---- the Dispatcher ----

export function measureDispatcher(log: string, within: (at: number) => boolean): Report['dispatcher'] {
  const starts: { at: number; ms: number | null }[] = [];
  for (const path of logFiles(log))
    for (const [, time, what] of readFileSync(path, 'utf8').matchAll(/(\S+) INFO (starting|connected)(?= \{|$)/gm)) {
      const at = Date.parse(time!);
      const last = starts.at(-1);
      if (what === 'starting') starts.push({ at, ms: null });
      else if (last?.ms === null) last.ms = at - last.at;
    }
  const measured = starts.filter((start) => within(start.at));
  return {
    connected: spread(measured.map((start) => start.ms)),
    starts: measured.map(({ at, ms }) => ({ at: new Date(at).toISOString(), ms })),
  };
}

/** The oldest first: `<log>.2`, `<log>.1`, `<log>`. */
function logFiles(log: string): string[] {
  const files = existsSync(log) ? [log] : [];
  for (let n = 1; existsSync(`${log}.${n}`); n++) files.unshift(`${log}.${n}`);
  return files;
}

// ---- all of it ----

export function measure(sources: Sources, range: Range = {}, onStarts?: (starts: Start[]) => void): Report {
  const { since = -Infinity, until = Infinity } = range;
  const within = (at: number) => at >= since && at < until;
  const db = openStore(sources.db);
  const roles = new Map<string, string>();
  const routers = new Map<string, string>();
  for (const role of ['router', 'worker'])
    for (const row of db.prepare(`SELECT coordinator_id, session_id FROM crd_${role}_sessions`).all() as Row[]) {
      roles.set(String(row.session_id), role);
      if (role === 'router') routers.set(String(row.session_id), String(row.coordinator_id));
    }
  const { openings, ...router } = measureRouter(db, within);
  db.close();

  const starts: Start[] = [];
  const calls: Call[] = [];
  let missingTranscripts = 0;
  for (const path of sources.deviceDbs) {
    const store = openStore(path);
    const startsOf = startsReader(store, sources.transcripts);
    for (const session of readSessions(store, roles)) {
      const transcript = session.agent === 'claude' ? transcriptOf(session, sources.transcripts) : null;
      const file = transcript && statSync(transcript, { throwIfNoEntry: false });
      if (transcript && !file) missingTranscripts++;
      // Not written to since: nothing of the range is in it.
      const read =
        file && file.mtimeMs >= since ? readTranscript(linesOf(transcript), session.role === 'router') : undefined;
      starts.push(...startsOf(session, read?.requests ?? new Map(), within));
      for (const call of read?.calls.values() ?? []) {
        if (within(call.start ?? call.asked ?? Number.NaN)) calls.push(call);
        // Worker names are permanent. In a batch with refusals take the last attempt before registration.
        if (!call.worker || call.asked === undefined || session.role !== 'router') continue;
        const opening = openings.get(`${routers.get(session.id)} ${call.worker}`);
        if (opening && call.asked >= (opening.call?.asked ?? opening.began) && call.asked <= opening.end)
          opening.call = call;
      }
    }
    store.close();
  }
  onStarts?.(starts);
  const written = [...openings.values()].map(({ call }) => call);
  const known = written.filter((call) => call?.escaped !== undefined);
  return {
    since: iso(range.since),
    until: iso(range.until),
    starts: groupStarts(starts),
    router: {
      ...router,
      writeArgs: spread(written.map((call) => call?.writeMs)),
      escapes: known.length ? { escaped: known.filter((call) => call?.escaped).length, total: known.length } : null,
    },
    dispatcher: measureDispatcher(sources.log, within),
    tools: groupTools(calls),
    missingTranscripts,
  };
}

function transcriptOf(session: Session, directory: string | undefined): string | null {
  const path = session.transcript;
  return path && directory ? join(directory, basename(dirname(path)), basename(path)) : path;
}

/**
 * Without writing anything, also when nobody has the database open: openDatabaseReadOnly would then open it for
 * writing first, which puts a -wal beside a store that may be the live one.
 */
function openStore(path: string): DatabaseSync {
  if (!existsSync(path)) throw new Error(`没有数据库 ${path}`);
  if (existsSync(`${path}-wal`)) return openDatabaseReadOnly(path);
  const url = pathToFileURL(path);
  url.searchParams.set('immutable', '1');
  return new DatabaseSync(url, { readOnly: true });
}

function spread(values: (number | null | undefined)[]): Spread | null {
  const known = values.filter((value) => value != null);
  if (!known.length) return null;
  const at = (share: number) => quantile(known, share);
  return { n: known.length, p50: at(0.5), p90: at(0.9), p95: at(0.95), max: known.reduce((a, b) => Math.max(a, b)) };
}

const time = (value: unknown) => Date.parse(String(value));
const iso = (at: number | undefined) => (at === undefined ? null : new Date(at).toISOString());

// ---- printing ----

const NONE = '没有数据';
const ROLE_NAMES: Record<string, string> = { worker: 'Worker', router: 'Router', issue: 'Issue' };
const SITUATION_NAMES: Record<Situation, string> = {
  new: '新会话',
  resume: '恢复',
  idle: '进行中，空闲',
  busy: '进行中，正忙',
};
const SHOWN_STARTS = 10;
const SHOWN_TOOLS = 30;

export function printReport(report: Report): string {
  const { router, dispatcher, tools } = report;
  const shown = tools.slice(0, SHOWN_TOOLS);
  const parts = [
    `${report.since ? localTime(report.since) : '最早的记录'} 至 ${report.until ? localTime(report.until) : '现在'}。单位都是秒，三个数是 p50 / p90 / p95。`,
    '## 从入队到第一段输出',
    report.starts.length
      ? table([
          ['', '次数', '入队 → 就绪', '就绪 → 发出请求', '请求 → 第一段输出', '入队 → 第一段输出'],
          ...report.starts.map((group) => [
            `${ROLE_NAMES[group.role] ?? group.role} ${group.agent} ${SITUATION_NAMES[group.situation]}`,
            String(group.inputs),
            ...[group.ready, group.request, group.output, group.total].map((part) => cell(part, group.inputs)),
          ]),
        ])
      : NONE,
    '## Router 派工',
    table([
      ['', '次数', 'p50 / p90 / p95', '最长'],
      spreadRow('收到一批 → 第一次派工', router.dispatch),
      spreadRow('收到一批 → 新 Task 的第一个 Worker 开出来', router.open),
      spreadRow('　其中：写 open_worker 的参数', router.writeArgs),
      spreadRow('　其中分两步的：建好 Task → 开 Worker', router.extraTrip),
    ]),
    `新 Task 的第一个 Worker，${router.oneCall} 次是一步开出来的。`,
    `写成转义的（估算）：${router.escapes ? router.escapes.escaped + ' / ' + router.escapes.total : NONE}`,
    '## Dispatcher 启动到连上 Server',
    table([['', '次数', 'p50 / p90 / p95', '最长'], spreadRow('启动 → 连上', dispatcher.connected)]),
    dispatcher.starts.length
      ? `最近 ${Math.min(SHOWN_STARTS, dispatcher.starts.length)} 次：\n${dispatcher.starts
          .slice(-SHOWN_STARTS)
          .map(({ at, ms }) => `  ${localTime(at)}  ${ms === null ? '没有连上' : seconds(ms)}`)
          .join('\n')}`
      : '',
    '## 工具（只有 Claude 的），按总时间',
    shown.length
      ? table([
          ['', '次数', 'p50 / p90 / p95', '最长', '合计（分钟）'],
          ...shown.map(({ tool, calls, time, totalMs }) => [
            tool,
            String(calls),
            cell(time, calls),
            time ? seconds(time.max) : '',
            time ? (totalMs / 60_000).toFixed(1) : '',
          ]),
        ])
      : NONE,
    tools.length > shown.length ? `另有 ${tools.length - shown.length} 种工具，用 --json 看。` : '',
    report.missingTranscripts
      ? `有 ${report.missingTranscripts} 条会话的记录文件已经不在，它们没有请求和工具的时间。`
      : '',
  ];
  return parts.filter(Boolean).join('\n\n');
}

function spreadRow(name: string, part: Spread | null): string[] {
  return [name, String(part?.n ?? 0), cell(part), part ? seconds(part.max) : ''];
}

/** With the number of values behind it where that is not the row's. */
function cell(part: Spread | null, of = part?.n): string {
  if (!part) return NONE;
  const text = [part.p50, part.p90, part.p95].map(seconds).join(' / ');
  return part.n === of ? text : `${text}（${part.n} 次）`;
}

const seconds = (ms: number) => (ms / 1000).toFixed(ms < 9_995 ? 2 : 1);

function localTime(at: string): string {
  return new Date(at).toLocaleString('sv-SE').slice(0, 16);
}

// ---- the command ----

/** A date alone is the beginning of that day here, not in Greenwich. */
function timeOption(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const at = Date.parse(/^\d{4}-\d\d-\d\d$/.test(value) ? `${value}T00:00` : value);
  if (Number.isNaN(at)) throw new Error(`--${name} 需要一个时间，例如 2026-12-22 或 2026-12-22T14:00`);
  return at;
}

function main(): void {
  const { values } = parseArgs({
    options: {
      since: { type: 'string' },
      until: { type: 'string' },
      json: { type: 'boolean', default: false },
      db: { type: 'string' },
      'device-db': { type: 'string' },
      log: { type: 'string' },
      transcripts: { type: 'string' },
    },
  });
  const home = resolveVibenchHome(process.env, homedir());
  const db = values.db ?? join(home, 'data', 'vibench.sqlite');
  const deviceDbs = values['device-db'] ? [values['device-db']] : deviceStorePaths({ VIBENCH_HOME: home }).paths;
  if (!deviceDbs.length) throw new Error('这台机器上没有找到设备库，用 --device-db 指定');
  const report = measure(
    {
      db,
      deviceDbs,
      log: values.log ?? join(vibenchPaths(home).logs, 'dispatcher.log'),
      transcripts: values.transcripts,
    },
    { since: timeOption('since', values.since), until: timeOption('until', values.until) },
  );
  console.log(values.json ? JSON.stringify(report) : printReport(report));
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
