import { type Anchor, isAnchor, isBox, isStroke } from '@vibench/connection/page-marks';
import type { Stroke } from '@vibench/connection/strokes';
import { reanchor } from './annotation-anchoring.ts';
import type {
  CoordinatorArtifact,
  CoordinatorArtifactAnnotationsResponse,
  CoordinatorAttachment,
  CoordinatorMessageReview,
  CoordinatorRef,
  CoordinatorShownSpot,
  CoordinatorSpot,
} from './api/types.ts';
import { type DraftPicture, PICTURES_AT_ONCE, type PictureStore } from './comment-pictures.ts';
import { artifactId } from './coordinator-artifacts.ts';
import { mentionedAtStart } from './coordinator-refs.ts';
import type { ThreadEntry } from './coordinator-thread.ts';
import { dayLabel, formatClock } from './format.ts';
import { isBlank } from './forms.ts';

// The user's comments on an Artifact's version (kb/plans/2026-12-21-worker-questions-and-artifact-loop/
// pointed-messages.md and artifact-review.md): 整体意见 on the whole file, 批注, each a passage selected in the
// viewer and what the user says of it, in the main file or in a Markdown file that came along with it, on an
// acceptance page what they say of one of its items, and 标注, each a place marked on a web page or a picture
// (kb/plans/2026-12-23-viewer-annotation/index.md). With them stands what the user decided of the version, LGTM or
// shelving it (kb/plans/2026-12-23-review-together/index.md): pressing either is only noted. Until they are sent they are
// drafts in this device's browser, by Coordinator and version. Sent, they are part of a message of the user's in the
// Thread, and the Server lists the comments of a version.
// A message cancelled before anyone was given it puts them back among the drafts. Never part of an answer: an
// Artifact is reviewed, a Question is answered. What the user does with a file: lib/coordinator-reviews.ts.

/** What a comment says: words, pictures, or both. */
export interface CommentBody {
  text: string;
  pictures: readonly DraftPicture[];
}

export const bodyOf = ({ text, pictures = [] }: { text: string; pictures?: readonly DraftPicture[] }): CommentBody => ({
  text,
  pictures,
});

export const saysNothing = ({ text, pictures }: CommentBody) => isBlank(text) && pictures.length === 0;

/** A passage and what the user says of it. The offsets count the text as drawn (lib/annotation-text.ts). */
export interface DraftAnnotation {
  id: string;
  quote: string;
  start: number;
  end: number;
  text: string;
  /** The file of the version it is in, by its path there (`plan/index.md`); without it, the main one. */
  file?: string;
  pictures?: readonly DraftPicture[];
}

/** What the user says of one item (`C5`) of an acceptance page. */
export interface DraftItem {
  id: string;
  item: string;
  text: string;
  pictures?: readonly DraftPicture[];
}

/** A place marked on a web page or a picture, and what the user says of it. */
export interface DraftMark {
  id: string;
  spot: Omit<CoordinatorSpot, 'shot'>;
  /** Finds the element on the web page again. Without it the mark is on a picture, or was sent from another device. */
  anchor?: Anchor;
  /** What was drawn there: on a web page from the element's top left corner in CSS pixels, on a picture as shares of it. */
  strokes: readonly Stroke[];
  /** The picture of the place, with what was drawn on it; null: none could be taken. */
  shot: DraftPicture | null;
  /** Something of the page could not be read for the shot, which may look different. */
  partial?: boolean;
  text: string;
  pictures?: readonly DraftPicture[];
}

/** What only this device knows of a mark that was sent: where on the page it is, and what was drawn there. */
type Marked = Pick<DraftMark, 'anchor' | 'strokes' | 'partial'>;

/** What the user decided of a version. */
export type Verdict = CoordinatorMessageReview['verdict'];

/** What a version has that is not sent, in the order it was written. */
export interface AnnotationDraft {
  /** Pressed and not sent; null: neither is. */
  verdict: Verdict | null;
  /** What goes along with shelving it. */
  why: string;
  annotations: readonly DraftAnnotation[];
  /** Only on an acceptance page, which has no passages. */
  items: readonly DraftItem[];
  marks: readonly DraftMark[];
  /** What the user says of the whole file; it may stay empty. */
  words: string;
  /** Those that go with these words. */
  wordPictures: readonly DraftPicture[];
  /** Where the passages of the messages sent from this device begin, by the message: a quote alone may occur twice. */
  placed: Readonly<Record<number, readonly number[]>>;
  /** The same of the marks. */
  marked: Readonly<Record<number, readonly Marked[]>>;
  /** The cancelled messages whose comments were put back: each of them once. */
  back: readonly number[];
  sending: boolean;
  /** Why the last send did not go, until something is changed or sent again. */
  failure: string | null;
}

const NO_DRAFT: AnnotationDraft = {
  verdict: null,
  why: '',
  annotations: [],
  items: [],
  marks: [],
  words: '',
  wordPictures: [],
  placed: {},
  marked: {},
  back: [],
  sending: false,
  failure: null,
};

/** The Server's limits (packages/coordinator src/components/message-refs.ts). */
export const QUOTE_LIMIT = 2000;
export const TEXT_LIMIT = 8192;
const SENT_AT_ONCE = 50;

/** The main file's first, then file by file; in each as they stand in the text, of two that begin together the longer. */
export function inTextOrder<T extends { start: number; end: number; file?: string }>(annotations: readonly T[]): T[] {
  return annotations.toSorted((a, b) => {
    const [one = '', other = ''] = [a.file, b.file];
    return one === other ? a.start - b.start || b.end - a.end : one < other ? -1 : 1;
  });
}

