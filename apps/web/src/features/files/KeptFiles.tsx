import { createContext, type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';
import { type KeptFile, showFile } from '@/lib/kept-files.ts';
import { Desk, type DeskNow } from './DeskView.tsx';
import { goOnBack, Markable } from './markable.ts';

// The files looked at in the viewer stay as they were left while another is shown
// (kb/plans/2026-12-30-artifact-switch/index.md): not taken down, which would load their pages and pictures anew, but
// out of sight, with nothing between them and the viewer. What a file hangs on the document or on the viewer by itself
// goes by `FileShown`.

/** Whether the file this is in can be seen. True where files are not kept. */
export const FileShown = createContext(true);

/** Shows the file `id` as `children`; the others stay as they were when they were shown last, `most` with this one. */
export function KeptFiles({ id, most, children }: { id: string; most: number; children: ReactNode }) {
  const [held, setHeld] = useState<readonly KeptFile[]>([]);
  const files = showFile(held, id, most);
  if (files !== held) setHeld(files);
  return files.map((file) => (
    <Kept key={file.id} shown={file.id === id}>
      {children}
    </Kept>
  ));
}

/**
 * Takes what a file out of sight says to the marks, and stands where its own were: the elements around stay. Its page
 * still has its steps in the browser's history.
 */
const NO_MARKS: Markable = { page: () => {}, heard: goOnBack, over: () => <></> };

function Kept({ shown, children }: { shown: boolean; children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  const desk = useContext(Desk);
  const markable = useContext(Markable);
  /**
   * As it was shown last. With or without a desk and marks it stays so out of sight, whatever the file shown has: the
   * page's frame stands elsewhere, or loads another address, with them and without.
   */
  const last = useRef({ children, desk: false, marks: false });
  useLayoutEffect(() => {
    if (shown) last.current = { children, desk: desk !== undefined, marks: markable !== undefined };
  });
  /** Its own, so that it does not take the place of the one shown. */
  const [noDesk] = useState<DeskNow>(() => ({
    look: 'off',
    zoom: () => {},
    hint: 'before',
    scroller: { current: null },
  }));
  // The keys go to the viewer from where the focus is, and the browser takes it off what is out of sight.
  useLayoutEffect(() => {
    if (!shown && layer.current!.contains(document.activeElement))
      layer.current!.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }, [shown]);
  const was = last.current;
  return (
    <div
      ref={layer}
      hidden={!shown}
      data-kept-hidden={shown ? undefined : ''}
      className="kept-file flex min-h-0 flex-1 flex-col"
    >
      <FileShown.Provider value={shown}>
        <Desk.Provider value={shown ? desk : was.desk ? noDesk : undefined}>
          <Markable.Provider value={shown ? markable : was.marks ? NO_MARKS : undefined}>
            {shown ? children : was.children}
          </Markable.Provider>
        </Desk.Provider>
      </FileShown.Provider>
    </div>
  );
}
