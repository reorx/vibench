import { HoverTip } from './HoverTip.tsx';
import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import type { CSSProperties, RefObject } from 'react';
import { useDeckProjects } from '@/app/queries.ts';
import { useVisibleArea } from '@/components/use-keyboard-inset.ts';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import { StartComposer } from '@/features/deck/StartComposer.tsx';
import { drawerEscape } from '@/lib/deck-issues.ts';
import './coordinator.css';
import '@/features/deck/deck.css';
import './start-dialog.css';

/**
 * A new Coordinator without leaving the one open: the home page's composer, on the same draft. The shade
 * scrolls, not the dialog, which clips nothing: the project menu reaches out of it, and 选项 grows down
 * without moving the input. On a phone it lies at the bottom, over the keyboard.
 */
export function StartDialog({
  projectId,
  opener,
  onClose,
  onStarted,
}: {
  /** The open Coordinator's project: chosen unless something is already written for another. */
  projectId: string | undefined;
  opener: RefObject<HTMLElement | null>;
  onClose: () => void;
  onStarted: (id: string) => void;
}) {
  const projects = useDeckProjects();
  const seen = useVisibleArea();
  const aboveKeyboard = {
    bottom: seen?.below ?? 0,
    '--seen-height': seen && `${seen.bottom - seen.top}px`,
  } as CSSProperties;
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="start-shade" style={aboveKeyboard}>
          <Dialog.Content
            className="crd dk start-dialog"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              const dialog = event.currentTarget as HTMLElement;
              const input = dialog.querySelector<HTMLTextAreaElement>('textarea:enabled');
              (input ?? dialog).focus({ preventScroll: true });
              input?.setSelectionRange(input.value.length, input.value.length);
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              opener.current?.focus({ preventScroll: true });
            }}
            onEscapeKeyDown={(event) => {
              if (!drawerEscape(event)) event.preventDefault();
            }}
            onPointerDownOutside={(event) => {
              // The shade's own scrollbar is not outside.
              const { target, offsetX } = event.detail.originalEvent;
              if (target instanceof HTMLElement && offsetX > target.clientWidth) event.preventDefault();
            }}
          >
            <header>
              <Dialog.Title>新开一个 Coordinator</Dialog.Title>
              <HoverTip tip="关闭，写的内容留着">
                <Dialog.Close className="start-dialog-x" aria-label="关闭">
                  <X size={17} aria-hidden />
                </Dialog.Close>
              </HoverTip>
            </header>
            <StartComposer
              scope={null}
              projects={projects.data?.rows}
              initialProjectId={projectId}
              onStarted={onStarted}
            />
            {(projects.error || projects.isPaused) && <ReadNotice query={projects} name="项目列表" />}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
