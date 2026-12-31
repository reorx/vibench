import { Dialog } from 'radix-ui';
import { type KeyboardEvent, type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';
import { cn } from 'cn';
import { UnderPictureContext, useHeldFocus } from '@/features/files/viewer-place.tsx';
import { OpenViewerContext, ViewerLayerContext } from '@/features/sidebar/viewer-layer.ts';
import { usePhone } from './CoordinatorFrame.tsx';
import { giveFocusBack } from './PageDialog.tsx';
import './acceptance-page.css';

/**
 * What a picture is shown large in, over the viewer it was opened from (PagePicture.tsx, PictureDrawing.tsx). It has the
 * place of that viewer: beside the sidebar, which goes on working, or the whole window once that is made to cover it. So
 * it is drawn in the same layer (viewer-layer.ts), is no modal dialog there, and the viewer under it is put out of
 * reach. On a phone, and over a viewer that is not in that layer, it is a modal one over the window. It stays what it
 * was opened as, so that what is drawn in it outlives a change of width.
 */
export function PictureDialog({
  veil,
  className,
  onKeyDown,
  onClose,
  children,
}: {
  /** The shadow under it. */
  veil: string;
  className?: string;
  onKeyDown: (event: KeyboardEvent) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const layer = useContext(ViewerLayerContext);
  const under = useContext(UnderPictureContext);
  const phone = usePhone();
  const [inPage] = useState(layer !== null && under !== null && !phone);
  const container = inPage ? layer!.element : undefined;
  const cover = inPage ? under! : undefined;
  useLayoutEffect(() => cover?.(), [cover]);
  // Pressed in the sidebar, another file is shown in the same viewer: this was over the one before.
  const file = useContext(OpenViewerContext)?.artifact;
  const [over] = useState(file);
  useLayoutEffect(() => {
    if (inPage && file !== over) onClose();
  }, [file]);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement);
  useHeldFocus(panel, inPage && container !== null);
  if (container === null) return null;
  const place = cn(inPage ? 'absolute' : 'fixed', 'inset-0 z-[60]');
  return (
    <Dialog.Root open modal={!inPage} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={container}>
        {inPage ? <div className={cn(place, veil)} /> : <Dialog.Overlay className={cn(place, veil)} />}
        <Dialog.Content
          ref={panel}
          tabIndex={-1}
          data-annotation-ui
          aria-describedby={undefined}
          className={cn(place, 'ap-large', className)}
          onKeyDown={onKeyDown}
          onInteractOutside={(event) => {
            if (inPage) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            if (!inPage) return;
            event.preventDefault();
            giveFocusBack(opener.current instanceof HTMLElement ? opener.current : null);
          }}
        >
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
