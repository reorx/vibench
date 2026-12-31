import type {
  CoordinatorArtifact,
  CoordinatorOverviewCard,
  CoordinatorOverviewText,
  CoordinatorReview,
} from './api/types.ts';
import { artifactId, namedArtifact, parseArtifactId } from './coordinator-artifacts.ts';
import { heldTask, reviewOf, reviewedKind, shownState, shelvedFiles, waitingFiles } from './coordinator-reviews.ts';
import type { BlockRecap, ThreadEntry } from './coordinator-thread.ts';

// Overview (kb/plans/2026-12-17-overview-command/index.md「界面」): what the card of a `/overview` draws, from what
// the Server saved when the Router wrote it (the lines, and the Tasks, Questions and Flags as they stood) and
// how they stand now. Only the newest card marks what changed since; an older one reads as written. The
// Router's text is parsed by the Server only: the page never reads the call's `args`.

type Card = CoordinatorOverviewCard;
type Part = CoordinatorOverviewText;

/** How things stand now, as the page holds them. */
export interface OverviewNow {
  tasks: readonly {
    n: number;
    title: string;
    status: string;
    dependsOn: readonly number[];
    workers: readonly string[];
  }[];
  questions: readonly { n: number; status: string }[];
  flags: readonly { n: number; status: string }[];
  /** Where the files the user was asked to review stand, and the files. */
  reviews: readonly CoordinatorReview[];
  artifacts: readonly CoordinatorArtifact[];
}

/** A stretch of the Router's words, or an ID in them with how it stands: `is` now (changed), `was` when written. */
export type OverviewPiece = { kind: 'text'; text: string } | { kind: 'ref'; id: string; is?: string; was?: string };

export interface OverviewSentence {
  /** Says something that changed since: it may no longer hold. */
  stale: boolean;
  pieces: OverviewPiece[];
}

export interface OverviewSaid {
  sentences: OverviewSentence[];
  /** The entries (E:n) it comes from, said at its end as times. */
  sources: number[];
  /** Why the whole of it went grey, in black after it: 「（下面 5 个都做完了）」. */
  why?: string;
}

/** A Task's status, and the one it had when written when it changed since. */
export interface OverviewStatus {
  is: string;
  was?: string;
}

export interface OverviewTaskRow {
  kind: 'task';
  n: number;
  title: string;
  /** The status the icon shows: the one it has now on the newest card. */
  icon: string;
  status: OverviewStatus;
  /** The one assigned last. */
  worker: string | null;
  /** Held up by something in 「等你的事」 that still waits. */
  you: boolean;
  /** Held up by a file the user shelved. */
  shelved: boolean;
  note: OverviewSaid | null;
  /** Prerequisites not through yet when written, that the note does not name. */
  deps: ({ n: number } & OverviewStatus)[];
}

export interface OverviewUnbornRow {
  kind: 'unborn';
  note: OverviewSaid;
}

export interface OverviewLine {
  name: string;
  now: OverviewSaid | null;
  rows: (OverviewTaskRow | OverviewUnbornRow)[];
  done: { n: number; title: string }[];
  dropped: { n: number; title: string }[];
  /** All of it done or dropped when written: one row, where it stood. */
  finished: boolean;
}

export interface OverviewWait {
  said: OverviewSaid;
  /** The Tasks it holds up: 「T14（在做 → 已交）」 when one changed. */
  holds: ({ n: number } & OverviewStatus)[];
  /** What it waited on is no longer waiting: grey, and its Tasks are not marked 「等你」. */
  off: boolean;
}

/** A file the user was asked to review: listed by the program, not in the Router's words. */
export interface OverviewFile {
  /** Its latest version. */
  id: string;
  title: string;
  /** The Task it holds up. */
  task: number | null;
  /** It no longer waits: grey. */
  off: boolean;
  /** What the user did with it since; of one shelved, which version it was once there is a newer one. */
  note: string | null;
}

export interface OverviewView {
  highlight: OverviewSaid | null;
  waiting: OverviewWait[];
  /** In 「等你的事」 too, after the Router's. */
  files: OverviewFile[];
  /** 「你搁置的」. */
  shelved: OverviewFile[];
  /** Every item in 「等你的事」 went grey. */
  settled: boolean;
  lines: OverviewLine[];
  /** The Router's words when no line could be read in them. */
  raw: string | null;
  /** Tasks in no line; every Task with `raw`. */
  unplaced: OverviewLine | null;
  /** Tasks created since, the newest card only. */
  added: OverviewTaskRow[];
  /** 「写好后有 3 个 Task 变了，新增 1 个」; null when nothing did. */
  changes: string | null;
}

