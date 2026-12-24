// What the compile stage hands to the signing stage (kb/docs/deployment.md「构建发布包」): a folder with
//   package/        the package's files, not signed yet
//   devices/        the device programs (devices.ts), as compiled: <platform>/vibench-dispatcher and vibench
//   unsigned.json   which they are, written last
// In GitHub Actions the two run on different machines, with an artifact between them that drops the executable bits:
// they are listed here and never read from the files. Node built-ins only.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asDevices, type DevicesManifest } from './devices.ts';
import { checkTree, contentIdOf, hashFiles, parseBuild, type BuildManifest } from './manifest.ts';

/** build.json before the signature: its contentId and files are the unsigned ones. */
export interface Unsigned extends Omit<BuildManifest, 'builtAt' | 'signing'> {
  signing: null;
  /** When the commit was made, in seconds: the time of every file in the tar. */
  committedAt: number;
  /** The version tags on the commit: v*, and source/v* on a private one. */
  tags: string[];
  /** The programs among the files. */
  executables: string[];
  /**
   * The device programs as they were compiled. devices.json of the package has the Mac ones signed. Without: the commit
   * is from before there were device programs.
   */
  devices?: DevicesManifest;
}

const MANIFEST = 'unsigned.json';

export const unsignedPackage = (dir: string) => join(dir, 'package');
export const unsignedDevices = (dir: string) => join(dir, 'devices');

export function writeUnsigned(
  dir: string,
  facts: Omit<Unsigned, 'schema' | 'contentId' | 'signing' | 'files' | 'executables'>,
): Unsigned {
  const root = unsignedPackage(dir);
  const files = hashFiles(root);
  const executables = Object.keys(files).filter((path) => statSync(join(root, path)).mode & 0o111);
  const unsigned: Unsigned = { schema: 1, ...facts, contentId: contentIdOf(files), signing: null, files, executables };
  writeFileSync(join(dir, MANIFEST), JSON.stringify(unsigned, null, 2) + '\n');
  return unsigned;
}

export function readUnsigned(dir: string): Unsigned {
  const file = join(dir, MANIFEST);
  if (!existsSync(file)) throw new Error(`${dir} has no ${MANIFEST}: it is not a finished compile`);
  const unsigned = parseBuild(readFileSync(file, 'utf8'), MANIFEST) as unknown as Unsigned;
  const texts = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === 'string');
  if (!Number.isSafeInteger(unsigned.committedAt) || unsigned.committedAt < 0)
    throw new Error(`${MANIFEST}: committedAt`);
  if (!texts(unsigned.tags)) throw new Error(`${MANIFEST}: tags`);
  if (!texts(unsigned.executables) || !unsigned.executables.every((path) => Object.hasOwn(unsigned.files, path)))
    throw new Error(`${MANIFEST}: executables`);
  if (unsigned.devices !== undefined) asDevices(unsigned.devices, `${MANIFEST}: devices`);
  return unsigned;
}

/** Throws unless the files under `root` are the ones that were compiled. */
export function checkUnsigned(root: string, unsigned: Unsigned): void {
  checkTree(root, unsigned, [], MANIFEST);
}
