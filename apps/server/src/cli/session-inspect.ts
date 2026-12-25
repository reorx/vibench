// Shows what a session consists of, without printing megabytes. Reads only, the server may be running.
//
//   bun src/cli/session-inspect.ts <session id> [summary | events | items | transcript] [options]
//
//   summary     (default) the session's row, then for every source how many records of each type there
//               are and how large they are, which blocks and tools they contain
//   events      what claude or codex sent, as the device stored it (seq is the number)
//   items       the session's timeline (the item's id is the number)
//   transcript  claude's own record, the file at the session's transcriptPath (the line is the number).
//               For as_ sessions using Codex, prints the path of the native record.
// as_ IDs read the server's copy of the device's rows (as_replica_sessions, as_replica_items); their events
// (and with them the cost) are only on the session's device, <state_dir>/sessions.sqlite, kept 30 days after the
// session ends. Without --device-db the stores of this machine are looked for in $VIBENCH_HOME (else ~/.vibench.dev
// and ~/.vibench) under dispatcher/*/, and the one that has the session is read. When the events cannot be read
// the command says why (the session is on another device, from before phase 5, past the 30 days …) and does not
// print them as empty. Other IDs use the Issue session tables.
//
//   --type a,b      only these types. `system` selects every system/*, `system/init` only that one
//   --exclude a,b   all types but these
//   --block a,b     only these blocks: text, thinking, tool_use, tool_result, request, data
//   --tool a,b      only the calls, results and requests of these tools
//   --seq 10-20     only these numbers: 10-20, 10-, 10
//   --grep <regex>  only the blocks that match, case ignored. The excerpt shown is where it matches
//   --main, --sub   only the main conversation, only what happened inside sub agents
//   --head n, --tail n
//   --max n         characters shown of a block, 200 by default
//   --full          blocks in full, as they are
//   --json          the records as they are stored, one JSON object per line
//   --db <path>     the database, $VIBENCH_DB_PATH or data/dev.sqlite by default
//   --device-db <path>  the device's store of an as_ session, found on this machine when not given

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveVibenchHome, vibenchPaths } from '@vibench/home';
import {
  asEvents,
  asReplicaItems,
  asReplicaSessions,
  asReplicaSync,
  asSessions,
  DEVICE_RETENTION_MS,
} from '@vibench/sessions';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { type Db, openDatabaseReadOnly } from '../db/client.ts';
import { issues, sessionItems, sessions } from '../db/schema.ts';
import type { SessionRow } from '../domain/views.ts';

type Json = Record<string, unknown>;

/** A piece of a record: a content block of a message, or everything a record holds when it is not a message. */
export interface Part {
  /** text, thinking, tool_use, tool_result, request (claude waits for the user), data. */
  kind: string;
  tool?: string;
  toolUseId?: string;
  error?: true;
  text: string;
}

/** One record of a session, from any source, reduced to what listing and filtering need. */
export interface Entry {
  /** seq of an event, id of an item, line of claude's record. */
  no: number;
  /** Empty when the record has none. */
  ts: string;
  /** A claude message: its type and subtype, e.g. assistant, system/init. Otherwise the event name or the item's kind. */
  type: string;
  /** From inside a sub agent. */
  sub: boolean;
  bytes: number;
  parts: Part[];
  /** The record as it is stored. */
  raw: unknown;
}

export interface Filter {
  types?: string[];
  exclude?: string[];
  blocks?: string[];
  tools?: string[];
  range?: [number, number];
  grep?: RegExp;
  scope?: 'main' | 'sub';
  head?: number;
  tail?: number;
}

export interface Summary {
  count: number;
  bytes: number;
  /** Largest first. */
  types: Array<{ type: string; count: number; bytes: number }>;
  blocks: Array<{ kind: string; count: number }>;
  /** Calls per tool, most called first. */
  tools: Array<{ tool: string; count: number }>;
}

export interface FormatOptions {
  maxChars?: number;
  full?: boolean;
  /** The excerpt of a long block is taken where this matches. */
  grep?: RegExp;
}

export interface FoundSession {
  session: SessionRow;
  issueTitle: string;
}

const DEFAULT_MAX_CHARS = 200;
const DEFAULT_DB_PATH = join(import.meta.dirname, '..', '..', 'data', 'dev.sqlite');

// ---- reading ----

