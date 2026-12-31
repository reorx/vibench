import { lastEntrySeq } from './store.ts';
import { entryId } from './entry-id.ts';
import {
  DIRECT_TALK_TEXT,
  boardGroups,
  deputyNote,
  proposedHeading,
  reviewLine,
  reviewStateText,
  reviewsHeading,
  composeBoardList,
  composeReminderList,
  composeRouterRecord,
  pageLines,
  deviceSections,
  stalledText,
  backgroundFields,
  processText,
  waitingText,
  taskApprovalWarning,
  taskNotesText,
  worktreesOfText,
  NOT_OPENED,
  OPENED,
  UNUSED_WORKTREES,
} from '@vibench/prompts';
import { isProgramWorker, tookIt } from './components/deputy.ts';
import { questions, questionRow } from './components/questions.ts';
import { REMINDER_ID, reminderRow } from './components/reminders.ts';
import {
  artifactId,
  artifactMembers,
  reportKind,
  followsOf,
  resolveArtifact,
  displayArtifact,
  recentArtifacts,
} from './components/artifacts.ts';
import { artifactAbout } from './components/artifact-about.ts';
import { accepts, approvedVersions, latestVersion, reviewRows, reviewsByNumber } from './components/reviews.ts';
import { unopened, wasOpened } from './components/unopened.ts';
import { pageRecord } from './files/acceptance-page.ts';
import { crdEntries, crdWorkerSessions, type ReviewRow } from './schema.ts';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { visibleToRouter } from './entries.ts';
import { statusView } from './components/status.ts';
import { assignedWorkerTasks, staleTaskApprovals, taskNotes, withCheckMute } from './components/tasks.ts';
import { composeStatus } from './composer/tools.ts';
import { clip, cut, firstSentence } from './composer/truncate.ts';
import { allDecisions, decisionId } from './components/decisions.ts';
import { allFlags, flagForAgent, flagRow, taskBlockers } from './components/flags.ts';
import { readFlags, boardTasks, readReminders, readWorkers, readWorker } from './reads.ts';
import { type Ctx, coordinatorRow } from './context.ts';
import { worktreeLines } from './worktrees/lines.ts';
import { visibleWorktrees, worktreesOfWorker } from './worktrees/records.ts';
import { unusedWorktrees } from './worktrees/recycle.ts';
import { shownModels } from './preference/pi-names.ts';
import type { Tx } from './host.ts';
import type { WorkerState } from './workers/state.ts';
import type { CoordinatorRow } from './schema.ts';
type Group = (typeof boardGroups)[number] | 'reminders' | 'worktrees';

/** The last sample of the process of a Worker's current session, for processText; undefined: there is none. */
function processOf({ host }: Pick<Ctx, 'host'>, worker: NonNullable<ReturnType<typeof readWorker>>) {
  const session = worker.sessions.findLast(({ endedAt }) => endedAt === null);
  const sample = worker.status === 'active' && session ? host.sessionProcess?.(session.sessionId) : null;
  return sample ? { ...sample, sampledMs: host.now().getTime() - Date.parse(sample.at) } : undefined;
}

/** Tasks as a list has them. */
export function taskRows(
  tx: Tx,
  id: string,
  tasks: ReturnType<typeof boardTasks>,
  approvals?: ReturnType<typeof staleTaskApprovals>,
) {
  const blockers = taskBlockers(tx, id);
  return tasks.map((t) => ({
    ...t,
    blockers: blockers.get('T' + t.n),
    title: firstSentence(t.title),
    note: taskNotes(tx, id, t.n, 1)[0]?.text,
    staleApproval: approvals?.get(t.n),
  }));
}

/** Workers as a list has them. */
export function workerRows(tx: Tx, id: string, workers: ReturnType<typeof readWorkers>) {
  return workers.map((w) => ({
    ...w,
    takenOver: !!w.takeover,
    tasks: assignedWorkerTasks(tx, id, w.name).map((t) => t.n),
  }));
}

