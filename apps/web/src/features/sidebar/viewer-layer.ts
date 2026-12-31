import { createContext } from 'react';

/** The viewer that is open over the page. */
export interface OpenViewer {
  /** Made to cover the window, the sidebar too. */
  full: boolean;
  /** The Artifact shown (`A3-2`); undefined: a file that is none. */
  artifact?: string;
}

/**
 * The place beside the page that a file is looked at in (MainLayout.tsx): over the page, and the sidebar stays. Where
 * there is none (/v1, before the login) it is null, and the viewer covers the window from the body.
 */
export interface ViewerLayer {
  /** null: not on the page yet. */
  element: HTMLElement | null;
  /** The sidebar is there, with room for a whole page beside it. Without it a file always covers the window. */
  docks: boolean;
  /** What an open viewer says of itself; null as it closes. */
  show: (open: OpenViewer | null) => void;
  /** A dialog lies over the page (features/coordinator/PageDialog.tsx), until what this returns is called. */
  cover: () => () => void;
  /** The width the sidebar was left at. */
  beside: (width: number) => void;
}

export const ViewerLayerContext = createContext<ViewerLayer | null>(null);

/** The one that is open: apart, so that the viewer itself is not drawn again for it. */
export const OpenViewerContext = createContext<OpenViewer | null>(null);

/** A viewer or a dialog lies over the page, which is out of reach meanwhile. */
export const PageCoveredContext = createContext(false);
