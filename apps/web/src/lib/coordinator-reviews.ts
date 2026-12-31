import type { CoordinatorArtifact, CoordinatorRef, CoordinatorReview } from './api/types.ts';
import { type AnnotationDraft, commentCount, commentsLeft, draftHold, goingNow, isHandled } from './coordinator-annotations.ts';
import {
  artifactId,
  type ArtifactRank,
  namedArtifact,
  newerThan,
  parseArtifactId,
  versionsOf,
} from './coordinator-artifacts.ts';
import type { HomeAttention } from './coordinator-home.ts';
import { asksReview, type ThreadEntry } from './coordinator-thread.ts';
import { clockOn, dayLabel, formatClock } from './format.ts';
import { isBlank } from './forms.ts';
import { REPORT_KINDS } from './report-kinds.ts';
import { askWords } from './review-words.ts';

// Reviewing a Coordinator's files (kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-review.md):
// which files wait for the user, what the user can do with the one shown, and how what they did reads everywhere.
// Where a file stands is the Server's (`reviews`, one per file, whatever its version); a file waits, and is opened,
// as its latest version. In the viewer each file of a request is dealt with by itself, and one press sends it all
// (kb/plans/2026-12-23-review-together/index.md); what is not sent is lib/coordinator-annotations.ts's.

type Artifacts = readonly CoordinatorArtifact[];
type Reviews = readonly CoordinatorReview[];
type State = CoordinatorReview['state'];

/** The kind of the version the verdict was given on. Later versions may have changed kind. */
export function reviewedKind(review: CoordinatorReview | null, file: CoordinatorArtifact, list: Artifacts) {
  if (review?.state !== 'lgtm' || review.version === file.version) return file.kind;
  const original = list.find((item) => item.n === review.n && item.version === review.version);
  return original ? original.kind : file.kind;
}

/** Preserve the original message, but label older approvals of results like a Read. */
export function shownState<S extends State>(review: { state: S }, kind: CoordinatorArtifact['kind']): S | 'read' {
  return review.state === 'lgtm' && kind === 'result' ? 'read' : review.state;
}

/** A file, as its latest version, and where it stands. */
export interface ReviewFile {
  artifact: CoordinatorArtifact;
  review: CoordinatorReview;
}

export function reviewOf({ n }: { n: number }, reviews: Reviews): CoordinatorReview | null {
  return reviews.find((review) => review.n === n) ?? null;
}

/** Somebody asked the user to look at it, and still stands by it: it can be dealt with, again too. */
const isAsked = (review: CoordinatorReview | null): review is CoordinatorReview =>
  review !== null && review.request !== null && review.state !== 'withdrawn';

function filesIn(state: State, reviews: Reviews, list: Artifacts): ReviewFile[] {
  return reviews.flatMap((review) => {
    const artifact = review.state === state ? namedArtifact(`A${review.n}`, list) : undefined;
    return artifact ? [{ artifact, review }] : [];
  });
}

/** Those that wait for the user, the longest first. */
export function waitingFiles(reviews: Reviews, list: Artifacts): ReviewFile[] {
  return filesIn('waiting', reviews, list).sort(
    (a, b) => a.review.request!.entry - b.review.request!.entry || a.review.n - b.review.n,
  );
}

/** What the deputy did with a file that waits: work went on without the user; null when it has nothing to say of it. */
export function deputyOnFile({ deputy, started }: CoordinatorReview, now: Date): string | null {
  if (started) {
    const begun = `${clockOn(started, now)} 已先开工`;
    return deputy?.state === 'failed' ? `deputy 没看成，${begun}` : begun;
  }
  if (deputy?.state === 'looking') return 'deputy 在看';
  return deputy?.state === 'failed' ? 'deputy 没看成' : null;
}

/** Those the user shelved, the last first. */
export function shelvedFiles(reviews: Reviews, list: Artifacts): ReviewFile[] {
  return filesIn('shelved', reviews, list).sort((a, b) => b.review.entry - a.review.entry);
}

/** What waits for the user, as the summary lists it: one item for the files of one request. */
export function reviewAttention(reviews: Reviews, list: Artifacts): HomeAttention[] {
  const requests = Map.groupBy(waitingFiles(reviews, list), ({ review }) => review.request!.entry);
  return Array.from(requests, ([entry, files]) => ({
    kind: 'review' as const,
    entry,
    artifacts: files.map(({ artifact }) => ({
      id: artifactId(artifact),
      title: artifact.title,
      forUser: artifact.forUser,
      kind: artifact.kind,
    })),
    note: files[0]!.review.request!.note,
    since: files[0]!.review.request!.at,
  }));
}

/** What the file is for, beside its Worker: 「T2 搜索结果页」, or the words that started a turn without a Task. */
export function aboutWords({ about }: CoordinatorArtifact): string | null {
  if (!about) return null;
  return about.task ? `${about.task} ${about.text}` : `「${about.text}」`;
}

type Tasks = readonly { n: number; status: string }[];

/** The Task that waits for the file, `T5`; null when it has none, or one that is over. */
export function heldTask({ about }: CoordinatorArtifact, tasks: Tasks): string | null {
  const task = tasks.find(({ n }) => `T${n}` === about?.task);
  return task && task.status !== 'done' && task.status !== 'dropped' ? about!.task : null;
}

