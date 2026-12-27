import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { DeskNow } from '@/features/files/DeskView.tsx';
import { useStable } from './stable.ts';

// 「电脑宽度」 of a web page on a phone (kb/docs/coordinator/ui/02-work.md「电脑宽度」): whether the page takes the whole
// screen, laid out as on a desktop, and how much of it is in sight. Drawn by features/files/DeskView.tsx, with its bar in
// DeskBar.tsx. Going back ends it, and not the viewer: it is a step of the browser's history, as marking is.

const HINT_MS = 2200;

interface StepState {
  desk?: boolean;
  marking?: boolean;
}

export interface DeskWidth {
  on: boolean;
  look: DeskNow['look'];
  /** For the page's frame. */
  now: DeskNow;
  enter: () => void;
  /** The whole of it, small. */
  whole: () => void;
  /** As large as on the desktop. `marking`: it was not to be looked around in, so how that is done waits. */
  zoom: (marking?: boolean) => void;
  /** Back to the viewer as it was; then `run`, at once where it is as it was already. */
  leave: (run?: () => void) => void;
}

/** `takes`: what is shown is a web page that runs here. */
export function useDesk(takes: boolean): DeskWidth {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as StepState | null;
  const stepped = state?.desk === true;
  const on = stepped && takes;
  const [large, setLarge] = useState(false);
  const look = !on ? 'off' : large ? 'full' : 'all';

  const [hint, setHint] = useState<DeskNow['hint']>('before');
  useEffect(() => {
    if (hint !== 'now') return;
    const timer = setTimeout(() => setHint('after'), HINT_MS);
    return () => clearTimeout(timer);
  }, [hint]);

  const zoom = useStable((marking = false) => {
    setLarge(true);
    if (!marking) setHint((was) => (was === 'before' ? 'now' : was));
  });
  const press = useStable(() => zoom());

  /** The step already being left: it is there until the browser has gone back. */
  const left = useRef<string | null>(null);
  const after = useRef<(() => void) | null>(null);
  const leave = useStable((run?: () => void) => {
    if (!stepped) return run?.();
    if (run) after.current = run;
    if (left.current === location.key) return;
    left.current = location.key;
    void navigate(state?.marking ? -2 : -1);
  });
  // Not before the page around has the address it came back to: what is run goes on from there.
  useEffect(() => {
    if (stepped) return;
    const { current: run } = after;
    after.current = null;
    run?.();
  }, [stepped]);

  // The next time it begins with the whole of it, however it was left.
  useLayoutEffect(() => {
    if (!on) setLarge(false);
  }, [on]);

  const scroller = useRef<HTMLDivElement>(null);
  const now = useMemo<DeskNow>(() => ({ look, zoom: press, hint, scroller }), [look, press, hint]);
  return {
    on,
    look,
    now,
    enter: () => {
      if (stepped) return;
      const { pathname, search, hash } = location;
      void navigate({ pathname, search, hash }, { state: { ...state, desk: true }, preventScrollReset: true });
    },
    whole: () => setLarge(false),
    zoom,
    leave,
  };
}
