import {
  composeProjectSearch,
  composeSearch,
  threadEntry,
  type ProjectSearchPlace,
  type ThreadEntry,
  type ThreadOf,
} from '@vibench/prompts';
import { and, eq, inArray } from 'drizzle-orm';
import { displayArtifact } from '../components/artifacts.ts';
import { localTime } from '../components/recap.ts';
import { entryId } from '../entry-id.ts';
import type { Tx } from '../host.ts';
import { type CoordinatorRow, crdEntries } from '../schema.ts';
import type { EntryHit, ThreadSearchResult } from '../search.ts';
import { entryLine } from './batch.ts';
import type { Composed } from './tools.ts';
import { clip } from './truncate.ts';

// What `search` gives the Router and the advisors (kb/plans/2026-12-22-message-search/router-search-tool.md):
// a line for each hit with the words around it, the entries around the hits, and never more than a page. The
// words are @vibench/prompts'.

/** A hit's text on its line, and how much of it comes before the first place of a word. */
export const HIT_TEXT = { length: 120, lead: 40 };
/** How many of the latest hits each Coordinator shows in a search of the project. */
export const PROJECT_HITS = 3;

const LINES_MAX = 60;
const PLACES_MAX = 30;
const TITLE_MAX = 60;
const LINKS_MAX = 8;

const time = (at: string) => localTime(at).slice(5, 16);
const points = (text: string) => Array.from(text).length;
const flat = (text: string) => text.replace(/\s+/gu, ' ').trim();

/** As ThreadOf and the headings name a Coordinator. */
export const coordinatorName = ({ id, title }: Pick<CoordinatorRow, 'id' | 'title'>) => ({
  id,
  title: title === null ? null : clip(flat(title), TITLE_MAX),
});

/** Not the entry's line of a list: what was found is what this one shows, wherever in the entry it is. */
function hitLine({ entry, text, cutStart, cutEnd }: EntryHit): ThreadEntry {
  const { seq, kind, from, to } = entry;
  const words = (cutStart ? '… ' : '') + flat(text) + (cutEnd ? ' …' : '');
  const line = { seq, kind, from, to, time: time(entry.at) };
  if (kind !== 'router.call' && kind !== 'worker.call') return { ...line, text: words };
  // A Worker's call has the Worker itself first among its links.
  const links = entry.links.filter((link) => kind !== 'worker.call' || link !== from).map(displayArtifact);
  const returned = links.length > LINKS_MAX ? [...links.slice(0, LINKS_MAX), '…'] : links;
  return { ...line, text: '', call: { tool: String(entry.content.tool), args: words, returned, rejected: false } };
}

/**
 * The stretches of a Thread to show around some hits, each in order: every hit with `context` entries before and
 * after it, one stretch where two overlap or touch. The hits count among the entries even when `listed` lacks them.
 */
export function windows(listed: readonly number[], hits: readonly number[], context: number): number[][] {
  const order = [...new Set([...listed, ...hits])].sort((a, b) => a - b);
  const place = new Map(order.map((seq, n) => [seq, n]));
  const stretches: { from: number; to: number }[] = [];
  for (const hit of [...hits].sort((a, b) => a - b)) {
    const from = Math.max(0, place.get(hit)! - context);
    const to = place.get(hit)! + context + 1;
    const last = stretches.at(-1);
    if (last && from <= last.to) last.to = to;
    else stretches.push({ from, to });
  }
  return stretches.map(({ from, to }) => order.slice(from, to));
}

/** The user and the Router first, then the Workers, the one with the most first. */
function speakers(result: ThreadSearchResult): [string, number][] {
  const rank = (name: string) => (name === 'user' ? 0 : name === 'router' ? 1 : 2);
  return [...result.speakers].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** The entries of `seqs` as a list has them, by seq. */
function listLines(tx: Tx, coordinatorId: string, seqs: number[]): Map<number, ThreadEntry> {
  if (!seqs.length) return new Map();
  const rows = tx
    .select()
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, coordinatorId), inArray(crdEntries.seq, seqs)))
    .all();
  return new Map(rows.map((row) => [row.seq, { ...entryLine(tx, row), time: time(row.at) }]));
}

