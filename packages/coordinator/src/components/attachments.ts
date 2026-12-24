import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../host.ts';
import { type AttachmentRow, crdAttachments } from '../schema.ts';

// The attachments of the user's words (9b): their records, in the order they were given. The bytes are
// the host's; the path is filled once the file is on the device.

/** The pictures of a comment, by their place among the attachments of its message, which `rows` are. */
interface Pictured {
  /** Those the user put in it. */
  images?: readonly number[];
  /** What they marked, and the picture taken of it; null: none could be. */
  spot?: { shot: number | null };
}

/** All of them, the one taken first. */
export const pictureNumbers = ({ spot, images = [] }: Pictured): number[] => [spot?.shot ?? [], ...images].flat();

export const picturesOf = ({ images = [] }: Pictured, rows: readonly AttachmentRow[]) =>
  images.flatMap((n) => rows[n] ?? []);

export const shotOf = ({ spot }: Pictured, rows: readonly AttachmentRow[]): AttachmentRow | null =>
  (spot && spot.shot !== null && rows[spot.shot]) || null;

export function attachmentRows(tx: Tx, coordinatorId: string, seqs: number[]): AttachmentRow[] {
  if (!seqs.length) return [];
  return tx
    .select()
    .from(crdAttachments)
    .where(and(eq(crdAttachments.coordinatorId, coordinatorId), inArray(crdAttachments.entry, seqs)))
    .orderBy(asc(crdAttachments.entry), asc(crdAttachments.position))
    .all();
}
