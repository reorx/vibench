import { and, eq, inArray } from 'drizzle-orm';
import { entryId, entrySeq } from '../entry-id.ts';
import { visibleToRouter } from '../entries.ts';
import { CoordinatorsError, type Tx } from '../host.ts';
import { isMarkdown } from '../files/acceptance-page.ts';
import { crdArtifacts, crdEntries } from '../schema.ts';
import { artifactFile, parseArtifactId } from './artifacts.ts';
import { pictureNumbers } from './attachments.ts';
import { pageAt } from './pages.ts';

/**
 * What a message of the user is about: a message replied to, a passage of an Artifact, one as a whole, an item
 * of an acceptance page, or a spot the user marked on a file. file: the passage is in this Markdown file that went
 * along with the version, by its path there; without it, in the main file. images: the pictures of a comment, which
 * attachments of the message they are, counted from 0; with some the text may be blank.
 */
export type MessageRef =
  | { to: string }
  | { to: string; quote: string; text: string; file?: string; images?: number[] }
  | { to: string; text: string; images?: number[] }
  | { to: string; item: string; text: string; images?: number[] }
  | { to: string; spot: Spot; text: string; images?: number[] };

/** A place the user marked on a web page or a picture (kb/plans/2026-12-23-viewer-annotation/index.md). */
export interface Spot {
  /** On this file that went along with the version, by its path there; without it, on the main one. */
  file?: string;
  /** On this picture of a page's item. */
  picture?: { item: string; side: 'before' | 'now' | 'after' };
  /** What of a web page was marked, in the page's own words; a picture has none. */
  element?: { words: string; selector: string };
  /** Of a picture in shares of it (0–1); of a web page in CSS pixels from the element's top left corner. */
  rect: { x: number; y: number; w: number; h: number };
  /** How wide the web page was. */
  pageWidth?: number;
  /** The picture taken of it, which attachment of the message; null: none could be. */
  shot: number | null;
}

/** The item of a page a comment is on: said of it, or marked on its picture. */
export const itemOf = (ref: MessageRef): string | undefined =>
  'item' in ref ? ref.item : 'spot' in ref ? ref.spot.picture?.item : undefined;

const WORDS_LIMIT = 120;
const SELECTOR_LIMIT = 300;

export function artifactExists(tx: Tx, id: string, key: string) {
  const ref = parseArtifactId(key);
  if (!ref?.version) return false;
  const a = crdArtifacts;
  return !!tx
    .select({ n: a.n })
    .from(a)
    .where(and(eq(a.coordinatorId, id), eq(a.n, ref.n), eq(a.version, ref.version)))
    .get();
}

/** Recheck visibility on every read. A pending message can still be cancelled after a reply was written. */
export function replyTargets(tx: Tx, id: string, refs: MessageRef[]) {
  const seqs = refs.flatMap(({ to }) => entrySeq(to) ?? []);
  const e = crdEntries;
  const rows = seqs.length
    ? tx
        .select()
        .from(e)
        .where(and(eq(e.coordinatorId, id), inArray(e.seq, seqs), visibleToRouter()))
        .all()
    : [];
  return new Map(rows.map((row) => [entryId(row.seq), row]));
}


/** Each picture is an attachment of the message, an image, in one comment only. */
function checkPictures(refs: MessageRef[], attachments: readonly { name: string; mime: string }[]): void {
  const used = new Set<number>();
  for (const n of refs.flatMap((ref) => ('text' in ref ? pictureNumbers(ref) : []))) {
    const file = attachments[n];
    if (!file) throw new CoordinatorsError('invalid_message', '意见里的图片不在这条消息的附件里');
    if (!file.mime.startsWith('image/'))
      throw new CoordinatorsError('invalid_message', `${file.name} 不是图片，不能放进意见`);
    if (used.has(n)) throw new CoordinatorsError('invalid_message', `${file.name} 在意见里用了两次`);
    used.add(n);
  }
}

/** A spot is on something this version has, and says of it no more than it may. */
function checkSpot(tx: Tx, id: string, to: string, { file, picture, element, rect, pageWidth }: Spot): void {
  const no = (why: string) => new CoordinatorsError('invalid_message', why);
  const known = [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) && rect.w >= 0 && rect.h >= 0;
  if (!known || (pageWidth !== undefined && !(Number.isFinite(pageWidth) && pageWidth > 0)))
    throw no('标注的位置不对');
  if (element && (element.words.length > WORDS_LIMIT || element.selector.length > SELECTOR_LIMIT))
    throw no('标注的元素说明太长');
  if (file !== undefined && !artifactFile(tx, id, to, file)) throw no(`${to} 没有附带 ${file}`);
  if (!picture) return;
  const shown = pageAt(tx, id, to)?.page.items.find((item) => item.id === picture.item)?.[picture.side];
  if (!shown || !('image' in shown)) throw no(`${to} 的 ${picture.item} 没有这张图`);
}

export function messageLinks(
  tx: Tx,
  id: string,
  refs: MessageRef[],
  attachments: readonly { name: string; mime: string }[] = [],
) {
  if (refs.length > 50) throw new CoordinatorsError('invalid_message', '一条消息最多带 50 项指向');
  checkPictures(refs, attachments);
  const entries = replyTargets(tx, id, refs);
  const links = new Set<string>();
  for (const ref of refs) {
    if ('text' in ref) {
      const annotation = 'quote' in ref;
      if (annotation && (!ref.quote.trim() || ref.quote.length > 2000))
        throw new CoordinatorsError('invalid_message', '引文不能为空或超过 2,000 个字符');
      if ((!ref.text.trim() && !ref.images?.length) || ref.text.length > 8192)
        throw new CoordinatorsError(
          'invalid_message',
          annotation ? '批注不能为空或超过 8,192 个字符' : '意见不能为空或超过 8,192 个字符',
        );
      if (entries.has(ref.to) || (!links.has(ref.to) && !artifactExists(tx, id, ref.to)))
        throw new CoordinatorsError('invalid_message', '指定的 Artifact 版本不存在');
      if ('spot' in ref) checkSpot(tx, id, ref.to, ref.spot);
      if ('item' in ref && !pageAt(tx, id, ref.to)?.page.items.some((item) => item.id === ref.item))
        throw new CoordinatorsError('invalid_message', `${ref.to} 上没有 ${ref.item} 这一项`);
      if ('file' in ref && ref.file !== undefined) {
        if (!artifactFile(tx, id, ref.to, ref.file))
          throw new CoordinatorsError('invalid_message', `${ref.to} 没有附带 ${ref.file}`);
        if (!isMarkdown(ref.file))
          throw new CoordinatorsError('invalid_message', `${ref.file} 不是 Markdown，不能选一段写批注`);
      }
    } else if (!entries.has(ref.to)) {
      throw new CoordinatorsError('invalid_message', '回复的消息不存在');
    }
    links.add(ref.to);
  }
  return [...links];
}
