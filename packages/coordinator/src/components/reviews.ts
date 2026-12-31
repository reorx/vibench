import { and, asc, desc, eq, gt, inArray, isNotNull, max, ne, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { among } from '@vibench/sessions';
import { isBlank, type ReviewReminderReason } from '@vibench/prompts';
import { entryId } from '../entry-id.ts';
import { CoordinatorsError, type Tx } from '../host.ts';
import { refuse } from '../refusal.ts';
import { kept, since } from '../kept.ts';
import {
  type ArtifactRow,
  crdArtifacts,
  crdEntries,
  crdReviews,
  reviewEntry,
  type EntryRow,
  type ReviewRow,
  type TaskRow,
} from '../schema.ts';
import { type AttemptKey, putReview, recordNotice } from '../store.ts';
import type { DeputyReview, MessageReview, RequestReviewArgs, ReviewState, WithdrawReviewArgs } from '../types.ts';
import { artifactAbout, taskInHand } from './artifact-about.ts';
import { allArtifacts, artifactId, commonKind, reportKind, parseArtifactId, resolveArtifact } from './artifacts.ts';
import type { MessageRef } from './message-refs.ts';
import { assignedWorkerTasks } from './tasks.ts';

// The files the user is asked to review (kb/plans/2026-12-21-worker-questions-and-artifact-loop/
// artifact-review.md): the Router's request, what the user does with each file, taking it back. Where a file
// stands is what the Thread says when read from the start: each entry about it goes through `after`, one after
// another. crd_reviews keeps the result; words that come to nothing (cancelled, their attachments not
// delivered) have the file read again.

export const REVIEW_LIMIT = 10;

type Standing = Omit<ReviewRow, 'coordinatorId' | 'n'>;
type Said = Pick<EntryRow, 'seq' | 'kind' | 'content'>;
interface File {
  n: number;
  version: number;
}

export function reviewsByNumber(tx: Tx, id: string) {
  return new Map(reviewRows(tx, id).map((row) => [row.n, row]));
}

const stored = (id: string) => parseArtifactId(id) as File;
const about = (n: number) => (file: File) => file.n === n;

/** What the user wrote on this file in the message, on any version and any part of it. */
export function commentRefs(content: EntryRow['content'], n: number) {
  return ((content.refs ?? []) as MessageRef[]).flatMap((ref) => {
    const file = 'text' in ref ? parseArtifactId(ref.to) : undefined;
    return 'text' in ref && file?.n === n ? [{ ref, version: file.version! }] : [];
  });
}

/** How much of it there is, with the latest version it is on. */
function commentsOn(content: EntryRow['content'], n: number) {
  const comments = commentRefs(content, n);
  return { count: comments.length, version: Math.max(0, ...comments.map(({ version }) => version)) };
}

export const verdictOn = (content: EntryRow['content'], n: number) =>
  ((content.review ?? []) as MessageReview[]).find(({ artifact }) => stored(artifact).n === n);

/** Where the file stands after this entry: as it was, unless the entry is about it. */
export function after(before: Standing | undefined, { seq, kind, content }: Said, n: number): Standing | undefined {
  const said = (state: ReviewState, version: number, requestEntry: number | null): Standing => ({
    state,
    version,
    requestEntry,
    stateEntry: seq,
    dueEntry: null,
    deputy: null,
  });
  const request = before?.requestEntry ?? null;
  if (kind === 'router.call') {
    const { artifacts } = content.args as RequestReviewArgs | WithdrawReviewArgs;
    const file = artifacts.map(stored).find(about(n));
    if (!file) return before;
    if (content.tool !== 'request_review') return said('withdrawn', file.version, request);
    const next = said('waiting', file.version, seq);
    // A repeated request does not restart an outstanding look or extend its timeout.
    return before?.deputy?.state === 'looking' ? { ...next, deputy: before.deputy } : next;
  }
  if (kind === 'worker.call') {
    // A newer version supersedes the old start even when autopilot is now off.
    return before?.deputy ? { ...before, dueEntry: null, deputy: null } : before;
  }
  if (kind === 'system.event') {
    if (content.event !== 'file_reviewed' || before?.state !== 'waiting' || stored(String(content.id)).n !== n)
      return before;
    return { ...before, dueEntry: seq, deputy: content.reviewSnapshot as DeputyReview };
  }
  const verdict = verdictOn(content, n);
  if (verdict) return said(verdict.verdict, stored(verdict.artifact).version, request);
  const comments = commentsOn(content, n);
  // A request withdrawn is over: what the user writes then is on a file nobody asks about.
  if (comments.count) return said('comments', comments.version, before?.state === 'withdrawn' ? null : request);
  return before;
}

/** Links to a file by this pattern, like A3-*. */
const linksTo = (files: string) => sql`exists (select 1 from json_each(${crdEntries.links}) where value glob ${files})`;
/** Not cancelled, nor given up because its attachments did not arrive. */
const reached = sql`coalesce(${crdEntries.held}, '') <> 'dropped'`;

/** Every entry that says something of the files, oldest first; words that reached nobody say nothing. */
export function entriesAbout(tx: Tx, id: string, n: number, messagesOnly = false): (Said & Pick<EntryRow, 'at'>)[] {
  const e = crdEntries;
  // Keep requests and user messages on crd_entries_review. A single OR across other kinds
  // makes SQLite read the whole Thread, including all Worker output, for every page.
  const read = (predicate: SQL) =>
    tx
      .select({
        seq: sql`${e.seq}`.mapWith(e.seq),
        at: sql`${e.at}`.mapWith(e.at),
        kind: sql`${e.kind}`.mapWith(e.kind),
        content: sql`${e.content}`.mapWith(e.content),
      })
      .from(predicate === reviewEntry ? sql`${e} indexed by crd_entries_review` : sql`${e}`)
      .where(and(eq(e.coordinatorId, id), eq(e.rejected, false), reached, predicate, linksTo(`A${n}-*`)))
      .orderBy(asc(e.seq))
      .all();
  const messages = read(reviewEntry);
  if (messagesOnly) return messages;
  const starts = read(and(eq(e.kind, 'system.event'), sql`json_extract(${e.content}, '$.event') = 'file_reviewed'`)!);
  if (!starts.length) return messages;
  // Only a newer submission can clear an earlier start.
  const versions = tx
    .select({ entry: crdArtifacts.entry })
    .from(crdArtifacts)
    .where(and(eq(crdArtifacts.coordinatorId, id), eq(crdArtifacts.n, n), gt(crdArtifacts.entry, starts[0]!.seq)));
  return [...messages, ...starts, ...read(inArray(e.seq, versions))].sort((a, b) => a.seq - b.seq);
}

export function standing(tx: Tx, id: string, n: number): Standing | undefined {
  const row = tx
    .select()
    .from(crdReviews)
    .where(and(eq(crdReviews.coordinatorId, id), eq(crdReviews.n, n)))
    .get();
  if (!row) return undefined;
  const { coordinatorId: _, n: __, ...rest } = row;
  return rest;
}

/** This entry was just written: where the files it is about stand now. */
export function reviewed(tx: Tx, id: string, entry: Said, artifacts: string[]): void {
  for (const n of numbers(artifacts)) putReview(tx, id, n, after(standing(tx, id, n), entry, n));
}

/** These words came to nothing: the files they were about, read again from the Thread. */
export function rereadReviews(tx: Tx, id: string, links: string[]): void {
  for (const n of numbers(links))
    putReview(
      tx,
      id,
      n,
      entriesAbout(tx, id, n).reduce<Standing | undefined>((before, entry) => after(before, entry, n), undefined),
    );
}

function numbers(links: string[]): Set<number> {
  return new Set(links.flatMap((link) => parseArtifactId(link)?.n ?? []));
}

/** The versions named, each once; refused: not an existing version, or one named twice. */
function named(tx: Tx, id: string, artifacts: string[]) {
  const files = artifacts.map((key) => {
    const file = resolveArtifact(tx, id, key);
    if (!file) refuse({ kind: 'missing_artifact', ref: key, versions: [] });
    return { ...file, latest: file.versions.at(-1)! };
  });
  if (numbers(artifacts).size !== artifacts.length) refuse({ kind: 'repeated_artifact' });
  return files;
}

export interface Requested {
  /** Versions named that are not the ones the user will see. */
  newer: { asked: string; shown: string }[];
  /** Files the user had shelved. */
  shelved: string[];
}

/** The Router asks the user to look at these files; its call is the entry. One notice for all of them. */
export function requestReview(tx: Tx, id: string, args: RequestReviewArgs, entry: number, at: string): Requested {
  const files = named(tx, id, args.artifacts);
  const cleared = files
    .filter(({ row, latest }) => row.clearedAt || latest.clearedAt)
    .map(({ row }) => artifactId(row.n, row.version));
  if (cleared.length) refuse({ kind: 'cleared_artifact', refs: cleared });
  const shelved = files.filter(({ row }) => standing(tx, id, row.n)?.state === 'shelved');
  reviewed(tx, id, { seq: entry, kind: 'router.call', content: { tool: 'request_review', args } }, args.artifacts);
  recordNotice(tx, {
    coordinatorId: id,
    event: 'review',
    ref: entryId(entry),
    occurrence: 1,
    payload: {
      entry,
      note: args.note?.trim() ? args.note : null,
      kind: commonKind(files.map(({ latest }) => ({ kind: reportKind(latest) }))),
      artifacts: files.map(({ latest }) => ({
        id: artifactId(latest.n, latest.version),
        title: latest.title,
        forUser: latest.forUser,
      })),
    },
    at,
  });
  const key = (a: ArtifactRow) => artifactId(a.n, a.version);
  return {
    newer: files.flatMap(({ row, latest }) =>
      latest.version === row.version ? [] : [{ asked: key(row), shown: key(latest) }],
    ),
    shelved: shelved.map(({ row }) => key(row)),
  };
}

/** The Router takes back what it asked: these files only. */
export function withdrawReview(tx: Tx, id: string, args: WithdrawReviewArgs, entry: number): void {
  if (isBlank(args.reason)) refuse({ kind: 'missing_withdraw_reason' });
  const files = named(tx, id, args.artifacts);
  const closed = files.filter(({ row }) => standing(tx, id, row.n)?.state !== 'waiting');
  if (closed.length)
    refuse({ kind: 'review_not_waiting', refs: closed.map(({ row }) => artifactId(row.n, row.version)) });
  reviewed(tx, id, { seq: entry, kind: 'router.call', content: { tool: 'withdraw_review', args } }, args.artifacts);
}

/**
 * Whether the user can still say this of the files: LGTM once they were asked to review it, whatever they did
 * since; shelving and reading only while it waits for them. A Read stands alone and pins the latest result.
 */
function checkVerdicts(tx: Tx, id: string, review: readonly MessageReview[]) {
  const invalid = (message: string) => new CoordinatorsError('invalid_message', message);
  const mismatch = (message: string) => new CoordinatorsError('invalid_message', message, 'invalid_review');
  const seen = new Set<number>();
  for (const { artifact, verdict } of review) {
    const file = parseArtifactId(artifact);
    const row = file?.version && artifactRow(tx, id, file as File);
    if (!row || !file) throw invalid('指定的 Artifact 版本不存在');
    if ((verdict === 'read') !== (reportKind(row) === 'result'))
      throw mismatch('结果只能标为已读或写意见，其他文件才能点 LGTM 或搁置');
    if (seen.has(file.n)) throw invalid('一条消息里，一个文件只能处理一次');
    seen.add(file.n);
    const now = standing(tx, id, file.n);
    const open = verdict === 'lgtm' ? now?.requestEntry != null && now.state !== 'withdrawn' : now?.state === 'waiting';
    if (!open || (verdict === 'read' && latestVersion(tx, id, row.n).version !== row.version))
      throw new CoordinatorsError('not_allowed', `${artifact} is not waiting for the user's review`, 'review_not_open');
    if (verdict === 'read') return { row, request: now!.requestEntry! };
  }
  return null;
}

/** A result can release work only as the last outstanding file in this request. */
function endsWait(tx: Tx, id: string, { row, request }: { row: ArtifactRow; request: number }) {
  const task = taskInHand(tx, id)(row.worker, row.entry, row.createdAt);
  if (!task || task.status === 'done' || task.status === 'dropped') return false;
  return !reviewRows(tx, id).some((r) => r.n !== row.n && r.requestEntry === request && r.state === 'waiting');
}

export function asksNothing(tx: Tx, id: string, review: readonly MessageReview[], extra: boolean) {
  const read = checkVerdicts(tx, id, review);
  if (read) return !endsWait(tx, id, read);
  return !extra && review.length > 0 && review.every(({ verdict }) => verdict === 'shelved');
}

export function accepts(state: string): state is 'lgtm' | 'read' {
  return state === 'lgtm' || state === 'read';
}

function artifactRow(tx: Tx, id: string, { n, version }: File) {
  const a = crdArtifacts;
  return tx
    .select()
    .from(a)
    .where(and(eq(a.coordinatorId, id), eq(a.n, n), eq(a.version, version)))
    .get();
}

export function latestVersion(tx: Tx, id: string, n: number): ArtifactRow {
  const a = crdArtifacts;
  return tx
    .select()
    .from(a)
    .where(and(eq(a.coordinatorId, id), eq(a.n, n)))
    .orderBy(desc(a.version))
    .limit(1)
    .get()!;
}

/** Joins crd_artifacts to crd_reviews: the latest version of each file. */
function latestOfFile(tx: Tx) {
  const a = crdArtifacts;
  const each = alias(a, 'each_version');
  const last = tx
    .select({ version: max(each.version) })
    .from(each)
    .where(and(eq(each.coordinatorId, crdReviews.coordinatorId), eq(each.n, crdReviews.n)));
  return and(eq(a.coordinatorId, crdReviews.coordinatorId), eq(a.n, crdReviews.n), eq(a.version, last));
}

export function reviewRows(tx: Tx, id: string): ReviewRow[] {
  return tx.select().from(crdReviews).where(eq(crdReviews.coordinatorId, id)).orderBy(crdReviews.n).all();
}

const noteOf = (content: EntryRow['content']) => {
  const { note } = content.args as RequestReviewArgs;
  return note?.trim() ? note : null;
};

/** Every file asked for or written on: where it stands, by which request and which words. */
export function readReviews(tx: Tx, id: string) {
  return kept(tx, id, 'reviews', ['e:content', 'crdReviews'], () => reviewsRead(tx, id));
}
function reviewsRead(tx: Tx, id: string) {
  const rows = reviewRows(tx, id);
  if (!rows.length) return [];
  const seqs = rows.flatMap((row) => [
    row.stateEntry,
    ...(row.dueEntry ? [row.dueEntry] : []),
    ...(row.requestEntry === null ? [] : [row.requestEntry]),
  ]);
  const entries = new Map(
    tx
      .select({ seq: crdEntries.seq, at: crdEntries.at, content: crdEntries.content })
      .from(crdEntries)
      .where(and(eq(crdEntries.coordinatorId, id), among(crdEntries.seq, [...new Set(seqs)])))
      .all()
      .map((entry) => [entry.seq, entry]),
  );
  return rows.map(({ n, state, version, requestEntry, stateEntry, deputy, dueEntry }) => {
    const entry = entries.get(stateEntry)!;
    const request = requestEntry === null ? undefined : entries.get(requestEntry)!;
    return {
      n,
      state,
      version,
      request: request ? { entry: request.seq, at: request.at, note: noteOf(request.content) } : null,
      entry: stateEntry,
      at: entry.at,
      comments: commentsOn(entry.content, n).count,
      deputy,
      started: dueEntry ? entries.get(dueEntry)!.at : null,
      reason: state === 'withdrawn' ? (entry.content.args as WithdrawReviewArgs).reason : null,
    };
  });
}

export interface ReviewRequest {
  coordinatorId: string;
  entry: number;
  at: string;
  note: string | null;
  /** As the user sees them: the latest version of each. */
  artifacts: {
    n: number;
    id: string;
    title: string;
    forUser: string | null;
    kind: ReturnType<typeof reportKind>;
    worker: string;
  }[];
}

/**
 * What waits for the user's eyes in these Coordinators: each request with the files of it still waiting, in the
 * order the Router gave them, the oldest request first. Whoever counts what waits for the user (the clocks, the
 * notices, the Workers' states, the board, the host's Deck and list) asks here.
 */
export function reviewRequestsOf(tx: Tx, ids: string[], unstarted = false): ReviewRequest[] {
  if (!ids.length) return [];
  const rows = tx
    .select({
      coordinatorId: crdReviews.coordinatorId,
      n: crdReviews.n,
      entry: crdEntries.seq,
      at: crdEntries.at,
      content: crdEntries.content,
      version: crdArtifacts.version,
      title: crdArtifacts.title,
      forUser: crdArtifacts.forUser,
      page: crdArtifacts.page,
      kind: crdArtifacts.kind,
      worker: crdArtifacts.worker,
    })
    .from(crdReviews)
    .innerJoin(
      crdEntries,
      and(eq(crdEntries.coordinatorId, crdReviews.coordinatorId), eq(crdEntries.seq, crdReviews.requestEntry)),
    )
    .innerJoin(crdArtifacts, latestOfFile(tx))
    // The literal, not a parameter: the partial index is only used for a condition it can see.
    .where(
      and(
        among(crdReviews.coordinatorId, ids),
        sql`${crdReviews.state} = 'waiting'`,
        unstarted ? sql`${crdReviews.dueEntry} is null` : undefined,
      ),
    )
    .orderBy(crdReviews.coordinatorId, crdEntries.seq)
    .all();
  return [...Map.groupBy(rows, (row) => row.coordinatorId + '/' + row.entry).values()].map((files) => {
    const { coordinatorId, entry, at, content } = files[0]!;
    const waiting = new Map(files.map((file) => [file.n, file]));
    const asked = (content.args as RequestReviewArgs).artifacts.map((key) => stored(key).n);
    return {
      coordinatorId,
      entry,
      at,
      note: noteOf(content),
      artifacts: asked
        .flatMap((n) => waiting.get(n) ?? [])
        .map(({ n, version, title, forUser, worker, page, kind }) => ({
          n,
          id: artifactId(n, version),
          title,
          forUser,
          worker,
          kind: reportKind({ page, kind }),
        })),
    };
  });
}

/** One Coordinator's, without its id. */
export function reviewRequests(tx: Tx, id: string, unstarted = false): Omit<ReviewRequest, 'coordinatorId'>[] {
  return reviewRequestsOf(tx, [id], unstarted).map(({ coordinatorId: _, ...request }) => request);
}

/** The files the user shelved, as the version they shelved. */
export function shelvedReviews(tx: Tx, id: string): ReviewRow[] {
  return reviewRows(tx, id).filter((row) => row.state === 'shelved');
}

/** What a message of the user says of each version it is about; a verdict on a file outweighs comments on it. */
function wordsOn(content: EntryRow['content']): { artifact: string; says: MessageReview['verdict'] | 'comments' }[] {
  const comments = ((content.refs ?? []) as MessageRef[]).flatMap((ref) => {
    const file = 'text' in ref ? parseArtifactId(ref.to) : undefined;
    return file && !verdictOn(content, file.n) ? [{ artifact: ref.to, says: 'comments' as const }] : [];
  });
  const verdicts = ((content.review ?? []) as MessageReview[]).map(({ artifact, verdict }) => ({
    artifact,
    says: verdict,
  }));
  return [...verdicts, ...comments];
}

/**
 * The latest version of each file the user ever gave LGTM, by its number. It stands whatever became of the file since: a
 * newer version asked for, more words on it, put off. What a file stands at now is `reviewsByNumber`'s. Read only when
 * one of these files names the plan it follows.
 */
export function approvedVersions(tx: Tx, id: string, files: Pick<ArtifactRow, 'page'>[]): Map<number, number> {
  const versions = new Map<number, number>();
  if (!files.some(({ page }) => page?.follows)) return versions;
  const e = crdEntries;
  const review = sql<string>`json_extract(${e.content}, '$.review')`;
  const said = tx
    .select({ review })
    .from(e)
    .where(and(eq(e.coordinatorId, id), eq(e.kind, 'user.message'), reached, isNotNull(review)))
    .all();
  for (const { artifact, verdict } of said.flatMap(({ review }) => JSON.parse(review) as MessageReview[])) {
    const { n, version } = stored(artifact);
    if (verdict === 'lgtm') versions.set(n, Math.max(versions.get(n) ?? 0, version));
  }
  return versions;
}

/**
 * What the user approved of each of these Tasks, done by their word: the files made for it that they accepted
 * before it was done, in one message or several, as the version they gave it last; not one they commented on or
 * shelved since. What the message the Router named accepts is always there, whatever work it was made for.
 */
export function approvedByUser(
  tx: Tx,
  id: string,
  tasks: readonly Pick<TaskRow, 'n' | 'approvalEntry'>[],
): Map<number, string[]> {
  if (!tasks.length) return new Map();
  const e = crdEntries;
  const said = tx
    .select({ seq: e.seq, content: e.content })
    .from(e)
    .where(and(eq(e.coordinatorId, id), eq(e.kind, 'user.message'), reached, linksTo('A[0-9]*-*')))
    .orderBy(asc(e.seq))
    .all()
    .map(({ seq, content }) => ({ seq, words: wordsOn(content) }));
  if (!said.length) return new Map();
  const madeFor = artifactAbout(tx, id);
  const made = new Map(allArtifacts(tx, id).map((a) => [artifactId(a.n, a.version), madeFor(a)?.task]));
  const doneAt = doneCalls(tx, id);
  return new Map(
    tasks.map((task) => {
      const before = said.filter(({ seq }) => seq < doneAt.get(task.n)!);
      const named = before.find(({ seq }) => seq === task.approvalEntry)?.words ?? [];
      const kept = new Set(named.flatMap(({ artifact, says }) => (accepts(says) ? [artifact] : [])));
      const files = new Map<number, string>();
      for (const { artifact, says } of before.flatMap(({ words }) => words)) {
        if (made.get(artifact) !== task.n && !kept.has(artifact)) continue;
        const { n } = stored(artifact);
        if (!accepts(says) && kept.has(files.get(n) ?? '')) continue;
        files.delete(n);
        if (accepts(says)) files.set(n, artifact);
      }
      return [task.n, [...files.values()]];
    }),
  );
}

/** The call that made each Task done; the first, as the Router may repeat it. */
export function doneCalls(tx: Tx, id: string): Map<number, number> {
  return since(
    tx,
    id,
    'done',
    new Map<number, number>(),
    (had, after) => new Map([...readDone(tx, id, after), ...had]),
  );
}
function readDone(tx: Tx, id: string, after: number): Map<number, number> {
  const e = crdEntries;
  const task = sql<string>`json_extract(${e.content}, '$.args.id')`;
  const calls = tx
    .select({ seq: e.seq, task })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        eq(e.kind, 'router.call'),
        eq(e.rejected, false),
        sql`json_extract(${e.content}, '$.tool') = 'set_task_status'`,
        sql`json_extract(${e.content}, '$.args.status') = 'done'`,
        after ? gt(e.seq, after) : undefined,
      ),
    )
    .orderBy(desc(e.seq))
    .all();
  return new Map(calls.map((call) => [Number(call.task.slice(1)), call.seq]));
}

