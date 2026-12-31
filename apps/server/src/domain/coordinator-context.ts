import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { and, eq, between, sql, asc, desc } from 'drizzle-orm';
import {
  crdBatchAttempts as attempts,
  crdBatches as batches,
  crdRouterSessions as routers,
  crdWorkerSessions as workers,
  crdWorkers,
  crdQuestions,
  crdEntries as entries,
  OWNER,
} from '@vibench/coordinator';
import {
  asReplicaSessions as sessions,
  asReplicaItems as items,
  asReplicaSync,
  inspectText,
  inspectToolCopy,
  segment,
} from '@vibench/sessions';
import type {
  ContextPage,
  ContextRow,
  ContextRecord,
  ContextBrief,
  ContextDirectory,
  ContextSession,
  ContextMakeup,
} from '@vibench/http';
import type { CommandPayload, ResultPayload } from '@vibench/protocol';
import type { Db } from '../db/client.ts';
import { devices } from '../db/schema.ts';
import type { CommandOutcome, DispatcherGateway } from '../gateway/gateway.ts';
import { invalidRequest, notFound } from '../errors.ts';

type Item = typeof items.$inferSelect;
type Request = CommandPayload<'sessions.inspect'>;
type Native = ResultPayload<'sessions.inspect'>['rows'][number];
type PageOptions = {
  before?: string;
  after?: string;
  around?: string;
  limit?: number;
  query?: string;
  briefOnly?: boolean;
};
const unavailable = () => notFound('会话记录');

/** The transcript and tool arguments can repeat every answer in a group. Hide the session until all are public. */
export function blindSession(db: Db, sid: string) {
  const q = crdQuestions;
  return !!db
    .select({ n: q.n })
    .from(workers)
    .innerJoin(q, eq(q.coordinatorId, workers.coordinatorId))
    .where(
      and(
        eq(workers.sessionId, sid),
        eq(q.status, 'open'),
        sql`json_extract(${q.deputy}, '$.sessionId') = ${sid} and json_extract(${q.deputy}, '$.shownAt') is null`,
      ),
    )
    .limit(1)
    .get();
}
const bad = () => invalidRequest('读取位置无效，请刷新');
const size = 32;

