import type { UseMutationResult } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type CSSProperties, type ReactNode, useRef, useState } from 'react';
import { useUnsavedEdit } from '@/app/use-unsaved-edit.ts';
import { useKeyboardInset } from '@/components/use-keyboard-inset.ts';
import { useLeaveGuard, useReportDirty } from '@/features/prompts/use-leave-guard.ts';
import { ApiError } from '@/lib/api/client.ts';
import { addedLines } from '@/lib/autopilot.ts';
import { autopilotSaveFailure } from '@/lib/coordinator-error.ts';

interface TextWindowProps {
  title: string;
  /** The name of the field. */
  label: string;
  placeholder?: string;
  /** What holds now, as the page last read it. */
  held: string;
  save: UseMutationResult<unknown, Error, { text: string; was: string }>;
  /** The error when it is no longer what the user saw. */
  conflict: string;
  /** Who wrote what holds now. */
  by: string;
  /** Saving it as it is says something too. */
  resave?: boolean;
  /** What the foot says of the text as it stands. */
  note: (text: string) => ReactNode;
  /** More buttons of the foot. */
  actions?: (text: string, write: (text: string) => void) => ReactNode;
  /** Beside the title. */
  aside?: ReactNode;
  /** Under the field. */
  below?: ReactNode;
  /** Another text to read in the place of the field, which keeps what was written. */
  instead?: { label: string; text: string; note: string; back: ReactNode } | null;
  onClose: () => void;
}

/**
 * A text of the user's for the deputy, to be written as they like. On a phone it fills the screen. Closed with something
 * not saved, it asks first. Changed elsewhere meanwhile, the save is refused, what the user wrote stays and the window
 * says what was added; saved once more, what stands in it is what holds.
 */
export function TextWindow({
  title,
  label,
  placeholder,
  held,
  save,
  conflict,
  by,
  resave = false,
  note,
  actions,
  aside,
  below,
  instead,
  onClose,
}: TextWindowProps) {
  // Within the page, whose colours it takes.
  const [root] = useState(() => document.querySelector<HTMLElement>('.crd.stg.au'));
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(held);
  /** What the page held as the user began, or has been shown since: what is saved goes over it. */
  const [was, setWas] = useState(held);
  const [leaving, setLeaving] = useState(false);
  /** Saved over something the user has not seen: what it was then. */
  const [refused, setRefused] = useState<string | null>(null);
  const inset = useKeyboardInset();
  const dirty = text !== was;
  const guard = useLeaveGuard();
  useReportDirty(dirty, (now) => guard.report('text', now));
  useUnsavedEdit('edit', dirty);
  const asked = leaving || guard.blocker.state === 'blocked';

  // Read again after the refusal: from now on a save goes over this one.
  if (refused !== null && held !== was) setWas(held);
  const elsewhere = refused !== null && held !== refused ? { was: refused, now: held } : null;
  const changedElsewhere = (error: Error) => error instanceof ApiError && error.code === conflict;

  const write = (next: string) => {
    setText(next);
    setLeaving(false);
  };
  const leave = () => {
    if (save.isPending) return;
    if (dirty) setLeaving(true);
    else onClose();
  };
  const stay = () => {
    setLeaving(false);
    guard.blocker.reset?.();
    field.current?.focus();
  };
  const drop = () => {
    if (guard.blocker.state === 'blocked') guard.blocker.proceed();
    else onClose();
  };
  const send = () =>
    save.mutate(
      { text, was },
      {
        onSuccess: onClose,
        onError: (error) => {
          if (changedElsewhere(error)) setRefused(was);
        },
      },
    );
  return (
    <Dialog.Root open onOpenChange={leave}>
      <Dialog.Portal container={root}>
        <Dialog.Overlay className="nt-shade" />
        <Dialog.Content
          className="au-window"
          aria-describedby={undefined}
          data-typing={inset > 0 || undefined}
          style={{ '--keyboard': `${inset}px` } as CSSProperties}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (!field.current) return (event.currentTarget as HTMLElement).focus({ preventScroll: true });
            field.current.focus({ preventScroll: true });
            field.current.setSelectionRange(0, 0);
          }}
        >
          <header>
            <Dialog.Title>{title}</Dialog.Title>
            {aside}
            <button type="button" className="nt-i" aria-label="关闭" onClick={leave}>
              <X size={16} aria-hidden />
            </button>
          </header>
          {elsewhere ? <Elsewhere {...elsewhere} by={by} /> : null}
          {instead ? (
            <textarea
              key="instead"
              className="read"
              aria-label={instead.label}
              readOnly
              spellCheck={false}
              value={instead.text}
            />
          ) : (
            <textarea
              key="own"
              ref={field}
              aria-label={label}
              spellCheck={false}
              placeholder={placeholder}
              value={text}
              onChange={(event) => write(event.target.value)}
            />
          )}
          {below}
          {asked ? (
            <footer>
              <span className="warn" role="alert">
                有改动还没保存
              </span>
              <button type="button" className="nt-b quiet" onClick={drop}>
                不要了
              </button>
              <button type="button" className="nt-b go" onClick={stay}>
                继续写
              </button>
            </footer>
          ) : instead ? (
            <footer>
              <span>{instead.note}</span>
              {instead.back}
            </footer>
          ) : (
            <footer>
              {save.error && !changedElsewhere(save.error) ? (
                <span className="red" role="alert">
                  {autopilotSaveFailure(save.error)}
                </span>
              ) : (
                <span>{note(text)}</span>
              )}
              {actions?.(text, write)}
              <button type="button" className="nt-b quiet" onClick={leave}>
                取消
              </button>
              <button type="button" className="nt-b go" disabled={(!dirty && !resave) || save.isPending} onClick={send}>
                保存
              </button>
            </footer>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What stands in it now and not in the window. */
function Elsewhere({ was, now, by }: { was: string; now: string; by: string }) {
  const added = addedLines(was, now);
  return (
    <div className="au-elsewhere" role="alert">
      <p>
        {by}刚才{added ? '加了一段' : '删了几行'}，没有替你合并。再点保存，就以你写的为准。
      </p>
      {added ? <pre>{added}</pre> : null}
    </div>
  );
}
