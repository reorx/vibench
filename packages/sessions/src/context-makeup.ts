import type { ResultPayload } from '@vibench/protocol';
import { and, asc, desc, eq, gt, inArray, isNull, lte } from 'drizzle-orm';
import * as agy from './adapters/agy/view.ts';
import * as claude from './adapters/claude/view.ts';
import * as codex from './adapters/codex/view.ts';
import { DEVICE_RETENTION_MS } from './device/sync.ts';
import type { Tx } from './host.ts';
import { inspectText, segment } from './inspect.ts';
import { asEvents, asItems, asSessions } from './schema.ts';

type Answer = ResultPayload<'sessions.context'>;
type Details = Extract<Answer, { state: 'available' }>;
type Part = Details['start']['parts'][number];
type Call = { name: string; text: string };
type RecordValue = Record<string, unknown>;
type Entry =
  | { kind: 'compact' | 'clear' }
  | { kind: 'usage'; total: number; key?: string; output?: number }
  | { kind: 'call'; id: string; call: Call }
  | { kind: 'result'; id: string; tokens: number; extra?: number; references?: string[] }
  | { kind: 'written'; tokens: number }
  | { kind: 'input'; tokens: number; synthetic?: boolean };

const bytesPerToken = { claude: 2.2, codex: 3.18, agy: 2.65 };
const image = 3000;

function object(value: unknown): RecordValue {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : {};
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}
function size(value: unknown, ratio: number) {
  return Math.round(Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value ?? '')) / ratio) + 20;
}
function contentSize(value: unknown, ratio: number) {
  return list(value).reduce<number>((n, block) => {
    const b = object(block);
    if (b.type === 'image' || b.type === 'image_url' || b.type === 'localImage') return n + image;
    return n + size(b.text ?? block, ratio);
  }, 0);
}

function preview(text: string) {
  return segment(text.replace(/\s+/g, ' ').trim(), 0, 200);
}
function redacted(value: unknown): RecordValue {
  return JSON.parse(inspectText(object(value)));
}

// Reduce each page before letting go of it. In particular, never retain whole tool results or images.
function claudeEntries(m: RecordValue): Entry[] {
  if (typeof m.parent_tool_use_id === 'string') return [];
  const tokens = claude.contextUsage(m)?.usedTokens;
  if (tokens === null) return [{ kind: m.type === 'conversation_reset' ? 'clear' : 'compact' }];
  const inner = object(m.message);
  const entries: Entry[] = [];
  if (typeof tokens === 'number') {
    entries.push({ kind: 'usage', total: tokens, key: typeof inner.id === 'string' ? inner.id : undefined });
    for (const value of list(inner.content)) {
      const b = object(value);
      if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
        const text = claude.summarizeToolCall(b.name, redacted(b.input));
        entries.push({ kind: 'call', id: b.id, call: { name: b.name, text: preview(text) } });
        entries.push({ kind: 'written', tokens: size(b.input, bytesPerToken.claude) + 20 });
      } else if (b.type === 'text' || b.type === 'thinking') {
        const text = b.type === 'text' ? b.text : b.thinking;
        if (typeof text === 'string')
          entries.push({ kind: 'written', tokens: Math.round(Buffer.byteLength(text) / bytesPerToken.claude) });
      }
    }
  } else if (m.type === 'user') {
    for (const value of list(inner.content)) {
      const b = object(value);
      if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        const references: string[] = [];
        const blocks = list(b.content).filter((block) => {
          const ref = object(block);
          if (ref.type !== 'tool_reference' || typeof ref.tool_name !== 'string') return true;
          references.push(ref.tool_name);
          return false;
        });
        const tokens = contentSize(blocks, bytesPerToken.claude);
        // Dense text can cost more than the average. Keep image and tool schema estimates fixed.
        const extra = blocks.some((block) => object(block).type === 'image') ? 0 : Math.round(tokens * 0.3);
        entries.push({
          kind: 'result',
          id: b.tool_use_id,
          tokens,
          extra,
          references,
        });
      } else if (typeof value === 'string' || b.type === 'text' || b.type === 'image') {
        entries.push({
          kind: 'input',
          tokens: contentSize(value, bytesPerToken.claude),
          synthetic: m.isSynthetic === true,
        });
      }
    }
  }
  return entries;
}