/** 「等你审阅它交的 A5-1」, for the Worker who submitted what waits, and since when; null when nothing of it does. */
export function workerReview(worker: string, files: readonly ReviewFile[]): { words: string; since: string } | null {
  const its = files.filter(({ artifact }) => artifact.worker === worker);
  const [first] = its;
  if (!first) return null;
  const what = its.length > 1 ? `${its.length} 个文件` : artifactId(first.artifact);
  return { words: `等你审阅它交的 ${what}`, since: first.review.request!.at };
}

// ---- the left column ----

/** How a file is marked there: by what the user did last, and on which version once there is a newer one. */
export interface ReviewMark {
  state: Exclude<State, 'withdrawn'>;
  words: string;
  /** 「有新版 A7-2」. */
  newer: string | null;
}

const MARKS: Record<ReviewMark['state'], string> = {
  waiting: '等你审阅',
  lgtm: 'LGTM',
  read: '看过',
  comments: '提过意见',
  shelved: '已搁置',
};

/** `latest`: the file's latest version. Null for one with nothing to mark. */
export function reviewMark(
  review: CoordinatorReview | null,
  latest: CoordinatorArtifact,
  versions: Artifacts = [],
): ReviewMark | null {
  if (!review || review.state === 'withdrawn') return null;
  const { version, n } = review;
  const state = shownState({ state: review.state }, reviewedKind(review, latest, versions));
  const newer = state !== 'waiting' && version < latest.version;
  return {
    state,
    words: newer ? `${MARKS[state]} ${artifactId({ n, version })}` : MARKS[state],
    newer: newer ? `有新版 ${artifactId(latest)}` : null,
  };
}

/**
 * Submitted for the user, who has not opened it: 「没看过」 where the mark would stand. One they were asked to review or
 * dealt with has that mark, which says more: 「LGTM A7-1 · 有新版 A7-2」.
 */
export function notOpened(review: CoordinatorReview | null, latest: CoordinatorArtifact): boolean {
  return latest.unopened && reviewMark(review, latest) === null;
}

/**
 * What waits first, then what is shelved, then the others as they come. Opened or not has no say in it, and is not
 * given: opening a file moves no row (kb/plans/2026-12-29-artifact-seen/index.md).
 */
export function reviewRank(review: CoordinatorReview | null): ArtifactRank {
  if (review?.state === 'waiting') return 0;
  if (review?.state === 'shelved') return 1;
  return 2;
}

// ---- the viewer ----

/** The files of one request to review, as their latest versions; without those withdrawn or asked for again since. */
const requestedAt = (entry: number, { reviews, list }: Read): CoordinatorArtifact[] =>
  reviews
    .filter((each) => isAsked(each) && each.request!.entry === entry)
    .toSorted((a, b) => a.n - b.n)
    .flatMap(({ n }) => namedArtifact(`A${n}`, list) ?? []);

/**
 * The files to be reviewed together with this one: those of the same request, dealt with or not, while one of them
 * still waits. Null: none does, or an older version is opened.
 */
export function reviewGroup(opened: CoordinatorArtifact, { reviews, list }: Read): CoordinatorArtifact[] | null {
  const review = reviewOf(opened, reviews);
  if (!isAsked(review) || newerThan(opened, list)) return null;
  const files = requestedAt(review.request!.entry, { reviews, list });
  return files.some((each) => reviewOf(each, reviews)!.state === 'waiting') ? files : null;
}

export interface GroupTitle {
  /** The ID before the words: `T14`, or a Question's `Q12`. */
  task: string | null;
  text: string;
}

/** What a group of files is called where it is not one Task's. Neither: the user was asked to review them. */
export interface GroupName {
  name?: string;
  /** The Questions they came with, said of one Task's files too. */
  question?: GroupTitle;
}

/** Files listed in one place, which one of them is opened from: a turn's, a Question's, a request's. */
export interface FileGroup extends GroupName {
  files: Artifacts;
}

/** The files opened with one, a tab each. `together`: they wait to be reviewed, and are not left before all are. */
export interface ViewerRow extends GroupName {
  files: CoordinatorArtifact[];
  together: boolean;
}

/** Each file once, as its latest version among these, but the one opened as it was; by number. */
function rowOf(opened: CoordinatorArtifact, files: Artifacts): CoordinatorArtifact[] {
  const row = new Map<string, CoordinatorArtifact>();
  for (const each of files) {
    const held = row.get(each.path);
    if (!held || each.entry > held.entry) row.set(each.path, each);
  }
  return [...row.set(opened.path, opened).values()].sort((a, b) => a.n - b.n);
}

/**
 * What the viewer opens this version with: those to be reviewed with it; else those of the place it was opened from
 * (`among`); else, opened by itself, those the user was last asked to review with it, or, never asked, those its
 * Worker submitted in the same turn and nobody asked for either.
 */
export function viewerRow(
  opened: CoordinatorArtifact,
  { reviews, list, among }: Read & { among?: FileGroup },
): ViewerRow {
  const waiting = reviewGroup(opened, { reviews, list });
  if (waiting) return { files: waiting, together: true };
  if (among) return { ...among, files: rowOf(opened, among.files), together: false };
  const review = reviewOf(opened, reviews);
  if (isAsked(review))
    return { files: rowOf(opened, requestedAt(review.request!.entry, { reviews, list })), together: false };
  const { worker, sessionNumber, turn } = opened;
  const mates = list.filter(
    (each) =>
      turn !== null &&
      each.turn === turn &&
      each.sessionNumber === sessionNumber &&
      each.worker === worker &&
      !isAsked(reviewOf(each, reviews)),
  );
  const latest = mates.map((each) => versionsOf(each, list)[0]!);
  return { files: rowOf(opened, latest), together: false, name: `${worker} 交的文件` };
}

