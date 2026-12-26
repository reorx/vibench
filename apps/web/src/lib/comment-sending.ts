import { attachmentName, uniqueAttachmentName } from '@vibench/connection/attachments';
import { ApiError } from './api/client.ts';
import type { CoordinatorMessageInput } from './api/types.ts';
import type { DraftPicture } from './comment-pictures.ts';
import { commentPictures, commentRefs, type Going } from './coordinator-annotations.ts';
import { answerLost, PictureNotSent } from './coordinator-error.ts';

// What was done with the files of the viewer, sent as one message of the user's to the Router
// (kb/plans/2026-12-23-viewer-annotation/index.md 功能 5): the pictures are uploaded first, and unless all of them are
// there nothing goes. Pressed again after a failure, what was uploaded is used again, and a message the host may have
// got goes under the same `sendId`, so that it is written once.

type Meta = Pick<DraftPicture, 'name' | 'width' | 'height'>;

export interface CommentSenderOptions<Entry> {
  /** Undefined when this browser no longer has it. */
  read: (coordinatorId: string, picture: DraftPicture) => Promise<Blob | undefined>;
  upload: (picture: Blob, meta: Meta, taken: readonly string[]) => Promise<{ id: string; name?: string }>;
  say: (
    coordinatorId: string,
    attachments: string[],
    target: Pick<CoordinatorMessageInput, 'refs' | 'review' | 'sendId'>,
  ) => Promise<Entry>;
  newId: () => string;
}

/** What did not go, and how far it got. */
interface Tried {
  /** What it said. */
  print: string;
  sendId: string;
  /** By the picture. */
  uploads: Map<string, { id: string; name: string }>;
  /** The host may have it: its uploads are that message's then. */
  left: boolean;
}

export function createCommentSender<Entry>({ read, upload, say, newId }: CommentSenderOptions<Entry>) {
  const tried = new Map<string, Tried>();

  /** The uploads of these pictures, in their order; those there already are not uploaded again. */
  const uploaded = async (id: string, pictures: readonly DraftPicture[], uploads: Tried['uploads']) => {
    const taken = pictures.flatMap((picture) => uploads.get(picture.id)?.name ?? []);
    for (const picture of pictures) {
      if (uploads.has(picture.id)) continue;
      const { width, height } = picture;
      const bytes = await read(id, picture).catch((error: unknown) => {
        throw new PictureNotSent(`图片 ${picture.name} 没读出来，${reason(error)}`, error);
      });
      if (!bytes) throw new PictureNotSent(`图片 ${picture.name} 在这个浏览器里找不到了，去掉它才能发`);
      const name = uniqueAttachmentName(attachmentName(picture.name), taken);
      const held = await upload(bytes, { name, width, height }, taken).catch((error: unknown) => {
        throw new PictureNotSent(`图片 ${picture.name} 没传成，${reason(error)}`, error);
      });
      taken.push(held.name ?? name);
      uploads.set(picture.id, { id: held.id, name: held.name ?? name });
    }
    return pictures.map((picture) => uploads.get(picture.id)!.id);
  };

  return async (id: string, going: readonly Going[]): Promise<Entry> => {
    const refs = commentRefs(going);
    const review = going.flatMap(({ artifact, verdict }) => (verdict ? [{ artifact, verdict }] : []));
    const pictures = commentPictures(going);
    const print = JSON.stringify([refs, review, pictures.map((picture) => picture.id)]);
    const before = tried.get(id);
    const again = before?.print === print;
    const now: Tried = {
      print,
      sendId: again ? before.sendId : newId(),
      uploads: before && (again || !before.left) ? before.uploads : new Map(),
      left: again && before.left,
    };
    tried.set(id, now);
    const attachments = await uploaded(id, pictures, now.uploads);
    const entry = await say(id, attachments, {
      ...(refs.length > 0 && { refs }),
      ...(review.length > 0 && { review }),
      sendId: now.sendId,
    }).catch((error: unknown) => {
      if (answerLost(error)) now.left = true;
      // The host kept them for a day only.
      if (error instanceof ApiError && error.code === 'attachments_invalid') now.uploads.clear();
      throw error;
    });
    tried.delete(id);
    return entry;
  };
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/。$/, '');
