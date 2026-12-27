import { composeRouterList, fromCoordinator, ROUTER_TOOL_TEXT, SEARCH_ERRORS, type ThreadOf } from '@vibench/prompts';
import { and, asc, desc, eq, gt, lt } from 'drizzle-orm';
import { z } from 'zod';
import { entryLine } from '../composer/batch.ts';
import { composeHits, composeProjectHits, coordinatorName, HIT_TEXT, PROJECT_HITS } from '../composer/search.ts';
import type { Composed } from '../composer/tools.ts';
import { type Ctx, sameProject } from '../context.ts';
import { listedTo, readableBy, type ThreadReader } from '../entries.ts';
import { ENTRY_ID, entryId, entrySeq, isEntryId } from '../entry-id.ts';
import type { Tx } from '../host.ts';
import { type CoordinatorRow, crdEntries, type EntryRow } from '../schema.ts';
import { localSpan, type NarrowedInput, searchable, searchThread } from '../search.ts';
import { reject, type ToolContext, type ToolDef } from './table.ts';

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
}

/**
 * The caller's own Coordinator, or the one asked for. One that does not exist and one of another project are
 * refused in the same words.
 */
export function placeOf(tx: Tx, context: ToolContext, reader: ThreadReader, id?: string): Place {
  const own = context.coordinator;
  // An advisor's reads are not recorded: they have no seq.
  if (id === undefined || id === own.id)
    return { coordinator: own, of: { reader }, beforeSeq: context.seq || undefined };
  const coordinator = sameProject(tx, own).find((row) => row.id === id);
  if (!coordinator) reject({ kind: 'not_found', ids: [id] });
  return { coordinator, of: { reader, coordinator: coordinatorName(coordinator) } };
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
    handler(tx, context, { query, project, ...args }) {
      const narrow: Partial<NarrowedInput> = {
        from: args.from === undefined ? undefined : speaker(args.from),
        since: args.since && localSpan(args.since)!.from,
        until: args.until && localSpan(args.until)!.to,
      };
      const narrowed = Object.values(narrow).some((value) => value !== undefined);
      const limit = ctx.limits.truncate;
      const search = (place: Place, page: Pick<NarrowedInput, 'limit' | 'before'>) =>
        searchThread(tx, {
          coordinatorId: place.coordinator.id,
          input: { query, scope: 'all', ...narrow, ...page },
          viewer: reader,
          beforeSeq: place.beforeSeq,
          text: HIT_TEXT,
        });

      if (project) {
        const found = sameProject(tx, context.coordinator).map((coordinator) => ({
          coordinator,
          own: coordinator.id === context.coordinator.id,
          result: search(placeOf(tx, context, reader, coordinator.id), { limit: PROJECT_HITS }),
        }));
        const { text, ids } = composeProjectHits(found, { query, narrowed, limit });
        return { text, links: ids };
      }
      const place = placeOf(tx, context, reader, args.coordinator);
      const composed = composeHits(tx, {
        coordinatorId: place.coordinator.id,
        of: place.of,
        query,
        narrowed,
        asked: args.before,
        context: args.context ?? 0,
        result: search(place, { limit: args.limit ?? LIMIT_DEFAULT, before: args.before }),
        beforeSeq: place.beforeSeq,
        limit,
      });
      return outputOf(place, composed);
    },
  };
}
