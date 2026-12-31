import type {
  CoordinatorAcceptancePage,
  CoordinatorArtifact,
  CoordinatorEntryVNext,
  CoordinatorMessageReview,
  CoordinatorRef,
} from '../../lib/api/types.ts';
import { artifactId } from '../../lib/coordinator-artifacts.ts';
import { pageFields, pageRecord } from './acceptance-pages.ts';
import {
  artifact,
  routerCall,
  routerReply,
  systemEvent,
  userPoints,
  userReviews,
  userSays,
  workerReply,
  workerSubmit,
} from './build.ts';

// A Thread in which Workers submit files and the user says something of them, written one thing after another.
// Times count back from now, in minutes. The scenes of the files to review and of the acceptance pages use it.

export const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const MARKDOWN = 'text/markdown';

export interface Submission<TaskKey extends string = string> {
  worker: string;
  task: TaskKey | null;
  /** What it was made for, when not for a Task. */
  asked?: string;
  title: string;
  name: string;
  text: string;
  forUser?: string;
  /** What the Worker said it is; a page says it itself. */
  kind?: CoordinatorArtifact['kind'];
  mime?: string;
  files?: CoordinatorArtifact['files'];
  /** An acceptance page: `text`, `mime` and `forUser` are read from it. */
  page?: CoordinatorAcceptancePage;
  /** The user has not opened it. */
  unopened?: boolean;
}

export function submitting<TaskKey extends string>(tasks: Record<TaskKey, string>) {
  const entries: CoordinatorEntryVNext[] = [];
  const artifacts: CoordinatorArtifact[] = [];
  const texts: Record<string, string> = {};
  const pages: Record<string, CoordinatorAcceptancePage> = {};
  let batch = 0;
  /** How many turns of each Worker submitted so far: files of one turn are opened together. */
  const turns = new Map<string, number>();
  const add = (make: (seq: number) => CoordinatorEntryVNext) => {
    entries.push(make(entries.length + 1));
    return entries.length;
  };
  const submit = (minutes: number, [n, version, made]: [n: number, version: number, Submission<TaskKey>]) => {
    const { task: of, name, worker: by, title, asked = '', page } = made;
    const id = artifactId({ n, version });
    const entry = add((seq) => workerSubmit(seq, ago(minutes), by, [id]));
    const held = artifact(n, title, {
      version,
      worker: by,
      turn: turns.get(by) ?? 1,
      name,
      path: `/Users/me/code/vibench/kb/search/${name}`,
      mime: page ? 'application/json' : (made.mime ?? MARKDOWN),
      entry,
      size: 1024 * (2 + version),
      forUser: made.forUser ?? null,
      kind: made.kind ?? null,
      ...(page && pageFields(page)),
      about: of ? { task: of, text: tasks[of] } : { task: null, text: asked },
      files: made.files ?? [],
      unopened: made.unopened ?? false,
      createdAt: ago(minutes),
    });
    artifacts.push(held);
    texts[held.fileId] = page ? JSON.stringify(page, null, 2) : made.text;
    if (page) pages[id] = page;
  };
  return {
    entries,
    artifacts,
    texts,
    pages,
    add,
    batch: () => batch,
    says: (minutes: number, text: string, refs: CoordinatorRef[] = [], review: CoordinatorMessageReview[] = []) =>
      add((seq) => userReviews(userPoints(userSays(seq, ago(minutes), text, ++batch), refs), review)),
    /** One turn of a Worker that submitted these, in one more batch. */
    submits: (
      minutes: number,
      words: string,
      each: [n: number, version: number, Submission<TaskKey>][],
      /** Whose turn it was, when it submitted nothing. */
      whose?: Pick<Submission<TaskKey>, 'worker' | 'task'>,
    ) => {
      const { worker: by, task: of } = whose ?? each[0]![2];
      turns.set(by, (turns.get(by) ?? 0) + 1);
      for (const one of each) submit(minutes + 1, one);
      batch += 1;
      const turn = add((seq) => {
        const reply = workerReply(seq, ago(minutes), by, words, { inBatch: batch, ...(of && { task: of }) });
        const submitted = each.map(([n, version, { title, name, page }]) => ({
          id: artifactId({ n, version }),
          title,
          path: name,
          ...(page && { page: pageRecord(page) }),
        }));
        return { ...reply, content: { ...reply.content, artifacts: submitted } } as CoordinatorEntryVNext;
      });
      for (const [n, version] of each) artifacts.find((a) => a.n === n && a.version === version)!.turnEndEntry = turn;
      return turn;
    },
    /** What the system did, in one more batch: the Coordinator goes on from it. */
    tells: (minutes: number, content: Parameters<typeof systemEvent>[2], links: string[] = []) =>
      add((seq) => systemEvent(seq, ago(minutes), content, ++batch, links)),
    asks: (minutes: number, ids: string[], note = '') =>
      add((seq) => routerCall(seq, ago(minutes), batch, 'request_review', { artifacts: ids, note }, ids)),
    withdraws: (minutes: number, ids: string[], reason: string) =>
      add((seq) => routerCall(seq, ago(minutes), batch, 'withdraw_review', { artifacts: ids, reason }, ids)),
    replies: (minutes: number, text: string) => add((seq) => routerReply(seq, ago(minutes), batch, text)),
  };
}