export function listBoard(
  ctx: Pick<Ctx, 'host' | 'limits'>,
  tx: Tx,
  id: string,
  what: Group,
  archived = false,
  forStatus = false,
) {
  switch (what) {
    case 'reminders':
      return composeReminderList(readReminders(tx, id));
    case 'worktrees':
      return composeBoardList({
        kind: what,
        rows: worktreeLines(tx, id, visibleWorktrees(tx, coordinatorRow(tx, id)!, archived)),
      });
    case 'tasks': {
      const approvals = forStatus ? staleTaskApprovals(tx, id) : undefined;
      const tasks = boardTasks(tx, id);
      const finished = (t: (typeof tasks)[number]) => t.status === 'done' || t.status === 'dropped';
      const done = forStatus
        ? tasks.filter(finished).sort((a, b) => b.statusSince.localeCompare(a.statusSince) || b.n - a.n)
        : [];
      const latest = done.slice(0, 20);
      const shown = forStatus ? [...tasks.filter((t) => !finished(t)), ...latest] : tasks;
      return composeBoardList({
        kind: what,
        finished: { shown: latest.length, total: done.length },
        rows: taskRows(tx, id, shown, approvals),
      });
    }
    case 'questions':
      return composeBoardList({
        kind: what,
        rows: forStatus ? questions(tx, id).filter((q) => q.status === 'open') : questionRows(tx, id),
      });
    case 'artifacts': {
      // Newest first: twenty in a list, five in the Status (artifacts.md「读 Artifact」).
      const { rows, total } = recentArtifacts(tx, id, forStatus ? 5 : 20);
      const reviews = reviewsByNumber(tx, id);
      const approved = approvedVersions(tx, id, rows);
      return composeBoardList({
        kind: what,
        rows: rows.map((a) => ({
          id: artifactId(a.n, a.version),
          version: a.version ?? 1,
          files: a.bundleSha256 ? artifactMembers(tx, id, a).map((file) => file.path) : [],
          title: firstSentence(a.title),
          kind: reportKind(a) ?? a.kind,
          follows: followsOf(a, approved),
          worker: a.worker,
          createdAt: a.createdAt,
          review: reviewOf(reviews.get(a.n), a.version),
          // The latest at its path is the latest of its file.
          unopened: unseen(a, a.version, reviews.get(a.n)),
        })),
        total,
      });
    }
    case 'flags':
      return composeBoardList({
        kind: what,
        rows: allFlags(tx, id)
          .filter((f) => !forStatus || f.status === 'open')
          .map((f) => ({ ...flagForAgent(tx, f, ctx.host.now().toISOString()), title: firstSentence(f.title) })),
      });
    case 'workers':
      return composeBoardList({
        kind: what,
        rows: workerRows(tx, id, readWorkers(ctx, tx, id, archived)).map((w) => ({
          ...w,
          // The Status is read for the whole: a sample is for who looks at the Workers.
          processGroup: forStatus ? undefined : processOf(ctx, w),
        })),
      });
  }
}
/** The Decisions linked with each Question (Q4), oldest first. */
function decisionsByQuestion(tx: Tx, id: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const { n, links } of allDecisions(tx, id))
    for (const ref of new Set(links))
      if (ref.startsWith('Q')) found.set(ref, [...(found.get(ref) ?? []), decisionId(n)]);
  return found;
}

/** Every Question; one the user answered or skipped with what came of it. */
function questionRows(tx: Tx, id: string) {
  const noted = tx
    .select({ links: crdEntries.links })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.kind, 'user.answer'),
        visibleToRouter(),
        sql`json_extract(${crdEntries.content}, '$.note') <> ''`,
      ),
    )
    .all();
  const withNote = new Set(noted.flatMap(({ links }) => links));
  const decisions = decisionsByQuestion(tx, id);
  return questions(tx, id).map((q) => {
    if (q.status !== 'answered' && q.status !== 'skipped') return q;
    const { option, text } = q.answer ?? {};
    return {
      ...q,
      answer: { option: option && clip(option.replace(/\s+/gu, ' ')), text: text && firstSentence(text) },
      note: withNote.has('Q' + q.n),
      decisions: decisions.get('Q' + q.n),
    };
  });
}

/** Unopened, unless the user's LGTM or comments on this very version say they saw it, which would contradict that. */
function unseen(file: Parameters<typeof unopened>[0], latest: number, review: ReviewRow | undefined): boolean {
  const handled = review && review.version === file.version && (accepts(review.state) || review.state === 'comments');
  return !handled && unopened(file, latest);
}

/** Where the file stands with the user; the version it is about when a list shows another. */
function reviewOf(review: ReviewRow | undefined, shown: number): string | undefined {
  if (!review) return undefined;
  const { state, n, version } = review;
  return reviewStateText(state, state === 'waiting' || version === shown ? undefined : artifactId(n, version));
}

