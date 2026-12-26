// The device store of this host's own Dispatcher (`<state_dir>/sessions.sqlite`, apps/dispatcher/src/session-store.ts)
// in an upgrade or a rollback (kb/plans/2026-12-23-in-app-update/transaction.md T1, T2, T11): cloned while both
// services are stopped, and put back when the version that gives up its place has migrated it. An older Dispatcher does
// not open a store with migrations it does not know, and its sessions are then gone from the pages.
// Counting migrations goes through a version's own db-tools (node-admin.ts); here are only files.
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { dispatcherStateDir } from '@vibench/home';
import { readDispatcherToml } from './config.ts';
import type { AdminContext } from './context.ts';

/** A copy of a device store as it was before the change. */
export interface DeviceStoreCopy {
  /** The store, absolute. */
  path: string;
  /** The folder with the copy, relative to the home. */
  copy: string;
  /** How many migrations the store had had; 0: there was none; UNREADABLE: it could not be told. */
  migrations: number;
}

/** Differs from every count, so what cannot be read is always put back as it was. */
export const UNREADABLE = -1;

const STORE_FILE = 'sessions.sqlite';
/** Under backups/<…>/. */
export const COPY_DIR = 'device-store';
/**
 * The store, last: while it is not in its place nobody takes the rest for a store. `.clean` is the Dispatcher's mark of
 * a clean close, by the store's size and time, which a clone keeps.
 */
const SUFFIXES = ['-wal', '-shm', '.clean', ''];

/** Where the Dispatcher of this installation keeps its store; undefined before it is set up. */
export function deviceStorePath(ctx: Pick<AdminContext, 'home' | 'osHome' | 'paths'>): string | undefined {
  const toml = readDispatcherToml(ctx.paths.dispatcherToml, {});
  if (typeof toml?.server_url !== 'string' || !URL.canParse(toml.server_url)) return undefined;
  const text = (key: string) => (typeof toml[key] === 'string' ? (toml[key] as string) : undefined);
  const place = {
    server_url: toml.server_url,
    dispatcher_id: text('dispatcher_id'),
    state_dir: text('state_dir'),
  };
  // service-run starts the Dispatcher in the home.
  return join(dispatcherStateDir(ctx.paths, place, { osHome: ctx.osHome, cwd: ctx.home }), STORE_FILE);
}

/** Bytes of the store with its -wal; 0 without one. */
export function deviceStoreBytes(path: string): number {
  return ['', '-wal'].reduce((sum, suffix) => sum + (statSync(path + suffix, { throwIfNoEntry: false })?.size ?? 0), 0);
}

function clone(from: string, to: string): boolean {
  try {
    copyFileSync(from, to, constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch (error) {
    // Another volume, or one that cannot clone (exFAT, HFS+). Whatever else is wrong the plain copy says as well.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
    rmSync(to, { force: true });
    return false;
  }
}

/** Whether `path` can be cloned into `dir`: tried, as a clone costs nothing. */
export function canClone(path: string, dir: string): boolean {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const probe = join(dir, `.clone-${process.pid}`);
  rmSync(probe, { force: true });
  try {
    return clone(path, probe);
  } finally {
    rmSync(probe, { force: true });
  }
}

/**
 * Copies the files of a store that nobody has open into `dir`. False when they cannot be cloned and `skipPlain` says that
 * a real copy is not worth it (both versions have the same migrations, so nothing will have to be put back). Tests
 * replace `cloneFile` for a volume that cannot clone.
 */
export function copyStoreFiles(path: string, dir: string, skipPlain: boolean, cloneFile = clone): boolean {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const suffix of SUFFIXES) {
    if (!existsSync(path + suffix)) continue;
    const to = join(dir, STORE_FILE + suffix);
    if (!cloneFile(path + suffix, to)) {
      if (skipPlain) {
        rmSync(dir, { recursive: true, force: true });
        return false;
      }
      copyFileSync(path + suffix, to);
    }
    chmodSync(to, 0o600);
  }
  return true;
}

/**
 * Puts the copy in `dir` back in the place of the store at `path`, which goes to `<store>.failed-<UTC>` (with its -wal,
 * so that it still opens); where that is, or undefined when there was none. The copy stays: cut short, it is all done
 * again, and until the store itself is there, which comes last, it counts as having no migrations.
 */
export function putStoreBack(copy: DeviceStoreCopy, home: string, stamp: string): string | undefined {
  const { path } = copy;
  const dir = join(home, copy.copy);
  const aside = `${path}.failed-${stamp}`;
  const had = existsSync(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // The copies first: when one cannot be made (a full disk, a copy that is gone) the store is still where it was.
  const ready = SUFFIXES.filter((suffix) => existsSync(join(dir, STORE_FILE + suffix)));
  // Only a host whose Dispatcher had no store yet has a copy without one.
  if (copy.migrations !== 0 && !ready.includes('')) throw new Error(`${dir} 里没有 ${STORE_FILE}`);
  for (const suffix of ready) {
    const temp = `${path}.restore${suffix}`;
    rmSync(temp, { force: true });
    if (!clone(join(dir, STORE_FILE + suffix), temp)) copyFileSync(join(dir, STORE_FILE + suffix), temp);
    chmodSync(temp, 0o600);
  }
  rmSync(`${path}.clean`, { force: true });
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(path + suffix)) renameSync(path + suffix, aside + suffix);
  for (const suffix of ready) renameSync(`${path}.restore${suffix}`, path + suffix);
  return had ? aside : undefined;
}

/** What putStoreBack left beside the store. */
export function failedStores(path: string): Array<{ path: string; bytes: number }> {
  const dir = dirname(path);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.startsWith(`${basename(path)}.failed-`) && !/-(wal|shm)$/.test(name))
    .map((name) => ({ path: join(dir, name), bytes: deviceStoreBytes(join(dir, name)) }));
}

/** Removes the copies under backups/ but the one in `keep` (relative to the home); what went, relative to the home. */
export function pruneStoreCopies(ctx: Pick<AdminContext, 'home' | 'paths'>, keep: string[]): string[] {
  const { backups } = ctx.paths;
  if (!existsSync(backups)) return [];
  const removed: string[] = [];
  for (const name of readdirSync(backups)) {
    // A link is a snapshot someone moved elsewhere: theirs.
    if (!lstatSync(join(backups, name)).isDirectory()) continue;
    const dir = join(backups, name, COPY_DIR);
    const said = relative(ctx.home, dir);
    if (keep.includes(said) || !existsSync(dir)) continue;
    rmSync(dir, { recursive: true, force: true });
    removed.push(said);
  }
  return removed;
}
