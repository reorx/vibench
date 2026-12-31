import { followsText, type PageRecord } from './acceptance-page.ts';
import { reportedText, flagAttention, heldBy, type Blocker } from './flags.ts';
import { backgroundText, processText, waitingText, type BackgroundInput, type ProcessInput } from './background.ts';
import { deputyNote, type DeputyStanding } from './deputy.ts';
import { DIRECT_TALK_TEXT } from './direct.ts';
import { NOT_OPENED } from './reviews.ts';
import { NO_WORKTREES, worktreeLine, type WorktreeLine } from './worktree.ts';

export const proposedHeading = 'Proposed Questions';
export const boardGroups = ['tasks', 'workers', 'flags', 'questions', 'artifacts'] as const;

type BoardList =
  | { kind: 'worktrees'; rows: WorktreeLine[] }
  | {
      kind: 'tasks';
      finished?: { shown: number; total: number };
      rows: {
        n: number;
        status: string;
        ready: boolean;
        blockers?: Blocker[];
        title: string;
        workers: string[];
        note?: string | null;
        staleApproval?: number;
      }[];
    }
  | {
      kind: 'questions';
      rows: {
        n: number;
        question: string;
        status: string;
        forWorker: string | null;
        /** What the user chose and wrote, already cut to one line each. */
        answer?: { option?: string; text?: string } | null;
        /** Whether the answers it came with have a group note. */
        note?: boolean;
        /** The Decisions linked with it. */
        decisions?: string[];
        /** What the deputy made of it, told until the user answers. */
        deputy?: DeputyStanding | null;
        answeredBy?: string | null;
        cancelledBy?: string | null;
      }[];
    }
  | {
      kind: 'flags';
      rows: {
        n: number;
        status: string;
        blocking: boolean;
        canActSince: string | null;
        shelved: unknown;
        title: string;
        reported: { checking: boolean } | null;
      }[];
    }
  /** Newest first; total: how many there are, when more than the rows. */
  | {
      kind: 'artifacts';
      rows: {
        id: string;
        version: number;
        kind?: 'plan' | 'result' | 'other' | null;
        follows?: PageRecord['follows'] | null;
        files?: string[];
        title: string;
        worker: string;
        createdAt: string;
        /** Where the file stands with the user (reviewStateText); not there: nothing was asked or said of it. */
        review?: string;
        /** Submitted for the user, who has not opened this version, the latest. */
        unopened?: boolean;
      }[];
      total?: number;
    }
  | {
      kind: 'workers';
      rows: {
        name: string;
        role: string | null;
        tasks: number[];
        cwd: string;
        agent: string;
        model: string | null;
        status: string;
        state: { state: string } | null;
        /** 10b: past a stall line (workers/stall.ts in the coordinator package); null or absent: not stalled. */
        background?: BackgroundInput;
        processGroup?: ProcessInput;
        waitingSince?: string | null;
        longTurnSince?: string | null;
        stalled?: { line: 'silent' | 'turn'; since: string } | null;
        /** The user has taken over this Worker. */
        takenOver?: boolean;
      }[];
    };

export interface ReminderTextInput {
  id: string;
  dueAt: string;
  text: string;
}

export function reminderLine(reminder: ReminderTextInput): string {
  return `${reminder.id} · ${reminder.dueAt} · ${reminder.text}`;
}

export function composeReminderList(reminders: readonly ReminderTextInput[]) {
  return {
    name: 'reminders',
    text: reminders.length ? reminders.map(reminderLine).join('\n') : 'No pending reminders.',
    links: reminders.map((reminder) => reminder.id),
  };
}

