import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from '@vibench/test-kit';
import { measure, printReport, type Report, readTranscript, type Sources } from '../src/cli/agent-latency.ts';
import { openDatabase } from '../src/db/client.ts';
import { writeDeviceStore } from './support/device-store.ts';

// pnpm agent:latency on a small Server database, device store, dispatcher log and transcripts. Times are seconds
// after START; what the command must not print is spelled SECRET.

const START = Date.parse('2026-12-20T00:00:00.000Z');
const at = (seconds: number) => new Date(START + Math.round(seconds * 1000)).toISOString();

// ---- lines of a transcript ----

const user = (seconds: number, uuid: string) => ({
  type: 'user',
  uuid,
  timestamp: at(seconds),
  message: { content: 'SECRET words' },
});
/** A message that came while claude was working. */
const queued = (seconds: number, uuid: string) => ({
  type: 'attachment',
  timestamp: at(seconds),
  attachment: { type: 'queued_command', source_uuid: uuid, prompt: 'SECRET words' },
});
const request = (seconds: number, id: string, querySource = 'sdk') => ({
  type: 'api-request',
  id,
  timestamp: at(seconds),
  querySource,
});
const says = (seconds: number, id: string, ...content: object[]) => ({
  type: 'assistant',
  timestamp: at(seconds),
  message: { id, content: content.length ? content : [{ type: 'text', text: 'SECRET' }] },
});
const use = (id: string, name: string) => ({ type: 'tool_use', id, name, input: { path: '/SECRET' } });
const callStarted = (seconds: number, toolUseId: string, name: string) => ({
  type: 'call-started',
  timestamp: at(seconds),
  toolUseId,
  name,
});
const result = (seconds: number, id: string) => ({
  type: 'user',
  uuid: `result-${id}`,
  timestamp: at(seconds),
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'SECRET' }] },
});

const jsonl = (lines: object[]) => lines.map((line) => JSON.stringify(line));

function dispatch(seconds: number, name: string, message: string, tokens: number) {
  const line = says(seconds, name, { ...use(name, 'mcp__coordinator__open_worker'), input: { name, message } });
  return {
    ...line,
    toolInputStreamMs: 750,
    message: {
      ...line.message,
      usage: { output_tokens: tokens + 500, output_tokens_details: { thinking_tokens: 500 } },
    },
  };
}

describe('readTranscript', () => {
  it('按整条回答估计转义，排除短文、中文不足四成及无用量的旧记录', () => {
    const { calls } = readTranscript(
      jsonl([
        dispatch(1, 'a', '文'.repeat(300), 800),
        dispatch(2, 'b', '文'.repeat(199), 800),
        dispatch(3, 'c', '文'.repeat(250) + 'x'.repeat(500), 2000),
        says(4, 'd', use('d', 'open_worker')),
        says(5, 'e', { type: 'text', text: '文'.repeat(400) }),
        dispatch(6, 'e', '文'.repeat(300), 800),
      ]),
    );
    expect([...calls.values()].map((call) => call.escaped)).toEqual([true, undefined, undefined, undefined, false]);
  });

  const lines = jsonl([
    user(0, 'u1'),
    request(1, 'r1'),
    request(1.5, 'r1'), // on record twice before its answer
    says(3, 'm1', { type: 'thinking', thinking: 'SECRET' }),
    says(4, 'm1', use('t1', 'Bash')),
    callStarted(4.5, 't1', 'Bash'),
    queued(5, 'u2'),
    result(6.5, 't1'),
    request(7, 'title', 'generate_session_title'),
    request(8, 'r2'),
    says(9, 'm2', use('t2', 'Read')),
    result(9.2, 't2'),
  ]);

  it('输入对上它后面的第一个请求，第一段输出取这个请求的第一行；别的用途的请求不算', () => {
    const { requests } = readTranscript(lines);
    expect(requests.get('u1')).toEqual({ at: START + 1000, output: START + 3000 });
    expect(requests.get('u2')).toEqual({ at: START + 8000, output: START + 9000 });
  });

  it('工具从 call-started 量到结果；没有 call-started 的没有开始时间', () => {
    expect([...readTranscript(lines).calls.values()]).toEqual([
      { name: 'Bash', asked: START + 4000, start: START + 4500, end: START + 6500 },
      { name: 'Read', asked: START + 9000, end: START + 9200 },
    ]);
  });

  it('整份记录再出现一遍，每个请求和工具仍只算一次', () => {
    const later = lines.map((line) => line.replaceAll('2026-12-20T', '2026-12-21T'));
    expect(readTranscript([...lines, ...later])).toEqual(readTranscript(lines));
  });

  it('出错的回复不算输出，读不懂的行跳过', () => {
    const { requests } = readTranscript([
      ...jsonl([user(0, 'u1'), request(1, 'r1')]),
      '{"type":"assistant","mess',
      ...jsonl([{ ...says(2, 'e1'), isApiErrorMessage: true }, says(5, 'm1')]),
    ]);
    expect(requests.get('u1')).toEqual({ at: START + 1000, output: START + 5000 });
  });
});

