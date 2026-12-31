import { coordinatorName } from './thread.ts';

// The Coordinators of a project as the others see them (kb/plans/2026-12-31-coordinator-messages/index.md,
// 「看得到彼此」): a line for each in `list`, and what `read` of one says beside its Tasks and Workers.

/** What a Coordinator has waiting for the user. */
export interface UserWaits {
  questions: number;
  files: number;
  flags: number;
  /** Its Router does not go on without the user. */
  router: boolean;
}

export interface RosterLine {
  id: string;
  title: string | null;
  goal: string | null;
  /** When it ended, and with it the rest is over; null: open. */
  ended: string | null;
  /** Those in progress, the first few, and how many there are. */
  tasks: { n: number; title: string; workers: string[] }[];
  taskCount: number;
  lastActivity: string;
  waits: UserWaits;
}

const count = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');

/** null: nothing waits for them. */
export function userWaitsText({ questions, files, flags, router }: UserWaits): string | null {
  const parts = [
    count(questions, 'Question'),
    files ? `${count(files, 'file')} to review` : '',
    count(flags, 'Flag'),
    router ? 'its Router has stopped' : '',
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

function tasksText({ tasks, taskCount }: RosterLine): string {
  if (!tasks.length) return 'no Task in progress';
  const shown = tasks.map(
    ({ n, title, workers }) => `T${n} ${title}${workers.length ? ` (${workers.join(', ')})` : ''}`,
  );
  const more = taskCount - tasks.length;
  return `doing ${shown.join('; ')}${more ? `; and ${more} more` : ''}`;
}

function rosterLine(line: RosterLine): string {
  const waits = userWaitsText(line.waits);
  return [
    coordinatorName(line),
    line.goal ?? 'no goal yet',
    ...(line.ended === null
      ? [tasksText(line), `last activity ${line.lastActivity}`, waits && `waiting for the user: ${waits}`]
      : [`ended ${line.ended}`]),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** ended: how many ended ones there are, when they were asked for. */
export function composeRoster(lines: readonly RosterLine[], ended?: number): string {
  if (!lines.length) return `No other ${ended === undefined ? 'open ' : ''}Coordinator in this project.`;
  const shown = lines.filter((line) => line.ended !== null).length;
  return [
    'The Task IDs here are those of each Coordinator, not yours.',
    ...lines.map(rosterLine),
    ...(ended !== undefined && ended > shown ? [`The latest ${shown} of ${ended} ended Coordinators.`] : []),
  ].join('\n');
}

/** The headings of what `read` of a Coordinator lists. */
export const COORDINATOR_PARTS = { tasks: 'Unfinished Tasks', workers: 'Workers' } as const;
