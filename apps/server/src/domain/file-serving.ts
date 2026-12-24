import { EMBED_LIMIT, embedDocument, isPageFragment, PAGE_MEASURE_SCRIPT, PAGE_SKELETON, PAGE_SNIFF_BYTES } from '@vibench/connection/artifact-page';
import { MARK_LIMIT, markDocument, PAGE_MARKS_SCRIPT } from '@vibench/connection/mark-document';
import type { FileState } from '@vibench/http';
import { FS_READ_BYTES_MAX } from '@vibench/protocol';
import { and, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { Db } from '../db/client.ts';
import { AppError } from '../errors.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import { fileHeaders } from '../http/file-headers.ts';
import type { Logger } from '../logger.ts';
import { files } from '../db/schema.ts';
import type { StoredFile } from './files.ts';

/** A file is addressed by its id under its issue. */
export interface FileAddress {
  issueId: string;
  fileId: string;
}

/**
 * `page`: an HTML file as the Mac's own page shows it, a page fragment after its skeleton
 * (`@vibench/connection/artifact-page`). `embed`: as an embedded preview in a plan shows it, that
 * module's embedDocument. `mark`: as a Coordinator's viewer shows it, with the script that marks its
 * places (`@vibench/connection/mark-document`).
 */
type FileView = 'page' | 'embed' | 'mark';

export interface ServeOptions {
  range?: string;
  ifNoneMatch?: string;
  view?: FileView;
}

const SKELETON = new TextEncoder().encode(PAGE_SKELETON);
/** Part of a fragment's ETag: a skeleton changed by an upgrade makes every page a new one. */
const SKELETON_SHA256 = createHash('sha256').update(SKELETON).digest('hex');
/** The views that put a script of ours in the page. */
const SCRIPTED = {
  embed: { document: embedDocument, sha256: scriptedSha256('embed', PAGE_MEASURE_SCRIPT) },
  mark: { document: markDocument, sha256: scriptedSha256('mark', PAGE_MARKS_SCRIPT) },
};
/** Part of such a page's ETag: a skeleton or a script changed by an upgrade makes every one a new one. */
function scriptedSha256(view: string, script: string): string {
  return createHash('sha256').update(`${view}:${SKELETON_SHA256}:${createHash('sha256').update(script).digest('hex')}`).digest('hex');
}
/** UTF-8's byte order mark. */
const BOM = [0xef, 0xbb, 0xbf];
/** An HTML file's text for embedDocument, its byte order mark kept: it tells a fragment from the same bytes as isPageFragment. */
const UTF8_WITH_BOM = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * What serving a file needs: its bytes when kept, otherwise where it is on its device. sha256: of the
 * kept file or of the one submitted (a later one on the device is marked X-File-Changed); null when there
 * is no snapshot to compare with (a file a Coordinator Worker's reply mentions).
 */
export type ServedFile = Pick<StoredFile, 'name' | 'mime' | 'size' | 'bytes' | 'deviceId' | 'path' | 'modifiedAt'> & {
  sha256: string | null;
};

/** A file on its device now, without a hash (GET …/reply-files/:n/state). */
export type DeviceFileState =
  | { state: 'live'; size: number; modifiedAt: string }
  | { state: 'gone' | 'offline' | 'unreadable' };

/** The file, when it belongs to the issue: 404 otherwise. */
function requireFile(db: Db, address: FileAddress): StoredFile {
  const file = db.select().from(files).where(and(eq(files.id, address.fileId), eq(files.issueId, address.issueId))).get();
  if (!file) throw new AppError(404, 'not_found', '文件不存在');
  return file;
}

/**
 * Serves one file of an issue (a submission's, an artifact version's, an attachment): the saved bytes,
 * or read from the device it was submitted on, in chunks.
 */
export class FileServer {
  private db: Db;
  private gateway: DispatcherGateway;
  private logger: Logger;
  constructor(db: Db, gateway: DispatcherGateway, logger: Logger) {
    this.db = db; this.gateway = gateway; this.logger = logger;
  }

  async state(address: FileAddress): Promise<FileState> {
    const file = requireFile(this.db, address);
    if (file.bytes !== null) return { state: 'stored', size: file.size, modifiedAt: file.modifiedAt };
    const result = await this.stat(file);
    if (!result.ok) return { state: result.error.code === 'dispatcher_offline' ? 'offline' : result.error.code === 'path_not_found' ? 'gone' : 'unreadable', size: null, modifiedAt: null, message: result.error.detail ?? result.error.message };
    return { state: result.payload.sha256 === file.sha256 ? 'same' : 'changed', size: result.payload.size, modifiedAt: result.payload.modifiedAt };
  }

  /**
   * `view: 'page'`: an HTML page fragment comes after the skeleton, whole (`page`); a complete document,
   * and any other type, is the file as without it. On a device, its first bytes are read to tell.
   * `view: 'embed'`: an HTML file as an embedded preview shows it (`embed`); any other type is the file
   * as without it. `view: 'mark'`: the same with the marking script; one over MARK_LIMIT, as `page`.
   */
  async serve(address: FileAddress, options: ServeOptions = {}): Promise<Response> {
    return this.serveFile(requireFile(this.db, address), options);
  }

  /** A device file now, by a stat without a hash: what /state of a reply file says. */
  async deviceState(file: { deviceId: string; path: string }): Promise<DeviceFileState> {
    const result = await this.gateway.sendCommand(file.deviceId, 'fs.stat', { path: file.path, hash: false });
    if (!result.ok)
      return { state: result.error.code === 'dispatcher_offline' ? 'offline' : result.error.code === 'path_not_found' ? 'gone' : 'unreadable' };
    return { state: 'live', size: result.payload.size, modifiedAt: result.payload.modifiedAt };
  }

  /** serve, for a file that is not an Issue's: a Coordinator's (its own table) or one on a device by path. */
  async serveFile(file: ServedFile, options: ServeOptions = {}): Promise<Response> {
    const stored = file.bytes !== null;
    let size = file.size, sha256 = file.sha256 ?? '', modifiedAt = file.modifiedAt;
    if (!stored) {
      const result = await this.stat(file);
      if (!result.ok) throw readError(result.error);
      size = result.payload.size; sha256 = result.payload.sha256!; modifiedAt = result.payload.modifiedAt;
    }
    const view = options.view === 'mark' && size > MARK_LIMIT ? 'page' : options.view;
    if ((view === 'embed' || view === 'mark') && file.mime === 'text/html') return this.scripted(view, file, { size, sha256, modifiedAt: modifiedAt! }, options.ifNoneMatch);
    if (view === 'page' && file.mime === 'text/html') {
      const head = file.bytes ?? await this.head(file, size, modifiedAt!);
      if (isPageFragment(head)) return this.page(file, { size, sha256, modifiedAt: modifiedAt!, head }, options.ifNoneMatch);
    }
    const headers = fileHeaders(file, stored ? 'private, max-age=31536000, immutable' : 'private, no-cache');
    const etag = `"${sha256}"`;
    headers.set('ETag', etag);
    headers.set('Accept-Ranges', 'bytes');
    if (!stored && file.sha256 !== null && sha256 !== file.sha256) headers.set('X-File-Changed', '1');
    if (matches(options.ifNoneMatch, etag)) return new Response(null, { status: 304, headers });
    const range = byteRange(options.range, size);
    if (range === null) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    const [start, end] = range;
    const length = Math.max(0, end - start + 1);
    headers.set('Content-Length', String(length));
    if (options.range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    const body = file.bytes !== null ? new Uint8Array(file.bytes.slice(start, end + 1)) : this.stream(file, start, end, size, modifiedAt!);
    return new Response(body, { status: options.range ? 206 : 200, headers });
  }

  /**
   * A page fragment as the page shows it: the skeleton, then the file as it is now, whole, less a
   * byte order mark (after the skeleton it would be a character of the body; the hosted page's
   * decoder drops it too). It is not the file's bytes any more, so no ranges; and it is asked again
   * each time, stored or not, since an upgrade may change the skeleton under the same address. Its
   * ETag is the skeleton's and the file's SHA-256 hashed together: known without reading the rest of
   * a file on its device.
   */
  private page(file: ServedFile, current: { size: number; sha256: string; modifiedAt: string; head: Uint8Array }, ifNoneMatch: string | undefined): Response {
    const headers = fileHeaders(file, 'private, no-cache');
    const etag = `"${createHash('sha256').update(`${SKELETON_SHA256}:${current.sha256}`).digest('hex')}"`;
    headers.set('ETag', etag);
    headers.set('Accept-Ranges', 'none');
    if (file.bytes === null && file.sha256 !== null && current.sha256 !== file.sha256) headers.set('X-File-Changed', '1');
    if (matches(ifNoneMatch, etag)) return new Response(null, { status: 304, headers });
    const bom = BOM.every((byte, at) => current.head[at] === byte) ? BOM.length : 0;
    headers.set('Content-Length', String(SKELETON.length + current.size - bom));
    if (file.bytes !== null) return new Response(new Uint8Array(Buffer.concat([SKELETON, file.bytes.subarray(bom)])), { status: 200, headers });
    // The bytes read to tell are not read again: the device's chunks go on from where they end.
    const rest = current.head.length < current.size ? this.stream(file, current.head.length, current.size - 1, current.size, current.modifiedAt) : null;
    return new Response(prefixed(new Uint8Array(Buffer.concat([SKELETON, current.head.subarray(bom)])), rest), { status: 200, headers });
  }

  /**
   * An HTML file as an embedded preview shows it (`@vibench/connection/artifact-page`'s embedDocument:
   * a fragment after the skeleton, the page's own CSP and refresh metas out, the measuring script at
   * the end), or as it can be marked (markDocument, another script). That needs all of it, so it is read whole before anything is sent, and only up to
   * EMBED_LIMIT: past it 413, nothing read. Like a page, no ranges and asked again each time; its ETag
   * is the skeleton's, the script's and the file's SHA-256 hashed together, so a 304 reads nothing of
   * a file on its device.
   */
  private async scripted(view: keyof typeof SCRIPTED, file: ServedFile, current: { size: number; sha256: string; modifiedAt: string }, ifNoneMatch: string | undefined): Promise<Response> {
    if (current.size > EMBED_LIMIT) throw new AppError(413, 'file_too_large', `文件超过 ${EMBED_LIMIT / 1024 / 1024} MiB，不能内嵌预览`);
    const headers = fileHeaders(file, 'private, no-cache');
    const etag = `"${createHash('sha256').update(`${SCRIPTED[view].sha256}:${current.sha256}`).digest('hex')}"`;
    headers.set('ETag', etag);
    headers.set('Accept-Ranges', 'none');
    if (file.bytes === null && file.sha256 !== null && current.sha256 !== file.sha256) headers.set('X-File-Changed', '1');
    if (matches(ifNoneMatch, etag)) return new Response(null, { status: 304, headers });
    const bytes = file.bytes ?? await this.whole(file, current.size, current.modifiedAt);
    const body = new TextEncoder().encode(SCRIPTED[view].document(UTF8_WITH_BOM.decode(bytes)));
    headers.set('Content-Length', String(body.length));
    return new Response(body, { status: 200, headers });
  }

  /** The first bytes of a file on its device, as many as tell whether it is a page fragment. */
  private async head(file: ServedFile, size: number, modifiedAt: string): Promise<Uint8Array> {
    const length = Math.min(PAGE_SNIFF_BYTES, size);
    return length === 0 ? new Uint8Array() : this.chunk(file, 0, length, size, modifiedAt);
  }

  /** A file on its device, whole, read in chunks one after another. */
  private async whole(file: ServedFile, size: number, modifiedAt: string): Promise<Uint8Array> {
    const bytes = new Uint8Array(size);
    for (let offset = 0; offset < size; offset += FS_READ_BYTES_MAX)
      bytes.set(await this.chunk(file, offset, Math.min(FS_READ_BYTES_MAX, size - offset), size, modifiedAt), offset);
    return bytes;
  }

  /** One chunk of a file on its device: the device's failure, or a file changed since its state was read, is the request's error. */
  private async chunk(file: ServedFile, offset: number, length: number, size: number, modifiedAt: string): Promise<Uint8Array> {
    const result = await this.gateway.sendCommand(file.deviceId!, 'fs.readBytes', { path: file.path!, offset, length });
    if (!result.ok) throw readError(result.error);
    const chunk = result.payload;
    const bytes = Buffer.from(chunk.base64, 'base64');
    if (chunk.path !== file.path || chunk.offset !== offset || chunk.size !== size || chunk.modifiedAt !== modifiedAt || bytes.length !== length)
      throw new AppError(502, 'file_unreadable', '文件在读取过程中发生变化或返回了不完整的块');
    return new Uint8Array(bytes);
  }

  private stat(file: ServedFile) {
    if (!file.deviceId || !file.path) return Promise.resolve({ ok: false as const, error: { code: 'path_not_found', detail: undefined, message: '文件没有可读取的设备或路径' } });
    return this.gateway.sendCommand(file.deviceId, 'fs.stat', { path: file.path, hash: true });
  }

  private stream(file: ServedFile, start: number, end: number, size: number, modifiedAt: string): ReadableStream<Uint8Array> {
    let offset = start;
    let cancelled = false;
    const gateway = this.gateway, logger = this.logger;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (cancelled) return;
        if (offset > end) { controller.close(); return; }
        try {
          const length = Math.min(FS_READ_BYTES_MAX, end - offset + 1);
          const result = await gateway.sendCommand(file.deviceId!, 'fs.readBytes', { path: file.path!, offset, length });
          if (cancelled) return;
          if (!result.ok) throw new Error(result.error.detail ?? result.error.message);
          const chunk = result.payload;
          const bytes = Buffer.from(chunk.base64, 'base64');
          if (chunk.path !== file.path || chunk.offset !== offset || chunk.size !== size || chunk.modifiedAt !== modifiedAt || bytes.length !== length)
            throw new Error('文件在读取过程中发生变化或返回了不完整的块');
          offset += bytes.length;
          controller.enqueue(new Uint8Array(bytes));
          if (offset > end) controller.close();
        } catch (error) {
          if (cancelled) return;
          logger.warn('file stream failed', { path: file.path, deviceId: file.deviceId, error: String(error) });
          controller.error(error);
        }
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 }); // Do not prefetch: cancellation after a chunk must not request the next one.
  }
}

/** A device's failure to give the file, as the page is told it. */
function readError(error: { code: string; message: string; detail?: string }): AppError {
  const [status, code] = error.code === 'dispatcher_offline' ? [503, 'device_offline'] : error.code === 'path_not_found' ? [410, 'file_gone'] : [502, 'file_unreadable'];
  return new AppError(status, code, error.detail ?? error.message);
}

/** Whether If-None-Match names this ETag (weak or strong) or anything (`*`). */
function matches(ifNoneMatch: string | undefined, etag: string): boolean {
  return ifNoneMatch?.split(',').some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === etag) ?? false;
}

/** `first`, then whatever `rest` gives: read only as the response is, its cancellation passed on. */
function prefixed(first: Uint8Array, rest: ReadableStream<Uint8Array> | null): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let sent = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(first);
        if (!rest) controller.close();
        return;
      }
      reader ??= rest!.getReader();
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader ? reader.cancel(reason) : rest?.cancel(reason);
    },
  }, { highWaterMark: 0 });
}

/** Single byte ranges only; null is unsatisfiable or malformed. */
function byteRange(raw: string | undefined, size: number): [number, number] | null {
  if (raw === undefined) return [0, size - 1];
  const match = /^bytes=(\d*)-(\d*)$/.exec(raw);
  if (!match || (!match[1] && !match[2]) || size === 0) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end && start < size ? [start, end] : null;
}