/** Those of each file together, in the order they are given; `file` undefined: the main one. */
export function byFile<T extends { file?: string }>(
  annotations: readonly T[],
): { file: string | undefined; annotations: T[] }[] {
  return Array.from(
    Map.groupBy(annotations, ({ file }) => file),
    ([file, annotations]) => ({ file, annotations }),
  );
}

/** What is said of one version, and what was decided of it. */
export interface Going {
  artifact: string;
  /** On the whole file; of one shelved, what goes along with that. */
  words: string;
  wordPictures: readonly DraftPicture[];
  annotations: readonly DraftAnnotation[];
  items: readonly DraftItem[];
  marks: readonly DraftMark[];
  verdict: Verdict | null;
}

type Comments = Pick<AnnotationDraft, 'words' | 'wordPictures' | 'annotations' | 'items' | 'marks'>;

/** 「3 条意见」: what is said of the whole file is one, in words or pictures; so is each annotation, item said of, and mark. */
export function commentCount({ words, wordPictures, annotations, items, marks }: Comments): number {
  return annotations.length + items.length + marks.length + (isBlank(words) && wordPictures.length === 0 ? 0 : 1);
}

type Pictured = DraftAnnotation | DraftItem | DraftMark;

/** The pictures of a comment, in the order they go: of a mark the shot first. */
export const picturesWith = (comment: Pictured): readonly DraftPicture[] => [
  ...('shot' in comment && comment.shot ? [comment.shot] : []),
  ...(comment.pictures ?? []),
];

type Written = Comments & Pick<AnnotationDraft, 'verdict' | 'why'>;

/** Something was done with the version, and is not sent. */
export const isHandled = (draft: Written) => draft.verdict !== null || commentCount(draft) > 0;

/** 「LGTM，1 条意见」: what was done with a version, on its tab, in Review and before the viewer closes; '' for nothing. */
export function didWords(draft: Written): string {
  if (draft.verdict === 'shelved') return '搁置';
  const count = commentCount(draft);
  return [draft.verdict === 'lgtm' && 'LGTM', count > 0 && `${count} 条意见`].filter(Boolean).join('，');
}

/** All a version would send: shelved, only what goes along with that; what was written on it stays. */
function allOf({ artifact, words, wordPictures, annotations, items, marks, verdict, why }: { artifact: string } & Written): Going {
  if (verdict === 'shelved')
    return { artifact, verdict, words: isBlank(why) ? '' : why, wordPictures: [], items: [], marks: [], annotations: [] };
  const whole = isBlank(words) ? '' : words;
  return { artifact, verdict, words: whole, wordPictures, items, marks, annotations: inTextOrder(annotations) };
}

/** What a message has room for. */
interface Room {
  comments: number;
  pictures: number;
}

const WHOLE_ROOM: Room = { comments: SENT_AT_ONCE, pictures: PICTURES_AT_ONCE };
const sizeOf = (going: Going): Room => ({ comments: commentCount(going), pictures: commentPictures([going]).length });

/** As much of it as there is room for, up to the first comment there is none for. */
function cutTo({ comments, pictures }: Room, all: Going): Going {
  const wordPictures = all.wordPictures.slice(0, pictures);
  let left: Room = {
    comments: comments - (all.words || wordPictures.length > 0 ? 1 : 0),
    pictures: pictures - wordPictures.length,
  };
  const taken = <T extends Pictured>(these: readonly T[]): T[] =>
    these.filter((each) => {
      const its = picturesWith(each).length;
      const fits = left.comments > 0 && its <= left.pictures;
      left = fits ? { comments: left.comments - 1, pictures: left.pictures - its } : { comments: 0, pictures: 0 };
      return fits;
    });
  const [items, marks] = [taken(all.items), taken(all.marks)];
  return { ...all, wordPictures, items, marks, annotations: taken(all.annotations) };
}

/**
 * What goes when these versions are sent together. A message takes so many comments and so many pictures: a version goes
 * whole or waits for the next one, but for one with more than a message takes, which goes in parts.
 */
export function goingNow(versions: readonly ({ artifact: string } & Written)[]): Going[] {
  let room = WHOLE_ROOM;
  return versions.flatMap((version) => {
    if (!isHandled(version)) return [];
    const all = allOf(version);
    const needs = sizeOf(all);
    const fits = needs.comments <= room.comments && needs.pictures <= room.pictures;
    if (!fits && room.comments < SENT_AT_ONCE) return [];
    const going = cutTo(room, all);
    const took = sizeOf(going);
    room = { comments: room.comments - took.comments, pictures: room.pictures - took.pictures };
    return [going];
  });
}

/** How many comments of a version stay behind when this much of it goes. */
export function commentsLeft(draft: Written, going: Going): number {
  if (draft.verdict === 'shelved') return 0;
  const cut = draft.wordPictures.length > going.wordPictures.length ? 1 : 0;
  return commentCount(draft) - commentCount(going) + cut;
}

/** Why what a version would send is held: the first of its comments that cannot go, or the words shelving it. */
export function draftHold({ verdict, words, why, items, marks, annotations }: Written): string | undefined {
  if (verdict === 'shelved') return annotationHold(why, '附的话');
  const parts = [...items, ...marks, ...annotations].map(commentHold);
  return [annotationHold(words), ...parts].find((hold) => hold !== undefined);
}

/** Why a comment that is kept cannot be sent: it was kept as the viewer was left with it half written. */
export const commentHold = (comment: Pictured): string | undefined =>
  'quote' in comment ? (quoteHold(comment.quote, 0) ?? textHold(comment.text)) : itemHold(comment.text);

