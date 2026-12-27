import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, type SQL, sql } from 'drizzle-orm';
import type { AgentId } from '@vibench/protocol';
import { agyCallReader } from './adapters/agy/calls.ts';
import { claudeCallReader } from './adapters/claude/calls.ts';
import { codexCallReader } from './adapters/codex/calls.ts';
import type { CallReader } from './adapters/interface.ts';
import { piCallReader } from './adapters/pi/calls.ts';
import type { Tx } from './host.ts';
import type { ReadTables } from './schema.ts';
import { readSessions } from './reads.ts';

// What the Agents of some sessions had before their eyes: the pictures they opened, and whether a tool put out a
// text. The answer goes to a user who acts on "it never saw this", so whatever is not sure is left out of it. Never
// the whole session at once: the results are read from the newest back, a few at a time, until every text is found.

const readers: Record<AgentId, CallReader> = {
  claude: claudeCallReader,
  codex: codexCallReader,
  agy: agyCallReader,
  pi: piCallReader,
};

/** What to look for. */
export interface Look {
  /** When each picture asked about last changed (ISO 8601, the device's clock); none: no pictures are looked for. */
  changed?: readonly string[];
  /** Texts, each as its lines: one line of it is enough for a text to be found. */
  texts: readonly (readonly string[])[];
  /** A call whose input has one of these in it is not looked at for the texts, e.g. those on the file they are from. */
  except?: readonly string[];
}

export interface Seen {
  /** In the order they were opened. No path: a tool showed it without opening a file. */
  pictures: { path?: string; at: string }[];
  /** The places in Look.changed of those that may have been made out of another file: a command that copies, crops or
   * converts files ran as they changed. */
  copied: number[];
  /** The places in Look.texts of those with no line in anything a tool put out. */
  missing: number[];
}

/** In a command: it may make a file out of another. */
const COPIES = /\b(?:cp|mv|ditto|rsync|magick|convert|mogrify|sips|cwebp|ffmpeg|PIL|shutil|sharp|cpSync|copyFile\w*)\b|crop/i;
const PICTURE = /\.(?:png|jpe?g|webp|gif|avif|heic|bmp|tiff?|pdf)$/i;
/** Results read at a time; each has at most 64 KiB (MAX_TOOL_RESULT_CHARS). */
const RESULTS = 40;

/** undefined: it cannot be told (SessionsApi.seen). */
export function readSeen(tx: Tx, t: ReadTables, sessionIds: readonly string[], look: Look): Seen | undefined {
  const sessions = readSessions(tx, t, sessionIds).map(({ id, agent }) => ({ id, reader: readers[agent] }));
  if (!sessions.length || sessions.length < new Set(sessionIds).size) return undefined;
  if (sessions.some(({ id, reader }) => delegated(tx, t, id, reader))) return undefined;
  const { changed = [] } = look;
  const pictures = changed.length ? sessions.flatMap(({ id, reader }) => picturesOf(tx, t, id, reader)) : [];
  const copying = changed.length ? sessions.flatMap(({ id, reader }) => copyingOf(tx, t, id, reader, changed)) : [];
  return {
    pictures: pictures.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)),
    copied: changed.flatMap((at, n) => (copying.some(({ from, to }) => from <= at && at <= to) ? [n] : [])),
    missing: missingOf(tx, t, sessions, look),
  };
}

const nameOf = (t: ReadTables) => sql<string>`json_extract(${t.items.data}, '$.name')`;
/** null: the call's detail did not reach this copy of the record, or was cleared since (step-details.ts). */
const inputOf = (t: ReadTables) => sql<string | null>`json_extract(${t.items.detail}, '$.input')`;
const resultOf = (t: ReadTables) => sql<string>`coalesce(json_extract(${t.items.detail}, '$.result.text'), '')`;
const callsOf = (t: ReadTables, sessionId: string, ...rules: (SQL | undefined)[]) =>
  and(eq(t.items.sessionId, sessionId), eq(t.items.kind, 'tool_call'), ...rules);

