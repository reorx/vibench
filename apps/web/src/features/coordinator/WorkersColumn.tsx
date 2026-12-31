import type { PeerMessage } from '../../lib/coordinator-fold.ts';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Maximize2, Minimize2, Pin, X } from 'lucide-react';
import type {
  CoordinatorQuestion,
  CoordinatorTaskVNext,
  Item,
  SessionRetry,
  ToolCallItem,
} from '../../lib/api/types.ts';
import {
  type BackgroundWait,
  backgroundWait,
  type SessionTurn,
  workerStep,
  sessionTurns,
  peerItem,
  shortSpan,
  stallNote,
  stateWords,
  taskNoteLine,
  workerGroups,
  workerInputNote,
  workerKey,
  workerLine,
  workerFailingNote,
  workerModel,
  workerRetry,
  workerStalled,
  workerInfoLine,
  workerTasks,
} from '../../lib/coordinator-work.ts';
import { commandFailure } from '../../lib/coordinator-error.ts';
import { inFlight, landing, type Talk } from '../../lib/coordinator-outbox.ts';
import { waitingFiles, workerReview } from '../../lib/coordinator-reviews.ts';
import type { DraftStore } from '../../lib/coordinator-draft.ts';
import {
  takeoverRow,
  HAND_BACK_LINE,
  handBackProgress,
  interruptTitle,
  handBackOptions,
  PAST_SESSION_NOTE,
  pastSessionTarget,
  talkLine,
  unsentTalk,
} from '../../lib/coordinator-talk.ts';
import { cancelledRows, heldWords, type BlockRef, type ThreadEntry } from '../../lib/coordinator-thread.ts';
import { SentMessage } from './SentMessage.tsx';
import { CancelButton, CancelledLine, CancelMessages } from './CancelMessage.tsx';
import { isDeputy, type WorkerView } from '../../lib/coordinator-view.ts';
import { useSessionDetail } from './SessionDetail.tsx';
import type { MobileWork } from './use-mobile-work.ts';
import { WorkerCard, RowPin, type WorkerDisplayAction } from './WorkerCard.tsx';
export type { WorkerDisplayAction } from './WorkerCard.tsx';
import { providerErrorWords, SIGNAL_BOX_AGENTS } from '../../lib/device-error.ts';
import { ClaudeAuthObservation } from '../session/ClaudeAuthObservation.tsx';
import { Entry } from '../timeline/entries.tsx';
import { dayLabel, formatSpan } from '../../lib/format.ts';
import { useFollowEnd } from '../workbench/use-follow-end.ts';
import { type QuestionGroup, questionGroups, workerQuestionCards } from '../../lib/coordinator-question.ts';
import { HoverTip } from './HoverTip.tsx';
import { RetryLine } from './RetryLine.tsx';
import { Artifacts, Ic, Rich, TaskIcon, taskWords, WorkerIcon, WorkerName } from './parts.tsx';
import { GroupCard } from './QuestionCard.tsx';
import { useScrollAnchor } from './use-scroll-anchor.ts';
import { WorkerSteps, StepDetails } from './WorkerSteps.tsx';
import { WorkerComposer } from './WorkerComposer.tsx';
import { Pictures } from './MessageFiles.tsx';
import { PendingNote, PendingSaid, showPending, useOutgoing, useOwnPictures } from './PendingSaid.tsx';

// The Workers column (ui/03-workers.md): the list grouped by whose turn it is, or one Worker's
// session in its place, same width. In the session the user talks with the Worker at its foot, hands
// the talk back to the Router and interrupts its turn (web.md P5–P7); the cards of the groups of
// Questions asked for it open the answer panel at the foot of this column instead. Maximise, collapse
// and the ⋯ menu come later.

/** How far above what shows the top of a session may be for the page before to be read: a screen and a half. */
const OLDER_AHEAD = '150%';

/**
 * Talking with Workers in their sessions (web.md P5–P7), by the Worker's name; without it the sessions are
 * read only. Each command rejects with why it did not go.
 */
export interface WorkerTalk {
  busy?: boolean;
  /** Where the drafts of words to the Workers are held, and the key of a Worker's: one per Coordinator and Worker. */
  drafts: DraftStore;
  draftKey: (name: string) => string;
  onDraft: (name: string, text: string) => void;
  onCompose: (name: string) => () => void;
  /** Files can go with the words to a Worker; without it its input takes words only. */
  attachments?: boolean;
  /** Sends that Worker's draft in its session, reactivating an archived one: from then on it is on its way (PendingSaid.tsx). */
  onSend: (name: string, reactivate: boolean, after: Talk['after']) => void;
  offer: boolean;
  onDismiss: (name: string) => void;
  onTakeOver: (name: string) => Promise<unknown>;
  onHandBack: (name: string, summary: boolean) => Promise<unknown>;
  onInterrupt: (name: string) => Promise<unknown>;
}

