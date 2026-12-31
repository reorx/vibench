import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { isTabbing, Tooltip, UNDER } from '@/components/ui/tooltip.tsx';
import { useHoverOpen } from '@/components/use-hover-open.ts';
import { useStable } from './stable.ts';

// What opens when the mouse rests on something of the Coordinator's pages: one look (coordinator.css `.tip`)
// and one place, under it with the left edges in line (`UNDER`); a hint that would cover the list its button
// changes stands above. No `title` attributes here: the browser draws those its own way.

/**
 * A hint. Words alone do as a `title` would: only the mouse opens them, and they are the element's
 * description, unless `named`: its accessible name says them already. Nothing to say, no hint.
 */
export function HoverTip({
  tip,
  named,
  inButton,
  side,
  align,
  children,
}: {
  tip: ReactNode;
  named?: boolean;
  inButton?: boolean;
  children: ReactElement;
} & Pick<ComponentProps<typeof Tooltip>, 'side' | 'align'>) {
  const words = typeof tip === 'string' ? tip : null;
  return (
    <Tooltip
      content={tip}
      inButton={inButton}
      side={side}
      align={align}
      focusable={words === null}
      className="crd tip"
      aria-description={(!named && words) || undefined}
    >
      {children}
    </Tooltip>
  );
}

/**
 * The one hint of the Thread's many small things: the full time of a `time[data-full]`, the words of a
 * `[data-tip]` (the reply's copy button). A Tooltip each would weigh on a Thread of a thousand times, so `root`
 * is watched for the mouse resting on one, or the keyboard reaching one; looks and place as `HoverTip`'s.
 */
export function ThreadTips({ root }: { root: RefObject<HTMLElement | null> }) {
  const [shown, setShown] = useState<{ words: string; left: number; top: number } | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let target: HTMLElement | null = null;
    const words = (node: HTMLElement) => node.dataset.full ?? node.dataset.tip ?? '';
    const place = () => {
      if (!target) return setShown(null);
      const box = target.getBoundingClientRect();
      setShown({ words: words(target), left: box.left, top: box.bottom + UNDER.sideOffset });
    };
    // The words change under it (「复制」 to 「已复制」).
    const changed = new MutationObserver(place);
    const show = (node: HTMLElement | null) => {
      if (node === target) return;
      changed.disconnect();
      target = node;
      if (target) changed.observe(target, { attributeFilter: ['data-tip', 'data-full'] });
      place();
    };
    const sought = (event: Event) =>
      event.target instanceof Element ? event.target.closest<HTMLElement>('time[data-full],[data-tip]') : null;
    const over = (event: PointerEvent) => event.pointerType === 'mouse' && show(sought(event));
    const focus = (event: FocusEvent) => isTabbing() && show(sought(event));
    const leave = () => show(null);
    element.addEventListener('pointerover', over);
    element.addEventListener('pointerleave', leave);
    element.addEventListener('focusin', focus);
    element.addEventListener('focusout', leave);
    element.addEventListener('scroll', leave, true);
    return () => {
      changed.disconnect();
      element.removeEventListener('pointerover', over);
      element.removeEventListener('pointerleave', leave);
      element.removeEventListener('focusin', focus);
      element.removeEventListener('focusout', leave);
      element.removeEventListener('scroll', leave, true);
    };
  }, [root]);
  // Kept within the window, as `UNDER`'s collision padding does.
  useLayoutEffect(() => {
    const node = tip.current;
    if (!node || !shown) return;
    const room = window.innerWidth - UNDER.collisionPadding;
    node.style.left = `${Math.max(UNDER.collisionPadding, Math.min(shown.left, room - node.offsetWidth))}px`;
  }, [shown]);
  return shown && shown.words
    ? createPortal(
        <div ref={tip} className="crd tip thread-tip" role="tooltip" style={{ top: shown.top, left: shown.left }}>
          {shown.words}
        </div>,
        document.body,
      )
    : null;
}

export function usePanelHover() {
  return useHoverOpen({ openDelay: 150 });
}