/** 「Q12 第 7 天要不要再提醒一次」: what the files that came with these Questions are for. */
export const questionTitle = (questions: readonly { n: number; question: string }[]): GroupTitle =>
  questions.length === 1
    ? { task: `Q${questions[0]!.n}`, text: questions[0]!.question }
    : { task: null, text: `${questions.length} 个问题的参考文件` };

/** What the files opened together are for, which is why they are: the Task, or the words that started the turn. */
export function groupTitle(files: Artifacts, { name, question }: GroupName = {}): GroupTitle {
  if (question && files.length > 1) return question;
  const { about, worker } = files[0]!;
  const why = ({ about, worker }: CoordinatorArtifact) => about?.task ?? about?.text ?? worker;
  if (files.some((each) => why(each) !== why(files[0]!)))
    return { task: null, text: name ?? `Coordinator 请你看的 ${files.length} 份文件` };
  if (!about) return { task: null, text: `${worker} 交的文件` };
  return about.task ? { task: about.task, text: about.text } : { task: null, text: aboutWords(files[0]!)! };
}

/**
 * What a notification about a request opens: the first of its files that still waits, as its latest version, or, with
 * all of them dealt with, the first; null when another request took them over.
 */
export function requestOpens(entry: number, reviews: Reviews, list: Artifacts): string | null {
  const files = reviews.filter(({ request }) => request?.entry === entry).sort((a, b) => a.n - b.n);
  const file = files.find(({ state }) => state === 'waiting') ?? files[0];
  const artifact = file && namedArtifact(`A${file.n}`, list);
  return artifact ? artifactId(artifact) : null;
}

const TAB_WORDS: Record<State, string> = {
  waiting: '等你审阅',
  lgtm: 'LGTM 过',
  read: '看过',
  comments: '提过意见',
  shelved: '已搁置',
  withdrawn: '撤回了',
};

/**
 * Where a file stands, at the end of its tab; shorter than in the left column (`reviewMark`). `shown`: the version the
 * tab has. Null for one nobody asked for or wrote on.
 */
export function tabWords(
  review: CoordinatorReview | null,
  shown: CoordinatorArtifact,
  latest: CoordinatorArtifact,
  kind = shown.kind,
): string | null {
  if (shown.entry < latest.entry) return '旧版';
  if (!review) return null;
  const words = TAB_WORDS[shownState(review, kind)];
  if (review.state === 'waiting' || review.state === 'withdrawn' || review.version >= latest.version) return words;
  return `旧版${/^\w/.test(words) ? ' ' : ''}${words}`;
}

/** What can be decided of a version, beside writing on it. */
export interface ReviewActions {
  read: boolean;
  shelve: boolean;
  lgtm: boolean;
}

interface Read {
  reviews: Reviews;
  list: Artifacts;
}

export function reviewActions(shown: CoordinatorArtifact, { reviews, list }: Read): ReviewActions {
  const review = reviewOf(shown, reviews);
  const latest = !newerThan(shown, list);
  if (shown.kind === 'result') return { read: latest && review?.state === 'waiting', lgtm: false, shelve: false };
  return {
    read: false,
    shelve: latest && review?.state === 'waiting',
    lgtm: latest && isAsked(review) && !(review.state === 'lgtm' && review.version === shown.version),
  };
}

/**
 * The draft without a verdict that can no longer be given: a newer version came, the file was withdrawn, or dealt with
 * from somewhere else. What was written on it stays.
 */
export function liveDraft(draft: AnnotationDraft, artifact: CoordinatorArtifact, read: Read): AnnotationDraft {
  const { shelve, lgtm } = reviewActions(artifact, read);
  const stands = { lgtm, shelved: shelve };
  if (artifact.kind === 'result' && draft.verdict === 'shelved' && !isBlank(draft.why))
    return { ...draft, verdict: null, words: [draft.words, draft.why].filter(Boolean).join('\n'), why: '' };
  return draft.verdict === null || stands[draft.verdict] ? draft : { ...draft, verdict: null, why: '' };
}

/** One version of the group with something done and not sent. */
export interface PileFile {
  artifact: CoordinatorArtifact;
  draft: AnnotationDraft;
  /** How many comments of it go now. */
  count: number;
}

/** What one press sends of the files opened together, and what is left. */
export interface ReviewPile {
  /** There is only the one file: no list to look through, and its button names no number. */
  solo: boolean;
  going: PileFile[];
  /** Those there is no room for in the message. */
  later: PileFile[];
  /** Those that wait and were not dealt with. */
  undone: CoordinatorArtifact[];
  /** Something goes, and none that waits is left. */
  done: boolean;
  /** Why it cannot be sent, and which version is at fault. */
  hold: { artifact: string; words: string } | null;
  /** The one version with more comments than a message takes. */
  left: { artifact: string; sent: number; left: number } | null;
}

