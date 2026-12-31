import { threadEntry, type ThreadEntry, threadKey, type ThreadOf } from './thread.ts';
// The Router's tools as it sees them (kb/plans/coordinator/coordinator-loop.md「这一期的工具」): each tool's
// description and its parameters', what a call returns, and why one is turned away. Plain data in,
// text out: the coordinator package reads the values and has cut the long ones already.

export interface RouterToolText {
  description: string;
  params: Record<string, string>;
}

export const ROUTER_TOOL_TEXT = {
  write_status: {
    description:
      "Write the Coordinator's Status: what the work is for (goal), where it is now (summary) and what comes next (next). The first time, give all three and a title, a few words that name the work. After that, give only the parts that change, and no title. Write summary and next as Markdown lists, one matter per item.",
    params: {
      goal: 'What the work is for, in a sentence or two.',
      summary: 'Where the work is now.',
      next: 'What comes next.',
      title: 'A few words that name the work. Only with the first Status.',
    },
  },
  record_decision: {
    description:
      'Record a user choice that later work must follow, made in chat, in a direct conversation or in a group note that goes beyond the Questions asked. Link the user’s message or the answer entry with the note, and any Question whose answer it changes. Do not record Question answers: a Question keeps its answer. Exception: an answer that changes or ends an existing Decision, linked with that Decision. Exclude proposals and work assignments.',
    params: {
      chose: 'What was chosen.',
      why: 'Why it was chosen.',
      links:
        'Related IDs. Use E: for a visible entry, D for a Decision, Q for a Question and A for an Artifact, each followed by a positive integer without leading zeros. Artifact IDs require a version, e.g. A5-1 or A5-2.',
    },
  },
  read_status: {
    description:
      'Read the Status: its three parts, the recent Decisions with all of what was chosen, and the recent entries of the Thread, one line each.',
    params: {},
  },
  list: {
    description: 'List the Decisions, or the entries of the Thread, one line each: the id and the first sentence.',
    params: {
      what: 'decisions or entries.',
      before:
        'Entries only. List entries before this ID, which is E: followed by a positive integer without leading zeros. Default: the latest.',
      limit: 'Entries only: how many, at most 100. Default 20.',
      around:
        'Entries only. List this entry (E: followed by its number) with those before and after it, limit in all. Not with before.',
      coordinator: 'Entries only. Another Coordinator of this project, by its ID.',
    },
  },
  search: {
    description:
      'Find something said or done earlier: the latest Thread entries with the given words, one line each with the time, who, and the words around the match. Narrow with from, since and until. Use context to see what came before and after each match, or list entries with around for a single entry. Use read for the full text of an entry.',
    params: {
      query:
        'One to eight words, separated by spaces. An entry matches when it has all of them, as written; only the case of ASCII letters is ignored.',
      from: 'user, router or the name of a Worker: only what they said or did.',
      since: 'Local date or time, such as 2026-12-18 or 2026-12-18T14:00.',
      until: 'Same form as since. A date includes that whole day.',
      context: 'How many entries to show before and after each match, at most 5. Default 0.',
      project:
        'Search every Coordinator of this project, ended ones included: how many matches each has and its latest three. Not with coordinator, before or context.',
      coordinator: 'Search another Coordinator of this project, by its ID. Default: this one.',
      before: 'Only matches before this entry: E: followed by its number.',
      limit: 'How many matches, at most 30. Default 10. The latest are shown.',
    },
  },
  read: {
    description:
      'Read one entry or Decision: all its fields and the ids of what it links to. A long content is cut in the middle.',
    params: {
      id: 'Use E: for an entry and D for a Decision, each followed by a positive integer without leading zeros.',
    },
  },
  set_reminder: {
    description: 'Set a reminder with a short note. The reminder wakes you at its due time.',
    params: {
      after_minutes: 'Minutes from now, from 1 to 10080 (7 days). Fractions are allowed.',
      text: 'What to check or do when the reminder is due. Use 1 to 500 characters with at least one non-whitespace character.',
    },
  },
  cancel_reminder: {
    description: 'Cancel a pending reminder.',
    params: {
      id: 'Reminder ID, such as R3.',
    },
  },
  mute_check: {
    description:
      'Keep the system from checking a Task or Flag for some time, when it is right that nobody works on it or updates it until then. The mute ends early when the Task changes status or a Worker of its starts a turn, or when the Flag is updated or closed. A second call replaces the first.',
    params: {
      id: 'Task or Flag ID, such as T12 or F3.',
      minutes: 'Minutes from now until you should look at it again. An hour or two is usual for a Task, a day or two for a Flag; take longer only when it cannot move sooner. 0 ends the mute. A time longer than allowed is cut, and the result says until when.',
      reason: 'Why it is right to wait, in the user’s language, shown to them. At most 300 characters.',
    },
  },
} as const satisfies Record<string, RouterToolText>;

