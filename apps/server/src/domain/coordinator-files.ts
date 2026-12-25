// A Coordinator's files (coordinator_files) and their bytes (coordinator_file_bytes, each content once by its SHA-256):
// the host side of @vibench/coordinator's CoordinatorFiles, and the attachments of the user's words taken from
// attachment_uploads (kb/plans/coordinator/artifacts.md「存字节（I2）」, coordinator-interactions.md 9b and「审阅之后」I4).
// Only this file writes the two tables: bytes go with the last file that has them.
import { crdCoordinators, markArtifactsCleared, type CoordinatorFiles, type NewAttachment } from '@vibench/coordinator';
import { ATTACHMENTS_PER_ISSUE } from '@vibench/connection/attachments';
import { and, eq, lte } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { coordinatorFileBytes, coordinatorFiles } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import { attachmentMime, consumeUploads, stagedUploads } from './issues/attachments.ts';
import { FILE_TYPES } from './files.ts';

/**
 * Coordinator files open in the viewer by these too (I2): diffs, and code and config as plain text. Only
 * here: FILE_TYPES is also what a session may submit in a report, which this does not widen.
 */
const MORE_TYPES: Readonly<Record<string, string>> = {
  '.diff': 'text/x-diff',
  '.patch': 'text/x-diff',
  ...Object.fromEntries(
    ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.py', '.go', '.rs', '.yml', '.yaml', '.toml', '.xml', '.sql', '.sh', '.css'].map(
      (ext) => [ext, 'text/plain'],
    ),
  ),
};

/** By extension only (a file on the device, not read yet): FILE_TYPES, then MORE_TYPES, else application/octet-stream. */
export function typeByName(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : '';
  return FILE_TYPES[ext] ?? MORE_TYPES[ext] ?? 'application/octet-stream';
}

/** Images by their first bytes, then FILE_TYPES, then MORE_TYPES by extension, else application/octet-stream. */
function coordinatorMime(name: string, bytes: Buffer): string {
  const mime = attachmentMime(name, bytes);
  if (mime !== 'application/octet-stream') return mime;
  const dot = name.lastIndexOf('.');
  return (dot > 0 && MORE_TYPES[name.slice(dot).toLowerCase()]) || mime;
}

/** At most this many attachments with one message, as many as an Issue has. */
const ATTACHMENTS_PER_MESSAGE = ATTACHMENTS_PER_ISSUE;

export type CoordinatorFileRow = typeof coordinatorFiles.$inferSelect & { bytes: Buffer };

/** A new file; its bytes only when no file has the same. */
function insertFile(tx: Tx, { bytes, ...file }: CoordinatorFileRow): void {
  tx.insert(coordinatorFileBytes).values({ sha256: file.sha256, bytes }).onConflictDoNothing().run();
  tx.insert(coordinatorFiles).values(file).run();
}

/** Deletes a file, and its bytes when no other file has them: how many bytes went; undefined: no such file. */
function deleteFile(tx: Tx, coordinatorId: string, fileId: string): number | undefined {
  const file = tx
    .delete(coordinatorFiles)
    .where(and(eq(coordinatorFiles.coordinatorId, coordinatorId), eq(coordinatorFiles.id, fileId)))
    .returning({ size: coordinatorFiles.size, sha256: coordinatorFiles.sha256 })
    .get();
  if (!file) return undefined;
  const same = tx
    .select({ id: coordinatorFiles.id })
    .from(coordinatorFiles)
    .where(eq(coordinatorFiles.sha256, file.sha256))
    .limit(1)
    .get();
  if (same) return 0;
  tx.delete(coordinatorFileBytes).where(eq(coordinatorFileBytes.sha256, file.sha256)).run();
  return file.size;
}