/** Every file waiting for the user or shelved by them, however old: what a compacted Router must still know. */
function reviewSection(tx: Tx, id: string) {
  const rows = reviewRows(tx, id).filter((row) => row.state === 'waiting' || row.state === 'shelved');
  if (!rows.length) return undefined;
  const about = artifactAbout(tx, id);
  const files = rows.map(({ n, state, version }) => {
    const latest = latestVersion(tx, id, n);
    const task = about(latest)?.task ?? null;
    const shelved = state === 'shelved';
    return {
      id: artifactId(n, shelved ? version : latest.version),
      title: firstSentence(latest.title),
      state: shelved ? ('shelved' as const) : ('waiting' as const),
      task: task === null ? null : 'T' + task,
      newer: shelved && latest.version > version ? artifactId(n, latest.version) : undefined,
    };
  });
  return { name: reviewsHeading, text: files.map(reviewLine).join('\n'), links: files.map((file) => file.id) };
}

/** The Status as read_status reads it. entries: false leaves the recent entries out (a brief has its own). */
export function boardStatus(
  ctx: Pick<Ctx, 'host' | 'limits'>,
  tx: Tx,
  c: CoordinatorRow,
  worker: boolean,
  before?: number,
  options: { entries?: boolean; allDecisions?: boolean; asOf?: number } = {},
) {
  const sections = [];
  const links: string[] = [];
  const historical = options.asOf !== undefined && lastEntrySeq(tx, c.id) > options.asOf;
  for (const what of historical ? [] : boardGroups) {
    const view = listBoard(ctx, tx, c.id, what, false, true);
    sections.push({ name: what, text: view.text });
    links.push(...view.links);
    if (what === 'questions') {
      const rows = questions(tx, c.id).filter((q) => q.status === 'proposed');
      if (rows.length) {
        const proposed = composeBoardList({ kind: 'questions', rows });
        sections.push({ name: proposedHeading, text: proposed.text });
        links.push(...proposed.links);
      }
      const reviews = reviewSection(tx, c.id);
      if (reviews) {
        sections.push({ name: reviews.name, text: reviews.text });
        links.push(...reviews.links);
      }
    }
  }
  if (!worker && !historical) {
    const reminders = composeReminderList(readReminders(tx, c.id));
    if (reminders.links.length) {
      sections.push(reminders);
      links.push(...reminders.links);
    }
    const unused = unusedWorktrees(tx, c.id, visibleWorktrees(tx, c));
    if (unused.length)
      sections.push({
        name: UNUSED_WORKTREES,
        text: composeBoardList({ kind: 'worktrees', rows: worktreeLines(tx, c.id, unused) }).text,
      });
    const catalog = options.entries === false ? null : (ctx.host.agentCatalog?.(c.deviceId) ?? {});
    sections.push(...deviceSections(c.defaults, catalog && shownModels(catalog), !!c.preference));
  }
  const view = statusView(tx, c, { before, ...options });
  if (historical) {
    view.goal = view.summary = view.next = view.title = null;
    view.decisions = view.decisions.filter((d) => d.createdEntry <= options.asOf!);
  }
  if (options.allDecisions && view.decisions.length) {
    // A past Decision can say in its reason that it was made on the user's behalf.
    // If even the Decisions alone would overflow the brief, keep every ID and a prefix for each.
    const texts = view.decisions.map((d) => [d.chose, d.why].filter(Boolean).join(' · '));
    const budget = ctx.limits.briefBudgetChars;
    const limit =
      [...texts.join('\n')].length + texts.length * 8 > budget
        ? Math.max(1, Math.floor(budget / texts.length) - 8)
        : Infinity;
    view.decisions = view.decisions.map((d, i) => ({ ...d, chose: clip(texts[i]!, limit) }));
  }
  const status = composeStatus(
    tx,
    view,
    worker,
    sections,
    worker ? {} : { preference: c.preference, ownGuidelines: c.ownGuidelines },
  );
  return { text: status.text, ids: [...status.ids, ...links] };
}
function stateForReader(state: WorkerState | null, limit: number) {
  if (state?.state !== 'error' || !state.reason.error) return state;
  const { error } = state.reason;
  return {
    ...state,
    reason: {
      ...state.reason,
      error: {
        ...error,
        message: error.message && cut(error.message, limit),
        detail: error.detail && cut(error.detail, limit),
      },
    },
  };
}