// ---- a whole home ----

interface Item {
  kind: string;
  created: number;
  sent?: number;
  uuid?: string;
}

const input = (created: number, sent: number, uuid: string): Item => ({ kind: 'user_message', created, sent, uuid });
const item = (created: number, kind: string): Item => ({ kind, created });

function fillStore(path: string, transcripts: string) {
  const sessions: {
    id: string;
    agent: 'claude' | 'codex' | 'pi';
    owner?: string;
    items: Item[];
    transcript?: object[];
  }[] = [
    {
      id: 'as_pi',
      agent: 'pi',
      items: [input(0, 0.6, 'p1'), item(2, 'assistant_text'), input(4, 4, 'p2')],
      transcript: [
        { type: 'custom', customType: 'other', timestamp: at(0.62) },
        { type: 'custom', customType: 'vibench-first-request', timestamp: at(0.75) },
        { type: 'custom', customType: 'vibench-first-request', timestamp: at(1) },
      ],
    },
    {
      id: 'as_old_pi',
      agent: 'pi',
      items: [input(0, 0.7, 'old'), item(3, 'assistant_text')],
      transcript: [{ type: 'message', message: { role: 'assistant' }, timestamp: at(2) }],
    },
    {
      id: 'as_worker',
      agent: 'claude',
      items: [
        input(0, 0.5, 'w1'), // new
        item(0.4, 'session_started'),
        item(4, 'assistant_text'),
        item(5, 'turn_end'),
        input(10, 10, 'w2'), // running, idle
        item(12, 'tool_call'),
        input(13, 13, 'w3'), // running, busy
        item(20, 'turn_end'),
        item(30, 'session_ended'),
        input(100, 102, 'w4'), // resumed
        item(101.9, 'session_started'),
        item(110, 'turn_end'),
      ],
      transcript: [
        // Lines longer than the pieces a transcript is read in.
        { type: 'api-request-blob', data: 'SECRET'.repeat(300_000) },
        user(0.6, 'w1'),
        request(2.5, 'r1'),
        { ...says(4.5, 'm1'), long: '汉'.repeat(900_000) },
        user(10, 'w2'),
        request(10.1, 'r2'),
        says(11.1, 'm2', use('t1', 'Bash')),
        callStarted(11.2, 't1', 'Bash'),
        result(16.2, 't1'),
        queued(16.2, 'w3'),
        request(16.3, 'r3'),
        says(17.3, 'm3', use('t2', 'Read')),
        result(17.5, 't2'),
        user(102.1, 'w4'),
        request(103, 'r4'),
        says(107, 'm4'),
      ],
    },
    {
      id: 'as_codex',
      agent: 'codex',
      items: [
        input(0, 2.4, 'c1'),
        item(2.3, 'session_started'),
        item(7.4, 'tool_call'),
        input(8, 8, 'c2'), // busy: the next output may belong to c1
        item(9, 'assistant_text'),
      ],
    },
    {
      id: 'as_router',
      agent: 'claude',
      items: [input(0, 0.1, 'r1')],
      transcript: [
        user(0.1, 'r1'),
        dispatch(1009, 'first', '文'.repeat(300), 350),
        dispatch(2003, 'second', '文'.repeat(300), 850),
        dispatch(3002, 'other', '文'.repeat(300), 850),
      ], // from before claude wrote api-request lines
    },
    {
      id: 'as_issue',
      agent: 'claude',
      owner: 'issue',
      items: [input(200, 201, 'i1')],
      transcript: [user(201, 'i1'), request(202, 'r1'), says(205, 'm1')],
    },
  ];
  writeDeviceStore(
    path,
    sessions.map(({ id, agent }) => ({ id, agent })),
  );
  const store = new DatabaseSync(path);
  const update = store.prepare('UPDATE as_sessions SET owner = ?, cwd = ?, transcript_path = ? WHERE id = ?');
  const insert = store.prepare(
    `INSERT INTO as_items (session_id, kind, data, input_uuid, sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  mkdirSync(join(transcripts, '-SECRET'), { recursive: true });
  for (const { id, owner, items, transcript } of sessions) {
    // Recorded on another path: --transcripts says where the directory is now.
    update.run(owner ?? 'coordinator', '/SECRET', transcript ? `/SECRET/projects/-SECRET/${id}.jsonl` : null, id);
    for (const { kind, created, sent, uuid } of items)
      insert.run(
        id,
        kind,
        '{"text":"SECRET"}',
        uuid ?? null,
        sent === undefined ? null : at(sent),
        at(created),
        at(created),
      );
    if (transcript) writeFileSync(join(transcripts, '-SECRET', `${id}.jsonl`), `${jsonl(transcript).join('\n')}\n`);
  }
  // As a stopped Dispatcher leaves it: in WAL mode, without a -wal.
  store.exec('PRAGMA journal_mode = WAL');
  store.close();
}

function fillServer(path: string) {
  const quiet = { info() {}, warn() {}, error() {} };
  const { $client: db } = openDatabase(path, { backup: false, logger: quiet });
  db.exec(`
    INSERT INTO crd_worker_sessions (coordinator_id, name, n, session_id, started_at) VALUES
      ('crd_T', 'pi', 1, 'as_pi', '${at(0)}'), ('crd_T', 'old-pi', 1, 'as_old_pi', '${at(0)}'),
      ('crd_T', 'SECRET-worker', 1, 'as_worker', '${at(0)}'), ('crd_T', 'SECRET-codex', 1, 'as_codex', '${at(0)}');
    INSERT INTO crd_router_sessions (coordinator_id, n, session_id, mode, started_at)
      VALUES ('crd_T', 1, 'as_router', 'full', '${at(0)}');
  `);
  const batch = db.prepare(
    `INSERT INTO crd_batches (coordinator_id, n, created_at, state, through_entry, text) VALUES ('crd_T', ?, ?, 'done', 0, 'SECRET')`,
  );
  const call = db.prepare(
    `INSERT INTO crd_entries (coordinator_id, seq, at, kind, "from", links, content, by_batch, rejected)
     VALUES ('crd_T', ?, ?, 'router.call', 'router', ?, ?, ?, ?)`,
  );
  let seq = 0;
  const calls = (n: number, start: number, list: [number, string, object, string[], boolean?][]) => {
    batch.run(n, at(start));
    for (const [seconds, tool, args, links, rejected] of list)
      call.run(++seq, at(seconds), JSON.stringify(links), JSON.stringify({ tool, args }), n, rejected ? 1 : 0);
  };
  // Two steps: a Task, then the Worker for it. The refused call does not count.
  calls(1, 1000, [
    [1006, 'create_task', { title: 'SECRET' }, ['T1']],
    [1008, 'open_worker', { task: 'T1' }, [], true],
    [1010, 'open_worker', { name: 'first', task: 'T1', message: 'SECRET' }, ['w', 'T1']],
  ]);
  // One step.
  calls(2, 2000, [[2004, 'open_worker', { name: 'second', new_task: { title: 'SECRET' }, task: 'T2' }, ['w', 'T2']]]);
  // A Worker for a Task that was there before: a dispatch, but not of a new Task.
  calls(3, 3000, [
    [3002, 'create_task', { title: 'SECRET' }, ['T3']],
    [3003, 'open_worker', { task: 'T1' }, ['w', 'T1']],
  ]);
  calls(4, 4000, [[4001, 'message_worker', { message: 'SECRET' }, ['w']]]);
  // Nothing dispatched.
  calls(5, 5000, [[5001, 'set_task_status', {}, ['T1']]]);
  db.close();
}

const logLine = (seconds: number, text: string) => `${at(seconds)} ERR ${at(seconds)} ${text}\n`;
const LOG =
  logLine(0, 'INFO starting {"config":"/SECRET"}') +
  logLine(12, 'INFO connected {"url":"SECRET"}') +
  logLine(50, 'WARN disconnected {}') +
  logLine(51, 'INFO connected {"url":"SECRET"}') + // only the connection came back
  logLine(100, 'INFO starting {}') + // never got through
  logLine(200, 'INFO starting {}') +
  logLine(201, 'INFO connected {}');

describe('measure', () => {
  let sources: Sources;
  let report: Report;
  let directory: string;

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'agent-latency-test-'));
    sources = {
      db: join(directory, 'vibench.sqlite'),
      deviceDbs: [join(directory, 'sessions.sqlite')],
      log: join(directory, 'dispatcher.log'),
      transcripts: join(directory, 'projects'),
    };
    fillServer(sources.db);
    fillStore(sources.deviceDbs[0]!, sources.transcripts!);
    // The older half was rotated away.
    writeFileSync(`${sources.log}.1`, LOG.slice(0, LOG.indexOf('\n') + 1));
    writeFileSync(sources.log, LOG.slice(LOG.indexOf('\n') + 1));
    // Nothing can be written beside the databases, not even for a moment.
    chmodSync(directory, 0o500);
    report = measure(sources);
    chmodSync(directory, 0o700);
  });

  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  const start = (role: string, agent: string, situation: string, from = report) =>
    from.starts.find((group) => group.role === role && group.agent === agent && group.situation === situation);
  const p50 = (group: ReturnType<typeof start>) =>
    group && {
      ready: group.ready?.p50,
      request: group.request?.p50,
      output: group.output?.p50,
      total: group.total?.p50,
    };

  it('分出新会话、恢复和进行中（空闲、正忙），各段分开算', () => {
    expect(p50(start('worker', 'claude', 'new'))).toEqual({ ready: 500, request: 2000, output: 2000, total: 4500 });
    expect(p50(start('worker', 'claude', 'idle'))).toEqual({ ready: 0, request: 100, output: 1000, total: 1100 });
    expect(p50(start('worker', 'claude', 'busy'))).toEqual({ ready: 0, request: 3300, output: 1000, total: 4300 });
    expect(p50(start('worker', 'claude', 'resume'))).toEqual({ ready: 2000, request: 1000, output: 4000, total: 7000 });
    expect(p50(start('issue', 'claude', 'new'))).toEqual({ ready: 1000, request: 1000, output: 3000, total: 5000 });
  });

  it('Pi 只取第一条输入的首个请求标记，旧会话和后续输入不推算', () => {
    expect(start('worker', 'pi', 'new')).toMatchObject({ inputs: 2, request: { n: 1, p50: 150 }, total: { n: 2 } });
    expect(start('worker', 'pi', 'busy')?.request).toBeNull();
  });

  it('没有请求那一行就没有数据，不推算；Codex 只有就绪和合计，正忙时连合计也没有', () => {
    const none = { request: undefined, output: undefined };
    expect(p50(start('router', 'claude', 'new'))).toEqual({ ready: 100, ...none, total: undefined });
    expect(p50(start('worker', 'codex', 'new'))).toEqual({ ready: 2400, ...none, total: 7400 });
    expect(p50(start('worker', 'codex', 'busy'))).toEqual({ ready: 0, ...none, total: undefined });
    expect(printReport(report)).toMatch(/Router claude 新会话 .*0\.10 \/ 0\.10 \/ 0\.10 +没有数据 +没有数据 +没有数据/);
  });

  it('Router：到第一次派工，到新 Task 的 Worker 开出来，分两步时多出来的一趟', () => {
    const { dispatch, open, extraTrip, oneCall } = report.router;
    expect(dispatch).toMatchObject({ n: 4, max: 10_000 });
    expect(open).toMatchObject({ n: 2, p50: 10_000 });
    expect(extraTrip).toMatchObject({ n: 1, p50: 4000 });
    expect(oneCall).toBe(1);
    expect(report.router.writeArgs).toMatchObject({ n: 2, p50: 750 });
    expect(report.router.escapes).toEqual({ escaped: 1, total: 2 });
    expect(printReport(report)).toContain('写成转义的（估算）：1 / 2');
  });

  it('Dispatcher：从启动到第一次连上；重连不算，没连上的写出来', () => {
    expect(report.dispatcher.starts).toEqual([
      { at: at(0), ms: 12_000 },
      { at: at(100), ms: null },
      { at: at(200), ms: 1000 },
    ]);
    expect(report.dispatcher.connected).toMatchObject({ n: 2, max: 12_000 });
  });

  it('工具按名字合计，没有开始时间的只计次数', () => {
    expect(report.tools.filter((row) => !row.tool.endsWith('open_worker'))).toMatchObject([
      { tool: 'Bash', calls: 1, time: { n: 1, p50: 5000 }, totalMs: 5000 },
      { tool: 'Read', calls: 1, time: null, totalMs: 0 },
    ]);
  });

  it('--since、--until 按开始的那一刻取；会话之前的输入仍然决定是不是新会话', () => {
    const later = measure(sources, { since: START + 9000, until: START + 150_000 });
    expect(later.starts.map(({ role, situation }) => `${role} ${situation}`)).toEqual([
      'worker resume',
      'worker idle',
      'worker busy',
    ]);
    expect(later.dispatcher.starts).toEqual([{ at: at(100), ms: null }]);
    expect(later.router.dispatch).toBeNull();
    expect(later.router.escapes).toBeNull();
    expect(later.router.writeArgs).toBeNull();
    expect(printReport(later)).toContain('没有数据');
  });

  it('输出里没有正文、路径和名字，库旁边没有留下文件', () => {
    expect(printReport(report) + JSON.stringify(report)).not.toContain('SECRET');
    expect(readdirSync(directory).sort()).toEqual([
      'dispatcher.log',
      'dispatcher.log.1',
      'projects',
      'sessions.sqlite',
      'vibench.sqlite',
    ]);
  });
});
