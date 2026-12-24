import { createContext, useContext, useLayoutEffect } from 'react';
import type { UpdateAct, UpdateView } from '@/lib/update-view.ts';

// What UpdateScope.tsx hands to the parts of the page that show the update. Outside it (a story of a part, the hosted
// shell) there is nothing to show.

export interface UpdateScopeValue {
  view: UpdateView;
  /** The button whose request is on its way. */
  busy: UpdateAct['do'] | undefined;
  act: (act: UpdateAct) => void;
  /** The menu was opened: the dot has done its work. */
  seen: () => void;
  /** The page draws the card; returns what ends that. */
  drawsCard: () => () => void;
}

export const UpdateContext = createContext<UpdateScopeValue>({
  view: {},
  busy: undefined,
  act: () => undefined,
  seen: () => undefined,
  drawsCard: () => () => undefined,
});

export const useUpdateScope = (): UpdateScopeValue => useContext(UpdateContext);

export function useDrawsCard(): void {
  const { drawsCard } = useUpdateScope();
  useLayoutEffect(() => drawsCard(), [drawsCard]);
}
