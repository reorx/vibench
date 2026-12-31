import { createContext } from 'react';

export function later(run: () => void, ms: number) {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/** What the lists wait for: letting rows go, a card to open. A story can move these alone, not the clocks on the rows. */
export const SidebarTimer = createContext(later);

/** How long 「撤销」 stands. */
export const UndoDuration = createContext(5000);