export function briefRange(
  text: string,
  attempts: { via: string; text: string; batch: string }[],
  verified: boolean,
): ContextBrief {
  const unknown = { state: 'unknown' } as const;
  const a = attempts[0];
  if (!verified || attempts.length !== 1 || !a || a.text !== text || !a.batch) return unknown;
  if (a.via === 'deliver') return text === a.batch || text.startsWith(a.batch + '\n\n') ? { state: 'none' } : unknown;
  if (a.via !== 'replace') return unknown;
  const mark = '\n\n' + a.batch,
    end = text.indexOf(mark),
    tail = end + mark.length;
  if (
    end <= 0 ||
    text.lastIndexOf(mark) !== end ||
    !text.slice(0, end).trim() ||
    !(tail === text.length || text.startsWith('\n\n', tail))
  )
    return unknown;
  return { state: 'confirmed', end };
}
export function uniqueCall(args: unknown, all: unknown[]) {
  const matches = all.map((a, i) => (isDeepStrictEqual(args, a) ? i : -1)).filter((i) => i >= 0);
  return matches.length === 1 ? matches[0]! : -1;
}
function summary(row: ContextRow, q?: string): ContextRow {
  const hits: number[] = [];
  if (q && !row.hits)
    for (let i = row.text.indexOf(q); i !== -1 && hits.length < 4096; i = row.text.indexOf(q, i + q.length))
      hits.push(i);
  return { ...row, text: segment(row.text, 0, 240), hits: row.hits ?? (q ? hits : undefined) };
}
function copy(i: Item, result = false): ContextRow {
  const d = i.data,
    r = i.detail?.result;
  const base = {
    key: (result ? 'r' : 'i') + i.id,
    sid: i.sessionId,
    at: i.createdAt,
    turn: i.turn,
    inferred: i.turnInferred,
    source: 'copy' as const,
  };
  let fields: Partial<ContextRow> = {},
    text: string = d.kind;
  if (d.kind === 'user_message') {
    text = d.text;
    fields = {
      kind: 'input',
      state: i.inHistoryAt ? '已进入历史' : i.sentAt ? '已交给运行时' : '送达未确认',
      evidence: [i.origin, i.inputUuid, i.delivery, i.sentAt, i.inHistoryAt].filter(Boolean).join(' · '),
    };
  } else if (d.kind === 'assistant_text') {
    text = d.text;
    fields = { kind: 'text' };
  } else if (d.kind === 'tool_call') {
    const safe = inspectToolCopy(i.detail?.input ?? d.summary, r, d.toolUseId);
    text = result ? safe.output : safe.input;
    fields = {
      kind: result ? 'result' : 'call',
      toolId: d.toolUseId,
      tool: d.name,
      state: d.state,
      failed: d.state === 'error',
      omitted: text.includes('已省略]') || (result ? r?.truncated : !i.detail?.input),
      ...(r ? { pair: (result ? 'i' : 'r') + i.id, preview: result ? undefined : segment(safe.output, 0, 100) } : {}),
    };
  } else if (d.kind === 'context_cleared') fields.kind = 'clear';
  else if (d.kind.includes('compact')) fields.kind = 'compact';
  else fields.omitted = true;
  return { ...base, kind: 'event', ...fields, text, length: text.length };
}
function native(sid: string, b: Native, local?: Item): ContextRow {
  const { seq, index, ...rest } = b;
  return {
    ...rest,
    key: 'e' + seq + '-' + index,
    sid,
    source: 'native',
    turn: local?.turn ?? null,
    inferred: local?.turnInferred,
    evidence: 'seq ' + seq + ' · block ' + index + (local ? ' · item ' + local.id : ''),
  };
}
function pair(rows: ContextRow[]) {
  const groups = new Map<string, ContextRow[]>();
  for (const row of rows)
    if (row.toolId) {
      const g = groups.get(row.toolId) ?? [];
      g.push(row);
      groups.set(row.toolId, g);
    }
  for (const group of groups.values()) {
    const calls = group.filter((r) => r.kind === 'call'),
      results = group.filter((r) => r.kind === 'result');
    for (const row of group) {
      const others = row.kind === 'call' ? results : calls;
      if (calls.length === 1 && results.length === 1) {
        const other = others[0]!;
        row.pair = other.key;
        row.tool ??= other.tool;
        row.turn ??= other.turn;
        if (row.kind === 'call') row.preview = segment(other.text, 0, 100);
      } else if (others.length) {
        delete row.pair;
        delete row.preview;
        row.candidates = others.map((r) => r.key);
      }
    }
  }
}
function digest(...values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 20);
}

