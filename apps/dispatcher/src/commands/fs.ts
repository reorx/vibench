import { randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_FS_READ_MAX_BYTES, type CommandPayload, type ResultPayload } from '@vibench/protocol';
import { CommandError } from '../errors.ts';

function fileStat(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) throw new CommandError('path_not_found', `file does not exist: ${path}`);
  if (!stat.isFile()) throw new CommandError('not_a_file', `not a regular file: ${path}`);
  return stat;
}

export async function fsStat({ path, hash }: CommandPayload<'fs.stat'>): Promise<ResultPayload<'fs.stat'>> {
  const stat = fileStat(path);
  const result: ResultPayload<'fs.stat'> = { path, size: stat.size, modifiedAt: stat.mtime.toISOString() };
  if (hash) {
    const hasher = new Bun.CryptoHasher('sha256');
    for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
    result.sha256 = hasher.digest('hex');
  }
  return result;
}

export async function fsReadBytes({
  path,
  offset,
  length,
}: CommandPayload<'fs.readBytes'>): Promise<ResultPayload<'fs.readBytes'>> {
  const stat = fileStat(path);
  const bytes = Buffer.from(
    await Bun.file(path)
      .slice(offset, offset + length)
      .arrayBuffer(),
  );
  return {
    path,
    offset,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    base64: bytes.toString('base64'),
    eof: offset + bytes.length >= stat.size,
  };
}

export async function fsRead({
  path,
  maxBytes = DEFAULT_FS_READ_MAX_BYTES,
}: CommandPayload<'fs.read'>): Promise<ResultPayload<'fs.read'>> {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) throw new CommandError('path_not_found', `file does not exist: ${path}`);
  if (!stat.isFile()) throw new CommandError('not_a_file', `not a regular file: ${path}`);

  const truncated = stat.size > maxBytes;
  const bytes = new Uint8Array(await Bun.file(path).slice(0, maxBytes).arrayBuffer());
  const content = new TextDecoder().decode(truncated ? bytes.subarray(0, completeUtf8Length(bytes)) : bytes);
  return { path, content, size: stat.size, truncated, modifiedAt: stat.mtime.toISOString() };
}

/** Opens only what is not there yet, so a file of the user's is never written to. */
function openNew(path: string): number {
  try {
    return openSync(path, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new CommandError('file_exists', `file exists: ${path}`);
  }
}

export function fsCreate({ path, content }: CommandPayload<'fs.create'>): ResultPayload<'fs.create'> {
  mkdirSync(dirname(path), { recursive: true });
  const file = openNew(path);
  let written = false;
  try {
    writeFileSync(file, content);
    written = true;
  } finally {
    closeSync(file);
    // Half a file would be taken for the user's own from then on.
    if (!written) rmSync(path, { force: true });
  }
  return {};
}

/**
 * Nothing waits between the look at the file and the rename, so two of these commands never both pass the check. The
 * new file is complete before the old one goes: until then a failure leaves the old one as it was.
 */
export function fsReplace({ path, sha256, content }: CommandPayload<'fs.replace'>): ResultPayload<'fs.replace'> {
  const { mode } = fileStat(path);
  const file = realpathSync(path);
  if (new Bun.CryptoHasher('sha256').update(readFileSync(file)).digest('hex') !== sha256)
    throw new CommandError('file_changed', `file is not what it was: ${path}`);
  // A rename needs the directory only: it would replace a file the user has made read-only.
  accessSync(file, constants.W_OK);
  const written = `${file}.${randomUUID()}`;
  try {
    writeWhole(written, content, mode & 0o7777);
    renameSync(written, file);
  } catch (error) {
    rmSync(written, { force: true });
    throw error;
  }
  return {};
}

/** On the disk, not only on its way there, before it returns. */
function writeWhole(path: string, content: string, mode: number): void {
  const file = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(file, content);
    fchmodSync(file, mode);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/** Length of `bytes` without a multi-byte character cut off at the end. */
function completeUtf8Length(bytes: Uint8Array): number {
  // Walk back over continuation bytes (10xxxxxx) to the lead byte of the last character.
  let start = bytes.length - 1;
  while (start >= 0 && start > bytes.length - 4 && (bytes[start]! & 0xc0) === 0x80) start -= 1;
  if (start < 0) return 0;
  const lead = bytes[start]!;
  const width = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return start + width <= bytes.length ? bytes.length : start;
}