/** Why nothing can be written on the passage selected; undefined when it can. `waiting`: how many are not sent. */
export function quoteHold(quote: string, waiting: number): string | undefined {
  if (quote.length > QUOTE_LIMIT)
    return `选中了 ${quote.length.toLocaleString('en-US')} 个字，一条批注最多引 ${QUOTE_LIMIT.toLocaleString('en-US')} 个字。选短一些再写，或者分成两条`;
  if (waiting >= SENT_AT_ONCE) return `一次最多发 ${SENT_AT_ONCE} 条意见，没发的已经有 ${waiting} 条。先发出去再写`;
  return undefined;
}

/** Why the words of an annotation cannot be saved, besides being blank; undefined when nothing holds them. */
export function textHold(text: string): string | undefined {
  if (text.length <= TEXT_LIMIT) return undefined;
  return `写了 ${text.length.toLocaleString('en-US')} 个字，一条批注最多 ${TEXT_LIMIT.toLocaleString('en-US')} 个字`;
}

/** Why words on the whole file, or said as one is shelved, cannot be sent; undefined when nothing holds them. */
export function annotationHold(words: string, kind = '整体意见'): string | undefined {
  const name = mentionedAtStart(words);
  if (name) return `意见只发给 Coordinator。要直接对 ${name} 说，请另发一条消息`;
  if (words.length <= TEXT_LIMIT) return undefined;
  return `写了 ${words.length.toLocaleString('en-US')} 个字，${kind}最多 ${TEXT_LIMIT.toLocaleString('en-US')} 个字`;
}

/** Why words on an item, or a mark, cannot be saved: with no quote before them, an opening @name reads as said to that Worker. */
export const itemHold = (text: string) => annotationHold(text, '一条意见');

/**
 * What goes with the message: of each version the words on the whole of it, on its items, its marks, then each passage
 * as selected.
 * `images` counts through `commentPictures`.
 */
export function commentRefs(going: readonly Going[]): CoordinatorRef[] {
  let count = 0;
  const images = (pictures: readonly DraftPicture[] = []) =>
    pictures.length > 0 ? { images: pictures.map(() => count++) } : {};
  return going.flatMap(({ artifact, words, wordPictures, items, marks, annotations }) => [
    ...(isBlank(words) && wordPictures.length === 0 ? [] : [{ to: artifact, text: words, ...images(wordPictures) }]),
    ...items.map(({ item, text, pictures }) => ({ to: artifact, item, text, ...images(pictures) })),
    ...marks.map(({ spot, shot, text, pictures }) => ({
      to: artifact,
      spot: { ...spot, shot: shot ? count++ : null },
      text,
      ...images(pictures),
    })),
    ...annotations.map(({ file, quote, text, pictures }) => ({
      to: artifact,
      ...(file && { file }),
      quote,
      text,
      ...images(pictures),
    })),
  ]);
}

/** The pictures of these comments, in the order of `commentRefs`: the message's attachments. */
export function commentPictures(going: readonly Omit<Comments, 'words'>[]): DraftPicture[] {
  return going.flatMap(({ wordPictures, items, marks, annotations }) => [
    ...wordPictures,
    ...[...items, ...marks, ...annotations].flatMap(picturesWith),
  ]);
}

type Comment = Extract<CoordinatorRef, { text: string }>;
type Passage = Extract<Comment, { quote: string }>;
type OnItem = Extract<Comment, { item: string }>;
type OnSpot = Extract<Comment, { spot: CoordinatorSpot }>;

/** What a message says of one version, in the order it says it. */
interface Said {
  passages: Passage[];
  items: OnItem[];
  marks: OnSpot[];
  whole: Comment[];
}

/** The pictures that go with a comment of this message, but for the shot of a mark. */
export function refPictures(entry: Pick<ThreadEntry, 'attachments'>, { images = [] }: Pick<Comment, 'images'>): CoordinatorAttachment[] {
  return images.flatMap((at) => entry.attachments?.[at] ?? []);
}

/** The place a comment of this message is on, with the picture taken of it; null: it is on no place marked. */
export function refSpot(entry: Pick<ThreadEntry, 'attachments'>, ref: Comment): CoordinatorShownSpot | null {
  if (!('spot' in ref)) return null;
  const { shot } = ref.spot;
  return { ...ref.spot, shot: shot === null ? null : (entry.attachments?.[shot] ?? null) };
}

/** Which of the message's files a comment has: of a mark the shot first. */
export const filesOf = (ref: Comment): number[] => [
  ...('spot' in ref && ref.spot.shot !== null ? [ref.spot.shot] : []),
  ...(ref.images ?? []),
];

/** The files of a message that go with none of its comments. */
export function looseFiles(entry: ThreadEntry): CoordinatorAttachment[] {
  const refs = entry.kind === 'user.message' ? (entry.content.refs ?? []) : [];
  const used = new Set(refs.flatMap((ref) => ('text' in ref ? filesOf(ref) : [])));
  return (entry.attachments ?? []).filter((_, at) => !used.has(at));
}

function commentsOf(entry: ThreadEntry): Map<string, Said> {
  const refs = entry.kind === 'user.message' ? (entry.content.refs ?? []) : [];
  const said = Map.groupBy(
    refs.filter((ref) => 'text' in ref),
    ({ to }) => to,
  );
  return new Map(
    Array.from(said, ([artifact, held]) => [
      artifact,
      {
        passages: held.filter((ref) => 'quote' in ref),
        items: held.filter((ref) => 'item' in ref),
        marks: held.filter((ref) => 'spot' in ref),
        whole: held.filter((ref) => !('quote' in ref) && !('item' in ref) && !('spot' in ref)),
      },
    ]),
  );
}

