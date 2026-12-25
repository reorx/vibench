export interface ThreadEntry {
  /** The one asked for, among those around it. */
  hit?: boolean;
  seq: number;
  time?: string;
  mark?: string;
  kind: string;
  from: string;
  to?: string | null;
  text: string;
  shortened?: boolean;
  call?: { tool: string; args: string; returned: string[]; rejected: boolean; result?: string; limit?: number };
}

export const THREAD_KEY = 'ROUTER is you. Unnamed tool calls are yours. In tools write entry 12 as E:12.';

/** Whose Thread lines are of, for the one who reads them: its own Coordinator's, or another's of the project. */
export interface ThreadOf {
  reader: 'router' | 'advisor';
  coordinator?: { id: string; title: string | null };
}

export const coordinatorName = ({ id, title }: NonNullable<ThreadOf['coordinator']>) =>
  title === null ? id : `${id} "${title}"`;

/** How to read the lines of a Thread. */
export function threadKey({ reader, coordinator }: ThreadOf): string {
  if (coordinator)
    return `This is Coordinator ${coordinatorName(coordinator)}. ROUTER is its Router; unnamed tool calls are its calls. In tools write entry 12 as E:12 with coordinator "${coordinator.id}".`;
  if (reader === 'router') return THREAD_KEY;
  return 'ROUTER is the Router; unnamed tool calls are its calls. In tools write entry 12 as E:12.';
}

/** A record read from another Coordinator: whose it is, and so whose the IDs in it are. */
export function fromCoordinator(coordinator: NonNullable<ThreadOf['coordinator']>, record: string): string {
  return `From Coordinator ${coordinatorName(coordinator)}. IDs here are its own: read them with coordinator "${coordinator.id}".\n\n${record}`;
}

function callText(call: NonNullable<ThreadEntry['call']>) {
  const extra = call.returned.filter((id) => !call.args.includes(JSON.stringify(id)));
  const result = call.result ?? extra.join(', ');
  const suffix = call.rejected
    ? result && call.result !== undefined
      ? ' rejected: ' + result
      : ' rejected'
    : result
      ? ' → ' + result
      : '';
  const full = call.tool + '(' + call.args + ')' + suffix;
  if (!call.limit) return full;
  const points = Array.from(full);
  if (points.length <= call.limit) return full;
  // Keep new IDs visible even when a long argument is clipped. A list result may itself exceed the limit.
  const ending = ')' + suffix + ' …';
  const room = call.limit - Array.from(ending).length;
  if (room > call.tool.length + 1) return points.slice(0, room).join('') + ending;
  return points.slice(0, Math.max(0, call.limit - 2)).join('') + ' …';
}

function speaker(entry: ThreadEntry) {
  if (entry.kind.startsWith('user.')) return entry.to && entry.to !== 'router' ? 'USER to @' + entry.to : 'USER';
  if (entry.kind === 'worker.message' && entry.to && entry.to !== 'router')
    return '@' + entry.from + ' to @' + entry.to;
  if (entry.kind.startsWith('worker.')) return '@' + entry.from;
  return entry.kind === 'router.turn_end' ? 'ROUTER' : 'SYSTEM';
}

/** Its lines after the first indented, so that what begins at the start of a line is a new item. */
export const indentRest = (text: string) => text.replace(/\r\n|[\r\n\u2028\u2029]/gu, '$&  ');

export function threadEntry(entry: ThreadEntry): string {
  const prefix = (entry.hit ? '> ' : '') + [entry.seq, entry.time, entry.mark].filter(Boolean).join(' ') + ' ';
  if (entry.call) {
    const actor = entry.kind === 'worker.call' ? '@' + entry.from + ' ' : '';
    const body = callText(entry.call);
    if (entry.time && !entry.call.limit) return prefix + actor + indentRest(body);
    const line = body.replace(/[\r\n\u2028\u2029]/gu, ' ');
    return prefix + actor + line + (entry.time && body !== line && !line.endsWith(' …') ? ' …' : '');
  }
  const name = prefix + speaker(entry) + ':';
  if (entry.shortened)
    return (
      name +
      ' ' +
      entry.text
        .replace(/[\r\n\u2028\u2029]/gu, ' ')
        .replace(/…$/u, '')
        .trimEnd() +
      ' …'
    );
  if (!/[\r\n\u2028\u2029]/u.test(entry.text)) return name + ' ' + entry.text;
  return name + '\n  ' + indentRest(entry.text);
}

export const THREAD_INDENT = 'Indented lines belong to the entry above.';

export function threadGuide({ short }: { short: boolean }) {
  return [
    short
      ? 'Text ending in " …" or marked "chars omitted" is shortened. Use --seq without --short for the original.'
      : 'No text is shortened.',
    '',
    'How to read it:',
    '- Each entry starts with its number and local time under a local date. ' + THREAD_INDENT,
    '- USER is the user, ROUTER the Router, @name a Worker, SYSTEM Vibench. USER to @name addressed that Worker directly.',
    '- tool(...) is a Router call, @name tool(...) a Worker call. → gives the stored result, rejected: the reason. Results of read, list, search and read_status are not stored.',
    '- ── batch 12: 30, 31 marks a Router delivery attempt for entries 30 and 31, with retry number, outcome on failure and local time. A new session means the Router was replaced.',
    '- Parentheses after a Worker reply summarize the outcome, session, turn, context, Tasks, git, Artifacts and errors.',
    '- [private] was hidden from the Router during takeover. [cancelled] was withdrawn, [dropped] undelivered, [attachments] or [worker] still waiting.',
    '- T is a Task, Q a Question, D a Decision, F a Flag, A an Artifact, R a reminder. E:12 means entry 12.',
  ].join('\n');
}
