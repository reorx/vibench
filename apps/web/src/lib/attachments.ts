import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_PER_ISSUE,
  attachmentName,
  attachmentPlaceholder,
  findPlaceholders,
  uniqueAttachmentName,
} from '@vibench/connection/attachments';
import { ApiError } from './api/client.ts';
import type { FileRef, IssueAttachment } from './api/types.ts';
import { formatFull } from './format.ts';
import { isIos } from './push-support.ts';

// Issue attachments in the description (kb/plans/2026-11-04-issue-attachments.md): what a paste
// brings, which files can be added and under what names, where their placeholders go and how they
// leave the text, and how a description reads with them. The names and placeholders follow
// @vibench/connection/attachments, as the server does. What the user wrote stays as it was, apart
// from the placeholders put in or taken out.

// Share a counter across inputs on this page, even when one message has already been sent.
// planAdditions still checks the actual draft, including restored and explicitly named files.
const pageImages = { stamp: '', count: 0 };
/** Of the long texts pasted as files. */
const pageTexts = { stamp: '', count: 0 };

type Sequence = typeof pageImages;

/** The iOS picker doesn't distinguish taking a photo from picking a JPEG of the same name.
 * Limit the guess to its generic camera names. Drops and existing attachments never come here. */
export function pickedAttachments(
  files: File[],
  device: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>,
  sequence = pageImages,
): File[] {
  if (!isIos(device.userAgent, device.maxTouchPoints)) return files;
  return timestampImages(files, sequence, (file) =>
    file.type === 'image/jpeg' ? /^image\.(jpe?g)$/.exec(file.name)?.[1] : undefined,
  );
}

/** Only generic clipboard images. A real file can itself be called image.png (e.g. Finder below). */
function clipboardImageExtension(file: File): string | undefined {
  const match = /^(?:image|blob)(?:\.(png|jpe?g|gif|webp|avif|heic|heif|bmp|tiff?|svg))?$/i.exec(file.name);
  if (!match && file.name !== '') return undefined;
  if (file.type && !file.type.startsWith('image/')) return undefined;
  if (match?.[1]) return match[1];
  if (file.type === 'image/jpeg') return 'jpg';
  if (file.type === 'image/svg+xml') return 'svg';
  return /^image\/(\w+)$/.exec(file.type)?.[1];
}

/**
 * The files a paste brings to attach, or none for a paste of text. A screenshot, a browser's 复制图片
 * and a file copied in Finder bring files without one of plain text or html; a rich copy (Excel,
 * Word, Keynote) brings text, html and an image of it together, and pastes as text.
 */
export function classifyPaste(data: Pick<DataTransfer, 'files' | 'types'>, sequence = pageImages): File[] {
  const files = Array.from(data.files);
  if (files.length === 0) return [];
  // Finder supplies the file name as plain text. Keep it even for a file named image.png.
  if (data.types.includes('text/plain')) return data.types.includes('text/html') ? [] : files;
  return timestampImages(files, sequence, clipboardImageExtension);
}

function timestampImages(
  files: File[],
  sequence: Sequence,
  automaticExtension: (file: File) => string | undefined,
): File[] {
  const stamp = stampNow();
  return files.map((file) => {
    const extension = automaticExtension(file);
    if (!extension) return file;
    const name = `image-${numbered(stamp, sequence)}.${extension}`;
    return new File([file], name, { type: file.type, lastModified: file.lastModified });
  });
}

const stampNow = () => formatFull(new Date().toISOString()).replace(/[-:]/g, '').replace(' ', '-');

/** The time in a name, with a number after it from the second one of the same second on. */
function numbered(stamp: string, sequence: Sequence): string {
  if (sequence.stamp !== stamp) {
    sequence.stamp = stamp;
    sequence.count = 0;
  }
  const n = ++sequence.count;
  return n === 1 ? stamp : `${stamp}-${n}`;
}

/** From either of these on, a pasted text is asked about: put in as a file or as words. */
export const ASK_PASTE = { chars: 1000, lines: 20 };

export interface LongPaste {
  /** Its line ends as a textarea has them. */
  text: string;
  /** Without the empty ones at the end. */
  lines: number;
  /** Code points. */
  chars: number;
}

