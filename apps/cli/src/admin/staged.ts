// A new version unpacked and checked, waiting to be installed (kb/plans/2026-12-23-in-app-update/updater.md P3, P10, P12):
// a folder under versions/ with the package, the device programs that came with it and ready.json, which is written last.
// One from the public release is versions/.ready, moved there whole in one step, for the web or a terminal to restart
// into whenever the user says so; one of `--from` stays in versions/.incoming-<pid> for the upgrade that made it.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReadyPackage, updatePaths, type ReadyPackage } from '@vibench/home';
import { at, type AdminContext } from './context.ts';
import type { AdminPaths } from './home.ts';

export interface Staged {
  /** The folder. */
  root: string;
  info: ReadyPackage;
}

/** versions/<version> once it is installed. */
export const packageIn = (root: string) => join(root, 'package');
/** device-binaries/<version>, when there are any. */
export const devicesIn = (root: string) => join(root, 'devices');

/** The folder this process unpacks into. */
export function incomingRoot(paths: AdminPaths): string {
  return join(paths.versions, `.incoming-${process.pid}`);
}

/** What is in `root`; undefined when it is not whole. */
export function stagedIn(root: string): Staged | undefined {
  const file = join(root, 'ready.json');
  const info = existsSync(file) ? parseReadyPackage(readFileSync(file, 'utf8')) : undefined;
  return info && existsSync(join(packageIn(root), 'build.json')) ? { root, info } : undefined;
}

export function writeReadyInfo(root: string, info: ReadyPackage): Staged {
  writeFileSync(join(root, 'ready.json'), JSON.stringify(info, null, 2) + '\n', { mode: 0o600 });
  return { root, info };
}

/** The downloaded version waiting for the restart, when it was checked against the one installed now. */
export function readyVersion(paths: AdminPaths, current: string): Staged | undefined {
  const ready = stagedIn(updatePaths(paths.root).ready);
  return ready?.info.from === current ? ready : undefined;
}

/** Makes `staged` the one that waits, instead of the one before. Killed in between there is none, never half of one. */
export function keepAsReady(ctx: Pick<AdminContext, 'paths' | 'hooks'>, staged: Staged): Staged {
  const { ready } = updatePaths(ctx.paths.root);
  dropStaged(ready);
  at(ctx, 'ready-dropped');
  renameSync(staged.root, ready);
  at(ctx, 'ready');
  return { ...staged, root: ready };
}

export function dropStaged(root: string): void {
  // ready.json first: cut short, the rest does not count.
  rmSync(join(root, 'ready.json'), { force: true });
  rmSync(root, { recursive: true, force: true });
}

/** After a change of version: what waits was checked against another one, or is the one that has just failed. */
export function dropStaleReady(paths: AdminPaths, current: string, failed?: string): void {
  const { ready } = updatePaths(paths.root);
  const waiting = readyVersion(paths, current);
  if (!waiting || waiting.info.version === failed) dropStaged(ready);
}

const LEFT = [/^\.incoming-(\d+)(-devices)?$/, /^(?:download|precheck)-(\d+)$/];

/** What earlier processes left when they were killed, and this one's own; not `keep` in versions/. Under the lock. */
export function dropAbandoned(paths: AdminPaths, keep?: string): void {
  for (const dir of [paths.versions, paths.run])
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (name === keep) continue;
      const pid = LEFT.map((pattern) => pattern.exec(name)?.[1]).find(Boolean);
      if (pid && (Number(pid) === process.pid || !runs(Number(pid)))) rmSync(join(dir, name), { recursive: true, force: true });
    }
}

function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
