import type { PeerMessage } from '../../lib/coordinator-fold.ts';
import { PageShown } from './coordinator-id.ts';
import { type ReactNode, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useBroughtBack, useClosedByJump, useOpenOver, useWrittenTo } from '../cmd-bar/page-shell.ts';
import { underDialog } from '../../app/shortcuts.tsx';
import { FileDialog } from '../files/FileViewer.tsx';
import type { ViewerPlace } from '../files/viewer-place.tsx';
import { IssueDialog } from './IssueDialog.tsx';
import { IssueProject, OpenIssueDialog, type OpenIssue } from './open-issue.ts';
import type { AutopilotSend } from '../autopilot/Autopilot.tsx';
import { useCoordinatorPresence } from './use-coordinator-presence.ts';
import type { IssueNavigation, MobileWork } from './use-mobile-work.ts';
import { MobileSurfaces, SideColumn } from './MobileWork.tsx';
import type {
  FileRef,
  CoordinatorArtifact,
  CoordinatorAttachment,
  CoordinatorDecision,
  CoordinatorDetail,
  CoordinatorFlag,
  CoordinatorQuestion,
  CoordinatorReview,
  CoordinatorSummary,
  CoordinatorTaskVNext,
} from '../../lib/api/types.ts';
import type { DraftStore } from '../../lib/coordinator-draft.ts';
import type { Outbox } from '../../lib/coordinator-outbox.ts';
import { Sending } from './PendingSaid.tsx';
import type { AskSearch } from '../../lib/coordinator-search.ts';
import { LocalFile, type LocalFileView, OpenLocalFile } from '../attachments/AttachmentStrip.tsx';
import { FileLinks, type MessageFileLinks, OpenFiles } from './MessageFiles.tsx';
import { SentMessages } from './SentMessage.tsx';
import type { HomeTarget } from '../../lib/coordinator-home.ts';
import type { CoordinatorQuota } from '../../lib/coordinator-quota.ts';
import type { CoordinatorLife, RouterSwitchAnswer } from '../../lib/coordinator-lifecycle.ts';
import {
  answersFor,
  feedbackFirst,
  nextToExpand,
  type PanelDraft,
  panelQuestions,
  type PanelScope,
} from '../../lib/coordinator-answers.ts';
import { artifactId, namedArtifact } from '../../lib/coordinator-artifacts.ts';
import {
  changeable,
  groupCancelled,
  groupWaits,
  type QuestionGroup,
  questionGroups,
  waitsForUser,
} from '../../lib/coordinator-question.ts';
import { type ViewerRow, viewerRow } from '../../lib/coordinator-reviews.ts';
import type { BlockRef, ThreadEntry } from '../../lib/coordinator-thread.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { LeftColumn, type Part, type PartProps } from './LeftColumn.tsx';
import { DebugCalls } from './DebugCalls.tsx';
import { useViewSettings, ViewSettings } from './ViewSettings.tsx';
import {
  type ArtifactAccess,
  Artifacts,
  ChangeQuestion,
  GoAsked,
  GoQuestion,
  RecordLinks,
  type UnsentAnnotations,
} from './parts.tsx';
import type { AnnotationFocus } from './use-annotating.ts';
import type { ReviewContext } from './use-reviewing.ts';
import type { CommandSend } from './CommandPanel.tsx';
import { useRecordDetails } from './RecordDetail.tsx';
import { AnswerPanel, type GroupAnswering } from './AnswerPanel.tsx';
import type { DeputySeen } from './DeputyDecided.tsx';
import { type QuestionJump, ThreadColumn, type ThreadReading } from './ThreadColumn.tsx';
import { WorkersColumn, type WorkerDisplayAction, type WorkerSessionView, type WorkerTalk } from './WorkersColumn.tsx';
import { CancelMessages, type MessageCancelling } from './CancelMessage.tsx';
import { InterruptRouter, type RouterInterrupting } from './InterruptRouter.tsx';
import type { MuteChoice } from './NoticeMute.tsx';
import { useStable, useStableOptional } from './stable.ts';
import { useWorkRails } from './use-work-rails.ts';
import { ComponentsRail, RailGrips, RailToggle, WorkersRail } from './WorkRails.tsx';
import type { ReadMark } from './use-thread-read.ts';
import { type FlagReporting, Reporting } from './FlagReport.tsx';
import './coordinator.css';
import './mobile.css';
import './deck-work.css';
import './answer-panel.css';
import './thread-nav.css';
import './reply.css';

// The Thread between two columns, each a rail of icons until it is opened (kb/docs/coordinator/ui/00-layout.md), shares their content with the phone:
// the Thread stays mounted with its sides as overlays, drawn a step after it (SideColumn). Display only:
// whoever renders it holds the data and acts on what the user does (pages/CoordinatorPage.tsx with the
// server, the demo story with its fixture). The shapes are @vibench/http's.

