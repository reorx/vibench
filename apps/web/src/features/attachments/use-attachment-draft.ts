import { attachmentName, attachmentPlaceholder, uniqueAttachmentName } from '@vibench/connection/attachments';
import { uploads } from './uploads.ts';
import { largePhoto, measure, photoToSend } from '@/lib/photo.ts';
import { useState } from 'react';
import { createDraftHandle, useDraftField, useDraftOwner, type DraftHandle } from '@/features/form-dock/draft-handle.ts';
import { seedDraft } from '@/lib/form-dock.ts';
import { api, hosted } from '@/app/runtime.ts';
import type { AttachmentUpload, IssueAttachment } from '@/lib/api/types.ts';
import {
  type AttachmentPlace,
  ISSUE_PLACE,
  type KeptAttachment,
  keptAttachments,
  planAdditions,
  uploadFailure,
} from '@/lib/attachments.ts';
import { localId } from '@/lib/local-id.ts';

// The attachments of the issue form (kb/plans/2026-11-04-issue-attachments.md「附件区域」): the
// issue's own, and the files added here, each uploaded as soon as it is added. Nothing changes on
// the issue until the form is saved with `ids()`. The user's words to a Coordinator take files the
// same way, held in that Coordinator's draft (lib/coordinator-draft.ts) and sent with the words.

export { type KeptAttachment, keptAttachments };

/** One tile of the form's attachments. */
export interface DraftAttachment {
  /** Stable while the form is open: the attachment's id, or one made here for a file added. */
  key: string;
  name: string;
  /** The server's for one it has; the browser's guess for a file still uploading. */
  mime: string;
  size: number;
  status: 'saved' | 'uploading' | 'failed' | 'done';
  /** The issue's own (ii_…). */
  saved?: IssueAttachment;
  /** What the server holds for a file added here (upl_…). */
  upload?: AttachmentUpload;
  /** A file added on this page, and its address in this page for a thumbnail. */
  file?: File;
  url?: string;
  /** Why its upload failed. */
  error?: string;
  uploadedAt?: number;
  progress?: number;
  held?: 'queue' | 'connection';
  original?: File;
}

export interface AttachmentDraft {
  items: DraftAttachment[];
  /** Adds the files that can be, uploading each; their names (for the placeholders) and the ones refused, with why. */
  add: (files: File[]) => { names: string[]; refused: { name: string; reason: string }[] };
  useOriginal: (key: string) => void;
  retry: (key: string) => void;
  /** Takes one out; its name, for its placeholders to go too. */
  remove: (key: string) => string | undefined;
  /** What the issue is saved with: its own kept and the uploads done, in order. */
  ids: () => string[];
  uploading: boolean;
  failed: boolean;
  /** What a reload hands over. */
  kept: () => KeptAttachment[];
}

export function useAttachmentDraft(own: IssueAttachment[], handedOver?: KeptAttachment[], shared?: DraftHandle): AttachmentDraft {
  const [local] = useState(() => createDraftHandle({ ...seedDraft(), attachments: handedOver ? handedOver.map(kept => fromKept(kept, own)) : own.map(fromSaved) }));
  const handle = shared ?? local;
  useDraftOwner(handle);
  const [items, setItems] = useDraftField(handle, 'attachments');
  return attachmentDraft(items, {
    get: () => handle.get().attachments,
    set: setItems,
    editText: (change) =>
      handle.set((d) => ({ ...d, input: { ...d.input, description: change(d.input.description) } })),
  });
}

/** Where a draft's attachments are kept: read now, and changed from what they are when the change lands. */
export interface AttachmentItems {
  get: () => readonly DraftAttachment[];
  set: (change: (current: DraftAttachment[]) => DraftAttachment[]) => void;
  editText?: (change: (text: string) => string) => void;
  /** Names reserved for files that may come back. */
  reserved?: () => readonly string[];
}

/**
 * The draft's attachments as `items` has them, changed through `store`: an upload landing after the
 * page that started it is gone still writes there. `place` says where they go, for the words.
 */