export function purgeExpiredArtifacts(db: Db, now: Date, days: number) {
  const totals = { coordinators: 0, files: 0, bytes: 0 };
  const cutoff = now.getTime() - days * 86_400_000;
  if (!(days > 0) || cutoff < 0) return totals;
  return db.transaction((tx) => {
    const expired = tx
      .select({ id: crdCoordinators.id })
      .from(crdCoordinators)
      .where(and(eq(crdCoordinators.status, 'ended'), lte(crdCoordinators.endedAt, new Date(cutoff).toISOString())))
      .all();
    for (const { id } of expired) {
      const artifacts = markArtifactsCleared(tx, id, now.toISOString());
      if (artifacts.length) totals.coordinators++;
      for (const { fileId } of artifacts) {
        const bytes = deleteFile(tx, id, fileId);
        if (bytes === undefined) continue;
        totals.files++;
        totals.bytes += bytes;
      }
    }
    return totals;
  });
}

/**
 * Keeps the bytes the package hands over (an Artifact's snapshot) in the caller's transaction. The type:
 * given, or images by their first bytes, then by extension (FILE_TYPES), else application/octet-stream.
 */
export function coordinatorFilesHost(db: Db, now: () => Date): CoordinatorFiles {
  return {
    put(tx, coordinatorId, file) {
      const bytes = Buffer.from(file.bytes);
      const id = newId('cfl');
      const mime = file.mime ?? coordinatorMime(file.name, bytes);
      insertFile(tx as unknown as Tx, {
        id,
        coordinatorId,
        name: file.name,
        mime,
        size: bytes.length,
        sha256: file.sha256,
        width: file.width ?? null,
        height: file.height ?? null,
        bytes,
        createdAt: now().toISOString(),
      });
      return { id, mime };
    },
    read(coordinatorId, fileId) {
      const row = coordinatorFile(db, coordinatorId, fileId);
      return row ? new Uint8Array(row.bytes) : undefined;
    },
  };
}

/** A file of this Coordinator; another Coordinator's id is not found. */
export function coordinatorFile(tx: Tx, coordinatorId: string, fileId: string): CoordinatorFileRow | undefined {
  const row = tx
    .select({ file: coordinatorFiles, bytes: coordinatorFileBytes.bytes })
    .from(coordinatorFiles)
    .innerJoin(coordinatorFileBytes, eq(coordinatorFileBytes.sha256, coordinatorFiles.sha256))
    .where(and(eq(coordinatorFiles.id, fileId), eq(coordinatorFiles.coordinatorId, coordinatorId)))
    .get();
  return row && { ...row.file, bytes: row.bytes };
}

/**
 * The uploads given with the user's words, moved into coordinator_files in the caller's transaction, in
 * the order given. Refused as a whole (409 attachments_invalid) when there are too many, one is given
 * twice, one is unknown, expired or another login's, or two have the same name.
 */
export function takeAttachments(
  tx: Tx,
  coordinatorId: string,
  ownerId: string,
  ids: readonly string[],
  now: Date,
): NewAttachment[] {
  if (ids.length > ATTACHMENTS_PER_MESSAGE) throw invalid(`一条消息最多 ${ATTACHMENTS_PER_MESSAGE} 个附件`);
  if (new Set(ids).size !== ids.length) throw invalid('同一个附件出现了两次');
  if (!ids.length) return [];
  const uploads = stagedUploads(tx, ids, now, { ownerId });
  const clash = uploads.find((upload, index) => uploads.findIndex((u) => u.name === upload.name) !== index);
  if (clash) throw invalid(`附件重名：${clash.name}`);
  consumeUploads(tx, ids);
  return uploads.map((upload) => {
    const id = newId('cfl');
    // The upload's type knows only FILE_TYPES; a Coordinator's file also opens diffs and code as text (S3).
    const mime = coordinatorMime(upload.name, upload.bytes);
    insertFile(tx, {
      id,
      coordinatorId,
      name: upload.name,
      mime,
      size: upload.size,
      sha256: upload.sha256,
      width: upload.width,
      height: upload.height,
      bytes: upload.bytes,
      createdAt: now.toISOString(),
    });
    return {
      fileId: id,
      name: upload.name,
      mime,
      size: upload.size,
      sha256: upload.sha256,
      width: upload.width,
      height: upload.height,
    };
  });
}

function invalid(message: string): AppError {
  return new AppError(409, 'attachments_invalid', message);
}
