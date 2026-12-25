import { NONE, heading } from '../render.ts';
import { THREAD_INDENT, threadKey, type ThreadOf } from './thread.ts';
import { type FoldLimits, foldText } from '../fold.ts';
import { routerDecisionLine, omittedNote } from './tools.ts';

// The brief: the first input of a new session of the Router or a Worker, rebuilt from the Coordinator's
// data (kb/plans/coordinator/clocks-and-recovery.md「简报」). The coordinator package reads the values,
// cuts the long ones and decides which pieces are whole, one line or left out to keep within its budget;
// here are the words and how the pieces are put together. Only historical Router entries can fold the user’s words.

/** A part of the brief: a title, its heading and how to read it (none: the items only), then its items. */
export interface BriefSection {
  title: string | null;
  items: string[];
}

export interface BriefInput {
  /** Paragraphs before the sections, never shortened. */
  head: string[];
  sections: BriefSection[];
}

/**
 * The head's paragraphs, then each section, a blank line between them. A section's items are joined by a
 * line break; a section without items says None. The coordinator package measures a brief by these rules.
 */
export function composeBrief(input: BriefInput): string {
  return [
    ...input.head,
    ...input.sections.map((section) => {
      const items = section.items.length ? section.items.join('\n') : NONE;
      return section.title === null ? items : `${section.title}\n${items}`;
    }),
  ].join('\n\n');
}

/** The tag of the brief's whole pieces: brief-<suffix>, or with a number after it when a body has that tag. */
export function briefTag(suffix: string, bodies: readonly string[]): string {
  const used = new Set<string>();
  for (const body of bodies) for (const [, name] of body.matchAll(/<\/?(brief-[a-z0-9]+)/g)) used.add(name!);
  const preferred = `brief-${suffix}`;
  let tag = preferred;
  for (let n = 1; used.has(tag); n++) tag = preferred + n.toString(36);
  return tag;
}

export interface BriefBlockHeader {
  /** E:129 */
  id: string;
  kind?: string;
  from?: string;
  /** Who it was for, when not the reader. */
  to?: string | null;
  /** When it happened, formatted. */
  at?: string;
  expects?: string | null;
  /** It was not delivered. */
  undelivered?: boolean;
}

/** One piece whole (an entry, a message, a reply, a record), between the brief's tags; the text as given. */
export function briefBlock(tag: string, header: BriefBlockHeader, text: string): string {
  const attrs = [
    `id="${header.id}"`,
    ...(header.kind ? [`kind="${header.kind}"`] : []),
    ...(header.from ? [`from="${header.from}"`] : []),
    ...(header.to ? [`to="${header.to}"`] : []),
    ...(header.at ? [`at="${header.at}"`] : []),
    ...(header.expects ? [`expects="${header.expects}"`] : []),
    ...(header.undelivered ? ['delivered="no"'] : []),
  ];
  return `<${tag} ${attrs.join(' ')}>\n${text}\n</${tag}>`;
}

/** One message in a Worker's brief. */
export function briefLine(line: { id: string; from: string; text: string; undelivered?: boolean }): string {
  return `${line.id} from ${line.from}${undelivered(line)}: ${line.text}`;
}

const undelivered = (line: { undelivered?: boolean }) => (line.undelivered ? ' (not delivered)' : '');

/** Built-in tool calls of the Router one after another: one line, the tools by how many times each. */
export function briefBuiltinLine(input: { first: number; last: number; tools: string[] }): string {
  const counts = new Map<string, number>();
  for (const tool of input.tools) counts.set(tool, (counts.get(tool) ?? 0) + 1);
  const tools = [...counts].map(([tool, n]) => (n > 1 ? `${tool} ×${n}` : tool)).join(', ');
  const ids = input.first === input.last ? input.first : `${input.first}–${input.last}`;
  return `${ids} ${tools}`;
}

/** A Decision on one line, as the Status lists it. */
export function briefDecisionLine(line: { id: string; text: string }): string {
  return routerDecisionLine(line);
}

/** A message the Router sent a Worker: its words as written, and the Task it came with (whole in the Tasks). */
export function briefMessage(message: string, task?: string): string {
  return task ? `${message}\n\nWith Task ${task}.` : message;
}

/** A Task left on one line: its status and title, and its latest note. */
export function briefTaskLine(task: { id: string; status: string; title: string; note?: string | null }): string {
  return `${task.id} ${task.status}: ${task.title}${task.note ? ` Latest note: ${task.note}` : ''}`;
}

/** What was left out to keep the brief short, and where to read it when the reader can. */
export function briefOmitted(input: { what: 'entries' | 'messages' | 'replies' | 'decisions'; count: number }): string {
  const one = { entries: 'entry', messages: 'message', replies: 'reply', decisions: 'Decision' }[input.what];
  const many = { entries: 'entries', messages: 'messages', replies: 'replies', decisions: 'Decisions' }[input.what];
  const left = `${input.count} earlier ${input.count === 1 ? one : many} left out.`;
  switch (input.what) {
    case 'entries':
      return `${input.count} ${input.count === 1 ? one : many} omitted. IDs have gaps. Use list to find them.`;
    case 'messages':
      return left;
    case 'replies':
      return `${left} list and read reach them.`;
    case 'decisions':
      return `${left} list and read reach them.`;
  }
}

/** How the Router's brief begins: what it is, then the Status as read_status reads it without the entries. */
export function routerBriefHead(status: string): string[] {
  return [
    "This is a new session of the Router. Your earlier session's context is not here; this brief rebuilds it from the Coordinator's data: the Status, then the Thread before what you are sent now. What is already decided, created or opened stands; do not do it again.",
    status,
  ];
}

/** reader: the deputy gets this Thread too, and is not the Router. */
export function routerBriefHistoryTitle(reader: ThreadOf['reader'] = 'router'): string {
  return (
    heading('The Thread before this, oldest first') +
    '\n' +
    threadKey({ reader }) +
    ' ' +
    THREAD_INDENT +
    ' Use read for text ending in " …" or marked "chars omitted". Calls to set_task_status, read, read_status, list, search and initial_instructions are omitted:'
  );
}

function attachmentRanges(text: string) {
  return Array.from(text.matchAll(/\[(?:Image(?: #\d+)?|File): \/[^\]\r\n]+\]/gu), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

export function briefWords(text: string, limits: FoldLimits) {
  const f = foldText(text, limits, attachmentRanges);
  if (!f) return text;
  return f.head + (f.clipped ? '…' : '') + '\n' + omittedNote(f.omitted) + '\n' + (f.midLine ? '…' : '') + f.tail;
}

/** How a Worker's brief begins: who it is and the other Workers (as its first input did), then what this is. */
export function workerBriefHead(intro: string[]): string[] {
  return [
    ...intro,
    "This is a new session for you. Your earlier session's context is not here; this brief rebuilds it from the Coordinator's data.",
  ];
}

export const WORKER_BRIEF_TITLES = {
  tasks: heading('Your assigned Tasks'),
  messages: (tag: string) =>
    heading('Messages sent to you, oldest first') +
    `\nWhole ones are between <${tag}> tags; older ones are one line each:`,
  reply: (tag: string) => heading('Your last reply') + `\nIt is between <${tag}> tags:`,
  flags: heading('Open Flags'),
  openTasks: heading('Open Tasks'),
  decisions: heading('Decisions'),
  closedTasks: heading('Done and dropped Tasks'),
  replies: (tag: string) =>
    heading('Your replies in earlier sessions, oldest first') +
    `\nRecent ones are whole, between <${tag}> tags; older ones are one line each:`,
} as const;
