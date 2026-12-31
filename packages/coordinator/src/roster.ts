import { and, count, desc, eq, ne } from 'drizzle-orm';
import {
  composeBoardList,
  composeRoster,
  composeRouterRecord,
  COORDINATOR_PARTS,
  type RosterLine,
  type UserWaits,
  userWaitsText,
  worktreesOfText,
} from '@vibench/prompts';
import { routerRowNeedsUser } from './attention.ts';
import { taskRows, workerRows } from './board.ts';
import { waitsForUser } from './components/flags.ts';
import { waitingQuestionsOf } from './components/questions.ts';
import { reviewRequests } from './components/reviews.ts';
import { coordinatorName } from './composer/search.ts';
import type { Composed } from './composer/tools.ts';
import { clip, cut } from './composer/truncate.ts';
import { type Ctx, sameProject } from './context.ts';
import { visibleToRouter } from './entries.ts';
import type { Tx } from './host.ts';
import { boardTasks, readWorkers } from './reads.ts';
import { type CoordinatorRow, crdEntries, crdFlags } from './schema.ts';
import { worktreeLines } from './worktrees/lines.ts';
import { worktreeId, worktreesOfWorker } from './worktrees/records.ts';

// The Coordinators of a project as the others see them (kb/plans/2026-12-31-coordinator-messages/index.md,
// 「看得到彼此」): `list` with what coordinators, and `read` of a Coordinator's ID. What the user says to a Worker
// they took over is hidden from both: the last activity counts only entries that are there for the Router, never
// updatedAt, which every entry moves.

/** Of the Tasks in progress, and of the ended Coordinators, a list shows this many. */
const TASKS_MAX = 5;
const ENDED_MAX = 20;
const TASK_TITLE_MAX = 60;

const flat = (text: string, limit?: number) => clip(text.replace(/\s+/gu, ' ').trim(), limit);

/** When somebody last said or did something there: the checks of the clocks come however long nobody has. */
function lastActivity(tx: Tx, row: CoordinatorRow): string {
  const last = tx
    .select({ at: crdEntries.at })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, row.id), ne(crdEntries.kind, 'system.event'), visibleToRouter()))
    .orderBy(desc(crdEntries.seq))
    .limit(1)
    .get();
  return last?.at ?? row.createdAt;
}

function userWaits(tx: Tx, row: CoordinatorRow): UserWaits {
  const flags = tx
    .select({ n: count() })
    .from(crdFlags)
    .where(and(eq(crdFlags.coordinatorId, row.id), waitsForUser()))
    .get()!.n;
  return {
    questions: waitingQuestionsOf(tx, [row.id]).length,
    files: reviewRequests(tx, row.id).reduce((sum, { artifacts }) => sum + artifacts.length, 0),
    flags,
    router: routerRowNeedsUser(row),
  };
}

function rosterLine(tx: Tx, row: CoordinatorRow): RosterLine {
  const doing = row.status === 'open' ? boardTasks(tx, row.id).filter((task) => task.status === 'doing') : [];
  return {
    ...coordinatorName(row),
    goal: row.goal === null ? null : flat(row.goal),
    ended: row.status === 'open' ? null : (row.endedAt ?? row.updatedAt),
    tasks: doing
      .slice(0, TASKS_MAX)
      .map(({ n, title, workers }) => ({ n, title: flat(title, TASK_TITLE_MAX), workers })),
    taskCount: doing.length,
    lastActivity: lastActivity(tx, row),
    waits: userWaits(tx, row),
  };
}

/** The other Coordinators of the project, the latest at work first; then the ended ones when asked for. */
export function listOthers(tx: Tx, own: CoordinatorRow, archived = false) {
  const others = sameProject(tx, own).filter((row) => row.id !== own.id);
  const open = others
    .filter((row) => row.status === 'open')
    .map((row) => rosterLine(tx, row))
    .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity) || a.id.localeCompare(b.id));
  const ended = archived
    ? others
        .filter((row) => row.status !== 'open')
        .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? '') || a.id.localeCompare(b.id))
    : [];
  const lines = [...open, ...ended.slice(0, ENDED_MAX).map((row) => rosterLine(tx, row))];
  return { text: composeRoster(lines, archived ? ended.length : undefined), links: [] };
}

/** One Coordinator: its Status, what is not done, and the Workers at work with their worktrees. */
export function coordinatorRecord(
  ctx: Pick<Ctx, 'host' | 'limits'>,
  tx: Tx,
  row: CoordinatorRow,
  limit: number,
): Composed {
  const { id } = row;
  const open = row.status === 'open';
  const tasks = boardTasks(tx, id).filter((task) => task.status !== 'done' && task.status !== 'dropped');
  const unfinished = new Set(tasks.map((task) => task.n));
  const workers = open
    ? workerRows(tx, id, readWorkers(ctx, tx, id)).filter(
        (worker) => worker.state?.state === 'working' || worker.tasks.some((n) => unfinished.has(n)),
      )
    : [];
  const worktrees = new Map(
    workers.flatMap(({ name }) => worktreesOfWorker(tx, row, name)).map((tree) => [worktreeId(tree), tree]),
  );
  const field = (name: string, value: string | null) => (value === null ? [] : [{ name, value }]);
  const written = (value: string | null) => value && cut(value, limit);
  const part = (name: string, { text }: { text: string }) => (text ? [{ name, text }] : []);
  return {
    text: composeRouterRecord({
      id,
      fields: [
        ...field('title', row.title),
        ...field('status', row.status),
        ...field('endedAt', row.endedAt),
        ...field('goal', written(row.goal)),
        ...field('summary', written(row.summary)),
        ...field('next', written(row.next)),
        ...field('statusUpdatedAt', row.statusUpdatedAt),
        ...field('lastActivity', lastActivity(tx, row)),
        ...field('waitingForUser', open ? userWaitsText(userWaits(tx, row)) : null),
      ],
      body: [
        ...part(COORDINATOR_PARTS.tasks, composeBoardList({ kind: 'tasks', rows: taskRows(tx, id, tasks) })),
        ...part(COORDINATOR_PARTS.workers, composeBoardList({ kind: 'workers', rows: workers })),
        ...worktreesOfText(worktreeLines(tx, id, [...worktrees.values()])),
      ],
    }),
    ids: [],
  };
}