export function findSession(db: Db, sessionId: string): FoundSession {
  const session = db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!session) throw new Error(`没有 ${sessionId} 这条会话`);
  const issue = db.select({ title: issues.title }).from(issues).where(eq(issues.id, session.issueId)).get();
  return { session, issueTitle: issue?.title ?? '' };
}

/** The raw events of a session from before the switch: only a backup made before it still has the table. */
export function readLegacyEvents(db: Db, sessionId: string, path?: string): Read<Entry[]> {
  if (!hasTable(db.$client, 'session_events'))
    return { ok: false, reason: path === undefined ? LEGACY_EVENTS : legacyEventsNote(legacyBackups(path)) };
  const rows = db.$client
    .prepare('SELECT seq, name, ts, payload FROM session_events WHERE sessionId = ? ORDER BY seq')
    .all(sessionId) as { seq: number; name: string; ts: string; payload: string }[];
  return { ok: true, value: nameToolResults(rows.map((row) => eventEntry({ ...row, payload: JSON.parse(row.payload) as Json }))) };
}

export function readItems(db: Db, sessionId: string): Entry[] {
  const rows = db
    .select()
    .from(sessionItems)
    .where(eq(sessionItems.sessionId, sessionId))
    .orderBy(sessionItems.id)
    .all();
  return rows.map(itemEntry);
}

export function readAgentItems(db: Db, sessionId: string): Entry[] {
  const rows = db
    .select()
    .from(asReplicaItems)
    .where(eq(asReplicaItems.sessionId, sessionId))
    .orderBy(asReplicaItems.id)
    .all();
  return rows.map(agentItemEntry);
}

function agentItemEntry(row: typeof asReplicaItems.$inferSelect): Entry {
  const metadata = Object.fromEntries(
    Object.entries({ seq: row.seq, turn: row.turn, origin: row.origin, delivery: row.delivery })
      .filter(([, value]) => value !== null),
  );
  return {
    no: row.id,
    ts: row.createdAt,
    type: row.kind,
    sub: false,
    bytes: size(row.data) + (row.detail ? size(row.detail) : 0),
    parts: [...itemParts(row), ...dataParts(metadata)],
    raw: row,
  };
}

/** claude's own record: one JSON object per line. */
export function parseTranscript(text: string): Entry[] {
  const entries = text
    .split('\n')
    .flatMap((line, index) => (line.trim() === '' ? [] : [transcriptEntry(line, index + 1)]));
  return nameToolResults(entries);
}

function eventEntry(row: { seq: number; name: string; ts: string; payload: Json }): Entry {
  const { seq, name, ts, payload } = row;
  const message = name === 'session.message' && isObject(payload.message) ? payload.message : undefined;
  return {
    no: seq,
    ts,
    type: message ? messageType(message) : name,
    sub: typeof message?.parent_tool_use_id === 'string',
    bytes: size(payload),
    parts: message ? messageParts(message) : eventParts(name, payload),
    raw: { seq, name, ts, payload },
  };
}

function eventParts(name: string, payload: Json): Part[] {
  if (name !== 'session.request') return [{ kind: 'data', text: plain(payload) }];
  const { name: requestName, toolName: legacyName, toolUseId, input } = payload;
  const toolName = requestName ?? legacyName;
  return [{ kind: 'request', ...toolFields(toolName, toolUseId), text: plain(input) }];
}

function itemEntry(row: typeof sessionItems.$inferSelect): Entry {
  return {
    no: row.id,
    ts: row.createdAt,
    type: row.kind,
    sub: false,
    bytes: size(row.data) + (row.detail ? size(row.detail) : 0),
    parts: itemParts(row),
    raw: row,
  };
}

function itemParts(row: Pick<typeof sessionItems.$inferSelect, 'data' | 'detail' | 'toolUseId'>): Part[] {
  const { data, detail } = row;
  if (data.kind === 'user_message' || data.kind === 'assistant_text') {
    const { kind, text, ...rest } = data;
    return [{ kind: 'text', text }, ...dataParts(rest)];
  }
  if (data.kind === 'tool_call') {
    const { kind, toolUseId, name, summary, ...rest } = data;
    const tool = toolFields(name, toolUseId);
    const cleared = detail?.cleared ? `${summary}（完整输入和输出已到期清理）` : summary;
    const call: Part = { kind: 'tool_use', ...tool, text: detail?.input ? plain(detail.input) : cleared };
    const result: Part[] = detail?.result
      ? [{ kind: 'tool_result', ...tool, ...errorField(data.state === 'error'), text: detail.result.text }]
      : [];
    return [call, ...result, ...dataParts(rest)];
  }
  if (data.kind === 'request') {
    const { kind, toolName, input, request: _request, ...rest } = data;
    return [{ kind: 'request', ...toolFields(toolName, row.toolUseId), text: plain(input) }, ...dataParts(rest)];
  }
  const { kind, ...rest } = data;
  return dataParts(rest);
}

