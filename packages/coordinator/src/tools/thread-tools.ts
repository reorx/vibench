import { composeRouterList, fromCoordinator, ROUTER_TOOL_TEXT, SEARCH_ERRORS, type ThreadOf } from '@vibench/prompts';
import { isDeputy, judgingQuestions } from '../components/deputy.ts';
import { and, asc, desc, eq, gt, lt, max } from 'drizzle-orm';
import { z } from 'zod';
import { entryLine } from '../composer/batch.ts';
import {
  composeHits,
  composeProjectHits,
  coordinatorName,
  HIT_TEXT,
  PROJECT_HITS,
  type ProjectHits,
} from '../composer/search.ts';
import type { Composed } from '../composer/tools.ts';
import { type Ctx, sameProject } from '../context.ts';
import { listedTo, readableBy, type ThreadReader } from '../entries.ts';
import { ENTRY_ID, entryId, entrySeq, isEntryId } from '../entry-id.ts';
import type { Tx } from '../host.ts';
import { type CoordinatorRow, crdEntries, type EntryRow } from '../schema.ts';
import { localSpan, type NarrowedInput, searchable, searchThread, searchSlices } from '../search.ts';
import { lastEntrySeq } from '../store.ts';
import { reject, type ToolContext, type ToolDef, type ToolOutput } from './table.ts';

// Looking back in a Thread, for the Router and the advisors (kb/plans/2026-12-22-message-search/
// router-search-tool.md): `search`, the entries of `list`, and what lets these two and `read` be asked of another
// Coordinator of the project. What is there for the reader is entries.ts's, the same for each of them and for
// every Coordinator. They only read, and the call is recorded on the caller's own Thread.

/** A Thread to read: whose, and up to where. */
export interface Place {
  coordinator: CoordinatorRow;
  of: ThreadOf;
  /** In the caller's own: the call being made, which is not one to read about. */
  beforeSeq?: number;
  /** A deputy cannot read newer records, including the current state of mutable records. */
  asOf?: number;
}

function cutoff(tx: Tx, context: Pick<ToolContext, 'worker' | 'coordinator'>, target: string) {
  if (!context.worker || !isDeputy(context.worker)) return;
  const id = context.coordinator.id;
  const pending = judgingQuestions(tx, id);
  if (!pending.length) return;
  const seq = Math.min(...pending.map((q) => q.askedEntry));
  if (target === id) return seq;
  // Sequence numbers belong to one Thread. Use the time of the call for another Thread.
  const when = tx
    .select({ at: crdEntries.at })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, seq)))
    .get();
  if (!when) return 0;
  return (
    tx
      .select({ seq: max(crdEntries.seq) })
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, target), lt(crdEntries.at, when.at)))
      .get()?.seq ?? 0
  );
}

/**
 * The caller's own Coordinator, or the one asked for. One that does not exist and one of another project are
 * refused in the same words.
 */
export function placeOf(
  tx: Tx,
  context: Pick<ToolContext, 'coordinator' | 'worker'> & { seq?: number },
  reader: ThreadReader,
  id?: string,
): Place {
  const own = context.coordinator;
  // An advisor's reads are not recorded: they have no seq.
  const asOf = cutoff(tx, context, id ?? own.id);
  const beforeSeq = asOf === undefined ? context.seq || undefined : asOf + 1;
  if (id === undefined || id === own.id) return { coordinator: own, of: { reader }, beforeSeq, asOf };
  const coordinator = sameProject(tx, own).find((row) => row.id === id);
  if (!coordinator) reject({ kind: 'not_found', ids: [id] });
  return {
    coordinator,
    of: { reader, coordinator: coordinatorName(coordinator) },
    asOf,
    beforeSeq: asOf === undefined ? undefined : asOf + 1,
  };
}

/** What a read of this place returned, as the call keeps it: an id in `links` is always one of its own Thread. */
export function outputOf(place: Place, { text, ids }: Composed) {
  return { text, links: place.of.coordinator ? [] : ids };
}

/** A record of the place, saying whose it is when that is another Coordinator. */
export function recordOf(place: Place, record: Composed): Composed {
  const { coordinator } = place.of;
  return coordinator ? { ...record, text: fromCoordinator(coordinator, record.text) } : record;
}

export function readableEntry(tx: Tx, place: Place, id: string): EntryRow | undefined {
  if (place.asOf !== undefined && (entrySeq(id) ?? Infinity) > place.asOf) return undefined;
  const entry = tx
    .select()
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, place.coordinator.id), eq(crdEntries.seq, entrySeq(id) ?? 0)))
    .get();
  return entry && readableBy(place.of.reader, entry) ? entry : undefined;
}

export interface EntriesPage {
  before?: string;
  around?: string;
  limit: number;
}