const details = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ');
/** A Worker past a stall line (10b), as a list of Workers and the read of one say it. */
export function stalledText(stalled: { line: 'silent' | 'turn'; since: string }): string {
  return stalled.line === 'turn' ? waitingText(stalled.since) : 'stalled: no output since ' + stalled.since;
}
export type WorkerSummary = { name: string; role: string | null; tasks: number[]; cwd: string };
const taskIds = (tasks: number[]) => tasks.map((n) => 'T' + n).join(', ');
export function workerSummary(w: WorkerSummary) {
  return details([w.name, w.role, taskIds(w.tasks), w.cwd]);
}
export function taskNotesText(notes: { author: string | null; text: string; at: string }[], older: number) {
  if (!notes.length) return [];
  const lines = notes.map((n) => (n.author ?? 'Router') + ' · ' + n.at + '\n' + n.text);
  if (older) lines.push(older + ' earlier notes. Use read with notes="all" for the full history.');
  return [{ name: 'Notes', text: lines.join('\n\n') }];
}
export function taskApprovalWarning(task: number, approval: number): string {
  return `T${task} was approved by E:${approval} before a later implementation turn. Create a new Task for this change and have it verified.`;
}
function lines(list: BoardList): [string, string][] {
  switch (list.kind) {
    case 'worktrees':
      return list.rows.map((w) => [w.name, worktreeLine(w)]);
    case 'tasks':
      return list.rows.map((t) => [
        'T' + t.n,
        details([
          t.status,
          t.blockers?.length ? heldBy(t.blockers) : t.ready ? 'ready' : '',
          t.title,
          t.workers.join(', '),
          t.note == null ? undefined : JSON.stringify(t.note),
          t.staleApproval === undefined ? undefined : taskApprovalWarning(t.n, t.staleApproval),
        ]),
      ]);
    case 'questions':
      return list.rows.map((q) => {
        const answer = details([q.answer?.option, q.answer?.text]);
        return [
          'Q' + q.n,
          details([
            q.cancelledBy === 'user' ? 'cancelled by user' : q.status,
            q.forWorker,
            q.question,
            q.deputy && (q.status === 'open' || q.answeredBy === 'deputy') ? deputyNote(q.deputy) : '',
            answer && 'answer: ' + answer,
            q.note ? 'with a note' : '',
            q.decisions?.length ? 'see ' + q.decisions.join(', ') : '',
          ]),
        ];
      });
    case 'flags':
      return list.rows.map((f) => [
        'F' + f.n,
        details([
          f.status,
          f.blocking ? 'blocking' : '',
          f.reported
            ? reportedText(f.reported)
            : f.status !== 'open'
              ? ''
              : f.shelved
                ? flagAttention.shelved
                : f.canActSince
                  ? flagAttention.waiting
                  : flagAttention.later,
          f.title,
        ]),
      ]);
    case 'artifacts':
      return list.rows.map((a) => [
        a.id,
        details([
          a.title,
          a.worker,
          a.createdAt,
          a.version + (a.version === 1 ? ' version' : ' versions'),
          a.kind,
          a.follows && followsText(a.follows),
          a.review,
          a.unopened ? NOT_OPENED : '',
          a.files?.length ? JSON.stringify(a.files) : undefined,
        ]),
      ]);
    case 'workers':
      return list.rows.map((w) => [
        w.name,
        [
          details([
            w.role,
            taskIds(w.tasks),
            w.cwd,
            w.agent,
            w.model,
            w.status,
            w.state?.state,
            w.waitingSince ? waitingText(w.waitingSince) : w.stalled && stalledText(w.stalled),
            w.longTurnSince ? 'turn running since ' + w.longTurnSince : '',
            w.takenOver ? DIRECT_TALK_TEXT : '',
          ]),
          ...backgroundText(w.background),
          ...(w.processGroup ? ['Process: ' + processText(w.processGroup)] : []),
        ].join('\n'),
      ]);
  }
}
export function finishedTasksNote(shown: number, total: number) {
  return `The latest ${shown} of ${total} finished Tasks. list tasks shows all.`;
}

export function composeBoardList(list: BoardList) {
  const rows = lines(list);
  const more =
    list.kind === 'artifacts' && list.total !== undefined && list.total > rows.length
      ? ['The latest ' + rows.length + ' of ' + list.total + ' Artifacts.']
      : [];
  if (list.kind === 'tasks' && list.finished && list.finished.shown < list.finished.total)
    more.push(finishedTasksNote(list.finished.shown, list.finished.total));
  if (list.kind === 'worktrees' && !rows.length) more.push(NO_WORKTREES);
  return {
    text: [...rows.map(([id, line]) => id + ' ' + line), ...more].join('\n'),
    // A worktree has no ID: its name may be a Worker's too.
    links: list.kind === 'worktrees' ? [] : rows.map(([id]) => id),
  };
}
