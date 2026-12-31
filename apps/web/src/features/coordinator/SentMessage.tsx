import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { createContext, type ReactNode, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useClosedByJump } from '@/features/cmd-bar/page-shell.ts';
import type { CoordinatorAttachment } from '@/lib/api/types.ts';
import { attachmentPathParts, type FileRef, wordParts } from '@/lib/attachment-paths.ts';
import { descriptionParts } from '@/lib/attachments.ts';
import { foldMessage, messageHead } from '@/lib/coordinator-message.ts';
import { COPY_FAILED, copyText } from '@/lib/copy-text.ts';
import { formatFull } from '@/lib/format.ts';
import { isBlank } from '@/lib/forms.ts';
import { AttachmentLink, FileLinks, MessageFiles, type MessageFileLinks, OpenFiles } from './MessageFiles.tsx';
import { Ic } from './parts.tsx';
import type { MobileWork } from './use-mobile-work.ts';

interface Message {
  text: string;
  at: string;
  files?: readonly CoordinatorAttachment[];
  worker?: boolean;
  /** On its way: the host does not have its files yet. */
  unsent?: boolean;
}

interface FullMessage extends Message {
  count: string;
  opener: HTMLElement;
}

const Messages = createContext<{
  show: (message: FullMessage) => void;
  load?: (seq: number) => void;
} | null>(null);

// Keep the dialog even if a queued message moves into a batch or the Worker's session.
export function SentMessages({
  children,
  mobile,
  links,
  load,
}: {
  children: ReactNode;
  mobile?: MobileWork;
  links?: MessageFileLinks;
  load?: (seq: number) => void;
}) {
  const [message, setMessage] = useState<FullMessage | null>(null);
  // Only a dialog opened on the phone has its own history entry. Keep it across width changes.
  const back = useRef<(() => void) | null>(null);
  const open = mobile?.layers.includes('message');
  useEffect(() => {
    if (open) back.current = mobile!.close;
    if (open === false && back.current) {
      back.current = null;
      setMessage(null);
    }
  }, [open]);
  const close = () => {
    back.current?.();
    back.current = null;
    setMessage(null);
  };
  useClosedByJump(close, message !== null);
  const show = (value: FullMessage) => {
    setMessage(value);
    mobile?.open('message');
  };
  return (
    <Messages value={{ show, load }}>
      {children}
      {message && (
        <FileLinks value={message.unsent ? undefined : links}>
          {message.unsent ? (
            <OpenFiles value={null}>
              <MessageDialog message={message} close={close} />
            </OpenFiles>
          ) : (
            <MessageDialog message={message} close={close} />
          )}
        </FileLinks>
      )}
      {mobile?.layer === 'message' && !message && (
        <button className="mob-sheet" type="button" onClick={mobile.close}>
          消息已关闭，返回会话
        </button>
      )}
    </Messages>
  );
}

function MessageDialog({ message, close }: { message: FullMessage; close: () => void }) {
  const [label, setLabel] = useState('复制全文');
  const copy = async () => {
    try {
      await copyText(message.text);
      setLabel('已复制');
    } catch {
      setLabel(COPY_FAILED);
    }
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content
          tabIndex={-1}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            message.opener.focus({ preventScroll: true });
          }}
          className="fixed inset-0 z-50 m-auto flex max-h-full flex-col overflow-hidden bg-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-neutral-900 shadow-xl outline-none md:h-fit md:max-h-[calc(100dvh-56px)] md:w-[min(760px,100%-48px)] md:rounded-2xl md:py-0 dark:bg-neutral-800 dark:text-neutral-100"
        >
          <header className="flex shrink-0 items-center gap-2 border-b border-panel-edge p-3 pl-4 md:pl-6">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate text-[15px] font-semibold">
                {message.worker ? 'Worker 收到的消息' : '你发的消息'}
              </Dialog.Title>
              <Dialog.Description className="text-xs text-muted-foreground">
                {formatFull(message.at).slice(0, 16)} · {message.count}
              </Dialog.Description>
            </div>
            <button
              type="button"
              className="rounded-lg bg-secondary px-3 py-2 text-[13px] font-medium hover:bg-muted"
              onClick={copy}
              aria-live="polite"
            >
              {label}
            </button>
            <Dialog.Close aria-label="关闭" className="grid size-9 place-items-center rounded-lg hover:bg-secondary">
              <X size={18} />
            </Dialog.Close>
          </header>
          <div
            tabIndex={0}
            className="min-h-0 overflow-y-auto overscroll-contain p-4 text-[15px] leading-relaxed md:p-6"
          >
            <div data-message-text className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              <MessageWords text={message.text} files={message.files} full />
            </div>
            {message.files?.length ? <MessageFiles files={message.files} /> : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Paged entries over 64 KiB only have the beginning. Never offer to copy that as the full text.
function Preview({ seq, head }: { seq: number; head: ReactNode }) {
  const bubble = useRef<HTMLDivElement>(null);
  const messages = useContext(Messages);
  const read = useEffectEvent(() => messages?.load?.(seq));
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      read();
    });
    observer.observe(bubble.current!);
    return () => observer.disconnect();
  }, [seq]);
  return (
    <div className="ub" ref={bubble}>
      <div className="ub-head">{head}</div>
      <button type="button" className="lnk" onClick={() => messages?.load?.(seq)}>
        只读了开头，读取全文
      </button>
    </div>
  );
}

