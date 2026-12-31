import { Dialog } from 'radix-ui';
import { type ComponentProps, useContext, useLayoutEffect, useRef, useState } from 'react';
import { cn } from 'cn';
import { useHeldFocus } from '@/features/files/viewer-place.tsx';
import { OpenViewerContext, ViewerLayerContext } from '@/features/sidebar/viewer-layer.ts';
import { usePhone } from './CoordinatorFrame.tsx';

/** To what opened a dialog, unless the focus is somewhere already: in what took its place, or where the sidebar was pressed. */
export function giveFocusBack(opener: HTMLElement | null) {
  const { activeElement: held } = document;
  if (held === null || held === document.body) opener?.focus({ preventScroll: true });
}

/**
 * A dialog of a Coordinator's page, and the shade under it. Beside the sidebar both keep to the page, in the layer a
 * file is looked at in (viewer-layer.ts): the sidebar is neither dimmed nor out of reach, so this is no modal dialog,
 * and the layout puts the page under it out of reach instead. On a phone, and where there is no such layer, it is a
 * modal one over the window. It stays what it was opened as, so that what is written in it outlives a change of width.
 * What holds it is a container (`page-dialog`): its own width counts, not the window's.
 */
export function PageDialog({
  onClose,
  onClosed,
  described = false,
  className,
  children,
  ...content
}: {
  onClose: () => void;
  /** It is gone, and the page can be reached: the place to give the focus back. */
  onClosed: () => void;
  /** It has a Dialog.Description. */
  described?: boolean;
} & Pick<ComponentProps<typeof Dialog.Content>, 'className' | 'style' | 'children' | 'onEscapeKeyDown'>) {
  const layer = useContext(ViewerLayerContext);
  const phone = usePhone();
  const [inPage] = useState(layer !== null && !phone);
  const panel = useRef<HTMLDivElement>(null);
  const cover = inPage ? layer!.cover : undefined;
  useLayoutEffect(() => cover?.(), [cover]);
  const container = inPage ? layer!.element : undefined;
  useHeldFocus(panel, inPage && container !== null);
  // A file opened from it lies over it.
  const under = useContext(OpenViewerContext) !== null && inPage;
  if (container === null) return null;
  return (
    <Dialog.Root open modal={!inPage} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={container}>
        <div className={cn('page-dialog inset-0', inPage ? 'absolute' : 'fixed z-50')} inert={under}>
          {inPage ? (
            <div className="page-shade absolute inset-0 bg-black/35" onClick={onClose} />
          ) : (
            <Dialog.Overlay className="absolute inset-0 bg-black/35" />
          )}
          <Dialog.Content
            ref={panel}
            tabIndex={-1}
            {...(described ? {} : { 'aria-describedby': undefined })}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              panel.current?.focus({ preventScroll: true });
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              onClosed();
            }}
            onInteractOutside={(event) => {
              if (inPage) event.preventDefault();
            }}
            className={cn('absolute', className)}
            {...content}
          >
            {children}
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