/**
 * The text of a paste long enough to be asked about, or null: a short one, and one that could not be a file beside
 * the `held` attachments there are, is put in as words. A paste that brings files (classifyPaste) is not one of text.
 */
export function longPaste(data: Pick<DataTransfer, 'getData'>, held: number): LongPaste | null {
  const text = data.getData('text/plain').replace(/\r\n?/g, '\n');
  if (held >= ATTACHMENTS_PER_ISSUE || !fitsFile(text)) return null;
  const lines = text.trimEnd().split('\n').length;
  // No shorter in code units than in code points: most pastes need no counting.
  if (lines < ASK_PASTE.lines && text.length < ASK_PASTE.chars) return null;
  let chars = 0;
  for (const _ of text) chars++;
  return lines < ASK_PASTE.lines && chars < ASK_PASTE.chars ? null : { text, lines, chars };
}

/** A code unit takes one to three bytes. */
const fitsFile = (text: string) =>
  text.length * 3 <= ATTACHMENT_MAX_BYTES ||
  (text.length <= ATTACHMENT_MAX_BYTES && new Blob([text]).size <= ATTACHMENT_MAX_BYTES);

/** That text as a file, named by when it was pasted. */
export function pastedFile(text: string, sequence = pageTexts): File {
  return new File([text], `paste-${numbered(stampNow(), sequence)}.txt`, { type: 'text/plain' });
}

/**
 * Where files are attached and what is said about them there: an issue's description, saved with the
 * issue, or the user's words to a Coordinator, sent with them (coordinator-interactions.md「附件（9b）」).
 * The rules are the same; only the words differ.
 */
export interface AttachmentPlace {
  /** Why a file past the most there can be was not added. */
  tooMany: string;
  /** Why an upload failed when the account holds too many not yet saved or sent (429 upload_limit). */
  uploadLimit: string;
  /** The tile's button that puts the placeholder of a file the text does not refer to in. */
  insert: string;
  /** The tile's note for a file the text does not refer to. */
  loose: string;
  /** A file added here, large: what it is. */
  unsaved: string;
  /** Over the server's refusal of the list (409 attachments_invalid). */
  fault: string;
}

export const ISSUE_PLACE: AttachmentPlace = {
  tooMany: `一个 Issue 最多 ${ATTACHMENTS_PER_ISSUE} 个附件`,
  uploadLimit: '传过还没保存的附件太多（删掉的也算），保存 Issue 后再加，或过一天再试',
  insert: '插入到描述',
  loose: '未在描述中引用',
  unsaved: '还没有保存的附件',
  fault: '附件没有保存',
};

/** The server takes as many with one message as an issue holds (coordinator-files.ts ATTACHMENTS_PER_MESSAGE). */
export const MESSAGE_PLACE: AttachmentPlace = {
  tooMany: `一句话最多 ${ATTACHMENTS_PER_ISSUE} 个附件`,
  uploadLimit: '传过还没发出的附件太多（删掉的也算），发出后再加，或过一天再试',
  insert: '插入到消息',
  loose: '未在消息中引用',
  unsaved: '还没有发出的附件',
  fault: '附件没有发出',
};

export interface Addition<F> {
  file: F;
  /** Its name among the issue's attachments, which its placeholder uses. */
  name: string;
}

/**
 * Which of `files` can be added, each under a name that is safe and not `taken` (nor another's of the
 * same batch), and why the others cannot: over the size limit, or past the number an issue (or a
 * message) holds, `count` being how many it has now.
 */
export function planAdditions<F extends { name: string; size: number }>(
  files: F[],
  taken: string[],
  count: number,
  place: AttachmentPlace = ISSUE_PLACE,
): { accepted: Addition<F>[]; refused: { file: F; reason: string }[] } {
  const accepted: Addition<F>[] = [];
  const refused: { file: F; reason: string }[] = [];
  for (const file of files) {
    if (file.size > ATTACHMENT_MAX_BYTES)
      refused.push({ file, reason: `超过 ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB` });
    else if (count + accepted.length >= ATTACHMENTS_PER_ISSUE) refused.push({ file, reason: place.tooMany });
    else {
      const name = uniqueAttachmentName(attachmentName(file.name), [...taken, ...accepted.map((a) => a.name)]);
      accepted.push({ file, name });
    }
  }
  return { accepted, refused };
}

