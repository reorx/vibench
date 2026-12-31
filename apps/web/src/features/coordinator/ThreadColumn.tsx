import { PeerRun, PeerNavigation } from './PeerMessages.tsx';
import { peerRuns, isPeerMessage, type PeerMessage, type PeerGroup } from '../../lib/coordinator-fold.ts';
import {
  type ComponentProps,
  type Dispatch,
  Fragment,
  type KeyboardEvent,
  memo,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { ArrowDown, ArrowUp, PanelsTopLeft, X } from 'lucide-react';
import { commandLayer, type MobileWork } from './use-mobile-work.ts';
import { MobileActions, Progress } from './MobileWork.tsx';
import { useLastReadMark, useMobileReading } from './use-mobile-reading.ts';
import { useDesktopReading } from './use-desktop-reading.ts';
import { THREAD_PAGE } from '@/lib/coordinator-thread-cache.ts';
import { useFollowEnd } from '../workbench/use-follow-end.ts';
import type {
  AutopilotNow,
  CoordinatorDetail,
  CoordinatorQuestion,
  CoordinatorSearchHit,
} from '../../lib/api/types.ts';
import { levelName, reviewedWords, switchedWords } from '../../lib/autopilot.ts';
import { Autopilot, AutopilotRow, type AutopilotSend, AutopilotStill } from '../autopilot/Autopilot.tsx';
import { DeputyDecided, type DeputySeen } from './DeputyDecided.tsx';
import { ReviewAsks } from './ReviewAsks.tsx';
import { Requested, ReviewCard, ReviewLine } from './ReviewCard.tsx';
import { SentMessage } from './SentMessage.tsx';
import { CancelButton, CancelledLine, CancelMessages } from './CancelMessage.tsx';
import { RouterAtWork, SendNowButton } from './InterruptRouter.tsx';
import { canSend, type DraftStore, sendButton } from '../../lib/coordinator-draft.ts';
import { first as firstOut, unsettled } from '../../lib/coordinator-outbox.ts';
import { looseFiles, pointedComments } from '../../lib/coordinator-annotations.ts';
import { storedArtifact } from '../../lib/coordinator-artifacts.ts';
import { handledWords, shelfWords } from '../../lib/coordinator-flags.ts';
import { filesSaidText, pastReviews } from '../../lib/coordinator-reviews.ts';
import {
  quotedMessage,
  quotedMessages,
  replyHold,
  type ReplyTarget,
  replyTarget,
  replyTo,
} from '../../lib/coordinator-refs.ts';
import {
  COMMANDS,
  type CommandKey,
  fillStart,
  mentionCandidates,
  mentionedAtStart,
  mentionQuery,
  mentionWorker,
  slashCandidates,
} from '../../lib/coordinator-mention.ts';
import { asksAside, btwWaiting } from '../../lib/coordinator-btw.ts';
import { overviewReturned } from '../../lib/coordinator-overview-card.ts';
import { sentDirectNote } from '../../lib/coordinator-talk.ts';
import {
  blockHalt,
  type CoordinatorLife,
  headlineIcon,
  type HeldSwitch,
  heldSwitch,
  heldSwitchWords,
  holdMinutes,
  queuedCaption,
  type RouterNotice,
  routerNotice,
  type RouterSwitchAnswer,
  workHeadline,
} from '../../lib/coordinator-lifecycle.ts';
import type { AnswerFailure } from '../../lib/coordinator-answer-draft.ts';
import { foldActions, foldPieces, foldWrites, isFold } from '../../lib/coordinator-fold.ts';
import {
  answerLines,
  askLabel,
  answerRange,
  decidedLine,
  questionGroups,
  questionNumber,
  type QuestionGroup,
} from '../../lib/coordinator-question.ts';
import {
  type ActionRow,
  asksQuestion,
  asksReview,
  countWords,
  sentDirectTo,
  talkWords,
  type DrawnPiece,
  firstLine,
  heldWords,
  isCancelled,
  isWaiting,
  onlyShelved,
  onlyRead,
  pendingSwitchRequest,
  retriedStops,
  systemDetail,
  interruptedWords,
  systemWords,
  systemWraps,
  toolLabel,
  type ThreadCancelled,
  type ThreadEntry,
  type ThreadGap,
  type ThreadInput,
  threadView,
  withGaps,
  workerReplyLine,
} from '../../lib/coordinator-thread.ts';
import { restartWords, type ThreadRestart } from '../../lib/coordinator-restart.ts';
import { MODELS_CHANGED_NOTE } from '../../lib/coordinator-models.ts';
import { workerFacts } from '../../lib/coordinator-work.ts';
import { isBtw, type WorkerView } from '../../lib/coordinator-view.ts';
import { routerAuthWarning } from '../../lib/claude-provider.ts';
import { commandFailure, errorWords } from '../../lib/coordinator-error.ts';
import { reminderBar } from '../../lib/coordinator-reminders.ts';
import { issueCall, workerCallLine } from '../../lib/coordinator-issue-card.ts';
import { firstMessage } from '../../lib/deck-work.ts';
import { cardState, latestRecap, type RecapState, recapState } from '../../lib/coordinator-recap.ts';
import { timeMarks } from '../../lib/coordinator-time-marks.ts';
import { myMessages, newBelow } from '../../lib/coordinator-my-messages.ts';
import { ownText } from '../../lib/coordinator-own-words.ts';
import { isBlank } from '../../lib/forms.ts';
import { MessageSearch } from '../../lib/coordinator-search.ts';
import { redrawn } from '../../lib/redraws.ts';
import type { CoordinatorActions, CoordinatorWork } from './CoordinatorWorkPage.tsx';
import { ArtifactChips } from './Artifacts.tsx';
import { CallFolds, FoldedCalls, useCallFolds } from './CallFold.tsx';
import { useEntryState } from '../../app/entry-memory.ts';
import { OpenIssueDialog } from './open-issue.ts';
import { IssueCallCard } from './IssueCard.tsx';
import { FileLinks, type MessageFileLinks, Pictures } from './MessageFiles.tsx';
import { HoverTip, PeerWords, ThreadTips } from './HoverTip.tsx';
import { MuteMark, TitleMute } from './NoticeMute.tsx';
import { PhoneHome } from './PhoneHome.tsx';
import { CopyReply, ThreadToday, TimeMarkLine, useToday, When, WhenRoom } from './thread-time.tsx';
import {
  AnnotationBoxes,
  AnswerBox,
  createTaps,
  DirectBox,
  Pointing,
  OwnFoot,
  Replyable,
  ReplyBox,
  ReplyButton,
  SaidWithPictures,
  Replying,
  ReplyStrip,
} from './Reply.tsx';
import { MessageRail } from './MessageRail.tsx';
import { PendingNote, PendingSaid, Sending, showPending, useOutgoing, useOwnPictures } from './PendingSaid.tsx';
import { entryPlace, FoundAt, useFound } from './FoundAt.tsx';
import { ThreadWaiting, useThreadComesUp } from './CoordinatorWaiting.tsx';
import { SearchBack, SearchButton, type Searching, SearchSheet } from './SearchMessages.tsx';
import {
  Artifacts,
  Ic,
  Inline,
  LiveWorkers,
  MentionWorker,
  NamedWords,
  Rich,
  ShortRef,
  submits,
  useNamedWorkers,
  WorkerLabel,
  WorkerName,
  WorkerRef,
} from './parts.tsx';
import { useKept, useStable, useStableOptional } from './stable.ts';
import { draftFiles, useDraft } from './use-draft-store.ts';
import { failureWords } from './AnswerPanel.tsx';
import { AskBar, GroupCard } from './QuestionCard.tsx';
import { ProposalTag } from './ProposedQuestions.tsx';
import { QuotaButton, QuotaLayer } from './QuotaButton.tsx';
import { OverviewCard, Overviews } from './OverviewCard.tsx';
import { RecapCard, Recaps } from './RecapCard.tsx';
import { BroadcastConfirmations } from './BroadcastConfirmations.tsx';
import { BroadcastStart } from './BroadcastStart.tsx';
import { type AsideActions, BtwCard } from './BtwCard.tsx';
import { type AskAgain, BtwStart } from './BtwStart.tsx';
import { BtwWaiting } from './BtwWaiting.tsx';
import { CommandMenu, type CommandSend, type PanelPlace } from './CommandPanel.tsx';
import { type OverviewSending, OverviewStart } from './OverviewStart.tsx';
import { type RecapSending, RecapStart } from './RecapStart.tsx';
import { ToolName, useDebug } from './DebugCalls.tsx';
import { Link } from 'react-router';
import { useCoordinatorId } from './coordinator-id.ts';
import { paths } from '@/app/paths.ts';
import { captureFeedback } from '@/app/FeedbackButton.tsx';
import { underDialog, useShortcut } from '@/app/shortcuts.tsx';
import { useFeedback } from '@/components/Feedback.tsx';
import { TitleMenu } from './TitleMenu.tsx';
import { useScrollAnchor } from './use-scroll-anchor.ts';
import { useComposerFiles, useComposition } from './composer-files.tsx';

// The middle column of the work page (ui/02-work.md「中间栏：Thread」): the head with the title menu,
// the Thread as blocks with the group cards where the Router asked, and the bottom: the Router's bar
// when it stopped or waits, the 「等你回答」 bar with the answer panel above it, the input, or the
// read-only line once ended. The phone also has a progress strip and a last-read marker. Both report how
// far the user has read (use-thread-read.ts), each on its own terms.

/**
 * A question card, its source reply, or any entry (a Recap's source). A new token allows repeated visits. `beside`: it
 * opens in the Workers column too, which takes the focus; here it stays lit until the Thread is pressed.
 */
export type QuestionJump = { token: number } & (
  | { n: number }
  | { reply: number }
  | { entry: number; center?: boolean; beside?: boolean }
);

type Gap = { after: number; before: number };
type ReadGap = (after: number, before?: number) => void;
const NO_GAPS: readonly Gap[] = [];
const NO_WORKERS: readonly WorkerView[] = [];

/** The blocks that have a card, by number, with its state. */
function cardsOf(each: readonly { n: number; state: RecapState | null }[]): ReadonlyMap<number, RecapState> {
  return new Map(each.flatMap(({ n, state }) => (state ? [[n, state] as const] : [])));
}

/** The block of the newest card that is written. */
const newestWritten = (each: readonly { n: number; state: RecapState | null }[]): number | null =>
  each.findLast(({ state }) => state === 'written')?.n ?? null;

/** What of the Thread is not drawn: still being read, failed, or there to be asked for. */
export interface ThreadReading {
  /** Nothing of the Thread is here yet though it has entries. */
  pending?: boolean;
  /** Why it could not be read; with `onRetry`. */
  error?: string | null;
  onRetry?: () => void;
  hasOlder?: boolean;
  onOlder?: () => void;
  /** Seqs after which a stretch is not loaded. */
  gaps?: readonly Gap[];
  onGap?: ReadGap;
  /** The first seq of the stretch that reaches the Thread's end; absent while that is not read. */
  endFrom?: number;
  /** Only history is loaded and the Thread went on. */
  hasNewer?: boolean;
  onNewer?: () => void;
  /** Reads an entry cut short in full. */
  onFull?: (seq: number) => void;
  /** Reads the stretch holding entry `seq`: a group card gone to that is not loaded. */
  onAt?: (seq: number) => void;
  /** The same, for whoever says itself how it went: rejects when it could not be read. */
  load?: (seq: number) => Promise<void>;
  /** The block the user came for: scrolled to once. */
  focusBlock?: number | null;
  /** Changes when the user comes for the same block again. */
  focusToken?: string;
  /** What the user came for was handled before they came: what became of it. */
  handled?: { words: string; onClose: () => void };
  /** The first seq in view, 0 when nothing is. */
  onView?: (view: { from: number; to: number; atEnd: boolean }) => void;
  onEnd?: () => void;
}

interface Props extends CoordinatorActions {
  routerInput: RefObject<HTMLTextAreaElement | null>;
  mobile?: MobileWork;
  /** The calls are drawn as one line each time, for every Coordinator in this browser (ViewSettings.tsx). */
  folded?: boolean;
  /** The head's button; without it, or on the phone, the head has none. */
  onFolded?: (folded: boolean) => void;
  work: CoordinatorWork;
  onPeer?: (entry: PeerMessage) => void;
  /** Opens a Worker's session: the one numbered `session` when given, else the one it reads by default. */
  onWorker: (name: string, session?: number) => void;
  /** Opens the session of a Worker that answered a side question, its input ready to be written in. */
  onFollowUp?: (name: string) => void;
  /** Where what the user writes to the Router is held, and its key there: the input reads it itself (useDraft). */
  drafts: DraftStore;
  draftKey: string;
  onDraft: (text: string) => void;
  /** An input method began picking characters in the input (DraftStore.compose); call what it returns when done. */
  onCompose: () => () => void;
  onSend: () => void;
  /** Sends a command (`/recap`, `/overview`) past the draft; without it none can be asked. */
  onCommand?: CommandSend;
  /** Takes the reader to an entry of the Thread; `center`: to the middle of what is in view. */
  onEntry?: (seq: number, center?: boolean) => void;
  readEntry?: (seq: number) => Promise<ThreadEntry>;
  /** The Worker the last words from the input went straight to, said under it. */
  sentTo?: string | null;
  /** Files can go with the words, added by paste, drop or the picker; without it the input takes words only. */
  attachments?: boolean;
  /** Where the files of the user's words are read; without it their tiles do not open. */
  files?: MessageFileLinks;
  reading?: ThreadReading;
  commandError?: string | null;
  now: Date;
  jump?: QuestionJump | null;
  /** Takes the user to the card of the group Question `n` is in. */
  onCard: (n: number) => void;
  /** Opens the answer panel; without it nothing can be answered. */
  onGroup?: (group: QuestionGroup) => void;
  /** The answer panel, when it stands in this column. */
  panel?: ReactNode;
  /** A line under the head (设置向导's on its first Coordinator); `menu` opens the title menu. */
  strip?: (menu: () => void) => ReactNode;
  /** Submissions that failed and have no panel to say so. */
  failures?: readonly AnswerFailure[];
  deputySeen?: DeputySeen;
}

export function ThreadColumn({
  routerInput,
  mobile,
  folded = false,
  onFolded,
  work,
  onPeer,
  onWorker,
  onFollowUp,
  drafts,
  draftKey,
  onDraft,
  onCompose,
  onSend,
  onCommand,
  onEntry,
  readEntry,
  sentTo = null,
  attachments,
  files,
  reading = {},
  commandError = null,
  now,
  jump = null,
  onCard,
  onGroup,
  panel = null,
  strip,
  failures = [],
  deputySeen,
  onRename,
  onEnd,
  onReopen,
  onRetry,
  routerPending,
  threshold,
  onReloadPreference,
  onQuotaAlerts,
  onNoticeMute,
  onAutopilot,
  onGuidelines,
  onSwitchRouterModel,
  onSwitchRouter,
  onSearch,
  onQuickReview,
}: Props) {
  const { title, life, router, entries, blocks, workers: live } = work;
  // What the blocks are handed stays the same object while its content does, so that a block that did not
  // change is skipped (stable.ts): the Workers by their names (their states are read live), the rest kept.
  const workers = useNamedWorkers(live);
  const questions = useKept(work.questions);
  // The pending count belongs to the header. A new queued message leaves the active block alone.
  const blockLife = useKept(life);
  const blockRouter = useKept({
    state: router.state,
    reason: router.reason,
    autoRetries: router.autoRetries,
    interrupting: router.interrupting,
    retrying: router.retrying,
    session: router.session,
  });
  const ended = life.state === 'ended';
  const ranges = useKept(reading.gaps ?? NO_GAPS);
  const gaps = useMemo(() => ranges.map((gap) => gap.after), [ranges]);
  const progress = ended || reading.hasNewer ? NO_WORKERS : live;
  const view = useMemo(
    () => threadView(entries, blocks, { workers: progress, gaps }),
    [entries, blocks, progress, gaps],
  );
  const retried = useMemo(() => retriedStops(entries, blocks, router), [entries, blocks, router]);
  const atEnd = reading.hasNewer !== true;
  const switchPending = useMemo(
    () => pendingSwitchRequest(entries, { switchRequested: router.switchRequested, open: !ended, atEnd }),
    [entries, router.switchRequested, ended, atEnd],
  );
  const asks = useRef<HTMLDivElement>(null);
  const queued = view.find((item) => item.kind === 'queued');
  // The overview counts everything pending; the page may hold only part of it.
  const waiting = Math.max(router.pending?.count ?? 0, queued?.kind === 'queued' ? queued.entries.length : 0);
  // Reading older entries shifts every array index. Compare by React key instead, including the partly
  // read block on the boundary: if it gained entries it must still be drawn again.
  const pieces = useKept(
    useMemo(() => {
      const rows = withGaps(view, ranges);
      return { order: rows.map(itemKey), byKey: Object.fromEntries(rows.map((row) => [itemKey(row), row])) };
    }, [view, ranges]),
  );
  const items = useMemo(() => pieces.order.map((key) => pieces.byKey[key]!), [pieces]);
  // The faint marks of the day and of an hour gone by, from what is read so far; the times write 「今天」 by `today`.
  const marks = useMemo(() => timeMarks(items), [items]);
  const today = useToday(now);
  const headline = workHeadline(life, router, waiting);
  const notice = ended ? null : routerNotice(router);
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // The session pane's follower, for the window's size and growth too; the Thread keeps its own
  // rules: at the end means within 24 px, and the user's own message does not pull a reader down.
  // A reader who only has history keeps their place: nothing there is the end to follow.
  const historyOnly = reading.hasNewer === true;
  const followPx = historyOnly ? -1 : 24;
  // The words on their way stand at the Thread's end: not while that end is not loaded.
  const { sendKey, rows: outgoing } = useOutgoing();
  const { endFrom } = reading;
  const unread = useMemo(() => unsettled(outgoing, entries, endFrom), [outgoing, entries, endFrom]);
  // Questions on the side stand over the input, answered or not: the Thread's end has the other words.
  const { asides, notAsides } = useMemo(
    () => ({ asides: unread.filter(asksAside), notAsides: unread.filter((row) => !asksAside(row)) }),
    [unread],
  );
  const pending = historyOnly ? [] : notAsides;
  const waitingAsides = useMemo(
    () => (ended ? [] : btwWaiting(entries, live, historyOnly ? undefined : (endFrom ?? 0))),
    [ended, entries, live, historyOnly, endFrom],
  );
  // Only the open tray's own group can take a reader back to the submitted answer.
  // A late receipt for another group must leave the current reading position alone.
  const last = entries.at(-1);
  const answering = mobile?.layer === 'answer' && questions.find((q) => q.n === mobile.q);
  const receipt =
    !!answering &&
    last?.kind === 'user.answer' &&
    questions.some((q) => q.askedEntry === answering.askedEntry && last.links.includes('Q' + q.n));
  const follow = useFollowEnd(scroll, content, {
    loaded: entries.length > 0,
    lastId: entries.at(-1)?.seq,
    ownLast: receipt,
    followPx,
  });
  useEffect(() => {
    if (historyOnly) follow.hold();
  }, [historyOnly, follow]);
  // A Recap or an Overview asked for from here is what the user wants to see next, wherever they were reading.
  // Their other words, and one asked for elsewhere, leave them where they are. The Server says which is which.
  const [saidAfter, setSaidAfter] = useState<number | null>(null);
  const said = () => {
    setSaidAfter(last?.seq ?? 0);
    endSearch();
  };
  const recapSaid =
    saidAfter === null
      ? undefined
      : entries.find(
          (entry) =>
            entry.seq > saidAfter &&
            entry.kind === 'user.message' &&
            (entry.content.recap || entry.content.overview || entry.content.broadcastModel),
        )?.seq;
  useLayoutEffect(() => {
    if (recapSaid !== undefined) {
      setSaidAfter(null);
      follow.end();
    }
  }, [recapSaid, follow]);
  const { opened, pressed, toggle } = useCallFolds(folded);
  // Drawn anew: by what arrived, by a fold opened or closed, or in the other layout (phone or desktop, the
  // same column, its lines wrapped anew). The marker first, then the reader's place.
  const phone = !!mobile;
  const drawn = useMemo(() => ({ entries, opened, folded, phone }), [entries, opened, folded, phone]);
  useLastReadMark(scroll, mobile?.boundary, drawn);
  const { pin, moved } = useScrollAnchor(scroll, drawn, follow.following, followPx, reading.onView, folded);
  const pinned = useStable(pin);
  const foldToggle = useCallback(
    (seqs: readonly number[], line: HTMLElement) => {
      pinned(line);
      toggle(seqs);
    },
    [pinned, toggle],
  );
  const folds = useMemo(
    () => ({ folded, opened, toggle: foldToggle, settle: follow.settle }),
    [folded, opened, foldToggle, follow.settle],
  );
  // Opened at the end, the rows grow below the line pressed: the follower must not pull them up to the end.
  useLayoutEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    follow.settle();
  }, [opened, pressed, follow]);
  // The page took the reader somewhere: the follower and the anchor know before the scroll is told. Away from the
  // end the follower lets go at once, before anything new arrives. Close to the end the reader is left at it,
  // where what comes is still followed; no scroll may say so afterwards.
  const arrived = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight > followPx) follow.hold();
    moved();
  }, [follow, followPx, moved]);
  // 「回到最新」 (02-work.md「跟随」): more than half a screen from the end it shows; anything not the user's own
  // arriving while they are away from the end turns the same button blue. Away from the end is kept from the seq
  // that was last when they left it.
  const [away, setAway] = useState<{ far: boolean; from: number | null }>({ far: false, from: null });
  const lastSeq = useRef(0);
  useLayoutEffect(() => {
    lastSeq.current = last?.seq ?? 0;
  }, [last]);
  const measureAway = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    const below = element.scrollHeight - element.scrollTop - element.clientHeight;
    const far = below > element.clientHeight / 2;
    setAway((held) => {
      const from = below <= 24 ? null : (held.from ?? lastSeq.current);
      return held.far === far && held.from === from ? held : { far, from };
    });
  }, []);
  useEffect(() => {
    const element = scroll.current;
    element?.addEventListener('scroll', measureAway, { passive: true });
    return () => element?.removeEventListener('scroll', measureAway);
  }, [measureAway]);
  useLayoutEffect(() => measureAway(), [entries, measureAway]);
  const news = historyOnly || (away.from !== null && newBelow(entries, away.from));
  const showLatest = historyOnly || away.far || (news && away.from !== null);
  // Reading the latest from history, the reader goes to its end once it is in.
  const latestAsked = useRef(false);
  const toLatest = () => {
    endSearch();
    if (!historyOnly) {
      follow.end();
      reading.onEnd?.();
      return measureAway();
    }
    latestAsked.current = true;
    reading.onNewer?.();
  };
  const toPending = (sendId: string) => {
    toLatest();
    if (historyOnly || !showPending(scroll.current, sendId)) return;
    arrived();
    measureAway();
  };
  useLayoutEffect(() => {
    if (historyOnly || !latestAsked.current) return;
    latestAsked.current = false;
    follow.end();
    // The measure above ran before this scroll; its scroll event comes a frame later.
    measureAway();
  }, [historyOnly, follow, measureAway]);
  // One of the two reports reading: the phone's while it has `mobile`, else the desktop's when given a mark.
  useMobileReading(scroll, mobile, entries, arrived);
  useDesktopReading(scroll, mobile ? undefined : work.readMark, entries);
  useLayoutEffect(() => {
    // The scroll anchor has now restored the old position.
    if (receipt && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [receipt]);
  // Where the user came for (a block, a group card) is gone to once, in layout effects declared after
  // the follower's: a page drawn from the cache has it as it mounts, and the follower takes the end then.
  // Effects can also run again on the same instance (StrictMode's second pass in development, a Suspense
  // boundary showing again), the follower's among them: the marks of having gone are dropped with them,
  // so that the view is taken there again after the follower.
  const focused = useRef<string | null>(null);
  const sought = useRef(0);
  const reached = useRef(0);
  const [landed, setLanded] = useState(0);
  useLayoutEffect(
    () => () => {
      focused.current = null;
      reached.current = 0;
    },
    [],
  );
  const focusBlock = reading.focusBlock ?? null;
  const focusAsked = focusBlock + ' ' + (reading.focusToken ?? '');
  useLayoutEffect(() => {
    if (focusBlock === null || focused.current === focusAsked) return;
    const block = scroll.current?.querySelector(`[data-block="${focusBlock}"]`);
    if (!block) return;
    focused.current = focusAsked;
    block.scrollIntoView({ block: 'nearest' });
    arrived();
  }, [focusBlock, focusAsked, entries, arrived]);
  // Read the stretch containing the card or reply if need be, then put it in view and focus it.
  const target =
    jump &&
    ('entry' in jump ? jump.entry : 'reply' in jump ? jump.reply : questions.find((q) => q.n === jump.n)?.askedEntry);
  const peerTarget = jump && 'entry' in jump && jump.token !== landed ? jump.entry : undefined;
  const peers = useMemo(() => ({ phone, onPeer, target: peerTarget }), [phone, onPeer, peerTarget]);
  const held = target && entries.find((entry) => entry.seq === target);
  const onAt = reading.onAt;
  useLayoutEffect(() => {
    if (!jump || !target || reached.current === jump.token) return;
    if (!held) {
      // Once for each time the user asked, and only after the Thread's first page is in.
      if (entries.length > 0 && sought.current !== jump.token) {
        sought.current = jump.token;
        onAt?.(target);
      }
      return;
    }
    const element = scroll.current;
    const card =
      element &&
      ('entry' in jump
        ? entryPlace(element, target)
        : element.querySelector<HTMLElement>(
            'reply' in jump ? `.th-entry[data-anchor="${target}"]` : `[data-group="${target}"]`,
          ));
    if (!element || !card) return;
    reached.current = jump.token;
    setLanded(jump.token);
    if (!('n' in jump)) {
      card.tabIndex = -1;
      if (held.truncated) reading.onFull?.(target);
    }
    // The column alone scrolls: scrollIntoView would also move a narrow window sideways.
    // A message replied to goes to the middle, unless it is taller than what is in view.
    const above = 'entry' in jump && jump.center ? (element.clientHeight - card.offsetHeight) / 2 : 24;
    const top = element.scrollTop + card.getBoundingClientRect().top - element.getBoundingClientRect().top;
    // WebKit truncates a fractional scrollTop. Land the Question on the nearest pixel on every visit.
    element.scrollTop = 'n' in jump ? Math.round(top - 24) : top - Math.max(24, above);
    arrived();
    for (const lit of element.querySelectorAll<HTMLElement>('[data-lit]')) delete lit.dataset.lit;
    card.dataset.lit = '';
    const dim = () => delete card.dataset.lit;
    if ('entry' in jump && jump.beside) return element.addEventListener('pointerdown', dim, { once: true });
    card.addEventListener('blur', dim, { once: true });
    card.focus({ preventScroll: true });
  }, [jump, target, held, entries, arrived, onAt]);
  // A card opened at the end grows below what was pressed: the follower must not pull it up to the end.
  const [toggled, setToggled] = useState(0);
  useLayoutEffect(() => {
    if (toggled) follow.settle();
  }, [toggled, follow]);
  // Which message the phone has the actions open under. What opens grows below the message: the follower must not
  // pull it up to the end, and a message in view with its actions out of it is moved up to show them.
  const [taps] = useState(createTaps);
  const tapped = useSyncExternalStore(taps.subscribe, taps.get);
  useLayoutEffect(() => {
    follow.settle();
    const view = scroll.current;
    const box = tapped === null ? null : view?.querySelector('[data-tap].sel')?.getBoundingClientRect();
    if (!view || !box) return;
    const over = box.bottom + 8 - view.getBoundingClientRect().bottom;
    if (over <= 0 || box.height + 8 > view.clientHeight) return;
    view.scrollTop += over;
    moved();
  }, [tapped, follow, moved]);
  const [desktopMenu, setMenu] = useState(false);
  const feedback = useFeedback();
  const debug = !!useDebug();
  const coordinatorId = useCoordinatorId();
  const dismissFeedback = useRef<(() => void) | undefined>(undefined);
  const readFeedback = useStable(() => captureFeedback(undefined, { life, router, workers: live }));
  useLayoutEffect(
    () => () => {
      dismissFeedback.current?.();
      dismissFeedback.current = undefined;
    },
    [coordinatorId, debug],
  );
  // 「会话详情」 stands over the menu, which stays under it.
  const layer = mobile?.layer === 'makeup' ? mobile.surface : mobile?.layer;
  const menu = mobile ? layer === 'menu' : desktopMenu;
  const start = useRef(0);
  const groups = useMemo(() => questionGroups(questions), [questions]);
  const card = useStable(onCard);
  const group = useStableOptional(onGroup);
  const asked = useMemo<Asked>(
    () => ({ questions, groups, onCard: card, onGroup: group }),
    [questions, groups, card, group],
  );
  const { states, overviewStates } = useMemo(() => {
    const seen = items.flatMap((item) => {
      if (item.kind !== 'block') return [];
      const halted = item.processing && !item.reply && blockHalt(life, router) !== null;
      return [{ item, seen: { halted, gaps } }];
    });
    return {
      states: seen.map(({ item, seen }) => ({ n: item.n, state: recapState(item, seen) })),
      overviewStates: seen.map(({ item, seen }) => ({
        n: item.n,
        state: cardState(item.overview, item, seen, overviewReturned(item.overview)),
      })),
    };
  }, [items, life, router, gaps]);
  const recapCards = useMemo(() => cardsOf(states), [states]);
  const overviewCards = useMemo(() => cardsOf(overviewStates), [overviewStates]);
  // Asked again already and waiting: not a third time.
  const queuedFor = (key: 'recap' | 'overview') =>
    queued?.kind === 'queued' && queued.entries.some((entry) => key in entry.content);
  const again = queuedFor('recap');
  const askCommand: typeof onCommand =
    onCommand &&
    ((text, open, extra) => {
      said();
      return onCommand(text, open, extra);
    });
  // An Overview pressed for and not yet in the Thread, waiting, or being written: not another.
  const [askingOverview, setAskingOverview] = useState(false);
  const overviewBusy =
    askingOverview || queuedFor('overview') || overviewStates.some(({ state }) => state === 'writing');
  const askOverview =
    askCommand && !ended
      ? async (open?: () => boolean) => {
          if (overviewBusy) return null;
          setAskingOverview(true);
          return askCommand('/overview', open).finally(() => setAskingOverview(false));
        }
      : undefined;
  const worker = useStable(onWorker);
  const mention = useStable((name: string) => {
    const input = routerInput.current;
    if (!input) return;
    const text = mentionWorker(input.value, name, live);
    if (text !== input.value) onDraft(text);
    requestAnimationFrame(() => {
      if (input !== routerInput.current) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  });
  const toEntry = useStableOptional(onEntry);
  // Replying: picked in the Thread, kept in the input's draft, which takes the focus in the same tap (iOS wants that).
  const reply = useStable((target: ReplyTarget) => {
    taps.set(null);
    drafts.reply(draftKey, target);
    routerInput.current?.focus({ preventScroll: true });
  });
  const replying = useMemo(
    () => (ended ? null : { phone, drafts, draftKey, pick: reply, taps }),
    [ended, phone, drafts, draftKey, reply, taps],
  );
  const quoted = useKept(useMemo(() => quotedMessages(entries, questions), [entries, questions]));
  // Read once each: what a message says does not change. That it was cancelled since is known from `quoted`.
  const named = useRef(new Map<number, Promise<ReplyTarget | null>>());
  const nameEntry = useStableOptional(
    readEntry &&
      ((seq: number) => {
        const asked = named.current.get(seq) ?? readEntry(seq).then((entry) => quotedMessage(entry, questions));
        named.current.set(seq, asked);
        asked.catch(() => named.current.delete(seq));
        return asked;
      }),
  );
  const loadEntry = useStableOptional(reading.load);
  const pointing = useMemo(
    () => ({ quoted, read: nameEntry, load: loadEntry, go: toEntry && ((seq: number) => toEntry(seq, true)) }),
    [quoted, nameEntry, loadEntry, toEntry],
  );
  const past = useKept(useMemo(() => pastReviews(entries, work.reviews), [entries, work.reviews]));
  const requested = useMemo(() => ({ past, ended }), [past, ended]);
  // The rail's ticks, of what is read.
  const mineList = useMemo(() => myMessages(entries, questions), [entries, questions]);
  const pickMine = useStable((seq: number) => {
    // Not in the Thread before its answer: its Worker has it.
    const waits = waitingAsides.find((question) => question.seq === seq)?.to;
    if (waits) onWorker(waits);
    else toEntry?.(seq);
  });
  // 「搜索消息」, over the whole history. The search outlives its list once the reader went to a result, until they
  // are back at the end, say something or end it.
  const ask = useStableOptional(onSearch);
  const [search] = useState(() => new MessageSearch((input, signal) => ask!(input, signal), errorWords));
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => () => setSearchOpen(false), []);
  // Where the keyboard was as the search was opened by its key.
  const searchFrom = useRef<HTMLElement | null>(null);
  const searchByKey = () => {
    if (underDialog(scroll.current)) return false;
    if (!searchOpen && document.activeElement instanceof HTMLElement) searchFrom.current = document.activeElement;
    setSearchOpen(!searchOpen);
    // Pressed again, it is the browser's own find.
    return !searchOpen;
  };
  useShortcut('f', searchByKey, !mobile && onSearch !== undefined);
  const [searchMarked, setSearchMarked] = useState<number | null>(null);
  const searchLayer = mobile?.layer === 'search';
  const [found, setFound] = useFound({
    wait: searchLayer,
    token: jump?.token ?? 0,
    entries,
    items: view,
    gaps,
    hasNewer: historyOnly,
    onAt,
    onEntry,
    onWorker,
  });
  const endSearch = () => {
    search.over();
    setFound(null);
  };
  const searching: Searching = {
    search,
    onPick: useStable((hit: CoordinatorSearchHit) => {
      search.go(hit);
      setFound({ hit, query: search.view.text });
    }),
    onMark: useStable((seq: number | null) =>
      setSearchMarked(mineList.some((message) => message.seq === seq) ? seq : null),
    ),
  };
  // From the rail it is the user's own messages from the start, whatever was looked for before.
  const openMine = useStable(() => {
    endSearch();
    setSearchOpen(true);
  });
  const read = useStableOptional(readEntry);
  const command = useStableOptional(askCommand);
  const askNow = useStableOptional(askOverview && (() => void askOverview()));
  const onToggled = useCallback(() => setToggled((times) => times + 1), []);
  const recapLatest = latestRecap(states, {
    beyond: historyOnly && (work.recap?.previous?.seq ?? 0) > (last?.seq ?? 0),
  });
  const recapAgain = ended || again ? undefined : command;
  // A card the reader is taken to opens there.
  const pointed = useMemo(() => (jump && 'entry' in jump ? { seq: jump.entry, token: jump.token } : null), [jump]);
  const recaps = useMemo(
    () => ({
      cards: recapCards,
      latest: recapLatest,
      now,
      entries,
      workers,
      onWorker: worker,
      read,
      onEntry: toEntry,
      onAgain: recapAgain,
      onToggled,
      pointed,
    }),
    [recapCards, recapLatest, now, entries, workers, worker, read, toEntry, recapAgain, onToggled, pointed],
  );
  const overviewLatest = latestRecap(overviewStates, {
    beyond: historyOnly && (work.overviewCard?.previous?.seq ?? 0) > (last?.seq ?? 0),
  });
  const { tasks, flags, reviews, artifacts } = work;
  const overviewNow = useMemo(
    () => ({ tasks, questions, flags, reviews, artifacts }),
    [tasks, questions, flags, reviews, artifacts],
  );
  const overviewAgain = ended || queuedFor('overview') ? undefined : command;
  const overviews = useMemo(
    () => ({
      cards: overviewCards,
      latest: overviewLatest,
      now: overviewNow,
      onAsk: askNow,
      busy: overviewBusy,
      onAgain: overviewAgain,
    }),
    [overviewCards, overviewLatest, overviewNow, askNow, overviewBusy, overviewAgain],
  );
  // The command whose window is open on the desktop: one at a time. The phone's is a layer.
  const [commandShown, setCommandShown] = useState<CommandKey | null>(null);
  const [askAgain, setAskAgain] = useState<AskAgain | null>(null);
  const askAsideAgain = useStableOptional(
    askCommand && !ended
      ? (text: string) => {
          setAskAgain((held) => ({ text, token: (held?.token ?? 0) + 1 }));
          if (mobile) mobile.open('btw');
          else setCommandShown('btw');
        }
      : undefined,
  );
  const followUp = useStableOptional(ended ? undefined : onFollowUp);
  const asideActions = useMemo<AsideActions>(
    () => ({ read, onFollowUp: followUp, onAskAgain: askAsideAgain, onToggled }),
    [read, followUp, askAsideAgain, onToggled],
  );
  const gap = useStableOptional(reading.onGap);
  const full = useStableOptional(reading.onFull);
  // Before the first session there is no switch flag. Only the latest choice still applies.
  const firstModel = router.sessions.length
    ? null
    : pendingSwitchRequest(entries, { switchRequested: true, open: !ended, atEnd });
  const piece = (item: DrawnPiece) => {
    // Only a block still being worked on, and what waits for the Router, say how the Router is.
    const routed = (item.kind === 'block' && item.processing && !item.reply) || item.kind === 'queued';
    return (
      <ThreadPiece
        key={itemKey(item)}
        item={item}
        folded={folded}
        ended={ended}
        life={routed ? blockLife : undefined}
        router={routed ? blockRouter : undefined}
        retried={item.kind === 'between' && retried.has(item.entry.seq)}
        switchPending={
          item.kind === 'between' && (firstModel === item.entry.seq ? 'first' : switchPending === item.entry.seq)
        }
        recap={item.kind === 'block' ? recapCards.get(item.n) : undefined}
        overview={item.kind === 'block' ? overviewCards.get(item.n) : undefined}
        holds={item.kind === 'queued' ? holdMinutes(router, item.entries, now.getTime()) : undefined}
        workers={workers}
        onWorker={worker}
        onGap={gap}
        onFull={full}
        asked={asked}
        asides={asideActions}
      />
    );
  };
  useThreadComesUp(scroll, !!reading.pending);
  return (
    <FileLinks.Provider value={files}>
      <ThreadToday.Provider value={today}>
        <main
          className="col center"
          aria-label="Thread"
          inert={!!layer && !['menu', 'quota', 'answer', 'commands'].includes(layer)}
        >
          <header
            className="head"
            onTouchStart={(event) => {
              start.current = event.touches[0]!.clientY;
            }}
            onTouchEnd={(event) => {
              if (mobile && event.changedTouches[0]!.clientY - start.current > 54) mobile.open('global');
            }}
          >
            {mobile && <PhoneHome onHome={mobile.home} />}
            <button
              type="button"
              className={`title-btn${title ? '' : ' untitled'}${menu ? ' on' : ''}`}
              aria-haspopup="dialog"
              aria-expanded={menu}
              onClick={() => (mobile ? mobile.open('menu') : setMenu(!menu))}
            >
              <span className="title-line">
                <span className="title-name">{title ?? '新的 Coordinator'}</span>
                {mobile && <MuteMark mute={work.noticeMute} size={14} />}
                {work.where.project && (
                  <>
                    {' '}
                    <span className="title-project">{work.where.project}</span>
                  </>
                )}
              </span>
              <Ic name="down" />
            </button>
            {!mobile && <TitleMute mute={work.noticeMute} />}
            {headline && !mobile ? (
              <HoverTip tip={headline.text} named>
                <span className={`rstate${headline.tone === 'error' ? ' err' : ''}`} role="status">
                  <span className={`si si-${headlineIcon(life, router, headline)}`} aria-hidden="true" />
                  <span className="w">{headline.text}</span>
                </span>
              </HoverTip>
            ) : null}
            <span className="grow" />
            {!mobile && (work.quota || onFolded) ? (
              <div className="head-r">
                {work.quota && <QuotaButton quota={work.quota} now={now} />}
                {onFolded && <FoldButton folded={folded} onFolded={onFolded} />}
              </div>
            ) : null}
            {mobile && work.quota && <QuotaButton quota={work.quota} now={now} mobile={mobile} />}
            {mobile && (
              <button type="button" className="mob-icon" aria-label="查看全局" onClick={() => mobile.open('global')}>
                <PanelsTopLeft size={20} />
              </button>
            )}
          </header>
          {menu ? (
            <TitleMenu
              work={work}
              mobile={mobile}
              onFeedback={() => {
                dismissFeedback.current = feedback(readFeedback);
              }}
              routerBusy={router.state === 'processing' || waiting > 0}
              onClose={() => (mobile ? mobile.close() : setMenu(false))}
              onSearch={mobile && onSearch ? () => mobile.open('search', undefined, true) : undefined}
              onRename={onRename}
              onEnd={onEnd}
              onReopen={onReopen}
              onReloadPreference={onReloadPreference}
              onQuotaAlerts={onQuotaAlerts}
              onNoticeMute={onNoticeMute}
              onGuidelines={onGuidelines}
              onSwitchRouterModel={onSwitchRouterModel}
              onSwitchRouter={onSwitchRouter}
              routerPending={routerPending}
              threshold={threshold}
            />
          ) : null}
          {strip?.(() => (mobile ? mobile.open('menu') : setMenu(true)))}
          {mobile?.layer === 'quota' && work.quota && (
            <QuotaLayer quota={work.quota} now={now} onClose={mobile.close} />
          )}
          {mobile && searchLayer && onSearch ? (
            <SearchSheet
              search={search}
              onPick={(hit) => {
                searching.onPick(hit);
                mobile.close();
              }}
              onClose={mobile.close}
            />
          ) : null}
          <ReminderBar reminders={work.reminders ?? []} now={now} ended={ended} />
          {mobile && <Progress mobile={mobile} work={work} scroll={scroll} />}
          <div className="th-view">
            <div
              className="scroll th-scroll"
              ref={scroll}
              onClick={(event) => {
                // Anywhere but on the message itself, which says for itself.
                const on = (event.target as Element).closest<HTMLElement>('[data-tap]')?.dataset.tap;
                if (on !== String(taps.get())) taps.set(null);
              }}
            >
              <div className="th" ref={content}>
                {reading.error ? (
                  <div className="th-more" role="alert">
                    <span className="red">{reading.error}</span>
                    {reading.onRetry ? (
                      <button type="button" className="lnk" onClick={reading.onRetry}>
                        再读一次
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {reading.hasOlder ? (
                  <div className="th-more">
                    <button type="button" className="lnk" onClick={reading.onOlder}>
                      更早的
                    </button>
                  </div>
                ) : null}
                {reading.pending ? null : items.length === 0 && pending.length === 0 ? (
                  <div className="th-empty">
                    <p className="h">对 Coordinator 说要做的事</p>
                    <p className="p">它把事情拆成 Task，开 Worker 去做；要你定的会问你。你不在时它接着推进。</p>
                    <p className="meta">
                      {work.where.project && `${work.where.project} · `}
                      {work.where.device} · {work.where.cwd}
                    </p>
                  </div>
                ) : (
                  <LiveWorkers.Provider value={live}>
                    <MentionWorker.Provider value={mobile || ended ? null : mention}>
                      <PeerNavigation.Provider value={peers}>
                      <CallFolds.Provider value={folds}>
                        <Recaps.Provider value={recaps}>
                          <Overviews.Provider value={overviews}>
                            <Replying.Provider value={replying}>
                              <Pointing.Provider value={pointing}>
                                <Requested.Provider value={requested}>
                                {(folded ? foldPieces(items) : items).flatMap((item) => {
                                  // A folded line of calls takes the mark of its first piece.
                                  const first = isFold(item) ? item.rows[0]! : item;
                                  const mark = marks.get(first);
                                  return [
                                    mark ? <TimeMarkLine key={`m${itemKey(first)}`} mark={mark} /> : null,
                                    isFold(item) ? (
                                      <div key={`f${item.seqs[0]}`} className="th-write th-calls">
                                        <FoldedCalls fold={item}>{item.rows.map(piece)}</FoldedCalls>
                                      </div>
                                    ) : (
                                      piece(item)
                                    ),
                                  ];
                                })}
                                {pending.length > 0 ? (
                                  <section className="th-batch th-out" aria-label="还没送到的消息">
                                    <PendingSaid
                                      rows={pending}
                                      head={firstOut(unread)}
                                      sendKey={sendKey}
                                      field={routerInput}
                                      foot
                                      over={(text) => {
                                        const name = goesTo(text, workers);
                                        return name && <DirectBox name={name} sending workers={workers} onWorker={worker} />;
                                      }}
                                      renderText={(part) => (
                                        <Inline text={part} workers={workers} onWorker={worker} />
                                      )}
                                    />
                                  </section>
                                ) : null}
                                </Requested.Provider>
                              </Pointing.Provider>
                            </Replying.Provider>
                          </Overviews.Provider>
                        </Recaps.Provider>
                      </CallFolds.Provider>
                      </PeerNavigation.Provider>
                    </MentionWorker.Provider>
                  </LiveWorkers.Provider>
                )}
                {/* Room under the last block, so that what the panel covers can be read above it. */}
                {panel ? <div className="apn-space" aria-hidden="true" /> : null}
              </div>
            </div>
            {reading.pending ? <ThreadWaiting title={title} /> : null}
            <ThreadTips root={scroll} />
            {!phone && <PeerWords root={scroll} />}
            {mobile ? null : (
              <MessageRail
                scroll={scroll}
                list={mineList}
                older={!!reading.hasOlder}
                marked={searchMarked}
                onPick={pickMine}
                onOlder={openMine}
              />
            )}
            {found?.jump && found.jump.token === landed && jump?.token === landed ? (
              <FoundAt
                key={landed}
                found={found}
                at={found.jump.entry}
                entry={entries.find((entry) => entry.seq === found.hit.seq)}
                scroll={scroll}
                content={content}
                phone={phone}
                arrived={arrived}
                onFull={reading.onFull}
                onWorker={onWorker}
                onClose={() => setFound(null)}
              />
            ) : null}
            {mobile ? (
              <SearchBack search={search} onBack={() => mobile.open('search')} onOver={endSearch} />
            ) : null}
            {showLatest ? (
              <button
                type="button"
                className={`latest${news ? ' news' : ''}`}
                aria-label={news ? '有新内容，读到最新' : '回到最新'}
                onClick={toLatest}
              >
                <ArrowDown size={mobile ? 18 : 15} aria-hidden />
              </button>
            ) : null}
          </div>
          <div className="dock">
            <div className="dock-in">
              {reading.handled && (
                <div className="th-more" role="status">
                  {reading.handled.words}
                  <button type="button" className="lnk" onClick={reading.handled.onClose}>
                    关闭
                  </button>
                </div>
              )}
              {commandError ? (
                <p className="cmd-err" role="alert">
                  {commandError}
                </p>
              ) : null}
              {failures.map((failure) => (
                <p key={failure.group} className="cmd-err" role="alert">
                  {failureWords(failure, groups)}
                </p>
              ))}
              {!ended && router.session ? (
                <RouterAuthAlert
                  key={router.session.id}
                  sessionId={router.session.id}
                  provider={work.meta?.defaults.router.provider ?? 'subscription'}
                  source={router.authMismatch && router.session.choice?.agent === 'claude' ? router.authSource : null}
                />
              ) : null}
              {notice ? (
                <RouterBar
                  phone={!!mobile}
                  busy={routerPending}
                  notice={notice}
                  router={router}
                  onRetry={onRetry}
                  onSwitchRouter={onSwitchRouter}
                />
              ) : null}
              {/* The panel hangs above this line: right on top of the bar, over the Thread. */}
              {panel ? <div className="apn-anchor">{panel}</div> : null}
              {mobile ? (
                <MobileActions
                  mobile={mobile}
                  work={work}
                  now={now}
                  onQuickReview={onQuickReview}
                  onEntry={onEntry}
                  deputySeen={deputySeen}
                />
              ) : ended ? null : (
                <>
                  <ReviewAsks now={now} onQuickReview={onQuickReview} />
                  <div className="asks-in" ref={asks}>
                    <AskBar questions={questions} now={now} onOpen={onGroup} />
                    {deputySeen ? <DeputyDecided questions={questions} seen={deputySeen} box={asks} /> : null}
                  </div>
                </>
              )}
              {!ended && coordinatorId && !!work.meta?.toolConfirmations?.length && (
                <BroadcastConfirmations key={coordinatorId} id={coordinatorId} requests={work.meta.toolConfirmations} />
              )}
              <PendingNote rows={notAsides} drawn={!historyOnly} scroll={scroll} onShow={toPending} />
              {ended ? null : (
                <BtwWaiting
                  questions={waitingAsides}
                  rows={asides}
                  lane={unread}
                  sendKey={sendKey}
                  field={routerInput}
                  workers={live}
                  onWorker={worker}
                />
              )}
              {ended ? (
                <div className="endbar">
                  <span>已经 end，只能看</span>
                  {onReopen ? (
                    <button type="button" className="lnk" onClick={onReopen}>
                      Reopen
                    </button>
                  ) : null}
                  {mobile || !onSearch ? null : (
                    <SearchButton {...searching} open={searchOpen} onOpenChange={setSearchOpen} from={searchFrom} />
                  )}
                </div>
              ) : (
                <>
                  <Composer
                    field={routerInput}
                    mobile={mobile}
                    autopilot={work.meta && onAutopilot && { now: work.meta.autopilot, change: onAutopilot }}
                    recap={work.recap?.last && askCommand ? { choices: work.recap, send: askCommand } : undefined}
                    overview={askOverview ? { busy: overviewBusy, ask: askOverview } : undefined}
                    broadcast={askCommand}
                    btw={askCommand && { send: askCommand, meta: work.meta, again: askAgain }}
                    shown={commandShown}
                    onShown={setCommandShown}
                    newestCards={{ recap: newestWritten(states), overview: newestWritten(overviewStates) }}
                    onCard={onEntry}
                    entries={entries}
                    now={now}
                    empty={!reading.pending && items.length === 0 && pending.length === 0}
                    drafts={drafts}
                    draftKey={draftKey}
                    onDraft={onDraft}
                    onCompose={onCompose}
                    onSend={() => {
                      said();
                      onSend();
                    }}
                    onReply={(target) => drafts.reply(draftKey, target)}
                    onReplied={toEntry && ((seq) => toEntry(seq, true))}
                    attachments={attachments}
                    workers={live}
                    sentTo={sentTo}
                    search={
                      mobile || !onSearch
                        ? undefined
                        : { ...searching, open: searchOpen, onOpenChange: setSearchOpen, from: searchFrom }
                    }
                  />
                </>
              )}
            </div>
          </div>
        </main>
      </ThreadToday.Provider>
    </FileLinks.Provider>
  );
}

/** Folds or unfolds the calls everywhere in the Thread; the same choice as 「显示调用细节」 in the view settings. */
function FoldButton({ folded, onFolded }: { folded: boolean; onFolded: (folded: boolean) => void }) {
  const label = folded ? '展开调用细节' : '收起调用细节';
  return (
    <HoverTip tip={label} named>
      <button
        type="button"
        className={`ib link${folded ? ' on' : ''}`}
        aria-label={label}
        onClick={() => onFolded(!folded)}
      >
        <Ic name={folded ? 'unfold' : 'fold'} />
      </button>
    </HoverTip>
  );
}

/**
 * Under the head while the Router has reminders not due yet (D296): only to look at, the Router keeps them.
 * Ended, they stay (they wake the Router once it is reopened) and the bar says so.
 */
function ReminderBar({
  reminders,
  now,
  ended,
}: {
  reminders: NonNullable<CoordinatorWork['reminders']>;
  now: Date;
  ended: boolean;
}) {
  const [open, setOpen] = useState(false);
  const clipped = useClipped(open, reminders[0]);
  const bar = reminderBar(reminders, now, { open, ended, clipped: clipped.value });
  if (!bar) return null;
  return (
    <div className={`rmd${open ? ' open' : ''}`} role="group" aria-label="Coordinator 留的提醒">
      {bar.note ? <p className="rmd-note">{bar.note}</p> : null}
      {bar.rows.map((row, index) => (
        <div key={row.id} className="rmd-row">
          <Ic name="clock" />
          <span className="rmd-at">{row.at}</span>
          <span className="rmd-t" ref={index === 0 ? clipped.ref : undefined}>
            {row.text}
          </span>
          {index === 0 && bar.toggle ? (
            <button type="button" className="rmd-more" aria-expanded={open} onClick={() => setOpen(!open)}>
              {bar.toggle}
            </button>
          ) : (
            <span />
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Whether the folded line of the soonest reminder is cut off where the page draws it (review B4),
 * measured again whenever its width changes. Open, the lines wrap and the last folded measure holds.
 */
function useClipped(open: boolean, first: { id: string; text: string } | undefined) {
  const ref = useRef<HTMLSpanElement>(null);
  const [value, setValue] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (open || !node) return;
    const measure = () => setValue(cutOff(node));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, first?.id, first?.text]);
  return { ref, value };
}

/** Some of the node's one line lies past its edge: its words are wider than its box. */
function cutOff(node: HTMLElement): boolean {
  if (node.scrollWidth > node.clientWidth) return true;
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect().width > node.getBoundingClientRect().width + 0.5;
}

function itemKey(item: DrawnPiece): string {
  if (item.kind === 'gap') return `g${item.after}`;
  if (item.kind === 'block') return `b${item.n}`;
  if (item.kind === 'between') return `e${item.entry.seq}`;
  if (item.kind === 'talk') return `t${item.entry.seq}`;
  if (item.kind === 'aside') return `a${item.entry.seq}`;
  if (item.kind === 'cancelled') return `c${item.entries[0]!.seq}`;
  return 'queued';
}

/** One dismissal per tab and Router session, only while the same mismatch persists. */
function RouterAuthAlert({
  sessionId,
  provider,
  source,
}: {
  sessionId: string;
  provider: string;
  source: string | null;
}) {
  const key = `vibench:router-auth:${sessionId}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (dismissed === null) return;
    try {
      if (dismissed === source) sessionStorage.setItem(key, dismissed);
      else sessionStorage.removeItem(key);
    } catch {
      // Storage refused: closing still works for this visit.
    }
    if (dismissed !== source) setDismissed(null);
  }, [key, dismissed, source]);

  if (!source || source === dismissed) return null;
  const { title, detail } = routerAuthWarning(provider, source);
  return (
    <div className="halt router-auth" role="alert">
      <span className="si si-error" aria-hidden="true" />
      <span className="halt-t">
        <span className="w">{title}</span>
        <span>{detail}</span>
      </span>
      <button
        type="button"
        className="ib link"
        aria-label="关闭 Coordinator 认证告警"
        onClick={() => setDismissed(source)}
      >
        <X size={17} />
      </button>
    </div>
  );
}

/**
 * Above the input while the Router stopped or waits: why, and what to do about it: another try, and once
 * the program gave up, another try on a new session.
 */
function RouterBar({
  phone,
  busy,
  notice,
  router,
  onRetry,
  onSwitchRouter,
}: {
  notice: RouterNotice;
  busy?: boolean;
  phone: boolean;
  /** The Router as the page has it: a held switch's words show only while that request stands (heldSwitchWords). */
  router: CoordinatorWork['router'];
  onRetry?: () => void | Promise<unknown>;
  onSwitchRouter?: () => Promise<RouterSwitchAnswer>;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [held, setHeld] = useState<HeldSwitch | null>(null);
  const heldWords = heldSwitchWords(held, router);
  // The mutation's busy prop arrives on the next render. Claim the click synchronously.
  const pending = useRef(false);
  const start = async (run: () => void | Promise<unknown>) => {
    if (busy || pending.current) return;
    pending.current = true;
    try {
      await run();
    } finally {
      pending.current = false;
    }
  };
  const switchRetry = () => {
    setFailure(null);
    setHeld(null);
    return onSwitchRouter?.().then(
      (answer) => {
        setHeld(heldSwitch(answer));
      },
      (error: unknown) => setFailure(commandFailure('switch', error)),
    );
  };
  return (
    <>
      {failure ? (
        <p className="cmd-err" role="alert">
          {failure}
        </p>
      ) : null}
      {heldWords ? (
        <p className="cmd-err" role="alert">
          {heldWords}
        </p>
      ) : null}
      <div className={`halt${notice.tone === 'error' ? '' : ' plain'}`} role="status" aria-label="Coordinator 的状态">
        <span className={`si si-${notice.tone === 'error' ? 'error' : 'waiting_system'}`} aria-hidden="true" />
        <HoverTip tip={`${notice.title}：${notice.detail}`} named>
          <span className="halt-t">
            <span className="w">{notice.title}</span>
            <span>{notice.detail}</span>
          </span>
        </HoverTip>
        {notice.retry && onRetry && (!phone || (notice.tone === 'error' && !notice.switchRetry)) ? (
          <button type="button" className="halt-b" disabled={busy} onClick={() => void start(onRetry)}>
            {notice.retry}
          </button>
        ) : null}
        {notice.switchRetry && onSwitchRouter ? (
          <button type="button" className="halt-b" disabled={busy} onClick={() => void start(switchRetry)}>
            换一条会话再试
          </button>
        ) : null}
      </div>
    </>
  );
}

/** What a piece of the Thread needs of the Questions. */
interface Asked {
  questions: readonly CoordinatorQuestion[];
  groups: readonly QuestionGroup[];
  onCard: (n: number) => void;
  onGroup?: (group: QuestionGroup) => void;
}

/**
 * One piece of the Thread: a block, a record between blocks, a talk, what waits. Skipped while its props are
 * the same, so each of them is: what it draws kept as it was (useKept), callbacks stable (useStable), the
 * Workers by their names, and the Router's state only for the piece that shows it (apps/web/AGENTS.md).
 */
const ThreadPiece = memo(function ThreadPiece({
  item,
  folded,
  ended,
  life,
  router,
  retried,
  switchPending,
  recap,
  overview,
  holds = null,
  workers,
  onWorker,
  onGap,
  onFull,
  asked,
  asides,
}: {
  asked: Asked;
  asides: AsideActions;
  item: DrawnPiece;
  /** The calls are drawn as one line each time (CallFolds' `folded`). */
  folded: boolean;
  ended: boolean;
  /** Given to a block still being worked on and to what waits, which say how the Router is; not to the others. */
  life?: CoordinatorLife;
  router?: Pick<
    CoordinatorDetail['router'],
    'state' | 'reason' | 'autoRetries' | 'interrupting' | 'retrying' | 'session'
  >;
  /** A stop of the Router's the Server already retried by itself. */
  retried: boolean;
  /** The switch_requested record that still waits for the next batch (pendingSwitchRequest). */
  switchPending: boolean | 'first';
  /** The state of a block's Recap card and of its Overview card. */
  recap?: RecapState;
  overview?: RecapState;
  /** Given to what waits: for how many minutes more it does for the user to speak (holdMinutes). */
  holds?: number | null;
  workers: readonly WorkerView[];
  onWorker: (name: string, session?: number) => void;
  onGap?: ReadGap;
  onFull?: (seq: number) => void;
}) {
  redrawn('ThreadPiece', itemKey(item));
  if (item.kind === 'gap') return <GapRow gap={item} onGap={onGap} />;
  const input = (entry: ThreadEntry) => <Input entry={entry} workers={workers} onWorker={onWorker} asked={asked} />;
  const row = (each: ThreadInput | ThreadCancelled | ThreadGap | ThreadRestart | PeerGroup) => {
    if (each.kind === 'peers')
      return (
        <PeerRun
          key={'peers:' + each.entries[0]!.seq}
          entries={each.entries}
          workers={workers}
          onWorker={onWorker}
          wrap={(entry, child) => (
            <Entry key={entry.seq} entry={entry} onFull={onFull}>
              {child}
            </Entry>
          )}
        />
      );
    if ('seq' in each)
      return (
        <Entry key={each.seq} entry={each} onFull={onFull}>
          {input(each)}
        </Entry>
      );
    if (each.kind === 'gap') return <GapRow key={itemKey(each)} gap={each} onGap={onGap} />;
    if (each.kind === 'restart')
      return (
        <RestartRow key={`r${each.entries[0]!.seq}`} entries={each.entries} workers={workers} onWorker={onWorker} />
      );
    return (
      <CancelledLine key={itemKey(each)} entries={each.entries} place="thread" time={<When at={each.entries[0]!.at} />}>
        {input}
      </CancelledLine>
    );
  };
  if (item.kind === 'cancelled') return row(item);
  if (item.kind === 'aside')
    return <BtwCard item={item} workers={workers} onWorker={onWorker} onFull={onFull} actions={asides} />;
  if (item.kind === 'talk')
    return (
      <p className="th-sys" data-anchor={item.entry.seq}>
        <Ic name="send" />
        <span>
          <NamedWords text={talkWords(item.worker)} workers={workers} onWorker={onWorker} />
          <button
            type="button"
            className="lnk th-talk"
            onClick={() => onWorker(item.worker, item.session ?? undefined)}
          >
            看这段对话
          </button>
          <TalkHeld entry={item.entry} />
          <CancelButton entry={item.entry} place="thread" />
        </span>
        <When at={item.entry.at} />
      </p>
    );
  // Words that were dropped (their files never reached the device) stand where they were said, as said.
  if (item.kind === 'between' && (item.entry.kind === 'user.message' || item.entry.kind === 'worker.message'))
    return (
      <Entry entry={item.entry} onFull={onFull}>
        <Input entry={item.entry} workers={workers} onWorker={onWorker} asked={asked} />
      </Entry>
    );
  if (item.kind === 'between')
    return asksQuestion(item.entry) || asksReview(item.entry) ? (
      <div data-anchor={item.entry.seq}>
        <ToolName entry={item.entry} />
        {asksReview(item.entry) ? (
          <ReviewCard entry={item.entry} />
        ) : (
          <AskedAt entry={item.entry} workers={workers} onWorker={onWorker} asked={asked} ended={ended} />
        )}
      </div>
    ) : (
      <BetweenRow
        entry={item.entry}
        workers={workers}
        onWorker={onWorker}
        inProgress={item.inProgress}
        retried={retried}
        switchPending={switchPending}
      />
    );
  if (item.kind === 'queued')
    return (
      <section className="th-batch th-queued" aria-label="排着">
        <span className="th-cap">{queuedCaption(life!, router!, countWords(item.entries), holds)}</span>
        {peerRuns(item.rows).map(row)}
      </section>
    );
  const halt = item.processing && !item.reply ? blockHalt(life!, router!) : null;
  // The card says it is being worked on.
  const live = item.processing && !item.reply && !halt && recap !== 'writing' && overview !== 'writing';
  // A card says itself that it was stopped: the line only when it has more to say.
  const stopped =
    item.interrupted && ((!recap && !overview) || item.interrupted.workers.length > 0 || item.interrupted.left > 0)
      ? item.interrupted
      : null;
  const action = (row: ActionRow) => (
    <div
      key={actionKey(row)}
      data-anchor={actionKey(row)}
      data-holds={row.kind === 'tools' ? row.entries.map((entry) => entry.seq).join(' ') : undefined}
      data-call={row.kind === 'question' || row.kind === 'review' ? undefined : ''}
    >
      {row.kind !== 'tools' && <ToolName entry={row.entry} />}
      <Action row={row} workers={workers} onWorker={onWorker} asked={asked} ended={ended} />
    </div>
  );
  return (
    <article className="th-turn" aria-label={`第 ${item.n} 块`} data-block={item.n}>
      <div className="th-batch">
        {item.caption ? <span className="th-cap">{item.caption}</span> : null}
        {peerRuns(item.rows).map(row)}
      </div>
      {item.cardCalls?.map((c) => (
        <ToolName key={c.seq} entry={c} />
      ))}
      {item.recap ? <RecapCard n={item.n} recap={item.recap} /> : null}
      {item.overview ? <OverviewCard n={item.n} card={item.overview} /> : null}
      {item.actions.length > 0 || halt || live || stopped ? (
        <div className="th-acts">
          {(folded ? foldActions(item.actions) : item.actions).map((row) =>
            isFold(row) ? (
              <FoldedCalls key={`f${row.seqs[0]}`} fold={row}>
                {row.rows.map(action)}
              </FoldedCalls>
            ) : (
              action(row)
            ),
          )}
          {halt ? (
            <div className={`th-row${halt.tone === 'error' ? ' err' : ''}`} role="status">
              <Ic name={halt.tone === 'error' ? 'alert' : 'stop'} />
              <span className="bd">
                <span className="ln">
                  <span className="t">{halt.text}</span>
                </span>
              </span>
            </div>
          ) : live ? (
            <RouterAtWork router={router!} />
          ) : stopped ? (
            <div className="th-row">
              <Ic name="stop" />
              <span className="bd">
                <span className="t">
                  <NamedWords text={interruptedWords(stopped)} workers={workers} onWorker={onWorker} />
                </span>
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
      {item.reply?.kind === 'router.turn_end' ? (
        <Entry entry={item.reply} onFull={onFull}>
          <Replyable
            entry={item.reply}
            className="reply-wrap"
            other={item.reply.truncated ? undefined : { copy: item.reply.content.reply }}
          >
            <div className="reply">
              <Rich text={item.reply.content.reply} workers={workers} onWorker={onWorker} />
            </div>
            {/* In the space under the block: it takes no height. Only the whole reply is copied. */}
            <div className="rfoot">
              <When at={item.reply.at} />
              {item.reply.truncated ? null : <CopyReply text={item.reply.content.reply} />}
              <ReplyButton entry={item.reply} />
            </div>
          </Replyable>
        </Entry>
      ) : null}
    </article>
  );
});

/** Where the Router asked: the group's card. */
function AskedAt({
  entry,
  workers,
  onWorker,
  asked,
  ended,
}: {
  entry: ThreadEntry;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
  asked: Asked;
  ended: boolean;
}) {
  const group = asked.groups.find((each) => each.askedEntry === entry.seq);
  // The Thread can be a read ahead of the overview that has the Questions: the call, until then.
  return group ? (
    <GroupCard
      group={group}
      all={asked.questions}
      ended={ended}
      workers={workers}
      onWorker={onWorker}
      onOpen={asked.onGroup}
    />
  ) : (
    <div className="th-row tool">
      <Ic name="tool" />
      <span className="bd">
        <span className="ln">
          <span className="t">{askLabel(entry.links)}</span>
        </span>
      </span>
      <span className="end">
        <When at={entry.at} />
      </span>
    </div>
  );
}

/** Include both boundaries in the piece so filling from below also changes the memoized row. */
function GapRow({ gap, onGap }: { gap: ThreadGap; onGap?: ReadGap }) {
  const count = gap.before! - gap.after - 1;
  return (
    <div className="th-more th-gap">
      <span>中间 {count} 条没有显示</span>
      <button type="button" className="lnk" onClick={() => onGap?.(gap.after)}>
        {count > THREAD_PAGE ? '接着上面读' : '读出来'}
      </button>
      {count > THREAD_PAGE && (
        <button type="button" className="lnk" onClick={() => onGap?.(gap.after, gap.before)}>
          接着下面读
        </button>
      )}
    </div>
  );
}

function actionKey(row: ActionRow): number {
  return row.kind === 'tools' ? row.entries[0]!.seq : row.entry.seq;
}

/** One entry's place in the scroll (`data-anchor`), with the way to the rest of a text cut short. */
function Entry({
  entry,
  onFull,
  children,
}: {
  entry: ThreadInput;
  onFull?: (seq: number) => void;
  children: ReactNode;
}) {
  const { folded } = useContext(CallFolds);
  const writes = entry.writes?.map((write) => <CallRow key={write.seq} entry={write} />);
  const fold = folded && entry.writes ? foldWrites(entry.writes) : null;
  return (
    <>
      {writes && (
        <div className="th-acts th-work">{fold ? <FoldedCalls fold={fold}>{writes}</FoldedCalls> : writes}</div>
      )}
      <div className="th-entry" data-anchor={entry.seq}>
        {children}
        {entry.truncated && entry.kind !== 'user.message' ? (
          <button type="button" className="lnk" onClick={() => onFull?.(entry.seq)}>
            这条太长，只读了开头。显示全文
          </button>
        ) : null}
      </div>
    </>
  );
}

/** One entry of a batch: the user's words or answer, a Worker's reply, a system message. */
function Input({
  entry,
  workers,
  onWorker,
  asked,
}: {
  entry: ThreadEntry;
  workers: readonly WorkerView[];
  onWorker: (name: string, session?: number) => void;
  asked: Asked;
}) {
  if (entry.kind === 'user.answer') {
    const links = entry.links.filter((each) => !Number.isNaN(questionNumber(each)));
    const copy = entry.truncated ? undefined : ownText(entry, asked.questions);
    return (
      <Replyable entry={entry} className="ub-wrap" other={copy ? { copy } : undefined} questions={asked.questions}>
        <div className="ub-main">
          <div className="ub-top">
            <AnswerBox
              links={links}
              questions={asked.questions}
              onGo={() => asked.onCard(questionNumber(links[0]))}
            />
            {/* As written: no marks are read into an answer. */}
            <div className="ub">
              {answerLines(entry.content, asked.questions, links).map((line) =>
                line.n === null ? (
                  <Fragment key="one">{line.words}</Fragment>
                ) : (
                  <div key={line.n} className="ub-line">
                    <ShortRef id={`Q${line.n}`} />
                    {line.words}
                  </div>
                ),
              )}
              {'answers' in entry.content && entry.content.note && (
                <div className="ub-line">
                  <span className="id">整组补充</span>
                  {entry.content.note}
                </div>
              )}
            </div>
          </div>
          <OwnFoot entry={entry} copy={copy} questions={asked.questions} />
        </div>
      </Replyable>
    );
  }
  if (isPeerMessage(entry))
    return <PeerRun entries={[entry]} workers={workers} onWorker={onWorker} wrap={(_, child) => child} />;
  if (entry.kind === 'user.message') return <Said entry={entry} workers={workers} onWorker={onWorker} />;
  if (entry.kind === 'worker.message') {
    const open = () => onWorker(entry.from, entry.session?.n);
    return (
      <Replyable entry={entry} className="rw" other={{ open }}>
        <div className="th-row worker-message">
          <Ic name="in" />
          <div className="bd">
            <div className="ln">
              <WorkerName
                className="who"
                name={entry.from}
                workers={workers}
                onWorker={(name) => onWorker(name, entry.session?.n)}
              />
                <span>回合中发出，当时仍在工作</span>
            </div>
            <LongWords seq={entry.seq} text={entry.content.text} />
          </div>
          <ReplyButton entry={entry} />
          <When at={entry.at} />
        </div>
      </Replyable>
    );
  }
  if (entry.kind === 'worker.turn_end')
    return <TurnEnd entry={entry} workers={workers} onWorker={onWorker} questions={asked.questions} />;
  const said = spokenEvent(entry);
  if (said)
    return (
      <div className="th-row wraps">
        <Ic name={said.icon} />
        <span className="bd">
          <span className="ln">
            <span className="who">{said.who}</span>
            <span className="t">
              <Inline text={said.words} workers={NO_WORKERS} />
            </span>
          </span>
        </span>
        <span className="end">
          <When at={entry.at} />
        </span>
      </div>
    );
  return (
    <div className={`th-row${systemWraps(entry) ? ' wraps' : ''}`}>
      <Ic name="clock" />
      <span className="bd">
        <span className="ln">
          <span className="who">系统</span>
          <span className="t">
            <SystemLine entry={entry} text={systemWords(entry)} workers={workers} onWorker={onWorker} />
          </span>
        </span>
        <SystemDetail entry={entry} />
      </span>
      <span className="end">
        <When at={entry.at} />
      </span>
    </div>
  );
}

/**
 * A Worker's reply at the end of its turn, one line that opens its session; what the turn submitted under it. The ↩
 * stands over the line's end, not in it: a button is not put in another. On the phone, where a tap opens the
 * actions, the line is no button and its name alone opens the session.
 */
function TurnEnd({
  entry,
  workers,
  onWorker,
  questions,
}: {
  entry: ThreadEntry & { kind: 'worker.turn_end' };
  workers: readonly WorkerView[];
  onWorker: (name: string, session?: number) => void;
  questions: readonly CoordinatorQuestion[];
}) {
  const replying = useContext(Replying);
  const { git, artifacts: submitted = [], proposed } = entry.content;
  const task = entry.links.find((link) => /^T\d+$/.test(link));
  const able = replying !== null && replyTarget(entry) !== null;
  const taps = able && replying.phone;
  const open = () => onWorker(entry.from);
  const line = (
    <>
      <Ic name="in" />
      <span className="bd">
        <span className="ln">
          <WorkerName className="who" name={entry.from} workers={workers} onWorker={taps ? open : undefined} />
          {task ? <span className="tid">{task}</span> : null}
          <span className="t ex">{workerReplyLine(entry.content)}</span>
        </span>
      </span>
      <span className="end">
        {git && (git.headChanged || git.dirty > 0) ? (
          <span className="git">
            <Ic name="branch" />
            {git.headChanged && git.branch ? (
              <HoverTip tip={git.branch} named>
                <span className="branch">{git.branch}</span>
              </HoverTip>
            ) : null}
            {git.headChanged ? <span className="commit">· {git.head?.slice(0, 7)}</span> : null}
            {git.dirty > 0 ? <span className="dirty">有未提交的改动</span> : null}
          </span>
        ) : null}
        {able ? <span className="rp-room" aria-hidden /> : null}
        <When at={entry.at} />
      </span>
    </>
  );
  return (
    <>
      <Replyable entry={entry} className="rw" other={{ open }}>
        {taps ? (
          <div className="th-row turn-end">{line}</div>
        ) : (
          <>
            <button type="button" className="th-row turn-end" onClick={open}>
              {line}
            </button>
            {able ? (
              <span className="rp-over">
                <ReplyButton entry={entry} />
                <WhenRoom at={entry.at} />
              </span>
            ) : null}
          </>
        )}
      </Replyable>
      {/* What the turn submitted, under its reply: however many, the Thread grows by these tags only (D271). */}
      {submitted.length > 0 ? (
        <div className="th-files">
          <ArtifactChips items={submitted} max={2} reminds label={`${entry.from} 这一回合交的文件`} />
        </div>
      ) : null}
      {proposed?.length ? <ProposalTag seq={entry.seq} ids={proposed} questions={questions} /> : null}
    </>
  );
}

/**
 * A Worker's words in a turn, folded to their first six lines when longer (CSS, so the cut follows the width) and
 * opened in place. Open or not is kept by seq for the history entry: what arrives later, or the batch taking the
 * message, does not close it again.
 */
function LongWords({ seq, text }: { seq: number; text: string }) {
  const { settle } = useContext(CallFolds);
  const [open, setOpen] = useEntryState(`worker-message:${seq}`, false);
  const [cut, setCut] = useState(false);
  const words = useRef<HTMLSpanElement>(null);
  const pressed = useRef(false);
  useLayoutEffect(() => {
    const element = words.current;
    if (!element || open) return;
    const measure = () => setCut(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, text]);
  // Opened at the end, the words grow under the reader: the follower must not pull them up to the end.
  // Closed below their start, the reader is taken back to it rather than left further down the Thread.
  useLayoutEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    settle();
    if (!open) words.current?.closest('.th-row')?.scrollIntoView({ block: 'nearest' });
  }, [open, settle]);
  return (
    <>
      <span ref={words} className={`full${open ? '' : ' clamp'}`}>
        {text}
      </span>
      {cut || open ? (
        <button
          type="button"
          className="lnk more"
          aria-expanded={open}
          onClick={() => {
            pressed.current = true;
            setOpen(!open);
          }}
        >
          {open ? '收起' : '展开全文'}
        </button>
      ) : null}
    </>
  );
}

/** The Workers' processes that stopped and came back in one restart, in one line. */
function RestartRow({
  entries,
  workers,
  onWorker,
}: {
  entries: readonly ThreadEntry[];
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
}) {
  return (
    <div className="th-entry" data-anchor={entries[0]!.seq} data-holds={entries.map((entry) => entry.seq).join(' ')}>
      <div className="th-row wraps">
        <Ic name="clock" />
        <span className="bd">
          <span className="ln">
            <span className="who">系统</span>
            <span className="t">
              <NamedWords text={restartWords(entries)} workers={workers} onWorker={onWorker} />
            </span>
          </span>
        </span>
        <span className="end">
          <When at={entries[0]!.at} />
        </span>
      </div>
    </div>
  );
}

/**
 * What a system record says. That the models changed marks the names in its lines, a role's not being a Worker's; nor
 * is a worktree's, which is often that of the Worker who made it.
 */
function SystemLine({ entry, text, ...named }: { entry: ThreadEntry } & ComponentProps<typeof NamedWords>) {
  const worktree = worktreeNamed(entry);
  if (worktree)
    return (
      <>
        {worktree}
        <NamedWords text={text.slice(worktree.length)} {...named} />
      </>
    );
  if (!isModelsChanged(entry)) return <NamedWords text={text} {...named} />;
  return text.split('\n').map((line, index) => (
    <span key={index} className="line">
      <Inline text={line} workers={NO_WORKERS} />
    </span>
  ));
}

/** What Autopilot and the deputy did, under their own names. */
function spokenEvent(entry: ThreadEntry): { icon: string; who: string; words: string } | null {
  if (entry.kind !== 'system.event') return null;
  const { content } = entry;
  if (content.event === 'question_decided') return { icon: 'in', who: 'deputy', words: decidedLine(content) };
  if (content.event === 'file_reviewed') return { icon: 'in', who: 'deputy', words: reviewedWords(content) };
  if (content.event !== 'autopilot_switched') return null;
  return { icon: 'autopilot', who: 'Autopilot', words: switchedWords(content) };
}

/** How the line about a worktree begins: the worktree and its name (`systemWords`). */
function worktreeNamed(entry: ThreadEntry): string | null {
  if (entry.kind !== 'system.event') return null;
  const { content } = entry;
  const events = ['worktree_recycled', 'worktree_idle', 'worktree_restore_failed'];
  return events.includes(content.event) && 'name' in content ? `worktree ${content.name}` : null;
}

const isModelsChanged = (entry: ThreadEntry) =>
  entry.kind === 'system.event' && entry.content.event === 'models_changed';

/**
 * The words a system record carries beyond its line, each whole (the due reminders'), or what the change of
 * models it tells of does not touch.
 */
function SystemDetail({ entry }: { entry: ThreadEntry }) {
  if (isModelsChanged(entry))
    return (
      <span className="note">
        {MODELS_CHANGED_NOTE} <Link to={paths.models()}>模型页面</Link>
      </span>
    );
  const before = entry.kind === 'system.event' && entry.content.event === 'guidelines_changed';
  return systemDetail(entry).map((text, index) => (
    <span key={index} className={before ? 'full before' : 'full'}>
      {text}
    </span>
  ));
}

function Action({
  row,
  workers,
  onWorker,
  asked,
  ended,
}: {
  row: ActionRow;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
  asked: Asked;
  ended: boolean;
}) {
  const debug = useDebug();
  const live = useContext(LiveWorkers) ?? workers;
  if (row.kind === 'question')
    return <AskedAt entry={row.entry} workers={workers} onWorker={onWorker} asked={asked} ended={ended} />;
  if (row.kind === 'broadcast')
    return (
      <div role="status" className="bm-result">
        <b>广播模型</b>　{row.result}
      </div>
    );
  if (row.kind === 'review') return <ReviewCard entry={row.entry} />;
  if (row.kind === 'issue') return <IssueCallCard entry={row.entry} call={row.call} />;
  // What it was opened with, the role's defaults included, is in its registration, not in the call.
  const opened = row.kind === 'open_worker' ? live.find((worker) => worker.name === row.name) : undefined;
  if (row.kind === 'open_worker')
    return (
      <button type="button" className="th-row mk" onClick={() => onWorker(row.name)}>
        <Ic name="bot" />
        <span className="bd">
          <span className="ln">
            <span className="t">
              创建 <WorkerName name={row.name} workers={workers} />
              {row.role ? <span className="role">{row.role}</span> : null}
              {opened ? (
                <span className="model">
                  {row.role ? '· ' : ''}
                  {workerFacts(opened).setup}
                </span>
              ) : null}
            </span>
          </span>
          <span className="sub">
            {row.task ? <span className="tid">{row.task}</span> : null}
            {firstLine(row.message)}
          </span>
        </span>
        <span className="end">
          <When at={row.entry.at} />
        </span>
      </button>
    );
  if (row.kind === 'message_worker')
    return (
      <button type="button" className="th-row" onClick={() => onWorker(row.name)}>
        <Ic name="send" />
        <span className="bd">
          <span className="ln">
            <span className="t">
              发给 <WorkerName name={row.name} workers={workers} />：{firstLine(row.message)}
            </span>
          </span>
        </span>
        <span className="end">
          <When at={row.entry.at} />
        </span>
      </button>
    );
  if (row.kind === 'archive_worker')
    return (
      <button type="button" className="th-row" onClick={() => onWorker(row.name)}>
        <Ic name="archive" />
        <span className="bd">
          <span className="ln">
            <span className="t">
              归档 <WorkerName name={row.name} workers={workers} />
            </span>
          </span>
        </span>
        <span className="end">
          <When at={row.entry.at} />
        </span>
      </button>
    );
  return (
    <div className="th-row tool">
      <Ic name="tool" />
      <span className="bd">
        <span className="ln">
          <span className="t">
            {debug
              ? row.entries.map((entry, i) => (
                  <Fragment key={entry.seq}>
                    {i ? ' · ' : ''}
                    <ToolName entry={entry} label={row.labels[i]} />
                  </Fragment>
                ))
              : row.labels.join(' · ')}
          </span>
        </span>
      </span>
      <span className="end">
        <When at={row.entries[0]!.at} />
      </span>
    </div>
  );
}

/**
 * The user's words, under 「已处理 F13 …」 when they report a Flag, or what they did with files and said of them whole
 * (「LGTM A3-2 搜索接口的 plan」): over it what they are about (`AboutBox`): the message they reply to, the Worker they went
 * to, the files they comment on; the bubble, each placeholder of a file as its name; the files under it; and at the end
 * one line (`OwnFoot`), where it also says what became of the words while the files are still being put on the device or
 * once they never were (API 92). Files or comments alone with blank words have no bubble.
 */
function Said({
  entry,
  workers,
  onWorker,
}: {
  entry: ThreadEntry & { kind: 'user.message' };
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
}) {
  const held = heldWords(entry);
  // 「取消发送」 and the rest of its line; an ended Coordinator has none.
  const cancellable = useContext(CancelMessages) !== null;
  const waits = isWaiting(entry) && (cancellable || held !== null);
  const start = firstMessage(entry);
  const showIssue = useContext(OpenIssueDialog);
  const { list } = useContext(Artifacts);
  const files = useMemo(() => looseFiles(entry), [entry]);
  if (onlyShelved(entry) || onlyRead(entry)) return <ReviewLine entry={entry} />;
  const said = filesSaidText(entry, (id) => storedArtifact(id, list)?.title);
  const { handled, shelved } = entry.content;
  const text =
    start?.text ??
    [handled && handledWords(handled), shelved && shelfWords(shelved), entry.content.text, said]
      .filter(Boolean)
      .join('\n');
  // Only the beginning was read: that is not the message.
  const own = ownText(entry);
  const copy = entry.truncated ? undefined : isBlank(own) ? text : own;
  // Cancelled, they went to nobody.
  const direct = isCancelled(entry) ? null : sentDirectTo(entry);
  const replied = replyTo(entry);
  // Just drawn here as words on their way: the bubble fills once, going on where it is when the row moves
  // (from those that wait into the Router's turn), and its pictures stay until the host's are read.
  const { sendId } = entry;
  const outbox = useContext(Sending)?.outbox;
  const [filling] = useState(() => (sendId === undefined ? undefined : outbox?.filling(sendId)));
  const picture = useOwnPictures(sendId);
  return (
    <Pictures.Provider value={picture}>
      <Replyable
        entry={entry}
        className={filling === undefined ? 'ub-wrap' : 'ub-wrap ub-fills'}
        style={filling ? { animationDelay: `-${filling}ms` } : undefined}
        other={copy && !isBlank(copy) ? { copy } : undefined}
      >
        {start && (
          <div className="th-start">
            <div className="th-tags">
              {start.issues.map((issue) => {
                const label = (
                  <>
                    <span className="id">#{issue.number}</span>
                    {issue.title}
                  </>
                );
                return showIssue ? (
                  <button
                    key={issue.id}
                    type="button"
                    aria-haspopup="dialog"
                    onClick={(event) => showIssue(issue.number, event.currentTarget)}
                  >
                    {label}
                  </button>
                ) : (
                  <span key={issue.id}>{label}</span>
                );
              })}
            </div>
            <div className="th-prefix">
              <span>系统附加</span>
              {start.prefix}
            </div>
          </div>
        )}
        <div className="ub-main">
          <div className="ub-top">
            {replied === null ? null : <ReplyBox seq={replied} />}
            {direct ? <DirectBox name={direct} workers={workers} onWorker={onWorker} /> : null}
            <AnnotationBoxes entry={entry} />
            {((!start && !pointedComments(entry).length) || text || entry.truncated || files.length > 0) && (
              <SentMessage
                text={text}
                at={entry.at}
                files={files}
                preview={entry.truncated ? entry.seq : undefined}
                renderText={(part) => (
                  <Inline
                    text={part}
                    issuesOnly={!!start}
                    literal={!!handled || !!shelved}
                    workers={workers}
                    onWorker={onWorker}
                  />
                )}
              />
            )}
          </div>
          <SaidWithPictures entry={entry} />
          <OwnFoot entry={waits ? undefined : entry} copy={copy}>
            {held ? (
              <span role="status" className={held.tone === 'error' ? 'w bad' : 'w'}>
                {held.text}
              </span>
            ) : null}
            <SendNowButton entry={entry} />
            <CancelButton entry={entry} place="thread" />
          </OwnFoot>
        </div>
      </Replyable>
    </Pictures.Provider>
  );
}

/** How much room the buttons of so many commands need (broadcast.css, btw.css); fewer have the least. */
const UNDER: Record<number, string | undefined> = { 3: 'three', 4: 'four' };

/** Whom words on their way go to straight, as far as the page can tell; the host says to whom they went. */
function goesTo(text: string, workers: readonly WorkerView[]): string | null {
  const name = mentionedAtStart(text);
  return workers.some((worker) => worker.name === name && worker.status === 'active' && !isBtw(worker)) ? name : null;
}

/** After the row of a talk: what became of its first words while they wait or once they never went (API 101). */
function TalkHeld({ entry }: { entry: ThreadEntry }) {
  const held = heldWords(entry);
  if (!held) return null;
  return (
    <span
      role="status"
      className={`ml-2 text-xs ${held.tone === 'error' ? 'text-danger-ink' : 'text-muted-foreground'}`}
    >
      {held.text}
    </span>
  );
}

/**
 * Between blocks: a Worker's writes (Tasks created or dropped, a comment on an Issue, a draft), a call of
 * the Router made in no block (a turn of its own, or one still going: a built-in one of an in-project
 * Router, or one on an Issue), a record of the system.
 */
function BetweenRow({
  entry,
  workers,
  onWorker,
  retried,
  switchPending,
  inProgress,
}: {
  entry: ThreadEntry;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
  retried: boolean;
  switchPending: boolean | 'first';
  inProgress?: boolean;
}) {
  if (entry.kind === 'router.call' || entry.kind === 'worker.call')
    return <CallRow entry={entry} inProgress={inProgress} />;
  return (
    <p
      className={
        entry.kind === 'system.event' && entry.content.event === 'session_switched' ? 'th-sys th-switch' : 'th-sys'
      }
      data-anchor={entry.seq}
    >
      <Ic name="info" />
      <span>
        {entry.kind === 'router.turn_end' ? (
          firstLine(entry.content.reply)
        ) : (
          <SystemLine
            entry={entry}
            text={systemWords(entry, retried, switchPending)}
            workers={workers}
            onWorker={onWorker}
          />
        )}
        <SystemDetail entry={entry} />
      </span>
      <When at={entry.at} />
    </p>
  );
}

function CallRow({ entry, inProgress }: { entry: ThreadEntry; inProgress?: boolean }) {
  const call = issueCall(entry);
  const tasks = workerCallLine(entry);
  return (
    <div className={call || tasks ? 'th-write' : undefined} data-anchor={entry.seq} data-call="">
      {(call || tasks) && <ToolName entry={entry} />}
      {call ? (
        <IssueCallCard entry={entry} call={call} inProgress={inProgress} />
      ) : (
        <div className={tasks ? 'th-row' : 'th-row tool'}>
          <Ic name={tasks ? 'tasks' : 'tool'} />
          <span className="bd">
            <span className="ln">
              {entry.kind === 'worker.call' ? <WorkerLabel name={entry.from} /> : null}
              <span className="t">{tasks ?? <ToolName entry={entry} label={toolLabel(entry)} />}</span>
            </span>
          </span>
          <span className="end">
            {inProgress && <span>回合中</span>}
            <When at={entry.at} />
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Enter sends, Shift+Enter is a new line, Enter while picking characters in an IME does not count.
 * The draft and its send are the owner's (lib/coordinator-draft.ts): sent, the words leave it at once and stand at
 * the Thread's end (PendingSaid.tsx), and the next ones can go. Files come as on the issue form: pasted or dropped
 * into the text, their placeholders where the caret is, or picked with 「添加附件」; the words go
 * once every file is uploaded, and may then be blank.
 *
 * An `@` at the very start, with the caret in that stretch, lists the active Workers whose names start
 * with what follows (lib/coordinator-mention.ts; web.md P8); the focus stays in the input, as on the
 * ProjectPicker. A `/` there lists the commands the same way (COMMANDS), which also make the buttons under the
 * input, or the 「命令」 menu where those have no room. Up and down pick, Enter or Tab fills it in, Esc
 * closes the list until the words change. Whom the words go to is the Server's to say: the input does not mark it.
 */
function Composer({
  field,
  mobile,
  autopilot,
  recap,
  overview,
  broadcast,
  btw,
  shown,
  onShown,
  newestCards,
  onCard,
  entries,
  now,
  empty,
  drafts,
  draftKey,
  onDraft,
  onCompose,
  onSend,
  onReply,
  onReplied,
  attachments,
  workers,
  sentTo,
  search,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  mobile?: MobileWork;
  /** Without it the button only shows where Autopilot will be. */
  autopilot?: { now: AutopilotNow; change: AutopilotSend };
  /** Without it there is nothing to ask a Recap of, or no one to ask. */
  recap?: RecapSending;
  /** Without it no one to ask. */
  overview?: OverviewSending;
  broadcast?: CommandSend;
  btw?: Pick<ComponentProps<typeof BtwStart>, 'send' | 'meta' | 'again'>;
  /** The command whose window is open on the desktop; not used on the phone. */
  shown: CommandKey | null;
  onShown: Dispatch<SetStateAction<CommandKey | null>>;
  /** The block of the newest Recap and of the newest Overview written. */
  newestCards: Record<'recap' | 'overview', number | null>;
  /** Takes the reader to a card of theirs, by its entry. */
  onCard?: (seq: number) => void;
  entries: readonly ThreadEntry[];
  now: Date;
  empty: boolean;
  drafts: DraftStore;
  draftKey: string;
  onDraft: (text: string) => void;
  /** An input method began picking characters in the input (DraftStore.compose); call what it returns when done. */
  onCompose: () => () => void;
  onSend: () => void;
  /** Has the words reply to a message; null: to none. */
  onReply: (target: ReplyTarget | null) => void;
  /** Takes the reader to the message replied to. */
  onReplied?: (seq: number) => void;
  attachments?: boolean;
  workers: readonly WorkerView[];
  /** The Worker the last words went straight to, until the user types or sends again. */
  sentTo: string | null;
  /** 「搜索消息」 on the line under the input (the desktop's). */
  search?: ComponentProps<typeof SearchButton>;
}) {
  const phone = !!mobile;
  // Read here, and not by the page: a key typed redraws the input alone.
  const draft = useDraft(drafts, draftKey, field);
  const box = useRef<HTMLDivElement>(null);
  // Where the caret is, for the candidates of an `@` or a `/` at the start.
  const [caret, setCaret] = useState(0);
  const { outbox } = useOutgoing();
  const files = useComposerFiles(
    field,
    draft,
    onDraft,
    attachments ? draftFiles(drafts, draftKey, draft, outbox) : undefined,
    { draftKey, row: phone, onCaret: setCaret },
  );
  const composition = useComposition(onCompose);
  const { lastSelection } = files;
  // With files, a button says how they go (KI-162).
  const button = phone ? undefined : sendButton(draft);
  // The words the candidates' list was closed on with Esc.
  const [dismissed, setDismissed] = useState<string | null>(null);
  // Closed only until the words change.
  if (dismissed !== null && dismissed !== draft.text) setDismissed(null);
  // A reply goes to the Coordinator alone: no names are offered.
  const query = draft.reply ? null : mentionQuery(draft.text, caret);
  const offered = new Set<CommandKey>([
    ...(recap ? (['recap'] as const) : []),
    ...(btw ? (['btw'] as const) : []),
    ...(broadcast ? (['broadcast_model'] as const) : []),
    ...(overview ? (['overview'] as const) : []),
  ]);
  const commands = query === null ? slashCandidates(draft.text, caret, offered) : [];
  // The 「命令」 menu: the phone's always, the desktop's where the line under the input has no room.
  const menuItems = COMMANDS.filter(({ key }) => offered.has(key));
  const [menuOpen, setMenuOpen] = useState(false);
  const pick = (key: CommandKey) => {
    if (mobile) return mobile.open(key, undefined, true);
    setMenuOpen(false);
    onShown(key);
  };
  // The card picked in a window's history. The phone goes there once the browser is back from the window.
  const [card, setCard] = useState<number | null>(null);
  const inWindow = !!mobile && commandLayer(mobile.layers) !== null;
  useEffect(() => {
    if (card === null || inWindow) return;
    setCard(null);
    onCard?.(card);
  }, [card, inWindow, onCard]);
  const coordinatorId = useCoordinatorId() ?? '';
  const place = (key: CommandKey): PanelPlace => ({
    mobile,
    box,
    field,
    opened: shown === key,
    onOpened: (open) => onShown((held) => (open ? key : held === key ? null : held)),
    cards: { coordinatorId, now, newest: newestCards, onPick: setCard },
  });
  const windows = (
    <>
      {recap ? <RecapStart recap={recap} now={now} entries={entries} {...place('recap')} /> : null}
      {overview ? <OverviewStart overview={overview} {...place('overview')} /> : null}
      {btw ? <BtwStart key={`btw ${draftKey}`} {...btw} {...place('btw')} /> : null}
      {broadcast ? <BroadcastStart key={draftKey} send={broadcast} {...place('broadcast_model')} /> : null}
    </>
  );
  const candidates =
    dismissed === draft.text
      ? []
      : query === null
        ? commands.map(({ name, about }) => ({ name, about, head: name }))
        : mentionCandidates(workers, query).map(({ name, role }) => ({ name, about: role, head: `@${name}` }));
  // One over the input at a time: what is asked about a pasted text goes first.
  const listing = candidates.length > 0 && !files.asking;
  const typed = query ?? draft.text;
  const [picked, setPicked] = useState({ typed, index: 0 });
  // Other words, the first one again.
  const at = picked.typed === typed ? Math.min(picked.index, candidates.length - 1) : 0;
  const listId = useId();
  const optionId = (name: string) => `${listId}-${name}`;
  const fill = (head: string) => {
    const filled = fillStart(field.current?.value ?? draft.text, head);
    onDraft(filled.text);
    setCaret(filled.caret);
    lastSelection.current = { start: filled.caret, end: filled.caret };
    const input = field.current;
    if (input) requestAnimationFrame(() => input.setSelectionRange(filled.caret, filled.caret));
  };
  const listKeys = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!listing || event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : candidates.length - 1;
      setPicked({ typed, index: (at + step) % candidates.length });
    } else if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') fill(candidates[at]!.head);
    else if (event.key === 'Escape') setDismissed(draft.text);
    else return false;
    event.preventDefault();
    return true;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // While the list is open, Enter picks a name: it does not send.
    if (listKeys(event)) return;
    if (event.key === 'Escape' && draft.reply && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      return onReply(null);
    }
    if (phone || !submits(event)) return;
    if (!canSend(draft)) return;
    files.sent();
    onSend();
  };
  const remember = () => {
    const at = field.current;
    if (!at) return;
    files.remember();
    setCaret(at.selectionStart);
  };
  const replied = draft.reply;
  const strip = replied ? (
    <ReplyStrip
      target={replied}
      hold={replyHold(draft)}
      onGo={onReplied && (() => onReplied(replied.seq))}
      onCancel={() => {
        onReply(null);
        field.current?.focus({ preventScroll: true });
      }}
    />
  ) : null;
  return (
    <>
      {phone && strip}
      <Popover
        open={listing}
        onOpenChange={(open) => {
          if (!open) setDismissed(draft.text);
        }}
      >
        <PopoverAnchor asChild>
          <div
            ref={box}
            className={`composer${replied && !phone ? ' replying' : ''}`}
            data-dragging={files.dragging || undefined}
          >
            {!phone && strip}
            {phone && files.strip}
            {phone && files.iconPicker}
            {mobile && (menuItems.length > 0 || autopilot) && draft.text === '' ? (
              <CommandMenu
                items={menuItems}
                first={
                  autopilot && (
                    <AutopilotRow level={autopilot.now.level} onOpen={() => mobile.open('autopilot', undefined, true)} />
                  )
                }
                autopilot={autopilot && autopilot.now.level !== 'off' ? levelName(autopilot.now.level) : undefined}
                phone
                open={mobile.layer === 'commands'}
                onOpenChange={(open) => (open ? mobile.open('commands') : mobile.close())}
                box={box}
                onPick={pick}
              />
            ) : null}
            <textarea
              ref={field}
              aria-label="对 Coordinator 说，或用 @名字 对某个 Worker 说"
              aria-autocomplete="list"
              aria-controls={listing ? listId : undefined}
              aria-activedescendant={listing ? optionId(candidates[at]!.name) : undefined}
              placeholder={
                replied
                  ? '回复这条，发给 Coordinator'
                  : phone
                    ? '对 Coordinator 说…'
                    : empty
                      ? '说要做的事，比如：给 Issue 加全文搜索，Server、Web、CLI 都要'
                      : '给 Coordinator 发消息'
              }
              rows={1}
              onChange={(event) => {
                onDraft(event.target.value);
                // Text from an input method or dictation comes without a key: no select event follows.
                remember();
              }}
              onSelect={remember}
              onBlur={remember}
              onKeyDown={onKeyDown}
              {...composition}
              {...files.fieldProps}
            />
            {phone && (
              <button
                type="button"
                className="mob-send"
                aria-label="发送消息"
                disabled={!canSend(draft) || files.asking}
                onClick={() => {
                  files.sent();
                  onSend();
                }}
              >
                <ArrowUp size={20} />
              </button>
            )}
            {!phone && files.strip}
          </div>
        </PopoverAnchor>
        <PopoverContent
          side="top"
          align="start"
          className={`gap-0 p-1 ${commands.length > 0 ? 'crd-slash' : 'w-64'}`}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            // Moving the caret in the input is not leaving the list.
            if (event.target instanceof Node && field.current?.contains(event.target)) event.preventDefault();
          }}
        >
          <div id={listId} role="listbox" aria-label={commands.length > 0 ? '可以用的命令' : '直接发给哪个 Worker'}>
            {candidates.map((candidate, index) => (
              <div
                key={candidate.name}
                id={optionId(candidate.name)}
                role="option"
                aria-selected={index === at}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => fill(candidate.head)}
                className={`flex cursor-pointer items-baseline gap-2 rounded-[3px] px-2 py-1.5 ${index === at ? 'bg-accent' : 'hover:bg-accent'}`}
              >
                <span className="font-semibold">{candidate.name}</span>
                {candidate.about ? <span className="text-xs text-muted-foreground">{candidate.about}</span> : null}
              </div>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      {files.ask}
      {sentTo ? (
        <p className="sent-to" role="status">
          {sentDirectNote(sentTo)}
        </p>
      ) : null}
      <div className={['under', UNDER[menuItems.length]].filter(Boolean).join(' ')} hidden={phone}>
        {autopilot ? (
          <Autopilot key={draftKey} auto={autopilot.now} send={autopilot.change} mobile={mobile} />
        ) : (
          <AutopilotStill />
        )}
        {windows}
        {!phone && menuItems.length > 0 ? (
          <CommandMenu
            items={menuItems}
            phone={false}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            box={box}
            onPick={pick}
          />
        ) : null}
        {search ? <SearchButton {...search} anchor={box} /> : null}
        {!phone && files.picker(search ? undefined : 'ml-auto')}
        {!phone && button ? (
          <button
            type="button"
            className="send-b ml-2.5"
            aria-label="发送消息"
            disabled={button.disabled || files.asking}
            onClick={() => {
              files.sent();
              onSend();
            }}
          >
            发送
          </button>
        ) : null}
      </div>
    </>
  );
}