export function boardRecord(
  ctx: Pick<Ctx, 'host' | 'limits'>,
  tx: Tx,
  id: string,
  key: string,
  limit: number,
  allNotes = false,
  asOf?: number,
) {
  let data: Record<string, unknown> | undefined;
  const artifact = resolveArtifact(tx, id, key, 'latest');
  if (artifact) {
    const { row: a, versions } = artifact;
    const session = tx
      .select({ n: crdWorkerSessions.n })
      .from(crdWorkerSessions)
      .where(eq(crdWorkerSessions.sessionId, a.sessionId))
      .get();
    const turnEnd = tx
      .select({ seq: crdEntries.seq })
      .from(crdEntries)
      .where(
        and(
          eq(crdEntries.coordinatorId, id),
          eq(crdEntries.kind, 'worker.turn_end'),
          eq(crdEntries.sessionId, a.sessionId),
          eq(crdEntries.turn, a.turn ?? -1),
          // A turn only the user's words in the session caused: none to point to (entries.ts).
          visibleToRouter(),
        ),
      )
      .get();
    const reviews = reviewsByNumber(tx, id);
    const review = reviews.get(a.n);
    const data = {
      title: cut(a.title, limit),
      kind: reportKind(a) ?? a.kind,
      ...(a.forUser && { forUser: a.forUser }),
      ...(review && {
        review: {
          state: review.state,
          version: artifactId(review.n, review.version),
          entry: entryId(review.stateEntry),
          request: review.requestEntry === null ? null : entryId(review.requestEntry),
        },
      }),
      ...(unseen(a, versions.at(-1)!.version, review) ? { opened: NOT_OPENED } : wasOpened(a) && { opened: OPENED }),
      worker: a.worker,
      session: session?.n ?? null,
      turn: a.turn,
      turnEnd: turnEnd ? entryId(turnEnd.seq) : null,
      path: a.path,
      mime: a.mime,
      size: a.size,
      submittedAt: a.createdAt,
      ...(a.bundleSha256 && { files: artifactMembers(tx, id, a).map((file) => file.path) }),
      versions: versions.length,
      latest: artifactId(a.n, versions.at(-1)!.version),
    };

    const body = a.page
      ? [
          {
            name: 'page',
            text: pageLines(
              pageRecord(a.page, followsOf(a, approvedVersions(tx, id, [a]))),
              a.pageChecks?.unmatched ?? [],
            ).join('\n'),
          },
        ]
      : [];
    const resolved = artifactId(a.n, a.version);
    return { text: composeRouterRecord({ id: resolved, fields: recordFields(data), body }), ids: [resolved] };
  }
  let note: string | undefined;
  let body: { name: string; text: string }[] = [];
  if (/^T[1-9]\d*$/.test(key)) {
    const [row] = boardTasks(tx, id, Number(key.slice(1)));
    if (row) {
      const { checkMute, ...t } = withCheckMute(row, ctx.host.now().toISOString());
      const blockers = taskBlockers(tx, id).get(key);
      const approval = staleTaskApprovals(tx, id, { task: t.n }).get(t.n);
      if (approval !== undefined) note = taskApprovalWarning(t.n, approval);
      const history = taskNotes(tx, id, t.n, allNotes ? -1 : 10);
      const worktrees = visibleWorktrees(tx, coordinatorRow(tx, id)!, true).filter(
        (w) => w.coordinatorId === id && w.task === t.n,
      );
      body = [
        ...taskNotesText(history, (history.at(-1)?.n ?? 1) - 1),
        ...worktreesOfText(worktreeLines(tx, id, worktrees)),
      ];
      data = {
        ...t,
        ...(blockers && { ready: false, heldUpBy: blockers }),
        title: cut(t.title, limit),
        content: cut(t.content, limit),
        droppedReason: t.droppedReason && cut(t.droppedReason, limit),
        parent: t.parent && 'T' + t.parent,
        dependsOn: t.dependsOn.map((n) => 'T' + n),
        createdEntry: entryId(t.createdEntry),
        approvalEntry: t.approvalEntry && entryId(t.approvalEntry),
        ...(checkMute && { checkMute }),
      };
    }
  } else if (/^Q[1-9]\d*$/.test(key)) {
    const q = questionRow(tx, id, Number(key.slice(1)));
    if (asOf !== undefined) {
      if (!q || q.askedEntry > asOf) return undefined;
      const { question, impact, options, recommend, forWorker, askedEntry, links } = q;
      return {
        text: composeRouterRecord({
          id: key,
          fields: recordFields({ question, impact, options, recommend, forWorker, askedEntry, links }),
          body,
        }),
        ids: [key],
      };
    }
    if (q) {
      // In words and not as it is stored; once the user answered, what the deputy made of it is over.
      const { deputy, feedback: _private, ...told } = q;
      data = {
        ...told,
        ...(deputy && !deputy.look && (q.status === 'open' || tookIt(q)) && { deputy: deputyNote(deputy) }),
      };
    }
    // The group note lives on the answer entry, including when every question was skipped.
    if (q && (q.status === 'answered' || q.status === 'skipped')) {
      const answer = tx
        .select({ content: crdEntries.content })
        .from(crdEntries)
        .where(
          and(
            eq(crdEntries.coordinatorId, id),
            gt(crdEntries.seq, q.askedEntry),
            eq(crdEntries.kind, 'user.answer'),
            visibleToRouter(),
            sql`${key} IN (SELECT value FROM json_each(${crdEntries.links}))`,
          ),
        )
        // One the deputy took can be answered after the rest of its group.
        .orderBy(desc(crdEntries.seq))
        .limit(1)
        .get();
      if (typeof answer?.content.note === 'string') data = { ...data, groupNote: answer.content.note };
    }
    const decisions = decisionsByQuestion(tx, id).get(key);
    if (q && decisions) data = { ...data, decisions };
  } else if (REMINDER_ID.test(key)) {
    const reminder = reminderRow(tx, id, Number(key.slice(1)));
    if (reminder) {
      const { status, dueAt, createdAt, settledAt, text } = reminder;
      data = { status, dueAt, createdAt, settledAt };
      body = [{ name: 'text', text: cut(text, limit) }];
    }
  } else if (/^F[1-9]\d*$/.test(key)) {
    const row = flagRow(tx, id, Number(key.slice(1)));
    if (row) {
      const { checkMute, reported, shelved, ...f } = flagForAgent(tx, row, ctx.host.now().toISOString());
      data = {
        ...f,
        links: f.links.map((ref) => displayArtifact(ref)),
        title: cut(f.title, limit),
        impact: cut(f.impact, limit),
        state: f.state && cut(f.state, limit),
        createdEntry: entryId(f.createdEntry),
        ...(checkMute && { checkMute }),
        ...(shelved && { shelved: { ...shelved, entry: entryId(shelved.entry) } }),
        ...(reported && { reported: { ...reported, entry: entryId(reported.entry) } }),
      };
    }
  } else {
    const found = readWorker(ctx, tx, id, key);
    const w = found && !isProgramWorker(found) ? found : null;
    const processGroup = w && processOf(ctx, w);
    if (w) {
      body = worktreesOfText(worktreeLines(tx, id, worktreesOfWorker(tx, coordinatorRow(tx, id)!, key, true)));
      data = {
        name: w.name,
        role: w.role,
        cwd: w.cwd,
        agent: w.agent,
        model: w.model,
        effort: w.effort,
        canWriteTasks: w.canWriteTasks,
        createdAt: w.createdAt,
        archivedAt: w.archivedAt,
        status: w.status,
        state: stateForReader(w.state, limit),
        ...(w.longTurnSince ? { longTurnSince: w.longTurnSince } : {}),
        ...(w.waitingSince
          ? { activity: waitingText(w.waitingSince) }
          : w.stalled
            ? { stalled: stalledText(w.stalled) }
            : {}),
        ...backgroundFields(w.background),
        ...(processGroup ? { Process: processText(processGroup) } : {}),
        // Only one the user talks with directly says so (coordinator-interactions.md「在会话里直接谈」).
        ...(w.takeover ? { takeover: DIRECT_TALK_TEXT } : {}),
      };
    }
  }
  if (!data) return undefined;
  return { text: composeRouterRecord({ id: key, fields: recordFields(data), body, note }), ids: [key] };
}

function recordFields(data: object) {
  return Object.entries(data)
    .filter(([name]) => name !== 'coordinatorId' && name !== 'n')
    .map(([name, v]) => ({ name, value: typeof v === 'string' ? v : JSON.stringify(v) }));
}
