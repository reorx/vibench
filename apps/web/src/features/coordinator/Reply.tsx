import {
  CircleQuestionMark,
  Copy,
  type LucideIcon,
  MessageSquareText,
  PanelRight,
  Reply,
  Send,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  createContext,
  Fragment,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CoordinatorQuestion } from '../../lib/api/types.ts';
import { annotatedWords, type PointedComments, pointedComments } from '../../lib/coordinator-annotations.ts';
import { storedArtifact } from '../../lib/coordinator-artifacts.ts';
import type { DraftStore } from '../../lib/coordinator-draft.ts';
import { loadFailure } from '../../lib/coordinator-error.ts';
import { answerRange, questionsAsked } from '../../lib/coordinator-question.ts';
import { REPLY_UNREAD, replyLabel, type ReplyTarget, replyTarget, SELF } from '../../lib/coordinator-refs.ts';
import { isCancelled, type ThreadEntry } from '../../lib/coordinator-thread.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { copyText } from '../../lib/copy-text.ts';
import { isBlank } from '../../lib/forms.ts';
import { useTakenBack } from './Artifacts.tsx';
import { HoverTip } from './HoverTip.tsx';
import { SaidPictures } from './MessageFiles.tsx';
import { Artifacts, WorkerName } from './parts.tsx';
import { CopyReply, When } from './thread-time.tsx';

// Replying to a message of the Thread (kb/docs/coordinator/ui/02-work.md「回复一条消息」). On the desktop a ↩ at the
// end of the message, there on hover. On the phone nothing is there until the message is tapped, which opens the
// actions under it. What is replied to is part of the input's draft (lib/coordinator-draft.ts).

/** Which message the phone has the actions open under. A store: a tap redraws that message alone. */
export interface Taps {
  get(): number | null;
  set(seq: number | null): void;
  subscribe(listener: () => void): () => void;
}