export interface CoordinatorWork {
  /** The name the Router or the user gave it, or null before either did. */
  title: string | null;
  titleSetBy: string | null;
  /** Open or ended, and since when: the overview's `meta`. */
  life: CoordinatorLife;
  /**
   * Where it runs, for the head, the title menu and the empty page: project, device, directory.
   * `project` is null until the projects are read, and for one no longer among them.
   */
  where: { project: string | null; device: string; cwd: string };
  router: CoordinatorDetail['router'];
  /** Its notices as the user muted them; nothing once it ended. */
  noticeMute?: CoordinatorSummary['noticeMute'];
  meta?: CoordinatorDetail['meta'];
  /** What is left of the quota it lives on, in the head; without it no button. */
  quota?: CoordinatorQuota | null;
  status: CoordinatorDetail['status'];
  flags: readonly CoordinatorFlag[];
  tasks: readonly CoordinatorTaskVNext[];
  decisions: readonly CoordinatorDecision[];
  /** All of them, by `n`; those sharing an `askedEntry` are a group. */
  questions: readonly CoordinatorQuestion[];
  /** The Router's pending reminders, soonest due first; without them no bar under the head (D296). */
  reminders?: CoordinatorDetail['reminders'];
  /** Every file a Worker submitted, each submission one (D268). */
  artifacts: readonly CoordinatorArtifact[];
  /** Where each of those the user was asked to review stands. */
  reviews: readonly CoordinatorReview[];
  /** Registrations with what was observed of each (lib/coordinator-view.ts). */
  workers: readonly WorkerView[];
  renderThought?: (sessionId: string) => ReactNode;
  /** The Thread's entries at hand, any order. */
  entries: readonly ThreadEntry[];
  /** The blocks those entries are placed in, with their state. */
  blocks: readonly BlockRef[];
  /** The project whose Issues the Thread's Issue cards go to; without it they have no links. */
  projectId?: string;
  /** The starts a Recap can be asked from; without them it cannot be asked. */
  recap?: CoordinatorDetail['recap'];
  /** Where the newest Overview is, for a page that only holds history. */
  overviewCard?: CoordinatorDetail['overviewCard'];
  /** Given by the page in the desktop layout, so that reading is reported; the phone has its own. */
  readMark?: ReadMark;
}

/** What the user can do to the Coordinator itself; a menu item or button shows only with its action. */
export interface CoordinatorActions {
  /** The new name exactly as typed; the server trims it. */
  onRename?: (text: string) => void;
  onEnd?: () => void;
  onReopen?: () => void;
  routerPending?: boolean;
  threshold?: import('./use-router-threshold.ts').RouterThreshold;
  /** Another try for a Router that stopped or waits. */
  onRetry?: () => void | Promise<unknown>;
  onReloadPreference?: () => Promise<string[]>;
  /** Turns the quota alerts of this Coordinator on or off; rejects with why not. */
  onQuotaAlerts?: (on: boolean) => Promise<unknown>;
  /** Mutes its notices until a time, or turns them on again; rejects with why not. */
  onNoticeMute?: (mute: MuteChoice) => Promise<unknown>;
  /** Another level of autopilot by hand, or back to what the working hours say; rejects with why not. */
  onAutopilot?: AutopilotSend;
  /** Replaces the guidelines this Coordinator has of its own; rejects with why not. */
  onGuidelines?: (input: import('@/lib/api/types.ts').CoordinatorGuidelinesInput) => Promise<unknown>;
  /** A new Router session: resolves with what the server did and the Router as it answered, rejects with why not. */
  onSwitchRouterModel?: (
    input: import('@/lib/api/types.ts').CoordinatorRouterModelInput,
  ) => Promise<RouterSwitchAnswer>;
  onSwitchRouter?: () => Promise<RouterSwitchAnswer>;
  /** Finds messages in the whole history; as long as the Coordinator is there, ended or not. */
  onSearch?: AskSearch;
  /** Display preferences stay editable after the Coordinator ends. */
  onWorkerDisplay?: WorkerDisplayAction;
  onArchiveWorker?: (name: string) => Promise<void>;
  /** A new session for a full-context Worker at its next input; rejects with why not. */
  onSwitchWorker?: (name: string) => Promise<void>;
  /** Shelves or marks a waiting file read, as this version. Whether it went; why not is told above the input. */
  onQuickReview?: (artifact: string, verdict: 'read' | 'shelved') => Promise<boolean>;
  /** Reports a Flag as handled, with a note. */
  reporting?: FlagReporting;
  /** Cancels words of the user nobody was given yet. */
  cancelling?: MessageCancelling;
  /** Stops the turn the Router is on; without it, or while it is on none, nothing is there to press. */
  interrupting?: RouterInterrupting;
}

/** What the viewer is open on: a group of Artifacts, or the files of one message, and the one shown. */
export interface FileView {
  files: readonly (CoordinatorArtifact | CoordinatorAttachment)[];
  /** Every Artifact of the Coordinator, where the versions of the one shown are found. */
  list: readonly CoordinatorArtifact[];
  index: number;
  /** `artifact`: as this version, when it is not the one the group has. */
  onIndex: (index: number, artifact?: string) => void;
  /** Shows another version of the file in its place; the others of the group stay as they are. */
  onVersion: (id: string) => void;
  /** Opens another file, with those it belongs to: a plan from its result. */
  onArtifact?: (id: string) => void;
  /** Resume this file inside the group when the viewer mounts again. */
  member?: string;
  /** Told which one that came along with it is open over it, with each file shown and whenever it changes; undefined: none. */
  onMember?: (path: string | undefined) => void;
  onClose: () => void;
  /** A Worker named in the viewer: it closes, the Workers column goes to its session. */
  onWorker: (name: string) => void;
  /** Over the page beside the sidebar unless told. */
  place?: ViewerPlace;
  /** What the files are dealt with by. */
  review: ReviewContext;
  /** Opened for the comments on the version shown; `entry`: those a message sent. */
  focus?: AnnotationFocus;
  /** A message of the Thread named in the viewer: it closes, the Thread goes to it. */
  onThread?: (entry: number) => void;
  /** A Worker's turn end named in the viewer: the Thread goes to it, and that Worker's session opens at the reply. */
  onTurn: (entry: number, worker: string) => void;
}

/** How the switcher brings back what is open: an Artifact by its address, the rest as it is. */
function leftOpen(viewing: Viewing, member: string | undefined) {
  if (viewing.kind !== 'artifacts') return { search: '', held: viewing };
  const artifact = viewing.ids[viewing.index]!;
  return { search: new URLSearchParams({ artifact, ...(member && { file: member }) }).toString(), held: null };
}

