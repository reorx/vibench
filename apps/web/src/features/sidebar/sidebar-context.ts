import { createContext, useContext } from 'react';
import type { useCoordinatorPrefetch } from '@/app/coordinator-prefetch.ts';
import type { DeckCoordinatorTarget } from '@/features/deck/coordinator-link.ts';
import type { CoordinatorLink } from '@/features/deck/sections.ts';
import type { MobileRound } from '@/lib/coordinator-mobile.ts';
import type { RowCards } from './RowCard.tsx';

export interface SidebarShared {
  /** The lists fill the screen of a phone: rows are tapped and held, not hovered or dragged. */
  phone: boolean;
  /** The Coordinator on the right, or on its way there. */
  current: string | undefined;
  /** The address that is on the right, or on its way there. */
  search: URLSearchParams;
  /** The user is on the way to another page: pressing the one still here calls that off. */
  moving: boolean;
  /** `round`: on the phone, what comes after it once it is dealt with. */
  link: (id: string, target?: DeckCoordinatorTarget, round?: MobileRound | null) => ReturnType<CoordinatorLink>;
  /** Closes what stands over the page: a row of the same Coordinator does, where its link does not. */
  uncover: () => void;
  prefetch: ReturnType<typeof useCoordinatorPrefetch>;
  now: Date;
  cards: RowCards;
  /** Where menus and dialogs go: the list fades what lies in it at its edges. */
  over: HTMLElement | null;
  /** 新开一个 Coordinator, in a project where one is named. */
  begin: (opener: HTMLElement | null, projectId?: string) => void;
}

export const SidebarContext = createContext<SidebarShared | null>(null);

export function useSidebar(): SidebarShared {
  const shared = useContext(SidebarContext);
  if (!shared) throw new Error('useSidebar outside Sidebar');
  return shared;
}