const TASK_WORDS: Record<string, string> = {
  todo: '待做',
  doing: '在做',
  submitted: '已交',
  done: '做完了',
  dropped: '不做了',
};
// As QuestionCard and RecordDetail say them.
const QUESTION_WORDS: Record<string, string> = {
  open: '等你回答',
  answered: '已答',
  skipped: '没回答',
  cancelled: '已取消',
};
const FLAG_WORDS: Record<string, string> = { open: '未关闭', closed: '已关闭' };

const taskWord = (status: string) => TASK_WORDS[status] ?? status;
const over = (status: string) => status === 'done' || status === 'dropped';
/** Not through yet, as `ready` reads a prerequisite: neither submitted nor done. */
const unfinished = (status: string) => status === 'todo' || status === 'doing';

// The IDs the Server links in the Router's words (packages/coordinator overview-card.ts).
const ID = /(?<![a-zA-Z0-9_])(?:[TQDF]|A)[1-9]\d*(?:-\d+)?(?![a-zA-Z0-9_])/g;

/** Sentences, each keeping what ends it. */
export function overviewSentences(text: string): string[] {
  return text.split(/(?<=[。；！？])/u).filter((part) => part !== '');
}

const DEALT = { read: '你看过了', lgtm: '你点了 LGTM', comments: '你提了意见', withdrawn: '不用看了' };

/**
 * The files the card lists. The newest one goes by how they stand now, with those that waited when it was written
 * and were dealt with since; an older one by what it saved.
 */
function overviewFiles(card: Card, now: OverviewNow, latest: boolean): Pick<OverviewView, 'files' | 'shelved'> {
  const written = card.reviews ?? [];
  const newer = (n: number, version: number, last: number) =>
    version < last ? `你搁置的是 ${artifactId({ n, version })}，之后有新版` : null;
  if (!latest) {
    const statuses = new Map(card.tasks.map(({ n, status }) => [n, status]));
    const listed = (state: 'waiting' | 'shelved') =>
      written
        .filter((each) => each.state === state)
        .map(({ artifact, title, task, version }): OverviewFile => {
          const key = parseArtifactId(artifact)!;
          return {
            id: artifact,
            title,
            task: task !== null && !over(statuses.get(task) ?? '') ? task : null,
            off: false,
            note: state === 'shelved' ? newer(key.n, version, key.version!) : null,
          };
        });
    return { files: listed('waiting'), shelved: listed('shelved') };
  }
  const { reviews, artifacts, tasks } = now;
  const holds = (artifact: CoordinatorArtifact) => {
    const task = heldTask(artifact, tasks);
    return task === null ? null : Number(task.slice(1));
  };
  const asked = written.filter(({ state }) => state === 'waiting').map(({ artifact }) => parseArtifactId(artifact)!.n);
  const listed = new Set([...asked, ...waitingFiles(reviews, artifacts).map(({ review }) => review.n)]);
  return {
    files: [...listed].flatMap((n): OverviewFile[] => {
      const review = reviewOf({ n }, reviews);
      const artifact = namedArtifact(`A${n}`, artifacts);
      const state = review && artifact ? shownState(review, reviewedKind(review, artifact, artifacts)) : 'withdrawn';
      if (!artifact || state === 'shelved') return [];
      const file = { id: artifactId(artifact), title: artifact.title };
      return [
        state === 'waiting'
          ? { ...file, task: holds(artifact), off: false, note: null }
          : { ...file, task: null, off: true, note: DEALT[state] },
      ];
    }),
    shelved: shelvedFiles(reviews, artifacts).map(({ artifact, review }) => ({
      id: artifactId(artifact),
      title: artifact.title,
      task: holds(artifact),
      off: false,
      note: newer(review.n, review.version, artifact.version),
    })),
  };
}

/**
 * What the card draws. `latest`: the newest card, the only one to mark what changed since it was written.
 */