/** The viewer's files as opened: Artifacts by full ID, so a list read again does not shift what is shown. */
type Viewing =
  | { kind: 'issue'; issueId: string; files: FileRef[]; index: number }
  | { kind: 'draft'; file: LocalFileView }
  /** `row`: why these are open together. */
  | {
      kind: 'artifacts';
      ids: readonly string[];
      index: number;
      focus?: AnnotationFocus;
      row: Omit<ViewerRow, 'files'>;
    }
  | { kind: 'files'; files: readonly CoordinatorAttachment[]; index: number };

export interface CoordinatorWorkPageProps extends CoordinatorActions {
  mobile?: MobileWork;
  issueNavigation?: IssueNavigation;
  work: CoordinatorWork;
  now: Date;
  /** The Worker whose session takes the Workers column, or null for the list. */
  openWorker: string | null;
  /** That Worker's session; null while no Worker is open. */
  session: WorkerSessionView | null;
  /** The Thread beyond what is drawn: what is still being read, and what can be read. */
  reading?: ThreadReading;
  /** Why the last command did not go through. */
  commandError?: string | null;
  /** Tasks that just changed, drawn with a short flash. */
  freshTasks?: ReadonlySet<number>;
  /** What the user came for from the home page: a Flag to read, a Question to answer. */
  focus?: HomeTarget | null;
  /** Changes when the user asks for the same `focus` again: gone to once more. */
  focusToken?: string;
  /** The user closed the Flag they came for. */
  onFlagRead?: () => void;
  /** The Task the user went to from a Worker's chip (`?task=`): scrolled to and flashed on the left. */
  focusTask?: number | null;
  /** The end of a turn of the open Worker the address leads to (`?turn=`, a Thread seq). */
  focusTurn?: number | null;
  /** Goes to a Task on the left; without it the chips only show. */
  onTask?: (n: number) => void;
  /** Without it the group cards only show. */
  answering?: GroupAnswering;
  /** Up to where the user looked at what the deputy took; without it the page does not say what it took above the input. */
  deputySeen?: DeputySeen;
  /** Opens a Worker's session (`session`: that one by its number, else the current one), or the list (null). */
  onOpenWorker: (name: string | null, session?: number) => void;
  onWorkerSession?: (number: number) => void;
  /**
   * Where what the user is writing to the Router is held, and its key there. Held by whoever renders the page, one per Coordinator (lib/coordinator-draft.ts, use-draft-store.ts),
   * so it outlives the input: an End takes the input away, going home unmounts the page. The input reads
   * it itself (useDraft): a key typed does not redraw the page.
   */
  drafts: DraftStore;
  draftKey: string;
  onDraft: (text: string) => void;
  /** An input method began picking characters in the input (DraftStore.compose); call what it returns when done. */
  onCompose: () => () => void;
  /** Enter on a draft that is not blank: the owner sends it, exactly as typed, through `outbox`. */
  onSend: () => void;
  /**
   * The messages on their way to the Router (under `draftKey`) and to the Workers (workerDraftKey), drawn at the
   * end of each conversation. Held where the drafts are.
   */
  outbox: Outbox;
  /** Sends a command (`/recap`, `/overview`) past the draft (CommandPanel.tsx); without it no buttons. */
  onCommand?: CommandSend;
  /** The Worker the last words from the Router's input went straight to, until the user types or sends again. */
  sentTo?: string | null;
  /** Talking with Workers in their sessions; without it they are read only. Not offered once ended. */
  talk?: WorkerTalk;
  /** Files can go with the words (features/attachments, the draft's in `drafts`); without it the input takes words only. */
  attachments?: boolean;
  /** Where the files of the user's words are read; without it their tiles do not open. */
  files?: MessageFileLinks;
  /**
   * The viewer of the Coordinator's files, drawn while one is open. It reads the files, so whoever
   * holds the data gives it; without it the Artifacts and the attachments are listed and do not open.
   */
  viewer?: (view: FileView) => ReactNode;
  /** Comments written in the viewer and not sent: the files' tags and rows say so. */
  unsentAnnotations?: UnsentAnnotations;
  /** A line under the Thread's head, for 设置向导; `menu` opens the title menu. */
  strip?: (menu: () => void) => ReactNode;
}

const NONE: ReadonlySet<number> = new Set();

/** The one answer panel: its group, the Question unfolded, and the column it stands in. */
interface OpenPanel {
  group: number;
  scope: PanelScope;
  n: number | null;
  host: 'thread' | 'worker';
  token: number;
  maximized: boolean;
}

/** The one of a group to answer first: one that waits for the user, before those the deputy has. */
const firstAsked = ({ questions }: QuestionGroup) =>
  questions.find(waitsForUser) ?? questions.find(({ status }) => status === 'open');

const nextAsked = ({ questions }: QuestionGroup, draft: PanelDraft) =>
  nextToExpand(questions.filter(waitsForUser), draft, 0) ?? nextToExpand(questions, draft, 0);

/** The answer layer of the phone at Question `n`, in the place of a layer it was asked for from. */
const openAnswer = (n: number, mobile: MobileWork) =>
  mobile.open(
    'answer',
    (next) => next.set('question', String(n)),
    ['items', 'answer', 'viewer', 'decided'].includes(mobile.layer ?? ''),
  );

