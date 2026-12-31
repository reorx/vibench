import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { annotationDrafts, sendReview } from '@/app/runtime.ts';
import type { CoordinatorArtifact, CoordinatorAttachment, CoordinatorReview } from '@/lib/api/types.ts';
import {
  type AnnotationDraft,
  type Going,
  type Verdict,
  instantReview,
  isHandled,
} from '@/lib/coordinator-annotations.ts';
import { artifactId, newerThan, versionsOf } from '@/lib/coordinator-artifacts.ts';
import { annotationFailure, readFailure, type ReadRefusal, reviewNotOpen } from '@/lib/coordinator-error.ts';
import {
  dealtWords,
  type GroupTitle,
  groupTitle,
  type KindLine,
  kindLine,
  liveDraft,
  nextStep,
  type NextStep,
  nextUndone,
  notOpenWords,
  pressGuard,
  type ReviewActions,
  type ReviewPile,
  type ReviewStanding,
  reviewActions,
  reviewedKind,
  reviewOf,
  reviewPile,
  reviewStanding,
  tabWords,
  type ViewerRow,
} from '@/lib/coordinator-reviews.ts';
import { useStable } from './stable.ts';

/** What of the Coordinator the viewer needs to have its files dealt with, and why these are open; the page has it. */
export interface ReviewContext extends Omit<ViewerRow, 'files'> {
  reviews: readonly CoordinatorReview[];
  tasks: readonly { n: number; status: string }[];
}

/** One file of the row, as the version it has there. */
export interface ReviewTab {
  artifact: CoordinatorArtifact;
  reviewedKind: CoordinatorArtifact['kind'];
  review: CoordinatorReview | null;
  draft: AnnotationDraft;
  /** Where it stands, once nothing done with it is unsent. */
  words: string | null;
  /** The version it has there is what the user is to deal with. */
  waits: boolean;
  shown: boolean;
}

export interface Reviewing {
  review: CoordinatorReview | null;
  actions: ReviewActions;
  result: boolean;
  step: NextStep;
  read: () => void;
  standing: ReviewStanding;
  /** What the file is to the user, and whether that is done; null for a file without a kind. */
  kind: KindLine | null;
  /** What is done with the version shown, and not sent. */
  draft: AnnotationDraft;
  /** What the files are for. */
  title: GroupTitle;
  /** The files opened together; null: there is only the one. */
  tabs: readonly ReviewTab[] | null;
  /** They are what the user was asked to review at once. */
  asked: boolean;
  /** What one press of Send sends, and what is left. */
  pile: ReviewPile;
  /** What was just sent, and what is left. */
  flash: string | null;
  sending: boolean;
  failure: string | null;
  /** For a screen reader: what LGTM noted, and the file it went on to. */
  said: string;
  /** Which way the file shown came in; null: it was opened. */
  way: 'next' | 'prev' | null;
  /** Notes LGTM and goes on to the next file that waits with it, or takes it off. */
  lgtm: () => void;
  shelve: (why: string) => void;
  /** Takes off what was decided. */
  undo: () => void;
  send: () => void;
  /** Shows the file of a tab, as the version it has there, or as this one. */
  go: (index: number, artifact?: string) => void;
  /** Closes the viewer, or asks first when something done is not sent. */
  leave: () => void;
  leaving: boolean;
  /** Not to leave after all. */
  stay: () => void;
}

/** Draws again as the drafts of these versions change. */
function useDraftsOf(id: string, artifacts: readonly string[]): void {
  const held = useRef<readonly AnnotationDraft[]>([]);
  useSyncExternalStore(annotationDrafts.subscribe, () => {
    const next = artifacts.map((artifact) => annotationDrafts.get(id, artifact));
    const same = next.length === held.current.length && next.every((draft, at) => draft === held.current[at]);
    if (!same) held.current = next;
    return held.current;
  });
}

/** Where each file sent stands, until that is read again: it still says that the file waits. */
type Settled = ReadonlyMap<number, { was: CoordinatorReview; now: CoordinatorReview }>;

const settle = (reviews: readonly CoordinatorReview[], settled: Settled) =>
  reviews.map((review) => {
    const held = settled.get(review.n);
    return held?.was === review ? held.now : review;
  });

const idsOf = (files: ReviewPile['going']) =>
  Array.from(Map.groupBy(files, ({ artifact }) => artifact.n).values(), ([first]) => artifactId(first!.artifact));

/**
 * What is done with the files the viewer was opened on. Pressing LGTM or shelving, like writing, is only noted
 * (lib/coordinator-annotations.ts); `send` sends it all. `shown`: the Artifact shown, null for a file nothing can be said
 * of. `keep` saves what is typed in a box still open, and says whether it could; `settled` goes on once the picture of a
 * place just marked is there. `onShow` shows another file, as the version named, or as it is.
 */
