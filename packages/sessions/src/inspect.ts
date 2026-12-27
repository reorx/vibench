import type { CommandPayload, ResultPayload } from '@vibench/protocol';
import { and, between, eq } from 'drizzle-orm';
import type { Tx } from './host.ts';
import { asEvents, asSessions, asItems } from './schema.ts';
import { DEVICE_RETENTION_MS } from './device/sync.ts';

type Page = ResultPayload<'sessions.inspect'>;
type Block = Omit<Page['rows'][number], 'seq' | 'at' | 'index' | 'length'>;
type Fields = Record<string, unknown>;
function obj(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
}
function label(value: unknown) {
  return typeof value === 'string' && value.length <= 512 ? value : undefined;
}

// Only use on the argument/result of a recognised tool, never on an envelope or start options.
export function inspectText(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(
    value ?? null,
    (key, v) => {
      if (
        /authorization|cookie|headers?|^env(ironment)?$|credential|token|password|secret|api[_-]?key|private[_-]?key|^(_meta|stack|internalError)$/i.test(
          key,
        )
      )
        return '[已省略]';
      if (obj(v).type === 'image' || obj(v).type === 'image_url') return '[图片已省略]';
      return v;
    },
    2,
  );
}

// The SDK wraps MCP text in a content array. Keep its actual line breaks and never traverse unknown blocks.
function content(value: unknown) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '[字段已省略]';
  const parts = value.map((v) => {
    const b = obj(v);
    return b.type === 'text' && typeof b.text === 'string' ? b.text : '[字段已省略]';
  });
  return parts.length === 1 ? parts[0] : parts;
}

export function nativeBlocks(message: unknown): Block[] {
  const m = obj(message),
    p = obj(m.params),
    rows: Block[] = [];
  function block(kind: Block['kind'], value: unknown, id?: unknown, name?: unknown, failed = false, omitted = false) {
    const text = value === undefined ? '[字段已省略]' : inspectText(value);
    rows.push({
      kind,
      text,
      toolId: label(id),
      tool: label(name),
      failed,
      omitted: omitted || text.includes('已省略]'),
    });
  }
  if (m.type === 'assistant' || m.type === 'user') {
    const parts = obj(m.message).content;
    for (const value of Array.isArray(parts) ? parts : [parts]) {
      const b = obj(value);
      if (b.type === 'tool_use') block('call', b.input, b.id, b.name);
      else if (b.type === 'tool_result')
        block('result', content(b.content), b.tool_use_id, undefined, b.is_error === true);
      else if (typeof value === 'string' || (b.type === 'text' && typeof b.text === 'string'))
        block(m.type === 'user' ? 'input' : 'text', b.text ?? value);
    }
  } else if (m.method === 'item/started' || m.method === 'item/completed') {
    const i = obj(p.item),
      done = m.method === 'item/completed';
    if (i.type === 'contextCompaction') block('compact', m.method);
    else if (['agentMessage', 'plan', 'userMessage'].includes(String(i.type))) {
      if (done) block(i.type === 'userMessage' ? 'input' : 'text', i.text ?? content(i.content));
    } else if (
      [
        'commandExecution',
        'mcpToolCall',
        'dynamicToolCall',
        'fileChange',
        'webSearch',
        'imageView',
        'collabAgentToolCall',
      ].includes(String(i.type))
    ) {
      const tool = i.server && i.tool ? 'mcp__' + i.server + '__' + i.tool : (i.tool ?? i.type);
      if (done)
        block(
          'result',
          i.aggregatedOutput ??
            (i.type === 'mcpToolCall'
              ? content(obj(i.result).content)
              : (i.contentItems ?? i.changes ?? obj(i.error).message)),
          i.id,
          tool,
          i.status === 'failed' || i.status === 'declined' || Number(i.exitCode) > 0,
        );
      else block('call', i.arguments ?? i.command ?? i.changes ?? i.query ?? i.path ?? i.prompt, i.id, tool);
    }
  } else if (m.method === 'session/update') {
    const u = obj(p.update),
      t = u.sessionUpdate;
    if (t === 'agent_message_chunk' && typeof obj(u.content).text === 'string') block('text', obj(u.content).text);
    if (t === 'tool_call') block('call', u.rawInput, u.toolCallId, u.name);
    if ((t === 'tool_call' || t === 'tool_call_update') && (u.status === 'completed' || u.status === 'failed'))
      block('result', u.rawOutput ?? u.content, u.toolCallId, u.name, u.status === 'failed', u.truncated === true);
  } else if (m.type === 'message_end') {
    const { content: parts, errorMessage } = obj(m.message);
    for (const value of Array.isArray(parts) ? parts : []) {
      const b = obj(value);
      if (b.type === 'text') block('text', b.text);
      if (b.type === 'toolCall') block('call', b.arguments, b.id, b.name);
    }
    if (typeof errorMessage === 'string') block('event', errorMessage);
  } else if (m.type === 'tool_execution_end')
    block('result', content(m.content), m.toolCallId, m.toolName, m.isError === true, m.truncated === true);
  else if (m.type === 'compaction_start' || m.type === 'compaction_end') block('compact', m.type);
  else if (m.subtype === 'compact_boundary') block('compact', m.subtype);
  else if (m.method === 'turn/diff/updated' && typeof p.diff === 'string') block('event', p.diff);
  else if (m.type === 'result') block('event', label(m.subtype) ?? 'result');
  if (!rows.length)
    block(
      'event',
      label(m.method) ?? label(m.subtype) ?? label(m.type) ?? '运行事件',
      undefined,
      undefined,
      false,
      true,
    );
  return rows;
}