/** Since when each Worker waits for the user to review a file whose latest version it submitted, by name; none: absent. */
export function reviewsWaitingSince(tx: Tx, id: string): Map<string, string> {
  return kept(tx, id, 'reviewsWaiting', ['e:content', 'crdReviews', 'crdArtifacts'], () => readWaitingSince(tx, id));
}
function readWaitingSince(tx: Tx, id: string): Map<string, string> {
  const since = new Map<string, string>();
  for (const { at, artifacts } of reviewRequests(tx, id))
    for (const { worker } of artifacts) if (!since.has(worker)) since.set(worker, at);
  return since;
}

/** When the user, or the Router taking it back, last ended the waiting of a file each Worker submitted, by name. */
export function lastReviewed(tx: Tx, id: string): Map<string, string> {
  return kept(tx, id, 'reviewsEnded', ['e:content', 'crdReviews', 'crdArtifacts'], () => readReviewed(tx, id));
}
function readReviewed(tx: Tx, id: string): Map<string, string> {
  const rows = tx
    .select({ worker: crdArtifacts.worker, at: crdEntries.at })
    .from(crdReviews)
    .innerJoin(crdArtifacts, latestOfFile(tx))
    .innerJoin(
      crdEntries,
      and(eq(crdEntries.coordinatorId, crdReviews.coordinatorId), eq(crdEntries.seq, crdReviews.stateEntry)),
    )
    .where(and(eq(crdReviews.coordinatorId, id), ne(crdReviews.state, 'waiting'), isNotNull(crdReviews.requestEntry)))
    .orderBy(asc(crdReviews.stateEntry))
    .all();
  return new Map(rows.map(({ worker, at }) => [worker, at]));
}