/** A panel with one action. The name (sometimes part of a row button) keeps its own click. */
export function HoverAction({
  label,
  children,
  panel,
}: {
  label: string;
  children: ReactElement;
  panel: (close: () => void) => ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const hover = usePanelHover();
  const change = useStable(hover.onOpenChange);
  const button = () => anchor.current?.closest('button');
  useEffect(() => {
    const trigger = button();
    if (!trigger) return;
    const focus = () => isTabbing() && change(true);
    const blur = (event: FocusEvent) => {
      if (!content.current?.contains(event.relatedTarget as Node | null)) change(false);
    };
    // The panel is portalled outside the row. Make its action the next Tab stop.
    const tab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.shiftKey) return;
      const action = content.current?.matches('[data-state="open"]') && content.current.querySelector('button');
      if (!action) return;
      event.preventDefault();
      action.focus();
    };
    trigger.addEventListener('focus', focus);
    trigger.addEventListener('blur', blur);
    trigger.addEventListener('keydown', tab);
    return () => {
      trigger.removeEventListener('focus', focus);
      trigger.removeEventListener('blur', blur);
      trigger.removeEventListener('keydown', tab);
    };
  }, [change]);
  return (
    <Popover open={hover.open} onOpenChange={change}>
      <PopoverAnchor
        asChild
        ref={anchor}
        onPointerEnter={hover.trigger.onPointerEnter}
        onPointerLeave={hover.trigger.onPointerLeave}
        onClick={() => change(false)}
      >
        {children}
      </PopoverAnchor>
      <PopoverContent
        ref={content}
        {...hover.content}
        {...UNDER}
        container={anchor.current?.closest<HTMLElement>('.crd')}
        aria-label={label}
        className="tip worker-facts"
        onClick={(event) => event.stopPropagation()}
        onFocusOutside={(event) => {
          // Native Tab can deliver the anchor's focusin after the panel is already mounted.
          if (event.target === button()) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={() => {
          if (content.current?.contains(document.activeElement)) button()?.focus();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          if (event.shiftKey) event.preventDefault();
          button()?.focus();
        }}
      >
        {panel(() => change(false))}
      </PopoverContent>
    </Popover>
  );
}

/** A panel with more to read: the mouse opens it by resting, a click keeps it open. */
export function HoverPanel({
  label,
  className,
  children,
  panel,
  hoverable = true,
}: {
  label: string;
  className: string;
  children: ReactElement;
  panel: ReactNode;
  hoverable?: boolean;
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const hover = usePanelHover();
  return (
    <Popover open={hover.open} onOpenChange={hover.onOpenChange}>
      <PopoverTrigger
        asChild
        ref={setTrigger}
        {...hover.trigger}
        onPointerEnter={hoverable ? hover.trigger.onPointerEnter : undefined}
      >
        {children}
      </PopoverTrigger>
      {/* Within the page, whose colours it takes. */}
      <PopoverContent
        {...hover.content}
        {...UNDER}
        container={trigger?.closest<HTMLElement>('.crd')}
        aria-label={label}
        className={`tip ${className}`}
      >
        {panel}
      </PopoverContent>
    </Popover>
  );
}

/** One selectable preview for the Thread. Keep the next row clear whenever there is room above. */
export function PeerWords({ root }: { root: RefObject<HTMLElement | null> }) {
  const [preview, setPreview] = useState<{ text: string; box: DOMRect }>();
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node || !preview) return;
    const { box } = preview;
    const above = box.top - 14;
    const below = innerHeight - box.bottom - 14;
    node.style.right = Math.max(8, innerWidth - box.right) + 'px';
    node.style.maxWidth = Math.min(600, box.width, innerWidth - 16) + 'px';
    node.style.maxHeight = '';
    const top = above >= node.offsetHeight || above >= below;
    node.style.maxHeight = Math.min(240, top ? above : below) + 'px';
    node.style.bottom = top ? innerHeight - box.top + 6 + 'px' : '';
    node.style.top = top ? '' : box.bottom + 6 + 'px';
  }, [preview]);
  useEffect(() => {
    const thread = root.current;
    if (!thread) return;
    let anchor: HTMLElement | null = null;
    let timer: number | undefined;
    const hide = () => {
      clearTimeout(timer);
      observer.disconnect();
      anchor = null;
      setPreview(undefined);
    };
    const observer = new MutationObserver(() => {
      if (!anchor?.isConnected || anchor.getAttribute('aria-expanded') !== 'false') hide();
    });
    const over = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || !(event.target instanceof Element)) return;
      const node = event.target.closest<HTMLElement>('.peer-line .words[aria-expanded="false"]');
      clearTimeout(timer);
      if (panel.current?.contains(event.target)) return;
      if (!node || !thread.contains(node)) {
        if (anchor) timer = window.setTimeout(hide, 200);
        return;
      }
      if (anchor === node && panel.current) return;
      hide();
      anchor = node;
      timer = window.setTimeout(() => {
        const row = node.closest('.peer-line');
        if (!row || !node.isConnected || node.getAttribute('aria-expanded') !== 'false') return;
        setPreview({ text: node.textContent ?? '', box: row.getBoundingClientRect() });
        observer.observe(thread, { childList: true, subtree: true, attributeFilter: ['aria-expanded'] });
      }, 150);
    };
    const leave = (event: PointerEvent) => {
      if (!event.relatedTarget) hide();
    };
    document.addEventListener('pointerover', over);
    document.addEventListener('pointerout', leave);
    thread.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('pointerover', over);
      document.removeEventListener('pointerout', leave);
      thread.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [root]);
  return (
    preview &&
    createPortal(
      <div ref={panel} className="crd tip words-pop">
        {preview.text}
      </div>,
      document.body,
    )
  );
}