function transcriptEntry(line: string, no: number): Entry {
  const record = JSON.parse(line) as Json;
  const attachment = isObject(record.attachment) ? record.attachment : undefined;
  const message = isObject(record.message) && record.message.content !== undefined ? record : undefined;
  return {
    no,
    ts: typeof record.timestamp === 'string' ? record.timestamp : '',
    type: attachment ? `${String(record.type)}/${String(attachment.type)}` : messageType(record),
    sub: record.isSidechain === true,
    bytes: Buffer.byteLength(line),
    parts: message ? contentParts(message) : dataParts(without(attachment ?? record, ['type'])),
    raw: record,
  };
}

// ---- the device's store ----

/** What was read, or why it could not be. */
export type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

export interface DeviceReader {
  /** The store that has the session. */
  store(sessionId: string): Read<{ db: Db; path: string }>;
  /** The events of the session, in order. */
  events(sessionId: string): Read<Entry[]>;
  /** Why a session without events has none, when the store cleaned them. */
  cleaned(sessionId: string): string | null;
  close(): void;
}

export interface DeviceReaderOptions {
  /** --device-db: this store only. */
  path?: string;
  /** The server's database, for the hint of where a session's events are when this machine has no store with it. */
  serverDb: Db;
  /** The server's database file, named in the hint for a session from before phase 5. */
  serverDbPath?: string;
  env?: Record<string, string | undefined>;
}

/**
 * The device stores of this machine: `<home>/dispatcher/<id>@<host>/sessions.sqlite`, in the home it may be in:
 * VIBENCH_HOME, else the live one (~/.vibench) for a database in it and the dev one (~/.vibench.dev) for any other.
 * The live home is not opened for a dev database: its Dispatcher may be stopped, and opening a store in WAL mode
 * that has no -wal file leaves one (and a -shm) behind.
 */
export function deviceStorePaths(
  env: Record<string, string | undefined> = process.env,
  serverDbPath?: string,
): {
  homes: string[];
  paths: string[];
} {
  const live = join(homedir(), '.vibench');
  const homes = env.VIBENCH_HOME
    ? [resolveVibenchHome(env, homedir())]
    : [serverDbPath && resolve(serverDbPath).startsWith(live + sep) ? live : join(homedir(), '.vibench.dev')];
  const paths = homes.flatMap((home) => {
    const dir = vibenchPaths(home).dispatcher;
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dir, entry.name, 'sessions.sqlite'))
      .filter((path) => existsSync(path));
  });
  return { homes, paths };
}