/** What a message says of one version. */
export interface PointedComments {
  artifact: string;
  /** 「提了 N 条意见」. */
  count: number;
  /** How many of them are on a part of it: a passage, an item of a page, or a place marked. */
  parts: number;
  /** Those on the whole file, which the message shows in full. */
  whole: string[];
  /** Those of all of them, the shots of what was marked among them. */
  pictures: CoordinatorAttachment[];
}

/** What a message says of each version, and decides of it; a version only decided on is there too. */
function saidOf(entry: ThreadEntry): [artifact: string, said: Said, verdict: Verdict | null][] {
  const comments = commentsOf(entry);
  const review = entry.kind === 'user.message' ? (entry.content.review ?? []) : [];
  const verdicts = new Map(review.map(({ artifact, verdict }) => [artifact, verdict]));
  return [...new Set([...comments.keys(), ...verdicts.keys()])].map((artifact) => [
    artifact,
    comments.get(artifact) ?? { passages: [], items: [], marks: [], whole: [] },
    verdicts.get(artifact) ?? null,
  ]);
}

/** The versions a message comments on. */
export function pointedComments(entry: ThreadEntry): PointedComments[] {
  return Array.from(commentsOf(entry), ([artifact, { passages, items, marks, whole }]) => {
    const parts = passages.length + items.length + marks.length;
    const pictures = [...whole, ...items, ...marks, ...passages].flatMap((ref) =>
      filesOf(ref).flatMap((at) => entry.attachments?.[at] ?? []),
    );
    return { artifact, count: parts + whole.length, parts, whole: whole.map(({ text }) => text), pictures };
  });
}

/** 「给 A3-2 搜索接口的 plan 提了 3 条意见」. */
export function annotatedWords({ artifact, count }: { artifact: string; count: number }, title?: string): string {
  return `给 ${artifact}${title ? ` ${title} ` : ' '}提了 ${count} 条意见`;
}

/** The comments of one message on a version. */
export interface SentGroup {
  entry: number;
  at: string;
  /** Those on the whole file; they mark no passage. */
  whole: readonly SentComment[];
  /** Those on an item of an acceptance page. */
  items: readonly (SentComment & { item: string })[];
  marks: readonly SentMark[];
  annotations: readonly (SentComment & { quote: string; file?: string })[];
}

export type SentMark = SentComment & { spot: CoordinatorShownSpot };

interface SentComment {
  id: string;
  text: string;
  images?: readonly CoordinatorAttachment[];
}

/** What was sent of a version, by message, the latest first; those of a message in the order they went. */
export function sentGroups(sent: CoordinatorArtifactAnnotationsResponse['annotations']): SentGroup[] {
  const said = ({ text, images }: (typeof sent)[number]) => ({ text, ...(images.length > 0 && { images }) });
  return Array.from(
    Map.groupBy(sent, ({ entry }) => entry),
    ([entry, held]) => ({
      entry,
      at: held[0]!.at,
      whole: held
        .filter(({ quote, item, spot }) => quote === null && item === null && spot === null)
        .map((each, n) => ({ id: `${entry}-whole-${n}`, ...said(each) })),
      items: held
        .flatMap((each) => (each.item === null ? [] : [{ item: each.item, ...said(each) }]))
        .map((each, n) => ({ id: `${entry}-item-${n}`, ...each })),
      marks: held
        .flatMap((each) => (each.spot === null ? [] : [{ spot: each.spot, ...said(each) }]))
        .map((each, n) => ({ id: `${entry}-mark-${n}`, ...each })),
      annotations: held
        .flatMap((each) =>
          each.quote === null ? [] : [{ quote: each.quote, ...said(each), ...(each.file && { file: each.file }) }],
        )
        .map((each, n) => ({ id: `${entry}-${n}`, ...each })),
    }),
  ).sort((a, b) => b.entry - a.entry);
}

const JUST_MS = 60_000;

/** 「今天 11:15 发给 Coordinator」. */
export function sentLabel(at: string, now: Date): string {
  const date = new Date(at);
  const when = +now - +date < JUST_MS ? '刚才' : `${dayLabel(date, now)} ${formatClock(at)} `;
  return `${when}发给 Coordinator`;
}

/** Where an annotation is marked in the text. */
export interface Placed {
  id: string;
  quote: string;
  start: number;
  end: number;
}

/**
 * Where the text of one `file` says what was sent of it; one it does not say is left out. The Server keeps the quotes alone: where
 * one occurs twice, this device goes by where it was when it was sent (`placed`), another by the order, in which the
 * passages of a message went as they stand in the text.
 */
export function placeSent(
  groups: readonly SentGroup[],
  placed: AnnotationDraft['placed'],
  text: string,
  file?: string,
): Placed[] {
  return groups.flatMap(({ entry, annotations }) => {
    let from = 0;
    return annotations.flatMap(({ id, quote, file: its }, n) => {
      if (its !== file) return [];
      const near = placed[entry]?.[n] ?? Math.max(text.indexOf(quote, from), 0);
      const found = placeDrafts([{ id, quote, start: near, end: near + quote.length }], text);
      from = found[0]?.start ?? from;
      return found;
    });
  });
}

/** Where the text says what the drafts were written on, now: it may be drawn another way since. */
export function placeDrafts(annotations: readonly Placed[], text: string): Placed[] {
  const found = reanchor(
    annotations.map(({ id, quote, start, end }) => ({ id, quote, start, end })),
    text,
  );
  return found.annotations.filter(({ id }) => !found.unplaced.includes(id));
}