export function overviewView(card: Card, now: OverviewNow, { latest }: { latest: boolean }): OverviewView {
  const was = new Map(card.tasks.map((task) => [task.n, task]));
  const current = new Map(now.tasks.map((task) => [task.n, task]));
  const title = (n: number) => current.get(n)?.title ?? '';
  /** How Task `n` stands now, when it changed since; on an older card nothing did. */
  const moved = (n: number): string | null => {
    const then = was.get(n)?.status;
    const is = current.get(n)?.status;
    return latest && then !== undefined && is !== undefined && is !== then ? is : null;
  };
  const statusOf = (n: number): OverviewStatus => {
    const then = was.get(n)?.status ?? current.get(n)?.status ?? '';
    const is = moved(n);
    return is === null ? { is: taskWord(then) } : { is: taskWord(is), was: taskWord(then) };
  };
  /** The words for how an ID stands now, when it changed since it was written. */
  const changed = (id: string): string | null => {
    if (!latest) return null;
    if (id.startsWith('T')) {
      const is = moved(Number(id.slice(1)));
      return is === null ? null : taskWord(is);
    }
    const then = card.cited[id];
    const list = id.startsWith('Q') ? now.questions : id.startsWith('F') ? now.flags : null;
    const is = list?.find((each) => each.n === Number(id.slice(1)))?.status;
    if (then === undefined || is === undefined || is === then) return null;
    return (id.startsWith('Q') ? QUESTION_WORDS : FLAG_WORDS)[is] ?? is;
  };

  /**
   * A part, sentence by sentence. `grey`: every sentence (true) or none (false) whatever it names; by default
   * the ones naming something that changed. `deps`: Tasks whose status when written follows their ID.
   */
  const say = (
    part: Part,
    { grey, deps = new Set<number>() }: { grey?: boolean; deps?: ReadonlySet<number> } = {},
  ): OverviewSaid => {
    const known = new Set(part.refs);
    const sentences = overviewSentences(part.text).map((sentence) => {
      const pieces: OverviewPiece[] = [];
      let at = 0;
      for (const match of sentence.matchAll(ID)) {
        const id = match[0];
        if (!known.has(id)) continue;
        if (match.index > at) pieces.push({ kind: 'text', text: sentence.slice(at, match.index) });
        const is = grey === false ? null : changed(id);
        const n = Number(id.slice(1));
        const then = id.startsWith('T') && deps.has(n) ? was.get(n)?.status : undefined;
        pieces.push({
          kind: 'ref',
          id,
          ...(is !== null ? { is } : then !== undefined ? { was: taskWord(then) } : {}),
        });
        at = match.index + id.length;
      }
      if (at < sentence.length) pieces.push({ kind: 'text', text: sentence.slice(at) });
      const stale = grey ?? pieces.some((piece) => piece.kind === 'ref' && piece.is !== undefined);
      return { stale, pieces };
    });
    const sources = part.refs.filter((ref) => /^E:\d+$/.test(ref)).map((ref) => Number(ref.slice(2)));
    return { sentences, sources };
  };

  // 「等你的事」: an item citing a Question or Flag waits as long as they do; one citing neither, as long as the
  // Tasks it leads with stand as they did.
  const waiting = card.waiting.map((item): OverviewWait => {
    const cites = item.refs.filter((ref) => /^[QF]\d+$/.test(ref));
    const off =
      latest &&
      (cites.length > 0 ? cites.some((id) => changed(id) !== null) : item.tasks.some((n) => moved(n) !== null));
    return {
      said: say(item, { grey: off }),
      holds: item.tasks.map((n) => ({ n, ...statusOf(n) })),
      off,
    };
  });
  const { files, shelved } = overviewFiles(card, now, latest);
  const waits = new Set([
    ...waiting.filter((item) => !item.off).flatMap((item) => item.holds.map(({ n }) => n)),
    ...files.map(({ task }) => task),
  ]);
  const putOff = new Set(shelved.map(({ task }) => task));

  const taskRow = (n: number, part: Part | null): OverviewTaskRow => {
    const status = statusOf(n);
    const then = was.get(n);
    const is = moved(n) ?? then?.status ?? '';
    const deps = (current.get(n)?.dependsOn ?? []).filter((dep) => unfinished(was.get(dep)?.status ?? ''));
    const named = (dep: number) => part !== null && new RegExp(`(?<![a-zA-Z0-9_])T${dep}(?![\\d])`).test(part.text);
    return {
      kind: 'task',
      n,
      title: title(n),
      icon: is,
      status,
      worker: then?.workers.at(-1) ?? null,
      you: waits.has(n) && !over(is),
      shelved: putOff.has(n) && !over(is),
      note: part?.text
        ? say(part, { grey: status.was !== undefined ? true : undefined, deps: new Set(deps.filter(named)) })
        : null,
      deps: deps.filter((dep) => !named(dep)).map((dep) => ({ n: dep, ...statusOf(dep) })),
    };
  };

  /** The rows of a line: those not through in the order written, then the work without a Task, then the rest. */
  const lineOf = (name: string, nowPart: Part | null, rows: Card['lines'][number]['rows']): OverviewLine => {
    const open: OverviewTaskRow[] = [];
    const unborn: OverviewUnbornRow[] = [];
    const done: OverviewLine['done'] = [];
    const dropped: OverviewLine['dropped'] = [];
    const left: number[] = [];
    for (const row of rows) {
      if (row.tasks.length === 0) unborn.push({ kind: 'unborn', note: say(row) });
      for (const n of row.tasks) {
        const status = was.get(n)?.status;
        if (status === 'done') done.push({ n, title: title(n) });
        else if (status === 'dropped') dropped.push({ n, title: title(n) });
        else {
          open.push(taskRow(n, row));
          left.push(n);
        }
      }
    }
    const finished = rows.length > 0 && unborn.length === 0 && left.length === 0;
    // All that was left of it is through now: what it said of itself has likely turned around.
    const through = latest && left.length > 0 && left.every((n) => over(moved(n) ?? ''));
    let said = nowPart ? say(nowPart) : null;
    if (said && through) {
      said = say(nowPart!, { grey: true });
      said.why =
        left.length === 1
          ? `（T${left[0]} ${taskWord(moved(left[0]!)!)}）`
          : left.every((n) => moved(n) === 'done')
            ? `（下面 ${left.length} 个都做完了）`
            : `（下面 ${left.length} 个都做完或不做了）`;
    }
    return { name, now: said, rows: [...open, ...unborn], done, dropped, finished };
  };

  const listed = (n: readonly number[]) =>
    n.length > 0 ? lineOf('', null, [{ text: '', refs: [], tasks: [...n] }]) : null;
  const raw = card.raw ?? null;
  const added = latest
    ? now.tasks
        .filter((task) => !was.has(task.n))
        .map(
          (task): OverviewTaskRow => ({
            kind: 'task',
            n: task.n,
            title: task.title,
            icon: task.status,
            status: { is: taskWord(task.status) },
            worker: task.workers.at(-1) ?? null,
            you: waits.has(task.n),
            shelved: putOff.has(task.n),
            note: null,
            deps: task.dependsOn
              .filter((dep) => unfinished(current.get(dep)?.status ?? ''))
              .map((dep) => ({ n: dep, is: taskWord(current.get(dep)!.status) })),
          }),
        )
    : [];
  const count = latest ? card.tasks.filter(({ n }) => moved(n) !== null).length : 0;
  const changes =
    count > 0 && added.length > 0
      ? `写好后有 ${count} 个 Task 变了，新增 ${added.length} 个`
      : count > 0
        ? `写好后有 ${count} 个 Task 变了`
        : added.length > 0
          ? `写好后新增 ${added.length} 个 Task`
          : null;
  return {
    highlight: card.highlight ? say(card.highlight) : null,
    waiting,
    files,
    shelved,
    settled: waiting.length + files.length > 0 && [...waiting, ...files].every((item) => item.off),
    lines: raw === null ? card.lines.map((line) => lineOf(line.name, line.now, line.rows)) : [],
    raw,
    unplaced: raw === null ? listed(card.unplaced) : listed(card.tasks.map(({ n }) => n)),
    added,
    changes,
  };
}

/** What the call saved; null for one that saved none. */
export function writtenOverview(entry: ThreadEntry | null): Card | null {
  if (entry?.kind !== 'router.call' || !('overview' in entry.content)) return null;
  return entry.content.overview ?? null;
}

/** The card was sent back for rows to add: while the turn goes on, it is still being written. */
export function overviewReturned(card: BlockRecap | undefined): boolean {
  return writtenOverview(card?.written ?? null)?.returned === true;
}

/** The words its folded row and its head read: the most worth noticing, as written. */
export function overviewHeadline(card: Card | null): string {
  return card?.highlight?.text ?? '';
}

export const overviewFailed = { title: 'Overview 没写成', detail: 'Coordinator 回复了，但没有写出 Overview' };
export const overviewInterrupted = { title: 'Overview 已打断', detail: '你打断了这一轮，Overview 没有写出来' };