export function createDeviceReader(options: DeviceReaderOptions): DeviceReader {
  const opened = new Map<string, Read<Db>>();
  const open = (path: string): Read<Db> => {
    const known = opened.get(path);
    if (known) return known;
    let result: Read<Db>;
    let db: Db | undefined;
    try {
      db = openReadOnly(path);
      // Not a device store when the tables are not there.
      db.select({ id: asSessions.id }).from(asSessions).limit(1).all();
      db.select({ seq: asEvents.seq }).from(asEvents).limit(1).all();
      result = { ok: true, value: db };
    } catch (error) {
      db?.$client.close();
      const reason = `${path} 打不开，或不是设备库：${error instanceof Error ? error.message : String(error)}`;
      result = { ok: false, reason: options.path ? `你用 --device-db 指定的 ${reason}` : reason };
    }
    opened.set(path, result);
    return result;
  };

  const syncOf = (sessionId: string) =>
    options.serverDb.select().from(asReplicaSync).where(eq(asReplicaSync.sessionId, sessionId)).get();

  const elsewhere = (sync: typeof asReplicaSync.$inferSelect | undefined): string => {
    if (!sync) return '';
    if (sync.origin === 'legacy')
      return `这是第 5 期之前开的旧会话，它的原生事件不在任何设备库里，只在升级前的数据库备份里（${options.serverDbPath ?? 'Server 的数据库'}.bak-*-before-sessions_replica）`;
    return `这条会话在设备 ${sync.deviceId} 上；它不是这台机器的话，原生事件在那台机器的 <state_dir>/sessions.sqlite 里（ssh 上去用 sqlite3 只读查）`;
  };

  /** A device's store is in `<id>@<host>` (stack's, in `<id>`). */
  const ofDevice = (path: string, deviceId: string): boolean => {
    const name = basename(dirname(path));
    return name === deviceId || name.startsWith(`${deviceId}@`);
  };

  const store = (sessionId: string): Read<{ db: Db; path: string }> => {
    const searched = options.path
      ? { homes: [], paths: [options.path] }
      : deviceStorePaths(options.env, options.serverDbPath);
    if (options.path && !existsSync(options.path)) return { ok: false, reason: `--device-db ${options.path} 不存在` };
    const sync = syncOf(sessionId);
    const hint = elsewhere(sync);
    const hinted = (reason: string) => ({ ok: false as const, reason: hint ? `${reason}。${hint}` : reason });
    // Not in any store: no store is opened to find out.
    if (!options.path && sync?.origin === 'legacy') return hinted('这条会话不在设备库');
    if (searched.paths.length === 0)
      return hinted(
        `本机没有设备库（在 ${searched.homes.map((home) => vibenchPaths(home).dispatcher).join('、')} 下找过 */sessions.sqlite）`,
      );
    // Only its own device's store has a session: the others are not opened.
    const paths =
      options.path || !sync ? searched.paths : searched.paths.filter((path) => ofDevice(path, sync.deviceId));
    if (paths.length === 0)
      return hinted(`没有 ${sessionId} 这条会话：它不在本机的设备库（本机没有设备 ${sync?.deviceId} 的设备库）`);
    const problems: string[] = [];
    for (const path of paths) {
      const db = open(path);
      if (!db.ok) {
        problems.push(db.reason);
        continue;
      }
      if (db.value.select({ id: asSessions.id }).from(asSessions).where(eq(asSessions.id, sessionId)).get())
        return { ok: true, value: { db: db.value, path } };
    }
    if (options.path) {
      // The named store is what failed: say so, not that the machine has no such store.
      if (problems.length > 0) return hinted(problems.join('；'));
      return hinted(`你用 --device-db 指定的 ${options.path} 里没有 ${sessionId} 这条会话`);
    }
    const looked = `看过：${paths.join('、')}`;
    return hinted(`本机的设备库里没有 ${sessionId} 这条会话（${[looked, ...problems].join('；')}）`);
  };

  const cleanedOf = (sessionId: string): string | null => {
    const found = store(sessionId);
    if (!found.ok) return null;
    const row = found.value.db.select().from(asSessions).where(eq(asSessions.id, sessionId)).get();
    if (row?.status !== 'ended' || !row.endedAt || Date.parse(row.endedAt) > Date.now() - DEVICE_RETENTION_MS)
      return null;
    const days = DEVICE_RETENTION_MS / 86400000;
    return `这条会话 ${row.endedAt} 结束，超过 ${days} 天，设备库已经清掉它的原生事件（${found.value.path}）`;
  };

  return {
    store,
    cleaned: cleanedOf,
    events(sessionId) {
      const found = store(sessionId);
      if (!found.ok) return found;
      const rows = found.value.db
        .select()
        .from(asEvents)
        .where(eq(asEvents.sessionId, sessionId))
        .orderBy(asEvents.seq)
        .all();
      const reason = rows.length === 0 ? cleanedOf(sessionId) : null;
      if (reason) return { ok: false, reason };
      return { ok: true, value: nameToolResults(rows.map(deviceEventEntry)) };
    },
    close() {
      for (const db of opened.values()) if (db.ok) db.value.$client.close();
      opened.clear();
    },
  };
}

function deviceEventEntry(row: typeof asEvents.$inferSelect): Entry {
  const entry = eventEntry({ seq: row.seq, name: row.name, ts: row.at, payload: row.payload });
  return row.problem === null ? entry : { ...entry, raw: { ...(entry.raw as Json), problem: row.problem } };
}

// ---- claude messages ----
// The format is claude's, in the events (stream-json) and in its own record alike. Nothing about it
// is guaranteed, so anything unknown becomes a data block instead of being dropped.

function messageType(message: Json): string {
  const type = String(message.type);
  return typeof message.subtype === 'string' ? `${type}/${message.subtype}` : type;
}

function messageParts(message: Json): Part[] {
  if (message.type === 'assistant' || message.type === 'user') return contentParts(message);
  return dataParts(without(message, ['type', 'subtype']));
}

