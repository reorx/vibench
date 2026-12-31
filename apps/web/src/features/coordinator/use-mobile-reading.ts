import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';
import { sync } from '@/app/runtime.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import type { ThreadEntry } from '@/lib/coordinator-thread.ts';
import type { MobileWork } from './use-mobile-work.ts';
import { useRechecks, useThreadRead } from './use-thread-read.ts';

function anchor(root: HTMLElement, seq: number) {
  return root.querySelector<HTMLElement>(`[data-anchor="${seq}"],[data-holds~="${seq}"]`);
}

/**
 * 「上次看到这里」 under the row holding entry `boundary`, put there again whenever `content` was drawn anew.
 * Called before useScrollAnchor: the marker has a height of its own, so it must stand where it goes before
 * the reader's place is measured.
 */
export function useLastReadMark(
  scroll: RefObject<HTMLElement | null>,
  boundary: number | null | undefined,
  content: unknown,
) {
  // Keep the marker in the flow between renders. Removing it in cleanup moves every
  // later anchor while useScrollAnchor is measuring it, once per unrelated update.
  const marker = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const node = boundary && scroll.current ? anchor(scroll.current, boundary) : null;
    if (node === marker.current) return;
    if (marker.current) delete marker.current.dataset.lastRead;
    if (node) node.dataset.lastRead = '';
    marker.current = node;
  }, [boundary, content, scroll]);
}

export function useMobileReading(
  scroll: RefObject<HTMLElement | null>,
  mobile: MobileWork | undefined,
  entries: readonly ThreadEntry[],
  /** Told once the pane was taken to where the user came for. */
  arrived: () => void,
) {
  const placed = useRef<number | null>(null);
  const requested = useRef<number | null>(null);
  const current = useRef(mobile);
  const reply = mobile?.reply;
  const boundary = mobile?.boundary;
  const initial = useRef(mobile?.explicit ? null : boundary);
  const seq = reply || (boundary && initial.current);
  const id = mobile?.summary.id;
  const retry = mobile?.retry;
  const covered = !!mobile?.layer;
  useLayoutEffect(() => {
    current.current = mobile;
  });
  useLayoutEffect(
    () => () => {
      placed.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    if (!id || !seq || !mobile || !entries.length || !scroll.current || seq < 1 || !Number.isSafeInteger(seq)) return;
    if (placed.current === seq || (mobile.unavailable && reply)) return;
    const root = scroll.current;
    const held = entries.find((entry) => entry.seq === seq);
    if (!held) {
      if (requested.current === seq || mobile.readFailure) return;
      requested.current = seq;
      void sync.coordinators.loadAt(id, seq).catch((error) => {
        requested.current = null;
        if (current.current?.reply === reply) mobile.setReadFailure('读不到这段进展，' + errorWords(error));
      });
      return;
    }
    const node = anchor(root, seq);
    if (reply && (held.kind !== 'router.turn_end' || !node?.querySelector('.reply'))) {
      mobile.setReadFailure('这里没有可读的 Coordinator 回复');
      return;
    }
    // A mark can be inside a row now hidden from the Thread (e.g. a direct talk).
    // Keep the latest page usable even if the exact old boundary is no longer drawn.
    placed.current = seq;
    if (!node) return;
    root.scrollTop += node.getBoundingClientRect().top - root.getBoundingClientRect().top - 20;
    arrived();
  }, [id, seq, reply, entries, retry, mobile, arrived, scroll]);

  // Reported while no panel covers the Thread, and once the opening position was taken.
  const placing = useRef(seq);
  useLayoutEffect(() => {
    placing.current = seq;
  });
  const { recheck, fire } = useRechecks();
  useEffect(fire, [covered, seq, fire]);
  useThreadRead(
    scroll,
    mobile && {
      id: mobile.summary.id,
      connected: mobile.connected,
      settledSeq: mobile.summary.settledReply?.seq ?? null,
      readSeq: mobile.summary.readSeq,
    },
    entries,
    {
      allowed: () => {
        const state = current.current;
        const at = placing.current;
        return !!state && !state.layer && (!at || placed.current === at || !!state.unavailable);
      },
      recheck,
    },
  );
}
