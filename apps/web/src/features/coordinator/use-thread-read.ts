import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sync } from '@/app/runtime.ts';
import { visibleArea } from '@/components/visible-area.ts';
import { readThrough } from '@/lib/coordinator-mobile.ts';
import type { ThreadEntry } from '@/lib/coordinator-thread.ts';
import { marksNear } from './near-blocks.ts';

// How far the user has read a Coordinator's Thread, reported to the server (`PUT …/read`) for every
// browser to share. The phone and the desktop report alike; only when they may differs: the phone while
// no panel covers the Thread (use-mobile-reading.ts), the desktop while the user is there
// (use-desktop-reading.ts, lib/user-presence.ts).

const INTERVAL = 250;

/** What a page gives the Thread so that reading is reported. Absent: nothing is reported (stories, display only). */
export interface ReadMark {
  id: string;
  /** The push channel is open. */
  connected: boolean;
  /** The settled reply and the mark as last known: a change in either asks for another look. */
  settledSeq: number | null;
  readSeq: number | null;
}

/** Asking for another look at the caller's own moments: `recheck` subscribes the look, `fire` asks. */
export interface Rechecks {
  recheck: (run: () => void) => () => void;
  fire: () => void;
}

export function useRechecks(): Rechecks {
  const [hub] = useState<Rechecks>(() => {
    const runs = new Set<() => void>();
    return {
      recheck: (run) => {
        runs.add(run);
        return () => void runs.delete(run);
      },
      fire: () => {
        for (const run of [...runs]) run();
      },
    };
  });
  return hub;
}

/**
 * Count actual rendered messages. A sliver at the edge or a message behind an overlay is not readable. Only the
 * blocks near the view are looked at (near-blocks.ts).
 */
export function readable(root: HTMLElement, candidate?: number) {
  const view = root.getBoundingClientRect();
  const { top, bottom } = view;
  const seen = visibleArea();
  const visible: number[] = [];
  for (const node of marksNear(root, view)) {
    const seq = Number(node.dataset.anchor);
    const message = seq === candidate ? node.querySelector<HTMLElement>('.reply') : node;
    if (!message) continue;
    const rect = message.getBoundingClientRect();
    const from = Math.max(top, rect.top, seen.top);
    const to = Math.min(bottom, rect.bottom, seen.bottom);
    if (!rect.height || to - from < Math.min(32, rect.height * 0.75)) continue;
    if (message.contains(document.elementFromPoint(rect.left + rect.width / 2, (from + to) / 2))) visible.push(seq);
  }
  return visible;
}

function newest(entries: readonly ThreadEntry[]): number {
  let seq = 0;
  for (const entry of entries) if (entry.seq > seq) seq = entry.seq;
  return seq;
}

/**
 * Reports how far the user has read: the messages actually readable in `scroll`, while `allowed()` holds.
 * `retry`: a position whose report failed is not sent again until the position moves on, the push channel
 * reconnects, or this fires (the user came back); without it a failure is tried again at the next look.
 */
export function useThreadRead(
  scroll: RefObject<HTMLElement | null>,
  mark: ReadMark | undefined,
  entries: readonly ThreadEntry[],
  options: {
    allowed: () => boolean;
    recheck?: (run: () => void) => () => void;
    retry?: (run: () => void) => () => void;
  },
): void {
  const current = useRef({ mark, entries, allowed: options.allowed });
  const inFlight = useRef(false);
  useLayoutEffect(() => {
    current.current = { mark, entries, allowed: options.allowed };
  });

  const notify = useRef<(() => void) | null>(null);
  useEffect(() => {
    notify.current?.();
  }, [entries, mark?.settledSeq, mark?.readSeq]);

  const id = mark?.id;
  const connected = !!mark?.connected;
  const recheck = options.recheck;
  const retry = options.retry;
  // Recheck the current viewport and the latest candidate at dispatch, never a stale list of visible ids.
  useEffect(() => {
    const root = scroll.current;
    if (!id || !root || !connected) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    let failed = 0;
    const schedule = () => {
      if (!alive || timer || document.visibilityState !== 'visible') return;
      timer = setTimeout(report, INTERVAL);
    };
    const report = () => {
      timer = undefined;
      const state = current.current;
      const summary = sync.coordinators.detail(id)?.detail.summary;
      if (!summary || !state.mark?.connected || document.visibilityState !== 'visible' || !state.allowed()) return;
      if (inFlight.current) {
        schedule();
        return;
      }
      // Nothing drawn is newer than the mark: no need to measure every message.
      if (newest(state.entries) <= (summary.readSeq ?? 0)) return;
      const through = readThrough(summary, readable(root, summary.settledReply?.seq), true, false);
      if (through === null || through <= failed) return;
      inFlight.current = true;
      void sync.coordinators.markRead(id, through).then(
        () => {
          inFlight.current = false;
          schedule();
        },
        () => {
          inFlight.current = false;
          if (retry) failed = through;
        },
      );
    };
    notify.current = schedule;
    const unsubscribe = recheck?.(schedule);
    const unretry = retry?.(() => {
      failed = 0;
      schedule();
    });
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    if (root.firstElementChild) observer.observe(root.firstElementChild);
    document.addEventListener('visibilitychange', schedule);
    root.addEventListener('scroll', schedule);
    schedule();
    return () => {
      alive = false;
      notify.current = null;
      unsubscribe?.();
      unretry?.();
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      root.removeEventListener('scroll', schedule);
    };
  }, [id, connected, scroll, recheck, retry]);
}
