import { createContext, useContext } from 'react';

// The route belongs to the page in front. Kept pages and their portals keep their own identity.
export const CoordinatorId = createContext<string | undefined>(undefined);
export const PageShown = createContext(true);

export function useCoordinatorId() {
  return useContext(CoordinatorId);
}

/** Also works in a portal, outside the work page itself. */
export function onScreen(selector: string) {
  return document.querySelector<HTMLElement>(selector + ':not([data-kept-hidden] *)');
}
