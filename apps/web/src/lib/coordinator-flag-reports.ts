import type { CoordinatorFlag } from './api/types.ts';
import { answerLost, reportFailure } from './coordinator-error.ts';

// The notes the user writes on Flags before reporting them as handled, and the reports on their way
// (kb/docs/coordinator/ui/02-work.md「报告 Flag 已处理」). They outlive the details and the sheet they are written in,
// and are gone with the page.

export interface FlagReport {
  note: string;
  sending: boolean;
  /** Why it did not go, until the note is changed or sent again. */
  failure: string | null;
}

export interface FlagReports {
  subscribe: (listener: () => void) => () => void;
  get: (coordinatorId: string, n: number) => FlagReport;
  write: (coordinatorId: string, n: number, note: string) => void;
  /** Whether it went. A press while one is on its way does nothing. */
  send: (coordinatorId: string, n: number) => Promise<boolean>;
  /** The Flags as read: one that is reported now had the message whose answer was lost. */
  settle: (coordinatorId: string, flags: readonly Pick<CoordinatorFlag, 'n' | 'reported'>[]) => void;
  clear: () => void;
}

interface Options {
  say: (coordinatorId: string, n: number, note: string, sendId: string) => Promise<unknown>;
  newId: () => string;
}

/** A report that did not go, or whose answer was lost: the same note goes again under the same `sendId`. */
interface Tried {
  note: string;
  sendId: string;
  lost: boolean;
}

const EMPTY: FlagReport = { note: '', sending: false, failure: null };

export function createFlagReports({ say, newId }: Options): FlagReports {
  let held = new Map<string, FlagReport>();
  let tried = new Map<string, Tried>();
  const listeners = new Set<() => void>();
  const keyOf = (id: string, n: number) => `${id}\u0000F${n}`;
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const put = (key: string, report: FlagReport) => {
    held.set(key, report);
    tell();
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: (id, n) => held.get(keyOf(id, n)) ?? EMPTY,
    write: (id, n, note) => {
      const key = keyOf(id, n);
      if (!held.get(key)?.sending) put(key, { ...EMPTY, note });
    },
    send: async (id, n) => {
      const key = keyOf(id, n);
      const { note, sending } = held.get(key) ?? EMPTY;
      if (sending) return false;
      const before = tried.get(key);
      const now: Tried = before?.note === note ? before : { note, sendId: newId(), lost: false };
      const attempts = tried.set(key, now);
      put(key, { note, sending: true, failure: null });
      try {
        await say(id, n, note, now.sendId);
      } catch (error) {
        now.lost ||= answerLost(error);
        // Signed out meanwhile: nothing of it is kept.
        if (attempts === tried) put(key, { note, sending: false, failure: reportFailure(error) });
        return false;
      }
      if (attempts === tried) {
        tried.delete(key);
        held.delete(key);
        tell();
      }
      return true;
    },
    settle: (id, flags) => {
      for (const { n, reported } of flags) {
        const key = keyOf(id, n);
        const before = tried.get(key);
        const report = held.get(key);
        if (!reported || !before || !report || report.sending) continue;
        tried.delete(key);
        put(key, { ...EMPTY, note: before.lost && report.note === before.note ? '' : report.note });
      }
    },
    clear: () => {
      held = new Map();
      tried = new Map();
      tell();
    },
  };
}