export function contextReader(
  db: Db,
  gateway: DispatcherGateway,
  id: string,
  device: string,
  title: string,
  now: () => Date,
) {
  function session(sid: string) {
    const r = db
      .select()
      .from(routers)
      .where(and(eq(routers.coordinatorId, id), eq(routers.sessionId, sid)))
      .get();
    const w =
      !r &&
      db
        .select()
        .from(workers)
        .where(and(eq(workers.coordinatorId, id), eq(workers.sessionId, sid)))
        .get();
    const s = db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sid), eq(sessions.owner, OWNER), eq(sessions.deviceId, device)))
      .get();
    const link = db.select().from(asReplicaSync).where(eq(asReplicaSync.sessionId, sid)).get();
    if (!(r || w) || !s || (link && link.deviceId !== device) || (w && blindSession(db, sid))) throw unavailable();
    return { s, r };
  }
  function directory(): ContextDirectory {
    const archived = new Set(
      db
        .select()
        .from(crdWorkers)
        .where(eq(crdWorkers.coordinatorId, id))
        .all()
        .filter((w) => w.status === 'archived')
        .map((w) => w.name),
    );
    const registrations = [
      ...db.select().from(routers).where(eq(routers.coordinatorId, id)).orderBy(desc(routers.n)).all(),
      ...db.select().from(workers).where(eq(workers.coordinatorId, id)).orderBy(workers.name, desc(workers.n)).all(),
    ];
    const list: ContextSession[] = registrations.map((reg) => {
      const router = !('name' in reg),
        name = 'name' in reg ? reg.name : 'Router';
      const s = db
        .select({ agent: sessions.agent, model: sessions.model, observed: sessions.observedModel })
        .from(sessions)
        .where(and(eq(sessions.id, reg.sessionId), eq(sessions.deviceId, device), eq(sessions.owner, OWNER)))
        .get();
      return {
        id: reg.sessionId,
        name,
        router,
        n: reg.n,
        start: reg.startedAt,
        end: reg.endedAt,
        archived: !router && archived.has(name),
        device,
        agent: s?.agent ?? '未知',
        model: s?.model ?? null,
        observed: s?.observed ?? null,
      };
    });
    return { title, at: now().toISOString(), sessions: list };
  }
  async function read(q: Request): Promise<{ availability: ContextPage['availability']; rows: Native[] }> {
    if (!gateway.isOnline(device)) return { availability: 'offline', rows: [] };
    let cursor: Request | undefined = q;
    const rows: Native[] = [];
    while (cursor) {
      const answer: CommandOutcome<'sessions.inspect'> = await gateway.sendCommand(
        device,
        'sessions.inspect',
        cursor,
        8000,
      );
      if (!answer.ok)
        return { availability: answer.error.code === 'command_timeout' ? 'timeout' : 'unavailable', rows: [] };
      const { next, state }: ResultPayload<'sessions.inspect'> = answer.payload;
      rows.push(...answer.payload.rows);
      if (!next || next.seq > q.to || q.offset !== undefined) return { availability: state, rows };
      if (next.seq < cursor.from || (next.seq === cursor.from && next.index <= (cursor.index ?? 0))) throw bad();
      cursor = { ...q, from: next.seq, index: next.index };
    }
    return { availability: 'unavailable', rows: [] };
  }
  /** Read on the device at each call and not kept. The effort is the card's: a Worker's only as its Agent said it. */
  async function makeup(sid: string): Promise<ContextMakeup> {
    const { s, r } = session(sid);
    const row = db.select({ name: devices.name }).from(devices).where(eq(devices.id, device)).get();
    const about = {
      agent: s.agent,
      model: s.model,
      effort: s.observedEffort ?? (r ? s.effort : null),
      device: { id: device, name: row?.name ?? device },
    };
    const without = (state: 'offline' | 'timeout' | 'failed') => ({
      ...about,
      state,
      usedTokens: null,
      windowTokens: null,
    });
    if (!gateway.isOnline(device)) return without('offline');
    const answer = await gateway.sendCommand(device, 'sessions.context', { sessionId: sid }, 8000);
    if (answer.ok) return { ...about, ...answer.payload };
    const { code } = answer.error;
    return without(code === 'command_timeout' ? 'timeout' : code === 'dispatcher_offline' ? 'offline' : 'failed');
  }
  function startup(s: typeof sessions.$inferSelect): ContextRow {
    const text = s.launch.systemPrompt ?? s.launch.systemAppend ?? '';
    return {
      key: 'system',
      sid: s.id,
      source: 'launch',
      kind: 'system',
      turn: null,
      at: s.startedAt ?? '',
      text,
      length: text.length,
      state: s.launch.systemPrompt ? '整段指令' : s.launch.systemAppend ? '追加指令' : '未保留启动指令',
    };
  }
  function firstInput(sid: string, n: number) {
    const first = db
      .select()
      .from(items)
      .where(and(eq(items.sessionId, sid), eq(items.origin, 'coordinator_batch'), eq(items.kind, 'user_message')))
      .orderBy(asc(items.ord))
      .get();
    const list = db
      .select({
        text: attempts.text,
        via: attempts.via,
        batch: batches.text,
        n: attempts.n,
        started: attempts.startedAt,
      })
      .from(attempts)
      .innerJoin(batches, and(eq(batches.coordinatorId, id), eq(batches.n, attempts.batch)))
      .where(
        and(
          eq(attempts.coordinatorId, id),
          eq(attempts.routerSession, n),
          first?.inputUuid ? eq(attempts.inputId, first.inputUuid) : undefined,
        ),
      )
      .orderBy(attempts.startedAt)
      .limit(2)
      .all();
    const a = list[0];
    const row: ContextRow | undefined = first
      ? copy(first)
      : a
        ? {
            key: 'attempt',
            source: 'attempt',
            kind: 'input',
            sid,
            at: a.started,
            turn: null,
            text: a.text,
            length: a.text.length,
            state: '送达未确认',
          }
        : undefined;
    const brief = briefRange(row?.text ?? '', list, !!first?.inputUuid);
    if (row && a) {
      row.evidence = (row.evidence ?? '') + ' · ' + a.via + ' · 尝试 ' + a.n;
      if (a.n > 1) row.kind = 'retry';
    }
    return { row, brief };
  }
  function item(sid: string, i: number) {
    return db
      .select()
      .from(items)
      .where(and(eq(items.sessionId, sid), eq(items.id, i)))
      .get();
  }
  function position(i: Item) {
    if (i.seq !== null) return i.seq;
    return db
      .select({ seq: sql<number>`coalesce(max(${items.seq}),0)` })
      .from(items)
      .where(and(eq(items.sessionId, i.sessionId), sql`${items.id}<${i.id}`))
      .get()!.seq;
  }
  // Items without native seq (especially submitted inputs) stay after the preceding item.
  // Compute that boundary in SQL so scanning a page never materialises every historical input.
  const location = sql<number>`coalesce(${items.seq}, (
    select max(prev.seq) from as_replica_items prev
    where prev.session_id = ${items.sessionId} and prev.id < ${items.id}
  ), 0)`;
  async function page(sid: string, opts: PageOptions): Promise<ContextPage> {
    const { s, r } = session(sid),
      q = opts.query,
      limit = opts.limit ?? 80;
    const intro = r ? firstInput(sid, r.n) : undefined;
    const first = intro?.row,
      brief = intro?.brief;
    const fixed = { first: first && summary(first), brief };
    if (opts.briefOnly)
      return {
        ...fixed,
        availability: 'available',
        rows:
          first && brief?.state === 'confirmed' ? [summary({ ...first, text: first.text.slice(0, brief.end) }, q)] : [],
      };
    const token = opts.before ?? opts.after;
    const bound = db
      .select({ last: sql<number>`coalesce(max(${items.id}),0)` })
      .from(items)
      .where(eq(items.sessionId, sid))
      .get()!.last;
    const sign = (a: number, b: number, c: number, d: number) =>
      [a, b, c, d, digest(id, sid, q, limit, a, b, c, d)].join('.');
    let top = s.lastSeq,
      last = bound,
      block = Math.floor(top / size),
      skip = 0;
    if (token !== undefined) {
      const [a, b, c, d] = token.split('.').map(Number) as [number, number, number, number];
      if (
        ![a, b, c, d].every(Number.isSafeInteger) ||
        token !== sign(a, b, c, d) ||
        a > s.lastSeq ||
        b > bound ||
        a < 0 ||
        b < 0 ||
        c < 0 ||
        c > Math.floor(a / size)
      )
        throw bad();
      top = a;
      last = b;
      block = c;
      skip = d;
    } else if (opts.around) {
      const key = opts.around;
      const target = /^[ir]\d+$/.test(key) ? item(sid, +key.slice(1)) : undefined;
      if (/^[ir]/.test(key) && (!target || (key[0] === 'r' && !target.detail?.result))) throw unavailable();
      if (/^[tu]/.test(key) && call(+key.slice(1)).sid !== sid) throw unavailable();
      const seq = target ? position(target) : /^e\d+-\d+$/.test(key) ? Number(key.slice(1).split('-')[0]) : 0;
      if (seq > top) throw unavailable();
      block = Math.floor(seq / size);
    }
    const from = block * size,
      to = Math.min(top, from + size - 1);
    const data = await read({ sessionId: sid, from, to, query: q || undefined });
    const local = db
      .select()
      .from(items)
      .where(and(eq(items.sessionId, sid), sql`${items.id}<=${last}`, between(location, from, to)))
      .orderBy(items.id)
      .all();
    const combined: { seq: number; row: ContextRow }[] = [];
    if (!from) combined.push({ seq: -1, row: startup(s) });
    if (!from && first?.source === 'attempt') combined.push({ seq: 0, row: first });
    for (const b of data.rows) {
      const i = local.find((i) => i.seq === b.seq && (!b.toolId || b.toolId === i.toolUseId));
      combined.push({ seq: b.seq, row: native(sid, b, i) });
    }
    for (const i of local) {
      const row = first?.key === 'i' + i.id ? first : copy(i),
        seq = position(i);
      if (r && row.kind === 'input' && i.inputUuid && row !== first) {
        const retry = db
          .select({ n: attempts.n })
          .from(attempts)
          .where(
            and(eq(attempts.coordinatorId, id), eq(attempts.routerSession, r.n), eq(attempts.inputId, i.inputUuid)),
          )
          .get();
        if (retry && retry.n > 1) {
          row.kind = 'retry';
          row.evidence += ' · 尝试 ' + retry.n;
        }
      }
      if (!data.rows.some((b) => b.seq === i.seq && b.kind === row.kind && (!row.toolId || b.toolId === row.toolId)))
        combined.push({ seq, row });
      if (row.kind === 'call' && i.detail?.result && (data.availability !== 'available' || !row.toolId))
        combined.push({ seq, row: copy(i, true) });
    }
    const all = combined.sort((a, b) => a.seq - b.seq).map((x) => x.row);
    pair(all);
    // Only interpolate between known observations of the same turn. Unknown spans keep their place.
    let startTurn = -1;
    for (const [index, current] of all.entries()) {
      if (current.turn == null) continue;
      if (all[startTurn]?.turn === current.turn) {
        for (let n = startTurn + 1; n < index; n++) {
          all[n]!.turn = current.turn;
          all[n]!.inferred = true;
        }
      }
      startTurn = index;
    }
    const anchor = opts.around ? all.findIndex((x) => x.key === opts.around) : -1;
    if (opts.around?.startsWith('e') && anchor < 0) throw unavailable();
    const forward = opts.after !== undefined;
    if (skip < 0 || skip > all.length) throw bad();
    const end =
      anchor >= 0
        ? Math.min(all.length, anchor + Math.ceil(limit / 2))
        : forward
          ? Math.min(all.length, skip + limit)
          : all.length - skip;
    const start = forward ? skip : Math.max(0, end - limit);
    const rows = all.slice(start, end).map((row) => {
      const result = summary(row, q);
      if (row.key === first?.key && brief?.state === 'confirmed') result.text = segment(row.text, brief.end + 2, 240);
      return result;
    });
    return {
      ...fixed,
      availability: data.availability,
      rows,
      before: start ? sign(top, last, block, all.length - start) : block ? sign(top, last, block - 1, 0) : undefined,
      after: end < all.length ? sign(top, last, block, end) : to < top ? sign(top, last, block + 1, 0) : undefined,
    };
  }
  function call(seq: number): ContextRow {
    const entry = db
      .select()
      .from(entries)
      .where(and(eq(entries.coordinatorId, id), eq(entries.seq, seq)))
      .get();
    if (!entry || !entry.sessionId || !['router.call', 'worker.call'].includes(entry.kind)) throw unavailable();
    const { sessionId: sid, content: c, turn } = entry;
    session(sid);
    const tool = String(c.tool),
      builtin = c.builtin === true;
    const options = db
      .select()
      .from(items)
      .where(and(eq(items.sessionId, sid), eq(items.kind, 'tool_call'), turn ? eq(items.turn, turn) : undefined))
      .all();
    const candidates = options.filter(
      (i) =>
        i.data.kind === 'tool_call' &&
        (builtin
          ? i.id === c.item
          : i.data.name === 'mcp__coordinator__' + tool ||
            (i.detail?.input?.server === 'coordinator' && i.detail.input.tool === tool) ||
            (i.detail?.input?.ServerName === 'coordinator' && i.detail.input.ToolName === tool)),
    );
    const matches = candidates.map((i) =>
      i.detail?.input?.server === 'coordinator'
        ? i.detail.input.arguments
        : i.detail?.input?.ServerName === 'coordinator'
          ? i.detail.input.Arguments
          : i.detail?.input,
    );
    const index = builtin ? 0 : uniqueCall(c.args, matches);
    const match = candidates[index];
    const siblings = turn
      ? db
          .select({ c: entries.content })
          .from(entries)
          .where(
            and(
              eq(entries.coordinatorId, id),
              eq(entries.sessionId, sid),
              eq(entries.turn, turn),
              eq(entries.kind, entry.kind),
            ),
          )
          .all()
          .filter((e) => e.c.tool === c.tool && isDeepStrictEqual(e.c.args, c.args))
      : [];
    if (match && (builtin || (turn && !match.turnInferred && siblings.length === 1)))
      return { ...copy(match), evidence: builtin ? '条目 ID' : '同一回合按完整参数匹配' };
    const text = inspectText(c.args);
    return {
      key: 't' + seq,
      sid,
      turn,
      at: entry.at,
      source: 'thread',
      kind: 'call',
      tool,
      text,
      length: text.length,
      candidates: candidates.map((i) => 'i' + i.id),
      state: candidates.length ? '无法确定对应哪次返回' : c.returned ? '只保留引用' : 'Thread 记录',
      pair: c.result != null || c.rejection ? 'u' + seq : undefined,
      failed: !!c.rejection,
    };
  }
  async function record(sid: string, key: string, cursor?: number): Promise<ContextRecord> {
    const { s, r } = session(sid);
    // Keep the numeric cursor monotonic while binding it to a specific retained record.
    const scale = 2 ** 21;
    const offset = cursor === undefined ? 0 : Math.floor(cursor / scale);
    const continuation = (at: number, length: number) =>
      at * scale + (parseInt(digest(id, sid, key, at, length).slice(0, 6), 16) % scale);
    if (cursor !== undefined && offset === 0) throw bad();
    let row: ContextRow | undefined;
    let sliced = false;
    if (key === 'system') row = startup(s);
    else if (key === 'attempt' && r) {
      row = firstInput(sid, r.n).row;
      if (row?.key !== key) throw unavailable();
    } else if (/^[tu]\d+$/.test(key)) {
      const seq = +key.slice(1),
        base = call(seq);
      if (base.sid !== sid || base.key !== 't' + seq || (key[0] === 'u' && !base.pair)) throw unavailable();
      row = base;
      if (key.startsWith('u') && base.pair) {
        const c = db
          .select()
          .from(entries)
          .where(and(eq(entries.coordinatorId, id), eq(entries.seq, seq)))
          .get()!.content;
        const text = inspectText(c.result ?? c.rejection);
        row = { ...base, key, pair: base.key, kind: 'result', text, length: text.length };
      }
    } else if (/^[ir]\d+$/.test(key)) {
      const i = item(sid, +key.slice(1));
      if (i && (key[0] === 'i' || i.detail?.result)) row = copy(i, key[0] === 'r');
      if (i?.seq != null && key[0] === 'i' && i.toolUseId) {
        const page = await read({ sessionId: sid, from: i.seq, to: i.seq, toolId: i.toolUseId });
        const b = page.rows.filter((b) => b.kind === 'call');
        if (b.length === 1) return record(sid, 'e' + i.seq + '-' + b[0]!.index, cursor);
        if (row) {
          const reason = {
            available: '未找到原生调用',
            expired: '原生事件已清理',
            missing: '设备缺少会话',
            empty: '未保留原生事件',
            offline: '设备离线',
            timeout: '读取超时',
            unavailable: '设备不可用',
          };
          row.state = reason[page.availability] + '，仅显示副本';
        }
      }
    } else if (/^e\d+-\d+$/.test(key)) {
      const [from, index] = key.slice(1).split('-').map(Number) as [number, number];
      if (from > s.lastSeq || !Number.isSafeInteger(index)) throw unavailable();
      const b = (await read({ sessionId: sid, from, to: from, index, offset })).rows[0];
      if (!b || b.seq !== from || b.index !== index) throw unavailable();
      sliced = true;
      const linked = b.toolId
        ? db
            .select()
            .from(items)
            .where(and(eq(items.sessionId, sid), eq(items.toolUseId, b.toolId), eq(items.kind, 'tool_call')))
            .all()
        : [];
      const i = linked.length === 1 ? linked[0] : undefined;
      row = native(sid, b, i);
      if (!offset && b.toolId) {
        const start = Math.max(0, from - 63, Math.min(i?.seq ?? from - 63, from));
        const siblings = (
          await read({
            sessionId: sid,
            from: start,
            to: Math.min(s.lastSeq, start + 127),
            toolId: b.toolId,
          })
        ).rows.map((n) => native(sid, n, i));
        pair(siblings);
        const selected = siblings.find((n) => n.key === key);
        if (selected) row = { ...selected, text: b.text };
        if (!row.pair && !row.candidates && i && row.kind === 'call' && i.detail?.result) row.pair = 'r' + i.id;
        if (!row.pair && !row.candidates && i && row.kind === 'result') row.pair = 'i' + i.id;
      }
    } else throw bad();
    if (!row) throw unavailable();
    if (offset > row.length || (cursor !== undefined && cursor !== continuation(offset, row.length))) throw bad();
    const text = sliced ? row.text : segment(row.text, offset);
    const next = offset + text.length;
    return { row: { ...row, text }, next: next < row.length ? continuation(next, row.length) : undefined };
  }
  return { directory, page, record, makeup, call: (seq: number) => summary(call(seq)) };
}
