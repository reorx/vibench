import { visibleBackground } from './stall.ts';
import { artifactId, artifactMembers, latestByPath, followsOf, reportKind } from '../components/artifacts.ts';
import { approvedVersions } from '../components/reviews.ts';
import { entryId } from '../entry-id.ts';
import { pageRecord } from '../files/acceptance-page.ts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { SessionState, SessionsEvent, TurnEndedEvent } from '@vibench/sessions';
import { isBtw, questionsForBtw } from '../components/btw.ts';
import { isDeputy } from '../components/deputy.ts';
import type { Tx } from '../host.ts';
import { crdArtifacts, crdEntries, type WorkerSessionRow } from '../schema.ts';
import { resetFailStreak, type NewEntry } from '../store.ts';
import { countWorkerDeath, countWorkerExit, uncountedExit, workerRow } from './sessions.ts';
import type { Expects } from '../types.ts';
import { matchedSeq, privateSpeech, saidInSession, visibleToRouter } from '../entries.ts';

/** An entry an input of the session stands for: its seq, the input, whether the user said it in the session. */
interface InputEntry {
  from?: string;
  ref: string;
  inputId: string;
  said: boolean;
  private: boolean;
}
/**
 * The entries these inputs of the session stand for, in seq order. Two uses, both in this file
 * (coordinator-interactions.md「Worker 会话的系统记录」): what is written for the Router takes them without
 * the words said in the session (refs); whether something happened at all is judged on all of them.
 */
export function inputEntries(tx: Tx, session: WorkerSessionRow, inputs: string[]): InputEntry[] {
  if (!inputs.length) return [];
  return tx
    .select({
      expects: crdEntries.expects,
      from: crdEntries.from,
      seq: crdEntries.seq,
      inputId: crdEntries.inputId,
      kind: crdEntries.kind,
      content: crdEntries.content,
    })
    .from(crdEntries)
    .where(
      and(
        // Unary + keeps SQLite from walking the whole Coordinator or session in seq order.
        eq(sql`+${crdEntries.coordinatorId}`, session.coordinatorId),
        eq(crdEntries.inputSession, session.sessionId),
        inArray(crdEntries.inputId, inputs),
      ),
    )
    .orderBy(matchedSeq)
    .all()
    .map((e) => ({
      from: e.kind === 'worker.message' ? e.from : undefined,
      ref: entryId(e.seq),
      inputId: e.inputId!,
      said: saidInSession(e),
      private: privateSpeech(e),
    }));
}
/** Public turns may link to session speech sent before takeover. */
const refs = (entries: InputEntry[]) => entries.filter((e) => !e.private).map((e) => e.ref);
function followsHiddenTurn(tx: Tx, session: WorkerSessionRow) {
  return (
    tx
      .select({ expects: crdEntries.expects })
      .from(crdEntries)
      .where(
        and(
          eq(crdEntries.coordinatorId, session.coordinatorId),
          eq(crdEntries.sessionId, session.sessionId),
          eq(crdEntries.kind, 'worker.turn_end'),
        ),
      )
      .orderBy(desc(crdEntries.seq))
      .limit(1)
      .get()?.expects === null
  );
}