function contentParts(message: Json): Part[] {
  const content = isObject(message.message) ? message.message.content : undefined;
  if (typeof content === 'string') return [{ kind: 'text', text: content }];
  if (!Array.isArray(content)) return [];
  return content.filter(isObject).map(blockPart);
}

function blockPart(block: Json): Part {
  switch (block.type) {
    case 'text':
      return { kind: 'text', text: String(block.text ?? '') };
    case 'thinking':
      return { kind: 'thinking', text: String(block.thinking ?? '') };
    // The first message of an issue with attachments: what the image is, not its bytes.
    case 'image':
      return { kind: 'image', text: imageText(block.source) };
    case 'tool_use':
      return { kind: 'tool_use', ...toolFields(block.name, block.id), text: plain(block.input) };
    case 'tool_result':
      return {
        kind: 'tool_result',
        ...toolFields(undefined, block.tool_use_id),
        ...errorField(block.is_error === true),
        text: resultText(block.content),
      };
    default:
      return { kind: String(block.type), text: plain(without(block, ['type'])) };
  }
}

function imageText(source: unknown): string {
  if (!isObject(source)) return '';
  if (typeof source.bytes === 'number') return `${String(source.type)}，${source.bytes} 字节（设备库未保存原图）`;
  if (typeof source.data !== 'string') return plain(source);
  return `${String(source.media_type)}, ${source.data.length} base64 chars`;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(isObject)
    .map((block) => {
      if (block.type === 'image' && isObject(block.source) && typeof block.source.bytes === 'number')
        return `[image ${imageText(block.source)}]`;
      return block.type === 'text' && typeof block.text === 'string' ? block.text : `[${String(block.type)}]`;
    })
    .join('\n');
}

/** A tool result only says which call it answers. The tool's name is taken from that call. */
function nameToolResults(entries: Entry[]): Entry[] {
  const names = new Map<string, string>();
  for (const part of entries.flatMap((entry) => entry.parts)) {
    if (part.kind === 'tool_use' && part.tool && part.toolUseId) names.set(part.toolUseId, part.tool);
  }
  const named = (part: Part): Part => {
    const tool = part.kind === 'tool_result' && part.toolUseId ? names.get(part.toolUseId) : undefined;
    return tool ? { ...part, tool } : part;
  };
  return entries.map((entry) => ({ ...entry, parts: entry.parts.map(named) }));
}

// ---- filtering ----

export function filterEntries(entries: Entry[], filter: Filter): Entry[] {
  const found = entries.flatMap((entry) => {
    if (!matchesEntry(entry, filter)) return [];
    if (!filter.blocks && !filter.tools && !filter.grep) return [entry];
    const parts = entry.parts.filter((part) => matchesPart(part, filter));
    return parts.length > 0 ? [{ ...entry, parts }] : [];
  });
  if (filter.head !== undefined) return found.slice(0, filter.head);
  if (filter.tail !== undefined) return found.slice(-filter.tail);
  return found;
}

function matchesEntry(entry: Entry, filter: Filter): boolean {
  if (filter.types && !filter.types.some((type) => isOfType(entry, type))) return false;
  if (filter.exclude?.some((type) => isOfType(entry, type))) return false;
  if (filter.range && (entry.no < filter.range[0] || entry.no > filter.range[1])) return false;
  if (filter.scope && entry.sub !== (filter.scope === 'sub')) return false;
  return true;
}

function isOfType(entry: Entry, type: string): boolean {
  return entry.type === type || entry.type.startsWith(`${type}/`);
}

function matchesPart(part: Part, filter: Filter): boolean {
  if (filter.blocks && !filter.blocks.includes(part.kind)) return false;
  if (filter.tools && !(part.tool !== undefined && filter.tools.includes(part.tool))) return false;
  if (filter.grep && !filter.grep.test(part.text)) return false;
  return true;
}

/** 10-20, 10-, 10 */
export function parseRange(text: string): [number, number] {
  const match = /^(\d+)(-(\d*))?$/.exec(text);
  if (!match) throw new Error(`看不懂这个范围：${text}（写成 10-20、10- 或 10）`);
  const from = Number(match[1]);
  if (match[2] === undefined) return [from, from];
  return [from, match[3] ? Number(match[3]) : Number.POSITIVE_INFINITY];
}

// ---- summary ----