/** Whether the Router asked the user to review anything in this attempt (like askedInAttempt, of a Question). */
export function requestedInAttempt(tx: Tx, key: AttemptKey): boolean {
  const e = crdEntries;
  return !!tx
    .select({ seq: e.seq })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, key.coordinatorId),
        eq(e.byBatch, key.batch),
        eq(e.byAttempt, key.n),
        eq(e.kind, 'router.call'),
        eq(e.rejected, false),
        sql`json_extract(${e.content}, '$.tool') = 'request_review'`,
      ),
    )
    .limit(1)
    .get();
}

export interface ReminderInput {
  kind: EntryRow['kind'];
  from: string;
  /** The Worker's role when its turn ended. */
  role: string | null;
  btw?: number;
  links: string[];
}

/**
 * The files the turns of this batch brought that the user may have to look at, when nobody asked them (PRD
 * point 2), as their latest version among them: what to check was written; the user commented on an earlier
 * version; or a plan or design Worker with unfinished work said nothing of it and the batch asked no Question.
 * Not one the user already has in front of them, shelved or dealt with, nor one asked for in the batch.
 */
export function unaskedFiles(
  tx: Tx,
  id: string,
  batch: number,
  inputs: readonly ReminderInput[],
): { id: string; why: ReviewReminderReason }[] {
  const latest = new Map<number, { version: number; from: string; planned: boolean }>();
  for (const input of inputs)
    if (input.kind === 'worker.turn_end' && !input.btw)
      for (const file of input.links.map(parseArtifactId))
        if (file?.version)
          latest.set(file.n, {
            version: file.version,
            from: input.from,
            planned: input.role === 'plan' || input.role === 'design',
          });
  if (!latest.size) return [];
  const calls = batchCalls(tx, id, batch);
  const requested = new Set(calls.filter((call) => call.tool === 'request_review').map((call) => call.seq));
  // A Question or a blocking Flag may be what the Router made of a plan: it saw it.
  const raised = calls.some((call) => call.tool === 'ask_user' || (call.tool !== 'request_review' && call.blocking));
  return [...latest].flatMap(([n, { version, from, planned }]): { id: string; why: ReviewReminderReason }[] => {
    const now = standing(tx, id, n);
    if (now?.state === 'waiting' || now?.state === 'shelved') return [];
    if (now && (now.version >= version || (now.requestEntry !== null && requested.has(now.requestEntry)))) return [];
    const file = { id: artifactId(n, version) };
    if (artifactRow(tx, id, { n, version })?.forUser) return [{ ...file, why: 'for_user' }];
    if (now?.state === 'comments') return [{ ...file, why: 'revised' }];
    const unfinished = () =>
      assignedWorkerTasks(tx, id, from, batch).some((task) => task.status !== 'done' && task.status !== 'dropped');
    return planned && !raised && unfinished() ? [{ ...file, why: 'plan' }] : [];
  });
}

/** The calls of every attempt of the batch: an earlier one may already have asked. */
function batchCalls(tx: Tx, id: string, batch: number) {
  const e = crdEntries;
  const tool = sql<string>`json_extract(${e.content}, '$.tool')`;
  return tx
    .select({ seq: e.seq, tool, blocking: sql<number | null>`json_extract(${e.content}, '$.args.blocking')` })
    .from(e)
    .where(
      and(
        eq(e.coordinatorId, id),
        eq(e.byBatch, batch),
        eq(e.kind, 'router.call'),
        eq(e.rejected, false),
        inArray(tool, ['request_review', 'ask_user', 'open_flag', 'update_flag']),
      ),
    )
    .all();
}