/** 「LGTM 和 1 条意见没发」; null for nothing. `old`: the file has a newer version, so a verdict on this one never goes. */
function unsentWords(draft: AnnotationDraft, old: boolean): string | null {
  const verdict = old ? null : draft.verdict;
  if (verdict === 'shelved') return '搁置没发';
  const count = commentCount(draft);
  if (count === 0) return verdict && 'LGTM 没发';
  return `${verdict ? 'LGTM 和 ' : ''}${count} 条意见没发`;
}

/**
 * What a file's tag says of what was done with it and not sent, and the version it was done on: the latest of
 * `versions` (the latest first) that has any. One older than the latest is named. A version whose content was
 * cleared cannot be opened to send it. `old`: the first of them is not the file's latest.
 */
export function unsentOf(
  versions: readonly CoordinatorArtifact[],
  draft: (id: string) => AnnotationDraft,
  old = false,
): { artifact: CoordinatorArtifact; words: string } | null {
  for (const artifact of versions) {
    const latest = artifact === versions[0];
    const words = artifact.clearedAt === null ? unsentWords(draft(artifactId(artifact)), old || !latest) : null;
    if (words) return { artifact, words: latest ? words : `${artifactId(artifact)} 上 ${words}` };
  }
  return null;
}

/** What is back from a cancelled message, and not sent again or taken off yet. */
export interface TakenBack {
  lgtm: number;
  shelved: number;
  comments: number;
}

/** 「LGTM 和 2 条意见」, back from these messages; null when nothing is. */
export function backWords(back: readonly TakenBack[]): string | null {
  const sum = (of: keyof TakenBack) => back.reduce((total, each) => total + each[of], 0);
  const [lgtm, shelved, comments] = [sum('lgtm'), sum('shelved'), sum('comments')];
  const words = [
    lgtm > 0 && (lgtm > 1 ? `${lgtm} 个 LGTM` : 'LGTM'),
    shelved > 0 && (shelved > 1 ? `${shelved} 个搁置` : '搁置'),
    comments > 0 && `${comments} 条意见`,
  ].filter((each) => each !== false);
  if (words.length < 2) return words[0] ?? null;
  const last = words.pop()!;
  // A space only where one of them ends in Latin letters.
  const join = words.at(-1)!.endsWith('LGTM') ? ' 和 ' : '和 ';
  return `${words.join('、')}${join}${last}`;
}

/** Whether the list stands beside the text: one choice for every Artifact, in this browser. */
export const ANNOTATION_PANEL_KEY = 'vibench.annotations.panel.v1';

/** `window`: only reaching for `localStorage` already throws where the browser forbids it. */
type Page = { readonly localStorage: Pick<Storage, 'getItem' | 'setItem'> };

export function readPanelOpen(page: Page): boolean {
  return attempt(() => page.localStorage.getItem(ANNOTATION_PANEL_KEY)) === 'true';
}

export function keepPanelOpen(page: Page, open: boolean): void {
  // Without storage the choice holds on this page only.
  attempt(() => page.localStorage.setItem(ANNOTATION_PANEL_KEY, String(open)));
}

export const ANNOTATION_DRAFTS_KEY = 'vibench.annotations.v1';

type Kept = Omit<AnnotationDraft, 'sending' | 'failure'>;
type Versions = Readonly<Record<string, AnnotationDraft>>;
type All = Readonly<Record<string, Versions>>;

export interface AnnotationDrafts {
  /** Reads what this browser keeps for a host, and follows its other tabs. */
  start(scope: string): void;
  get(id: string, artifact: string): AnnotationDraft;
  add(id: string, artifact: string, annotation: DraftAnnotation): void;
  addItem(id: string, artifact: string, said: DraftItem): void;
  addMark(id: string, artifact: string, mark: DraftMark): void;
  /** Puts the mark in place of the one with its ID. */
  changeMark(id: string, artifact: string, mark: DraftMark): void;
  /** Of an annotation, a mark, or of what is said of an item. Without `pictures` those it has stay. */
  edit(id: string, artifact: string, comment: string, text: string, pictures?: readonly DraftPicture[]): void;
  remove(id: string, artifact: string, comment: string): void;
  /** Changes the words on the whole file. */
  write(id: string, artifact: string, words: string): void;
  /** Changes the pictures that go with them. */
  writePictures(
    id: string,
    artifact: string,
    change: (pictures: readonly DraftPicture[]) => readonly DraftPicture[],
  ): void;
  /** Notes LGTM or shelving, in place of what was noted before; null takes it off. Nothing is sent. */
  decide(id: string, artifact: string, verdict: Verdict | null, why?: string): void;
  /**
   * Sends what these versions have (`goingNow`) through `deliver` in one message, unless there is nothing, the words of
   * one are held (`draftHold`) or one of them waits for the answer of a send. What went leaves the drafts once `deliver`
   * has the message it became; until then, and when it fails (`failed` says why), everything stays. Whether it went.
   */
  send(
    id: string,
    artifacts: readonly string[],
    deliver: (going: Going[]) => Promise<{ seq: number }>,
    options?: { failed?: (error: unknown) => string },
  ): Promise<boolean>;
  /**
   * Puts what a cancelled message said of Artifacts back, beside what was written since, its words on the whole file
   * before those written since, and what it decided, unless something else was since. Told twice (two tabs), it does so
   * once.
   */
  takeBack(id: string, entry: ThreadEntry): void;
  /** What of that is not sent again or deleted yet. */
  takenBack(id: string, entry: ThreadEntry): TakenBack;
  /** Forgets every draft kept for this host: another account or host. */
  clear(): void;
  /** False when the browser refused to keep the last change: it is on this page only. */
  kept(): boolean;
  subscribe(listener: () => void): () => void;
}