/** The latest entries, or those before one, or one with those before and after it. */
export function listEntries(tx: Tx, place: Place, { before, around, limit }: EntriesPage): Composed {
  const listed = listedTo(place.of.reader, place.coordinator.id, place.beforeSeq);
  /** One more than asked for, to know whether there are others. */
  const older = (than: number | undefined, count: number) =>
    tx
      .select()
      .from(crdEntries)
      .where(and(listed, than === undefined ? undefined : lt(crdEntries.seq, than)))
      .orderBy(desc(crdEntries.seq))
      .limit(count + 1)
      .all();
  const compose = (rows: EntryRow[], earlier: boolean, later = false, center?: EntryRow): Composed => {
    const lines = rows.map((row) => ({ ...entryLine(tx, row), hit: row === center }));
    const text = composeRouterList({
      what: 'entries',
      of: place.of,
      lines,
      earlier: earlier && rows[0] ? entryId(rows[0].seq) : null,
      later: later ? entryId(rows.at(-1)!.seq) : null,
    });
    return { text, ids: rows.map((row) => entryId(row.seq)) };
  };

  if (around === undefined) {
    const rows = older(before === undefined ? undefined : entrySeq(before), limit);
    return compose(rows.slice(0, limit).reverse(), rows.length > limit);
  }
  const center = readableEntry(tx, place, around);
  if (!center || center.seq >= (place.beforeSeq ?? Infinity)) reject({ kind: 'not_found', ids: [around] });
  const others = limit - 1;
  const earlier = older(center.seq, others);
  const later = tx
    .select()
    .from(crdEntries)
    .where(and(listed, gt(crdEntries.seq, center.seq)))
    .orderBy(asc(crdEntries.seq))
    .limit(others + 1)
    .all();
  // Half on each side, and what one side lacks from the other.
  const first = Math.min(earlier.length, Math.max(Math.floor(others / 2), others - later.length));
  const last = Math.min(later.length, others - first);
  const rows = [...earlier.slice(0, first).reverse(), center, ...later.slice(0, last)];
  return compose(rows, earlier.length > first, later.length > last, center);
}

const LIMIT_DEFAULT = 10;
const LIMIT_MAX = 30;
const CONTEXT_MAX = 5;
const QUERY_MAX = 256;

const { description, params } = ROUTER_TOOL_TEXT.search;
const day = () => z.string().refine((text) => localSpan(text) !== undefined, SEARCH_ERRORS.time);

const searchArgs = z
  .object({
    query: z.string().max(QUERY_MAX).refine(searchable, SEARCH_ERRORS.query).describe(params.query),
    from: z.string().min(1).describe(params.from).optional(),
    since: day().describe(params.since).optional(),
    until: day().describe(params.until).optional(),
    context: z.number().int().min(0).max(CONTEXT_MAX).describe(params.context).optional(),
    project: z.boolean().describe(params.project).optional(),
    coordinator: z.string().min(1).describe(params.coordinator).optional(),
    before: z.string().regex(ENTRY_ID).refine(isEntryId).describe(params.before).optional(),
    limit: z.number().int().min(1).max(LIMIT_MAX).describe(params.limit).optional(),
  })
  .refine(
    ({ project, coordinator, before, context }) =>
      !project || (coordinator === undefined && before === undefined && !context),
    { path: ['project'], message: SEARCH_ERRORS.project },
  );

/** As the lists show a name (USER, ROUTER, @docs) or as the tools take it. */
const speaker = (name: string) => name.trim().replace(/^@/, '').toLowerCase();

export function searchTool(ctx: Ctx, reader: ThreadReader): ToolDef<z.infer<typeof searchArgs>> {
  return {
    name: 'search',
    description,
    args: searchArgs,
    scope: 'local',
    sideEffect: false,
    async prepare(context, { query, project, ...args }) {
      const tx = ctx.db;
      const slices = searchSlices();
      const narrow: Partial<NarrowedInput> = {
        from: args.from === undefined ? undefined : speaker(args.from),
        since: args.since && localSpan(args.since)!.from,
        until: args.until && localSpan(args.until)!.to,
      };
      const narrowed = Object.values(narrow).some((value) => value !== undefined);
      const limit = ctx.limits.truncate;
      // Freeze every upper bound before yielding, including those of later Threads in the project.
      const placeFor = (coordinator: CoordinatorRow) => ({
        coordinator,
        beforeSeq: (cutoff(tx, context, coordinator.id) ?? lastEntrySeq(tx, coordinator.id)) + 1,
      });
      const search = (place: ReturnType<typeof placeFor>, page: Pick<NarrowedInput, 'limit' | 'before'>) =>
        searchThread(
          tx,
          {
            coordinatorId: place.coordinator.id,
            input: { query, scope: 'all', ...narrow, ...page },
            viewer: reader,
            beforeSeq: place.beforeSeq,
            text: HIT_TEXT,
          },
          slices,
        );
      if (project) {
        const found: ProjectHits[] = [];
        for (const place of sameProject(tx, context.coordinator).map(placeFor)) {
          found.push({
            coordinator: place.coordinator,
            own: place.coordinator.id === context.coordinator.id,
            result: await search(place, { limit: PROJECT_HITS }),
          });
        }
        return {
          ok: true,
          value: () => {
            const { text, ids } = composeProjectHits(found, { query, narrowed, limit });
            return { text, links: ids };
          },
        };
      }
      const place = placeOf(tx, context, reader, args.coordinator);
      const range = placeFor(place.coordinator);
      const result = await search(range, { limit: args.limit ?? LIMIT_DEFAULT, before: args.before });
      const contextSize = args.context ?? 0;
      const listed: number[] = [];
      if (contextSize && result.hits.length) {
        for (let upper = range.beforeSeq; upper > 1; upper -= slices.size) {
          const rows = tx
            .select({ seq: crdEntries.seq })
            .from(crdEntries)
            .where(and(listedTo(reader, place.coordinator.id, upper), gt(crdEntries.seq, upper - slices.size - 1)))
            .all();
          for (const row of rows) listed.push(row.seq);
          await slices.checkpoint();
        }
      }
      return {
        ok: true,
        value: (tx: Tx) =>
          outputOf(
            place,
            composeHits(tx, {
              coordinatorId: place.coordinator.id,
              of: place.of,
              query,
              narrowed,
              asked: args.before,
              context: contextSize,
              result,
              listed,
              limit,
            }),
          ),
      };
    },
    handler(tx, _context, _args, prepared) {
      return (prepared as (tx: Tx) => ToolOutput)(tx);
    },
  };
}
