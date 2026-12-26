import { useState, useSyncExternalStore } from 'react';
import { MESSAGE_PLACE } from '../../lib/attachments.ts';
import { type ComposerDraft, createDraftStore, type DraftStore } from '../../lib/coordinator-draft.ts';
import type { Outbox } from '../../lib/coordinator-outbox.ts';
import { type AttachmentDraft, attachmentDraft } from '../attachments/use-attachment-draft.ts';

/**
 * The Coordinators' drafts for whoever renders the work page: one store for as long as the owner lives.
 * Put the owner above whatever unmounts as the user goes between Coordinators and the home page. The
 * owner is not redrawn as a draft changes: each input reads its own (`useDraft`).
 */
export function useDraftStore(shared?: DraftStore): DraftStore {
  const [store] = useState(() => shared ?? createDraftStore());
  return store;
}

/**
 * One draft of the store, redrawing only the component that reads it as it changes: a key typed in an input
 * redraws that input, not the page around it. The store gives the same object while the draft is unchanged.
 */
export function useDraft(store: DraftStore, key: string): ComposerDraft {
  return useSyncExternalStore(store.subscribe, () => store.get(key));
}

/**
 * The files of the draft under `key`, changed in the store: an upload landing after its input is gone still writes
 * there. The files of messages on their way (`outbox`) keep their names: they may be put back in this draft.
 */
export function draftFiles(store: DraftStore, key: string, draft: ComposerDraft, outbox?: Outbox): AttachmentDraft {
  return attachmentDraft(
    draft.attachments,
    {
      get: () => store.get(key).attachments,
      set: (change) => store.attach(key, change),
      editText: (change) => store.edit(key, change(store.get(key).text)),
      reserved: () => outbox?.rows(key).flatMap((row) => row.attachments.map((item) => item.name)) ?? [],
    },
    MESSAGE_PLACE,
  );
}