export function summarize(entries: Entry[]): Summary {
  const types = new Map<string, { count: number; bytes: number }>();
  const blocks = new Map<string, number>();
  const tools = new Map<string, number>();
  for (const entry of entries) {
    const row = types.get(entry.type) ?? { count: 0, bytes: 0 };
    types.set(entry.type, { count: row.count + 1, bytes: row.bytes + entry.bytes });
    for (const part of entry.parts) {
      blocks.set(part.kind, (blocks.get(part.kind) ?? 0) + 1);
      if (part.kind === 'tool_use' && part.tool) tools.set(part.tool, (tools.get(part.tool) ?? 0) + 1);
    }
  }
  return {
    count: entries.length,
    bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    types: [...types].map(([type, row]) => ({ type, ...row })).toSorted((a, b) => b.bytes - a.bytes),
    blocks: [...blocks].map(([kind, count]) => ({ kind, count })).toSorted((a, b) => b.count - a.count),
    tools: [...tools].map(([tool, count]) => ({ tool, count })).toSorted((a, b) => b.count - a.count),
  };
}

// ---- output ----

export function formatEntry(entry: Entry, options: FormatOptions = {}): string {
  const type = entry.sub ? `${entry.type}（子 agent）` : entry.type;
  const header = [`#${entry.no}`, entry.ts, type, formatBytes(entry.bytes)].filter((field) => field !== '').join('  ');
  if (options.full) return `${[header, ...entry.parts.map((part) => `  ${label(part)}:\n${part.text}`)].join('\n')}\n`;
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  return [header, ...entry.parts.map((part) => `  ${label(part)}: ${excerpt(part.text, maxChars, options.grep)}`)].join(
    '\n',
  );
}

function label(part: Part): string {
  return `${[part.kind, part.tool].filter(Boolean).join(' ')}${part.error ? '（出错）' : ''}`;
}