function codexEntries(m: RecordValue, thread: string | null): Entry[] {
  const p = object(m.params);
  if (p.threadId && p.threadId !== thread) return [];
  if (m.method === 'thread/tokenUsage/updated') {
    const usage = codex.tokenUsage(p.tokenUsage);
    if (!usage?.usedTokens) return [];
    if (usage.estimated) return [{ kind: 'compact' }];
    const u = object(p.tokenUsage),
      output = object(u.last).outputTokens;
    return [
      {
        kind: 'usage',
        total: usage.usedTokens,
        key: JSON.stringify(u.total ?? u.last),
        output: typeof output === 'number' && output >= 0 ? output : undefined,
      },
    ];
  }
  const i = p.item;
  if (!codex.isItem(i) || m.method !== 'item/completed') return [];
  if (codex.isCompaction(i)) return [{ kind: 'compact' }];
  if (i.type === 'userMessage') return [{ kind: 'input', tokens: contentSize(i.content, bytesPerToken.codex) }];
  if (
    ![
      'commandExecution',
      'dynamicToolCall',
      'mcpToolCall',
      'webSearch',
      'fileChange',
      'imageView',
      'collabAgentToolCall',
    ].includes(i.type)
  )
    return [];
  const name = typeof i.tool === 'string' ? (i.server ? 'mcp__' + i.server + '__' + i.tool : i.tool) : i.type;
  const text =
    i.arguments !== undefined
      ? inspectText(i.arguments)
      : codex.toolSummary({
          ...redacted({ command: i.command, tool: i.tool, path: i.path, changes: i.changes }),
          id: i.id,
          type: i.type,
        });
  const output =
    i.aggregatedOutput ?? object(i.result).content ?? i.contentItems ?? i.changes ?? object(i.error).message;
  return [
    { kind: 'call', id: i.id, call: { name, text: preview(text) } },
    { kind: 'result', id: i.id, tokens: i.type === 'imageView' ? image : contentSize(output, bytesPerToken.codex) },
  ];
}

function agyEntries(m: RecordValue, seq: number, turnInput: (seq: number) => number): Entry[] {
  if (agy.isCompaction(m.method)) return [{ kind: 'compact' }];
  if (m.method === 'vibench/turnStarted') return [{ kind: 'input', tokens: turnInput(seq) }];
  if (m.method !== 'session/update') return [];
  const u = object(object(m.params).update);
  if (u.sessionUpdate === 'usage_update') {
    const total = agy.contextUsage(u)?.usedTokens;
    return total ? [{ kind: 'usage', total, key: String(total) }] : [];
  }
  const id = u.toolCallId;
  if (typeof id !== 'string' || (u.sessionUpdate !== 'tool_call' && u.sessionUpdate !== 'tool_call_update')) return [];
  const entries: Entry[] = [];
  if (u.sessionUpdate === 'tool_call' && typeof u.name === 'string') {
    const text = agy.toolSummary({ name: u.name, title: u.title, rawInput: redacted(u.rawInput) });
    entries.push({ kind: 'call', id, call: { name: u.name, text: preview(text) } });
  }
  if (u.status === 'completed' || u.status === 'failed') {
    const output = object(u.rawOutput).output ?? u.rawOutput ?? u.content;
    entries.push({ kind: 'result', id, tokens: contentSize(output, bytesPerToken.agy) });
  }
  return entries;
}

// Round cumulative shares so the integer pieces always sum to the original amount.
function allocate(weights: number[], tokens: number) {
  const total = weights.reduce((a, b) => a + b, 0);
  let seen = 0,
    assigned = 0;
  return weights.map((weight) => {
    seen += weight;
    const next = total ? Math.round(tokens * (seen / total)) : 0;
    const share = next - assigned;
    assigned = next;
    return share;
  });
}
function fitStart(parts: Part[], tokens: number, agent: string) {
  if (!parts.length) return [];
  const loaded = parts.filter((p) => p.loaded);
  const sum = loaded.reduce((n, p) => n + p.tokens, 0);
  if (!sum) return [];
  if (agent === 'claude' && sum < tokens)
    return [
      ...parts,
      { kind: 'instructions' as const, name: 'other_instructions', tokens: tokens - sum, loaded: true },
    ];
  const shares = allocate(
    loaded.map((p) => p.tokens),
    tokens,
  );
  let index = 0;
  return parts.map((p) => (p.loaded ? { ...p, tokens: shares[index++]! } : p));
}

type Charge = Call & { tokens: number };
function rank(charges: Charge[]) {
  const tools = new Map<string, Details['tools'][number]>();
  for (const { name, text, tokens } of charges) {
    let tool = tools.get(name);
    if (!tool) tools.set(name, (tool = { name, tokens: 0, calls: 0, largest: [] }));
    tool.tokens += tokens;
    tool.calls++;
    tool.largest.push({ text, tokens });
    tool.largest.sort((a, b) => b.tokens - a.tokens);
    if (tool.largest.length > 3) tool.largest.pop();
  }
  return [...tools.values()].sort((a, b) => b.tokens - a.tokens);
}

