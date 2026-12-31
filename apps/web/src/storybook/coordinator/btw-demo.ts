import { btwFirstInput } from '@vibench/prompts';
import type { CoordinatorAttachment, CoordinatorModelChoice, CoordinatorRef, Item } from '../../lib/api/types.ts';
import { isQuestion } from '../../lib/coordinator-btw.ts';
import { askedOf, isAside, isCancelled, type ThreadEntry } from '../../lib/coordinator-thread.ts';
import { isBtw, type WorkerView } from '../../lib/coordinator-view.ts';
import { btwFailed, btwReply, idle, itemsOf, userAsks, userPoints, worker, working } from './build.ts';
import { demoEnd, nextSeq, sentAs, type WorkDemo } from './work-demo.ts';

// Questions asked on the side, as packages/coordinator plays them (commands.ts sayBtw and sayToWorker,
// workers/btw.ts openBtw, workers/events.ts turnRecord, control/btw.ts failBtw): a Worker of its own for each, whose
// answer is one entry for the Router's reference. A story has it answered with `demoBtwAnswer`.

type Said = { files?: CoordinatorAttachment[]; refs?: CoordinatorRef[]; sendId?: string };

const settledBy = (entries: readonly ThreadEntry[]) => new Set(entries.filter(isAside).flatMap(askedOf));

/** The questions put to a Worker that nothing answers yet. */
function unanswered({ work }: WorkDemo, name: string): number[] {
  const settled = settledBy(work.entries);
  return work.entries
    .filter((entry) => isQuestion(entry) && entry.to === name && !settled.has(entry.seq) && !isCancelled(entry))
    .map((entry) => entry.seq);
}

const withFiles = (entry: ThreadEntry, files: CoordinatorAttachment[]) => {
  if (files.length === 0 || entry.kind !== 'user.message') return entry;
  const attachments = files.map(({ fileId }) => fileId);
  return { ...entry, attachments: files, content: { ...entry.content, attachments } };
};

/** `/btw` and the words after it: another Worker opens and gets them. */
export function demoBtw(
  demo: WorkDemo,
  text: string,
  model: CoordinatorModelChoice,
  { files = [], refs = [], sendId }: Said = {},
): WorkDemo {
  const iso = demo.now.toISOString();
  const taken = (name: string) => demo.work.workers.some((held) => held.name === name);
  let name = 'btw';
  for (let n = 2; taken(name); n++) name = `btw-${n}`;
  const opened = worker(name, working(iso), { role: 'btw', readOnly: true, interruptible: true, ...model });
  opened.sessions = opened.sessions.map((session) => ({ ...session, startedAt: iso }));
  const session = { n: 1, id: `as_${name}` };
  const input = itemsOf(session.id).input(iso, btwFirstInput({ text: text.slice(4).trimStart() }));
  input.origin = 'coordinator_btw';
  const said = withFiles(userPoints(userAsks(nextSeq(demo), iso, name, text, { session }), refs), files);
  return {
    ...demo,
    fresh: [],
    sessions: { ...demo.sessions, [session.id]: [input] },
    work: {
      ...demo.work,
      workers: [...demo.work.workers, opened],
      entries: sentAs([...demo.work.entries, said], sendId),
    },
  };
}

/** Asked further in its session. An archived one goes on where it was, with no record of it. */
export function demoBtwFurther(
  demo: WorkDemo,
  name: string,
  text: string,
  { files = [], sendId }: Said = {},
): WorkDemo {
  const iso = demo.now.toISOString();
  const said = withFiles(
    userAsks(nextSeq(demo), iso, name, text, { session: { n: 1, id: `as_${name}` }, via: 'session' }),
    files,
  );
  const input = tail(demo, name).input(iso, text);
  delete input.origin;
  return play(demo, name, [input], [...sentAs([said], sendId)], (held) => ({
    status: 'active',
    archivedAt: null,
    currentSession: held.sessions.at(-1) ?? null,
    sessions: held.sessions.map((session) => ({ ...session, endedAt: null })),
    interruptible: true,
    state: working(iso),
  }));
}

/** Its turn ends: with an answer, or `outcome` without one. */
export function demoBtwAnswer(
  demo: WorkDemo,
  name: string,
  reply: string,
  end: Pick<NonNullable<Parameters<typeof btwReply>[5]>, 'outcome' | 'error'> = {},
): WorkDemo {
  const iso = demo.now.toISOString();
  const items = tail(demo, name);
  const { outcome = 'completed' } = end;
  const over = [...(reply ? [items.text(iso, reply)] : []), { ...items.end(iso), outcome } as Item];
  const said = btwReply(nextSeq(demo), iso, name, reply, unanswered(demo, name), end);
  return play(demo, name, over, [said], () => ({ interruptible: false, state: idle(iso) }));
}

/** The questions left as the Worker goes, or as the Coordinator ends; none left, nothing is recorded. */
export function demoBtwLeft(demo: WorkDemo, name: string, reason: 'start_failed' | 'dead' | 'ended'): WorkDemo {
  const asked = unanswered(demo, name);
  if (asked.length === 0) return demo;
  return play(demo, name, [], [btwFailed(nextSeq(demo), demo.now.toISOString(), name, asked, reason)], () => ({}));
}

/** The program archives it, ten minutes after it answered: nothing in the Thread says so. */
export function demoBtwArchived(demo: WorkDemo, name: string): WorkDemo {
  const iso = demo.now.toISOString();
  return play(demo, name, [], [], (held) => ({
    status: 'archived',
    archivedAt: iso,
    state: null,
    interruptible: false,
    currentSession: null,
    sessions: held.sessions.map((session) => ({ ...session, endedAt: iso })),
  }));
}

/** End: what they were still to answer is left, and they are gone with it (commands.ts end). */
export const demoEndWithBtw = (demo: WorkDemo): WorkDemo =>
  demoEnd(
    demo.work.workers
      .filter((held) => isBtw(held) && held.status === 'active')
      .reduce((held, { name }) => demoBtwArchived(demoBtwLeft(held, name, 'ended'), name), demo),
  );

function tail(demo: WorkDemo, name: string) {
  const held = demo.sessions[`as_${name}`] ?? [];
  const ended = held.filter((item) => item.kind === 'turn_end').length;
  return itemsOf(`as_${name}`, Math.max(0, ...held.map((item) => item.id)), ended);
}

function play(
  demo: WorkDemo,
  name: string,
  items: Item[],
  entries: ThreadEntry[],
  change: (held: WorkerView) => Partial<WorkerView>,
): WorkDemo {
  const { work } = demo;
  const id = `as_${name}`;
  return {
    ...demo,
    fresh: [],
    sessions: items.length ? { ...demo.sessions, [id]: [...(demo.sessions[id] ?? []), ...items] } : demo.sessions,
    work: {
      ...work,
      entries: [...work.entries, ...entries],
      workers: work.workers.map((held) => (held.name === name ? { ...held, ...change(held) } : held)),
    },
  };
}
