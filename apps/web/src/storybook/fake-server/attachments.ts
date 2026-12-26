import { ATTACHMENTS_PER_ISSUE, attachmentName } from '@vibench/connection/attachments';
import type { ApiClient } from '@/lib/api/client.ts';
import type { AttachmentUpload, Issue, IssueAttachment } from '@/lib/api/types.ts';
import { holdFile } from './files.ts';
import { apiError, type Stage } from './stage.ts';

// Issue attachments (kb/docs/server-api.md「附件」): an upload is held until an issue is saved with
// its id, then it is a stored file and an attachment of the issue (no item since API 107), carried
// by the issue view. Saving a draft without one deletes it. The bytes stay in the browser: the file's
// address is an object URL of what was uploaded, so the thumbnail and the viewer show the real file.

/**
 * Uploads not saved on an issue yet, a caller's at most (API 62): reaching either is allowed, going
 * past it 429 upload_limit. The pretend server has one caller, and its uploads do not expire.
 */
const HELD_MAX_COUNT = 40;
const HELD_MAX_BYTES = 320 * 1024 * 1024;

/** An upload as the pretend server holds it, with where its bytes can be read. */
export type HeldUpload = AttachmentUpload & { url: string };

export function attachmentCalls(stage: Stage): Pick<ApiClient, 'uploadAttachment'> {
  return {
    uploadAttachment: async (file, meta, { signal, onProgress } = {}) => {
      signal?.throwIfAborted();
      onProgress?.(50);
      stage.receivedUploads.push({ ...meta, size: file.size, type: file.type });
      const result = stage.answer('uploadAttachment', () => {
        signal?.throwIfAborted();
        const held = Object.values(stage.world.uploads ?? {});
        if (held.length >= HELD_MAX_COUNT || held.reduce((sum, upload) => sum + upload.size, file.size) > HELD_MAX_BYTES) {
          throw apiError({
            status: 429,
            code: 'upload_limit',
            message: `暂存附件最多 ${HELD_MAX_COUNT} 个、共 ${HELD_MAX_BYTES / 1024 / 1024} MiB。保存 Issue 绑定附件后可继续上传，未绑定的附件暂存 24 小时。`,
          });
        }
        const name = attachmentName(meta.name);
        const mime = mimeOf(name, file.type);
        const image = mime.startsWith('image/');
        const upload: HeldUpload = {
          id: `upl_${stage.newId()}`,
          name,
          mime,
          size: file.size,
          width: image ? meta.width : null,
          height: image ? meta.height : null,
          url: URL.createObjectURL(file),
        };
        (stage.world.uploads ??= {})[upload.id] = upload;
        const { url: _url, ...answer } = upload;
        return answer;
      });
      if (!signal) return result;
      const stopped = Promise.withResolvers<never>();
      const abort = () => stopped.reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      return Promise.race([result, stopped.promise]).finally(() => signal.removeEventListener('abort', abort));
    },
  };
}

/**
 * Makes `ids` the issue's complete list of attachments, as the server's bindAttachments: its own stay,
 * uploads become new ones after them, the rest are deleted; refused as a whole (409
 * attachments_invalid) when an upload is unknown, a name clashes or there would be too many. The names
 * before and after can match even when one file was replaced.
 */
export function bindAttachments(
  stage: Stage,
  issue: Issue,
  ids: string[],
): { before: string[]; after: string[]; changed: boolean } {
  const before = issue.attachments.map((attachment) => attachment.name);
  const invalid = (message: string) => apiError({ status: 409, code: 'attachments_invalid', message });
  if (new Set(ids).size !== ids.length) throw invalid('同一个附件出现了两次');
  if (ids.length > ATTACHMENTS_PER_ISSUE) throw invalid(`一个 Issue 最多 ${ATTACHMENTS_PER_ISSUE} 个附件`);
  const kept = issue.attachments.filter((attachment) => ids.includes(attachment.id));
  const uploads = ids
    .filter((id) => !kept.some((attachment) => attachment.id === id))
    .map((id) => stage.world.uploads?.[id] ?? throwing(invalid('有附件的上传已过期或不存在，请重新添加')));
  const after = [...kept.map((attachment) => attachment.name), ...uploads.map((upload) => upload.name)];
  const clash = after.find((name, index) => after.indexOf(name) !== index);
  if (clash !== undefined) throw invalid(`附件重名：${clash}`);

  const added = uploads.map((upload) => attach(stage, issue, upload));
  for (const upload of uploads) delete stage.world.uploads![upload.id];
  const changed = kept.length !== issue.attachments.length || added.length > 0;
  if (changed) issue.attachments = [...kept, ...added];
  return { before, after, changed };
}

function attach(stage: Stage, issue: Issue, upload: HeldUpload): IssueAttachment {
  const now = stage.now();
  // Its id keeps the form it had as an item (ii_…); only its file is held.
  const ids = {
    file: () => `fil_${stage.newId()}`,
    item: () => `ii_${stage.newId()}`,
    version: () => `iiv_${stage.newId()}`,
  };
  const held = holdFile(
    stage.world,
    ids,
    { name: upload.name, mime: upload.mime, size: upload.size, url: upload.url, stored: true },
    { issueId: issue.id, deviceId: null, path: null, at: now, modifiedAt: null, width: upload.width, height: upload.height },
  );
  const { id: _upload, url: _url, ...file } = upload;
  return { ...file, id: ids.item(), fileId: held.id, createdAt: now };
}

/** As the server takes a file: the four images by what the browser says, anything else by its extension. */
function mimeOf(name: string, type: string): string {
  if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)) return type;
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return EXTENSIONS[extension] ?? 'application/octet-stream';
}

const EXTENSIONS: Record<string, string> = {
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  html: 'text/html',
  pdf: 'application/pdf',
};

function throwing(error: Error): never {
  throw error;
}
