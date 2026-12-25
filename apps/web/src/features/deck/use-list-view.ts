import { useEffect, useState } from 'react';
import {
  type CoordinatorView,
  DECK_COORDINATORS_KEY,
  keepCoordinatorView,
  readCoordinatorView,
} from '@/lib/deck-coordinators.ts';
import { DECK_WAITS_KEY, keepWaitView, readWaitView, type WaitView } from '@/lib/deck-waits.ts';

type Held<View> = [View, (next: View) => void];

/** How this browser lays out 「等你处理」. */
export const useWaitView = (): Held<WaitView> => useListView(DECK_WAITS_KEY, readWaitView, keepWaitView);

/** How it lays out 「进行中的 Coordinator」. */
export const useCoordinatorView = (): Held<CoordinatorView> =>
  useListView(DECK_COORDINATORS_KEY, readCoordinatorView, keepCoordinatorView);

/** A choice this browser remembers; another tab's shows here too. */
function useListView<View>(
  key: string,
  read: (page: Window) => View,
  keep: (page: Window, view: View) => void,
): Held<View> {
  const [view, setView] = useState(() => read(window));
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setView(read(window));
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [key, read]);
  return [
    view,
    (next) => {
      setView(next);
      keep(window, next);
    },
  ];
}
