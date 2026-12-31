import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

/** Within this distance of the end, new entries and growth keep the pane at its end, unless a caller gives its own. */
const FOLLOW_PX = 160;

/**
 * Keeps a scroll container at its end: once the entries are first read, whenever a new one arrives
 * while the user is near the end (or it is the user's own message), while content grows under a user
 * who is near the end (prose rendered late, an entry opened), and while the container itself gets
 * shorter or taller under such a user (the keyboard on the session page). Reading further up is
 * left alone. `hold()` lets go of the end until the user scrolls back near it, for whatever takes
 * the pane elsewhere (finding an entry of the history). `settle()` takes the user to be at the end or not
 * by where the pane is now, for what the user opened or closed in it, which is no scroll. `following()` says
 * whether the pane is being kept at its end. `end()` goes there and stays, for what the user asked to see. `followPx` is how near counts as at the end.
 */
export function useFollowEnd(
  scroll: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  {
    loaded,
    lastId,
    ownLast,
    followPx = FOLLOW_PX,
  }: { loaded: boolean; lastId: number | undefined; ownLast: boolean; followPx?: number },
): { hold: () => void; settle: () => void; following: () => boolean; end: () => void } {
  const near = useRef(true);
  /** Where `toEnd` last put the pane: the browser tells of that scroll in the next frame, as of the user's own. */
  const placed = useRef<number | null>(null);

  // The pane itself changing height (the on-screen keyboard, the browser's bars, a narrower window) is
  // not the user scrolling: the scroll it causes leaves alone whether the user is at the end, and a
  // user who was there stays there.
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    let height = element.clientHeight;
    const resized = () => {
      if (element.clientHeight === height) return false;
      height = element.clientHeight;
      if (near.current) toEnd(element, placed);
      return true;
    };
    const update = () => {
      if (resized()) return;
      // Still where the follower put it: what came below since then is for the content's observer to follow.
      if (near.current && element.scrollTop === placed.current) return;
      near.current = element.scrollHeight - element.scrollTop - element.clientHeight <= followPx;
    };
    const observer = new ResizeObserver(resized);
    observer.observe(element);
    element.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, [scroll, followPx]);

  useEffect(() => {
    const grown = content.current;
    if (!grown) return;
    const observer = new ResizeObserver(() => {
      if (near.current) toEnd(scroll.current, placed);
    });
    observer.observe(grown);
    return () => observer.disconnect();
  }, [scroll, content]);

  // An Activity reconnects effects on return. Only a first load starts at the end.
  const began = useRef(false);
  useLayoutEffect(() => {
    if (!loaded) {
      began.current = false;
      return;
    }
    if (began.current && !near.current) return;
    began.current = true;
    near.current = true;
    toEnd(scroll.current, placed);
  }, [loaded, scroll]);

  const previous = useRef(lastId);
  useLayoutEffect(() => {
    const newOwn = ownLast && previous.current !== lastId;
    previous.current = lastId;
    if (lastId !== undefined && (near.current || newOwn)) {
      near.current = true;
      toEnd(scroll.current, placed);
    }
  }, [lastId, ownLast, scroll]);

  return useMemo(
    () => ({
      hold: () => {
        near.current = false;
      },
      following: () => near.current,
      end: () => {
        near.current = true;
        toEnd(scroll.current, placed);
      },
      settle: () => {
        const element = scroll.current;
        if (element) near.current = element.scrollHeight - element.scrollTop - element.clientHeight <= followPx;
      },
    }),
    [scroll, followPx],
  );
}

function toEnd(element: HTMLElement | null, placed: RefObject<number | null>) {
  if (!element) return;
  element.scrollTop = element.scrollHeight;
  placed.current = element.scrollTop;
}
