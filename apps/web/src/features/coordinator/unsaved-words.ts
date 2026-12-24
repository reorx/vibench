import { createContext, useContext, useEffect } from 'react';
import { useStable } from './stable.ts';

/** Saves what is in a box, and says whether it could. `leaving`: there is no staying, so also what cannot be sent yet. */
export type SaveBox = (leaving?: boolean) => boolean;

/**
 * The boxes open in the viewer with words or pictures not saved yet. Each saves its own and says whether it could: before
 * the viewer closes, goes to another file or sends, what was written is kept (CoordinatorFileViewer.tsx).
 */
export const UnsavedWords = createContext<Set<SaveBox> | null>(null);

export function useUnsavedWords(save: SaveBox): SaveBox {
  const boxes = useContext(UnsavedWords);
  const saves = useStable(save);
  useEffect(() => {
    boxes?.add(saves);
    return () => {
      boxes?.delete(saves);
    };
  }, [boxes, saves]);
  return saves;
}