function turnRecord(tx: Tx, s: WorkerSessionRow, event: TurnEndedEvent) {
  const { turn, outcome, error, reply, limit, git, contextUsage, backgroundTasks } = event;
  const unattributed = event.unattributed.length > 0;
  const worker = workerRow(tx, s.coordinatorId, s.name)!;
  const candidates = [...event.inputs, ...event.unattributed];
  const listed = inputEntries(tx, s, candidates);
  const onlySpeech = candidates.length
    ? listed.every((e) => e.said) && candidates.every((input) => listed.some((e) => e.inputId === input))
    : followsHiddenTurn(tx, s);
  // The deputy's are never the Router's: what it took comes as question_decided, the rest waits for the user.
  const deputy = isDeputy(worker);
  // A trial has no input entry. Its free-form recap may give away the answer, even after answer_questions.
  if (deputy && candidates.some((input) => !listed.some((e) => e.inputId === input))) return null;
  const btw = isBtw(worker);
  const talked = !!worker.takenOverAt && (outcome === 'completed' || outcome === 'interrupted') && onlySpeech;
  const hidden = btw || deputy || talked;
  // Candidates decide privacy but do not establish a public attribution.
  const inputs = hidden ? listed.map((e) => e.ref) : unattributed ? [] : refs(listed);
  const listedInferred = listed.filter((e) => event.inferred.includes(e.inputId));
  const inferred = hidden ? listedInferred.map((e) => e.ref) : unattributed ? [] : refs(listedInferred);
  const userTalked = !hidden && listed.some((e) => e.private);
  const calls = tx
    .select({ content: crdEntries.content, links: crdEntries.links })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, s.coordinatorId),
        eq(crdEntries.sessionId, s.sessionId),
        eq(crdEntries.turn, turn),
        eq(crdEntries.kind, 'worker.call'),
        visibleToRouter(),
        eq(crdEntries.rejected, false),
      ),
    )
    .orderBy(crdEntries.seq)
    .all();
  const proposed = hidden
    ? []
    : calls
        .filter((c) => c.content.tool === 'propose_questions')
        .flatMap((c) => c.links.filter((ref) => /^Q[1-9]\d*$/.test(ref)));
  const tasks = calls
    .filter((c) => c.content.tool === 'create_task' || c.content.tool === 'drop_task')
    .map((c) => ({ action: c.content.tool, ids: c.links.filter((l) => /^T[1-9]\d*$/.test(l)) }));
  // What it submitted this turn, in the order submitted; refused calls made none (artifacts.md「worker.turn_end 上的 artifacts」).
  const submitted = latestByPath(
    tx
      .select({
        n: crdArtifacts.n,
        version: crdArtifacts.version,
        title: crdArtifacts.title,
        path: crdArtifacts.path,
        forUser: crdArtifacts.forUser,
        page: crdArtifacts.page,
        kind: crdArtifacts.kind,
        bundleSha256: crdArtifacts.bundleSha256,
      })
      .from(crdArtifacts)
      .where(
        and(
          eq(crdArtifacts.coordinatorId, s.coordinatorId),
          eq(crdArtifacts.sessionId, s.sessionId),
          eq(crdArtifacts.turn, turn),
        ),
      )
      .orderBy(crdArtifacts.entry)
      .all(),
  );
  const approved = approvedVersions(tx, s.coordinatorId, submitted);
  const artifacts = submitted.map((a) => ({
    id: artifactId(a.n, a.version),
    title: a.title,
    path: a.path,
    ...(a.forUser && { for_user: a.forUser }),
    ...(reportKind(a) && { kind: reportKind(a) }),
    ...(a.page && { page: pageRecord(a.page, followsOf(a, approved)) }),
    ...(a.bundleSha256 && { files: artifactMembers(tx, s.coordinatorId, a).length }),
  }));
  const answered = btw && !(outcome === 'usage_limit' && !limit?.manual);
  const expects: Expects | null =
    btw && outcome === 'completed'
      ? 'info'
      : hidden
        ? null
        : outcome === 'completed'
          ? 'reply'
          : outcome === 'error' || (outcome === 'usage_limit' && limit?.manual)
            ? 'act'
            : 'info';
  return {
    sessionReply: btw || listed.some((e) => e.said),
    to: deputy || (btw && !expects) ? null : 'router',
    expects,
    links: [...(btw ? [] : inputs), ...tasks.flatMap((t) => t.ids), ...artifacts.map((a) => a.id), ...proposed],
    content: {
      reply,
      outcome,
      error,
      limit,
      git,
      contextUsage,
      backgroundTasks,
      ...visibleBackground(tx, worker, event.backgroundTaskDetails),
      tasks,
      ...(artifacts.length ? { artifacts } : {}),
      ...(proposed.length ? { proposed } : {}),
      role: worker.role,
      cwd: worker.cwd,
      sessionNumber: s.n,
      turn,
      inferred: btw ? [] : inferred,
      unattributed,
      ...(answered
        ? { btw: { asked: inputs.length ? inputs : questionsForBtw(tx, s.coordinatorId, s.name).answered } }
        : {}),
      ...(userTalked ? { userTalked: true } : {}),
      ...(deputy ? { deputy: true } : {}),
    },
  };
}
interface RecordParts {
  /** Default: the Router. */
  to?: string | null;
  expects: Expects | null;
  links: string[];
  content: Record<string, unknown>;
}
// undefined: a kind this record does not know (the request events, which only sessions that ask about their
// requests have); the caller claims it and logs it.
function systemRecord(
  tx: Tx,
  s: WorkerSessionRow,
  event: Exclude<SessionsEvent, TurnEndedEvent>,
): RecordParts | null | undefined {
  // For the Router: never a number of the words said in the session (they are not there for it).
  const links = (inputs: string[]) => refs(inputEntries(tx, s, inputs));
  const record = (expects: Expects | null, fields: Record<string, unknown>, refs: string[] = []): RecordParts => ({
    expects,
    content: { event: event.kind, ...fields },
    links: refs,
  });
  switch (event.kind) {
    case 'started':
    case 'settled':
      return null;
    case 'start_failed':
      return record('act', { error: event.error, sessionUnusable: true }, links(event.failed));
    case 'ended': {
      const { reason, lastEnd, error } = event;
      if (lastEnd.stopRequested || !['failed', 'lost', 'halted'].includes(reason)) return null;
      // Older persisted ended events have no history evidence.
      const history = new Set(lastEnd.inHistory);
      const unconfirmed = links(lastEnd.handed.filter((item) => !history.has(item)));
      if (reason !== 'failed' && !unconfirmed.length) return null;
      const inHistory = reason === 'failed' ? links(lastEnd.handed.filter((item) => history.has(item))) : [];
      const handed = [...inHistory, ...unconfirmed];
      const failed = reason === 'failed' ? links(lastEnd.failed) : [];
      return record(
        'act',
        {
          reason,
          error,
          failed,
          handed,
          inHistory,
          resendHanded: unconfirmed.length > 0,
          returnsOnMessage: reason === 'failed',
        },
        [...failed, ...handed],
      );
    }
    case 'recovered':
      return record('info', { lostTasks: event.lostTasks });
    case 'recovery_failed':
      return record(
        event.repeatedClaudeApiBlock ? null : 'act',
        { reason: event.reason, retryable: event.retryable, error: event.error, returnsOnMessage: event.retryable },
        links(event.inputs),
      );
    case 'waiting':
      return record('info', { wait: event.wait, since: event.since, waitSeq: event.waitSeq }, links(event.inputs));
    case 'resumed': {
      const wait =
        event.waitSeq === undefined
          ? null
          : tx
              .select({ seq: crdEntries.seq })
              .from(crdEntries)
              .where(
                and(
                  eq(crdEntries.coordinatorId, s.coordinatorId),
                  eq(crdEntries.kind, 'system.event'),
                  sql`json_extract(${crdEntries.content}, '$.workerSession') = ${s.sessionId}`,
                  sql`json_extract(${crdEntries.content}, '$.event') = 'waiting'`,
                  sql`json_extract(${crdEntries.content}, '$.waitSeq') = ${event.waitSeq}`,
                ),
              )
              .get();
      return record('info', { wait: event.wait, waitSeq: event.waitSeq }, wait ? [entryId(wait.seq)] : []);
    }
    case 'input_failed':
    case 'input_unknown': {
      // Automatic inputs have no entry. Delivery failures inherit the original message's privacy.
      const entries = inputEntries(tx, s, [event.input]);
      const said = entries.length > 0 && entries.every((e) => e.private);
      return record(
        said ? null : 'act',
        {
          ...(entries.length === 1 && entries[0]?.from ? { from: entries[0].from } : {}),
          automatic: !entries.length,
          error: event.error,
        },
        refs(entries),
      );
    }
    default:
      return undefined;
  }
}
/**
 * D281: count process failures and terminal session failures, and clear on a completed turn. The count as of
 * this failure; null: none. s: the session as it was before this event; facts: the session now.
 */