export function attachmentDraft(
  items: readonly DraftAttachment[],
  store: AttachmentItems,
  place: AttachmentPlace = ISSUE_PLACE,
): AttachmentDraft {
  const patch = (key: string, change: Partial<DraftAttachment>) =>
    store.set((current) => current.map((item) => (item.key === key ? { ...item, ...change } : item)));

  // Insert a placeholder immediately. If conversion changes the extension, change only that
  // placeholder in the live draft (it may have been edited or removed during decoding).
  const replace = (key: string, file: File, original?: File) => {
    const item = store.get().find((i) => i.key === key)!;
    const taken = [
      ...store
        .get()
        .filter((i) => i.key !== key)
        .map((i) => i.name),
      ...(store.reserved?.() ?? []),
    ];
    const name = uniqueAttachmentName(attachmentName(file.name), taken);
    if (name !== item.name)
      store.editText?.((text) => text.replaceAll(attachmentPlaceholder(item.name), () => attachmentPlaceholder(name)));
    if (item.url) URL.revokeObjectURL(item.url);
    patch(key, {
      file,
      original,
      name,
      mime: file.type,
      size: file.size,
      url: URL.createObjectURL(file),
      status: 'uploading',
      upload: undefined,
      uploadedAt: undefined,
      error: undefined,
    });
    return name;
  };

  const upload = (key: string, file: File, name: string, shrink = false) => {
    let ready: Promise<{ width: number | null; height: number | null }> | undefined;
    const prepare = async (signal: AbortSignal) => {
      if (shrink && hosted.connection && largePhoto(file)) {
        const photo = await photoToSend(file);
        signal.throwIfAborted();
        if (photo.from) {
          name = replace(key, photo.file, file);
          file = photo.file;
        } else patch(key, { url: URL.createObjectURL(file) });
      }
      return measure(file);
    };
    void uploads
      .run(
        key,
        async (signal, onProgress) => {
          const size = await (ready ??= prepare(signal));
          signal.throwIfAborted();
          return api.uploadAttachment(file, { name, ...size }, { signal, onProgress });
        },
        (held) => patch(key, { held, status: 'uploading', error: undefined }),
      )
      .then(
        (done) =>
          patch(key, { status: 'done', uploadedAt: Date.now(), upload: done, mime: done.mime, size: done.size }),
        (error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          patch(key, { status: 'failed', held: undefined, error: uploadFailure(error, place) });
        },
      );
  };

  return {
    // As it is: the same array while nothing changed.
    items: items as DraftAttachment[],
    add: (files) => {
      const current = store.get();
      const plan = planAdditions(
        files,
        [...current.map((item) => item.name), ...(store.reserved?.() ?? [])],
        current.length,
        place,
      );
      const added = plan.accepted.map(({ file, name }) => ({
        key: `local-${localId()}`,
        name,
        mime: file.type || 'application/octet-stream',
        size: file.size,
        status: 'uploading' as const,
        file,
        url:
          file.type.startsWith('image/') && !(hosted.connection && largePhoto(file))
            ? URL.createObjectURL(file)
            : undefined,
      }));
      store.set((now) => [...now, ...added]);
      for (const item of added) upload(item.key, item.file, item.name, true);
      return {
        names: added.map((item) => item.name),
        refused: plan.refused.map(({ file, reason }) => ({ name: file.name, reason })),
      };
    },
    useOriginal: (key) => {
      const item = store.get().find((i) => i.key === key);
      if (item?.original && item.status === 'done') upload(key, item.original, replace(key, item.original));
    },
    retry: (key) => {
      const item = store.get().find((held) => held.key === key);
      if (item?.file && item.status === 'failed') upload(key, item.file, item.name);
    },
    remove: (key) => {
      const item = store.get().find((held) => held.key === key);
      if (!item) return undefined;
      uploads.cancel(key);
      if (item.url) URL.revokeObjectURL(item.url);
      store.set((now) => now.filter((held) => held.key !== key));
      return item.name;
    },
    ids: () =>
      items.flatMap((item) =>
        item.saved ? [item.saved.id] : item.upload && item.status === 'done' ? [item.upload.id] : [],
      ),
    uploading: items.some((item) => item.status === 'uploading'),
    failed: items.some((item) => item.status === 'failed'),
    kept: () =>
      items.flatMap((item) => {
        const held = item.saved ?? (item.status === 'done' ? item.upload : undefined);
        if (!held) return [];
        const { id, name, mime, size, width, height } = held;
        return [{ id, name, mime, size, width, height }];
      }),
  };
}

function fromSaved(saved: IssueAttachment): DraftAttachment {
  return { key: saved.id, name: saved.name, mime: saved.mime, size: saved.size, status: 'saved', saved };
}

/** An attachment a reload handed over: the issue's own as it has it, an upload as it was done. */
function fromKept(kept: KeptAttachment, own: IssueAttachment[]): DraftAttachment {
  const saved = own.find((attachment) => attachment.id === kept.id);
  if (saved) return fromSaved(saved);
  return { key: kept.id, name: kept.name, mime: kept.mime, size: kept.size, status: 'done', upload: kept };
}
