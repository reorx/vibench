import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { type Blocker, useBlocker } from 'react-router';
import { unsavedEdits } from '@/app/runtime.ts';
import { useUnsavedEdit } from '@/app/use-unsaved-edit.ts';

// Leaving a prompt's or a template's page with changes not saved (prompts-pages spec, 一个提示词的页面):
// the page asks first, in place. Each editor on the page says whether it holds a change not saved
// (`onDirtyChange`, reported with `useReportDirty`), and the page's guard adds them up and holds the
// way out (`useLeaveGuard`).

/**
 * While a part of the page holds a change not saved (`report`, by the part's name), a way out of the
 * page within the app (a crumb, the top bar, the menu, the browser's back) is held until the user
 * answers the blocker: `reset` stays, `proceed` goes. Closing the tab or reloading gets the browser's
 * own question. The blocker asks what is reported at the moment the user goes, not what the page
 * last rendered: a click right after saving is let through. Saved while asked, the question goes
 * away and the user stays. `release` lets the next way out through at once: the page's own, once
 * what was changed is saved or deleted, before the editor has said so.
 */
export function useLeaveGuard(): {
  blocker: Blocker;
  release: () => void;
  report: (part: string, dirty: boolean) => void;
} {
  const parts = useRef(new Set<string>());
  const released = useRef(false);
  const [dirty, setDirty] = useState(false);
  const report = useCallback((part: string, next: boolean) => {
    if (next) parts.current.add(part);
    else parts.current.delete(part);
    setDirty(parts.current.size > 0);
  }, []);
  // Asks the ref, not `dirty`: a blocker function closed over the state would be registered anew
  // only after the next render's passive effects, so a click right after saving would still be held.
  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }) =>
        parts.current.size > 0 && !released.current && currentLocation.pathname !== nextLocation.pathname,
      [],
    ),
  );
  useUnsavedEdit('prompt', dirty);
  useEffect(() => {
    if (!dirty && blocker.state === 'blocked') blocker.reset();
  }, [dirty, blocker]);
  useEffect(() => {
    if (!dirty) return;
    // Not once the user was told what a reload loses, and reloads (lib/unsaved-edits.ts).
    const ask = (event: BeforeUnloadEvent) => {
      if (!unsavedEdits.letGo) event.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);
  return {
    blocker,
    report,
    release: () => {
      released.current = true;
    },
  };
}

/**
 * An editor says whether it holds a change not saved each time that changes, and that it holds none
 * once gone. Said as the change is committed, before the browser takes the next click.
 */
export function useReportDirty(dirty: boolean, onDirtyChange: ((dirty: boolean) => void) | undefined) {
  const tell = useEffectEvent((next: boolean) => onDirtyChange?.(next));
  useLayoutEffect(() => {
    tell(dirty);
  }, [dirty]);
  useLayoutEffect(() => () => tell(false), []);
}