/** Counts what is on the latest version of each file, and the comments on the one its tab has. */
export function reviewPile({
  group,
  shown,
  reviews,
  list,
  draft,
}: {
  group: Artifacts;
  shown: CoordinatorArtifact;
  draft: (artifact: string) => AnnotationDraft;
} & Read): ReviewPile {
  const versions = group.flatMap((file) => {
    const latest = versionsOf(file, list)[0] ?? file;
    const held = shown.n === file.n ? shown : file;
    return held.version !== latest.version ? [latest, held] : [latest];
  });
  const handled = versions.flatMap((artifact) => {
    const live = liveDraft(draft(artifactId(artifact)), artifact, { reviews, list });
    return isHandled(live) ? [{ artifact, draft: live }] : [];
  });
  const now = goingNow(handled.map(({ artifact, draft }) => ({ ...draft, artifact: artifactId(artifact) })));
  const goesOf = (each: { artifact: CoordinatorArtifact }) =>
    now.find(({ artifact }) => artifact === artifactId(each.artifact));
  const files = handled.map((each) => {
    const goes = goesOf(each);
    return { ...each, count: goes ? commentCount(goes) : null };
  });
  const going = files.flatMap((each) => (each.count === null ? [] : [{ ...each, count: each.count }]));
  const undone = versions.filter(
    (artifact) =>
      !newerThan(artifact, list) &&
      reviewOf(artifact, reviews)?.state === 'waiting' &&
      !handled.some((each) => each.artifact === artifact),
  );
  const held = going.find(({ draft }) => draftHold(draft));
  const left = (file: PileFile) => commentsLeft(file.draft, goesOf(file)!);
  const cut = going.find((file) => left(file) > 0);
  return {
    solo: group.length < 2,
    going,
    later: files.flatMap((each) => (each.count === null ? [{ ...each, count: 0 }] : [])),
    undone,
    done: going.length > 0 && undone.length === 0,
    hold: held ? { artifact: artifactId(held.artifact), words: draftHold(held.draft)! } : null,
    left: cut ? { artifact: artifactId(cut.artifact), sent: cut.count, left: left(cut) } : null,
  };
}

/**
 * The icon of a version: what was done with it and is not sent, else where its file stands; null for a file nobody
 * asked for.
 */
export function pileMark(
  draft: AnnotationDraft,
  review: CoordinatorReview | null,
  kind: CoordinatorArtifact['kind'] = null,
): { state: State; unsent: boolean } | null {
  if (isHandled(draft)) return { state: draft.verdict ?? 'comments', unsent: true };
  return review && { state: shownState(review, kind), unsent: false };
}

/** How many files, whatever number of versions of each. */
export const fileCount = (files: readonly PileFile[]) => new Set(files.map(({ artifact }) => artifact.n)).size;

/** On the button: 「Send 2 份」, of one file alone 「Send」. */
export function sendWords({ solo, going }: Pick<ReviewPile, 'solo' | 'going'>): string {
  return solo || going.length === 0 ? 'Send' : `Send ${fileCount(going)} 份`;
}

/** What the button's tip says: why it cannot be pressed, or what stays behind. `lgtm`: the one file can be given it. */
export function sendTip({ solo, going, later, undone, hold }: ReviewPile, lgtm = true): string {
  if (going.length === 0) {
    if (!solo) return '先处理一份，再发送';
    return lgtm ? '先点 LGTM 或写意见，再发送' : '先写意见，再发送';
  }
  if (hold) return solo ? hold.words : `${hold.artifact}：${hold.words}`;
  if (undone.length > 0) return `${undone.map(artifactId).join('、')} 还没处理，留着等你`;
  return later.length > 0
    ? `${later.map(({ artifact }) => artifactId(artifact)).join('、')} 这次放不下，发完再发`
    : '发给 Coordinator';
}

/** A local draft never ends the wait on the Server. */
export function continuingTask(shown: CoordinatorArtifact, reviews: Reviews, tasks: Tasks): string | null {
  const request = reviewOf(shown, reviews)?.request?.entry;
  if (request == null || reviews.some((r) => r.n !== shown.n && r.request?.entry === request && r.state === 'waiting'))
    return null;
  return heldTask(shown, tasks);
}

export interface NextStep {
  button: 'read' | 'send';
  act: 'read' | 'send' | null;
  words: string;
  tip: string;
}

/** The file in front takes precedence over drafts elsewhere in its group. */
export function nextStep({
  pile,
  actions,
  shown,
  review,
  reviews,
  tasks,
  ended,
}: {
  pile: ReviewPile;
  actions: ReviewActions;
  shown: CoordinatorArtifact;
  review: CoordinatorReview | null;
  reviews: Reviews;
  tasks: Tasks;
  ended?: boolean;
}): NextStep {
  const own = [...pile.going, ...pile.later].some(({ artifact }) => artifactId(artifact) === artifactId(shown));
  if (actions.read && !own) {
    const task = continuingTask(shown, reviews, tasks);
    return {
      button: 'read',
      act: ended ? null : 'read',
      words: '已读',
      tip: ended ? ENDED : task ? `没有意见就点它，${task} 接着往下做` : '看完了就点它，不会给 Coordinator 发消息',
    };
  }
  if (
    !pile.going.length &&
    shown.kind === 'result' &&
    review?.version === shown.version &&
    shownState(review, shown.kind) === 'read'
  )
    return { button: 'read', act: null, words: '已读', tip: '看过了。还想说什么，写了意见就能发' };
  return {
    button: 'send',
    act: !ended && pile.going.length && !pile.hold ? 'send' : null,
    words: sendWords(pile),
    tip: ended ? ENDED : sendTip(pile, actions.lgtm),
  };
}

/** Before the viewer is closed with something not sent: 「2 份处理了，还没发」. */
export function leaveWords({ going, later }: Pick<ReviewPile, 'going' | 'later'>): string {
  const files = [...going, ...later];
  const count = fileCount(files);
  return `${count === 1 ? `${artifactId(files[0]!.artifact)} ` : `${count} 份`}处理了，还没发`;
}

