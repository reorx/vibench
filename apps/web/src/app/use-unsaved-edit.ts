import { useLayoutEffect, useSyncExternalStore } from 'react';
import type { Unsaved } from '@/lib/update-view.ts';
import { unsavedEdits } from './runtime.ts';

/**
 * Says that the page holds something a reload would lose, while `dirty` (lib/unsaved-edits.ts): an update of Vibench
 * then asks for it to be saved, and does not reload this page by itself. For whatever is not handed over across a
 * reload (kb/docs/web/data.md「刷新前的草稿交接」). A field to fill in once more, such as a code or a key, does not count.
 */
export function useUnsavedEdit(kind: Unsaved, dirty: boolean): void {
  useLayoutEffect(() => (dirty ? unsavedEdits.hold(kind) : undefined), [kind, dirty]);
}

export const useUnsaved = (): Unsaved | undefined =>
  useSyncExternalStore(unsavedEdits.watch, () => unsavedEdits.current);
