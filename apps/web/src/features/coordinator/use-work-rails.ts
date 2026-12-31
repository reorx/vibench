import { type CSSProperties, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  closeRail,
  openRail,
  parseRails,
  pullRail,
  railMost,
  type Rails,
  RAILS_KEY,
  railsMinWidth,
  type RailSide,
  type RailWidths,
  railWidths,
  shownRails,
  startRails,
  type WantedRails,
} from '@/lib/work-rails.ts';
import { useStable } from './stable.ts';

export interface WorkRails {
  shown: Rails;
  /** For the root of the page: its width says how much there is room for. */
  page: { ref: RefObject<HTMLDivElement | null>; 'data-rails': string; style: CSSProperties };
  /** As they are seen, and how wide each can be pulled now. */
  widths: RailWidths;
  most: RailWidths;
  /** While it is pulled: the page alone moves, nothing is drawn anew. */
  resize: (side: RailSide, width: number) => void;
  /** Let go at `width`. */
  keep: (side: RailSide, width: number) => void;
  open: (side: RailSide, by: 'user' | 'link') => void;
  close: (side: RailSide) => void;
  /** The side the user pressed last: its button, new in the page, takes the focus. */
  pressed: RailSide | null;
}

function saved(): string | null {
  try {
    return localStorage.getItem(RAILS_KEY);
  } catch {
    return null;
  }
}

function save(wanted: WantedRails) {
  try {
    localStorage.setItem(RAILS_KEY, JSON.stringify(wanted));
  } catch {
    // With site storage disabled, the choice is this page's.
  }
}

/** Before the page is measured: the window less the sidebar. */
const guess = () => window.innerWidth - 276;

const PULLED: Record<RailSide, string> = { components: '--l', workers: '--r' };

/** The two columns beside the Thread, open or narrow. `linked`: what the address leads to as the page opens. */
export function useWorkRails(linked: Partial<Rails>): WorkRails {
  const [rails, setRails] = useState(() => startRails(parseRails(saved()), linked));
  const [width, setWidth] = useState(guess);
  const [pressed, setPressed] = useState<RailSide | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let sheet = ref.current?.parentElement;
    while (sheet && getComputedStyle(sheet).display === 'contents') sheet = sheet.parentElement;
    if (!sheet) return;
    const measure = () => setWidth(sheet.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, []);
  const shown = shownRails(rails, width);
  // In a window too narrow for it the page scrolls sideways: what was just opened is in view.
  useLayoutEffect(() => {
    if (!rails.last || !shown[rails.last]) return;
    const column = rails.last === 'components' ? '.col.left' : '.col.right';
    ref.current?.querySelector(column)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [rails]);
  const wanted = useRef(rails.wanted);
  useEffect(() => {
    if (wanted.current === rails.wanted) return;
    wanted.current = rails.wanted;
    save(rails.wanted);
  }, [rails.wanted]);
  const open = useStable((side: RailSide, by: 'user' | 'link') => {
    setRails((held) => openRail(held, side, by));
    if (by === 'user') setPressed(side);
  });
  const close = useStable((side: RailSide) => {
    setRails((held) => closeRail(held, side, width));
    setPressed(side);
  });
  const widths = railWidths(width, shown, rails.wanted.widths);
  const mostOf = (side: RailSide) => railMost(width, shown, rails.wanted.widths, side);
  const resize = useStable((side: RailSide, to: number) => ref.current?.style.setProperty(PULLED[side], `${to}px`));
  const keep = useStable((side: RailSide, to: number) => setRails((held) => pullRail(held, side, to, width)));
  // Where the widths come out as they were drawn before, React leaves the page as the pull has it.
  useLayoutEffect(() => {
    resize('components', widths.components);
    resize('workers', widths.workers);
  }, [rails]);
  const names = (['components', 'workers'] as const).filter((side) => shown[side]).join(' ');
  return {
    shown,
    page: {
      ref,
      'data-rails': names,
      style: {
        minWidth: railsMinWidth(shown),
        '--l': `${widths.components}px`,
        '--r': `${widths.workers}px`,
      } as CSSProperties,
    },
    widths,
    most: { components: mostOf('components'), workers: mostOf('workers') },
    resize,
    keep,
    open,
    close,
    pressed,
  };
}