export function recordWorkerFailure(
  tx: Tx,
  s: WorkerSessionRow,
  event: SessionsEvent,
  facts: SessionState | undefined,
): number | null {
  const { coordinatorId, name } = s;
  // The input path counts from the facts only once every turn's end is here: nothing it counted came before this turn.
  if (event.kind === 'turn_ended' && event.outcome === 'completed') {
    resetFailStreak(tx, coordinatorId, name);
    return null;
  }
  const failStreak = () => workerRow(tx, coordinatorId, name)!.failStreak;
  if (event.kind === 'ended' && event.reason === 'failed' && event.lastEnd.stopRequested === false) {
    const run = event.lastEnd.runSeq;
    const streak = countWorkerExit(tx, s, run, failStreak());
    // The input path may have counted failures of this session that came after this exit (its death, a
    // later run's exit): they are not in the count as of this exit.
    return streak - Number(s.deathCounted) - Number(run !== undefined && s.failedRun > run);
  }
  if (event.kind === 'start_failed' || (event.kind === 'recovery_failed' && !event.retryable)) {
    // A failed exit the facts keep and no event counted (the device lost it with its store) came before.
    const exit = uncountedExit(s, facts);
    const streak = exit === null ? failStreak() : countWorkerExit(tx, s, exit, failStreak());
    return countWorkerDeath(tx, s, streak);
  }
  return null;
}

// Unknown future events are logged by the dispatcher of these records.
export function workerEventEntry(
  tx: Tx,
  s: WorkerSessionRow,
  event: SessionsEvent,
  cappedStreak: number | null,
): (NewEntry & { sessionReply: boolean }) | null | undefined {
  const turn = event.kind === 'turn_ended';
  const parts: (RecordParts & { sessionReply?: boolean }) | null | undefined = turn
    ? turnRecord(tx, s, event)
    : systemRecord(tx, s, event);
  if (!parts) return parts;
  return {
    sessionReply: parts.sessionReply === true,
    kind: turn ? 'worker.turn_end' : 'system.event',
    from: turn ? s.name : 'system',
    to: parts.to === undefined ? 'router' : parts.to,
    at: event.at,
    expects: cappedStreak === null ? parts.expects : 'act',
    links: [...new Set([s.name, ...parts.links])],
    content: {
      ...parts.content,
      workerSession: s.sessionId,
      ...(cappedStreak === null ? {} : { failStreak: cappedStreak, returnsOnMessage: false }),
    },
    sessionId: turn ? s.sessionId : null,
    turn: turn ? event.turn : null,
    source: 'event:' + event.id,
    byBatch: null,
    byAttempt: null,
  };
}