/**
 * Where LGTM goes on to, in the order of the tabs and round to the start: the next that waits and was not dealt with;
 * null: none is left.
 */
export function nextUndone(
  { undone }: Pick<ReviewPile, 'undone'>,
  group: Artifacts,
  shown: { n: number },
): number | null {
  const at = group.findIndex(({ n }) => n === shown.n);
  const order = group.map((_, step) => (at + 1 + step) % group.length);
  return order.find((next) => group[next]!.n !== shown.n && undone.some(({ n }) => n === group[next]!.n)) ?? null;
}

const HOLD_MS = 500;

/** Keeps a second press of LGTM off the file just gone on to. */
export function pressGuard(now: () => number = Date.now): { moved: () => void; holds: () => boolean } {
  let since = Number.NEGATIVE_INFINITY;
  return {
    moved: () => {
      since = now();
    },
    holds: () => now() - since < HOLD_MS,
  };
}

/** Where the version shown stands, over what to check in it. */
export interface ReviewStanding {
  /** Blue while it waits, amber for an older version, else grey. */
  tone: 'asks' | 'plain' | 'old';
  /** Null: there is nothing to say but what to check. */
  words: string | null;
  /** What was done with it before, for the icon. */
  state: 'lgtm' | 'read' | 'comments' | 'shelved' | 'withdrawn' | null;
  /** The user's message that did it, to go to in the Thread. */
  entry: number | null;
  /** The version its button goes to, and what the button says. */
  to: { artifact: string; words: string } | null;
}

const ENDED = '这个 Coordinator 已经 End，Reopen 之后才能发';

export function reviewStanding(
  read: {
    shown: CoordinatorArtifact;
    tasks: Tasks;
    now: Date;
    draft: (artifact: string) => AnnotationDraft;
    /** The Coordinator is over: nothing can be sent. */
    ended: boolean;
  } & Read,
): ReviewStanding {
  const { shown, reviews, list, now, draft, ended } = read;
  const review = reviewOf(shown, reviews);
  const say = (tone: ReviewStanding['tone'], words: string | null, more: Partial<ReviewStanding> = {}) => ({
    tone,
    words,
    state: null,
    entry: null,
    to: null,
    ...more,
  });
  const latest = newerThan(shown, list);
  if (latest) {
    // With the latest cleared too there is nothing to send the reader to.
    // That it is an older one a file with a kind says already (kindLine).
    if (latest.clearedAt)
      return say('old', ['这是旧版', '意见照样能发'].slice(shown.kind ? 1 : 0, ended ? 1 : 2).join('，') || null);
    const id = artifactId(latest);
    return say(
      'old',
      `${shown.kind ? '' : '这是旧版，'}最新的是 ${id}，${latest.worker} ${submittedAt(latest, now)} 交的`,
      {
        to: { artifact: id, words: '看最新版' },
      },
    );
  }
  const tone = review?.state === 'waiting' ? 'asks' : 'plain';
  if (
    ended &&
    ((shown.kind === 'result' && review?.state === 'waiting') ||
      isHandled(liveDraft(draft(artifactId(shown)), shown, { reviews, list })))
  )
    return say(tone, ENDED);
  const before = ended ? null : unsentBefore(read);
  if (before) return say(tone, before.words, { to: before.to });
  if (review?.state === 'waiting') return say('asks', null);
  if (review?.state === 'withdrawn')
    return say('plain', `Coordinator 撤回了，不用看了：${review.reason ?? '没写原因'}`, { state: 'withdrawn' });
  // Of a plan its kind says that the user agreed to it, and when.
  if (review?.state === 'lgtm' && shown.kind === 'plan' && reviewedKind(review, shown, list) !== 'result')
    return say('plain', review.version < shown.version ? `这是后来交的 ${artifactId(shown)}` : null);
  if (review) {
    const state = shownState({ state: review.state }, reviewedKind(review, shown, list));
    if (state === 'read' && review.version === shown.version) return say('plain', null);
    return say('plain', dealtBefore(read, { ...review, state }), { state, entry: review.entry });
  }
  return say('plain', ended ? null : unasked(shown));
}

/** What a file is to the user, and whether what it says is done, before all else that is said of it. */
export interface KindLine {
  words: string;
  /** The user's message that approved it, to go to in the Thread. */
  entry: number | null;
}

/** Null for a file without a kind. */
/** A space before a figure, none before a word: 「你 20:19 批准了」, 「你昨天 20:19 批准了」. */
const beside = (clock: string) => (/^\d/.test(clock) ? ` ${clock}` : clock);

export function kindLine(
  shown: CoordinatorArtifact,
  { reviews, list, ended, now }: Read & { ended: boolean; now: Date },
): KindLine | null {
  if (!shown.kind) return null;
  const say = (words: string, entry: number | null = null) => ({ words, entry });
  if (newerThan(shown, list)) return say('旧版');
  const review = reviewOf(shown, reviews);
  if (shown.kind === 'plan') {
    if (review?.state === 'lgtm' && reviewedKind(review, shown, list) !== 'result')
      return review.version < shown.version
        ? say(`你批准的是 ${artifactId(review)}`, review.entry)
        : say(`你${beside(clockOn(review.at, now))} 批准了`, review.entry);
    const made = madeBy(shown, list);
    if (made.length > 0)
      return say(made.some(({ approved }) => approved) ? '已经照它做了' : '已经照它做了，你没有批准过');
  }
  if (shown.kind === 'result' && review?.version === shown.version && shownState(review, shown.kind) === 'read')
    return say(`已经做完，你${beside(clockOn(review.at, now))} 看过`, review.entry);
  const { stands, waits } = REPORT_KINDS[shown.kind];
  return say(review?.state === 'waiting' && !ended ? `${stands}，${waits}` : stands);
}

