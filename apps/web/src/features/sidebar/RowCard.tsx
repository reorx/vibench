import {
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useStable } from '@/features/coordinator/stable.ts';
import { SidebarTimer } from './timers.ts';

/** The first card waits for the mouse to rest; with one open the next comes nearly at once. */
const FIRST_MS = 550;
const NEXT_MS = 90;
const LEAVE_MS = 140;
const EDGE = 12;

/** The one card beside the lists: what a row has no room to say. */
export interface RowCards {
  /** The row it is open for. */
  open: string | null;
  row: (key: string) => {
    onPointerEnter: (event: PointerEvent<HTMLElement>) => void;
    onPointerLeave: (event: PointerEvent<HTMLElement>) => void;
    onPointerDownCapture: (event: PointerEvent<HTMLElement>) => void;
  };
  hide: () => void;
  /** Within the row it is open for. */
  draw: (label: string, children: ReactNode) => ReactNode;
}

/** For the phone, which has none. */
export const NO_CARDS: RowCards = {
  open: null,
  row: () => ({ onPointerEnter: () => {}, onPointerLeave: () => {}, onPointerDownCapture: () => {} }),
  hide: () => {},
  draw: () => null,
};

export function useRowCards(sidebar: RefObject<HTMLElement | null>): RowCards {
  const schedule = useContext(SidebarTimer);
  const [open, setOpen] = useState<{ key: string; top: number } | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const stop = useStable(() => {
    cancel.current?.();
    cancel.current = null;
  });
  const wait = useStable((run: () => void, ms: number) => {
    stop();
    cancel.current = schedule(run, ms);
  });
  const hide = useStable(() => {
    stop();
    setOpen(null);
  });
  const enter = useStable((key: string, event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== 'mouse' || event.buttons !== 0) return;
    const row = event.currentTarget;
    if (open?.key === key) return stop();
    const show = () => row.isConnected && setOpen({ key, top: row.getBoundingClientRect().top });
    wait(show, open ? NEXT_MS : FIRST_MS);
  });
  const leave = useStable(() => wait(hide, LEAVE_MS));
  // The card is the row's child to React: a press in it is to reach the link there.
  const press = useStable((event: PointerEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.target as Node)) hide();
  });
  useEffect(() => stop, [stop]);
  const top = open?.top ?? 0;
  const key = open?.key ?? null;
  return useMemo(
    () => ({
      open: key,
      row: (own) => ({
        onPointerEnter: (event) => enter(own, event),
        onPointerLeave: leave,
        onPointerDownCapture: press,
      }),
      hide,
      draw: (label, children) => (
        <Card label={label} top={top} sidebar={sidebar} onEnter={stop} onLeave={leave}>
          {children}
        </Card>
      ),
    }),
    [key, top, enter, leave, press, hide, stop, sidebar],
  );
}

function Card({
  label,
  top,
  sidebar,
  onEnter,
  onLeave,
  children,
}: {
  label: string;
  top: number;
  sidebar: RefObject<HTMLElement | null>;
  onEnter: () => void;
  onLeave: () => void;
  children: ReactNode;
}) {
  const card = useRef<HTMLDivElement>(null);
  // Beside the row, and whole: what it says changes while it is open.
  useLayoutEffect(() => {
    const node = card.current;
    if (!node) return;
    const place = () => {
      node.style.left = `${(sidebar.current?.getBoundingClientRect().right ?? 0) + 2}px`;
      node.style.top = `${Math.max(EDGE, Math.min(top - 10, window.innerHeight - node.offsetHeight - EDGE))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    return () => observer.disconnect();
  }, [top, sidebar]);
  return createPortal(
    <div
      ref={card}
      role="group"
      aria-label={label}
      className="crd dk sb-card"
      // Neither the row's menu nor its drag.
      onContextMenu={(event) => event.stopPropagation()}
      onDragStart={(event) => event.stopPropagation()}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      {children}
    </div>,
    document.body,
  );
}
