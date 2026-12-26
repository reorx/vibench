import { release } from '@/lib/coordinator-draft.ts';
import { useEffect, useSyncExternalStore, type SetStateAction } from 'react';
import type { DraftData } from '@/lib/form-dock.ts';

export type DraftHandle = ReturnType<typeof createDraftHandle>;
/** Construction has no effects: abandoned StrictMode renders own no resources. */
export function createDraftHandle(seed: DraftData) {
  let current = seed;
  let owners = 0;
  let disposal: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(updater: SetStateAction<DraftData>) {
      current = typeof updater === 'function' ? updater(current) : updater;
      for (const listener of listeners) listener();
    },
    watch(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    retain() {
      clearTimeout(disposal);
      owners++;
      return () => {
        if (--owners) return;
        disposal = setTimeout(() => {
          release(current.attachments);
        }, 0);
      };
    },
  };
}
export function useDraftField<K extends keyof DraftData>(
  handle: DraftHandle,
  key: K,
): [DraftData[K], (updater: SetStateAction<DraftData[K]>) => void] {
  const value = useSyncExternalStore(handle.watch, () => handle.get()[key]);
  return [
    value,
    (updater) =>
      handle.set((current) => ({
        ...current,
        [key]:
          typeof updater === 'function' ? (updater as (value: DraftData[K]) => DraftData[K])(current[key]) : updater,
      })),
  ];
}
export function useDraftOwner(handle: DraftHandle) {
  useEffect(() => handle.retain(), [handle]);
}
