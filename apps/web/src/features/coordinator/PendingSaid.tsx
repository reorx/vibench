import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CoordinatorAttachment } from '../../lib/api/types.ts';
import { operations } from '../../lib/page-operations.ts';
import { type DraftStore, workerDraftKey } from '../../lib/coordinator-draft.ts';
import {
  first,
  type Outbox,
  outboxNote,
  type Outgoing,
  putBackHold,
  type SendingWords,
  sendingWords,
} from '../../lib/coordinator-outbox.ts';
import type { DraftAttachment } from '../attachments/use-attachment-draft.ts';
import { FileLinks, OpenFiles, Pictures } from './MessageFiles.tsx';
import { OwnFoot, ReplyBox } from './Reply.tsx';
import { SentMessage } from './SentMessage.tsx';

// The user's words on their way (kb/plans/2026-12-22-instant-send/index.md): at the end of the conversation from the
// moment they are pressed, drawn as they will be there, with how they stand under the bubble. What is said and when
// is lib/coordinator-outbox.ts's; here it is drawn, and drawn again when it changes with time alone.

/** The messages on their way of one Coordinator, and the drafts they can go back to. Absent: none are drawn. */
export const Sending = createContext<{
  outbox: Outbox;
  drafts: DraftStore;
  /** The key of the Router's: the Coordinator's id. */
  id: string;
  ended: boolean;
} | null>(null);

const NONE: readonly Outgoing[] = [];
const never = () => () => {};

/** The messages on their way in the conversation with the Router, or in a Worker's session. */
export function useOutgoing(worker?: string): { sendKey: string; rows: readonly Outgoing[]; outbox?: Outbox } {
  const { outbox, id } = useContext(Sending) ?? {};
  const sendKey = id === undefined ? '' : worker === undefined ? id : workerDraftKey(id, worker);
  const rows = useSyncExternalStore(outbox?.subscribe ?? never, () => outbox?.rows(sendKey) ?? NONE);
  return { sendKey, rows, outbox };
}

/** This page's own pictures of a message it sent, under the host's until those are read. */
export function useOwnPictures(sendId: string | undefined): ((name: string) => string | undefined) | undefined {
  useMessageShown(sendId);
  const outbox = useContext(Sending)?.outbox;
  return useMemo(
    () => (sendId === undefined || !outbox ? undefined : (name: string) => outbox.picture(sendId, name)),
    [outbox, sendId],
  );
}

/** Whichever the user sees first, the optimistic bubble or its confirmed replacement. */
function useMessageShown(sendId: string | undefined) {
  useEffect(() => {
    if (sendId) operations.drawn('message', sendId);
  }, [sendId]);
}

