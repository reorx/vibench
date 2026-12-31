import { type KeyboardEvent, type ReactNode, type RefObject, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import type { CoordinatorQuestion } from '../../lib/api/types.ts';
import { type DraftStore, hasContent, sendButton, sendHold } from '../../lib/coordinator-draft.ts';
import { commandFailure } from '../../lib/coordinator-error.ts';
import {
  asksFirst,
  interruptTitle,
  reactivateQuestion,
  talkCancelsNote,
  talkLabel,
  talkPlaceholder,
} from '../../lib/coordinator-talk.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { HoverTip } from './HoverTip.tsx';
import { useComposerFiles, useComposition } from './composer-files.tsx';
import { submits } from './parts.tsx';
import { useOutgoing } from './PendingSaid.tsx';
import { draftFiles, useDraft } from './use-draft-store.ts';

// Talking with a Worker in its session (kb/plans/coordinator/web.md P5, P7): at the foot of the Workers
// column while a Worker's session is open. What the user writes goes to that Worker only, exactly as
// written; the Router does not see it. Files come as in the Router's input (composer-files.tsx) and go
// with the words once every one is uploaded; the words may then be blank. Words to an archived Worker
// reactivate it, once the user confirms on a line above the input; cancelling leaves the words and files in
// the draft. Sent, they stand at the end of the session, with why when they did not go (PendingSaid.tsx).
// The interrupt sits at the right end of the line under the input.

export interface WorkerComposerProps {
  phone?: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
  /** Over the input: words on their way out of sight. */
  note?: ReactNode;
  worker: WorkerView;
  /**
   * Where the draft of words to this Worker is held, by whoever renders the page (lib/coordinator-draft.ts),
   * and its key there. Read here (useDraft): a key typed redraws the input, not the page.
   */
  drafts: DraftStore;
  draftKey: string;
  onDraft: (text: string) => void;
  /** An input method began picking characters in the input (DraftStore.compose); call what it returns when done. */
  onCompose: () => () => void;
  /** Files can go with the words; without it the input takes words only. */
  attachments?: boolean;
  /** Sends the draft, reactivating an archived Worker. */
  onSend: (reactivate: boolean) => void;
  /** Interrupts its turn; rejects with why not. Without it there is no button. */
  onInterrupt?: () => Promise<unknown>;
  /** All the Questions: those asked for this Worker and open are cancelled by talking to it. */
  questions: readonly CoordinatorQuestion[];
}

export function WorkerComposer({
  phone,
  field,
  note,
  worker,
  drafts,
  draftKey,
  onDraft,
  onCompose,
  attachments,
  onSend,
  onInterrupt,
  questions,
}: WorkerComposerProps) {
  const draft = useDraft(drafts, draftKey, field);
  const { outbox } = useOutgoing(worker.name);
  const files = useComposerFiles(
    field,
    draft,
    onDraft,
    attachments ? draftFiles(drafts, draftKey, draft, outbox) : undefined,
    { draftKey, row: phone },
  );
  const composition = useComposition(onCompose);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [interrupting, setInterrupting] = useState(false);
  const archived = worker.status === 'archived';
  const confirms = asksFirst(worker);
  const cancels = archived || !worker.takeover ? null : talkCancelsNote(worker.name, questions);
  // Nothing to send, a file not uploaded, or a pasted text not put in yet.
  const held = !hasContent(draft) || sendHold(draft) !== undefined || files.asking;
  const send = (reactivate: boolean) => {
    setConfirming(false);
    setFailure(null);
    files.sent();
    onSend(reactivate);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (phone || !submits(event)) return;
    if (held) return;
    if (confirms) setConfirming(true);
    else send(false);
  };
  const interrupt = () => {
    if (!onInterrupt) return;
    setInterrupting(true);
    setFailure(null);
    onInterrupt().then(
      () => setInterrupting(false),
      (error: unknown) => {
        setInterrupting(false);
        setFailure(commandFailure('interrupt', error));
      },
    );
  };
  const canInterrupt = onInterrupt !== undefined && worker.interruptible;
  const picker = phone ? null : files.picker();
  // With files, a button says how they go (KI-162); to an archived Worker it asks first, as Enter does.
  const button = phone ? undefined : sendButton(draft);
  return (
    <div className="dock wk-dock">
      <div className="dock-in">
        {note}
        {confirming ? (
          <div className="halt plain wk-confirm" role="group" aria-label="重新启用">
            <span className="halt-t">{reactivateQuestion(worker.name)}</span>
            {/* A file added meanwhile holds the words back until it is uploaded. */}
            <button type="button" className="halt-b" disabled={held} onClick={() => send(true)}>
              重新启用它并发送
            </button>
            <button type="button" className="halt-b" onClick={() => setConfirming(false)}>
              取消
            </button>
          </div>
        ) : null}
        <div className="composer" data-dragging={files.dragging || undefined}>
          {phone && files.strip}
          {phone && files.iconPicker}
          <textarea
            ref={field}
            aria-label={talkLabel(worker.name)}
            placeholder={talkPlaceholder(worker)}
            rows={1}
            onChange={(event) => {
              onDraft(event.target.value);
              files.remember();
            }}
            onSelect={files.remember}
            onBlur={files.remember}
            onKeyDown={onKeyDown}
            {...composition}
            {...files.fieldProps}
          />
          {phone && (
            <button
              type="button"
              className="mob-send"
              aria-label={'发送给 ' + worker.name}
              disabled={held || confirming}
              onClick={() => (confirms ? setConfirming(true) : send(false))}
            >
              <ArrowUp size={21} />
            </button>
          )}
          {!phone && files.strip}
        </div>
        {files.ask}
        {failure ? (
          <p className="cmd-err" role="alert">
            {failure}
          </p>
        ) : null}
        {cancels || canInterrupt || picker ? (
          <div className="under wk-under">
            {cancels ? <span className="wk-note">{cancels}</span> : null}
            <span className="ml-auto flex items-center gap-2.5">
              {picker}
              {button ? (
                <button
                  type="button"
                  className="send-b"
                  aria-label={'发送给 ' + worker.name}
                  disabled={held || confirming}
                  onClick={() => (confirms ? setConfirming(true) : send(false))}
                >
                  发送
                </button>
              ) : null}
              {canInterrupt ? (
                <HoverTip tip={interruptTitle(worker)}>
                  <button type="button" className="wk-int" disabled={interrupting} onClick={interrupt}>
                    打断
                  </button>
                </HoverTip>
              ) : null}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
