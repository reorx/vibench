import { and, asc, desc, eq, gt, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { pageKind, type TitledItem } from '@vibench/prompts';
import { visibleToRouter } from '../entries.ts';
import { itemsOf } from '../files/acceptance-page.ts';
import type { Tx } from '../host.ts';
import {
  type ArtifactRow,
  type AttachmentRow,
  crdArtifacts,
  crdAssignments,
  crdEntries,
  crdTasks,
  crdWorkers,
} from '../schema.ts';
import type { AcceptancePage, PageItem } from '../types.ts';
import { artifactAbout } from './artifact-about.ts';
import { artifactId, parseArtifactId } from './artifacts.ts';
import { kept } from '../kept.ts';
import { attachmentRows, picturesOf, shotOf } from './attachments.ts';
import { itemOf, type MessageRef, type Spot } from './message-refs.ts';
import { accepts, commentRefs, doneCalls, entriesAbout, verdictOn } from './reviews.ts';

// Acceptance pages read back (kb/plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md), and
// plan pages (kb/plans/2026-12-22-plan-page/index.md) in the same way but for who checked one and whose Task's it is.
// Kept is only each version's page, on its row of crd_artifacts. What the user said of the versions before, who
// checked one, and which page is a Task's are read from the Thread each time.

interface PageVersion {
  row: ArtifactRow;
  page: AcceptancePage;
}

export function pageAt(tx: Tx, id: string, key: string): PageVersion | undefined {
  const ref = parseArtifactId(key);
  if (!ref?.version) return undefined;
  const a = crdArtifacts;
  const row = tx
    .select()
    .from(a)
    .where(and(eq(a.coordinatorId, id), eq(a.n, ref.n), eq(a.version, ref.version)))
    .get();
  return row?.page ? { row, page: row.page } : undefined;
}

/** What the user wrote on a version of a page that a later one is to answer. */
export interface PageSaid {
  entry: number;
  at: string;
  /** The version they wrote it on. */
  artifact: string;
  /** Titled as on that version; null: on the whole page. */
  item: TitledItem | null;
  /** This version has no such item. */
  missing: boolean;
  /** The passage it is on, in the version it was written on; null: on an item, or on the whole page. */
  quote: string | null;
  /** The file of that version the quote is from, by its path; null: the main file, or no quote. */
  file: string | null;
  /** What they marked on it; its item, if it is on a picture of one, is `item` too. */
  spot: ShownSpot | null;
  text: string;
  /** The pictures of the comment. */
  images: AttachmentRow[];
}

/** A spot as it is read: with the picture taken of it. */
export type ShownSpot = Omit<Spot, 'shot'> & { shot: AttachmentRow | null };

export const shownSpot = (ref: MessageRef, files: readonly AttachmentRow[]): ShownSpot | null =>
  'spot' in ref ? { ...ref.spot, shot: shotOf(ref, files) } : null;

/**
 * What the user last said of the versions before this one, their words as written, oldest first (K6). It stands
 * until they write on a later version, which had it before their eyes, or give LGTM with nothing more to say.
 * Shelving is about when, not about the page: it settles nothing.
 */
export function lastSaid(tx: Tx, id: string, { row, page }: PageVersion): PageSaid[] {
  const pages = new Map<string, AcceptancePage | undefined>();
  const pageOf = (key: string) => {
    if (!pages.has(key)) pages.set(key, pageAt(tx, id, key)?.page);
    return pages.get(key);
  };
  let standing: (PageSaid & { version: number })[] = [];
  for (const { seq, at, kind, content } of entriesAbout(tx, id, row.n, true)) {
    if (kind !== 'user.message') continue;
    const verdict = verdictOn(content, row.n);
    const said = commentRefs(content, row.n).filter(({ version }) => version < row.version);
    if (verdict?.verdict !== 'shelved') {
      const newest = Math.max(0, ...said.map(({ version }) => version));
      const approved = verdict && !commentRefs(content, row.n).length ? parseArtifactId(verdict.artifact)!.version! : 0;
      const settled = approved < row.version ? approved : 0;
      standing = standing.filter(({ version }) => version >= newest && version > settled);
    }
    const files = Array.isArray(content.attachments) ? attachmentRows(tx, id, [seq]) : [];
    standing.push(
      ...said.map(({ ref, version }) => {
        const on = itemOf(ref);
        const item = on === undefined ? undefined : pageOf(ref.to)?.items.find((each) => each.id === on);
        return {
          entry: seq,
          at,
          artifact: ref.to,
          item: item ? { id: item.id, title: item.title } : null,
          missing: !!item && !page.items.some((each) => each.id === item.id),
          quote: 'quote' in ref ? ref.quote : null,
          file: ('quote' in ref && ref.file) || null,
          spot: shownSpot(ref, files),
          text: ref.text,
          images: picturesOf(ref, files),
          version,
        };
      }),
    );
  }
  return standing.map(({ version: _, ...said }) => said);
}

/**
 * The items of a version that are for the user to judge and that they have not: nothing they wrote on it, up to this
 * entry, points at one, and no LGTM on it covers the whole. What they wrote on the page as a whole points at none, and
 * shelving judges nothing.
 */
export function unjudged(tx: Tx, id: string, { row, page }: PageVersion, upTo = Infinity): PageItem[] {
  const flagged = itemsOf(page, 'needs_user');
  if (!flagged.length) return [];
  const version = artifactId(row.n, row.version);
  const said = entriesAbout(tx, id, row.n, true).filter(({ kind, seq }) => kind === 'user.message' && seq <= upTo);
  const covered = said.some(({ content }) => {
    const verdict = verdictOn(content, row.n);
    return verdict?.artifact === version && accepts(verdict.verdict);
  });
  if (covered) return [];
  const mentioned = new Set(
    said
      .flatMap(({ content }) => commentRefs(content, row.n))
      .flatMap(({ ref }) => (ref.to === version ? (itemOf(ref) ?? []) : [])),
  );
  return flagged.filter((item) => !mentioned.has(item.id));
}

/** The items of a page a message of the user speaks of, named to the Router beside their words. */
export interface PageFacts {
  version: string;
  items: TitledItem[];
}

/**
 * What the user's words on pages leave unsaid (PRD points 6 and 12): items flagged for them that they have not
 * mentioned, when they wrote on the page without LGTM; items not done, when they gave LGTM.
 */
export function pageFacts(
  tx: Tx,
  id: string,
  { seq, content }: { seq: number; content: Record<string, unknown> },
): { notMentioned: PageFacts[]; notDone: PageFacts[] } {
  const refs = (content.refs ?? []) as MessageRef[];
  const review = (content.review ?? []) as { artifact: string; verdict: string }[];
  const written = new Set(refs.flatMap((ref) => ('text' in ref ? [ref.to] : [])));
  const items = (version: string, of: (page: PageVersion) => TitledItem[]): PageFacts[] => {
    const found = pageAt(tx, id, version);
    const list = found ? of(found) : [];
    return list.length ? [{ version, items: list.map(({ id, title }) => ({ id, title })) }] : [];
  };
  return {
    notMentioned: [...written].flatMap((version) =>
      // An LGTM before covered the whole of it, whatever they add afterwards.
      items(version, (page) => (verdictOn(content, page.row.n) ? [] : unjudged(tx, id, page, seq))),
    ),
    notDone: review.flatMap(({ artifact, verdict }) =>
      accepts(verdict) ? items(artifact, ({ page }) => itemsOf(page, 'not_done')) : [],
    ),
  };
}

const a = crdArtifacts;

/**
 * The latest version of each Task's page: what it made for the user, or while there is none, what it plans to. A page
 * is that of every Task one of its versions was made for.
 */
export function taskPages(tx: Tx, id: string): Map<number, string> {
  return kept(tx, id, 'pages', ['crdArtifacts', 'crdTasks', 'crdAssignments', 'e:input'], () => readPages(tx, id));
}
function readPages(tx: Tx, id: string): Map<number, string> {
  const isPlan = sql<number>`json_type(${a.page}, '$.plan') is not null`;
  const pages = tx
    .select({ n: a.n, version: a.version })
    .from(a)
    .where(and(eq(a.coordinatorId, id), isNotNull(a.page)))
    .orderBy(desc(isPlan), asc(a.entry))
    .all();
  if (!pages.length) return new Map();
  const tasksOf = pageTasks(
    tx,
    id,
    pages.map((page) => page.n),
  );
  return new Map(
    pages.flatMap(({ n, version }) =>
      [...(tasksOf.get(n) ?? [])].map((task) => [task, artifactId(n, version)] as const),
    ),
  );
}

/** By the file's number, the Tasks its versions were made for: one after the first was done has its own. */
function pageTasks(tx: Tx, id: string, files: number[]): Map<number, Set<number>> {
  const versions = tx
    .select()
    .from(a)
    .where(and(eq(a.coordinatorId, id), inArray(a.n, [...new Set(files)])))
    .orderBy(asc(a.entry))
    .all();
  const about = artifactAbout(tx, id);
  const tasks = new Map<number, Set<number>>();
  for (const row of versions) {
    const task = about(row)?.task ?? null;
    if (task === null) continue;
    const known = tasks.get(row.n);
    if (known) known.add(task);
    else tasks.set(row.n, new Set([task]));
  }
  return tasks;
}

/** Who checked a version last, and the turn that tells how; null: that turn has not ended. */
export interface PageCheck {
  by: 'independent' | 'self';
  worker: string;
  entry: number | null;
}

/**
 * Independent: a Worker with an independent check submitted this version, or had the last word on the Task after
 * it when the Router went on, by asking the user to review the page or by making the Task done, or its turn is
 * what the Task was approved by. A check still running, or one after which the work was changed, is none. null: a
 * plan page, of which nothing is made yet.
 */
export function pageCheck(tx: Tx, id: string, { row, page }: PageVersion): PageCheck | null {
  if (pageKind(page) === 'plan') return null;
  const e = crdEntries;
  const independent = new Set(
    tx
      .select({ name: crdWorkers.name })
      .from(crdWorkers)
      .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.independentCheck, true)))
      .all()
      .map(({ name }) => name),
  );
  const own = tx
    .select({ seq: e.seq })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        eq(e.kind, 'worker.turn_end'),
        eq(e.sessionId, row.sessionId),
        eq(e.turn, row.turn ?? -1),
        visibleToRouter(),
      ),
    )
    .get();
  const submitted = { worker: row.worker, entry: own?.seq ?? null };
  if (independent.has(row.worker)) return { by: 'independent', ...submitted };
  const found = independent.size ? independentTurn(tx, id, row, independent) : undefined;
  return found ? { by: 'independent', worker: found.from, entry: found.seq } : { by: 'self', ...submitted };
}