/** Draws again once `at` has come; nothing else says so. */
function useAgainAt(at: number | undefined) {
  const [, again] = useReducer((times: number) => times + 1, 0);
  useEffect(() => {
    if (at === undefined) return;
    const timer = setTimeout(again, Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  });
}

const fileOf = ({ key, name, mime, size, upload }: DraftAttachment): CoordinatorAttachment => ({
  fileId: upload?.id ?? key,
  name,
  mime,
  size,
  width: upload?.width ?? null,
  height: upload?.height ?? null,
  delivered: true,
});

interface Drawing {
  /** The input words are put back in. */
  field: RefObject<HTMLTextAreaElement | null>;
  /** Whether the user has the Worker taken over, as the page has it now. */
  takenOver?: boolean;
  /** In the Thread: the line under the bubble as it is once they are there. In a Worker's session what is said alone. */
  foot?: boolean;
  /** In the Thread: what is said over the bubble. */
  over?: (text: string) => ReactNode;
  renderText?: (text: string) => ReactNode;
}

/** The messages of `rows`, in the order pressed. `head`: which of the list goes first, when `rows` is not all of it. */
export function PendingSaid({
  rows,
  head = first(rows),
  sendKey,
  ...drawing
}: { rows: readonly Outgoing[]; head?: Outgoing; sendKey: string } & Drawing) {
  const sending = useContext(Sending);
  if (!sending) return null;
  return rows.map((row) => (
    <PendingWords key={row.sendId} row={row} head={row === head} sendKey={sendKey} sending={sending} {...drawing} />
  ));
}

/** How one on its way stands, and the way back into the input. */
export function usePending(
  row: Outgoing,
  { head, sendKey, sending, field }: PendingOne & Pick<Drawing, 'field'>,
): { words: SendingWords; held?: string; retry: (takenOver?: boolean) => void; putBack: () => void } {
  const { outbox, drafts, ended } = sending;
  const { sendId } = row;
  useMessageShown(sendId);
  const downSince = useSyncExternalStore(outbox.subscribe, outbox.downSince);
  const words = sendingWords(row, { head, downSince, ended, now: Date.now() });
  useAgainAt(words.changesAt);
  const [held, setHeld] = useState<string>();
  const putBack = () => {
    const hold = putBackHold(row, drafts.get(sendKey));
    if (hold) return setHeld(hold);
    const content = outbox.takeBack(sendKey, sendId);
    // On its way since it was drawn: it stays.
    if (!content) return;
    drafts.putBack(sendKey, content);
    field.current?.focus({ preventScroll: true });
  };
  return { words, held, retry: (takenOver) => outbox.retry(sendKey, sendId, takenOver), putBack };
}

interface PendingOne {
  head: boolean;
  sendKey: string;
  sending: NonNullable<React.ContextType<typeof Sending>>;
}

function PendingWords({
  row,
  head,
  sendKey,
  sending,
  field,
  takenOver,
  foot,
  over,
  renderText,
}: {
  row: Outgoing;
} & PendingOne &
  Drawing) {
  const { sendId, attachments } = row;
  const { outbox } = sending;
  const { words, held, retry, putBack } = usePending(row, { head, sendKey, sending, field });
  const files = useMemo(() => attachments.map(fileOf), [attachments]);
  const picture = useMemo(() => (name: string) => outbox.picture(sendId, name), [outbox, sendId]);
  const at = new Date(row.at).toISOString();
  // Not the host's yet: nothing of it can be opened there.
  const said = (
    <FileLinks.Provider value={undefined}>
      <OpenFiles.Provider value={null}>
        <Pictures.Provider value={picture}>
          <SentMessage text={row.text} at={at} files={files} renderText={renderText} unsent />
        </Pictures.Provider>
      </OpenFiles.Provider>
    </FileLinks.Provider>
  );
  const stands = words.text ? (
    <>
      <span className="w" role={words.failed ? 'alert' : 'status'}>
        {words.busy ? <Dots /> : null}
        {words.text}
      </span>
      {words.retry ? (
        <button type="button" onClick={() => retry(takenOver)}>
          重试
        </button>
      ) : null}
      {words.back ? (
        <button type="button" onClick={putBack}>
          放回输入框
        </button>
      ) : null}
    </>
  ) : null;
  return (
    <div
      className="ub-wrap ub-out"
      data-send={sendId}
      data-state={row.state === 'failed' || row.state === 'received' ? row.state : 'sending'}
    >
      {/* The boxes and the line are there before the words are, and after: the bubble stays where it is. */}
      {foot ? (
        <div className="ub-main">
          <div className="ub-top">
            {row.reply ? <ReplyBox seq={row.reply.seq} /> : null}
            {over?.(row.text)}
            {said}
          </div>
          <OwnFoot>
            {stands}
            {held ? (
              <span className="w" role="alert">
                {held}
              </span>
            ) : null}
          </OwnFoot>
        </div>
      ) : (
        <>
          {said}
          <div className="ub-say" aria-hidden={stands ? undefined : true}>
            {stands}
          </div>
          {held ? (
            <div className="ub-say" role="alert">
              {held}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

function Dots() {
  return (
    <span className="dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

const bubbleIn = (column: HTMLElement | null, sendId: string) =>
  column?.querySelector<HTMLElement>(`[data-send="${sendId}"]`);

/**
 * Over the input while the message meant is not in sight, or not drawn at all (the Thread's end is not loaded):
 * how many are on their way or that one did not go, and the way there.
 */
export function PendingNote({
  rows,
  drawn,
  scroll,
  onShow,
}: {
  rows: readonly Outgoing[];
  drawn: boolean;
  scroll: RefObject<HTMLElement | null>;
  onShow: (sendId: string) => void;
}) {
  const note = outboxNote(rows, Date.now());
  useAgainAt(note?.changesAt);
  const sendId = note?.sendId;
  // Kept while the next one is looked for: the line stays as one after another goes.
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (sendId === undefined) return setAway(false);
    const bubble = bubbleIn(scroll.current, sendId);
    if (!bubble) return setAway(true);
    const observer = new IntersectionObserver((seen) => setAway(!seen.at(-1)!.isIntersecting), {
      root: scroll.current,
    });
    observer.observe(bubble);
    return () => observer.disconnect();
  }, [sendId, drawn, scroll]);
  if (!away || sendId === undefined || !note?.text) return null;
  return (
    <div className="out-away" data-failed={note.failed || undefined}>
      <span className="w" role={note.failed ? 'alert' : 'status'}>
        {note.failed ? null : <Dots />}
        {note.text}
      </span>
      <button type="button" onClick={() => onShow(sendId)}>
        查看
      </button>
    </div>
  );
}

/**
 * Has a message in view in a column that is at its end, where one that failed can have more after it than fit.
 * Answers whether that took the column away from the end.
 */
export function showPending(column: HTMLElement | null, sendId: string): boolean {
  const bubble = bubbleIn(column, sendId);
  if (!column || !bubble) return false;
  const over = bubble.getBoundingClientRect().top - column.getBoundingClientRect().top - 24;
  bubble.tabIndex = -1;
  bubble.focus({ preventScroll: true });
  if (over >= 0) return false;
  column.scrollTop += over;
  return true;
}
