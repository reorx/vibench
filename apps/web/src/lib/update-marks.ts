import type { UpdateMarks } from './update-view.ts';

// What this browser has answered and seen of updates (kb/plans/2026-12-23-in-app-update/pages.md W10): one record in
// localStorage, so that the other tabs follow (the `storage` event). It says nothing about the host.

export const UPDATE_MARKS_KEY = 'vibench.update.v1';

/** The versions whose card was put away are kept a while: a withdrawn version brings the one before back. */
const KEEP = 8;

const NONE: UpdateMarks = { asked: null, dismissed: [], seen: null, shut: null };

export interface UpdateMarkStore {
  readonly marks: UpdateMarks;
  /** For useSyncExternalStore. */
  watch: (listener: () => void) => () => void;
  /** 以后再说, or the restart: `key` is `askKey` of what was asked. */
  answered(key: string): void;
  dismissed(version: string): void;
  seen(version: string): void;
  /** `here`: only in this tab, until it is loaded again. */
  shut(run: string, here?: boolean): void;
  /** The browser's `storage` event. */
  follow(event: Pick<StorageEvent, 'key'>): void;
  /** For the stories: as a browser that has seen nothing. */
  reset(): void;
}

/** `storage` is reached for each time: only that may throw where the browser forbids it. */
export function createUpdateMarks(storage: () => Pick<Storage, 'getItem' | 'setItem'> | undefined): UpdateMarkStore {
  const listeners = new Set<() => void>();
  let shutHere: string | null = null;
  const read = (): UpdateMarks => {
    try {
      return parsed(storage()?.getItem(UPDATE_MARKS_KEY) ?? null);
    } catch {
      return NONE;
    }
  };
  let kept = read();
  let marks = kept;
  const tell = () => {
    marks = shutHere === null ? kept : { ...kept, shut: shutHere };
    for (const listener of listeners) listener();
  };
  const set = (changes: Partial<UpdateMarks>) => {
    kept = { ...kept, ...changes };
    try {
      storage()?.setItem(UPDATE_MARKS_KEY, JSON.stringify(kept));
    } catch {
      // Without storage it holds in this tab only.
    }
    tell();
  };
  return {
    get marks() {
      return marks;
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    answered: (key) => set({ asked: key }),
    dismissed: (version) => {
      const others = kept.dismissed.filter((other) => other !== version);
      set({ dismissed: [version, ...others].slice(0, KEEP), seen: version });
    },
    seen: (version) => {
      if (kept.seen !== version) set({ seen: version });
    },
    shut: (run, here = false) => {
      if (!here) return set({ shut: run });
      shutHere = run;
      tell();
    },
    follow: ({ key }) => {
      if (key !== null && key !== UPDATE_MARKS_KEY) return;
      kept = read();
      tell();
    },
    reset: () => {
      shutHere = null;
      kept = read();
      tell();
    },
  };
}

function parsed(text: string | null): UpdateMarks {
  if (text === null) return NONE;
  let value: Partial<Record<keyof UpdateMarks, unknown>> | null;
  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    return NONE;
  }
  const word = (held: unknown) => (typeof held === 'string' ? held : null);
  const { asked, dismissed, seen, shut } = value ?? {};
  return {
    asked: word(asked),
    dismissed: Array.isArray(dismissed) ? dismissed.filter((version) => typeof version === 'string') : [],
    seen: word(seen),
    shut: word(shut),
  };
}