/** The ID of the nth annotation, or comment on an item, taken back from a message. */
const backId = (seq: number, n: number) => `back-${seq}-${n}`;
const itemBackId = (seq: number, n: number) => `back-${seq}-item-${n}`;
const markBackId = (seq: number, n: number) => `back-${seq}-mark-${n}`;
const wholeBackId = (seq: number, n: number) => `back-${seq}-whole-${n}`;

/** A picture taken back with a message: the host has it. */
const pictureBack = ({ fileId, name, mime, width, height }: CoordinatorAttachment, id: string): DraftPicture => ({
  id,
  name,
  width,
  height,
  from: { file: fileId, mime },
});

/** Of the pictures of the comment `comment`, taken back from the message `entry`. */
const picturesBack = (entry: ThreadEntry, ref: Comment, comment: string): DraftPicture[] =>
  refPictures(entry, ref).map((picture, n) => pictureBack(picture, `${comment}-picture-${n}`));

const some = (pictures: readonly DraftPicture[]) => (pictures.length > 0 ? { pictures } : {});

/** The nth mark of the message, taken back. `known`: what this device kept of it. */
function markBack(entry: ThreadEntry, ref: OnSpot, n: number, known: Marked = { strokes: [] }): DraftMark {
  const id = markBackId(entry.seq, n);
  const { shot, ...spot } = ref.spot;
  const its = shot === null ? undefined : entry.attachments?.[shot];
  const back = its ? pictureBack(its, `${id}-shot`) : null;
  return { id, spot, ...known, shot: back, text: ref.text, ...some(picturesBack(entry, ref, id)) };
}

/** The draft with what the message `entry` said of its version, and decided of it, back in it. */
function withBack(
  draft: AnnotationDraft,
  entry: ThreadEntry,
  { passages, items, marks, whole: told }: Said,
  verdict: Verdict | null,
): AnnotationDraft {
  const { seq } = entry;
  if (draft.back.includes(seq)) return draft;
  // What was said of the whole file as it was shelved went along with that.
  const said = told.map(({ text }) => text).filter((text) => !isBlank(text));
  const [whole, why] = verdict === 'shelved' ? [[], said.join('\n')] : [said, ''];
  const decided = draft.verdict === null && verdict !== null ? { verdict, why } : {};
  // Sent from another device, nothing says where they were: in the order they went, found again by their quotes.
  const { [seq]: starts, ...placed } = draft.placed;
  const { [seq]: known, ...marked } = draft.marked;
  const annotations = passages.map((ref, n) => {
    const { quote, text, file } = ref;
    const start = starts?.[n] ?? n;
    const id = backId(seq, n);
    const pictures = some(picturesBack(entry, ref, id));
    return { id, quote, start, end: start + quote.length, text, ...(file && { file }), ...pictures };
  });
  return {
    ...draft,
    ...decided,
    annotations: [...annotations, ...draft.annotations],
    items: [
      ...items.map((ref, n) => {
        const id = itemBackId(seq, n);
        return { id, item: ref.item, text: ref.text, ...some(picturesBack(entry, ref, id)) };
      }),
      ...draft.items,
    ],
    marks: [...marks.map((ref, n) => markBack(entry, ref, n, known?.[n])), ...draft.marks],
    words: [...whole, draft.words].filter((each) => !isBlank(each)).join('\n'),
    wordPictures: [...told.flatMap((ref, n) => picturesBack(entry, ref, wholeBackId(seq, n))), ...draft.wordPictures],
    placed,
    marked,
    back: [...draft.back, seq],
    failure: null,
  };
}

/** The draft with what the message `seq` took of it gone; what was written, or decided, since stays. */
function without(held: AnnotationDraft, seq: number, went: Going | undefined): AnnotationDraft {
  if (!went) return held;
  const shelved = went.verdict === 'shelved';
  const same = held.verdict === went.verdict && (!shelved || held.why === went.words || isBlank(held.why + went.words));
  const draft = same ? { ...held, verdict: null, why: '' } : held;
  if (shelved) return draft;
  const gone = new Set([...went.annotations, ...went.items, ...went.marks, ...went.wordPictures].map(({ id }) => id));
  return {
    ...draft,
    annotations: draft.annotations.filter(({ id }) => !gone.has(id)),
    items: draft.items.filter(({ id }) => !gone.has(id)),
    marks: draft.marks.filter(({ id }) => !gone.has(id)),
    words: draft.words === went.words ? '' : draft.words,
    wordPictures: draft.wordPictures.filter(({ id }) => !gone.has(id)),
    placed: went.annotations.length > 0 ? { ...draft.placed, [seq]: went.annotations.map(({ start }) => start) } : draft.placed,
    marked: went.marks.length > 0 ? { ...draft.marked, [seq]: went.marks.map(markedOf) } : draft.marked,
  };
}

const markedOf = ({ anchor, strokes, partial }: DraftMark): Marked => ({
  ...(anchor && { anchor }),
  strokes,
  ...(partial && { partial }),
});

type StorageAccess = () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;

/** Every picture this browser keeps for these drafts. */
const picturesIn = (all: All): Set<string> =>
  new Set(
    Object.values(all)
      .flatMap((versions) => commentPictures(Object.values(versions)))
      .flatMap(({ id, from }) => (from ? [] : [id])),
  );

