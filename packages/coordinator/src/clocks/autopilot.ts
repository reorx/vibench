import { and, desc, eq, gt, max, sql } from 'drizzle-orm';
import { autopilotNow, DEFAULT_DAY, type DayPart, type Manual } from '../autopilot/day.ts';
import { beginReviews, reviewsPlans, stopReviews } from '../autopilot/files.ts';
import { questions } from '../components/questions.ts';
import { allTasks } from '../components/tasks.ts';
import { lastRouterSession } from '../control/router.ts';
import { settleGroups } from '../tools/deputy-tool.ts';
import { workerCounts } from '../workers/sessions.ts';
import { DEPUTY_LINE, giveUp, judgingQuestions, startJudging, stopJudging } from '../components/deputy.ts';
import { coordinatorRow, type Ctx } from '../context.ts';
import { appendEntry } from '../control/thread.ts';
import { CoordinatorsError, type Tx } from '../host.ts';
import { deputyChoice } from '../preference/runtime.ts';
import { type CoordinatorRow, crdEntries } from '../schema.ts';
import { updateCoordinator } from '../store.ts';
import type { AutopilotSwitchedContent, QuestionDecidedContent } from '../types.ts';
import { archiveDeputy, askDeputy } from '../workers/deputy.ts';

export function autopilotClock(ctx: Ctx, tx: Tx, id: string, now: string) {
  const row = coordinatorRow(tx, id)!;
  switchAutopilot(ctx, tx, row, ctx.day ?? DEFAULT_DAY, row.autopilotManual, now);
}

export function currentAutopilot(ctx: Ctx, row: CoordinatorRow) {
  const state = autopilotNow(ctx.day ?? DEFAULT_DAY, row.autopilotManual, Date.parse(ctx.now()), ctx.host.timeZone());
  return { ...state, level: row.autopilotLevel };
}

/** The only record of a missed automatic activation, also after a restart. */
function alreadyReported(tx: Tx, id: string, until: string) {
  const last = tx
    .select({ content: crdEntries.content })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.kind, 'system.event'),
        sql`json_extract(${crdEntries.content}, '$.event') = 'autopilot_switched'`,
      ),
    )
    .orderBy(desc(crdEntries.seq))
    .limit(1)
    .get();
  return last?.content.reason === 'deputy_unavailable' && last.content.until === until;
}

/** One transaction, whether the user moved the slider, the day changed or the clock crossed several boundaries. */
export function switchAutopilot(
  ctx: Ctx,
  tx: Tx,
  row: CoordinatorRow,
  day: DayPart[],
  manual: Manual | null,
  at: string,
  cause?: 'user' | 'system',
) {
  const { id, autopilotManual: before, autopilotLevel: was } = row;
  const state = autopilotNow(day, manual, Date.parse(at), ctx.host.timeZone());
  const ending = cause === 'system';
  const unavailable = !ending && state.level !== 'off' && state.level !== was && !deputyChoice(ctx, row);
  if (unavailable && cause === 'user')
    throw new CoordinatorsError('not_allowed', 'none of the models of the deputy can be used', 'deputy_unavailable');
  const level = ending || unavailable ? 'off' : state.level;
  const keep = state.by === 'user' && !ending && !unavailable ? manual : null;
  if (keep?.level !== before?.level || keep?.until !== before?.until) {
    updateCoordinator(tx, id, { autopilotManual: keep, updatedAt: at });
    ctx.changed(id);
  }
  // The same level can span a manual override or several days of sleep.
  const run = row.autopilotRun;
  if (!ending && run && at >= run.until) report(ctx, tx, id, run.entry, at);
  const automatic = !ending && state.by === 'schedule' && level !== 'off';
  const continuing = run && at < run.until ? run : null;
  if (automatic && continuing?.until !== state.until) {
    const entry =
      continuing?.entry ??
      tx
        .select({ last: max(crdEntries.seq) })
        .from(crdEntries)
        .where(eq(crdEntries.coordinatorId, id))
        .get()?.last ??
      0;
    updateCoordinator(tx, id, { autopilotRun: { entry, until: state.until } });
  } else if (!automatic && run) updateCoordinator(tx, id, { autopilotRun: null });

  if (level === was && (!unavailable || alreadyReported(tx, id, state.until))) return;
  updateCoordinator(tx, id, { autopilotLevel: level, updatedAt: at });
  const order = ['off', 'low', 'mid', 'high'];
  const rising = order.indexOf(level) > order.indexOf(was);
  const judged = rising ? startJudging(tx, id, at, level) : undefined;
  const files = rising && reviewsPlans(level) ? beginReviews(tx, id, at) : [];
  if (reviewsPlans(was) && !reviewsPlans(level)) stopReviews(tx, id);
  if (level === 'off' && was !== 'off') {
    stopJudging(tx, id, at);
    const trials = judgingQuestions(tx, id);
    if (ending) giveUp(tx, id, trials, at);
    if (ending || !trials.length) archiveDeputy(ctx, tx, id);
  }
  const work =
    judged?.waiting.length ||
    judged?.reuse.length ||
    files.length ||
    (level === 'high' &&
      allTasks(tx, id).some((t) => t.status !== 'done' && t.status !== 'dropped') &&
      !workerCounts(ctx, tx, [id]).get(id)!.working);
  const entry = appendEntry(ctx, tx, id, {
    at,
    kind: 'system.event',
    from: 'system',
    to: 'router',
    expects: work && lastRouterSession(tx, id) ? 'act' : 'info',
    links: [],
    content: {
      event: 'autopilot_switched',
      level,
      by: ending ? 'system' : state.by,
      until: state.until,
      ...(unavailable && { reason: 'deputy_unavailable' as const }),
    } satisfies AutopilotSwitchedContent,
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
  if (judged) {
    settleGroups(ctx, tx, id, level, judged.reuse, judged.known);
    askDeputy(ctx, tx, id, judged.waiting, entry, files);
  }
}

function report(ctx: Ctx, tx: Tx, id: string, after: number, at: string) {
  const events = tx
    .select({ content: crdEntries.content })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, id), gt(crdEntries.seq, after), eq(crdEntries.kind, 'system.event')))
    .orderBy(crdEntries.seq)
    .all();
  const unsure: number[] = [],
    live: number[] = [],
    started: string[] = [],
    taken: number[] = [];
  const links: string[] = [];
  const touches = new Map(questions(tx, id).map((q) => [q.n, q.deputy?.touches]));
  for (const { content } of events) {
    if (content.event === 'file_reviewed') {
      started.push(String(content.id));
      links.push(String(content.id));
    }
    if (content.event !== 'question_decided') continue;
    for (const { n, sure } of (content as unknown as QuestionDecidedContent).decided) {
      links.push('Q' + n);
      if (sure < DEPUTY_LINE) unsure.push(n);
      if (touches.get(n) === 'live') live.push(n);
      else if (sure >= DEPUTY_LINE) taken.push(n);
    }
  }
  if (!links.length) return;
  appendEntry(ctx, tx, id, {
    at,
    kind: 'system.event',
    from: 'system',
    to: 'router',
    expects: 'act',
    links,
    content: { event: 'autopilot_report', unsure, live, started, taken },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
}
