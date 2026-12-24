import type { Unsaved } from './update-view.ts';

// The edits a reload does not bring back (kb/docs/web/data.md「刷新前的草稿交接」, 「不交接」), said in one place by
// whatever holds one (app/use-unsaved-edit.ts): an update and the hosted page's change of version ask it before they
// reload the page (kb/plans/2026-12-23-in-app-update/pages.md W8).

export interface UnsavedEdits {
  /** edit when there are both; undefined when a reload loses nothing. */
  readonly current: Unsaved | undefined;
  /** For useSyncExternalStore. */
  watch: (listener: () => void) => () => void;
  /** Returns what ends it: saved, given up or gone from the page. */
  hold(kind: Unsaved): () => void;
  /** The user was told what is lost and reloads all the same: the browser does not ask once more. */
  readonly letGo: boolean;
  release(): void;
}

export function createUnsavedEdits(): UnsavedEdits {
  const held = new Set<{ kind: Unsaved }>();
  const listeners = new Set<() => void>();
  let letGo = false;
  const tell = () => {
    for (const listener of listeners) listener();
  };
  return {
    get current() {
      const kinds = new Set([...held].map(({ kind }) => kind));
      return kinds.has('edit') ? 'edit' : kinds.has('prompt') ? 'prompt' : undefined;
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hold: (kind) => {
      const edit = { kind };
      held.add(edit);
      tell();
      return () => {
        if (held.delete(edit)) tell();
      };
    },
    get letGo() {
      return letGo;
    },
    release: () => {
      letGo = true;
    },
  };
}
