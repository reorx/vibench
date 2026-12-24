import { ATTACHMENT_MAX_BYTES } from '@vibench/connection/attachments';
import { localId } from './local-id.ts';

// The pictures of the user's comments on an Artifact that are not sent (kb/plans/2026-12-23-viewer-annotation/index.md):
// the drafts (lib/coordinator-annotations.ts) name them, their bytes are here, in this browser's IndexedDB. They are
// uploaded only as the comments are sent: the host throws an upload away after a day, and a comment may wait longer.

/** A picture of a comment not sent. */
export interface DraftPicture {
  /** What its bytes are kept under. */
  id: string;
  name: string;
  width: number | null;
  height: number | null;
  /** It came back with a message that was cancelled: the host has it, as a file of that message, and this browser not. */
  from?: { file: string; mime: string };
}

export interface PictureStore {
  put(id: string, picture: Blob): Promise<void>;
  /** Undefined for one that is not here. */
  read(id: string): Promise<Blob | undefined>;
  drop(ids: readonly string[]): Promise<void>;
  /** Drops those not `held` by any comment, but for the last day's: another tab may have one in a box still open. */
  sweep(held: ReadonlySet<string>): Promise<void>;
  clear(): Promise<void>;
  /** An address to draw it from; undefined until `show` has read it, null when it is not here. */
  url(id: string): string | null | undefined;
  show(id: string): void;
  /** False once the browser refused to keep one: it is on this page only. */
  kept(): boolean;
  subscribe(listener: () => void): () => void;
}

const DATABASE = 'vibench.pictures';
const TABLE = 'pictures';
const DAY_MS = 24 * 60 * 60 * 1000;

/** So many go with one message, and so with one comment. */
export const PICTURES_AT_ONCE = 20;

const AN_IMAGE = /\.(?:png|jpe?g|gif|webp|avif|hei[cf]|bmp|tiff?|svg)$/i;

/** Which of these files can go with a comment that has `count` pictures, and, for the others, why not. */
export function choosePictures<F extends { name: string; type: string; size: number }>(
  files: readonly F[],
  count: number,
): { chosen: F[]; refused: string[] } {
  // Without a type the browser does not know it: the name says what it is, and reading it whether it can be shown.
  const isImage = ({ type, name }: F) => (type ? type.startsWith('image/') : AN_IMAGE.test(name));
  const [images, others] = [files.filter(isImage), files.filter((file) => !isImage(file))];
  const fits = ({ size }: F) => size <= ATTACHMENT_MAX_BYTES;
  const large = images.filter((file) => !fits(file));
  const chosen = images.filter(fits).slice(0, Math.max(0, PICTURES_AT_ONCE - count));
  const over = images.filter(fits).slice(chosen.length);
  const left = (why: string, these: readonly F[]) =>
    these.length > 0 ? [`${why}，没放进来：${these.map(({ name }) => name).join('、')}`] : [];
  return {
    chosen,
    refused: [
      ...left('这里只能放图片', others),
      ...left(`一张图片最大 ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB`, large),
      ...left(`一条意见最多放 ${PICTURES_AT_ONCE} 张图片`, over),
    ],
  };
}

/** It says when it was made, for `sweep`. */
export const newPictureId = (now = Date.now()) => `${now.toString(36)}-${localId()}`;
const madeAt = (id: string) => Number.parseInt(id, 36) || 0;

interface PictureStoreOptions {
  /** Reaching for it can itself be refused. */
  idb: () => IDBFactory | undefined;
  now?: () => number;
  urls?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;
}

export function createPictureStore({ idb, now = Date.now, urls = URL }: PictureStoreOptions): PictureStore {
  /** Those the browser refused to keep. */
  const here = new Map<string, Blob>();
  const shown = new Map<string, string | null>();
  const reading = new Set<string>();
  const listeners = new Set<() => void>();
  let opened: Promise<IDBDatabase> | undefined;
  const emit = () => {
    for (const listener of listeners) listener();
  };

  const run = async <T>(mode: IDBTransactionMode, ask: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    opened ??= openDatabase(idb);
    const shut = () => {
      opened = undefined;
    };
    const database = await opened.catch((error: unknown) => {
      shut();
      throw error;
    });
    // The browser may close it on its own, as Safari does for a page in the background.
    database.onclose = shut;
    return new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(TABLE, mode);
      const asked = ask(transaction.objectStore(TABLE));
      transaction.oncomplete = () => resolve(asked.result);
      transaction.onabort = () => reject(transaction.error);
    });
  };
  /** What cannot be reached has nothing to drop. */
  const quietly = (done: Promise<unknown>) =>
    done.then(
      () => {},
      (error: unknown) => console.warn('pictures of comments', error),
    );

  const forget = (id: string) => {
    here.delete(id);
    const url = shown.get(id);
    if (url) urls.revokeObjectURL(url);
    shown.delete(id);
  };
  const read = async (id: string): Promise<Blob | undefined> =>
    here.get(id) ?? (await run<Blob | undefined>('readonly', (table) => table.get(id)));
  const drop = async (ids: readonly string[]) => {
    for (const id of ids) forget(id);
    for (const id of ids) await quietly(run('readwrite', (table) => table.delete(id)));
  };

  return {
    put: (id, picture) =>
      run('readwrite', (table) => table.put(picture, id)).then(
        () => {},
        () => {
          here.set(id, picture);
          emit();
        },
      ),
    read,
    drop,
    sweep: (held) =>
      quietly(
        run('readonly', (table) => table.getAllKeys()).then((keys) =>
          drop(keys.map(String).filter((id) => !held.has(id) && now() - madeAt(id) > DAY_MS)),
        ),
      ),
    clear: () => {
      for (const id of [...here.keys(), ...shown.keys()]) forget(id);
      emit();
      return quietly(run('readwrite', (table) => table.clear()));
    },
    url: (id) => shown.get(id),
    show: (id) => {
      if (shown.has(id) || reading.has(id)) return;
      reading.add(id);
      void read(id)
        .catch(() => undefined)
        .then((picture) => {
          reading.delete(id);
          shown.set(id, picture ? urls.createObjectURL(picture) : null);
          emit();
        });
    },
    kept: () => here.size === 0,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

async function openDatabase(idb: () => IDBFactory | undefined): Promise<IDBDatabase> {
  const factory = idb();
  if (!factory) throw new Error('no IndexedDB');
  return new Promise((resolve, reject) => {
    const opening = factory.open(DATABASE, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(TABLE);
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
}
