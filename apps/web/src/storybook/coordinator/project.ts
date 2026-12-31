import type {
  CoordinatorArtifact,
  CoordinatorBlockSummary,
  CoordinatorDetail,
  CoordinatorParts,
  CoordinatorPart,
  CoordinatorOverviewRead,
  CoordinatorCard,
  CoordinatorCardKind,
  CoordinatorEntryVNext,
  CoordinatorQuestion,
  CoordinatorQuestionGroupDetail,
  CoordinatorSummary,
  CoordinatorThreadPage,
  CoordinatorThreadQuery,
} from '../../lib/api/types.ts';
import {
  artifactId,
  artifactIdsIn,
  parseArtifactId,
  storedArtifact,
  storedId,
} from '../../lib/coordinator-artifacts.ts';
import { autopilotNow, DEFAULT_DAY } from '../../../../../packages/coordinator/src/autopilot/day.ts';
import { flagWaits } from '../../lib/coordinator-flags.ts';
import { deputyDecided, groupWaiting, openGroups, replySeq } from '../../lib/coordinator-question.ts';
import type { CoordinatorWork } from '../../features/coordinator/CoordinatorWorkPage.tsx';
import { isAside, isCancelled, talkedInSession } from '../../lib/coordinator-thread.ts';
import { isBtw } from '../../lib/coordinator-view.ts';
import { writtenOverview } from '../../lib/coordinator-overview-card.ts';
import { writtenRecap } from '../../lib/coordinator-recap.ts';
import { linked, taskPages } from './acceptance-pages.ts';
import { checksInForce } from './checks.ts';
import type { DemoCoordinator } from './home-demo.ts';
import { requestsOf, reviewsOf } from './reviews.ts';
import { isInterruption, waiting } from './work-demo.ts';

// What the server answers for a Coordinator, worked out from what the demo holds of it, the way
// apps/server/src/domain/coordinator-views.ts and the package's reads do it. A rule changed there
// changes here (test/coordinator-fake-contract.test.ts holds the samples both are checked with).

const PAGE_LIMIT = 50;
const CONTENT_LIMIT = 64 * 1024;
const ATTEMPT_AT = '2026-12-03T07:00:00.000Z';

const sorted = (record: DemoCoordinator) => [...record.demo.work.entries].sort((a, b) => a.seq - b.seq);

function currentBlock(record: DemoCoordinator): number | null {
  const open = record.demo.work.blocks.filter((block) => block.state === 'processing').map((block) => block.n);
  return open.length > 0 ? Math.max(...open) : null;
}

/** lastSeq, and the seq through which placement and blocks are settled; both null for an empty Thread. */
function watermarks(record: DemoCoordinator): { lastSeq: number | null; stableSeq: number | null } {
  const entries = sorted(record);
  const lastSeq = entries.at(-1)?.seq ?? null;
  if (lastSeq === null) return { lastSeq, stableSeq: null };
  const unfinished = new Set(
    record.demo.work.blocks.filter((block) => block.state === 'processing').map((block) => block.n),
  );
  const first = entries.find(
    (entry) =>
      entry.placement.held === 'attachments' ||
      entry.placement.held === 'worker' ||
      waiting(entry) ||
      unfinished.has(entry.placement.inBatch ?? -1) ||
      unfinished.has(entry.placement.byBatch ?? -1),
  );
  return { lastSeq, stableSeq: first ? first.seq - 1 : lastSeq };
}

function routerNeedsUser({ life, router: { state, reason } }: DemoCoordinator['demo']['work']): boolean {
  if (life.state !== 'open') return false;
  if (state === 'stopped') return reason?.final === true && reason.code !== 'end';
  return state === 'waiting' && reason?.code === 'usage_limit' && reason.manual === true;
}

export function userTime(createdAt: string, entries: DemoCoordinator['demo']['work']['entries']) {
  const message = entries.findLast((e) => e.kind === 'user.message');
  const answer = entries.findLast((e) => e.kind === 'user.answer');
  const reopened = entries.findLast((e) => e.kind === 'system.event' && e.content.event === 'coordinator_reopened');
  return [createdAt, message?.at ?? '', answer?.at ?? '', reopened?.at ?? ''].sort().at(-1)!;
}