/** `pictures`: told of those no comment has any more. */
export function createAnnotationDrafts(
  storage: StorageAccess,
  pictures?: { [Told in 'drop' | 'sweep' | 'clear']: (...of: Parameters<PictureStore[Told]>) => unknown },
): AnnotationDrafts {
  let key = `${ANNOTATION_DRAFTS_KEY}:local`;
  let all: All = {};
  let kept = true;
  /** How many times the drafts were cleared or another host's read: which of them a send's answer belongs to. */
  let clears = 0;
  let unfollow: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const get = (id: string, artifact: string) => all[id]?.[artifact] ?? NO_DRAFT;
  // Another tab writes the same item: each change starts from what is kept now, unless it could not be kept.
  const latest = () =>
    kept
      ? readDrafts(
          attempt(() => storage()?.getItem(key)),
          all,
        )
      : all;
  const change = (id: string, artifact: string, next: (draft: AnnotationDraft) => AnnotationDraft) => {
    const held = latest();
    const before = held[id]?.[artifact] ?? NO_DRAFT;
    all = { ...held, [id]: { ...held[id], [artifact]: next(before) } };
    kept =
      attempt(() => {
        const store = storage();
        store?.setItem(key, writeDrafts(all));
        return store !== undefined;
      }) ?? false;
    const has = picturesIn(all);
    const gone = commentPictures([before]).flatMap(({ id, from }) => (from || has.has(id) ? [] : [id]));
    if (gone.length > 0) pictures?.drop(gone);
    emit();
  };
  const receive = (text: string | null) => {
    all = readDrafts(text, all);
    emit();
  };
  return {
    start: (scope) => {
      clears += 1;
      unfollow?.();
      key = `${ANNOTATION_DRAFTS_KEY}:${scope}`;
      all = {};
      kept = true;
      receive(attempt(() => storage()?.getItem(key)) ?? null);
      pictures?.sweep(picturesIn(all));
      if (typeof window === 'undefined') return;
      const changed = (event: StorageEvent) => event.key === key && receive(event.newValue);
      window.addEventListener('storage', changed);
      unfollow = () => window.removeEventListener('storage', changed);
    },
    get,
    add: (id, artifact, annotation) =>
      change(id, artifact, (draft) => ({
        ...draft,
        annotations: [...draft.annotations, annotation],
        failure: null,
      })),
    addItem: (id, artifact, said) =>
      change(id, artifact, (draft) => ({ ...draft, items: [...draft.items, said], failure: null })),
    addMark: (id, artifact, mark) =>
      change(id, artifact, (draft) => ({ ...draft, marks: [...draft.marks, mark], failure: null })),
    changeMark: (id, artifact, mark) =>
      change(id, artifact, (draft) => ({
        ...draft,
        marks: draft.marks.map((held) => (held.id === mark.id ? mark : held)),
        failure: null,
      })),
    edit: (id, artifact, comment, text, pictures) => {
      const edited = <T extends Pictured>(held: T): T => {
        if (held.id !== comment) return held;
        const { pictures: had = [], ...rest } = held;
        return { ...rest, text, ...some(pictures ?? had) } as T;
      };
      change(id, artifact, (draft) => ({
        ...draft,
        annotations: draft.annotations.map(edited),
        items: draft.items.map(edited),
        marks: draft.marks.map(edited),
        failure: null,
      }));
    },
    remove: (id, artifact, comment) =>
      change(id, artifact, (draft) => ({
        ...draft,
        annotations: draft.annotations.filter((held) => held.id !== comment),
        items: draft.items.filter((held) => held.id !== comment),
        marks: draft.marks.filter((held) => held.id !== comment),
        failure: null,
      })),
    write: (id, artifact, words) => change(id, artifact, (draft) => ({ ...draft, words, failure: null })),
    writePictures: (id, artifact, next) =>
      change(id, artifact, (draft) => ({ ...draft, wordPictures: next(draft.wordPictures), failure: null })),
    decide: (id, artifact, verdict, why = '') =>
      change(id, artifact, (draft) => ({ ...draft, verdict, why, failure: null })),
    send: async (id, artifacts, deliver, { failed = String } = {}) => {
      const versions = artifacts.map((artifact) => ({ artifact, ...get(id, artifact) }));
      const going = goingNow(versions);
      if (going.length === 0) return false;
      if (versions.some((version) => version.sending || draftHold(version))) return false;
      const each = (next: (draft: AnnotationDraft, artifact: string) => AnnotationDraft) => {
        for (const artifact of artifacts) change(id, artifact, (draft) => next(draft, artifact));
      };
      const sentAfter = clears;
      each((draft) => ({ ...draft, sending: true, failure: null }));
      try {
        const { seq } = await deliver(going);
        if (clears !== sentAfter) return true;
        each((draft, artifact) => ({
          ...without(
            draft,
            seq,
            going.find((went) => went.artifact === artifact),
          ),
          sending: false,
          failure: null,
        }));
        return true;
      } catch (error) {
        if (clears === sentAfter) each((draft) => ({ ...draft, sending: false, failure: failed(error) }));
        return false;
      }
    },
    takeBack: (id, entry) => {
      // Sent before 整体意见 there was, what was said along is the message's own text.
      let along = entry.kind === 'user.message' ? entry.content.text : '';
      for (const [artifact, said, verdict] of saidOf(entry)) {
        const whole = [...(isBlank(along) ? [] : [{ to: artifact, text: along }]), ...said.whole];
        change(id, artifact, (draft) => withBack(draft, entry, { ...said, whole }, verdict));
        along = '';
      }
    },
    takenBack: (id, entry) => {
      const taken: TakenBack = { lgtm: 0, shelved: 0, comments: 0 };
      for (const [artifact, { passages, items: said, marks: spots, whole }, verdict] of saidOf(entry)) {
        const { annotations, items, marks, words, wordPictures, back, verdict: now } = get(id, artifact);
        if (!back.includes(entry.seq)) continue;
        if (verdict !== null && now === verdict) taken[verdict] += 1;
        const ids = new Set([
          ...passages.map((_, n) => backId(entry.seq, n)),
          ...said.map((_, n) => itemBackId(entry.seq, n)),
          ...spots.map((_, n) => markBackId(entry.seq, n)),
        ]);
        taken.comments += [...annotations, ...items, ...marks].filter((held) => ids.has(held.id)).length;
        const there = (said: Comment, n: number) =>
          isBlank(said.text)
            ? wordPictures.some((picture) => picture.id.startsWith(`${wholeBackId(entry.seq, n)}-`))
            : words.includes(said.text);
        if (verdict !== 'shelved') taken.comments += whole.filter(there).length;
      }
      return taken;
    },
    clear: () => {
      clears += 1;
      all = {};
      attempt(() => storage()?.removeItem(key));
      pictures?.clear();
      emit();
    },
    kept: () => kept,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Reaching for the storage can itself be refused, and so can writing to it. */
function attempt<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}

function writeDrafts(all: All): string {
  const kept = Object.entries(all).flatMap(([id, versions]) => {
    const held = Object.entries(versions).flatMap(([artifact, { sending: _, failure: __, ...kept }]): [string, Kept][] =>
      isHandled(kept) || kept.back.length > 0 || [kept.placed, kept.marked].some((its) => Object.keys(its).length > 0)
        ? [[artifact, kept]]
        : [],
    );
    return held.length > 0 ? [[id, Object.fromEntries(held)]] : [];
  });
  return JSON.stringify(Object.fromEntries(kept));
}

type Shape = Record<string, unknown>;
const isShape = (value: unknown): value is Shape =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What is kept, whatever is not a draft left out. What only this page knows (a send on its way) comes from `held`. */
function readDrafts(text: string | null | undefined, held: All): All {
  const value: unknown = attempt(() => JSON.parse(text ?? '{}'));
  if (!isShape(value)) return {};
  const versions = (id: string, kept: unknown): Versions =>
    Object.fromEntries(
      Object.entries(isShape(kept) ? kept : {}).map(([artifact, draft]) => [
        artifact,
        readDraft(isShape(draft) ? draft : {}, held[id]?.[artifact]),
      ]),
    );
  return Object.fromEntries(Object.entries(value).map(([id, kept]) => [id, versions(id, kept)]));
}

function readDraft(
  { verdict, why, annotations, items, marks, words, wordPictures, placed, marked, back }: Shape,
  held: AnnotationDraft = NO_DRAFT,
): AnnotationDraft {
  return {
    verdict: verdict === 'lgtm' || verdict === 'shelved' ? verdict : null,
    why: typeof why === 'string' ? why : '',
    annotations: Array.isArray(annotations) ? annotations.filter(isAnnotation).map(readPictured) : [],
    items: Array.isArray(items) ? items.filter(isItem).map(readPictured) : [],
    marks: Array.isArray(marks) ? marks.filter(isMark).map(readPictured) : [],
    words: typeof words === 'string' ? words : '',
    wordPictures: readPictures(wordPictures),
    placed: isShape(placed)
      ? Object.fromEntries(Object.entries(placed).filter((each): each is [string, number[]] => isStarts(each[1])))
      : {},
    marked: isShape(marked)
      ? Object.fromEntries(Object.entries(marked).filter((each): each is [string, Marked[]] => isAllMarked(each[1])))
      : {},
    back: isStarts(back) ? back : [],
    sending: held.sending,
    failure: held.failure,
  };
}

const isStarts = (value: unknown): value is number[] => Array.isArray(value) && value.every(Number.isInteger);

const readPictures = (value: unknown): DraftPicture[] => (Array.isArray(value) ? value.filter(isPicture) : []);

/** A comment as it was kept; before pictures there were none. */
function readPictured<T extends Pictured>({ pictures, ...said }: T): T {
  return { ...said, ...some(readPictures(pictures)) } as T;
}

const isSide = (value: unknown) => value === null || typeof value === 'number';

function isPicture(value: unknown): value is DraftPicture {
  if (!isShape(value) || !isSide(value.width) || !isSide(value.height)) return false;
  const { id, name, from } = value;
  const known = from === undefined || (isShape(from) && typeof from.file === 'string' && typeof from.mime === 'string');
  return known && typeof id === 'string' && typeof name === 'string';
}

function isAnnotation(value: unknown): value is DraftAnnotation {
  if (!isShape(value)) return false;
  const { id, quote, start, end, text, file } = value;
  return (
    (file === undefined || typeof file === 'string') &&
    typeof id === 'string' &&
    typeof quote === 'string' &&
    typeof text === 'string' &&
    Number.isInteger(start) &&
    Number.isInteger(end)
  );
}

function isItem(value: unknown): value is DraftItem {
  return isShape(value) && ['id', 'item', 'text'].every((field) => typeof value[field] === 'string');
}

const isMarked = (value: unknown): value is Marked =>
  isShape(value) &&
  (value.anchor === undefined || isAnchor(value.anchor)) &&
  Array.isArray(value.strokes) &&
  value.strokes.every(isStroke);
const isAllMarked = (value: unknown): value is Marked[] => Array.isArray(value) && value.every(isMarked);

function isMark(value: unknown): value is DraftMark {
  if (!isMarked(value)) return false;
  const { id, text, shot, spot }: Shape = { ...value };
  return (
    typeof id === 'string' && typeof text === 'string' && (shot === null || isPicture(shot)) && isShape(spot) && isBox(spot.rect)
  );
}