export type RouterToolName = keyof typeof ROUTER_TOOL_TEXT;

export const LIST_ERRORS = {
  only: 'Use around and coordinator only to list entries',
  both: 'Use either before or around',
};
export const SEARCH_ERRORS = {
  query: 'Supply one to eight words',
  time: 'Supply a local date such as 2026-12-18 or a local time such as 2026-12-18T14:00',
  project: 'Use project without coordinator, before and context',
};

export const reminderTextError =
  'Supply reminder text with 1 to 500 characters and at least one non-whitespace character';

export function reminderSetText(id: string, dueAt: string): string {
  return `Reminder ${id} set for ${dueAt}.`;
}

export function reminderCancelledText(id: string): string {
  return `Reminder ${id} cancelled.`;
}

export const muteReasonError = 'Supply a reason with 1 to 300 characters and at least one non-whitespace character';

/** until null: the mute is taken back. cut: the time asked for was longer than allowed. */
export function muteCheckReceipt({ id, until, cut }: { id: string; until: string | null; cut: boolean }): string {
  if (until === null) return `${id} is checked again, counting from now.`;
  return `The check of ${id} is muted until ${until}${cut ? ', the longest allowed' : ''}.`;
}

/** What write_status returns: the parts it wrote; the user's title, when it kept that one. */
export function composeStatusWritten(input: { parts: string[]; userTitle: string | null }): string {
  const written = `Status written: ${input.parts.join(', ')}.`;
  if (input.userTitle === null) return written;
  return `${written} The title was not used: the user named this Coordinator "${input.userTitle}".`;
}

export function composeDecisionRecorded(id: string): string {
  return `Recorded ${id}.`;
}

/** Why a call was turned away, said to the Router. */
export type RouterToolRejection =
  | { kind: 'no_coordinator'; coordinatorId: string }
  | { kind: 'coordinator_ended' }
  | { kind: 'session_replaced'; sessionId: string }
  | { kind: 'no_tool'; name: string }
  | { kind: 'bad_arguments'; issues: string[] }
  | { kind: 'status_first'; missing: string[] }
  | { kind: 'status_nothing' }
  | { kind: 'status_title' }
  | { kind: 'not_found'; ids: string[] }
  | { kind: 'coordinator_record'; id: string }
  | { kind: 'decision_answer'; ids: string[] }
  | { kind: 'reminder_missing' | 'reminder_fired' | 'reminder_cancelled'; id: string }
  | { kind: 'check_over'; id: string }
  | { kind: 'interrupted' }
  | { kind: 'failed'; message: string };