/** What the right column has of the open Worker's session. */
export interface WorkerSessionView {
  missing?: boolean;
  /** Oldest first; null while they load. */
  items: readonly Item[] | null;
  /** Which session they are of: another one starts at its end. */
  sessionId?: string;
  focusInput?: { entry: PeerMessage; done: () => void };
  onSeek?: () => void;
  /** A question's source or how a page was checked, consumed once the reply is in view. */
  focusReply?: { turn: number; done: () => void };
  hasOlder?: boolean;
  /** Turns before the first one held. */
  turnsBefore?: number;
  loadingOlder?: boolean;
  /** Reads the page before; nothing while one is on its way. Asked for by itself as the top comes near. */
  onOlder?: () => void;
  error?: string | null;
  onRetry?: () => void;
  /** A tool call's input and result, loaded on demand. */
  renderCall?: (call: ToolCallItem) => ReactNode;
}

/** Only the session follows incoming items. The enclosing page owns the selection and focus requests. */
export const WorkerTimeline = createContext<WorkerSessionView | null>(null);

interface Props {
  phone?: boolean;
  /** Makes the column a rail again; on the phone there is none. */
  fold?: ReactNode;
  /** The phone's layers: 「会话详情」 is one of them. */
  mobile?: MobileWork;
  showTools: boolean;
  renderThought?: (sessionId: string) => ReactNode;
  onClose?: () => void;
  blocks?: readonly BlockRef[];
  workers: readonly WorkerView[];
  tasks: readonly CoordinatorTaskVNext[];
  questions: readonly CoordinatorQuestion[];
  /** The Coordinator ended. */
  ended: boolean;
  endedAt: string | null;
  /** Opens the answer panel; without it nothing can be answered. */
  onGroup?: (group: QuestionGroup) => void;
  /** The answer panel, when it stands in this column. */
  panel?: ReactNode;
  open: string | null;
  /** The open Worker's session. */
  session: WorkerSessionView | null;
  now: Date;
  onOpen: (name: string | null) => void;
  /** The Worker the user is about to ask further: its input takes the focus, and `onFollowed` says it has. */
  following?: string | null;
  onFollowed?: () => void;
  onSession?: (number: number) => void;
  onDisplay?: WorkerDisplayAction;
  onArchive?: (name: string) => Promise<void>;
  /** Asks for a new session of a full-context Worker; without it there is no button. */
  onSwitch?: (name: string) => Promise<void>;
  /** Finds a Task in the left column, from a chip of the Tasks in the Worker's hands. */
  onTask?: (n: number) => void;
  /** Talking with the open Worker; without it (ended) its session is read only. */
  talk?: WorkerTalk;
  /** The Thread's entries at hand: the user's words to the open Worker not in its session yet stand at its foot. */
  entries?: readonly ThreadEntry[];
}