/** One line of at most maxChars characters, taken where the pattern matches when there is one. */
function excerpt(text: string, maxChars: number, grep?: RegExp): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= maxChars) return line;
  const hit = grep ? line.search(grep) : -1;
  const start = Math.max(0, hit - Math.floor(maxChars / 3));
  const end = start + maxChars;
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}（共 ${text.length} 字）`;
}

export function formatSummary(title: string, summary: Summary): string {
  const width = Math.max(4, ...summary.types.map((row) => row.type.length));
  const lines = [`${title}：${summary.count} 条，${formatBytes(summary.bytes)}`];
  for (const row of summary.types) {
    lines.push(`  ${row.type.padEnd(width)}  ${String(row.count).padStart(5)}  ${formatBytes(row.bytes).padStart(9)}`);
  }
  if (summary.blocks.length > 0)
    lines.push(`  块：${summary.blocks.map((row) => `${row.kind} ${row.count}`).join('，')}`);
  if (summary.tools.length > 0)
    lines.push(`  工具调用：${summary.tools.map((row) => `${row.tool} ${row.count}`).join('，')}`);
  return lines.join('\n');
}

export function formatSession(found: FoundSession): string {
  const { prompt, ...fields } = found.session;
  const lines = [`会话 ${found.session.id}`, `  issue: ${found.issueTitle}`];
  for (const [key, value] of Object.entries(fields)) {
    if (key !== 'id' && value !== null) lines.push(`  ${key}: ${String(value)}`);
  }
  lines.push(`  prompt: ${excerpt(prompt, DEFAULT_MAX_CHARS)}`);
  return lines.join('\n');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ---- helpers ----

/** An object as `key: value` lines, strings as they are, so that long texts are readable and searchable. */
function plain(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!isObject(value)) return JSON.stringify(value) ?? '';
  return Object.entries(value)
    .map(([key, item]) => `${key}: ${typeof item === 'string' ? item : JSON.stringify(item)}`)
    .join('\n');
}

/** Nothing when there is nothing left to show. */
function dataParts(value: Json): Part[] {
  return Object.keys(value).length > 0 ? [{ kind: 'data', text: plain(value) }] : [];
}

function toolFields(tool: unknown, toolUseId: unknown): Pick<Part, 'tool' | 'toolUseId'> {
  return {
    ...(typeof tool === 'string' ? { tool } : {}),
    ...(typeof toolUseId === 'string' ? { toolUseId } : {}),
  };
}

function errorField(error: boolean): Pick<Part, 'error'> {
  return error ? { error: true } : {};
}

function without(value: Json, keys: string[]): Json {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

function size(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---- command line ----

const SOURCES = ['events', 'items', 'transcript'] as const;

/**
 * Where the raw events of a session from before the switch are (B9 deleted session_events, issue-on-sessions.md 问题 4):
 * in the backup the upgrade's migrations made, named after the first migration that ran (db/client.ts backUp), so not
 * one fixed name (review rl-p6-rev9 S1). found: the backups next to the database that still have the old table.
 */
function legacyEventsNote(found: string[]): string {
  const where = found.length
    ? `找到的升级前备份：${found.join('、')}`
    : '在 Server 库文件旁没找到还带旧事件表的备份（名字是 <库文件>.bak-<时间>-before-<升级时第一条迁移>；安装版升级时另有升级前的快照）';
  return `这条会话在升级前（第 6 期切换之前）建的，原生事件不在库里了，在升级前的备份里，用 --db 指向它读。${where}`;
}
const LEGACY_EVENTS = legacyEventsNote([]);

/** The backups next to the database at path that still have session_events, newest first. */
function legacyBackups(path: string): string[] {
  const name = basename(path);
  const candidates = readdirSync(dirname(path))
    .filter((file) => file.startsWith(`${name}.bak-`) && file.includes('-before-') && !/-(wal|shm|journal)$/.test(file))
    .sort()
    .reverse()
    .map((file) => join(dirname(path), file));
  return candidates.filter((candidate) => {
    const client = openDatabaseReadOnly(candidate);
    try {
      return hasTable(client, 'session_events');
    } finally {
      client.close();
    }
  });
}

function hasTable(client: Db['$client'], table: string): boolean {
  return client.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
}

/**
 * A backup from before the switch (session_events in it): read by its own structure, not the tables of now, whose
 * columns it may not have. The raw events and the business row as it is there; its items are read in the database of
 * now.
 */
function backupInspection(db: Db, id: string, path: string): Inspection {
  const row = db.$client.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) throw new Error(`备份 ${path} 里没有 ${id} 这条会话`);
  const fields = ['status', 'agent', 'claudeSessionId', 'agentSessionId', 'cwd', 'createdAt']
    .filter((key) => row[key] !== undefined && row[key] !== null)
    .map((key) => `${key}=${String(row[key])}`);
  return {
    summary: `升级前的备份 ${path}：会话 ${id}（${fields.join(' ')}）。只读原始事件；条目在升级后的库里读`,
    events: () => readLegacyEvents(db, id),
    items: () => [],
    transcriptPath: typeof row.transcriptPath === 'string' ? row.transcriptPath : null,
    codex: row.agent === 'codex',
    backup: true,
  };
}
type Source = (typeof SOURCES)[number];

const USAGE =
  'usage: session-inspect.ts <session id> [summary | events | items | transcript] [options]，选项见文件开头';

/** The server may be running: read without migrating or writing anything. */
export function openReadOnly(path: string): Db {
  const client = openDatabaseReadOnly(path);
  // Wait for a lock another process holds for a moment, as when it closes the database, instead of failing.
  client.exec('PRAGMA busy_timeout = 5000');
  return drizzle({ client });
}

interface Inspection {
  summary: string;
  events(): Read<Entry[]>;
  items(): Entry[];
  transcriptPath: string | null;
  codex: boolean;
  /** A backup from before the switch: only its events are read. */
  backup?: true;
}

function inspectionOf(db: Db, id: string, devices: DeviceReader, path: string): Inspection {
  if (hasTable(db.$client, 'session_events')) return backupInspection(db, id, path);
  // Where the session's facts, events and items are: the replica for any session that runs on the device (a
  // Coordinator's, an Issue's), the old tables for one from before the switch (spec 6BC, B9), whose events the
  // switch's migration deleted: they are in the backup it made. An Issue's has its business row too, shown above.
  const replica = db.select().from(asReplicaSessions).where(eq(asReplicaSessions.id, id)).get();
  if (!replica) {
    const found = findSession(db, id);
    return {
      summary: formatSession(found),
      events: () => readLegacyEvents(db, id, path),
      items: () => readItems(db, id),
      transcriptPath: found.session.transcriptPath,
      codex: false,
    };
  }

  const session = replica;
  const business = db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get();
  return {
    summary: [business ? formatSession(findSession(db, id)) : null, formatAgentSession(session)]
      .filter((part) => part !== null)
      .join('\n'),
    events: () => devices.events(id),
    items: () => readAgentItems(db, id),
    transcriptPath: session.transcriptPath,
    codex: session.agent === 'codex',
  };
}

function formatAgentSession(session: typeof asReplicaSessions.$inferSelect): string {
  const fields = [
    'owner', 'deviceId', 'cwd', 'agent', 'model', 'effort', 'agentSessionId', 'transcriptPath', 'status',
    'runSeq', 'startedAt', 'endReason', 'endedAt', 'turnCount', 'lastSeq', 'error', 'createdAt', 'updatedAt',
  ] as const;
  const lines = [`会话 ${session.id}`];
  for (const field of fields) {
    const value = session[field];
    if (value !== null) lines.push(`  ${field}: ${typeof value === 'object' ? JSON.stringify(value) : value}`);
  }
  return lines.join('\n');
}

function readSource(found: Inspection, source: Source): Entry[] {
  if (source === 'events') {
    const events = found.events();
    if (!events.ok) throw new Error(`读不到事件：${events.reason}`);
    return events.value;
  }
  if (found.backup && source === 'items') throw new Error('升级前的备份只读原始事件（events）；条目在升级后的库里读');
  if (source === 'items') return found.items();
  const path = found.transcriptPath;
  if (!path || !existsSync(path)) throw new Error(`没有 claude 的会话记录：${path ?? '会话没有记下它的路径'}`);
  return parseTranscript(readFileSync(path, 'utf8'));
}

function codexTranscript(found: Inspection): string {
  return `Codex 的记录（transcript）：${found.transcriptPath ?? '会话没有记下它的路径'}`;
}

function printSummary(found: Inspection): void {
  console.log(found.summary);
  const events = found.events();
  console.log(`\n${events.ok ? formatSummary('事件（events）', summarize(events.value)) : `事件（events）：读不到：${events.reason}`}`);
  if (!found.backup) console.log(`\n${formatSummary('时间线上的条目（items）', summarize(found.items()))}`);
  if (found.codex) {
    console.log(`\n${codexTranscript(found)}`);
  } else if (found.transcriptPath && existsSync(found.transcriptPath)) {
    console.log(`\n${formatSummary('claude 的记录（transcript）', summarize(readSource(found, 'transcript')))}`);
  } else {
    console.log('\nclaude 的记录（transcript）：没有这个文件');
  }
}

function list(text: string | undefined): string[] | undefined {
  return text?.split(',').map((item) => item.trim());
}

function count(text: string | undefined): number | undefined {
  return text === undefined ? undefined : Number.parseInt(text, 10);
}

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      'device-db': { type: 'string' },
      type: { type: 'string' },
      exclude: { type: 'string' },
      block: { type: 'string' },
      tool: { type: 'string' },
      seq: { type: 'string' },
      grep: { type: 'string' },
      head: { type: 'string' },
      tail: { type: 'string' },
      max: { type: 'string' },
      main: { type: 'boolean' },
      sub: { type: 'boolean' },
      full: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  const [sessionId, command = 'summary'] = positionals;
  const source = SOURCES.find((name) => name === command);
  if (!sessionId || (command !== 'summary' && !source)) throw new Error(USAGE);

  const dbPath = values.db ?? process.env.VIBENCH_DB_PATH ?? DEFAULT_DB_PATH;
  const db = openReadOnly(dbPath);
  const devices = createDeviceReader({ path: values['device-db'], serverDb: db, serverDbPath: dbPath });
  let records: Entry[];
  try {
    const found = inspectionOf(db, sessionId, devices, resolve(dbPath));
    if (!source) {
      printSummary(found);
      return;
    }
    if (source === 'transcript' && found.codex) {
      console.log(codexTranscript(found));
      return;
    }
    records = readSource(found, source);
  } finally {
    devices.close();
    db.$client.close();
  }

  const grep = values.grep === undefined ? undefined : new RegExp(values.grep, 'i');
  const scope = values.sub ? 'sub' : values.main ? 'main' : undefined;
  const entries = filterEntries(records, {
    types: list(values.type),
    exclude: list(values.exclude),
    blocks: list(values.block),
    tools: list(values.tool),
    range: values.seq === undefined ? undefined : parseRange(values.seq),
    grep,
    scope,
    head: count(values.head),
    tail: count(values.tail),
  });

  const format: FormatOptions = { maxChars: count(values.max) ?? DEFAULT_MAX_CHARS, full: values.full ?? false };
  for (const entry of entries) {
    console.log(values.json ? JSON.stringify(entry.raw) : formatEntry(entry, grep ? { ...format, grep } : format));
  }
  if (!values.json)
    console.error(`${entries.length} 条，${formatBytes(entries.reduce((sum, entry) => sum + entry.bytes, 0))}`);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
