import { Maximize2, Minimize2 } from 'lucide-react';
import { Dialog } from 'radix-ui';
import {
  type ComponentProps,
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { ViewerLayerContext } from '@/features/sidebar/viewer-layer.ts';
import { drawerEscape } from '@/lib/deck-issues.ts';

// Where a file is looked at. `page`: over the page beside the sidebar, which goes on working; 「最大化」 covers the window
// with it (kb/plans/2026-12-30-viewer-area/index.md). `window`: the whole window, over everything, as from a dialog.

export type ViewerPlace = 'page' | 'window';

/** For a file opened from `node`: over a dialog that covers the window it covers that too. */
export const placeOver = (node: Element | null): ViewerPlace => {
  const dialog = node?.closest('[role="dialog"], [role="alertdialog"]');
  return dialog && !dialog.closest('.mn-viewer') ? 'window' : 'page';
};

/** Covering the window or not, where there is a choice. */
export interface ViewerSize {
  full: boolean;
  toggle: () => void;
}

const FRAME = 'flex flex-col overflow-hidden bg-card text-card-foreground outline-none';
/** No margin, rim or corners, clear of the safe areas and of a title bar put away. */
const WINDOW_FRAME =
  'fixed inset-0 z-50 pt-[calc(env(safe-area-inset-top)+var(--win-h))] pb-[env(safe-area-inset-bottom)]';
/** The layer has the place and what is kept clear in it (main-layout.css). */
const PAGE_FRAME = 'absolute inset-0 overscroll-contain';

/**
 * The place of one viewer, as long as it is open. Its size changes the layer only, never what holds the viewer: a web
 * page in it is not loaded again, and what is being written stays.
 */
export function useViewerPlace(place: ViewerPlace, artifact?: string) {
  const layer = useContext(ViewerLayerContext);
  const [inPage] = useState(place === 'page' && layer !== null);
  const [full, setFull] = useState(false);
  const show = inPage ? layer!.show : undefined;
  useLayoutEffect(() => show?.({ full, artifact }), [show, full, artifact]);
  useLayoutEffect(() => () => show?.(null), [show]);
  const docks = inPage && layer!.docks;
  return {
    inPage,
    /** Where to draw it; undefined: the body, null: nowhere yet. */
    element: inPage ? layer!.element : undefined,
    size: docks ? ({ full, toggle: () => setFull(!full) } satisfies ViewerSize) : null,
    /** Back beside the sidebar, if it covered it. Whether it did. */
    shrink: () => {
      if (!docks || !full) return false;
      setFull(false);
      return true;
    },
    className: cn(FRAME, inPage ? PAGE_FRAME : WINDOW_FRAME),
  };
}

/** Escape in a field only leaves it: what is in it stays, and so does the viewer. Whether it was in one. */
function leftField(viewer: HTMLElement | null): boolean {
  const { activeElement: field } = document;
  if (!(field instanceof HTMLElement) || !(field.matches('input, textarea') || field.isContentEditable)) return false;
  viewer?.focus({ preventScroll: true });
  return true;
}

/**
 * For a dialog that is not a modal one: the button pressed can be gone after it (「看最新版」), and the keys are the
 * dialog's still. A modal one sees to it itself.
 */
export function useHeldFocus(panel: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    if (!on || !panel.current) return;
    const held = new MutationObserver((changes) => {
      if (document.activeElement !== document.body || !changes.some(({ removedNodes }) => removedNodes.length)) return;
      panel.current?.focus({ preventScroll: true });
    });
    held.observe(panel.current, { childList: true, subtree: true });
    return () => held.disconnect();
  }, [on, panel]);
}

/**
 * For a picture shown large over a viewer in the layer (features/coordinator/PictureDialog.tsx): puts the viewer out of
 * reach, until what this returns is called. null: over no such viewer.
 */
export const UnderPictureContext = createContext<(() => () => void) | null>(null);

/**
 * The viewer's own dialog. Beside the sidebar it is not a modal one, for that is to be pressed: the layout puts the
 * page under it out of reach instead, and what is pressed outside does not close it. Escape does one thing at a time:
 * what is open in it, then a field, then its size, and closes it last.
 */
export function ViewerDialog({
  at,
  onClose,
  onEscape,
  panel: given,
  className,
  children,
  ...content
}: {
  at: ReturnType<typeof useViewerPlace>;
  onClose: () => void;
  /** Asked before Esc does anything else: true when something open in it took the key. */
  onEscape?: () => boolean;
  panel?: RefObject<HTMLDivElement | null>;
} & Pick<ComponentProps<typeof Dialog.Content>, 'className' | 'children' | 'onKeyDown'>) {
  const own = useRef<HTMLDivElement>(null);
  const panel = given ?? own;
  // Radix gives the focus back to a Dialog.Trigger; there is none, so it goes back to what opened it (a tile, a tag or
  // a preview's button in a plan), without scrolling to it: nothing scrolled while the viewer was open, and the page
  // stays where the reader left it (an opener half out of what is seen would be brought into it).
  const opener = useRef(document.activeElement);
  useHeldFocus(panel, at.inPage && at.element !== null);
  const [under, setUnder] = useState(false);
  const cover = useCallback(() => {
    setUnder(true);
    return () => setUnder(false);
  }, []);
  if (at.element === null) return null;
  return (
    <Dialog.Root open modal={!at.inPage} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={at.element}>
        <Dialog.Content
          ref={panel}
          tabIndex={-1}
          // The viewer itself takes the focus, not its first button: the arrow keys step at once.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            panel.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // Closed from the sidebar, or for another file: the focus is where it is wanted already.
            if (at.inPage && document.activeElement !== document.body) return;
            if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
          }}
          onInteractOutside={(event) => {
            if (at.inPage) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (!drawerEscape(event) || onEscape?.() || leftField(panel.current) || at.shrink()) event.preventDefault();
          }}
          className={cn(at.className, className)}
          inert={under}
          {...content}
        >
          <UnderPictureContext value={at.inPage ? cover : null}>{children}</UnderPictureContext>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What changes the size says, and its icon: 「最大化」 of the answer panel is the same pair. */
export const sizeWords = ({ full }: ViewerSize) => (full ? '退出最大化' : '最大化');
export function SizeIcon({ size, className }: { size: ViewerSize; className?: string }) {
  const Icon = size.full ? Minimize2 : Maximize2;
  return <Icon aria-hidden className={className} />;
}

/** In a head of plain buttons: a file that is no Artifact. */
export function SizeButton({ size }: { size: ViewerSize }) {
  return (
    <Button type="button" variant="secondary" size="sm" onClick={size.toggle}>
      <SizeIcon size={size} className="size-3.5" />
      {sizeWords(size)}
    </Button>
  );
}