export function composeToolRejection(rejection: RouterToolRejection): string {
  switch (rejection.kind) {
    case 'no_coordinator':
      return `There is no Coordinator ${rejection.coordinatorId}. Stop using this Coordinator address.`;
    case 'coordinator_ended':
      return 'This Coordinator has ended. Stop making calls here.';
    case 'session_replaced':
      return `Session ${rejection.sessionId} is no longer the Router's: it was replaced. Stop making calls from this session.`;
    case 'no_tool':
      return `Tool ${rejection.name} is unavailable to this caller. Use a tool offered to this session.`;
    case 'bad_arguments':
      return `Correct the following arguments before calling again: ${rejection.issues.join('; ')}.`;
    case 'status_first':
      return `This is the first Status: give goal, summary, next and title. Missing: ${rejection.missing.join(', ')}.`;
    case 'status_nothing':
      return 'Give at least one of goal, summary and next.';
    case 'status_title':
      return 'Omit title and supply the Status parts that changed.';
    case 'not_found':
      return `Unavailable to this call: ${rejection.ids.join(', ')}. Use IDs from records visible to you.`;
    case 'coordinator_record':
      return `You can list the Coordinators of this project but not read their records. To know more about ${rejection.id}, ask the Router.`;
    case 'decision_answer':
      return `Not recorded: a Question keeps its answer (${rejection.ids.join(', ')}). Record an answer only when it changes or ends an existing Decision, and link that Decision. To record a choice the user made in chat or in a group note, link that message or answer entry. The Questions can stay in links.`;
    case 'reminder_missing':
      return `No reminder ${rejection.id} exists here. Use list reminders to find pending IDs.`;
    case 'reminder_fired':
      return `Reminder ${rejection.id} has already fired.`;
    case 'reminder_cancelled':
      return `Reminder ${rejection.id} was already cancelled.`;
    case 'check_over':
      return `${rejection.id} is finished and not checked any more. Nothing was muted.`;
    case 'interrupted':
      return 'The user stopped this turn. Do nothing more and end it now.';
    case 'failed':
      return `The tool failed: ${rejection.message}. Report the failure before relying on this action.`;
  }
}

/** One line of a list: a Decision and what was chosen, its first sentence. */
export interface RouterDecisionLine {
  id: string;
  text: string;
}

export function routerDecisionLine(line: RouterDecisionLine): string {
  return `${line.id} ${line.text}`;
}

export type RouterListInput =
  | { what: 'decisions'; lines: RouterDecisionLine[] }
  | { what: 'entries'; of: ThreadOf; lines: ThreadEntry[]; earlier: string | null; later?: string | null };

/**
 * What list returns. entries: oldest first; earlier is the id to list before for more, later (those around an
 * entry) the one to list around for what comes after.
 */
export function composeRouterList(input: RouterListInput): string {
  if (input.what === 'decisions')
    return input.lines.length ? input.lines.map(routerDecisionLine).join('\n') : 'No Decisions yet.';
  if (!input.lines.length) return 'No entries.';
  const { of, earlier, later } = input;
  const lines = [threadKey(of), ...input.lines.map(threadEntry)];
  const there = of.coordinator ? `, coordinator "${of.coordinator.id}"` : '';
  if (earlier !== null) lines.push(`More before these: list with before "${earlier}"${there}.`);
  if (later) lines.push(`More after these: list with around "${later}"${there}.`);
  return lines.join('\n');
}

/** What read returns: the id, each field on a line of its own, then the content (cut already when long). */
export interface RouterRecordInput {
  id: string;
  fields: { name: string; value: string }[];
  /** The content: the entry's, or a Decision's reasons. */
  body: { name: string; text: string }[];
  note?: string;
}

export function composeRouterRecord(input: RouterRecordInput): string {
  const fields = input.fields.map((field) => `${field.name}: ${field.value}`);
  const body = input.body.map((part) => `${part.name}:\n${part.text}`);
  return [[input.id, ...fields].join('\n'), ...body, ...(input.note ? [input.note] : [])].join('\n\n');
}

/** Where a long content was cut: how many characters were left out. */
export function omittedNote(count: number): string {
  return `[… ${count} chars omitted …]`;
}