/** What the results made by this version of a plan, or by a later one, say of it. */
const madeBy = (plan: CoordinatorArtifact, list: Artifacts) =>
  plan.followedBy.flatMap((id) => {
    const follows = namedArtifact(id, list)?.follows;
    return follows && parseArtifactId(follows.artifact)!.version! >= plan.version ? [follows] : [];
  });

/** The files on the other side of a plan or a result, between words: 「照你批准的方案 A4-3 做的」. */
export interface KindTies {
  before: string;
  ids: readonly string[];
  after: string;
}

/** Null for one without. */
export function kindTies({ follows, followedBy }: CoordinatorArtifact): KindTies | null {
  if (follows?.approved) return { before: '照你批准的方案 ', ids: [follows.artifact], after: ' 做的' };
  if (follows) return { before: '照方案 ', ids: [follows.artifact], after: ' 做的，这份方案你没有批准过' };
  return followedBy.length > 0 ? { before: '做完的结果 ', ids: followedBy, after: '' } : null;
}

/** Nobody asked for it. A page says itself what is in it for the user, and a Worker what to check. */
function unasked({ page, forUser }: CoordinatorArtifact): string | null {
  if (page) return page.needs_user > 0 ? 'Coordinator 还没请你看这一页，有意见照样能发' : null;
  return forUser ? null : '没人请你审阅这个文件，有意见照样能发';
}

/** 「你给 A3-1 提过 2 条意见 · 15:30」. */
function dealtBefore({ shown, tasks, now }: { shown: CoordinatorArtifact; tasks: Tasks; now: Date }, review: CoordinatorReview) {
  const on = artifactId(review);
  const newer = review.version < shown.version ? `，这是后来交的 ${artifactId(shown)}` : '';
  const held = heldTask(shown, tasks);
  const did = {
    waiting: '',
    withdrawn: '',
    read: `你看过的是 ${on}${newer}`,
    lgtm: `你 LGTM 的是 ${on}${newer}`,
    comments: `你给 ${on} 提过 ${review.comments} 条意见${newer}`,
    shelved: `你搁置的是 ${on}${newer}${held ? `。${held} 先停着` : ''}`,
  }[review.state];
  return `${did} · ${clockOn(review.at, now)}`;
}

/** That the version is not the one the user was asked for, or dealt with, and what they did on that is not sent. */
function unsentBefore({
  shown,
  reviews,
  list,
  draft,
}: { shown: CoordinatorArtifact; draft: (artifact: string) => AnnotationDraft } & Read): Pick<ReviewStanding, 'to'> & {
  words: string;
} | null {
  const review = reviewOf(shown, reviews);
  const now = artifactId(shown);
  const older = versionsOf(shown, list).filter(({ version, clearedAt }) => version < shown.version && clearedAt === null);
  const back = (artifact: string) => ({ artifact, words: `回 ${artifact} 去发` });
  // What was pressed there counts for that version alone, and is said until this one is dealt with.
  const pressed = older.find((each) => draft(artifactId(each)).verdict !== null);
  if (pressed && isAsked(review) && !isHandled(draft(now))) {
    const on = artifactId(pressed);
    const { verdict, ...rest } = draft(on);
    const count = commentCount(rest);
    const words = `你在 ${on} 上点的${verdict === 'lgtm' ? ' LGTM ' : '搁置'}没发。后来交了 ${now}，看过再点`;
    return count > 0 ? { words: `${words}。${on} 上还有 ${count} 条意见没发`, to: back(on) } : { words, to: null };
  }
  if (review?.state !== 'waiting' || review.version >= shown.version) return null;
  const asked = artifactId(review);
  const kept = older.some(({ version }) => version === review.version) ? commentCount(draft(asked)) : 0;
  return {
    words: `请你看的是 ${asked}，这是后来交的 ${now}${kept > 0 ? `。你在 ${asked} 上有 ${kept} 条意见没发` : ''}`,
    to: kept > 0 ? back(asked) : null,
  };
}

/** 「今天 14:32」, 「昨天 14:32」. */
export function submittedAt({ createdAt }: CoordinatorArtifact, now: Date): string {
  return `${dayLabel(new Date(createdAt), now)} ${formatClock(createdAt)}`;
}

/** What the list of versions says of one: what the user was asked, or did, on it. */
export function versionNote(review: CoordinatorReview | null, { version, kind }: CoordinatorArtifact): string | null {
  if (!review || review.version !== version || review.state === 'withdrawn') return null;
  return {
    read: '你看过了',
    waiting: '请你看的那一版',
    lgtm: '你点了 LGTM',
    comments: '你提过意见',
    shelved: '你搁置的那一版',
  }[shownState({ state: review.state }, kind)];
}

/** What one press just sent, of more than a message takes. */
export interface Dealt {
  /** The versions, as their IDs. */
  files: readonly string[];
  /** Of a version with more comments than a message takes: how many went, and how many are left. */
  part: ReviewPile['left'];
  /** How many files of the tabs still wait. */
  undone: number;
  /** How many files there was no room for. */
  later: number;
}