/**
 * The hits of one Coordinator with what is around them. When they do not all fit in a page (by lines, or by the
 * length long contents are cut to), the older ones are left for the next, one hit always being there.
 */
export function composeHits(
  tx: Tx,
  input: {
    coordinatorId: string;
    of: ThreadOf;
    query: string;
    narrowed: boolean;
    asked?: string;
    context: number;
    result: ThreadSearchResult;
    /** What a list of this Thread goes through, before the call that searches. */
    listed: number[];
    limit: number;
  },
): Composed {
  const { coordinatorId, of, context, result, listed, limit } = input;
  const hits = new Map(result.hits.map((hit) => [hit.entry.seq, hitLine(hit)]));
  const latest = [...hits.keys()];
  const around = new Map<number, ThreadEntry>();
  const page = (count: number) => {
    const kept = new Set(latest.slice(0, count));
    const stretches = windows(listed, [...kept], context);
    const oldest = latest[count - 1];
    const missing = stretches.flat().filter((seq) => !kept.has(seq) && !around.has(seq));
    for (const [seq, line] of listLines(tx, coordinatorId, missing)) around.set(seq, line);
    const lines = stretches.flatMap((stretch, n) => [
      ...(n ? [null] : []),
      ...stretch.map((seq) => (kept.has(seq) ? { ...hits.get(seq)!, hit: context > 0 } : around.get(seq)!)),
    ]);
    const more = oldest !== undefined && (count < latest.length || result.before !== null);
    const text = composeSearch({
      query: input.query,
      of,
      narrowed: input.narrowed,
      total: result.totals.all,
      speakers: speakers(result),
      shown: count,
      asked: input.asked ?? null,
      before: more ? entryId(oldest) : null,
      lines,
    });
    return { text, ids: stretches.flat().map(entryId) };
  };
  for (let count = latest.length; ; count--) {
    const composed = page(count);
    if (count <= 1 || (composed.text.split('\n').length <= LINES_MAX && points(composed.text) <= limit))
      return composed;
  }
}

export interface ProjectHits {
  coordinator: CoordinatorRow;
  /** The Coordinator of the one who searches. */
  own: boolean;
  /** Its latest PROJECT_HITS, and how many there are. */
  result: ThreadSearchResult;
}

/**
 * The hits of every Coordinator of the project: its own first, then the ones with the latest hits. Each has its
 * heading before any has lines, so that the counts tell where to look when the page is full.
 */
export function composeProjectHits(
  found: ProjectHits[],
  input: { query: string; narrowed: boolean; limit: number },
): Composed {
  const latest = ({ result }: ProjectHits) => result.hits[0]?.entry.at ?? '';
  const others = found
    .filter((place) => !place.own && place.result.totals.all)
    .sort((a, b) => latest(b).localeCompare(latest(a)));
  const shown = [...found.filter((place) => place.own), ...others.slice(0, PLACES_MAX)];
  const rest = others.slice(PLACES_MAX);
  const places: ProjectSearchPlace[] = shown.map(({ coordinator, own, result }) => ({
    coordinator: own
      ? null
      : {
          ...coordinatorName(coordinator),
          ended: coordinator.endedAt === null ? null : time(coordinator.endedAt).slice(0, 5),
        },
    total: result.totals.all,
    lines: [],
  }));
  const compose = () =>
    composeProjectSearch({
      query: input.query,
      narrowed: input.narrowed,
      places,
      left: { coordinators: rest.length, entries: rest.reduce((sum, { result }) => sum + result.totals.all, 0) },
    });
  const headings = compose();
  let lines = headings.split('\n').length;
  let length = points(headings);
  for (const [n, { result }] of shown.entries())
    for (const hit of result.hits) {
      const line = hitLine(hit);
      lines++;
      length += points(threadEntry(line)) + 1;
      if (lines > LINES_MAX || length > input.limit) break;
      places[n]!.lines.unshift(line);
    }
  const own = shown.findIndex((place) => place.own);
  return { text: compose(), ids: places[own]?.lines.map((line) => entryId(line.seq)) ?? [] };
}