function delegated(tx: Tx, t: ReadTables, sessionId: string, reader: CallReader): boolean {
  return tx
    .select({ name: nameOf(t), result: resultOf(t) })
    .from(t.items)
    .where(callsOf(t, sessionId, inArray(nameOf(t), [...reader.delegates])))
    .all()
    .some(({ name, result }) => reader.delegated?.(name, result) ?? true);
}

/** A picture still being opened counts; one that did not open does not. A call without its detail may have shown one. */
function picturesOf(tx: Tx, t: ReadTables, sessionId: string, reader: CallReader): Seen['pictures'] {
  return tx
    .select({ name: nameOf(t), input: inputOf(t), at: t.items.updatedAt })
    .from(t.items)
    .where(
      callsOf(
        t,
        sessionId,
        inArray(sql`json_extract(${t.items.data}, '$.state')`, ['running', 'done']),
        or(
          inArray(nameOf(t), [...reader.opens]),
          sql`instr(${resultOf(t)}, ${reader.picture}) > 0`,
          isNull(inputOf(t)),
        ),
      ),
    )
    .orderBy(asc(t.items.id))
    .all()
    .flatMap(({ name, input, at }): Seen['pictures'] => {
      if (input === null || !reader.opens.includes(name)) return [{ at }];
      const { opened } = reader.fileTraces(name, JSON.parse(input) as Record<string, unknown>);
      return opened.filter((path) => PICTURE.test(path)).map((path) => ({ path, at }));
    });
}

/** When the commands ran that may have made a file out of another, among those running as one of the files changed. */
function copyingOf(tx: Tx, t: ReadTables, sessionId: string, reader: CallReader, changed: readonly string[]) {
  const times = [...changed].sort();
  return tx
    .select({ name: nameOf(t), input: inputOf(t), from: t.items.createdAt, to: t.items.updatedAt })
    .from(t.items)
    .where(callsOf(t, sessionId, lte(t.items.createdAt, times.at(-1)!), gte(t.items.updatedAt, times[0]!)))
    .all()
    .filter(({ name, input }) => {
      if (input === null) return true;
      const { commands } = reader.fileTraces(name, JSON.parse(input) as Record<string, unknown>);
      return commands.some((command) => COPIES.test(command));
    });
}

/** None once a result was cut (MAX_TOOL_RESULT_CHARS) or is not there: a text not found may have been in the rest. */
function missingOf(
  tx: Tx,
  t: ReadTables,
  sessions: { id: string; reader: CallReader }[],
  { texts, except = [] }: Look,
): number[] {
  let left = texts
    .map((lines, at) => ({ at, lines: lines.map(flat).filter((line) => line !== '') }))
    .filter(({ lines }) => lines.length > 0);
  let cut = false;
  for (const { id, reader } of sessions) {
    for (let before: number | undefined; left.length > 0; ) {
      const rows = tx
        .select({
          id: t.items.id,
          name: nameOf(t),
          input: inputOf(t),
          result: resultOf(t),
          truncated: sql<number>`json_extract(${t.items.detail}, '$.result.truncated')`,
        })
        .from(t.items)
        .where(callsOf(t, id, before === undefined ? undefined : lt(t.items.id, before)))
        .orderBy(desc(t.items.id))
        .limit(RESULTS)
        .all();
      for (const { name, input, result, truncated } of rows) {
        // Not in the statement: there each condition parses the call again, which took five times as long.
        if (reader.writes.includes(name) || except.some((word) => input?.includes(word))) continue;
        const output = flat(reader.output?.(name, result) ?? result);
        left = left.filter(({ lines }) => !lines.some((line) => output.includes(line)));
        cut ||= input === null || Boolean(truncated);
      }
      if (rows.length < RESULTS) break;
      before = rows.at(-1)!.id;
    }
  }
  return cut ? [] : left.map(({ at }) => at);
}

/**
 * A text without what a tool may have put in it or left out: spaces and line breaks, colours, and the backslashes and
 * \u escapes of one printed as JSON.
 */
function flat(text: string): string {
  return text
    .replace(/\\u([0-9a-f]{4})/gi, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
    .replace(/\u001b\[[\d;?]*[A-Za-z]/g, '')
    .replace(/[\s\\]+/g, '');
}