export function dealtWords({ files, part, undone, later }: Dealt): string {
  if (part) return `${part.artifact} 已发 ${part.sent} 条，还有 ${part.left} 条没发`;
  const sent = files.length === 1 ? `${files[0]} ` : `${files.length} 份`;
  return `${sent}已发给 Coordinator，还有 ${later > 0 ? `${later} 份这次放不下，再点一次就发` : `${undone} 份没处理`}`;
}

/** None went, for some of the `count` files sent were withdrawn; `withdrawn` is empty until that is read. */
export function notOpenWords(withdrawn: readonly string[], count: number): string {
  if (count === 1) return `没发出去：${withdrawn[0] ? `${withdrawn[0]} ` : ''}刚被 Coordinator 撤回，不用看了`;
  const which = withdrawn.length > 0 ? `${withdrawn.join('、')} ` : '其中一份';
  const kept = withdrawn.length < count ? '。你处理的都还在，再点一次就发' : '';
  return `都没发出去：${which}刚被 Coordinator 撤回，不用看了${kept}`;
}

/** What the box says before a file is shelved. */
export function shelveWords({ held, here }: { held: string | null; here: number }): string {
  return [
    '不算同意。',
    held ? `${held} 先停着，` : '',
    // In words, twice at most (Q61); what is shelved raises no notification of its own.
    '别的照常，Coordinator 最多再提两次。',
    here > 0 ? `写好的 ${here} 条意见留着，不会发出。` : '',
  ].join('');
}

// ---- the Thread ----

/** What became of a request's file once another request, or words after it was withdrawn, took the file over. */
export interface PastReview {
  /** `again`: asked for once more before the user did anything. */
  state: Exclude<State, 'waiting'> | 'again';
  version: number;
  at: string;
  comments: number;
  reason: string | null;
}

/** By `<the request's seq>-<the file's number>`. */
export type PastReviews = Readonly<Record<string, PastReview>>;

/** The files a message of the user's says something of, each with the version and what was done. */
function saidOn(entry: ThreadEntry): Map<number, Pick<PastReview, 'state' | 'version' | 'comments'>> {
  const said = new Map<number, Pick<PastReview, 'state' | 'version' | 'comments'>>();
  if (entry.kind !== 'user.message') return said;
  for (const ref of entry.content.refs ?? []) {
    const key = 'text' in ref ? parseArtifactId(ref.to) : null;
    if (!key?.version) continue;
    const held = said.get(key.n);
    said.set(key.n, {
      state: 'comments',
      version: Math.max(held?.version ?? 0, key.version),
      comments: (held?.comments ?? 0) + 1,
    });
  }
  for (const { artifact, verdict } of entry.content.review ?? []) {
    const { n, version } = parseArtifactId(artifact)!;
    said.set(n, { state: verdict, version: version!, comments: said.get(n)?.comments ?? 0 });
  }
  return said;
}

const REQUESTS = ['request_review', 'withdraw_review'];

/** The files a call of the Router's asks the user to review, as named; null for any other entry. */
export function requestedFiles(entry: ThreadEntry): string[] | null {
  return entry.kind === 'router.call' && asksReview(entry) ? namesIn(entry.content.args) : null;
}

const namesIn = (args: unknown): string[] => {
  const { artifacts } = (args ?? {}) as { artifacts?: unknown };
  return Array.isArray(artifacts) ? artifacts.filter((each) => typeof each === 'string') : [];
};

/**
 * What the requests before the one that stands now came to, read from the Thread as the Server reads it. The one that
 * stands is `reviews`' alone, which says more than what was read of the Thread.
 */
export function pastReviews(entries: readonly ThreadEntry[], reviews: Reviews): PastReviews {
  const past: Record<string, PastReview> = {};
  /** The last request of each file, until it is withdrawn. */
  const open = new Map<number, string>();
  for (const entry of entries) {
    if (entry.kind === 'user.message') {
      if (entry.placement.held === 'dropped') continue;
      for (const [n, said] of saidOn(entry))
        if (open.has(n)) past[open.get(n)!] = { ...said, at: entry.at, reason: null };
    } else if (entry.kind === 'router.call' && !entry.rejected && REQUESTS.includes(entry.content.tool)) {
      const asks = entry.content.tool === 'request_review';
      for (const name of namesIn(entry.content.args)) {
        const { n, version } = parseArtifactId(name) ?? {};
        if (!n) continue;
        const before = open.get(n);
        const base = { version: version ?? 1, at: entry.at, comments: 0 };
        if (asks) {
          if (before) past[before] ??= { ...base, state: 'again', reason: null };
          open.set(n, `${entry.seq}-${n}`);
        } else if (before) {
          const { reason } = entry.content.args as { reason?: string };
          past[before] = { ...base, state: 'withdrawn', reason: reason ?? null };
          open.delete(n);
        }
      }
    }
  }
  for (const { n, request } of reviews) if (request) delete past[`${request.entry}-${n}`];
  return past;
}

/** One file of the card in the Thread. */
export interface ReviewRow {
  /** As the Router named it. */
  id: string;
  /** The version pressing it opens. */
  opens: string;
  title: string;
  state: State | 'again';
  /** 「要你看：…」, while it waits. */
  ask: string | null;
  /** What became of it, or that there is a newer version. */
  result: string | null;
}