export function summaryView(record: DemoCoordinator, full = false): CoordinatorSummary {
  const { work } = record.demo;
  const state = work.life.state;
  const router = { state: work.router.state, reason: work.router.reason, since: work.router.since };
  const active = work.workers.filter((worker) => worker.status === 'active' && !isBtw(worker));
  const flags = work.flags
    .filter(flagWaits)
    .map((flag) => ({
      kind: 'flag' as const,
      n: flag.n,
      title: flag.title,
      impact: flag.impact,
      since: flag.canActSince!,
    }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.n - b.n);
  // One per group still waiting: those of it the user is asked, the first one's number and words.
  const questions = openGroups(work.questions).map((group) => {
    const { askedEntry, since } = group;
    return { kind: 'question' as const, askedEntry, since, ...groupWaiting(group) };
  });
  const reviews = requestsOf(work.entries, work.artifacts).map(({ entry, at, note, artifacts }) => ({
    kind: 'review' as const,
    entry,
    artifacts: artifacts.map((each) => ({
      id: artifactId(each),
      title: each.title,
      kind: each.kind,
      forUser: each.forUser,
    })),
    note,
    since: at,
  }));
  const asked = [...questions, ...reviews].sort((a, b) => a.since.localeCompare(b.since));
  const attention: CoordinatorSummary['attention'] =
    state === 'open'
      ? [...(routerNeedsUser(work) ? [{ kind: 'router' as const, since: router.since }] : []), ...asked, ...flags]
      : [];
  const entries = sorted(record);
  const pending = record.toolConfirmations?.filter((r) => r.phase === 'pending').length;
  return {
    ...(pending ? { pendingToolConfirmations: pending } : {}),
    id: record.id,
    readSeq: record.readSeq ?? null,
    settledReply: record.settledReply ?? null,
    projectId: record.projectId,
    deviceId: record.deviceId,
    title: work.title,
    state,
    createdAt: record.createdAt,
    endedAt: work.life.endedAt,
    lastActivityAt: entries.at(-1)?.at ?? null,
    lastUserAt: userTime(record.createdAt, entries),
    started: entries.some((entry) => entry.kind === 'user.message'),
    router,
    activeWorkerCount: active.length,
    workingWorkerCount: active.filter((worker) => worker.state?.state === 'working').length,
    attention: full ? attention : attention.slice(0, 20),
    attentionCount: attention.length,
    autopilot: (record.autopilot?.level ?? 'off') !== 'off',
    noticeMute: record.noticeMute ?? null,
    deputySeenSeq: record.deputySeenSeq ?? null,
    deputyUnseen: deputyDecided(work.questions, record.deputySeenSeq ?? null).questions.length,
  };
}

const SONNET = { agent: 'claude' as const, model: 'claude-sonnet-5-5', effort: null };
type RouterSession = NonNullable<CoordinatorDetail['router']['session']>;

/** The models of a Coordinator: as chosen, else what a new one has (D299). */
export function defaultsHeld(record: DemoCoordinator): CoordinatorDetail['meta']['defaults'] {
  return record.defaults ?? { router: SONNET, default: SONNET };
}

export function metaView(record: DemoCoordinator): CoordinatorDetail['meta'] {
  const { work } = record.demo;
  return {
    projectId: record.projectId,
    deviceId: record.deviceId,
    ...(record.toolConfirmations?.length ? { toolConfirmations: record.toolConfirmations } : {}),
    cwd: work.where.cwd,
    state: work.life.state,
    createdAt: record.createdAt,
    endedAt: work.life.endedAt,
    title: work.title,
    titleSetBy: work.titleSetBy,
    routerMode: record.routerMode ?? 'isolated',
    preference: record.preference ?? null,
    ownGuidelines: record.ownGuidelines ?? [],
    features: {
      notify_router: record.notifyRouter ?? false,
      worker_messages: record.workerMessages ?? true,
      quota_alerts: record.quotaAlerts ?? true,
    },
    defaults: structuredClone(defaultsHeld(record)),
    checks: checksInForce(record.preference),
    autopilot: record.autopilot ?? autopilotNow(DEFAULT_DAY, null, Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone),
  };
}

/**
 * The session the Router is on as the Server gives it: what the demo says of it, and the rest as one that
 * has just worked on `choice`. The stories with no server in between give it to the page themselves.
 */
export function sessionView(
  { router, entries }: DemoCoordinator['demo']['work'],
  { mode = 'isolated', choice = SONNET, startedAt = router.since }: Partial<RouterSession> = {},
  contextLimit?: number | null,
): RouterSession | null {
  if (!router.session) return null;
  const said: Partial<RouterSession> = router.session;
  // Standalone stories may supply a host default. A reloaded file with no limit falls back to the built-in value.
  const configured = contextLimit === undefined ? said.contextSwitch?.defaultTokens : contextLimit;
  const defaultTokens = configured ?? 300_000;
  const overrideTokens = said.contextSwitch?.overrideTokens ?? null;
  const heard = entries.findLast(
    ({ from, to, placement }) => from === 'router' || (to === 'router' && placement.inBatch !== null),
  );
  return {
    startedAt,
    lastActivityAt: heard?.at ?? null,
    observedEffort: choice.effort ?? 'medium',
    contextUsage: { usedTokens: 50_000, windowTokens: 1_000_000, percent: 5, at: router.since },
    ...said,
    contextSwitch: {
      defaultTokens,
      overrideTokens,
      tokens: overrideTokens ?? defaultTokens,
      measured: said.contextSwitch?.measured ?? (said.contextUsage === undefined || said.contextUsage?.usedTokens != null),
    },
    n: router.session.n,
    id: router.session.id,
    mode,
    choice,
  };
}

export function routerView(record: DemoCoordinator): CoordinatorDetail['router'] {
  const { work } = record.demo;
  const { router, entries } = work;
  const block = currentBlock(record);
  const { session } = router;
  // A session keeps what it was opened with; one not seen at a change runs on the models as they are.
  const opened = record.routerChoice;
  const choice = opened && opened.sessionId === session?.id ? opened.choice : defaultsHeld(record).router;
  return {
    ...router,
    needsUser: routerNeedsUser(work),
    autoRetries: block === null ? 0 : router.autoRetries,
    session: sessionView(work, {
      mode: (session && record.routerSessionModes?.[session.n]) ?? session?.mode ?? record.routerMode,
      choice: { ...choice },
      startedAt: record.createdAt,
    }, record.preference?.router.contextLimit),
    currentBlock: block,
    pending: { count: entries.filter((entry) => waiting(entry) && !isInterruption(entry) && !isAside(entry)).length },
  };
}

/**
 * An idle Worker with an open Question asked for it, or a file it submitted to review, waits for the user, else one
 * the user talks with in its session (packages/coordinator reads.ts workerDetails).
 */
function observedState(
  work: DemoCoordinator['demo']['work'],
  { name, state, status, takeover }: DemoCoordinator['demo']['work']['workers'][number],
): DemoCoordinator['demo']['work']['workers'][number]['state'] {
  if (state?.state !== 'idle' || status !== 'active') return state;
  const [asked] = work.questions
    .filter((question) => question.status === 'open' && question.forWorker === name)
    .map((question) => question.statusSince)
    .sort();
  const file = requestsOf(work.entries, work.artifacts).find((each) => each.artifacts.some((a) => a.worker === name))?.at;
  const [waits] = [asked, file].filter((each) => each !== undefined).sort();
  if (!takeover && waits !== undefined)
    return {
      state: 'waiting_user',
      waitingFor: asked === undefined ? 'review' : 'question',
      reason: null,
      since: waits > state.since ? waits : state.since,
    };
  if (!takeover) return state;
  const lastInput = work.entries.findLast(
    (entry) =>
      entry.kind === 'user.message' && entry.to === name && entry.content.via === 'session' && !isCancelled(entry),
  );
  const since = [state.since, takeover.since, lastInput?.at ?? ''].sort().at(-1)!;
  return { state: 'waiting_user', waitingFor: 'conversation', reason: null, since };
}

/**
 * Mirror questionMaterials (packages/coordinator/src/components/artifacts.ts): what `sources` submitted and the
 * words name, one version of a file, the latest there was when it was asked; or those the words write out.
 * `rows` by entry.
 */
export function questionMaterials(
  rows: readonly CoordinatorArtifact[],
  sources: Iterable<string>,
  text: string,
  askedEntry: number,
): string[] {
  const before = (a: CoordinatorArtifact) => a.entry < askedEntry;
  const files = new Map<string, Set<string>>();
  for (const source of sources) {
    const artifact = storedArtifact(source, rows);
    // One the list does not have keeps its link.
    if (artifact) files.set(artifact.path, new Set());
    else files.set(storedId(source), new Set([storedId(source)]));
  }
  for (const id of artifactIdsIn(text)) {
    const { n, version } = parseArtifactId(id)!;
    const same = rows.filter((a) => a.n === n);
    const artifact = version === null ? (same.findLast(before) ?? same[0]) : same.find((a) => a.version === version);
    if (!artifact) continue;
    const named = files.get(artifact.path) ?? new Set();
    files.set(artifact.path, named.add(artifactId(artifact)));
  }
  return [...files].flatMap(([path, named]) => {
    const latest = rows.findLast((a) => a.path === path && before(a));
    return named.size ? [...named] : latest ? [artifactId(latest)] : [];
  });
}

const byEntry = (record: DemoCoordinator) => [...record.demo.work.artifacts].sort((a, b) => a.entry - b.entry);

/**
 * Which Worker was given which Task and when: the calls that did it, and for one no call names, the Task's
 * creation. The demo keeps no assignments of its own.
 */
export function assignmentsOf(record: DemoCoordinator): { worker: string; task: number; entry: number }[] {
  const calls = sorted(record).flatMap((entry) => {
    if (entry.kind !== 'router.call' || entry.rejected || entry.content.builtin) return [];
    const { tool, args } = entry.content;
    const { name, task } = (args ?? {}) as { name?: unknown; task?: unknown };
    if (tool !== 'open_worker' && tool !== 'message_worker') return [];
    return typeof name === 'string' && typeof task === 'string'
      ? [{ worker: name, task: Number(task.slice(1)), entry: entry.seq }]
      : [];
  });
  const untold = record.demo.work.tasks.flatMap(({ n, workers, createdEntry }) =>
    workers.flatMap((worker) =>
      calls.some((call) => call.worker === worker && call.task === n) ? [] : [{ worker, task: n, entry: createdEntry }],
    ),
  );
  return [...untold, ...calls].sort((a, b) => a.entry - b.entry);
}

/** Mirror taskInHand (packages/coordinator/src/components/artifact-about.ts). */
function taskInHand(record: DemoCoordinator) {
  const tasks = new Map(record.demo.work.tasks.map((task) => [task.n, task]));
  const assignments = assignmentsOf(record);
  return (worker: string, entry: number, at: string) => {
    const given = assignments
      .filter((each) => each.worker === worker && each.entry < entry)
      .flatMap((each) => tasks.get(each.task) ?? []);
    const open = given.findLast((task) => !['done', 'dropped'].includes(task.status) || task.statusSince > at);
    return open ?? given.at(-1);
  };
}

/** Mirror questionReferences, including replies outside the page of Thread entries. */
/** A blind look is only revealed by the user, or after their submission (deputyView in the server's coordinator-views.ts). */
function deputyView({ deputy, status }: CoordinatorQuestion): CoordinatorQuestion['deputy'] {
  if (!deputy?.look) return deputy;
  const look = { look: deputy.look, shown: !!deputy.shown, ready: !!deputy.why };
  if (deputy.state === 'looking' || (!look.shown && status !== 'answered' && status !== 'skipped'))
    return { state: deputy.state, ...look };
  return { touches: null, missing: null, why: null, sure: null, entry: null, ...deputy, ...look };
}

export function questionViews(record: DemoCoordinator) {
  const entries = sorted(record);
  const { questions } = record.demo.work;
  const artifacts = byEntry(record);
  const inHand = taskInHand(record);
  return structuredClone(
    [...questions]
      .sort((a, b) => a.n - b.n)
      .map((q) => {
        const batch = entries.find((e) => e.seq === q.askedEntry)?.placement.byBatch;
        const linked = replySeq(q.links);
        const workers = entries.filter(
          (e) =>
            e.kind === 'worker.turn_end' &&
            (linked !== null ? e.seq === linked : batch != null && e.placement.inBatch === batch),
        );
        const routers = entries.filter(
          (e) => e.kind === 'router.turn_end' && batch != null && e.placement.byBatch === batch,
        );
        const sources: string[] = [];
        const submitted = new Set<string>();
        for (const e of [...workers, ...routers]) {
          if (e.kind !== 'worker.turn_end' && e.kind !== 'router.turn_end') continue;
          if (!e.content.reply.trim() && e.seq !== linked) continue;
          if (e.kind === 'worker.turn_end') for (const a of e.content.artifacts ?? []) submitted.add(a.id);
          if (!e.content.reply.trim()) continue;
          sources.push('E:' + e.seq);
        }
        const text = [q.question, q.impact, ...q.options.flatMap((o) => [o.name, o.description ?? ''])].join('\n');
        const replied = new Set(
          entries.flatMap((e) =>
            e.kind === 'worker.turn_end' && batch != null && e.placement.inBatch === batch && e.content.reply.trim()
              ? [e.from]
              : [],
          ),
        );
        const worker = q.forWorker ?? (replied.size === 1 ? [...replied][0]! : null);
        const task = worker === null ? undefined : inHand(worker, q.proposedEntry ?? q.askedEntry, q.createdAt);
        return {
          ...q,
          deputy: deputyView(q),
          sources,
          materials: questionMaterials(artifacts, submitted, text, q.askedEntry),
          about: { worker, task: task ? `T${task.n}` : null },
        };
      }),
  );
}

/** Mirror questionGroup (packages/coordinator/src/reads.ts); null for a group there is none of. */
export function questionGroupDetail(record: DemoCoordinator, group: number): CoordinatorQuestionGroupDetail | null {
  const { questions, entries } = record.demo.work;
  const asked = questions.filter((q) => q.askedEntry === group);
  if (asked.length === 0) return null;
  const answer = entries.findLast(
    (e) => e.kind === 'user.answer' && e.seq > group && asked.some(({ n }) => e.links.includes(`Q${n}`)),
  );
  const note = answer?.kind === 'user.answer' && 'note' in answer.content ? answer.content.note : undefined;
  const sent = asked.some((q) => q.proposedEntry !== group);
  return {
    askedAt: sent ? (entries.find((e) => e.seq === group)?.at ?? null) : null,
    answer: answer ? { seq: answer.seq, note: note ?? null } : null,
  };
}

/** Mirror writtenCards (packages/coordinator/src/components/cards.ts). */
export function cardsView(record: DemoCoordinator, kind: CoordinatorCardKind): CoordinatorCard[] {
  const entries = sorted(record);
  const wrote = entries.filter(
    ({ kind: of, content, rejected }) =>
      of === 'router.call' && !rejected && 'tool' in content && content.tool === `write_${kind}` && kind in content,
  );
  const last = wrote.filter(
    ({ placement: { byBatch } }, at) => wrote.findLastIndex((other) => other.placement.byBatch === byBatch) === at,
  );
  const cards = last.flatMap((entry): CoordinatorCard[] => {
    const { seq, at, placement } = entry;
    if (kind === 'recap') {
      const asked = entries.findLast(
        (other) =>
          other.kind === 'user.message' && other.content.recap && other.placement.inBatch === placement.byBatch,
      );
      return [{ seq, at: asked?.at ?? at, headline: writtenRecap(entry)!.headline }];
    }
    const { highlight, lines, raw, returned } = writtenOverview(entry)!;
    const block = record.demo.work.blocks.find(({ n }) => n === placement.byBatch);
    if (returned && block?.state === 'processing') return [];
    const names = lines.flatMap(({ name }) => name || []);
    const begins = raw?.split('\n').find((line) => line.trim());
    return [{ seq, at, headline: highlight?.text || names.join('、') || (begins?.trim() ?? '') }];
  });
  return cards.reverse();
}

/** The starts a Recap can be asked from, as packages/coordinator src/components/recap.ts recapChoices reads them. */
function recapChoices(entries: CoordinatorWork['entries']): CoordinatorDetail['recap'] {
  const said = entries
    .filter((entry) => entry.kind === 'user.message' && entry.placement.held === null && !talkedInSession(entry))
    .sort((a, b) => b.seq - a.seq);
  const manual = said.flatMap((entry) =>
    entry.kind === 'user.message' && !entry.content.recap && !entry.content.overview && entry.content.via === undefined
      ? [{ seq: entry.seq, at: entry.at, text: entry.content.text }]
      : [],
  );
  const asked = said.find((entry) => entry.kind === 'user.message' && entry.content.recap);
  const [last, ...earlier] = manual.slice(0, 3);
  const end = Math.max(0, ...entries.map((entry) => entry.seq));
  return {
    last: last ? { ...last, after: end - last.seq } : null,
    earlier,
    previous: asked ? { seq: asked.seq, at: asked.at } : null,
  };
}

export function detailView(record: DemoCoordinator, rev: number): CoordinatorDetail {
  const { work } = record.demo;
  const written = work.entries.findLast(
    (entry) => entry.kind === 'router.call' && !entry.content.builtin && entry.content.overview,
  );
  const pages = taskPages(work.artifacts);
  return {
    rev,
    overviewCard: { previous: written ? { seq: written.seq, at: written.at } : null },
    recap: recapChoices(work.entries),
    summary: summaryView(record),
    meta: metaView(record),
    status: work.status,
    tasks: work.tasks.map(({ content, notes, ...row }) => ({
      ...row,
      page: pages.get(row.n) ?? null,
      summary: Array.from(content).slice(0, 200).join(''),
      latestNote: notes.at(-1) ?? null,
    })),
    decisions: work.decisions as CoordinatorDetail['decisions'],
    flags: work.flags as CoordinatorDetail['flags'],
    reviews: reviewsOf(work.entries).map((review) => ({ ...review, ...record.deputyFiles?.[review.n] })),
    workers: work.workers.map(
      ({
        state,
        failStreak,
        failing,
        nextInputSwitch,
        stalled: _stalled,
        longTurnSince: _longTurnSince,
        takeover: _takeover,
        takeoverAsked: _asked,
        interruptible: _interruptible,
        authSource,
        authMismatch,
        retrying: _retrying,
        activity,
        lastMessage,
        backgroundTasks,
        lastTurnEndedAt,
        lastActivityAt,
        observedEffort,
        contextUsage,
        ...registration
      }) => registration,
    ),
    workerStates: work.workers.map((worker) => {
      const {
        name,
        failStreak,
        failing,
        nextInputSwitch,
        stalled,
        authSource,
        authMismatch,
        activity,
        lastMessage,
        backgroundTasks,
        lastTurnEndedAt,
        lastActivityAt,
        contextUsage,
      } = worker;
      const state = observedState(work, worker);
      // The core's prediction as the story gives it (workers/sessions.ts nextInputSwitch), passed through as the Server
      // does: a request with none predicted (the last reply not in the Thread yet, say) stays only registered. The
      // fake's own switch sets it (fake-server/coordinators.ts switchCoordinatorWorker).
      return {
        name,
        state,
        failStreak,
        failing,
        nextInputSwitch: failing ? null : nextInputSwitch,
        takeover: worker.status === 'active' ? worker.takeover : null,
        takeoverAsked: !!worker.takeover || worker.takeoverAsked,
        interruptible: worker.status === 'active' && worker.interruptible,
        longTurnSince: worker.status === 'active' && state?.state === 'working' ? worker.longTurnSince : null,
        stalled: worker.status === 'active' && state?.state === 'working' ? stalled : null,
        authSource,
        authMismatch,
        activity,
        lastMessage: lastMessage && {
          ...lastMessage,
          text: Array.from(lastMessage.text.split(/\r?\n/).find((line) => line.trim()) ?? '')
            .slice(0, 200)
            .join(''),
        },
        backgroundTasks,
        lastTurnEndedAt,
        lastActivityAt,
        observedEffort: worker.currentSession ? worker.observedEffort : null,
        retrying: worker.currentSession ? worker.retrying : null,
        contextUsage: worker.currentSession ? contextUsage : null,
      };
    }),
    router: routerView(record),
    questions: questionViews(record),
    reminders: structuredClone(
      [...(record.demo.reminders ?? [])].sort(
        (a, b) => a.dueAt.localeCompare(b.dueAt) || Number(a.id.slice(1)) - Number(b.id.slice(1)),
      ),
    ),
    ...watermarks(record),
    artifacts: linked(unopenedNow(structuredClone(byEntry(record))), record.demo.work.entries, record.pages ?? {}),
    readSeq: record.readSeq ?? null,
  };
}

/**
 * Mirror unopened (packages/coordinator/src/components/unopened.ts). A demo's Artifact says that nobody opened it yet;
 * what is told is that only of the latest version of a file for the user, with its content there.
 */
export const unopenedNow = (artifacts: readonly CoordinatorArtifact[]): CoordinatorArtifact[] =>
  artifacts.map((each) => ({
    ...each,
    unopened:
      each.unopened &&
      (each.page !== null || each.kind !== null || each.forUser !== null) &&
      each.clearedAt === null &&
      !artifacts.some(({ n, version }) => n === each.n && version > each.version),
  }));

export function blockView(record: DemoCoordinator, n: number): CoordinatorBlockSummary {
  const entries = sorted(record);
  const range = (list: CoordinatorEntryVNext[]) => ({
    count: list.length,
    firstSeq: list[0]?.seq ?? null,
    lastSeq: list.at(-1)?.seq ?? null,
  });
  const held = record.demo.work.blocks.find((block) => block.n === n);
  const state = held?.state ?? 'done';
  const inputs = entries.filter((entry) => entry.placement.inBatch === n);
  const outputs = entries.filter((entry) => entry.placement.byBatch === n);
  const reply = outputs.findLast((entry) => entry.kind === 'router.turn_end');
  const attempt = {
    n: 1,
    routerSession: 1,
    via: 'deliver',
    startedAt: ATTEMPT_AT,
    endedAt: state === 'done' ? ATTEMPT_AT : null,
    outcome: state === 'done' ? 'replied' : null,
    sawTurnEnd: state === 'done',
    reason: null,
    error: null,
  };
  return {
    n,
    // When the demo took the batch (takeQueued); a block it starts with was taken as its last input came in.
    createdAt: held?.createdAt ?? inputs.at(-1)?.at ?? ATTEMPT_AT,
    state,
    inputs: range(inputs),
    outputs: range(outputs),
    replySeq: reply?.seq ?? null,
    attempts: [attempt],
    attemptCount: 1,
  };
}

export function blocksFor(
  record: DemoCoordinator,
  entries: readonly CoordinatorEntryVNext[],
): CoordinatorBlockSummary[] {
  const numbers = new Set<number>();
  for (const { placement } of entries) {
    if (placement.inBatch !== null) numbers.add(placement.inBatch);
    if (placement.byBatch !== null) numbers.add(placement.byBatch);
  }
  return [...numbers].sort((a, b) => a - b).map((n) => blockView(record, n));
}

/** A page cuts short the text of content over 64 KiB; reading the entry gives it in full. */
function preview(entry: CoordinatorEntryVNext): CoordinatorThreadPage['entries'][number] {
  const size = new TextEncoder().encode(JSON.stringify(entry.content)).length;
  if (size <= CONTENT_LIMIT) return entry;
  const content = Object.fromEntries(
    Object.entries(entry.content).map(([key, value]) => [
      key,
      typeof value === 'string' ? value.slice(0, 4000) : value,
    ]),
  );
  return { ...entry, content, truncated: true } as CoordinatorThreadPage['entries'][number];
}

export function threadPageView(
  record: DemoCoordinator,
  { after, before, limit = PAGE_LIMIT }: CoordinatorThreadQuery,
  rev: number,
): CoordinatorThreadPage {
  const all = sorted(record);
  const entries =
    after !== undefined
      ? all.filter((entry) => entry.seq > after).slice(0, limit)
      : all.filter((entry) => before === undefined || entry.seq < before).slice(-limit);
  // readThreadPage (packages/coordinator/src/reads.ts): by the page's ends, and by the cursor for an empty page.
  const last = all.at(-1)?.seq ?? 0;
  const first = entries[0];
  const hasBefore = last > 0 && (first ? first.seq > 1 : after !== undefined && after >= last);
  const hasAfter = last > 0 && (first ? entries.at(-1)!.seq < last : before !== undefined && before <= 1);
  return {
    rev,
    entries: entries.map(preview),
    blocks: blocksFor(record, entries),
    hasBefore,
    hasAfter,
    ...watermarks(record),
  };
}

export async function overviewView(
  { rev, lastSeq, stableSeq, readSeq, status, recap, overviewCard, workerStates, ...rest }: CoordinatorDetail,
  have: Partial<CoordinatorOverviewRead['digests']> = {},
): Promise<CoordinatorOverviewRead> {
  const archived = new Set(rest.workers.filter((w) => w.status === 'archived').map((w) => w.name));
  const all: CoordinatorParts = {
    ...rest,
    status: { ...status, recap, overviewCard },
    workerStates: workerStates.filter((w) => !archived.has(w.name)),
    archivedWorkerStates: workerStates.filter((w) => archived.has(w.name)),
  };
  const digests = {} as CoordinatorOverviewRead['digests'];
  const parts: Partial<CoordinatorParts> = {};
  await Promise.all(
    (Object.keys(all) as CoordinatorPart[]).map(async (key) => {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(all[key])));
      const digest = Array.from(new Uint8Array(hash, 0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
      digests[key] = digest;
      if (have[key] !== digest) Object.assign(parts, { [key]: all[key] });
    }),
  );
  return { rev, lastSeq, stableSeq, readSeq, digests, parts };
}