// A usage closes the preceding interval. Codex includes this response's output in its total.
// Claude reports the request only, so its previous output fills what the results did not use.
function account(entries: Entry[], parts: Part[], baseline?: number) {
  const deferred = new Map(parts.filter((p) => !p.loaded).map((p) => [p.name, p.tokens]));
  const referenced = new Set<string>();
  const calls = new Map<string, Call>();
  const pending = new Map<string, Charge & { unknownSchema: boolean }>();
  const charges: Charge[] = [];
  let start = 0,
    input = 0,
    output = 0,
    summary = 0,
    visible = 0,
    allowance = 0,
    incoming = 0;
  let previous: number | undefined, key: string | undefined;
  for (const entry of entries) {
    switch (entry.kind) {
      case 'call':
        calls.set(entry.id, entry.call);
        break;
      case 'written':
        visible += entry.tokens;
        break;
      case 'input':
        // The first synthetic message after compaction is already in the summary.
        if (!entry.synthetic || previous !== undefined) incoming += entry.tokens;
        break;
      case 'result': {
        const call = calls.get(entry.id);
        if (!call) break;
        allowance += entry.extra ?? 0;
        let tokens = entry.tokens;
        let unknownSchema = false;
        for (const name of entry.references ?? []) {
          if (referenced.has(name)) continue;
          referenced.add(name);
          // Claude only gives a combined total for its own deferred tools.
          if (!deferred.has(name)) unknownSchema = true;
          tokens += deferred.get(name) ?? size(name, bytesPerToken.claude);
        }
        pending.set(entry.id, { ...call, tokens, unknownSchema });
        break;
      }
      case 'usage': {
        if (entry.key !== undefined && key === entry.key) break;
        key = entry.key;
        const own = Math.min(entry.output ?? 0, entry.total);
        if (previous === undefined) {
          input = Math.min(incoming, entry.total - own);
          start = Math.min(baseline ?? Infinity, entry.total - own - input);
          summary = entry.total - own - input - start;
          output = own;
        } else {
          const delta = entry.total - previous;
          const available = Math.max(0, delta - own - visible);
          const results = [...pending.values()];
          const weights = [incoming, ...results.map((p) => p.tokens)];
          const estimated = weights.reduce((a, b) => a + b, 0);
          const added =
            (entry.output !== undefined && estimated) || results.some((p) => p.unknownSchema)
              ? available
              : Math.min(estimated + allowance, available);
          const shares = allocate(weights, added);
          input += shares[0]!;
          let i = 1;
          for (const result of pending.values()) charges.push({ ...result, tokens: shares[i++]! });
          output += delta - added;
          if (output < 0) {
            const scaled = allocate([start, input, summary, ...charges.map((c) => c.tokens)], entry.total);
            start = scaled[0]!;
            input = scaled[1]!;
            summary = scaled[2]!;
            charges.forEach((c, j) => {
              c.tokens = scaled[j + 3]!;
            });
            output = 0;
          }
        }
        previous = entry.total;
        visible = 0;
        allowance = 0;
        incoming = 0;
        pending.clear();
        break;
      }
    }
  }
  if (previous === undefined) return;
  return { usedTokens: previous, start, input, output, summary, tools: rank(charges) };
}

// agy sends no user echo. Match a started turn to the inputs attributed to its end, or to the open turn.
function agyInputs(db: Tx, id: string, turnCount: number) {
  const rows = db
    .select({
      turn: asItems.turn,
      seq: asItems.seq,
      data: asItems.data,
      delivery: asItems.delivery,
      unknown: asItems.turnUnknown,
    })
    .from(asItems)
    .where(and(eq(asItems.sessionId, id), inArray(asItems.kind, ['user_message', 'turn_end'])))
    .orderBy(asc(asItems.seq))
    .all();
  const inputs = new Map<number, number>();
  const ends: { turn: number; seq: number }[] = [];
  for (const { data, turn, seq, delivery, unknown } of rows) {
    if (data.kind === 'turn_end' && turn && seq) ends.push({ turn, seq });
    if (data.kind === 'user_message' && (turn || (!unknown && (delivery === 'delivered' || delivery === 'sending')))) {
      const target = turn ?? turnCount + 1;
      inputs.set(
        target,
        (inputs.get(target) ?? 0) + size(data.text, bytesPerToken.agy) + (data.images?.length ?? 0) * image,
      );
    }
  }
  return (seq: number) => inputs.get(ends.find((end) => end.seq > seq)?.turn ?? turnCount + 1) ?? 0;
}