export function SentMessage({
  text,
  at,
  files,
  worker,
  unsent,
  preview,
  renderText,
}: Message & {
  preview?: number;
  renderText?: (text: string) => ReactNode;
}) {
  const messages = useContext(Messages);
  const names = useMemo(() => files?.map((file) => file.name) ?? [], [files]);
  const folded = useMemo(
    () => (preview ? null : foldMessage(text, worker ? 'worker' : names)),
    [text, worker, names, preview],
  );
  const words = (value: string) =>
    worker ? <WorkerWords text={value} /> : <MessageWords text={value} files={files} renderText={renderText} />;
  const count = folded ? folded.chars.toLocaleString('zh-CN') + ' 字' : '';
  const bubble = preview ? (
        <Preview seq={preview} head={words(messageHead(text, names))} />
      ) : files?.length && isBlank(text) ? null : folded ? (
        <div className="ub ub-fold">
          {folded.head && <div className="ub-head">{words(folded.head)}</div>}
          <div className="ub-middle">
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={(event) => messages?.show({ text, at, worker, unsent, files, count, opener: event.currentTarget })}
            >
              <Ic name="page" />
              查看全文<span>{count}</span>
            </button>
          </div>
          {folded.tail && (
            <div className="ub-tail">
              {folded.midLine && '…'}
              {words(folded.tail)}
            </div>
          )}
          {folded.files.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1">{folded.files.map(fileName)}</div>}
        </div>
      ) : (
        <div className="ub">{words(text)}</div>
      );
  return (
    <>
      {bubble}
      {files?.length ? <MessageFiles files={files} /> : null}
    </>
  );
}

const fileName = (reference: FileRef, key: number) => <AttachmentLink key={key} reference={reference} />;

/** In the full dialog the links retain the original spelling, including path and delimiters. */
export function MessageWords({
  text,
  files = [],
  full,
  renderText,
}: Pick<Message, 'text' | 'files'> & { full?: boolean; renderText?: (text: string) => ReactNode }) {
  const names = files.map((file) => file.name);
  return descriptionParts(text, names).map((part, index) =>
    part.kind === 'attachment' ? (
      <AttachmentLink key={index} files={files} index={names.indexOf(part.name)} full={full} />
    ) : (
      <span key={index}>
        {wordParts(part.text).map((word, at) =>
          word.kind === 'file' ? (
            <AttachmentLink key={at} reference={word} full={full} />
          ) : (
            <span key={at}>{renderText ? renderText(word.text) : word.text}</span>
          ),
        )}
      </span>
    ),
  );
}

/** Worker inputs have device paths in place of placeholders and a list of unreferenced files (KI-162). */
function WorkerWords({ text }: { text: string }) {
  const { parts, listed } = attachmentPathParts(text);
  return (
    <>
      {parts.map((part, index) => (part.kind === 'text' ? part.text : fileName(part, index)))}
      {listed.length > 0 ? (
        <span className="block" style={parts.length > 0 ? { marginTop: 6 } : undefined}>
          {listed.map((ref, index) => [index > 0 ? ' ' : null, fileName(ref, index)])}
        </span>
      ) : null}
    </>
  );
}