export function CoordinatorWorkPage({
  mobile,
  issueNavigation,
  work,
  now,
  openWorker,
  session,
  reading,
  commandError = null,
  freshTasks = NONE,
  focus = null,
  focusToken = '',
  onFlagRead,
  focusTask = null,
  focusTurn = null,
  onTask,
  answering,
  deputySeen,
  onOpenWorker: openWorkerGiven,
  onWorkerSession,
  drafts,
  draftKey,
  onDraft,
  onCompose,
  onSend,
  outbox,
  onCommand,
  sentTo = null,
  talk,
  attachments,
  files,
  viewer,
  unsentAnnotations,
  strip,
  ...actions
}: CoordinatorWorkPageProps) {
  useCoordinatorPresence(
    mobile?.summary.id ?? work.readMark?.id,
    mobile?.connected ?? work.readMark?.connected ?? false,
  );
  // The same function throughout: what draws Markdown with it (Rich) is skipped while nothing else changed.
  const closeRef = useRef<() => void>(() => {});
  const rails = useWorkRails({ components: focusTask !== null, workers: openWorker !== null });
  const onOpenWorker = useStable((...args: Parameters<typeof openWorkerGiven>) => {
    closeRef.current();
    if (args[0] !== null) rails.open('workers', 'link');
    return openWorkerGiven(...args);
  });
  // The part whose icon opened the column on the left.
  const [at, setAt] = useState<Part | null>(null);
  const showPart = (part: Part) => {
    setAt(part);
    rails.open('components', 'user');
  };
  const shownRails = mobile ? null : rails.shown;
  if (at && shownRails && !shownRails.components) setAt(null);
  // Gone to by the address too, back and forward: what it names is in sight.
  const [went, setWent] = useState({ openWorker, focusTask });
  if (went.openWorker !== openWorker || went.focusTask !== focusTask) {
    setWent({ openWorker, focusTask });
    if (openWorker !== null && went.openWorker !== openWorker) rails.open('workers', 'link');
    if (focusTask !== null && went.focusTask !== focusTask) rails.open('components', 'link');
  }
  const ended = work.life.state === 'ended';
  const sending = useMemo(() => ({ outbox, drafts, id: draftKey, ended }), [outbox, drafts, draftKey, ended]);
  // What is read of the Thread says which of them arrived.
  const endFrom = reading?.endFrom;
  useEffect(() => outbox.settle(draftKey, work.entries, endFrom), [outbox, draftKey, work.entries, endFrom]);
  const settings = useViewSettings();
  const groups = questionGroups(work.questions);
  const canAnswer = answering !== undefined && !ended;
  const [panel, setPanel] = useState<OpenPanel | null>(null);
  const [jump, setJump] = useState<QuestionJump | null>(null);
  const [reply, setReply] = useState<{ sessionId: string } & ({ turn: number } | { entry: PeerMessage })>();
  const onPeer = useStable((entry: PeerMessage) => {
    if (!entry.inputSession) return;
    setReply({ sessionId: entry.inputSession.id, entry });
    if (!mobile && panel?.host === 'worker') setPanel(null);
    onOpenWorker(entry.to, entry.inputSession.n);
  });
  // Once the destination is left, even via Back, reopening it must not resume the search.
  const activeSession = session?.sessionId;
  useEffect(() => {
    return () => setReply((held) => (held?.sessionId === activeSession ? undefined : held));
  }, [activeSession]);
  const goSource = (entry: ThreadEntry) => {
    if (entry.kind === 'worker.turn_end') {
      const { workerSession, sessionNumber, turn } = entry.content;
      setReply({ sessionId: workerSession, turn });
      if (!mobile && panel?.host === 'worker' && !panel.maximized) setPanel(null);
      onOpenWorker(entry.from, sessionNumber);
    } else if (entry.kind === 'router.turn_end') {
      if (mobile) mobile.target({ kind: 'reply', n: entry.seq });
      else {
        setPanel(null);
        setJump((held) => ({ reply: entry.seq, token: (held?.token ?? 0) + 1 }));
      }
    }
  };
  /** Takes the user to where Question `n` was asked. */
  const goCard = (n: number) => setJump((held) => ({ n, token: (held?.token ?? 0) + 1 }));
  const openPanel = (group: QuestionGroup, host: OpenPanel['host'], n?: number) => {
    if (!canAnswer || !groupWaits(group)) return;
    const wanted = group.questions.some((question) => question.n === n && question.status === 'open');
    const draft = answering.draft(group);
    const resume = draft.current !== undefined && (n === undefined || (mobile && n === firstAsked(group)?.n));
    const first = resume ? (draft.current ?? null) : wanted ? n! : nextAsked(group, draft);
    const open = group.questions.filter((question) => question.status === 'open').map((question) => question.n);
    setPanel((held) => {
      const whole = held?.group === group.askedEntry && held.scope.change === undefined ? held : null;
      // The row of the group already open leaves what is unfolded alone.
      const same = n === undefined ? whole : null;
      return {
        group: group.askedEntry,
        scope: { had: [...new Set([...(whole?.scope.had ?? []), ...open])] },
        host,
        maximized: same?.maximized ?? false,
        n: same ? same.n : first,
        token: (held?.token ?? 0) + 1,
      };
    });
  };
  /** The panel on Question `n` alone, which the deputy took: the others of its group are left as they are. */
  const openChange = (group: QuestionGroup, host: OpenPanel['host'], n: number) =>
    setPanel((held) => ({
      group: group.askedEntry,
      scope: { had: [], change: n },
      host,
      maximized: false,
      n,
      token: (held?.token ?? 0) + 1,
    }));
  // On the phone the panel is a layer named by its Question: whether that one is to be changed is kept beside it.
  const toChange = useRef<number | null>(null);
  const goChange = (n: number, host: OpenPanel['host']) => {
    const group = groups.find((each) => each.questions.some((question) => question.n === n && changeable(question)));
    if (!canAnswer || !group) return;
    if (!mobile) return openChange(group, host, n);
    toChange.current = n;
    openAnswer(n, mobile);
  };
  /** The address, or the tag of what a Worker proposed: the panel while its group can be answered, else its card. */
  const goAsked = (n: number, fromUrl = false) => {
    const group = groups.find((each) => each.questions.some((question) => question.n === n));
    if (!group) return;
    if (mobile && !fromUrl && canAnswer && groupWaits(group)) {
      toChange.current = null;
      openAnswer(n, mobile);
      return;
    }
    const taken = group.questions.some((question) => question.n === n && changeable(question));
    if (mobile && fromUrl && canAnswer && taken && (toChange.current === n || !groupWaits(group)))
      return openChange(group, 'thread', n);
    if (canAnswer && groupWaits(group)) openPanel(group, 'thread', n);
    else goCard(n);
  };
  // The Question the address names, once the page has it: a page drawn from the cache may not yet.
  const came = focus?.kind === 'question' ? focus.n : null;
  const [pending, setPending] = useState(came);
  const cameBy = came === null ? null : came + ' ' + focusToken;
  const [cameLast, setCameLast] = useState(cameBy);
  if (cameBy !== cameLast) {
    setCameLast(cameBy);
    setPending(came);
  } else if (pending !== null && work.questions.some((question) => question.n === pending)) {
    setPending(null);
    goAsked(pending, true);
  }
  // The group the panel is open on, while there is something to say about it there: answered by a
  // submission, ended, or the Worker's session it stood in left behind, the panel is gone.
  const shown = panel ? groups.find((group) => group.askedEntry === panel.group) : undefined;
  const asks = (group: QuestionGroup, { scope }: OpenPanel) => {
    if (scope.change === undefined && !groupWaits(group) && group.questions.some((q) => q.cancelledBy === 'user'))
      return groupCancelled(group);
    return (
      panelQuestions(group.questions, answering!.draft(group), scope).length > 0 ||
      (scope.change === undefined && groupCancelled(group))
    );
  };
  const stays =
    panel !== null &&
    canAnswer &&
    shown !== undefined &&
    asks(shown, panel) &&
    (panel.host === 'thread' || panel.maximized || openWorker === shown.forWorker);
  if (panel && (!stays || (mobile && !came))) setPanel(null);
  // What was submitted, on the phone: the layer closes though some of the group is with the deputy still.
  const [sent, setSent] = useState<number | null>(null);
  if (sent !== null && mobile?.layer !== 'answer') setSent(null);
  useEffect(() => {
    if (
      mobile?.layer === 'answer' &&
      !stays &&
      came &&
      (ended || sent !== null || work.questions.some((q) => q.n === came && q.status !== 'open'))
    )
      mobile.close();
  }, [mobile?.layer, stays, came, work.questions, ended, sent]);
  const choose = (group: QuestionGroup, host: OpenPanel['host']) => {
    if (!mobile) openPanel(group, host);
    else goAsked(firstAsked(group)!.n);
  };
  const closePanel = (group: number) => setPanel((held) => (held?.group === group ? null : held));
  const drawn = (host: OpenPanel['host']): ReactNode =>
    panel && stays && (panel.maximized || mobile ? 'thread' : panel.host) === host ? (
      <AnswerPanel
        key={panel.group}
        phone={!!mobile}
        blocked={mobile?.blocked ?? work.router.needsUser}
        maximized={panel.maximized}
        onMaximize={(maximized) =>
          setPanel(
            (held) =>
              held && {
                ...held,
                maximized,
                host: openWorker === shown.forWorker ? held.host : 'thread',
              },
          )
        }
        group={shown}
        scope={panel.scope}
        groups={groups}
        expanded={panel.n}
        token={panel.token}
        answering={answering}
        workers={work.workers}
        onWorker={onOpenWorker}
        onSource={goSource}
        onExpand={(n) => setPanel((held) => (held ? { ...held, n } : held))}
        onSubmit={() => {
          const { askedEntry } = shown;
          // A receipt arriving after the user moved to another group closes nothing there.
          void answering
            .submit(
              askedEntry,
              answersFor(shown.questions, answering.draft(shown), panel.scope),
              feedbackFirst(shown.questions, answering.draft(shown), panel.scope),
            )
            .then((through) => {
              if (!through) return;
              closePanel(askedEntry);
              if (mobile) setSent(askedEntry);
            });
        }}
        onClose={() => (mobile ? mobile.close() : closePanel(shown.askedEntry))}
      />
    ) : null;
  // A failure is told on the panel while one is open, else above the input.
  const failures = stays ? [] : (answering?.failures ?? []);
  const [viewing, replaceView] = useState(useBroughtBack<Viewing>(draftKey));
  const onScreen = useContext(PageShown);
  useClosedByJump(
    (destination) => {
      if (!destination || destination === draftKey) setViewing(null);
    },
    !mobile && viewing !== null,
  );
  /** The file that came along with the one shown, open over it. */
  const [member, setMember] = useState<string>();
  function setViewing(next: Viewing | null) {
    setMember(undefined);
    replaceView(next);
  }
  useOpenOver(mobile || !viewing ? null : leftOpen(viewing, member));
  const previousLayer = useRef(mobile?.layer);
  useEffect(() => {
    if (mobile && previousLayer.current === 'viewer' && mobile.layer !== 'viewer') setViewing(null);
    if (mobile) previousLayer.current = mobile.layer;
  }, [mobile?.layer]);
  // Opened on the desktop, which has no layers, in a window made as narrow as a phone since: it stays, and gets the
  // layer that closes it. Once it had one, it is closed when that is gone.
  const [layered, setLayered] = useState(false);
  const carried = !!mobile && viewing !== null && !layered && mobile.layer !== 'viewer';
  useEffect(() => {
    if (carried) mobile.open('viewer');
  }, [carried]);
  useEffect(() => {
    if (mobile?.layer === 'viewer') setLayered(true);
  }, [mobile?.layer]);
  const phonePage = useRef<HTMLDivElement>(null);
  /**
   * Opened from a dialog over the window, it covers that too. A dialog of the page it only lies over (PageDialog.tsx),
   * and the details of a record give way to it.
   */
  const [place, setPlace] = useState<ViewerPlace>('page');
  const showFile = (value: Viewing) => {
    const over = mobile ? underDialog(phonePage.current) : !!rails.page.ref.current?.closest('[aria-hidden="true"]');
    setPlace(!records.dialog && over ? 'window' : 'page');
    setViewing(value);
    setLayered(!!mobile);
    // Closed, it leaves the reader where the sheet of the files was opened.
    mobile?.open('viewer', undefined, mobile.layer === 'reviews');
  };
  const opening: (...of: Parameters<NonNullable<ArtifactAccess['open']>>) => Viewing = (opened, among, focus) => {
    const { reviews, artifacts: list } = work;
    // At what a message said of it, it is read by itself, not reviewed.
    const { files, ...row } =
      focus?.entry === undefined ? viewerRow(opened, { reviews, list, among }) : { files: [opened], together: false };
    return {
      kind: 'artifacts',
      ids: files.map(artifactId),
      index: files.findIndex(({ path }) => path === opened.path),
      focus,
      row: { ...row, together: row.together && !ended },
    };
  };
  const openArtifact: ArtifactAccess['open'] = (...of) => showFile(opening(...of));
  const visible = !onScreen || (mobile && mobile.layer !== 'viewer' && !carried) ? null : viewing;
  const viewed =
    visible?.kind === 'artifacts'
      ? visible.ids.flatMap((id) => namedArtifact(id, work.artifacts) ?? [])
      : visible?.kind === 'files'
        ? visible.files
        : [];
  const close = () => (mobile ? mobile.close() : setViewing(null));
  const review: ReviewContext = {
    reviews: work.reviews,
    tasks: work.tasks,
    ...(visible?.kind === 'artifacts' ? visible.row : { together: false }),
  };
  const routerInput = useRef<HTMLTextAreaElement>(null);
  useWrittenTo(draftKey, routerInput, viewing !== null);
  // The Worker whose card was just asked further: its input takes the focus once it is there. Not on the phone, whose
  // keyboard comes up only for a tap in the input.
  const [following, setFollowing] = useState<string | null>(null);
  const followUp = (name: string) => {
    onOpenWorker(name);
    if (!mobile) setFollowing(name);
  };
  const goEntry = (seq: number, center?: boolean, beside?: boolean) => {
    if (!mobile) setPanel(null);
    setJump((held) => ({ entry: seq, center, beside, token: (held?.token ?? 0) + 1 }));
  };
  /** The session of `worker`, at the turn `entry` is the end of; null: it could not be read, so at its end. */
  const openTurn = useStable((worker: string, entry: ThreadEntry | null) => {
    const of = entry?.kind === 'worker.turn_end' ? entry.content : null;
    if (of) setReply({ sessionId: of.workerSession, turn: of.turn });
    if (!mobile) return onOpenWorker(worker, of?.sessionNumber);
    // In the place of the viewer it was asked for in, unless that was closed meanwhile.
    if (mobile.layer === 'viewer' || mobile.layer === 'worker') mobile.workerPanel(worker, of?.sessionNumber, true);
  });
  /** To a Worker's turn end: in the Thread, and in full in its session beside it. An old one is read first. */
  const goTurn = (seq: number, worker: string) => {
    goEntry(seq, true, true);
    const entry = work.entries.find((each) => each.seq === seq);
    if (entry || !answering?.readEntry) return openTurn(worker, entry ?? null);
    answering.readEntry(seq).then(
      (read) => openTurn(worker, read),
      () => openTurn(worker, null),
    );
  };
  // On the phone once the layer the address asks for is there: until then it is drawn from the address alone.
  const cameTurn = openWorker !== null && (!mobile || mobile.layers.length > 0) ? focusTurn : null;
  const comeToTurn = useEffectEvent((seq: number) => goTurn(seq, openWorker!));
  useEffect(() => {
    if (cameTurn !== null) comeToTurn(cameTurn);
  }, [cameTurn]);
  const records = useRecordDetails(work, mobile, now, {
    worker: onOpenWorker,
    entry: goEntry,
    card: goCard,
    answer: canAnswer ? (n) => goAsked(n) : undefined,
    change: canAnswer ? (n) => goChange(n, 'thread') : undefined,
    closed: () => focus?.kind === 'flag' && onFlagRead?.(),
  });
  const underFile = visible !== null && visible.kind !== 'issue' && place === 'page';
  // The Flag the address names, once the page has it: its details, as from its row on the left. The phone has a card.
  const cameFlag = !mobile && focus?.kind === 'flag' && work.flags.some(({ n }) => n === focus.n) ? `F${focus.n}` : null;
  const readFlag = useEffectEvent((id: string) => {
    const held = document.activeElement;
    // Come from another page, the focus is nowhere: what the user says next is said in the input.
    records.links.open(id, false, held === document.body ? routerInput.current : held);
  });
  useEffect(() => {
    if (cameFlag) readFlag(cameFlag);
  }, [cameFlag, focusToken]);
  /** A Question's number, or its row on a card nothing is waited for on: all there is of that one. */
  const goQuestion = (n: number) => {
    const question = work.questions.find((each) => each.n === n);
    if (!question) return;
    if (canAnswer && question.status === 'open') goAsked(n);
    else records.links.open(`Q${n}`);
  };
  /** A row of the left column: the panel while any of the group waits, else the whole group. */
  const goGroup = (askedEntry: number) => {
    const waiting = canAnswer && groups.find((group) => group.askedEntry === askedEntry && groupWaits(group));
    const first = work.questions.find((question) => question.askedEntry === askedEntry);
    if (waiting) choose(waiting, 'thread');
    else if (first) records.links.open(`Q${first.n}`, true);
  };
  const [origin, setOrigin] = useState<{ opener: HTMLElement; comment?: Parameters<OpenIssue>[2]; n: number }>();
  useEffect(() => {
    if (!issueNavigation?.number) setOrigin(undefined);
  }, [issueNavigation?.number]);
  const openIssue: OpenIssue | null = issueNavigation
    ? (n, opener, comment) => {
        setOrigin({ n, opener, comment });
        issueNavigation.show(n);
      }
    : null;
  /** Also where the address names it already: its column may be closed since. */
  const toTask = (n: number) => {
    if (!mobile) rails.open('components', 'link');
    onTask?.(n);
  };
  const surface = mobile?.surface;
  // What stands in the Thread's place while it is read is not the Thread yet: the columns beside it wait for it.
  const threadThere = !reading?.pending;
  // What the Thread's blocks read from here stays the same while it does: they are skipped then (stable.ts).
  const toQuestion = useStable(goQuestion);
  const toAsked = useStable((n: number) => goAsked(n));
  const changeInThread = useStableOptional(canAnswer ? (n: number) => goChange(n, 'thread') : undefined);
  const changeInWorker = useStableOptional(canAnswer ? (n: number) => goChange(n, 'worker') : undefined);
  const open = useStableOptional(viewer ? openArtifact : undefined);
  const artifacts = useMemo(
    () => ({ list: work.artifacts, reviews: work.reviews, open, unsent: unsentAnnotations }),
    [work.artifacts, work.reviews, open, unsentAnnotations],
  );
  const openFiles = useStableOptional(
    viewer
      ? (sent: readonly CoordinatorAttachment[], index: number) => showFile({ kind: 'files', files: sent, index })
      : undefined,
  );
  const openLocal = useStableOptional(
    mobile ? (file: LocalFileView) => showFile({ kind: 'draft', file }) : undefined,
  );
  const toIssue = useStableOptional(openIssue ?? undefined);
  const recordOpen = useStable((id: string) => records.links.open(id));
  const { phone: recordsPhone, previews } = records.links;
  const recordLinks = useMemo(
    () => ({ phone: recordsPhone, previews, open: recordOpen }),
    [recordsPhone, previews, recordOpen],
  );
  const held = ended ? undefined : actions.cancelling;
  const cancel = useStableOptional(held?.cancel);
  const failure = held?.failure ?? null;
  const pendingCancels = held?.pending;
  const cancelling = useMemo(
    () => (cancel && pendingCancels ? { pending: pendingCancels, failure, cancel } : null),
    [cancel, pendingCancels, failure],
  );
  const toStop = ended ? undefined : actions.interrupting;
  const interrupt = useStableOptional(toStop?.interrupt);
  const stopping = work.router.interrupting || toStop?.stopping === true;
  const atWork = work.router.state === 'processing' || stopping;
  const interrupting = useMemo(
    () => (interrupt && atWork ? { stopping, interrupt } : null),
    [interrupt, atWork, stopping],
  );
  const parts: PartProps = {
    phone: !!mobile,
    onRecord: records.links.open,
    status: work.status,
    onStatus: records.openStatus,
    flags: work.flags,
    tasks: work.tasks,
    decisions: work.decisions,
    artifacts: work.artifacts,
    questions: work.questions,
    onQuestions: goGroup,
    ended,
    workers: work.workers,
    fresh: freshTasks,
    focusFlag: focus?.kind === 'flag' ? focus.n : null,
    focusTask,
    now,
    onWorker: onOpenWorker,
  };
  const page = (
    <Sending value={sending}>
    <GoQuestion value={toQuestion}>
    <ChangeQuestion value={changeInThread ?? null}>
      <Artifacts value={artifacts}>
        <OpenFiles value={openFiles ?? null}>
          <div
            className={mobile ? 'crd mobile' : 'crd'}
            {...(mobile ? { ref: phonePage } : rails.page)}
            data-surface={surface}
            data-times={settings.display.times ? 'always' : undefined}
          >
            {!mobile && <RailGrips rails={rails} />}
            <DebugCalls enabled={settings.display.debug} closeRef={closeRef}>
              <SentMessages mobile={mobile} links={files} load={reading?.onFull}>
                <SideColumn phone={!!mobile} open={surface === 'global'} after={threadThere}>
                  {shownRails && !shownRails.components ? (
                    <ComponentsRail
                      {...parts}
                      rails={rails}
                      onPart={showPart}
                      settings={<ViewSettings {...settings} narrow />}
                    />
                  ) : (
                    <LeftColumn
                      {...parts}
                      closeGlobal={mobile?.layer === 'global' ? mobile.close : undefined}
                      fold={mobile ? undefined : <RailToggle side="components" rails={rails} />}
                      at={at}
                      settings={<ViewSettings {...settings} mobile={mobile} />}
                    />
                  )}
                </SideColumn>
                <ThreadColumn
                      onPeer={onPeer}
                  routerInput={routerInput}
                  mobile={mobile}
                  folded={!settings.display.calls}
                  onFolded={(folded) => settings.change({ ...settings.display, calls: !folded })}
                  work={work}
                  onWorker={onOpenWorker}
                  onFollowUp={talk && followUp}
                  drafts={drafts}
                  draftKey={draftKey}
                  onDraft={onDraft}
                  onCompose={onCompose}
                  onSend={onSend}
                  onCommand={onCommand}
                  onEntry={goEntry}
                  readEntry={answering?.readEntry}
                  sentTo={sentTo}
                  attachments={attachments}
                  files={files}
                  reading={reading}
                  commandError={commandError}
                  now={now}
                  jump={jump}
                  onCard={goCard}
                  onGroup={canAnswer ? (group) => choose(group, 'thread') : undefined}
                  panel={mobile ? null : drawn('thread')}
                  failures={failures}
                  deputySeen={deputySeen}
                  strip={strip}
                  {...actions}
                />
                <SideColumn phone={!!mobile} open={surface === 'worker' || surface === 'workers'} after={threadThere}>
                  <FileLinks.Provider value={files}>
                    <ChangeQuestion value={changeInWorker ?? null}>
                    {shownRails && !shownRails.workers ? (
                      <WorkersRail
                        rails={rails}
                        workers={work.workers}
                        tasks={work.tasks}
                        questions={work.questions}
                        ended={ended}
                        endedAt={work.life.endedAt}
                        now={now}
                        onWorker={(name) => {
                          rails.open('workers', 'user');
                          onOpenWorker(name);
                        }}
                        onSwitch={ended ? undefined : actions.onSwitchWorker}
                      />
                    ) : (
                    <WorkersColumn
                      fold={mobile ? undefined : <RailToggle side="workers" rails={rails} />}
                      phone={!!mobile}
                      mobile={mobile}
                      blocks={work.blocks}
                      onClose={mobile?.closeToWork}
                      workers={work.workers}
                      entries={work.entries}
                      showTools={settings.display.tools}
                      renderThought={
                        !ended && settings.display.thought && (!mobile || mobile.layer === 'workers')
                          ? work.renderThought
                          : undefined
                      }
                      tasks={work.tasks}
                      questions={work.questions}
                      ended={ended}
                      endedAt={work.life.endedAt}
                      onGroup={canAnswer ? (group) => choose(group, 'worker') : undefined}
                      panel={mobile ? null : drawn('worker')}
                      open={openWorker}
                      session={
                        session && reply && session.sessionId === reply.sessionId
                                ? 'entry' in reply
                                  ? { ...session, focusInput: { entry: reply.entry, done: () => setReply(undefined) } }
                                  : { ...session, focusReply: { turn: reply.turn, done: () => setReply(undefined) } }
                          : session
                      }
                      now={now}
                      onOpen={onOpenWorker}
                      following={following}
                      onFollowed={() => setFollowing(null)}
                      onSession={onWorkerSession}
                      onDisplay={actions.onWorkerDisplay}
                      onArchive={ended ? undefined : actions.onArchiveWorker}
                      onSwitch={ended ? undefined : actions.onSwitchWorker}
                      onTask={onTask && toTask}
                      talk={ended ? undefined : talk}
                    />
                    )}
                    </ChangeQuestion>
                  </FileLinks.Provider>
                </SideColumn>
                {mobile && <MobileSurfaces mobile={mobile} now={now} answer={drawn('thread')} hasViewer={!!viewing} />}
              </SentMessages>
            </DebugCalls>
            {issueNavigation?.number && work.projectId ? (
              <IssueDialog
                n={issueNavigation.number}
                projectId={work.projectId}
                navigation={issueNavigation}
                routerInput={routerInput}
                opener={origin?.opener ?? null}
                comment={origin?.n === issueNavigation.number ? origin.comment : undefined}
                view={(issueId, files, index) => showFile({ kind: 'issue', issueId, files, index })}
                mention={
                  ended
                    ? undefined
                    : (n) => {
                        setPanel((held) => (held?.maximized ? { ...held, maximized: false, host: 'thread' } : held));
                        onDraft(drafts.get(draftKey).text + '#' + n + ' ');
                      }
                }
              />
            ) : underFile ? null : (
              records.dialog
            )}
          </div>
          {visible?.kind === 'issue' && (
            <FileDialog
              issueId={visible.issueId}
              files={visible.files}
              index={visible.index}
              onIndex={(index) => setViewing({ ...visible, index })}
              onClose={close}
              place={place}
            />
          )}
          {visible?.kind === 'draft' && <LocalFile view={visible.file} place={place} onClose={close} />}
          {viewer && visible && visible.kind !== 'draft' && viewed.length > 0
            ? viewer({
                files: viewed,
                list: work.artifacts,
                index: Math.min(visible.index, viewed.length - 1),
                onIndex: (index, artifact) => {
                  if (visible.kind !== 'artifacts') return setViewing({ ...visible, index });
                  const ids = artifact ? visible.ids.with(index, artifact) : visible.ids;
                  setViewing({ ...visible, ids, index, focus: undefined });
                },
                onVersion: (id) => {
                  if (visible.kind === 'artifacts')
                    setViewing({ ...visible, ids: visible.ids.with(visible.index, id), focus: undefined });
                },
                onArtifact: (id) => {
                  const artifact = namedArtifact(id, work.artifacts);
                  if (artifact) setViewing(opening(artifact));
                },
                member,
                onMember: setMember,
                onClose: close,
                place,
                review,
                focus: visible.kind === 'artifacts' ? visible.focus : undefined,
                onThread: (entry) => {
                  // The viewer may stand over a Task's details: neither stays over the Thread.
                  if (mobile) mobile.closeToWork();
                  else setViewing(null);
                  if (!mobile && records.dialog) records.close();
                  goEntry(entry, true);
                },
                onTurn: (entry, worker) => {
                  if (!mobile) setViewing(null);
                  if (!mobile && records.dialog) records.close();
                  goTurn(entry, worker);
                },
                onWorker: (name) => {
                  if (mobile) return mobile.workerPanel(name, undefined, true);
                  close();
                  if (records.dialog) records.close();
                  onOpenWorker(name);
                },
              })
            : null}
        </OpenFiles>
      </Artifacts>
    </ChangeQuestion>
    </GoQuestion>
    </Sending>
  );
  return (
    <OpenLocalFile value={openLocal ?? null}>
      <IssueProject.Provider value={work.projectId}>
        <OpenIssueDialog value={toIssue ?? null}>
          <RecordLinks value={recordLinks}>
            <GoAsked value={toAsked}>
              <CancelMessages value={cancelling}>
                <InterruptRouter value={interrupting}>
                  <Reporting value={ended ? null : (actions.reporting ?? null)}>{page}</Reporting>
                </InterruptRouter>
              </CancelMessages>
            </GoAsked>
          </RecordLinks>
        </OpenIssueDialog>
      </IssueProject.Provider>
    </OpenLocalFile>
  );
}
