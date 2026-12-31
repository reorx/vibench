import { isBtw, type WorkerView } from './coordinator-view.ts';

// The candidates of the Router's input (kb/plans/coordinator/web.md P8): an `@` at the very start of the
// words, with the caret in that stretch, lists the active Workers whose names start with what follows it.
// Only the start counts, because only an `@name` there goes straight to a Worker. This only says when to
// offer names: whom the words go to is the Server's to say.

/** Where the stretch at the start ends: the first whitespace, or the end of the words. */
function stretchEnd(text: string): number {
  const found = /\s/u.exec(text);
  return found ? found.index : text.length;
}

/**
 * What the `@` at the start of `text` is followed by up to the first whitespace, while `caret` is in that
 * stretch (right after the `@` up to its end); null otherwise.
 */
export function mentionQuery(text: string, caret: number): string | null {
  if (!text.startsWith('@')) return null;
  const end = stretchEnd(text);
  return caret >= 1 && caret <= end ? text.slice(1, end) : null;
}

/**
 * The stretch at the start replaced by `head` (an `@name`, a command) and a space, not another one when
 * whitespace follows; the caret after it.
 */
export function fillStart(text: string, head: string): { text: string; caret: number } {
  const rest = text.slice(stretchEnd(text));
  if (/^\s/u.test(rest)) return { text: head + rest, caret: head.length + 1 };
  return { text: `${head} ${rest}`, caret: head.length + 1 };
}

/** From a name in the Thread: replace only an actual addressee, leaving the draft itself intact. */
export function mentionWorker(text: string, name: string, workers: readonly Pick<WorkerView, 'name'>[]): string {
  const current = mentionQuery(text, 1);
  if (current && workers.some((worker) => worker.name === current)) return fillStart(text, `@${name}`).text;
  return `@${name} ${text}`;
}

/**
 * The active Workers whose names start with `query`, in the order given. One that answers a side question is asked
 * further in its session: no `@` goes to it.
 */
export function mentionCandidates(
  workers: readonly Pick<WorkerView, 'name' | 'role' | 'status'>[],
  query: string,
): { name: string; role: string | null }[] {
  return workers
    .filter((worker) => worker.status === 'active' && !isBtw(worker) && worker.name.startsWith(query))
    .map(({ name, role }) => ({ name, role }));
}

// A `/` at the very start lists what can be asked by a command, the same way (kb/plans/2026-12-16-recap.html
// 「在输入框里发 /recap」). Whether the words are one is the Server's to say as well. The same list makes the
// buttons under the input on the desktop and the 「命令」 menu on the phone
// (kb/plans/2026-12-17-overview-command/index.md「入口」): a command more is a row more here.

export type CommandKey = 'recap' | 'overview' | 'btw' | 'broadcast_model';

export function emptyBroadcast(text: string) {
  return /^\/broadcast_model\s*$/u.test(text);
}

export interface Command {
  key: CommandKey;
  /** What is typed: `/recap`. */
  command: string;
  /** What a button or a menu row says. */
  label: string;
  icon: string;
  /** The question it answers. */
  about: string;
  menu?: string;
  /** What may follow it, said after `about` in the list of a `/`. */
  more: string;
}

export const COMMANDS: readonly Command[] = [
  {
    key: 'recap',
    command: '/recap',
    label: 'Recap',
    icon: 'recap',
    about: '总结你上次发消息之后的事',
    more: '后面可以写从什么时候开始',
  },
  {
    key: 'overview',
    command: '/overview',
    label: 'Overview',
    icon: 'overview',
    about: '看所有工作现在各到哪了、在等谁',
    more: '后面可以写侧重看什么',
  },
  {
    key: 'btw',
    command: '/btw',
    label: '顺便问',
    icon: 'btw',
    about: '顺便问一句，不打断 Coordinator',
    menu: '另开一个 Worker 回答，不打断 Coordinator',
    more: '后面写要问的问题',
  },
  {
    key: 'broadcast_model',
    command: '/broadcast_model',
    label: '广播模型',
    icon: 'broadcast',
    about: '调整所有开着的 Coordinator 的模型',
    menu: '调整所有开着的 Coordinator 的模型，确认后才广播',
    more: '后面写改动要求，确认后才广播',
  },
];

export interface SlashCommand {
  name: string;
  about: string;
}

/**
 * The commands the stretch at the start can still become, of those `offered`; none once one is typed in full, or
 * past the stretch. `/btw` alone counts in any case, as on the Server.
 */
export function slashCandidates(
  text: string,
  caret: number,
  offered: ReadonlySet<CommandKey> = new Set(COMMANDS.map(({ key }) => key)),
): readonly SlashCommand[] {
  const end = stretchEnd(text);
  if (!text.startsWith('/') || caret < 1 || caret > end) return [];
  const typed = text.slice(0, end);
  return COMMANDS.filter(({ key, command }) => {
    const so = key === 'btw' ? typed.toLowerCase() : typed;
    return offered.has(key) && command !== so && command.startsWith(so);
  }).map(({ command, about, more }) => ({ name: command, about: `${about}。${more}` }));
}

/** A Worker's name as the package allows them (packages/coordinator workers/registry.ts validName). */
function workerName(name: string): boolean {
  return (
    name.length <= 32 &&
    /^[a-z][a-z0-9-]*$/.test(name) &&
    !name.endsWith('-') &&
    !/^[a-z][0-9]+$/.test(name) &&
    !['user', 'router', 'system'].includes(name)
  );
}

/**
 * The name an `@name` at the start of the words gives, there being such a Worker or not: the Server refuses words
 * that point at something and start with one (packages/coordinator control/address.ts mentionedName).
 */
export function mentionedAtStart(text: string): string | null {
  const head = /^@(\S*)/u.exec(text);
  return head && workerName(head[1]!) ? head[1]! : null;
}