export function WorkersColumn({
  phone,
  fold,
  mobile,
  showTools,
  renderThought,
  blocks = [],
  onClose,
  workers,
  tasks,
  questions,
  ended,
  endedAt,
  onGroup,
  panel = null,
  open,
  session,
  now,
  onOpen,
  following,
  onFollowed,
  onSession,
  onSwitch,
  onDisplay,
  onArchive,
  onTask,
  talk,
  entries = [],
}: Props) {
  const [full, setFull] = useState<string | null>(null);
  const [cardFor, setCardFor] = useState<string | null>(null);
  const showing = !!open && open === cardFor;
  const close = () => setCardFor(null);
  const detail = useSessionDetail(mobile, 'worker');
  // Another session of the Worker closes its card, but not under the detail, which goes on with the new one.
  useEffect(() => {
    if (!detail.open) close();
  }, [session?.sessionId]);
  useEffect(close, [open]);
  useEffect(() => {
    // Nothing for it to stand over: the page was loaded again on the phone, or another Worker opened.
    if (detail.open && !showing) detail.close();
  }, [detail.open, showing]);
  const expanded = !!open && full === open;
  const current = open ? workers.find((worker) => worker.name === open) : undefined;
  const past =
    current && session?.sessionId && current.currentSession?.id !== session.sessionId && current.sessions.length > 1
      ? current.sessions.find((s) => s.id === session.sessionId)
      : undefined;
  return (
    <aside className="col right" data-full={expanded || undefined} aria-label="Workers">
      <header className="head">
        {current ? (
          <nav className="bc" aria-label="Workers 的位置">
            <button type="button" onClick={() => onOpen(null)}>
              Workers
            </button>
            <span className="sep">›</span>
            <button
              type="button"
              className="bc-name"
              aria-expanded={showing}
              aria-label={`${current.name} 的信息`}
              onClick={() => setCardFor(current.name)}
            >
              <span data-wc={current.color}>{current.name}</span>
              <Ic name="down" />
            </button>
            {past && (
              <>
                <span className="sep">›</span>
                <span className="bc-old">会话 {past.n}</span>
              </>
            )}
          </nav>
        ) : (
          <span className="rh-t">Workers</span>
        )}
        {fold}
        {phone && current && (
          <>
            <button
              type="button"
              className="mob-icon mob-maximize"
              aria-label={expanded ? '回到半屏' : '展开全屏'}
              onClick={() => setFull(expanded ? null : current.name)}
            >
              {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
            <button type="button" className="mob-icon" aria-label="关闭Worker" onClick={onClose}>
              <X size={20} />
            </button>
          </>
        )}
      </header>
      {current && showing && (
        <WorkerCard
          key={current.name}
          worker={current}
          ended={ended}
          endedAt={endedAt}
          viewing={session?.sessionId}
          onSession={onSession}
          onSwitch={onSwitch}
          onArchive={isDeputy(current) ? undefined : onArchive}
          onDisplay={onDisplay}
          detail={detail}
          close={close}
        />
      )}
      {current && session?.missing ? (
        <div className="th-more">
          <span role="alert">找不到这条 Worker 会话</span>
          <button className="lnk" type="button" onClick={() => onOpen(current.name)}>
            去当前会话
          </button>
        </div>
      ) : current ? (
        <WorkerSession
          key={`${current.name}:${session?.sessionId ?? ''}`}
          phone={phone}
          blocks={blocks}
          worker={current}
          tasks={tasks}
          // The contract does not say which turn a Question was asked after: the cards stand at the end.
          asked={questionGroups(questions).filter((group) => group.forWorker === current.name)}
          ended={ended}
          onGroup={onGroup}
          paneled={panel !== null}
          session={session ?? { items: null }}
          now={now}
          workers={workers}
          onWorker={onOpen}
          followed={following === current.name ? onFollowed : undefined}
          onSession={onSession}
          showing={showing}
          onInfo={() => setCardFor(current.name)}
          onTask={onTask}
          talk={talk}
          questions={questions}
          entries={entries}
        />
      ) : (
        <WorkerList
          phone={phone}
          onDisplay={onDisplay}
          workers={workers}
          tasks={tasks}
          questions={questions}
          now={now}
          onOpen={onOpen}
          showTools={showTools}
          renderThought={renderThought}
        />
      )}
      {panel}
    </aside>
  );
}

/** 「等后台任务 · 12 分钟」, the time amber once it is long (T61). */
function Wait({ wait }: { wait: BackgroundWait }) {
  return (
    <>
      {wait.words} · <span className={wait.long ? 'amber' : undefined}>{wait.span}</span>
    </>
  );
}

/** One Worker of the list, with the Tasks in its hands; by itself on the card of its icon (WorkRails.tsx). */
export function WorkerRow({
  worker,
  workers,
  tasks,
  questions,
  review,
  now,
  onOpen,
  onDisplay,
  onTask,
  showTools,
  renderThought,
}: Pick<Props, 'workers' | 'tasks' | 'questions' | 'now' | 'onDisplay' | 'showTools' | 'renderThought'> & {
  worker: WorkerView;
  /** What the files it waits with say. */
  review: string | undefined;
  onOpen: (name: string) => void;
  /** Without it the Tasks only show. */
  onTask?: (n: number) => void;
}) {
  const line = workerLine(worker, { tasks, questions, review, now });
  const stalled = workerStalled(worker);
  const mark = stalled ? <span className="amber stall">停滞</span> : null;
  const hands = workerTasks(worker.name, tasks);
  const { model, effort } = workerModel(worker);
  const archived = worker.status === 'archived';
  return (
    <div className={archived ? 'wk-past' : undefined}>
      <div className="wrow">
        <button type="button" className="row w" onClick={() => onOpen(worker.name)}>
          <span className="ico">
            <WorkerIcon worker={worker} />
          </span>
          <span className="main">
            <span className="t1">
              <span className="who">
                <WorkerName className="nm" name={worker.name} workers={workers} />
                {worker.role ? <span className="role">{worker.role}</span> : null}
                <span className="model">
                  {worker.role ? '· ' : ''}
                  {model}
                </span>
              </span>
              <span className="tail">
                <span className="eff"> · {effort}</span>
                <span className={`tm${stalled ? ' amber' : ''}`}>
                  {worker.state ? shortSpan(worker.state.since, now) : ''}
                </span>
              </span>
            </span>
            {typeof line === 'string' ? (
              <span className="t2">
                {mark}
                {line}
              </span>
            ) : line && 'words' in line ? (
              <span className="t2">
                <Wait wait={line} />
              </span>
            ) : line && 'retrying' in line ? (
              <span className="t2">
                <RetryLine retry={line.retrying} agent={worker.agent} />
              </span>
            ) : workerKey(worker) === 'working' ? (
              <span className="worker-progress">
                {mark}
                {renderThought && worker.currentSession && (
                  <span className="t2 thought">{renderThought(worker.currentSession.id)}</span>
                )}
                {showTools && line && (
                  <span className="t2 step-line">
                    <span className="tool">{line.tool}</span> <span className="arg">{line.detail}</span>{' '}
                    <span className="span">· {line.span}</span>
                  </span>
                )}
              </span>
            ) : null}
          </span>
        </button>
        {onDisplay && !archived && <RowPin worker={worker} onDisplay={onDisplay} />}
      </div>
      {hands.length > 0 ? (
        <div className="kids">
          {hands.map((task) => {
            const kid = (
              <>
                <TaskIcon task={task} />
                <span className="id">T{task.n}</span>
                <HoverTip tip={task.title} named>
                  <span className="t">{task.title}</span>
                </HoverTip>
              </>
            );
            return onTask ? (
              <button
                key={task.n}
                type="button"
                className="kid"
                aria-haspopup="dialog"
                onClick={() => onTask(task.n)}
              >
                {kid}
              </button>
            ) : (
              <span key={task.n} className="kid">
                {kid}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function WorkerList({
  phone,
  onDisplay,
  workers,
  showTools,
  renderThought,
  tasks,
  questions,
  now,
  onOpen,
}: Pick<Props, 'phone' | 'onDisplay' | 'workers' | 'tasks' | 'questions' | 'now' | 'showTools' | 'renderThought'> & {
  onOpen: (name: string) => void;
}) {
  // Untouched it follows whether Archived is the only group; once tapped it follows the user.
  const [archivedTapped, setArchivedTapped] = useState<boolean | null>(null);
  const groups = workerGroups(workers);
  const { reviews, list } = useContext(Artifacts);
  const files = waitingFiles(reviews, list);
  const archivedOpen = archivedTapped ?? groups.every((group) => group.key === 'archived');
  if (groups.length === 0)
    return (
      <div className="scroll wklist">
        <p className="sec-empty">还没有 Worker。Coordinator 开了会出现在这里，按球在谁手里分组</p>
      </div>
    );
  return (
    <div className="scroll wklist">
      {groups.map((group) => {
        const folded = group.key === 'archived' && !archivedOpen;
        return (
          <section key={group.key} className={`grp sec${folded ? ' folded' : ''}`} aria-label={group.label}>
            {group.key === 'pinned' ? (
              <h3 className="sec-h">
                <Pin className="pin-mark" />
                {group.label}
                <span className="n">· {group.workers.length}</span>
              </h3>
            ) : (
              <button
                type="button"
                className="sec-h"
                aria-expanded={!folded}
                onClick={() => group.key === 'archived' && setArchivedTapped(!archivedOpen)}
              >
                {group.label}
                <span className="n">· {group.workers.length}</span>
                <Ic name="down" />
              </button>
            )}
            {folded ? null : (
              <div className="rows">
                {group.workers.map((worker) => (
                  <WorkerRow
                    key={worker.name}
                    {...{ worker, workers, tasks, questions, now, onOpen, showTools, renderThought }}
                    review={workerReview(worker.name, files)?.words}
                    onDisplay={phone ? undefined : onDisplay}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function WorkerQuestions({
  asked,
  ended,
  workers,
  onWorker,
  onGroup,
}: Pick<Props, 'ended' | 'workers' | 'onGroup'> & {
  asked: readonly QuestionGroup[];
  onWorker: (name: string) => void;
}) {
  const { history, pending, count } = workerQuestionCards(asked, ended);
  const all = useMemo(() => asked.flatMap(({ questions }) => questions), [asked]);
  // Don't expand newly closed rows over the conversation, e.g. when sending a direct message.
  const [expandedCount, setExpandedCount] = useState<number | null>(null);
  const expanded = expandedCount === count;
  return (
    <>
      {count > 0 && (
        <div className="wd-history">
          <button
            type="button"
            className="wd-history-toggle"
            aria-expanded={expanded}
            onClick={() => setExpandedCount(expanded ? null : count)}
          >
            <Ic name="clock" />
            {ended ? `历史问题（${count} 个）` : `已处理 ${count} 个问题`}
            <Ic name="chev" />
          </button>
          {expanded &&
            history.map((group) => (
              <GroupCard
                key={group.askedEntry}
                group={group}
                all={all}
                ended={ended}
                workers={workers}
                onWorker={onWorker}
              />
            ))}
        </div>
      )}
      {pending.map(({ group, card }) => (
        <GroupCard
          key={group.askedEntry}
          group={card}
          all={all}
          ended={ended}
          workers={workers}
          onWorker={onWorker}
          onOpen={onGroup && (() => onGroup(group))}
        />
      ))}
    </>
  );
}

function WorkerSession({
  phone,
  blocks,
  worker,
  tasks,
  asked,
  ended,
  onGroup,
  paneled,
  session: selected,
  now,
  workers,
  onWorker,
  followed,
  onSession,
  showing,
  onInfo,
  onTask,
  talk,
  questions,
  entries,
}: {
  phone?: boolean;
  blocks: readonly BlockRef[];
  worker: WorkerView;
  tasks: readonly CoordinatorTaskVNext[];
  asked: readonly QuestionGroup[];
  ended: boolean;
  onGroup?: (group: QuestionGroup) => void;
  paneled: boolean;
  session: WorkerSessionView;
  now: Date;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
  /** Come to so as to ask further: the input takes the focus. Called once it has. */
  followed?: () => void;
  onSession?: (number: number) => void;
  showing: boolean;
  onInfo: () => void;
  onTask?: (n: number) => void;
  talk?: WorkerTalk;
  questions: readonly CoordinatorQuestion[];
  entries: readonly ThreadEntry[];
}) {
  const timeline = useContext(WorkerTimeline);
  const session = timeline && timeline.sessionId === selected.sessionId ? { ...selected, ...timeline } : selected;
  const hands = workerTasks(worker.name, tasks);
  // An earlier session is read only: what is said, handed back or interrupted goes to the Worker as it is now.
  const current = pastSessionTarget(worker, session.sessionId);
  // Words go into the session it has now: they wait at the foot of that one only.
  const unsent = current === null && session.items !== null ? cancelledRows(unsentTalk(entries, worker.name)) : [];
  // Those on their way after them, until the timeline has them: the host has the words some 30 ms before, longer
  // when the session is resumed first, and long before while the device is away.
  const { sendKey, rows: outgoing, outbox } = useOutgoing(worker.name);
  const sent = useMemo(() => {
    if (current !== null) return { pending: [], landed: [], passed: null };
    const { landed, hidden, passed } = landing(
      outgoing,
      { sessionId: session.sessionId ?? '', items: session.items, hasOlder: session.hasOlder },
      entries,
    );
    const away = new Set([...landed, ...hidden]);
    return { landed, passed, pending: outgoing.filter((row) => !away.has(row.sendId)) };
  }, [current, outgoing, session.sessionId, session.items, session.hasOlder, entries]);
  const { pending, landed, passed } = sent;
  useEffect(() => outbox?.drop(sendKey, landed, passed), [outbox, sendKey, landed, passed]);
  const field = useRef<HTMLTextAreaElement>(null);
  const toFollow = followed !== undefined;
  const takeFocus = useEffectEvent(() => {
    field.current?.focus({ preventScroll: true });
    followed?.();
  });
  useEffect(() => {
    if (toFollow) takeFocus();
  }, [toFollow]);
  const cancelFailure = useContext(CancelMessages)?.failure;
  const progress =
    phone && current === null && !worker.takeover && handBackProgress(worker.name, entries, blocks, session.items);
  const row = takeoverRow(
    worker,
    !!talk && !paneled && current === null,
    !!talk?.offer,
    talkLine(worker, session.items) === 'handing' ? progress || HAND_BACK_LINE.handing : null,
    entries,
  );
  const [interruptError, setInterruptError] = useState('');
  const interrupting = useRef(false);
  const failingNote = workerFailingNote(worker);
  const stall = stallNote(worker, now, session.sessionId);
  const wait = backgroundWait(worker, now, session.sessionId);
  const line = workerInfoLine(worker);
  const { items } = session;
  const turns = sessionTurns(items ?? []);
  const recovery = worker.state?.state === 'error' ? worker.state.reason : undefined;
  const recoveryError = providerErrorWords(recovery?.error?.code, SIGNAL_BOX_AGENTS);
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const { hold, following, end } = useFollowEnd(scroll, content, {
    loaded: items !== null,
    lastId: items?.at(-1)?.id,
    ownLast: false,
    followPx: 24,
  });
  // The line at the top stands above what is read: its words changing must not move that either.
  const drawn = useMemo(() => ({}), [items, session.hasOlder, session.loadingOlder, session.error]);
  const { moved } = useScrollAnchor(scroll, drawn, following);
  const edge = useRef<HTMLDivElement>(null);
  const older = useEffectEvent(() => session.onOlder?.());
  // A failure waits for the user to ask again.
  const wantsOlder =
    !session.focusInput && items !== null && !!session.hasOlder && !session.loadingOlder && !session.error;
  const oldestId = items?.[0]?.id;
  // Observed anew after each page: one that left the top still near says so at once, until the column is full.
  useEffect(() => {
    if (!wantsOlder || !edge.current) return;
    const observer = new IntersectionObserver((seen) => seen.at(-1)!.isIntersecting && older(), {
      root: scroll.current,
      rootMargin: `${OLDER_AHEAD} 0px 0px`,
    });
    observer.observe(edge.current);
    return () => observer.disconnect();
  }, [wantsOlder, oldestId]);
  const requestedBefore = useRef<number | undefined>(undefined);
  const [missed, setMissed] = useState(false);
  const seeking = session.focusInput;
  const cancelSeek = () => {
    if (!seeking && !missed) return;
    requestedBefore.current = undefined;
    seeking?.done();
    setMissed(false);
  };
  useLayoutEffect(() => {
    const target = session.focusInput ?? session.focusReply;
    const root = scroll.current;
    if (!target || !root?.clientHeight || !items || session.loadingOlder || session.error) return;
    const oldest = items[0];
    let message: HTMLElement | null | undefined;
    let turn: HTMLElement | null | undefined;
    let earlier = false;
    if ('entry' in target) {
      const { entry } = target;
      const item = peerItem(entry, items);
      const at = Date.parse(entry.at);
      earlier = !!oldest && Date.parse(oldest.createdAt) >= at - 3600000;
      if (item) message = root.querySelector<HTMLElement>(`[data-anchor="${item.id}"]`);
      else if (!session.hasOlder || !earlier) {
        const near = items.reduce<Item | undefined>(
          (best, each) =>
            !best || Math.abs(Date.parse(each.createdAt) - at) < Math.abs(Date.parse(best.createdAt) - at)
              ? each
              : best,
          undefined,
        );
        if (near) {
          turn =
            root.querySelector<HTMLElement>(`[data-anchor="${near.id}"]`) ??
            root.querySelector<HTMLElement>(`.sturn[data-turn="${near.turn}"]`);
        }
      }
    } else {
      turn = root.querySelector<HTMLElement>(`.sturn[data-turn="${target.turn}"]`);
      message = turn?.querySelector<HTMLElement>('.reply');
      earlier = !!oldest && (oldest.turn == null || oldest.turn >= target.turn);
    }
    if (!message && session.hasOlder && oldest && earlier) {
      if (requestedBefore.current !== oldest.id) {
        requestedBefore.current = oldest.id;
        if ('entry' in target) session.onSeek?.();
        else session.onOlder?.();
      }
      return;
    }
    requestedBefore.current = undefined;
    setMissed('entry' in target && !message);
    if (message) {
      message.dataset.lit = '';
      const lit = message;
      lit.addEventListener('blur', () => delete lit.dataset.lit, { once: true });
    }
    const node = message ?? turn;
    if (node) {
      root.scrollTop += node.getBoundingClientRect().top - root.getBoundingClientRect().top - 16;
      if (root.scrollHeight - root.scrollTop - root.clientHeight > 24) hold();
      moved();
      node.tabIndex = -1;
      node.focus({ preventScroll: true });
    }
    target.done();
  }, [items, session, hold, moved]);
  const activity =
    phone && current === null && workerKey(worker) === 'working' && worker.activity
      ? workerStep(worker.activity, now)
      : null;
  const status = (
    <div className="wd-state wk-info">
      <span className="wk-state">
        <WorkerIcon worker={worker} />
        <span>
          {stateWords(worker)}
          {worker.state ? ` · ${formatSpan(now.getTime() - new Date(worker.state.since).getTime())}` : ''}
        </span>
      </span>
      <button type="button" className="wk-cfg" aria-label={line.label} aria-expanded={showing} onClick={onInfo}>
        <span>{line.model}</span>
        {line.effort && <span>· {line.effort}</span>}
        {line.percent !== null && <b>{line.percent}%</b>}
      </button>
      {wait ? (
        <span>
          <Wait wait={wait} />
        </span>
      ) : stall ? (
        <span className={workerStalled(worker) ? 'amber' : undefined}>{stall}</span>
      ) : null}
      {phone && current === null && workerKey(worker) === 'working' && (activity || (talk && worker.interruptible)) && (
        <div className="r2">
          {activity && (
            <span className="mob-activity">
              {activity.tool} {activity.detail}
            </span>
          )}
          {talk && worker.interruptible && (
            <HoverTip tip={interruptTitle(worker)}>
              <button
                type="button"
                className="wk-int"
                disabled={talk.busy}
                onClick={() => {
                  if (talk.busy || interrupting.current) return;
                  interrupting.current = true;
                  setInterruptError('');
                  void talk
                    .onInterrupt(worker.name)
                    .catch((error: unknown) => setInterruptError(commandFailure('interrupt', error)))
                    .finally(() => {
                      interrupting.current = false;
                    });
                }}
              >
                打断
              </button>
            </HoverTip>
          )}
        </div>
      )}
      {interruptError && (
        <span role="alert" className="wd-err">
          {interruptError}
        </span>
      )}
    </div>
  );
  let day = '';
  return (
    <>
      {status}
      {seeking && !session.error ? (
        <p role="status" className="wnote">
          正在往前找这条消息
        </p>
      ) : missed && !seeking ? (
        <p role="status" className="wnote">
          没找到这条消息，停在它的时间附近
        </p>
      ) : null}
      <div
        className="scroll session-scroll"
        ref={scroll}
        onWheel={cancelSeek}
        onTouchMove={cancelSeek}
        onKeyDown={(event) => {
          if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) cancelSeek();
        }}
        aria-label={`${worker.name} 的 session`}
      >
        <div className="session" ref={content}>
          {worker.agent === 'claude' && worker.authMismatch && (
            <ClaudeAuthObservation authSource={worker.authSource} authMismatch />
          )}
          {failingNote || recoveryError ? (
            <p className="wnote" role="alert">
              {failingNote ?? recoveryError}
            </p>
          ) : null}
          {hands.length > 0 ? (
            <div className="wd-tasks">
              {hands.map((task) => {
                const note = taskNoteLine(task, now);
                return (
                  <HoverTip key={task.n} tip={`${task.title}\n点一下在左栏找到这个 Task`}>
                    <button type="button" className="wd-task" onClick={() => onTask?.(task.n)}>
                      <TaskIcon task={task} />
                      <span className="id">T{task.n}</span>
                      <span className="t">{task.title}</span>
                      <span className="end">
                        {taskWords(task.status)} · {shortSpan(task.statusSince, now)}
                      </span>
                      {note ? <span className="nt">{note}</span> : null}
                    </button>
                  </HoverTip>
                );
              })}
            </div>
          ) : null}
          {session.error ? (
            <div className="th-more" role="alert">
              <span className="red">{items ? `读不到更早的内容：${session.error}` : session.error}</span>
              {session.onRetry ? (
                <button type="button" className="lnk" onClick={session.onRetry}>
                  {items ? '重试' : '再读一次'}
                </button>
              ) : null}
            </div>
          ) : session.hasOlder ? (
            <div className="th-more" ref={edge}>
              {session.loadingOlder ? (
                <span role="status">正在读取更早的内容</span>
              ) : (
                <button type="button" className="lnk" onClick={session.onOlder}>
                  {session.turnsBefore ? `更早的（之前还有 ${session.turnsBefore} 个回合）` : '更早的'}
                </button>
              )}
            </div>
          ) : null}
          <StepDetails phone={!!phone} items={items ?? []} renderCall={session.renderCall} hold={hold} moved={moved}>
            {items === null ? (
              session.error ? null : (
                <p className="wnote" role="status">
                  正在读 session
                </p>
              )
            ) : turns.length === 0 && asked.length === 0 && pending.length === 0 ? (
              <p className="wnote">还没有内容</p>
            ) : null}
            {turns.map((turn) => {
              const first = turn.parts[0];
              const at =
                first && first.kind !== 'steps'
                  ? first.item.createdAt
                  : (first?.steps[0]?.createdAt ?? turn.reply?.createdAt);
              const label = at ? dayLabel(new Date(at), now) : day;
              const changed = label !== day;
              day = label;
              return (
                <div key={turn.key} className="sturn" data-turn={turn.turn ?? undefined}>
                  {changed ? <div className="day">{label}</div> : null}
                  <Turn
                    turn={turn}
                    live={workerKey(worker) === 'working' && turn === turns.at(-1)}
                    retrying={current === null ? workerRetry(worker) : null}
                    agent={worker.agent}
                    workers={workers}
                    onWorker={onWorker}
                  />
                </div>
              );
            })}
            {unsent.map((row) =>
              'seq' in row ? (
                <UnsentWords key={row.seq} entry={row} />
              ) : (
                <CancelledLine key={`c${row.entries[0]!.seq}`} entries={row.entries} place="worker">
                  {(entry) => <UnsentWords entry={entry} />}
                </CancelledLine>
              ),
            )}
            <PendingSaid rows={pending} sendKey={sendKey} field={field} takenOver={!!worker.takeover} />
            {cancelFailure && current === null ? (
              <p className="wd-err" role="alert">
                {cancelFailure}
              </p>
            ) : null}
            {items !== null && asked.length > 0 && (
              <WorkerQuestions asked={asked} ended={ended} workers={workers} onWorker={onWorker} onGroup={onGroup} />
            )}
            {paneled ? <div className="apn-space" aria-hidden="true" /> : null}
          </StepDetails>
        </div>
      </div>
      {row && talk && (
        <TakeoverControls
          key={JSON.stringify([worker.name, worker.takeover?.since])}
          name={worker.name}
          row={row}
          talk={talk}
          working={workerKey(worker) === 'working'}
          progress={progress || null}
        />
      )}
      {/* The answer panel takes the foot of the column while it is open. */}
      {talk && !paneled && current !== null ? (
        <div className="dock wk-dock">
          <div className="dock-in">
            <div className="under wk-under">
              <span className="wk-note">{PAST_SESSION_NOTE}</span>
              {onSession ? (
                <button type="button" className="wk-int" onClick={() => onSession(current)}>
                  去当前会话
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : talk && !paneled && !(isDeputy(worker) && worker.status === 'archived') ? (
        // Archived as autopilot is off: only turning that on again brings the deputy back.
        <WorkerComposer
          phone={phone}
          field={field}
          note={
            <PendingNote
              rows={pending}
              drawn
              scroll={scroll}
              onShow={(sendId) => {
                end();
                if (!showPending(scroll.current, sendId)) return;
                hold();
                moved();
              }}
            />
          }
          worker={worker}
          drafts={talk.drafts}
          draftKey={talk.draftKey(worker.name)}
          onDraft={(text) => talk.onDraft(worker.name, text)}
          onCompose={() => talk.onCompose(worker.name)}
          attachments={talk.attachments}
          onSend={(reactivate) =>
            talk.onSend(
              worker.name,
              reactivate,
              session.sessionId && items ? { session: session.sessionId, item: items.at(-1)?.id ?? 0 } : null,
            )
          }
          onInterrupt={phone ? undefined : () => talk.onInterrupt(worker.name)}
          questions={questions}
        />
      ) : null}
    </>
  );
}

/**
 * The user's words to the Worker that are not in its session yet, or never went (lib/coordinator-talk.ts unsentTalk):
 * at its foot, drawn as the Thread draws the user's words (a placeholder of a file as its name, the files under the
 * bubble, files alone with blank words have no bubble), and under them what became of them (API 101).
 */
function UnsentWords({ entry }: { entry: ThreadEntry }) {
  const text = entry.kind === 'user.message' ? entry.content.text : '';
  const held = heldWords(entry);
  const pictures = useOwnPictures(entry.sendId);
  return (
    <div className="ub-wrap" data-anchor={`unsent-${entry.seq}`}>
      <Pictures.Provider value={pictures}>
        <SentMessage
          text={text}
          at={entry.at}
          files={entry.attachments}
          preview={entry.truncated ? entry.seq : undefined}
        />
      </Pictures.Provider>
      {held ? (
        <span
          role="status"
          className={`px-1 pt-0.5 text-xs leading-[18px] ${held.tone === 'error' ? 'text-danger-ink' : 'text-muted-foreground'}`}
        >
          {held.text}
        </span>
      ) : null}
      <CancelButton entry={entry} place="worker" />
    </div>
  );
}

function TakeoverControls({
  name,
  row,
  talk,
  working,
  progress,
}: {
  name: string;
  row: NonNullable<ReturnType<typeof takeoverRow>>;
  talk: WorkerTalk;
  working: boolean;
  progress: string | null;
}) {
  const [choosing, setChoosing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const options = handBackOptions(name, working);
  const run = (summary: boolean) => {
    setChoosing(false);
    setFailure(null);
    const taking = row.action === '接管';
    const pending = taking ? talk.onTakeOver(name) : talk.onHandBack(name, summary);
    void pending.catch((error: unknown) => setFailure(commandFailure(taking ? 'takeover' : 'handback', error)));
  };
  const offer = 'detail' in row && row.detail;
  const taken = row.action === '交回';
  // What was said while it is taken over goes first: handed back meanwhile, it would be refused.
  const { rows } = useOutgoing(name);
  const busy = talk.busy || (taken && inFlight(rows));
  return (
    <div className="wd-talk" data-choosing={choosing || undefined} data-handback={taken || undefined}>
      {choosing ? (
        <>
          <strong>{options.title}</strong>
          <button type="button" className="wd-sw" disabled={busy} onClick={() => run(true)}>
            写总结再交回
          </button>
          <span>{options.summary}</span>
          <button type="button" className="wd-sw" disabled={busy} onClick={() => run(false)}>
            直接交回
          </button>
          <span>
            {options.direct}
            {options.warning}
          </span>
          <button type="button" className="wd-sw" onClick={() => setChoosing(false)}>
            取消
          </button>
          <span>{options.cancel}</span>
        </>
      ) : (
        <>
          {progress && progress !== row.title && <strong role="status">{progress}</strong>}
          {offer ? (
            <strong role="status">{row.title}</strong>
          ) : (
            <span role={progress === row.title ? 'status' : undefined}>{row.title}</span>
          )}
          {offer && <div>{offer}</div>}
          {row.action && (
            <button
              type="button"
              className="wd-sw"
              disabled={busy}
              onClick={() => (row.action === '交回' && row.choose ? setChoosing(true) : run(false))}
            >
              {row.action}
            </button>
          )}
          {offer && (
            <button type="button" className="wd-sw" disabled={busy} onClick={() => talk.onDismiss(name)}>
              不用接管
            </button>
          )}
        </>
      )}
      {failure && (
        <span className="wd-err" role="alert">
          {failure}
        </span>
      )}
    </div>
  );
}

function Turn({
  turn,
  live,
  retrying,
  agent,
  workers,
  onWorker,
}: {
  turn: SessionTurn;
  /** It is working now: an unfinished turn shows its step and 「工作中」. */
  live: boolean;
  /** The session looked at tries the model again: said in place of 「工作中」. */
  retrying: SessionRetry | null;
  agent: string;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
}) {
  return (
    <>
      {turn.parts.map((part) => {
        const note = part.kind === 'input' ? workerInputNote(part.item) : null;
        return part.kind === 'input' ? (
          <div key={part.item.id} className="ub-wrap" data-anchor={part.item.id}>
            {/* The program's (a new session's brief, the hand-back's request) above; the user's own below. */}
            {note?.place === 'above' ? <span className="c3">{note.text}</span> : null}
            <SentMessage text={part.item.text} at={part.item.createdAt} worker />
            {note?.place === 'below' ? <span className="c3">{note.text}</span> : null}
            {part.item.delivery !== 'delivered' ? (
              <span className="c3">{DELIVERY[part.item.delivery] ?? part.item.delivery}</span>
            ) : null}
          </div>
        ) : part.kind === 'auth_mismatch' ? (
          <Entry key={part.item.id} item={part.item} showTime />
        ) : (
          <WorkerSteps
            key={part.id}
            steps={part.steps}
            live={
              live && !turn.ended && (turn.running ? part.steps.includes(turn.running) : part === turn.parts.at(-1))
            }
          />
        );
      })}
      {turn.reply ? (
        <div className="reply" data-anchor={turn.reply.id}>
          <Rich text={turn.reply.text} workers={workers} onWorker={onWorker} />
        </div>
      ) : null}
      {turn.broke ? <p className="wnote">{turn.broke}</p> : null}
      {live && !turn.ended ? (
        <div className="live" role="status">
          <span className="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          {retrying ? <RetryLine retry={retrying} agent={agent} /> : <span>工作中</span>}
        </div>
      ) : null}
    </>
  );
}

const DELIVERY: Record<string, string> = { pending: '还没送到', failed: '没送到', unknown: '不确定送到没有' };