/**
 * Why an upload failed, as its tile says it after 上传失败：. Past the cap on uploads not saved on an
 * issue yet (429 upload_limit, API 62): the browser's account holds them for a day, the ones taken out
 * of a form too, and saving the issue (sending the message) frees its own. Anything else as the server
 * or the browser said.
 */
export function uploadFailure(error: unknown, place: AttachmentPlace = ISSUE_PLACE): string {
  if (error instanceof ApiError && error.code === 'upload_limit') return place.uploadLimit;
  return error instanceof Error ? error.message : String(error);
}

/** What stands beside 「＋ 添加附件」: how many attachments there are, out of how many an issue holds; nothing when none. */
export function attachmentCount(count: number): string | undefined {
  return count > 0 ? `${count} 个附件，最多 ${ATTACHMENTS_PER_ISSUE} 个` : undefined;
}

/** The text with the placeholders of `names`, one a line, in place of the selection, and the caret after them. */
export function insertPlaceholders(
  text: string,
  selection: { start: number; end: number },
  names: string[],
): { text: string; caret: number } {
  const inserted = names.map(attachmentPlaceholder).join('\n');
  return {
    text: text.slice(0, selection.start) + inserted + text.slice(selection.end),
    caret: selection.start + inserted.length,
  };
}

/** The text without the placeholders of `name`; a line that held nothing else goes with them. */
export function removePlaceholders(text: string, name: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const found = findPlaceholders(line, [name]);
    if (found.length === 0) {
      kept.push(line);
      continue;
    }
    let rest = '';
    let from = 0;
    for (const placeholder of found) {
      rest += line.slice(from, placeholder.start);
      from = placeholder.end;
    }
    rest += line.slice(from);
    if (rest.trim() !== '') kept.push(rest);
  }
  return kept.join('\n');
}

/** The names the description does not refer to, in the order given. */
export function unreferenced(text: string, names: string[]): string[] {
  const referred = new Set(findPlaceholders(text, names).map((placeholder) => placeholder.name));
  return names.filter((name) => !referred.has(name));
}

export type DescriptionPart = { kind: 'text'; text: string } | { kind: 'attachment'; name: string };

/** The description to show: its text as written, with each placeholder of an attachment apart. */
export function descriptionParts(text: string, names: string[]): DescriptionPart[] {
  const parts: DescriptionPart[] = [];
  let from = 0;
  for (const placeholder of findPlaceholders(text, names)) {
    if (placeholder.start > from) parts.push({ kind: 'text', text: text.slice(from, placeholder.start) });
    parts.push({ kind: 'attachment', name: placeholder.name });
    from = placeholder.end;
  }
  if (from < text.length || parts.length === 0) parts.push({ kind: 'text', text: text.slice(from) });
  return parts;
}

/**
 * What a reload hands over of the attachments: the issue's own and the uploads done, without their
 * bytes. An upload has no file yet; the issue's own are found again by their id.
 */
export type KeptAttachment = Omit<IssueAttachment, 'createdAt' | 'fileId'>;

/** Whether a reload handed over attachments of this shape. */
export function keptAttachments(value: unknown): KeptAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const valid = value.every(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      typeof item.id === 'string' &&
      typeof item.name === 'string' &&
      typeof item.mime === 'string' &&
      typeof item.size === 'number',
  );
  return valid
    ? value.map(({ id, name, mime, size, width, height }) => ({
        id,
        name,
        mime,
        size,
        width: typeof width === 'number' ? width : null,
        height: typeof height === 'number' ? height : null,
      }))
    : undefined;
}

/** An attachment as the file viewer takes a file: stored on the server, not an artifact's version. */
export function attachmentRef(attachment: IssueAttachment): FileRef {
  const { fileId, name, mime, size } = attachment;
  return { id: fileId, name, mime, size, stored: true, deviceId: null, path: null, artifact: null };
}