export function reviewRows(
  { seq, files }: { seq: number; files: readonly string[] },
  { reviews, list, past, now }: { reviews: Reviews; list: Artifacts; past: PastReviews; now: Date },
): ReviewRow[] {
  return files.flatMap((id): ReviewRow[] => {
    const key = parseArtifactId(id);
    if (!key) return [];
    const artifact = namedArtifact(id, list);
    const asked: ReviewRow = { id, opens: id, title: artifact?.title ?? '', state: 'waiting', ask: null, result: null };
    // The Thread can be a read ahead of the overview that has the file.
    if (!artifact) return [asked];
    const review = reviewOf(key, reviews);
    const row = { ...asked, id: artifactId(artifact), opens: artifactId(artifact) };
    if (review?.request?.entry !== seq) {
      const then = past[`${seq}-${key.n}`];
      if (then) return [{ ...row, state: then.state, ...told(then, key.n, artifact, now) }];
      if (!review || (review.request?.entry ?? review.entry) < seq) return [row];
      return [review.request ? { ...row, state: 'again', result: ASKED_AGAIN } : { ...row, state: 'withdrawn', result: '不用看了' }];
    }
    if (review.state !== 'waiting') return [{ ...row, state: review.state, ...told(review, key.n, artifact, now) }];
    const latest = namedArtifact(`A${key.n}`, list)!;
    const newer = latest.version > artifact.version;
    return [
      {
        ...row,
        state: 'waiting',
        opens: artifactId(latest),
        title: latest.title,
        ask: latest.forUser ? askWords(latest) : null,
        result: newer ? `之后又交了 ${artifactId(latest)}，打开的是新的` : null,
      },
    ];
  });
}

const ASKED_AGAIN = '后来又请你审阅了一次';

/** The words for what became of it, and the version it was done on, which pressing the row opens. */
function told(
  {
    state,
    version,
    at,
    comments,
    reason,
  }: Pick<PastReview, 'version' | 'at' | 'comments' | 'reason'> & { state: State | 'again' },
  n: number,
  asked: CoordinatorArtifact,
  now: Date,
): Pick<ReviewRow, 'opens' | 'result'> {
  const on = artifactId({ n, version });
  const other = version === asked.version ? '' : `给 ${on} `;
  const when = ` · ${clockOn(at, now)}`;
  const words = {
    waiting: '',
    again: ASKED_AGAIN,
    withdrawn: `不用看了：${reason ?? '没写原因'}`,
    read: `你看过了${other ? ` ${on}` : ''}${when}`,
    lgtm: `你${other}点了 LGTM${when}`,
    comments: `你${other}提了 ${comments} 条意见${when}`,
    shelved: `你搁置了${other ? ` ${on}` : ''}${when}`,
  }[state];
  return { opens: state === 'withdrawn' || state === 'again' ? artifactId(asked) : on, result: words };
}

/** What a message of the user's does with one file. */
export interface FileSaid {
  artifact: string;
  verdict: 'lgtm' | 'read' | 'shelved' | null;
  /** What it says of the whole file. */
  words: string[];
}

/** The files a message deals with or comments on whole, in the order it names them; empty for any other message. */
export function filesSaid(entry: ThreadEntry): FileSaid[] {
  if (entry.kind !== 'user.message') return [];
  const { review = [], refs = [] } = entry.content;
  const part = (ref: CoordinatorRef) => 'quote' in ref || 'item' in ref || 'spot' in ref;
  const whole = refs.flatMap((ref) => ('text' in ref && !part(ref) ? [ref] : []));
  const names = new Set([...review.map(({ artifact }) => artifact), ...whole.map(({ to }) => to)]);
  return [...names].map((artifact) => ({
    artifact,
    verdict: review.find((each) => each.artifact === artifact)?.verdict ?? null,
    words: whole.flatMap(({ to, text }) => (to === artifact && !isBlank(text) ? [text] : [])),
  }));
}

/**
 * What a message does with files as its bubble shows it, a line each: 「LGTM A3-2 搜索接口的 plan」, and what it says of
 * the whole file, under its number when there are several. Empty for any other message.
 */
export function filesSaidText(entry: ThreadEntry, title: (artifact: string) => string | undefined): string {
  const said = filesSaid(entry);
  return said
    .flatMap(({ artifact, verdict, words }) => [
      ...(verdict ? [[verdictWords({ artifact, verdict }), title(artifact)].filter(Boolean).join(' ')] : []),
      ...words.map((text) => (said.length > 1 ? `${artifact}　${text}` : text)),
    ])
    .join('\n');
}

/** 「LGTM A5-1」, 「搁置了 A8-1」. */
export function verdictWords({
  artifact,
  verdict,
}: {
  artifact: string;
  verdict: 'lgtm' | 'read' | 'shelved';
}): string {
  return `${{ lgtm: 'LGTM', read: '看过了', shelved: '搁置了' }[verdict]} ${artifact}`;
}

/** What a message without words of its own does with files, in one line; empty when it does nothing. */
export function dealtLine(
  review: readonly { artifact: string; verdict: 'lgtm' | 'read' | 'shelved' }[],
  comments: readonly { artifact: string; count: number }[],
): string {
  const dealt = new Set(review.map(({ artifact }) => artifact));
  const rest = comments.filter(({ artifact }) => !dealt.has(artifact));
  return [
    ...review.map(verdictWords),
    ...rest.map(({ artifact, count }) => `给 ${artifact} 提了 ${count} 条意见`),
  ].join('，');
}