function independentTurn(tx: Tx, id: string, row: ArtifactRow, independent: ReadonlySet<string>) {
  const tasks = [...(pageTasks(tx, id, [row.n]).get(row.n) ?? [])];
  if (!tasks.length) return undefined;
  const e = crdEntries;
  const next = tx
    .select({ entry: a.entry })
    .from(a)
    .where(and(eq(a.coordinatorId, id), eq(a.n, row.n), gt(a.version, row.version)))
    .orderBy(asc(a.version))
    .limit(1)
    .get()?.entry;
  // The turns on its Tasks while this version was the latest.
  const turns = tx
    .selectDistinct({ seq: e.seq, from: e.from })
    .from(e)
    .innerJoin(
      crdAssignments,
      and(
        eq(crdAssignments.coordinatorId, id),
        inArray(crdAssignments.task, tasks),
        eq(crdAssignments.worker, e.from),
        lt(crdAssignments.entry, e.seq),
      ),
    )
    .where(
      and(
        eq(e.coordinatorId, id),
        eq(e.kind, 'worker.turn_end'),
        sql`json_extract(${e.content}, '$.outcome') = 'completed'`,
        gt(e.seq, row.entry),
        next === undefined ? undefined : lt(e.seq, next),
        visibleToRouter(),
      ),
    )
    .orderBy(asc(e.seq))
    .all();
  if (!turns.some(({ from }) => independent.has(from))) return undefined;
  const approvals = tx
    .select({ entry: crdTasks.approvalEntry })
    .from(crdTasks)
    .where(and(eq(crdTasks.coordinatorId, id), inArray(crdTasks.n, tasks), eq(crdTasks.status, 'done')))
    .all()
    .map(({ entry }) => entry);
  const approving = turns.findLast(({ seq, from }) => approvals.includes(seq) && independent.has(from));
  if (approving) return approving;
  const done = doneCalls(tx, id);
  const wentOn = [
    ...entriesAbout(tx, id, row.n, true)
      .filter(({ kind, content }) => kind === 'router.call' && content.tool === 'request_review')
      .map(({ seq }) => seq),
    ...tasks.flatMap((task) => done.get(task) ?? []),
  ]
    .filter((seq) => next === undefined || seq < next)
    .sort((x, y) => x - y);
  return wentOn
    .map((seq) => turns.findLast((turn) => turn.seq < seq))
    .findLast((turn) => turn !== undefined && independent.has(turn.from));
}