export function createTaps(): Taps {
  let held: number | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => held,
    set: (seq) => {
      if (seq === held) return;
      held = seq;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** What the messages need to be replied to; null where nothing can be said (an ended Coordinator). */
export const Replying = createContext<{
  phone: boolean;
  drafts: DraftStore;
  draftKey: string;
  pick: (target: ReplyTarget) => void;
  taps: Taps;
} | null>(null);

const never = () => () => undefined;

const NO_QUESTIONS: readonly CoordinatorQuestion[] = [];

/** How a target is called where there is one of each: the ↩ and the phone's actions. */
function targetName({ who }: ReplyTarget): string {
  return who === SELF ? '自己的这条消息' : who ? `${who} 的这条消息` : 'Coordinator 的这条回复';
}

/**
 * The ↩ of a message: over its end on the desktop, where the mouse is; blue and staying on the one replied to.
 * `questions` for an answer of the user, whose options they letter.
 */
export function ReplyButton({
  entry,
  questions = NO_QUESTIONS,
}: {
  entry: ThreadEntry;
  questions?: readonly CoordinatorQuestion[];
}) {
  const replying = useContext(Replying);
  const on = useSyncExternalStore(
    replying?.drafts.subscribe ?? never,
    () => replying?.drafts.get(replying.draftKey).reply?.seq === entry.seq,
  );
  const target = replying && !replying.phone ? replyTarget(entry, questions) : null;
  if (!replying || !target) return null;
  return (
    <button
      type="button"
      className={`rp${on ? ' on' : ''}`}
      aria-label={`回复${target.who === SELF ? '' : ' '}${targetName(target)}`}
      aria-pressed={on}
      data-tip="回复这条"
      onClick={() => replying.pick(target)}
    >
      <Reply size={15} aria-hidden />
    </button>
  );
}

/** What the actions under a tapped message have besides 「回复」. */
export type OtherAction = { copy: string } | { open: () => void };

/**
 * A message that can be replied to. On the phone a tap on it opens the actions under it; a link, a name or a file
 * in it does its own thing, and a tap while text is selected only lets go of the selection.
 */
export function Replyable({
  entry,
  className,
  style,
  other,
  questions = NO_QUESTIONS,
  children,
}: {
  entry: ThreadEntry;
  className: string;
  style?: CSSProperties;
  other?: OtherAction;
  questions?: readonly CoordinatorQuestion[];
  children: ReactNode;
}) {
  const replying = useContext(Replying);
  const tapped = useSyncExternalStore(replying?.taps.subscribe ?? never, () => replying?.taps.get() === entry.seq);
  const selection = useRowSelection();
  const target = replying?.phone ? replyTarget(entry, questions) : null;
  if (!replying || !target)
    return (
      <div className={className} style={style}>
        {children}
      </div>
    );
  const { pick, taps } = replying;
  const tap = (event: MouseEvent<HTMLElement>) => {
    if (selection.ignore(event)) return;
    taps.set(tapped ? null : entry.seq);
  };
  return (
    <div
      className={`${className}${tapped ? ' sel' : ''}`}
      style={style}
      data-tap={entry.seq}
      onPointerDown={selection.remember}
      onClick={tap}
    >
      {children}
      {tapped ? (
        <div className="tapbar" role="group" aria-label={target.who ? targetName(target) : '这条回复'}>
          <button type="button" onClick={() => pick(target)}>
            <Reply size={15} aria-hidden />
            回复
          </button>
          {other ? <Other action={other} done={() => taps.get() === entry.seq && taps.set(null)} /> : null}
        </div>
      ) : null}
    </div>
  );
}

const COPIED_MS = 1200;

function Other({ action, done }: { action: OtherAction; done: () => void }) {
  const [copied, setCopied] = useState<'已复制' | '没复制成功' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if ('open' in action)
    return (
      <button
        type="button"
        onClick={() => {
          done();
          action.open();
        }}
      >
        <PanelRight size={15} aria-hidden />
        打开会话
      </button>
    );
  const said = (words: '已复制' | '没复制成功') => {
    setCopied(words);
    clearTimeout(timer.current);
    timer.current = setTimeout(done, COPIED_MS);
  };
  return (
    <button
      type="button"
      aria-live="polite"
      onClick={() =>
        void copyText(action.copy).then(
          () => said('已复制'),
          () => said('没复制成功'),
        )
      }
    >
      <Copy size={15} aria-hidden />
      {copied ?? '复制'}
    </button>
  );
}

/**
 * What one of the user's messages is about, over its bubble, one box each and all alike: what they did and to what
 * (`does`), then how that starts (`words`). The whole box leads there. A message has them in the order: what it replies
 * to, what it answers, whom it went to straight, what it comments on.
 */
function AboutBox({
  icon: Icon,
  does,
  words,
  tone,
  tip,
  label,
  onGo,
}: {
  icon: LucideIcon;
  does: ReactNode;
  words?: ReactNode;
  /** While what it is about is read, or could not be; `words` say so. */
  tone?: 'loading' | 'lost';
  tip?: string;
  label?: string;
  /** Absent: there is no way there. */
  onGo?: () => void;
}) {
  return (
    <button
      type="button"
      className={tone ? `refbox ${tone}` : 'refbox'}
      data-tip={tip}
      aria-label={label}
      disabled={!onGo}
      onClick={onGo}
    >
      <Icon size={13} aria-hidden />
      <span className="rb-who">
        {does}
        {words ? '：' : null}
      </span>
      {words ? (
        <span className="rb-ex" aria-live="polite">
          {words}
        </span>
      ) : null}
    </button>
  );
}

/** Which Questions the user's answer is to, and what they ask as far as they are read. */
export function AnswerBox({
  links,
  questions,
  onGo,
}: {
  links: readonly string[];
  questions: readonly CoordinatorQuestion[];
  onGo: () => void;
}) {
  if (links.length === 0) return null;
  return (
    <AboutBox
      icon={CircleQuestionMark}
      does={`回答 ${answerRange(links)}`}
      words={questionsAsked(links, questions)}
      tip="跳到提问的位置"
      onGo={onGo}
    />
  );
}

/** The Worker the user's words went to straight, or go to while they are on their way (`sending`). */
export function DirectBox({
  name,
  sending,
  workers,
  onWorker,
}: {
  name: string;
  sending?: boolean;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
}) {
  return (
    <AboutBox
      icon={Send}
      does={
        <>
          {sending ? '直接发给' : '直接发给了'} <WorkerName name={name} workers={workers} />
        </>
      }
      onGo={() => onWorker(name)}
    />
  );
}

/**
 * The line under the user's words in the Thread: at its right end what the mouse brings, at the same place under every
 * message; left of that `children`, how they stand. While they are on their way or wait, that and what can be done about
 * it is all there is (`entry` is absent): nobody has them yet, so there is nothing to reply to.
 */
export function OwnFoot({
  entry,
  copy,
  questions,
  children,
}: {
  entry?: ThreadEntry;
  /** The words as written; absent when there are none, or only their beginning was read. */
  copy?: string;
  questions?: readonly CoordinatorQuestion[];
  children?: ReactNode;
}) {
  return (
    <div className="ub-foot">
      <span className="words">{children}</span>
      {entry ? (
        <span className="on-hover">
          <ReplyButton entry={entry} questions={questions} />
          {copy === undefined || isBlank(copy) ? null : <CopyReply text={copy} label="复制这条消息" />}
          <When at={entry.at} />
        </span>
      ) : null}
    </div>
  );
}

/** Which message the input replies to: takes the reader to it, or lets go of it. */
export function ReplyStrip({
  target,
  hold,
  onGo,
  onCancel,
}: {
  target: ReplyTarget;
  /** Why it cannot go as a reply. */
  hold: string | undefined;
  onGo?: () => void;
  onCancel: () => void;
}) {
  return (
    <>
      <div className="rstrip" role="group" aria-label="正在回复">
        <button type="button" className="rs-go" onClick={onGo} disabled={!onGo}>
          <Reply size={14} aria-hidden />
          <span className="rs-who">{replyLabel(target)}：</span>
          <span className="rs-ex">{target.words}</span>
        </button>
        <HoverTip tip="取消回复（Esc）">
          <button type="button" className="rs-x" aria-label="取消回复" onClick={onCancel}>
            <X size={15} aria-hidden />
          </button>
        </HoverTip>
      </div>
      {hold ? (
        <p className="rwarn" role="status">
          {hold}
        </p>
      ) : null}
    </>
  );
}

/** What the boxes over and under the user's words need: the messages pointed at, and the way to them. */
export const Pointing = createContext<{
  /** The messages replied to that are read so far, by their seq. */
  quoted: Readonly<Record<number, ReplyTarget>>;
  /** Names one that is not, without putting it in the Thread. */
  read?: (seq: number) => Promise<ReplyTarget | null>;
  /** Reads the stretch of the Thread it is in. */
  load?: (seq: number) => Promise<void>;
  go?: (seq: number) => void;
}>({ quoted: {} });

/** Over words that replied to a message: which, and the way back to it, read first when it is further up. */
export function ReplyBox({ seq }: { seq: number }) {
  const { quoted, read, load, go } = useContext(Pointing);
  const held = quoted[seq];
  const [far, setFar] = useState<ReplyTarget | null>(null);
  const [state, setState] = useState<'loading' | { failed: string } | null>(null);
  const missing = held === undefined;
  useEffect(() => {
    if (!missing || !read) return;
    let active = true;
    read(seq).then(
      (target) => active && setFar(target),
      // The box still leads to it, without its name.
      (error: unknown) => console.warn('could not read the message replied to', error),
    );
    return () => {
      active = false;
    };
  }, [missing, read, seq]);
  const target = held ?? far;
  const open = async () => {
    if (state === 'loading') return;
    if (held || !load) return go?.(seq);
    setState('loading');
    try {
      await load(seq);
      setState(null);
      go?.(seq);
    } catch (error) {
      setState({ failed: loadFailure(error) });
    }
  };
  const words = state === 'loading' ? '正在加载更早的消息…' : state ? state.failed : (target?.words ?? '');
  return (
    <AboutBox
      icon={Reply}
      does={target ? replyLabel(target) : REPLY_UNREAD}
      words={words}
      tone={state === 'loading' ? 'loading' : state ? 'lost' : undefined}
      tip="跳到原消息"
      onGo={go && (() => void open())}
    />
  );
}

/** A message that says LGTM or shelves shows what it says of the whole file itself: a box is for its parts then. */
const boxed = (entry: ThreadEntry) => {
  const dealt = entry.kind === 'user.message' && !!entry.content.review?.length;
  return ({ parts }: PointedComments) => parts > 0 || !dealt;
};

/**
 * Over words that comment on an Artifact, or alone when there were none: which version, and the way to them in it; the
 * pictures of the comments under it. Cancelled, they are among those not sent, on the device that cancelled them, until
 * they are sent or deleted.
 */
export function AnnotationBoxes({ entry }: { entry: ThreadEntry }) {
  const { list, open } = useContext(Artifacts);
  const back = useTakenBack([entry]) !== null;
  return pointedComments(entry)
    .filter(boxed(entry))
    .map(({ artifact: id, count, pictures }) => {
      const artifact = storedArtifact(id, list);
      const go =
        artifact && open && (back || !isCancelled(entry))
          ? () => open(artifact, { files: [artifact] }, back ? {} : { entry: entry.seq })
          : undefined;
      return (
        <Fragment key={id}>
          <AboutBox
            icon={MessageSquareText}
            does={`给 ${id} 提了 ${count} 条意见`}
            words={artifact?.title}
            tip={go && (back ? '在查看器里看没发的意见' : `在查看器里看这 ${count} 条意见`)}
            label={annotatedWords({ artifact: id, count }, artifact?.title)}
            onGo={go}
          />
          <SaidPictures files={pictures} />
        </Fragment>
      );
    });
}

/** The pictures of what the bubble itself says of a file, under it. */
export function SaidWithPictures({ entry }: { entry: ThreadEntry }) {
  const inBubble = boxed(entry);
  return pointedComments(entry)
    .filter((comments) => !inBubble(comments))
    .map(({ artifact, pictures }) => <SaidPictures key={artifact} files={pictures} />);
}

/** A click may finish selecting words or just dismiss an existing selection. */
export function useRowSelection() {
  const selecting = useRef(false);
  return {
    remember: () => {
      selecting.current = !getSelection()?.isCollapsed;
    },
    ignore: (event: MouseEvent<HTMLElement>) =>
      selecting.current ||
      !getSelection()?.isCollapsed ||
      (event.target as Element).closest('a, button, input, summary, .tapbar'),
  };
}
