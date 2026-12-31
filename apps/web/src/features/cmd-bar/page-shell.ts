import { createContext, type RefObject, useContext, useEffect, useLayoutEffect, useState } from 'react';
import type { OpenOver, Recent } from '@/app/use-recent.ts';
import { useStable } from '@/features/coordinator/stable.ts';
import { PageCoveredContext } from '@/features/sidebar/viewer-layer.ts';

/** What the frame around every page of the new interface (PageShell.tsx) holds for them. */
export interface PageShellHandle {
  /** 新开一个 Coordinator over the page; closed, the focus goes back to `opener`. */
  start: (opener: HTMLElement | null, projectId?: string) => void;
  /** Puts the cursor in the page's own composer, for that project; false: the page has none for it. */
  composer: { here: ((projectId?: string) => boolean) | null };
  /** Closes what stands over the page, one by one. */
  layers: Set<(destination?: string | null) => void>;
  /** Where the user writes to a Coordinator. */
  writing: Writing;
  /** How each work page was left. */
  recent: Pick<Recent, 'over'>;
  kept: Map<string, string>;
  goBack: (id: string, sidebar?: boolean) => void;
  /** The Coordinator come back to from the switcher, and what stood over its page, until that page is there. */
  back: { id: string | null; held: unknown };
}

interface Writing {
  /** The Coordinator gone to in order to write to it, until its page is there. */
  to: string | null;
  /** Puts the cursor in the input of the work page that is there. */
  here: (() => void) | null;
}

export const PageShellContext = createContext<PageShellHandle | null>(null);

export function useStartDialog(): PageShellHandle['start'] {
  const shell = useContext(PageShellContext);
  return (opener, projectId) => shell?.start(opener, projectId);
}

/** 新开一个 Coordinator: in the composer the page has, or in the dialog over the page. */
export function useNewCoordinator(): PageShellHandle['start'] {
  const shell = useContext(PageShellContext);
  return (opener, projectId) => {
    if (!shell?.composer.here?.(projectId)) shell?.start(opener, projectId);
  };
}

/** For a page with a composer of its own, while it is there. */
export function usePageComposer(run: (projectId?: string) => boolean, on: boolean): void {
  const composer = useContext(PageShellContext)?.composer;
  const latest = useStable(run);
  useLayoutEffect(() => {
    if (!composer || !on) return;
    composer.here = latest;
    return () => {
      if (composer.here === latest) composer.here = null;
    };
  }, [composer, latest, on]);
}

/**
 * For a dialog of a page, while it is open: going somewhere from the command bar over it closes it too. Without
 * this it would stay over the place gone to, where that is on the same page.
 */
export function useClosedByJump(close: (destination?: string | null) => void, on = true): void {
  const layers = useContext(PageShellContext)?.layers;
  const latest = useStable(close);
  useLayoutEffect(() => {
    if (!layers || !on) return;
    layers.add(latest);
    return () => void layers.delete(latest);
  }, [layers, latest, on]);
}

/** Closes what stands over the page, for the sidebar's rows: a file stays open beside it otherwise. */
export function useCloseOver(): () => void {
  const layers = useContext(PageShellContext)?.layers;
  return useStable(() => {
    for (const close of [...(layers ?? [])]) close();
  });
}

/** For a work page: come to in order to write (⌘L), it has the cursor in its input, behind what is written there. */
export function useWrittenTo(id: string, field: RefObject<HTMLTextAreaElement | null>, covered: boolean): void {
  const writing = useContext(PageShellContext)?.writing;
  // The previous viewer or dialog can still make the sheet inert on the first render of the destination.
  // Keep its focus request until the layer is gone. A viewer of this page keeps focus itself.
  const leavingViewer = useContext(PageCoveredContext) && !covered;
  useEffect(() => {
    if (!writing || leavingViewer) return;
    const write = () => {
      if (covered) return;
      // Ended, it has no input.
      const input = field.current;
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(input.value.length, input.value.length);
    };
    if (writing.to === id) write();
    writing.to = null;
    writing.here = write;
    return () => {
      if (writing.here === write) writing.here = null;
    };
  }, [writing, id, field, covered, leavingViewer]);
}

/** For a work page: what stands over it that its address does not say, so that the switcher brings it back. */
export function useOpenOver(open: OpenOver | null): void {
  const recent = useContext(PageShellContext)?.recent;
  // Only as it changes: `held` is an object of the page's own.
  useEffect(() => recent?.over(open), [recent, open?.search, open?.held]);
  useEffect(() => () => recent?.over(null), [recent]);
}

/** For the work page of `id`, as it comes: what stood over it as it was left, where the user came back from the switcher. */
export function useBroughtBack<T>(id: string): T | null {
  const shell = useContext(PageShellContext);
  const [held] = useState(() => (shell?.back.id === id ? ((shell.back.held ?? null) as T | null) : null));
  useEffect(() => {
    if (shell) Object.assign(shell.back, { id: null, held: null });
  }, [shell]);
  return held;
}