// Codex stores the whole started item as input and serialises non-command completions
// into the replica. Apply the same allowlist to those envelopes as to live reads.
export function inspectToolCopy(
  input: unknown,
  result: { text: string; truncated?: boolean } | undefined,
  toolId: string,
) {
  const item = obj(input);
  if (item.id !== toolId || typeof item.type !== 'string')
    return { input: inspectText(input), output: result?.text ?? '' };
  const field = (method: string, item: unknown, kind: Block['kind']) =>
    nativeBlocks({ method, params: { item } }).find((r) => r.kind === kind)?.text ?? '[字段已省略]';
  const args = field('item/started', item, 'call');
  if (!result || item.type === 'commandExecution') return { input: args, output: result?.text ?? '' };
  const output =
    result.truncated || !result.text.startsWith('{')
      ? '[字段已省略]'
      : field('item/completed', JSON.parse(result.text), 'result');
  return { input: args, output };
}

export function segment(s: string, at: number, size = 32768) {
  const end = at + size;
  return s.slice(at, end < s.length && /[\uD800-\uDBFF]/.test(s[end - 1]!) ? end - 1 : end);
}

export function inspectEvents(db: Tx, device: string, q: CommandPayload<'sessions.inspect'>, now: number): Page {
  const { sessionId, from, to } = q;
  const session = db
    .select({ end: asSessions.endedAt })
    .from(asSessions)
    .where(and(eq(asSessions.id, sessionId), eq(asSessions.deviceId, device)))
    .get();
  if (!session) return { state: 'missing', rows: [] };
  const key = eq(asEvents.sessionId, sessionId);
  if (!db.select({ seq: asEvents.seq }).from(asEvents).where(key).get())
    return {
      state: session.end && Date.parse(session.end) <= now - DEVICE_RETENTION_MS ? 'expired' : 'empty',
      rows: [],
    };
  const rows: Page['rows'] = [];
  let budget = 360000;
  const events = db
    .select()
    .from(asEvents)
    .where(and(key, between(asEvents.seq, from, Math.min(to, from + 63))))
    .orderBy(asEvents.seq)
    .all();
  for (const { seq, at, payload, name, problem } of events) {
    if (name === 'session.context_start') continue;
    // An echoed user frame can only be coalesced with its own exact saved input.
    const message = obj(payload.message);
    if (!problem && name === 'session.message' && message.type === 'user' && typeof message.uuid === 'string') {
      const echo = db
        .select({ data: asItems.data })
        .from(asItems)
        .where(and(eq(asItems.sessionId, sessionId), eq(asItems.inputUuid, message.uuid)))
        .get();
      if (echo?.data.kind === 'user_message' && echo.data.text === obj(message.message).content) continue;
    }
    const blocks: Block[] =
      !problem && name === 'session.message'
        ? nativeBlocks(payload.message)
        : [{ kind: 'event', text: name, omitted: true }];
    for (const [index, b] of blocks.entries()) {
      if ((seq === from && index < (q.index ?? 0)) || (q.toolId && q.toolId !== b.toolId)) continue;
      if (q.offset !== undefined && (seq !== from || index !== (q.index ?? 0))) continue;
      const hits: number[] = [];
      if (q.query) {
        for (
          let pos = b.text.indexOf(q.query);
          pos >= 0 && hits.length < 4096;
          pos = b.text.indexOf(q.query, pos + q.query.length)
        )
          hits.push(pos);
      }
      const row = {
        ...b,
        seq,
        at,
        index,
        length: b.text.length,
        text: segment(b.text, q.offset ?? 0, q.offset === undefined ? 240 : 32768),
        hits: q.query ? hits : undefined,
      };
      budget -= new TextEncoder().encode(JSON.stringify(row)).length;
      if (budget < 0 || rows.length === 100) return { state: 'available', rows, next: { seq, index } };
      rows.push(row);
    }
  }
  return { state: 'available', rows, ...(to > from + 63 ? { next: { seq: from + 64, index: 0 } } : {}) };
}
