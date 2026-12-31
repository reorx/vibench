import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type ReactNode, useCallback, useRef } from 'react';
import { useKeyboardInset } from '@/components/use-keyboard-inset.ts';
import { useClosedByJump } from '@/features/cmd-bar/page-shell.ts';
import { inlineTokens } from '@/lib/coordinator-thread.ts';
import { drawerEscape } from '@/lib/deck-issues.ts';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-1 text-[13px] font-medium text-neutral-500 dark:text-neutral-400">{label}</h4>
      {children}
    </section>
  );
}

/** A title or a question: one line, with only its bold and code drawn. */
export function Words({ text }: { text: string }) {
  return inlineTokens(text, []).map((token, i) =>
    token.kind === 'bold' ? (
      <strong key={i}>{token.text}</strong>
    ) : token.kind === 'code' ? (
      <code key={i} className="rounded bg-neutral-200/60 px-1 text-[0.88em] dark:bg-neutral-600">
        {token.text}
      </code>
    ) : (
      token.raw
    ),
  );
}

/**
 * For a dialog whose contents lead to a place on the page: `leaveFor` closes it and goes there once it has let
 * go of the focus, which it otherwise hands back to what opened it (`restoreFocus`).
 */
export function useLeaving(leave: () => void, opener: HTMLElement | null) {
  const next = useRef<(() => void) | null>(null);
  return {
    leaveFor: (go: () => void) => {
      next.current = go;
      leave();
    },
    restoreFocus: () => (next.current ? next.current() : opener?.focus({ preventScroll: true })),
  };
}

/** How far a detail was read: a file opened from it takes its place, and gives it back (viewer-place.tsx). */
export interface Reading {
  top: number;
  /** It was there before. */
  back?: boolean;
}

/** For what scrolls in it, which is on the page only once the dialog is. */
export const useReading = (reading: Reading) =>
  useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      element.scrollTop = reading.top;
      return () => {
        reading.top = element.scrollTop;
        reading.back = true;
      };
    },
    [reading],
  );

export function DetailDialog({
  title,
  close,
  opener,
  status,
  children,
  foot,
  back,
  issue,
  wide,
  className,
  still,
  restoreFocus,
  onEscape,
}: {
  title: string;
  close: () => void;
  opener: HTMLElement | null;
  status: ReactNode;
  children: ReactNode;
  /** Stays under what scrolls, and over the phone's keyboard. */
  foot?: ReactNode;
  back?: ReactNode;
  issue?: boolean;
  /** Several things in one detail: a little more room. */
  wide?: boolean;
  /** Its own size, in place of the one the details share. */
  className?: string;
  /** It takes the place of another detail: on the phone it does not come up from the bottom again. */
  still?: boolean;
  restoreFocus?: () => void;
  onEscape?: (event: KeyboardEvent) => void;
}) {
  const inset = useKeyboardInset();
  // An Issue's is in the address, which the jump changes.
  useClosedByJump(close, !issue);
  return (
    <Dialog.Root open onOpenChange={(value) => !value && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (restoreFocus) restoreFocus();
            else opener?.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={(event) => {
            if (!drawerEscape(event)) event.preventDefault();
            else onEscape?.(event);
          }}
          style={issue || foot ? ({ '--keyboard': inset + 'px' } as React.CSSProperties) : undefined}
          className={`fixed inset-x-0 bottom-0 z-50 mx-auto flex w-full flex-col overflow-hidden rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] text-neutral-900 shadow-xl outline-none md:inset-y-0 md:my-auto md:rounded-2xl md:pb-0 dark:bg-neutral-800 dark:text-neutral-100 ${still ? '' : 'max-md:motion-safe:animate-in max-md:motion-safe:slide-in-from-bottom'} ${issue ? 'crd issue-dialog' : className ? className : `max-h-[88dvh] md:h-fit ${wide ? 'max-w-[600px]' : 'max-w-[540px]'} ${foot ? 'max-md:bottom-(--keyboard) max-md:max-h-[min(88dvh,calc(100dvh-var(--keyboard)-2rem))]' : ''}`}`}
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-neutral-200 py-2 pr-3 pl-5 dark:border-neutral-700">
            {back}
            <Dialog.Title className="text-[15px] font-semibold">{title}</Dialog.Title>
            {status}
            <Dialog.Close
              aria-label="关闭详情"
              className="ml-auto grid size-9 place-items-center rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-700"
            >
              <X size={18} />
            </Dialog.Close>
          </header>
          {children}
          {foot && (
            <footer className="shrink-0 border-t border-neutral-200 dark:border-neutral-700">{foot}</footer>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
