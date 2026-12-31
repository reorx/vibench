import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { prefetchCoordinator } from '@/app/coordinator-prefetch.ts';
import { useDeckCoordinators } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { type HeldKeys, useHeldKeys } from '@/app/shortcuts.tsx';
import { useStable } from '@/features/coordinator/stable.ts';
import { later } from '@/features/sidebar/timers.ts';
import type { DeckCoordinatorRow } from '@/lib/api/types.ts';
import { begun, chosen, stepped, type Switching } from '@/lib/coordinator-switcher.ts';
import { readVisits, recentRows } from '@/lib/recent-coordinators.ts';

/** What a row says; of one that ended long ago, no list has more. */
export type SwitcherRow = Pick<DeckCoordinatorRow, 'id' | 'title' | 'state'> & {
  projectName: string;
  /** For its icon and its number; null: it has ended. */
  look: DeckCoordinatorRow | null;
};

/** Let go of within this, it goes there without a list: that is one time in three. */
const SHOW_MS = 150;
/** What the list waits by, for the stories. */
export const SwitcherTimer = createContext(later);

export interface SwitcherView {
  held: Switching<SwitcherRow>;
  /** As they are now: the rows of `held` keep their places. */
  live: ReadonlyMap<string, SwitcherRow>;
  point: (at: number) => void;
  choose: (at: number) => void;
  cancel: () => void;
}

const rowOf = (row: DeckCoordinatorRow): SwitcherRow => ({
  id: row.id,
  title: row.title,
  state: row.state,
  projectName: row.projectName,
  look: row,
});

/** The current one, which the list has no more some days after it ended. */
function openRow(id: string, rows: readonly DeckCoordinatorRow[]): SwitcherRow {
  const row = rows.find((each) => each.id === id);
  if (row) return rowOf(row);
  const summary = sync.coordinators.detail(id)?.detail.summary;
  const projectName = rows.find(({ projectId }) => projectId === summary?.projectId)?.projectName ?? '';
  return { id, title: summary?.title ?? null, state: 'ended', projectName, look: null };
}

/**
 * 「切换到最近看过的 Coordinator」 (kb/docs/web/home-and-projects.md「快捷键和 cmd bar」): its keys, and its list while one is
 * held. By itself, so that a push that changes the rows does not draw the shell again.
 */
export function RecentSwitcher({
  View,
  current,
  opening,
  go,
}: {
  /** Undefined until its code is there: letting go leads on all the same. */
  View: ((props: SwitcherView) => React.ReactNode) | undefined;
  /** The Coordinator whose page is open, or on its way. */
  current: string | null;
  /** Closes what the keys are held over: the command bar and the menu. */
  opening: () => void;
  go: (id: string) => void;
}) {
  const after = useContext(SwitcherTimer);
  const { data } = useDeckCoordinators(null);
  // The keys may come faster than the page is drawn.
  const now = useRef<Switching<SwitcherRow> | null>(null);
  const [held, draw] = useState<Switching<SwitcherRow> | null>(null);
  const showing = useRef<() => void>(undefined);
  /** The frame of a web page that had the keyboard: it is taken from it, or letting go is not heard. */
  const frame = useRef<HTMLIFrameElement | null>(null);

  const change = (next: Switching<SwitcherRow> | null) => {
    now.current = next;
    draw(next);
    const id = next && chosen(next);
    if (id) prefetchCoordinator(id);
  };
  const stop = () => {
    showing.current?.();
    change(null);
  };
  const cancel = useStable(() => {
    if (!now.current) return;
    stop();
    if (frame.current?.isConnected) frame.current.focus();
  });
  const letGo = useStable(() => {
    if (!now.current) return;
    const id = chosen(now.current);
    if (id === null) return cancel();
    stop();
    go(id);
  });
  const press = useStable<Parameters<HeldKeys['press']>, boolean>(({ by, hold }) => {
    const was = now.current;
    if (was) {
      if (was.hold !== hold) return true;
      showing.current?.();
      change(stepped(was, by));
      return true;
    }
    const rows = data?.rows ?? [];
    const open = current === null ? null : openRow(current, rows);
    const first = begun(recentRows(readVisits(window), rows.map(rowOf), open), current, { by, hold });
    if (!first) return false;
    opening();
    const focused = document.activeElement;
    frame.current = focused instanceof HTMLIFrameElement ? focused : null;
    if (frame.current) {
      frame.current.blur();
      window.focus();
    }
    change(first);
    showing.current = after(() => now.current && change({ ...now.current, shown: true }), SHOW_MS);
    return true;
  });
  useHeldKeys(
    useMemo(() => ({ hold: () => now.current?.hold ?? null, press, letGo, cancel }), [press, letGo, cancel]),
  );
  useEffect(() => () => showing.current?.(), []);

  const live = useMemo(() => new Map(data?.rows.map((row) => [row.id, rowOf(row)])), [data]);
  if (!View || !held?.shown) return null;
  return (
    <View
      held={held}
      live={live}
      point={(at) => change({ ...held, at })}
      choose={(at) => {
        change({ ...held, at });
        letGo();
      }}
      cancel={cancel}
    />
  );
}
