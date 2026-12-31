import { MARK_LIMIT } from '@vibench/connection/mark-document';
import { type PageSays, readPageSaid, type ViewerSays, viewerSays } from '@vibench/connection/page-marks';
import { createContext, type ReactNode, type RefObject, useContext, useLayoutEffect } from 'react';
import { artifacts } from '@/app/runtime.ts';
import type { MarkedOn } from '@/lib/coordinator-marks.ts';
import { fileKind } from '@/lib/files.ts';
import { hostedPlan } from '@/lib/tunnel/preview.ts';
import type { SourceBundle, ViewedFile } from './source.ts';

// Where the user can mark a place of a file shown (kb/docs/coordinator/ui/02-work.md「标注」): the viewer of a Coordinator
// gives this to the files it shows (FileViewer.tsx, hosted-files.tsx), and keeps the marks (use-marking.ts). An issue's
// files are shown without it, and nothing of this is there.

/** The way to the marking script of a web page, in the frame it is shown in. */
export interface PagePort {
  frame: HTMLIFrameElement;
  tell: (said: ViewerSays) => void;
}

export interface Markable {
  /** A page is shown, or shown anew; null: no more. What it says goes to `heard`, with its frame. */
  page: (port: PagePort | null) => void;
  heard: (said: PageSays, frame: HTMLIFrameElement) => void;
  /** The marks of a picture, to stand beside it in the positioned element it is in. */
  over: (on: MarkedOn) => ReactNode;
}

export const Markable = createContext<Markable | undefined>(undefined);

/** Those the browser draws from an image of ours; an SVG is a drawing of its own (功能「不做的事」). */
export const isPicture = (mime: string) => /^image\/(?!svg)/i.test(mime);

/** A web page shown here with its scripts running: on the hosted page only within what is read there, on a sandbox site. */
export function isRunPage(file: Pick<ViewedFile, 'mime' | 'size'>): boolean {
  const { access } = artifacts;
  if (fileKind(file.mime) !== 'page') return false;
  return access.kind !== 'tunnel' || (access.sandbox !== undefined && hostedPlan(file) === 'page');
}

/** One larger than this comes without the marking script. */
export const isMarkablePage = (file: Pick<ViewedFile, 'mime' | 'size'>): boolean =>
  isRunPage(file) && file.size <= MARK_LIMIT;

/** The path of the file shown, as its marks name it; undefined: the main one. */
export const fileShown = (bundle: SourceBundle | undefined): string | undefined =>
  bundle && bundle.at !== bundle.tree.main.path ? bundle.at : undefined;

/** What stands over a picture for its marks; null where it takes none. */
export function useMarksOver(mime: string, file: string | undefined): ReactNode {
  const markable = useContext(Markable);
  return markable && isPicture(mime) ? markable.over({ file }) : null;
}

/** Goes on back when a step of a page's own took it (packages/connection page/history.ts). Whether that was what it said. */
export function goOnBack(said: PageSays): boolean {
  if (said.type !== 'steppedBack') return false;
  window.history.back();
  return true;
}

/** Brings what the page in a frame of ours says to the marks, and what they say to it. To be called as it has loaded. */
export function usePageMarks(frame: RefObject<HTMLIFrameElement | null>): () => void {
  const markable = useContext(Markable);
  const shown = () => {
    const { current } = frame;
    if (!markable || !current) return;
    // Its origin is opaque: there is none to name.
    markable.page({ frame: current, tell: (said) => current.contentWindow?.postMessage(viewerSays(said), '*') });
  };
  // Listening from before the page can run.
  useLayoutEffect(() => {
    if (!markable) return;
    const listen = (event: MessageEvent) => {
      const { current } = frame;
      if (event.source === null || event.source !== current?.contentWindow) return;
      const said = readPageSaid(event.data);
      if (said) markable.heard(said, current);
    };
    window.addEventListener('message', listen);
    shown();
    return () => {
      window.removeEventListener('message', listen);
      markable.page(null);
    };
  }, [markable]);
  return shown;
}