export function useReviewing({
  id,
  shown,
  files,
  index,
  list,
  now,
  context,
  ended,
  keep,
  settled: afterShots,
  onShow,
  onClose,
}: {
  id: string;
  shown: CoordinatorArtifact | null;
  files: readonly (CoordinatorArtifact | CoordinatorAttachment)[];
  index: number;
  list: readonly CoordinatorArtifact[];
  now: Date;
  context: ReviewContext;
  ended: boolean;
  keep: () => boolean;
  settled: (run: () => void) => void;
  onShow: (index: number, artifact?: string) => void;
  onClose: () => void;
}): Reviewing | null {
  const { tasks, together, name, question } = context;
  const [settled, setSettled] = useState<Settled>(new Map());
  const reviews = settle(context.reviews, settled);
  const latest = (file: CoordinatorArtifact) => versionsOf(file, list)[0] ?? file;
  const group = !shown
    ? []
    : files.flatMap((file) => ('n' in file ? [file.n === shown.n ? shown : together ? latest(file) : file] : []));
  useDraftsOf(id, [...group, ...group.flatMap((file) => versionsOf(file, list))].map(artifactId));
  const draft = (artifact: string) => annotationDrafts.get(id, artifact);
  const pileOf = (reviews: readonly CoordinatorReview[]) => reviewPile({ group, shown: shown!, reviews, list, draft });

  // A result may still have a decision saved by an older Web. Preserve the shelving note
  // as an editable comment before any editor or send operation reads the raw draft.
  useEffect(() => {
    for (const file of group) {
      if (file.kind !== 'result') continue;
      const key = artifactId(file);
      const old = draft(key);
      if (!old.verdict || old.sending) continue;
      const clean = liveDraft(old, file, { reviews, list });
      annotationDrafts.decide(id, key, null);
      if (clean.words !== old.words) annotationDrafts.write(id, key, clean.words);
    }
  }, [id, group]);

  const [flash, setFlash] = useState<{ on: string; words: string } | null>(null);
  /** The versions of a message that was refused for one of them. */
  const [refused, setRefused] = useState<readonly string[] | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<ReadRefusal | null>(null);
  const [said, setSaid] = useState('');
  const [way, setWay] = useState<Reviewing['way']>(null);
  const [leaving, setLeaving] = useState(false);
  const [guard] = useState(() => pressGuard());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const quiet = () => {
    setFlash(null);
    setReadError(null);
    setRefused(null);
    setSaid('');
  };
  const move = (at: number, way: 'next' | 'prev', artifact = artifactId(group[at]!)) => {
    guard.moved();
    setWay(way);
    afterShots(() => onShow(at, artifact));
  };

  /**
   * To the next of the files to be reviewed together that still waits; with none left the viewer closes, whatever
   * Questions wait. Opened otherwise it closes, whatever waits beside: that was not opened to be dealt with. What there
   * was no room for keeps it where it is, for another press of Send.
   */
  const onward = useStable((sent: ReviewPile, seq: number) => {
    const before = context.reviews;
    const over = new Map(settled);
    for (const { artifact, draft, count } of sent.going.toReversed()) {
      const was = reviewOf(artifact, before);
      if (!was) continue;
      const now: CoordinatorReview = {
        ...was,
        state: draft.verdict ?? 'comments',
        version: artifact.version,
        entry: seq,
        at: new Date().toISOString(),
        comments: count,
        request: was.state === 'withdrawn' ? null : was.request,
      };
      over.set(artifact.n, { was, now });
    }
    // What was pressed on a version before the one sent never goes, and is no longer worth a word.
    for (const { artifact } of sent.going)
      for (const older of versionsOf(artifact, list))
        if (older.version < artifact.version && draft(artifactId(older)).verdict)
          annotationDrafts.decide(id, artifactId(older), null);
    setSettled(over);
    // Closed, or another file taken up, while it went.
    if (!mounted.current || !shown || !sent.going.some(({ artifact }) => group.some(({ n }) => n === artifact.n)))
      return;
    const after = settle(before, over);
    const waits = (file: CoordinatorArtifact) => together && reviewOf(file, after)?.state === 'waiting';
    const undone = group.filter(waits).length;
    const later = idsOf(sent.later).length;
    const words = dealtWords({ files: idsOf(sent.going), part: sent.left, undone, later });
    const say = (on: CoordinatorArtifact) => setFlash({ on: artifactId(on), words });
    if (sent.left || later > 0 || waits(shown)) return say(shown);
    if (undone === 0) return onClose();
    const next = group.map((_, step) => (index + 1 + step) % group.length).find((at) => waits(group[at]!))!;
    move(next, 'next');
    say(group[next]!);
  });

  // Use the latest group and drafts when the reply arrives. A newer request or a different tab wins.
  const readDone = useStable(
    (file: CoordinatorArtifact, was: CoordinatorReview, entry: { seq: number; at: string }) => {
      if (!mounted.current || !shown || artifactId(shown) !== artifactId(file)) return;
      const current = reviewOf(file, reviews);
      if (!current || current.entry > entry.seq || newerThan(file, list)) return;
      const over = new Map(settled);
      if (current.entry === was.entry) {
        const now: CoordinatorReview = {
          ...was,
          state: 'read',
          version: file.version,
          entry: entry.seq,
          at: entry.at,
          comments: 0,
        };
        over.set(file.n, { was: current, now });
        setSettled(over);
      }
      const left = pileOf(settle(context.reviews, over));
      const next = together ? nextUndone(left, group, shown) : null;
      if (next !== null) {
        setSaid(`${artifactId(file)} 已读，正在看 ${artifactId(group[next]!)}`);
        move(next, 'next');
      } else if (!left.going.length && !left.later.length) onClose();
    },
  );

  if (!shown) return null;
  const key = artifactId(shown);
  const live = (artifact: CoordinatorArtifact) => liveDraft(draft(artifactId(artifact)), artifact, { reviews, list });
  const own = live(shown);
  const pile = pileOf(reviews);
  const review = reviewOf(shown, reviews);
  const actions = reviewActions(shown, { reviews, list });
  const step = nextStep({ pile, actions, review, reviews, shown, tasks, ended });
  const sending = reading || pile.going.some(({ draft }) => draft.sending);
  const withdrawn = refused?.filter((artifact) => {
    const file = pileFile(artifact, list);
    return file !== undefined && reviewOf(file, reviews)?.state === 'withdrawn';
  });
  // Said until something of what was sent is changed.
  const failed = pile.going.every(({ draft }) => draft.failure !== null) ? pile.going[0]?.draft.failure : null;
  const flashed = flash?.on === key ? flash : null;
  const decide = (verdict: Verdict | null, why?: string) => {
    quiet();
    annotationDrafts.decide(id, key, verdict, why);
  };
  const read = async () => {
    if (!review || step.act !== 'read' || sending || guard.holds() || !keep()) return;
    quiet();
    setReading(true);
    await new Promise<void>(afterShots);
    // An editor still open may just have saved a comment.
    if (!isHandled(live(shown))) {
      await sendReview(id, instantReview(key, 'read')).then(
        (entry) => readDone(shown, review, entry),
        (error: unknown) => setReadError({ key, error }),
      );
    }
    setReading(false);
  };
  const readMessage = readError?.key === key ? readFailure(readError, list) : null;
  const send = async () => {
    if (ended || !keep()) return;
    await new Promise<void>(afterShots);
    const now = pileOf(reviews);
    if (now.going.length === 0 || now.hold || now.going.some(({ draft }) => draft.sending)) return;
    quiet();
    const going = now.going.map(({ artifact, draft: { verdict } }) => {
      const version = artifactId(artifact);
      // One that can no longer be given does not go along with what was written.
      if (draft(version).verdict !== verdict) annotationDrafts.decide(id, version, null);
      return version;
    });
    let seq = 0;
    const deliver = async (what: Going[]) => {
      const entry = await sendReview(id, what);
      seq = entry.seq;
      return entry;
    };
    const failed = (error: unknown) => {
      if (reviewNotOpen(error)) setRefused(going);
      return annotationFailure(error);
    };
    if (await annotationDrafts.send(id, going, deliver, { failed })) onward(now, seq);
  };
  return {
    review,
    actions,
    result: shown.kind === 'result',
    step,
    read: () => void read(),
    standing: reviewStanding({ shown, reviews, list, tasks, now, draft, ended }),
    kind: kindLine(shown, { reviews, list, ended, now }),
    draft: own,
    title: groupTitle(group, { name, question }),
    asked: name === undefined && question === undefined,
    tabs:
      group.length > 1
        ? group.map((artifact, at) => {
            const review = reviewOf(artifact, reviews);
            const kind = reviewedKind(review, artifact, list);
            return {
              artifact,
              review,
              reviewedKind: kind,
              draft: live(artifact),
              words: tabWords(review, artifact, latest(artifact), kind),
              waits: review?.state === 'waiting' && !newerThan(artifact, list),
              shown: at === index,
            };
          })
        : null,
    pile,
    flash: flashed?.words ?? null,
    sending,
    failure: readMessage ?? (refused ? notOpenWords(withdrawn!, refused.length) : (failed ?? null)),
    said,
    way,
    lgtm: () => {
      if (guard.holds() || !keep()) return;
      if (own.verdict === 'lgtm') return decide(null);
      decide('lgtm');
      const next = together ? nextUndone(pileOf(reviews), group, shown) : null;
      setSaid(`${key} 记下了 LGTM${next === null ? '' : `，正在看 ${artifactId(group[next]!)}`}`);
      if (next !== null) move(next, 'next');
    },
    shelve: (why) => decide('shelved', why),
    undo: () => decide(null),
    send: () => void send(),
    go: (at, artifact) => {
      if (at === index || !keep()) return;
      quiet();
      move(at, at > index ? 'next' : 'prev', artifact);
    },
    leave: () => {
      if (sending || ended) return onClose();
      if (!keep()) return;
      if (pileOf(reviews).going.length === 0) return onClose();
      setLeaving(true);
    },
    leaving,
    stay: () => setLeaving(false),
  };
}

const pileFile = (id: string, list: readonly CoordinatorArtifact[]) => list.find((each) => artifactId(each) === id);
