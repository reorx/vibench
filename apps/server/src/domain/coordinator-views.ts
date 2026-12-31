import { createHash } from 'node:crypto';
import {
  crdBatches,
  crdCoordinators,
  crdEntries,
  crdFlags,
  flagWaitsForUser,
  crdQuestions,
  crdRouterSessions,
  deputyUnseenOf,
  featureOn,
  isProgramWorker,
  lastActivityAt,
  pageCounts,
  planMember,
  reviewRequestsOf,
  routerRowNeedsUser,
  waitsForUser,
  type AcceptancePage,
  type AttachmentRow,
  type BatchView,
  type CoordinatorRow,
  type Coordinators,
  type EntryRow,
  type ReadMarks,
  type ReviewRequest,
  type SearchHit,
} from '@vibench/coordinator';
import type {
  CoordinatorAcceptancePage,
  CoordinatorArtifact,
  CoordinatorAttachment,
  CoordinatorBlockResponse,
  CoordinatorDetailVNext,
  CoordinatorOverviewRead,
  CoordinatorPart,
  CoordinatorParts,
  CoordinatorEntryVNext,
  CoordinatorFlag,
  CoordinatorHandledFlag,
  CoordinatorMessageReview,
  CoordinatorMeta,
  CoordinatorRouterVNext,
  CoordinatorQuestion,
  CoordinatorSearchHit,
  CoordinatorSummary,
  CoordinatorWorkerObservation,
  CoordinatorWorkerRegistration,
  DeckStartMetadata,
} from '@vibench/http';
import { pageKind } from '@vibench/prompts';
import { among, type SessionsApi, type SessionState } from '@vibench/sessions';
import { and, asc, desc, eq, exists, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { coordinatorIssues, issues } from '../db/schema.ts';
import { contentPreview } from './coordinator-preview.ts';

const ATTENTION_LIMIT = 20;
const ATTEMPT_LIMIT = 10;

type Worker = ReturnType<Coordinators['workers']>[number];
type WorkerView = ReturnType<Coordinators['workerViews']>[number];
type WorkerCounts = ReturnType<Coordinators['workerCounts']>;
type QuestionDeputy = NonNullable<ReturnType<Coordinators['questions']>[number]['deputy']>;

/** The user a read is for, and how far they got in each Coordinator. */
export interface Reader {
  user: string;
  marks: ReadMarks;
}

/** One reverse lookup per kind on crd_entries_kind. A single IN would sort the whole history. */
export function lastUserAt(db: Tx) {
  const c = crdCoordinators;
  const e = crdEntries;
  const latest = (kind: 'user.message' | 'user.answer') =>
    db
      .select({ at: e.at })
      .from(e)
      .where(and(eq(e.coordinatorId, c.id), eq(e.kind, kind)))
      .orderBy(desc(e.seq))
      .limit(1);
  return sql<string>`max(${c.createdAt}, coalesce(${c.reopenedAt}, ''),
    coalesce(${latest('user.message')}, ''), coalesce(${latest('user.answer')}, ''))`;
}

/** The last entry by seq drives the clock, the user's own activity drives the order. */
export function threadActivity(db: Tx, ids: string[]) {
  const ofThis = eq(crdEntries.coordinatorId, crdCoordinators.id);
  const last = db.select({ at: crdEntries.at }).from(crdEntries).where(ofThis).orderBy(desc(crdEntries.seq)).limit(1);
  const said = db
    .select({ seq: crdEntries.seq })
    .from(crdEntries)
    .where(and(ofThis, eq(crdEntries.kind, 'user.message')));
  const rows = db
    .select({
      id: crdCoordinators.id,
      lastUserAt: lastUserAt(db),
      at: sql<string | null>`${last}`,
      started: sql<number>`${exists(said)}`,
    })
    .from(crdCoordinators)
    .where(among(crdCoordinators.id, ids))
    .all();
  return new Map(rows.map(({ id, at, lastUserAt, started }) => [id, { at, lastUserAt, started: started === 1 }]));
}

/**
 * The summaries of these Coordinators, in their order, by the same statements for any number of them and of
 * their Workers. reader: the user they are for, with their marks; null: for every login, so nothing of one user is in
 * it. counts: of their active Workers, when the caller has read them.
 */
export function coordinatorSummaries(
  db: Tx,
  api: Coordinators,
  rows: CoordinatorRow[],
  reader: Reader | null,
  counts: WorkerCounts = api.workerCounts(rows.map((row) => row.id)),
): CoordinatorSummary[] {
  const ids = rows.map((row) => row.id);
  const activity = threadActivity(db, ids);
  const unseen = reader && deputyUnseenOf(db, ids, reader.user);
  const attentions = attentionByCoordinator(
    db,
    rows
      .filter((row) => row.status === 'open')
      .map((row) => ({ id: row.id, since: row.routerStateSince, needsUser: routerRowNeedsUser(row) })),
  );
  return rows.map((row) => {
    const { id, hostTag: projectId, deviceId, title, status: state, createdAt, endedAt } = row;
    const attention = attentions.get(id) ?? [];
    const { active, working } = counts.get(id)!;
    const { at, started, lastUserAt } = activity.get(id)!;
    return {
      id,
      projectId,
      deviceId,
      title,
      state,
      createdAt,
      endedAt,
      lastActivityAt: at,
      lastUserAt,
      readSeq: reader?.marks.get(id)?.seq ?? null,
      settledReply: row.settledReply,
      started,
      router: routerSummary(row),
      activeWorkerCount: active,
      workingWorkerCount: working,
      attention: attention.slice(0, ATTENTION_LIMIT).map((event) => {
        if (event.kind !== 'question') return event;
        const { firstN, lastN, ...group } = event;
        return group;
      }),
      attentionCount: attention.length,
      autopilot: row.autopilotLevel !== 'off',
      noticeMute: row.noticeMute,
      deputySeenSeq: reader?.marks.get(id)?.deputySeq ?? null,
      deputyUnseen: unseen && (unseen.get(id) ?? 0),
    };
  });
}

/** Of the Coordinator's own Workers: the deputy is not one of them. */
function countWorkers(id: string, workers: Worker[]): WorkerCounts {
  const active = workers.filter((worker) => worker.status === 'active' && !isProgramWorker(worker));
  const working = active.filter((worker) => worker.state?.state === 'working');
  return new Map([[id, { active: active.length, working: working.length }]]);
}

type QuestionAttention = Extract<CoordinatorSummary['attention'][number], { kind: 'question' }>;

function questionRows(db: Tx, ids: string[]) {
  // Limit history before reading text, keeping the whole group even when its first question is closed.
  const pending = db
    .select({
      coordinatorId: crdQuestions.coordinatorId,
      askedEntry: crdQuestions.askedEntry,
    })
    .from(crdQuestions)
    .where(and(inArray(crdQuestions.coordinatorId, ids), eq(crdQuestions.status, 'open')))
    .groupBy(crdQuestions.coordinatorId, crdQuestions.askedEntry)
    .as('pending');
  return db
    .select({
      coordinatorId: crdQuestions.coordinatorId,
      n: crdQuestions.n,
      question: crdQuestions.question,
      impact: crdQuestions.impact,
      forWorker: crdQuestions.forWorker,
      askedEntry: crdQuestions.askedEntry,
      proposedEntry: crdQuestions.proposedEntry,
      createdAt: crdQuestions.createdAt,
      statusSince: crdQuestions.statusSince,
      status: crdQuestions.status,
      deputy: crdQuestions.deputy,
    })
    .from(crdQuestions)
    .innerJoin(
      pending,
      and(eq(pending.coordinatorId, crdQuestions.coordinatorId), eq(pending.askedEntry, crdQuestions.askedEntry)),
    )
    .orderBy(crdQuestions.n)
    .all();
}

type QuestionGroup = QuestionAttention & { firstN: number; lastN: number };

function openQuestionGroups(rows: ReturnType<typeof questionRows>): QuestionGroup[] {
  const groups = Map.groupBy(rows, (row) => row.askedEntry);
  return [...groups.values()]
    .flatMap((group): QuestionGroup[] => {
      // Those cancelled since, and those the deputy looks at, are of no concern to the user: only those that wait for them.
      const open = group.filter(waitsForUser);
      const firstOpen = open[0];
      if (!firstOpen) return [];
      const { question, impact, forWorker, askedEntry } = firstOpen;
      const since = firstOpen.proposedEntry === null ? group[0]!.createdAt : firstOpen.statusSince;
      return [
        {
          kind: 'question',
          n: firstOpen.n,
          firstN: firstOpen.n,
          lastN: open.at(-1)!.n,
          askedEntry,
          count: open.length,
          question,
          impact,
          forWorker,
          since,
        },
      ];
    })
    .sort((a, b) => a.since.localeCompare(b.since) || a.n - b.n);
}

type FlagFields = Pick<CoordinatorFlag, 'n' | 'title' | 'impact' | 'canActSince'>;
type OtherAttention = Exclude<CoordinatorSummary['attention'][number], QuestionAttention>;

/**
 * Same grouping and filtering as Home, with the range of the questions still open and no preview limit. A Flag the user
 * reported as handled waits for the Router, not for them.
 */
export function attentionByCoordinator(tx: Tx, sources: { id: string; since: string; needsUser: boolean }[]) {
  const ids = sources.map((row) => row.id);
  const questions = Map.groupBy(questionRows(tx, ids), (row) => row.coordinatorId);
  const reviews = Map.groupBy(reviewRequestsOf(tx, ids), (request) => request.coordinatorId);
  const flags = tx
    .select({
      coordinatorId: crdFlags.coordinatorId,
      n: crdFlags.n,
      title: crdFlags.title,
      impact: crdFlags.impact,
      canActSince: crdFlags.canActSince,
    })
    .from(crdFlags)
    .where(and(inArray(crdFlags.coordinatorId, ids), flagWaitsForUser()))
    .all();
  const byId = Map.groupBy(flags, (flag) => flag.coordinatorId);
  return new Map(
    sources.map(({ id, since, needsUser }) => [
      id,
      coordinatorAttention(
        since,
        needsUser,
        byId.get(id) ?? [],
        openQuestionGroups(questions.get(id) ?? []),
        reviews.get(id) ?? [],
      ),
    ]),
  );
}

function reviewAttention({ entry, at, note, artifacts }: ReviewRequest): OtherAttention {
  const files = artifacts.map(({ id, title, forUser, kind }) => ({ id, title, forUser, kind }));
  return { kind: 'review', entry, artifacts: files, note, since: at };
}

/** The Router first, then what the user is asked, Questions and files to review, the longest wait first, then the Flags. */
function coordinatorAttention(
  routerSince: string,
  needsUser: boolean,
  flags: FlagFields[],
  questions: QuestionGroup[],
  reviews: ReviewRequest[],
) {
  const attention: (QuestionGroup | OtherAttention)[] = flags
    .map(({ n, title, impact, canActSince }) => ({
      kind: 'flag' as const,
      n,
      title,
      impact,
      since: canActSince!,
    }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.n - b.n);
  attention.unshift(...[...questions, ...reviews.map(reviewAttention)].sort((a, b) => a.since.localeCompare(b.since)));
  if (needsUser) attention.unshift({ kind: 'router', since: routerSince });
  return attention;
}

export function coordinatorMeta(
  api: Pick<Coordinators, 'checksInForce' | 'currentAutopilot'>,
  row: CoordinatorRow,
): CoordinatorMeta {
  const {
    hostTag: projectId,
    deviceId,
    cwd,
    status: state,
    createdAt,
    endedAt,
    title,
    titleSetBy,
    routerMode,
    defaults,
  } = row;
  const features = Object.fromEntries(
    Object.entries(row.features).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
  );
  return {
    projectId,
    deviceId,
    cwd,
    state,
    createdAt,
    endedAt,
    title,
    titleSetBy,
    routerMode,
    defaults,
    features: {
      ...features,
      notify_router: featureOn(row, 'notify_router'),
      worker_messages: featureOn(row, 'worker_messages'),
      quota_alerts: featureOn(row, 'quota_alerts'),
    },
    preference: row.preference,
    ownGuidelines: row.ownGuidelines ?? [],
    checks: api.checksInForce(row),
    autopilot: api.currentAutopilot(row),
  };
}

export function questionView(
  { coordinatorId: _id, ...question }: typeof crdQuestions.$inferSelect,
  references: ReturnType<Coordinators['questionReferences']>,
): CoordinatorQuestion {
  const { deputy } = question;
  return { ...question, ...references.get(question.n)!, deputy: deputy && deputyView(deputy, question.status) };
}

/** A blind look is only revealed by the user, or after their submission. */
function deputyView(
  deputy: QuestionDeputy,
  status: CoordinatorQuestion['status'],
): NonNullable<CoordinatorQuestion['deputy']> {
  const look = deputy.look && { look: deputy.look, shown: !!deputy.shownAt, ready: 'why' in deputy && !!deputy.why };
  if (look && (deputy.state === 'looking' || (!look.shown && status !== 'answered' && status !== 'skipped')))
    return { state: deputy.state, ...look };
  const extra = {
    ...look,
    ...(deputy.instead && { instead: deputy.instead }),
    touches: deputy.touches ?? null,
    missing: deputy.missing ?? null,
    ...(deputy.again && { again: deputy.again }),
  };
  if ('since' in deputy) return { ...extra, state: deputy.state, why: null, sure: null, entry: null };
  const { state, why, sure } = deputy;
  return { ...extra, state, why, sure, entry: deputy.state === 'decided' ? deputy.entry : null };
}

/** Every Artifact of a Coordinator, oldest first. */
export function artifactViews(api: Coordinators, id: string): CoordinatorArtifact[] {
  return mapArtifacts(api.artifacts(id));
}

function mapArtifacts(artifacts: ReturnType<Coordinators['artifacts']>): CoordinatorArtifact[] {
  return artifacts.map((a) => ({
    n: a.n,
    version: a.version,
    clearedAt: a.clearedAt,
    title: a.title,
    worker: a.worker,
    sessionNumber: a.sessionNumber,
    turn: a.turn,
    turnEndEntry: a.turnEndEntry,
    entry: a.entry,
    path: a.path,
    name: a.name,
    mime: a.mime,
    size: a.size,
    fileId: a.fileId,
    files: a.files,
    createdAt: a.createdAt,
    forUser: a.forUser,
    kind: a.kind,
    follows: a.follows,
    followedBy: a.followedBy,
    about: a.about,
    page: a.page && { kind: pageKind(a.page), ...pageCounts(a.page) },
    unopened: a.unopened,
  }));
}

/** The page as the Web reads it: the plan where this version has it, not where it was on the device. */
export function pageView(page: AcceptancePage): CoordinatorAcceptancePage {
  return { ...page, kind: pageKind(page), ...(page.plan === undefined ? {} : { plan: planMember(page.plan) }) };
}

function excerpt(text: string) {
  return Array.from(text.slice(0, 400)).slice(0, 200).join('');
}

const views = new WeakMap<object, object>();
const digestsByView = new WeakMap<object, string>();
function digestOf(part: object) {
  return createHash('sha256').update(JSON.stringify(part)).digest('hex').slice(0, 32);
}

function derived<T extends object>(source: object, make: () => T): T {
  const saved = views.get(source);
  if (saved) return saved as T;
  const view = make();
  views.set(source, view);
  // Only these views have immutable source data. Callers may mutate other parts in place.
  digestsByView.set(view, digestOf(view));
  return view;
}

export function overviewRead(
  { rev, lastSeq, stableSeq, readSeq, workerStates, status, recap, overviewCard, ...rest }: CoordinatorDetailVNext,
  have: Record<string, string> = {},
): CoordinatorOverviewRead {
  const archived = new Set(rest.workers.filter((w) => w.status === 'archived').map((w) => w.name));
  const parts: CoordinatorParts = {
    ...rest,
    status: { ...status, recap, overviewCard },
    workerStates: workerStates.filter((w) => !archived.has(w.name)),
    archivedWorkerStates: workerStates.filter((w) => archived.has(w.name)),
  };
  const digests = {} as CoordinatorOverviewRead['digests'];
  const changed: Partial<CoordinatorParts> = {};
  for (const key of Object.keys(parts) as CoordinatorPart[]) {
    const part = parts[key] as object;
    const digest = digestsByView.get(part) ?? digestOf(part);
    digests[key] = digest;
    if (digest !== have[key]) Object.assign(changed, { [key]: parts[key] });
  }
  return { rev, lastSeq, stableSeq, readSeq, digests, parts: changed };
}

export function coordinatorDetail(
  db: Db,
  api: Coordinators,
  sessions: SessionsApi,
  row: CoordinatorRow,
  rev: number,
  reader: Reader,
): CoordinatorDetailVNext {
  const { id, goal, next, statusUpdatedAt: updatedAt } = row;
  const { lastSeq, stableSeq, pendingCount } = api.threadState(id);
  const flags = api.flags(id).map(({ coordinatorId: _id, ...flag }) => flag);
  const workers = api.workerViews(id);
  const counts = countWorkers(
    id,
    workers.map(({ worker }) => worker),
  );
  const [summary] = coordinatorSummaries(db, api, [row], reader, counts);
  const references = api.questionReferences(id);
  const tasks = api.tasksWithNotes(id),
    decisions = api.decisions(id),
    questions = api.questions(id),
    artifacts = api.artifacts(id),
    reviews = api.reviews(id);
  return {
    rev,
    overviewCard: api.overviewCard(id),
    recap: api.recap(id),
    summary: summary!,
    meta: coordinatorMeta(api, row),
    status: { goal, summary: row.summary, next, updatedAt },
    tasks: derived(tasks, () =>
      tasks.map(({ coordinatorId: _id, content, notes, ...task }) => ({
        ...task,
        summary: excerpt(content),
        latestNote: notes.at(-1) ?? null,
      })),
    ),
    decisions: derived(decisions, () => decisions.map(({ coordinatorId: _id, ...decision }) => decision)),
    flags,
    workers: workers.map(({ worker }) => workerView(worker)),
    workerStates: workers.map(workerObservation),
    router: coordinatorRouter(db, api, sessions, row, pendingCount),
    questions: derived(references, () => questions.map((question) => questionView(question, references))),
    artifacts: derived(artifacts, () => mapArtifacts(artifacts)),
    reviews,
    reminders: api.reminders(id),
    lastSeq,
    stableSeq,
    readSeq: summary!.readSeq,
  };
}

export function routerSummary(
  row: Pick<CoordinatorRow, 'routerState' | 'routerReason' | 'routerStateSince'>,
): CoordinatorSummary['router'] {
  return { state: row.routerState, reason: row.routerReason, since: row.routerStateSince };
}

export function coordinatorRouter(
  db: Db,
  api: Coordinators,
  sessions: SessionsApi,
  row: CoordinatorRow,
  pendingCount: number,
): CoordinatorRouterVNext {
  const registrations = db
    .select({
      n: crdRouterSessions.n,
      id: crdRouterSessions.sessionId,
      mode: crdRouterSessions.mode,
      overrideTokens: crdRouterSessions.contextLimitOverride,
      startedAt: crdRouterSessions.startedAt,
      endedAt: crdRouterSessions.endedAt,
    })
    .from(crdRouterSessions)
    .where(eq(crdRouterSessions.coordinatorId, row.id))
    .orderBy(asc(crdRouterSessions.n))
    .all();
  const open = registrations.findLast(({ endedAt }) => endedAt === null);
  // The session's snapshot of Agent, Model and Effort, through the sessions' reads (the replica since phase 5).
  const observed = open ? sessions.get(open.id) : undefined;
  const current =
    open && observed
      ? {
          n: open.n,
          id: open.id,
          mode: open.mode,
          choice: { agent: observed.agent, model: observed.model, effort: observed.effort },
          // The registration's: the session's own startedAt is its process's, which an idle release renews.
          startedAt: open.startedAt,
          lastActivityAt: lastActivityAt(observed),
          observedEffort: observed.observedEffort,
          contextUsage: contextUsageView(observed),
          contextSwitch: {
            ...api.routerContextLimit(row, open.overrideTokens),
            measured: observed.contextUsage?.usedTokens != null && !observed.contextUsage.estimated,
          },
        }
      : null;
  const block = db
    .select({ n: crdBatches.n, autoRetries: crdBatches.autoRetries })
    .from(crdBatches)
    .where(and(eq(crdBatches.coordinatorId, row.id), eq(crdBatches.state, 'processing')))
    .orderBy(desc(crdBatches.n))
    .get();
  return {
    ...routerSummary(row),
    needsUser: routerRowNeedsUser(row),
    autoRetries: block?.autoRetries ?? 0,
    switchRequested: row.routerSwitch,
    interrupting: row.routerInterrupt !== null,
    holdUntil: row.routerHoldUntil,
    session: current,
    sessions: registrations.map(({ n, id }) => ({ n, id })),
    authSource: observed?.authSource ?? null,
    authMismatch: observed?.authMismatch ?? false,
    retrying: observed?.retrying ?? null,
    currentBlock: block?.n ?? null,
    pending: { count: pendingCount },
  };
}

/** One lookup per page, including when the first message has moved to a history page. */
export function deckStartMetadata(tx: Tx, id: string): DeckStartMetadata | undefined {
  const links = tx
    .select({
      firstSeq: coordinatorIssues.firstSeq,
      prefixEnd: coordinatorIssues.prefixEnd,
      userTextStart: coordinatorIssues.userTextStart,
      id: issues.id,
      number: issues.number,
      title: issues.title,
    })
    .from(coordinatorIssues)
    .innerJoin(crdCoordinators, eq(crdCoordinators.id, coordinatorIssues.coordinatorId))
    .innerJoin(issues, and(eq(issues.id, coordinatorIssues.issueId), eq(issues.projectId, crdCoordinators.hostTag)))
    .where(eq(coordinatorIssues.coordinatorId, id))
    .orderBy(coordinatorIssues.position)
    .all();
  if (!links.length) return;
  const { firstSeq, prefixEnd, userTextStart } = links[0]!;
  return { firstSeq, prefixEnd, userTextStart, issues: links.map(({ id, number, title }) => ({ id, number, title })) };
}

/** What the views of these entries of one Coordinator show beside them, read once for all of them. */
export function entryReads(api: Coordinators, id: string, rows: readonly EntryRow[]) {
  const sessions = new Set(rows.flatMap((row) => [row.sessionId, row.inputSession]).filter((sid) => sid !== null));
  const withFiles = rows.filter((row) => row.kind === 'worker.turn_end' || withAttachments(row));
  const owners: ReturnType<Coordinators['ownersOfSessions']> = sessions.size
    ? api.ownersOfSessions([...sessions])
    : new Map();
  const files = api.entryFiles(
    id,
    withFiles.map((row) => row.seq),
  );
  return { owners, files };
}

export function entryView(
  api: Coordinators,
  row: EntryRow,
  content = row.content,
  start?: DeckStartMetadata,
  { owners, files }: ReturnType<typeof entryReads> = entryReads(api, row.coordinatorId, [row]),
): CoordinatorEntryVNext {
  const { seq, at, from, to, expects, links, inBatch, byBatch, byAttempt, sessionId, turn, rejected, kind } = row;
  const owner = sessionId ? owners.get(sessionId) : null;
  const input = row.inputSession ? owners.get(row.inputSession) : null;
  // The replay snapshot stays in the Thread store. The public event carries only the choices still to ask.
  if (kind === 'system.event' && content.event === 'file_reviewed') {
    const { reviewSnapshot: _, ...event } = content;
    content = event;
  }
  // The Coordinator package writes content in the shape selected by kind.
  return {
    seq,
    at,
    from,
    to,
    expects,
    links,
    turn,
    rejected,
    kind,
    content,
    session: owner?.coordinatorId === row.coordinatorId ? { who: owner.who, n: owner.n, id: sessionId } : null,
    inputSession:
      input?.coordinatorId === row.coordinatorId && row.inputSession ? { n: input.n, id: row.inputSession } : null,
    placement: { inBatch, byBatch, byAttempt, held: row.held, heldDetail: row.heldDetail },
    ...entryFiles(files, row),
    ...(row.sendId !== null && { sendId: row.sendId }),
    ...(kind === 'user.message' && start?.firstSeq === seq && { deckStart: start }),
  } as CoordinatorEntryVNext;
}

export const attachmentView = (a: AttachmentRow): CoordinatorAttachment => ({
  fileId: a.fileId,
  name: a.name,
  mime: a.mime,
  size: a.size,
  width: a.width,
  height: a.height,
  delivered: a.deliveredAt !== null,
});

type Said = Pick<NonNullable<ReturnType<Coordinators['artifactAnnotations']>>[number], 'images' | 'spot'>;

/** What was said of an Artifact, with its pictures as they are shown: the rows say where each is on the device. */
export const saidView = <T extends Said>(said: T) => ({
  ...said,
  images: said.images.map(attachmentView),
  spot: said.spot && { ...said.spot, shot: said.spot.shot && attachmentView(said.spot.shot) },
});

/**
 * Read with the entry, not kept in its content (I3): a user.message's attachments, a worker.turn_end's
 * reply files and whether they have been looked up.
 */
function entryFiles(
  files: ReturnType<Coordinators['entryFiles']>,
  row: EntryRow,
): Pick<CoordinatorEntryVNext, 'attachments' | 'replyFiles' | 'replyFilesChecked'> {
  if (withAttachments(row))
    return {
      attachments: (files.attachments.get(row.seq) ?? []).map(attachmentView),
    };
  if (row.kind !== 'worker.turn_end') return {};
  return {
    replyFiles: (files.replyFiles.get(row.seq) ?? []).map((f) => ({
      n: f.n,
      path: f.path,
      name: f.path.slice(f.path.lastIndexOf('/') + 1),
      artifact: f.artifact,
      artifactVersion: f.artifactVersion,
    })),
    replyFilesChecked: row.filesCheckedAt !== null,
  };
}

const withAttachments = (row: EntryRow) => row.kind === 'user.message' && Array.isArray(row.content.attachments);

export function entryPreview(
  api: Coordinators,
  row: EntryRow,
  start?: DeckStartMetadata,
  reads?: ReturnType<typeof entryReads>,
) {
  const content = contentPreview(row.content);
  const entry = entryView(api, row, content, start, reads);
  return content ? { ...entry, truncated: true as const } : entry;
}

export function searchHitView(hit: SearchHit): CoordinatorSearchHit {
  if ('said' in hit) {
    const { said, seq, inSession, ...found } = hit;
    const { worker, n, sessionId, item, turn, at } = said;
    return {
      key: `S:${sessionId}:${item}`,
      seq,
      at,
      kind: 'session.text',
      from: worker,
      to: null,
      ...(inSession && { viaSession: true }),
      ...found,
      files: 0,
      links: [],
      session: { worker, n, item, turn },
    };
  }
  const { entry, inSession, ...found } = hit;
  const { seq, at, kind, from, to, links, content } = entry;
  const call = kind === 'router.call' || kind === 'worker.call';
  return {
    key: 'E:' + seq,
    seq,
    at,
    // A system record is never found.
    kind: kind as CoordinatorSearchHit['kind'],
    from,
    to,
    ...(call && { tool: String(content.tool) }),
    ...(inSession && { viaSession: true }),
    ...(!!content.btw && { btw: true }),
    ...found,
    files: kind === 'user.message' && Array.isArray(content.attachments) ? content.attachments.length : 0,
    ...(kind === 'user.message' &&
      Array.isArray(content.review) && { review: content.review as CoordinatorMessageReview[] }),
    ...(kind === 'user.message' &&
      !!content.shelved && { shelved: content.shelved as CoordinatorHandledFlag & { on: boolean } }),
    ...(kind === 'user.message' && !!content.handled && { handled: content.handled as CoordinatorHandledFlag }),
    links,
  };
}

export function workerView(row: Worker): CoordinatorWorkerRegistration {
  const { name, role, cwd, agent, model, effort, canWriteTasks, status, switchRequested } = row;
  const sessions = row.sessions.map(({ n, sessionId: id, startedAt, endedAt, endedReason }) => ({
    n,
    id,
    startedAt,
    endedAt,
    endedReason,
  }));
  const current = sessions.findLast((session) => session.endedAt === null);
  return {
    name,
    role,
    cwd,
    worktree: row.inWorktree,
    agent,
    provider: agent === 'claude' ? row.provider : null,
    model,
    effort,
    canWriteTasks,
    readOnly: row.readOnly,
    independentCheck: row.independentCheck,
    fullContext: row.fullContext,
    pinnedAt: row.pinnedAt,
    archivedAt: row.archivedAt,
    color: row.color,
    contextSwitch: row.contextSwitch,
    status,
    switchRequested,
    sessions,
    currentSession: current ? { n: current.n, id: current.id } : null,
  };
}

function workerObservation({
  worker,
  session: observed,
  nextInputSwitch,
  lastMessage,
}: WorkerView): CoordinatorWorkerObservation {
  const { name, state, takeover, takeoverAsked, interruptible, failStreak, failing, stalled } = worker;
  return {
    name,
    state,
    takeover,
    takeoverAsked,
    interruptible,
    failStreak,
    failing,
    nextInputSwitch,
    stalled,
    longTurnSince: worker.longTurnSince,
    authSource: observed?.authSource ?? null,
    authMismatch: observed?.authMismatch ?? false,
    retrying: observed?.retrying ?? null,
    activity:
      observed?.activity != null && observed.activitySince !== null
        ? { text: observed.activity, since: observed.activitySince }
        : null,
    lastMessage: lastMessage && {
      ...lastMessage,
      text: excerpt(lastMessage.text.split(/\r?\n/).find((line) => line.trim()) ?? ''),
    },
    lastTurnEndedAt: observed?.turnEndedAt ?? null,
    observedEffort: observed?.observedEffort ?? null,
    lastActivityAt: observed ? lastActivityAt(observed) : null,
    backgroundTasks: observed?.backgroundTasks ?? null,
    contextUsage: contextUsageView(observed),
  };
}

function contextUsageView(observed: SessionState | undefined): CoordinatorWorkerObservation['contextUsage'] {
  const usage = observed?.contextUsage;
  if (!usage) return null;
  const { usedTokens, windowTokens, percent, at } = usage;
  return { usedTokens, windowTokens, percent, at };
}

export function blockView(
  api: Coordinators,
  id: string,
  view: BatchView,
  placement = api.blockPlacement(id, view.batch.n),
): Omit<CoordinatorBlockResponse, 'rev'> {
  const { n, createdAt, state } = view.batch;
  const attempts = view.attempts.map(
    ({ n, routerSession, via, startedAt, endedAt, outcome, sawTurnEnd, reason, error }) => ({
      n,
      routerSession,
      via,
      startedAt,
      endedAt,
      outcome,
      sawTurnEnd,
      reason,
      error,
    }),
  );
  return {
    block: {
      n,
      createdAt,
      state,
      ...placement,
      attempts: attempts.slice(-ATTEMPT_LIMIT),
      attemptCount: attempts.length,
    },
    attempts,
  };
}

export function entryBlocks(api: Coordinators, id: string, entries: readonly EntryRow[]) {
  const numbers = new Set<number>();
  for (const { inBatch, byBatch } of entries) {
    if (inBatch !== null) numbers.add(inBatch);
    if (byBatch !== null) numbers.add(byBatch);
  }
  const placements = api.blockPlacements(id, [...numbers]);
  return api.blocks(id, [...numbers]).map((view) => blockView(api, id, view, placements.get(view.batch.n)).block);
}
