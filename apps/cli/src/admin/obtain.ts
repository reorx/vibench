// Getting a new version and checking it, with the services running (kb/plans/2026-12-23-in-app-update/updater.md P3): the
// newest public one, which then waits in versions/.ready for the user to restart, or the package a person named. In the
// updater's process or the terminal's, under the lock, with every step in run/update.json.
import { CLI } from '../display-command.ts';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { at, Interrupted, type AdminContext } from './context.ts';
import { downloadPackage, fetchRelease, retrying, type PublicRelease } from './download.ts';
import { locatePackage, notesSince, type PackageSource } from './package.ts';
import { checkDownloadSpace, prepare } from './prepare.ts';
import { Cancelled, decide, UpdateError, type Progress } from './progress.ts';
import { dropStaged, incomingRoot, keepAsReady, readyVersion, type Staged } from './staged.ts';

export interface Obtaining {
  /** When it was looked up just now. Without: it is, for as long as a download is tried. */
  release?: PublicRelease;
  signal?: AbortSignal;
  /** For a terminal that shows it. */
  received?(received: number, size: number): void;
}

/** What `progress` was asked to get. On failure nothing of it is left, and `progress` says what went wrong. */
export async function obtain(ctx: AdminContext, progress: Progress, options: Obtaining = {}): Promise<Staged> {
  const { paths } = ctx;
  const { request, from, to } = progress.run;
  const root = incomingRoot(paths);
  const clean = () => {
    dropStaged(root);
    rmSync(join(paths.run, `download-${process.pid}`), { recursive: true, force: true });
  };
  clean();
  try {
    if (!request.source) throw new Error('没有说要装哪一个包');
    if ('path' in request.source) {
      progress.step('checking');
      return prepare(ctx, locatePackage(request.source.path), root, { from, force: request.force, downloaded: false });
    }
    const ready = request.force ? undefined : readyVersion(paths, from);
    if (ready?.info.version === to) return ready;
    const source = await download(ctx, progress, options);
    at(ctx, 'downloaded');
    progress.step('checking');
    const staged = prepare(ctx, source, root, { from, force: request.force, downloaded: true });
    at(ctx, 'described');
    if (decide(paths, progress.run.id, 'go on') === 'cancel') throw new Cancelled();
    const kept = keepAsReady(ctx, staged);
    clean();
    return kept;
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    clean();
    progress.gaveUp(error);
    throw error;
  }
}

async function download(ctx: AdminContext, progress: Progress, options: Obtaining): Promise<PackageSource> {
  const { from, to } = progress.run;
  const { signal } = options;
  const release = options.release ?? (await retrying(ctx, () => fetchRelease(ctx, signal), signal));
  const { version, size } = release.manifest;
  if (version !== to) throw new UpdateError('changed', `稳定版现在是 ${version}，不是 ${to}`);
  const first = earlierVersionFirst(release, from);
  if (first) throw new Error(first);
  checkDownloadSpace(ctx, size);
  progress.write({ step: 'downloading', download: { received: 0, size }, ...notesSince(release.manifest, from) });
  ctx.io.err(`正在下载 ${release.manifest.archive}\n`);
  return downloadPackage(ctx, release, {
    signal,
    progress: (received, size) => {
      progress.downloaded(received, size);
      options.received?.(received, size);
    },
  });
}

/** Why `release` cannot be installed over `from` at once. */
export function earlierVersionFirst({ manifest }: PublicRelease, from: string): string | undefined {
  const { minUpgradeFrom } = manifest;
  return minUpgradeFrom && Bun.semver.order(from, minUpgradeFrom) < 0
    ? `请先用 ${CLI} upgrade --from <包> 升到 ${minUpgradeFrom}`
    : undefined;
}
