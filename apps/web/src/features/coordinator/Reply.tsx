import { Copy, MessageSquareText, PanelRight, Reply, X } from 'lucide-react';
import {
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
import { annotatedWords, pointedComments } from '../../lib/coordinator-annotations.ts';
import { storedArtifact } from '../../lib/coordinator-artifacts.ts';
import type { DraftStore } from '../../lib/coordinator-draft.ts';
import { loadFailure } from '../../lib/coordinator-error.ts';
import { REPLY_UNREAD, replyLabel, type ReplyTarget, replyTarget } from '../../lib/coordinator-refs.ts';
import { isCancelled, type ThreadEntry } from '../../lib/coordinator-thread.ts';
import { copyText } from '../../lib/copy-text.ts';
import { useTakenBack } from './Artifacts.tsx';
import { HoverTip } from './HoverTip.tsx';
import { SaidPictures } from './MessageFiles.tsx';
import { Artifacts } from './parts.tsx';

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

/** The ↩ of a message: over its end on the desktop, where the mouse is; blue and staying on the one replied to. */
export function ReplyButton({ entry }: { entry: ThreadEntry }) {
  const replying = useContext(Replying);
  const on = useSyncExternalStore(
    replying?.drafts.subscribe ?? never,
    () => replying?.drafts.get(replying.draftKey).reply?.seq === entry.seq,
  );
  const target = replying && !replying.phone ? replyTarget(entry) : null;
  if (!replying || !target) return null;
  return (
    <button
      type="button"
      className={`rp${on ? ' on' : ''}`}
      aria-label={target.who ? `回复 ${target.who} 的这条消息` : '回复 Coordinator 的这条回复'}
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
  other,
  children,
}: {
  entry: ThreadEntry;
  className: string;
  other?: OtherAction;
  children: ReactNode;
}) {
  const replying = useContext(Replying);
  const tapped = useSyncExternalStore(replying?.taps.subscribe ?? never, () => replying?.taps.get() === entry.seq);
  const selecting = useRef(false);
  const target = replying?.phone ? replyTarget(entry) : null;
  if (!replying || !target) return <div className={className}>{children}</div>;
  const { pick, taps } = replying;
  const tap = (event: MouseEvent<HTMLElement>) => {
    if (selecting.current || !getSelection()!.isCollapsed) return;
    if ((event.target as Element).closest('a, button, input, summary, .tapbar')) return;
    taps.set(tapped ? null : entry.seq);
  };
  return (
    <div
      className={`${className}${tapped ? ' sel' : ''}`}
      data-tap={entry.seq}
      onPointerDown={() => {
        // By the time of the click the browser has let go of the selection.
        selecting.current = !getSelection()!.isCollapsed;
      }}
      onClick={tap}
    >
      {children}
      {tapped ? (
        <div className="tapbar" role="group" aria-label={target.who ? `${target.who} 的这条消息` : '这条回复'}>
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

/** What the boxes under the user's words need: the messages pointed at, and the way to them. */
export const Pointing = createContext<{
  /** The messages replied to that are read so far, by their seq. */
  quoted: Readonly<Record<number, ReplyTarget>>;
  /** Names one that is not, without putting it in the Thread. */
  read?: (seq: number) => Promise<ReplyTarget | null>;
  /** Reads the stretch of the Thread it is in. */
  load?: (seq: number) => Promise<void>;
  go?: (seq: number) => void;
}>({ quoted: {} });

/** Under words that replied to a message: which, and the way back to it, read first when it is further up. */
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
    <button
      type="button"
      className={`refbox${state === 'loading' ? ' loading' : state ? ' lost' : ''}`}
      data-tip="跳到原消息"
      disabled={!go}
      onClick={() => void open()}
    >
      <Reply size={13} aria-hidden />
      <span className="rb-who">{target ? `${replyLabel(target)}：` : words ? `${REPLY_UNREAD}：` : REPLY_UNREAD}</span>
      {words ? (
        <span className="rb-ex" aria-live="polite">
          {words}
        </span>
      ) : null}
    </button>
  );
}

/**
 * Under words that comment on an Artifact, or alone when there were none: which version, and the way to them in it.
 * A message that says LGTM or shelves shows what it says of the whole file itself: the box is for its parts then.
 * Cancelled, they are among those not sent, on the device that cancelled them, until they are sent or deleted.
 */
export function AnnotationBoxes({ entry }: { entry: ThreadEntry }) {
  const { list, open } = useContext(Artifacts);
  const back = useTakenBack([entry]) !== null;
  const dealt = entry.kind === 'user.message' && !!entry.content.review?.length;
  return pointedComments(entry).map(({ artifact: id, count, parts, pictures }) => {
    const shown = <SaidPictures key={id} files={pictures} />;
    if (parts === 0 && dealt) return shown;
    const artifact = storedArtifact(id, list);
    const go =
      artifact && open && (back || !isCancelled(entry))
        ? () => open(artifact, { files: [artifact] }, back ? {} : { entry: entry.seq })
        : undefined;
    return (
      <Fragment key={id}>
        <button
          type="button"
          className="refbox"
          data-tip={go && (back ? '在查看器里看没发的意见' : `在查看器里看这 ${count} 条意见`)}
          aria-label={annotatedWords({ artifact: id, count }, artifact?.title)}
          disabled={!go}
          onClick={go}
        >
          <MessageSquareText size={13} aria-hidden />
          <span className="rb-ex">
            给 <span className="rb-id">{id}</span> {artifact?.title} 提了 {count} 条意见
          </span>
        </button>
        {shown}
      </Fragment>
    );
  });
}