const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Freeze the upper cursor before yielding. No transaction spans two pages or holds the process open. */
export async function contextMakeup(
  db: Tx,
  device: string,
  id: string,
  now: number,
  pause = yieldLoop,
): Promise<Answer> {
  const session = db
    .select({
      agent: asSessions.agent,
      thread: asSessions.agentSessionId,
      end: asSessions.endedAt,
      usage: asSessions.contextUsage,
      last: asSessions.lastSeq,
      turnCount: asSessions.turnCount,
    })
    .from(asSessions)
    .where(and(eq(asSessions.id, id), eq(asSessions.deviceId, device)))
    .get();
  const windowTokens = session?.usage?.windowTokens ?? null;
  const totals = { usedTokens: session?.usage?.usedTokens ?? null, windowTokens };
  if (!session) return { state: 'missing', ...totals };
  const { agent, thread, last } = session;
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'agy') return { state: 'unsupported', ...totals };
  const inputs = agent === 'agy' ? agyInputs(db, id, session.turnCount) : () => 0;
  const match = eq(asEvents.sessionId, id);
  const entries: Entry[] = [];
  let parts: Part[] | undefined, boundary: Entry['kind'] | undefined;
  let count = 0;
  let before = 0;
  async function scan(forward: boolean) {
    let cursor = forward ? 0 : last;
    while (cursor <= last && cursor >= 0) {
      const rows = db
        .select({ seq: asEvents.seq, name: asEvents.name, payload: asEvents.payload })
        .from(asEvents)
        .where(
          and(
            match,
            isNull(asEvents.problem),
            lte(asEvents.seq, forward ? last : cursor),
            forward ? gt(asEvents.seq, cursor) : undefined,
          ),
        )
        .orderBy(forward ? asc(asEvents.seq) : desc(asEvents.seq))
        .limit(64)
        .all();
      for (const { seq, name, payload } of rows) {
        count++;
        cursor = forward ? seq : seq - 1;
        if (name === 'session.context_start') parts ??= payload.parts as Part[];
        if (name !== 'session.message') continue;
        const m = object(payload.message);
        const items =
          agent === 'claude'
            ? claudeEntries(m)
            : agent === 'codex'
              ? codexEntries(m, thread)
              : agyEntries(m, seq, inputs);
        if (forward) {
          first.push(...items);
          if (items.some((e) => e.kind === 'usage')) return;
        } else {
          const edge = items.find((e) => e.kind === 'compact' || e.kind === 'clear');
          if (edge) {
            before = seq - 1;
            boundary = edge.kind;
            return;
          }
          entries.push(...items.reverse());
        }
      }
      if (rows.length < 64) return;
      await pause();
    }
  }
  const first: Entry[] = [];
  await scan(false);
  if (!count && session.end && Date.parse(session.end) <= now - DEVICE_RETENTION_MS)
    return { state: 'expired', ...totals };
  if (!entries.some((e) => e.kind === 'usage'))
    return { state: boundary === 'compact' ? 'compacted' : 'empty', ...totals };
  // No index by name. Bound even the search for a missing estimate on pre-upgrade stores.
  while (before > 0 && !parts && agent !== 'agy') {
    await pause();
    const rows = db
      .select({ seq: asEvents.seq, name: asEvents.name })
      .from(asEvents)
      .where(and(match, lte(asEvents.seq, before), isNull(asEvents.problem)))
      .orderBy(desc(asEvents.seq))
      .limit(64)
      .all();
    const found = rows.find((row) => row.name === 'session.context_start');
    if (found) {
      parts = db
        .select({ payload: asEvents.payload })
        .from(asEvents)
        .where(and(match, eq(asEvents.seq, found.seq)))
        .get()?.payload.parts as Part[] | undefined;
      break;
    }
    before = rows.length === 64 ? rows.at(-1)!.seq - 1 : 0;
  }
  if (boundary === 'compact') {
    await pause();
    await scan(true);
  }
  const baseline = account(first, [])?.start;
  const result = account(entries.reverse(), parts ?? [], baseline)!;
  return {
    state: 'available',
    windowTokens,
    ...result,
    start: { tokens: result.start, parts: fitStart(parts ?? [], result.start, agent) },
  };
}
