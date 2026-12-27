// `vibench upgrade` at a terminal (kb/plans/2026-12-23-in-app-update/updater.md P3): gets the new version and checks it
// here, asks, then has the updater (updater.ts) restart into it, which goes on when the terminal is closed. In this
// process, as before there was an updater, with VIBENCH_UPGRADE_FOREGROUND=1 or where launchd does not take the job.
import { CLI } from '../display-command.ts';
import { basename, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { devicesNamed, programsFor, updatePaths } from '@vibench/home';
import type { VersionNotes } from '@vibench/http';
import { readConfig, settings } from './config.ts';
import { requireMacos, type AdminContext } from './context.ts';
import { affectsPhone, fetchRelease, programsThere, type PublicRelease } from './download.ts';
import { confirm, confirmStop } from './io.ts';
import { obtain } from './obtain.ts';
import { serverStatus } from './owner.ts';
import { locatePackage, notesSince, parseRelease } from './package.ts';
import { installedBuild } from './prepare.ts';
import { Progress, updateLog, type UpdateRequest } from './progress.ts';
import { requireOwnJobs } from './services.ts';
import { dropAbandoned, dropStaged, type Staged } from './staged.ts';
import { interruptedNotice, readMarker, readState, withLock } from './state.ts';
import { follow, passedOn, start, type Started } from './updater.ts';
import { commit } from './upgrade.ts';

export interface UpgradeOptions {
  from?: string;
  check?: boolean;
  json?: boolean;
  yes: boolean;
  /** Installs the version that is already current again. Never past the downgrade guard. */
  force: boolean;
}

/** Set by a person for whom the updater does not work (kb/docs/deployment.md). */
export const FOREGROUND_VARIABLE = 'VIBENCH_UPGRADE_FOREGROUND';

export async function upgrade(ctx: AdminContext, options: UpgradeOptions): Promise<void> {
  const { paths } = ctx;
  if (options.check) return void (await newest(ctx, options));
  requireMacos(ctx.system);
  const staged = await withLock(paths, async () => {
    const pending = readMarker(paths);
    if (pending) throw new Error(interruptedNotice(pending, false));
    requireOwnJobs(ctx);
    dropAbandoned(paths);
    return options.from === undefined ? await release(ctx, options) : await ownPackage(ctx, options.from, options);
  });
  if (!staged) return;
  await confirmed(ctx, staged, options.yes);
  await restart(ctx, staged, options);
}

/**
 * For a session's agent, whom the update ends: all of it is the updater's, whose log tells what came of it. Resolves when
 * it went through, if this process is still there then; to false when launchd does not take the job.
 */
export async function upgradeFromSession(ctx: AdminContext, from: string | null): Promise<boolean> {
  const { paths, io } = ctx;
  const current = readState(paths).current;
  const request = { by: 'session', restart: {}, force: false, env: passedOn(ctx.env) } as const;
  let started: Started;
  if (from === null) {
    const found = await newest(ctx, { yes: true, force: false });
    if (!found) return true;
    const about = { from: current, to: found.manifest.version, ...notesSince(found.manifest, current) };
    started = await start(ctx, { ...request, source: { release: true } }, about);
  } else {
    const path = resolve(from);
    const { version } = parseRelease(readFileSync(locatePackage(path).release, 'utf8'));
    started = await start(ctx, { ...request, source: { path } }, { from: current, to: version, notes: null });
  }
  if (!started.ok) {
    if (started.code !== 'launchd_failed') throw new Error(started.message);
    io.err(`${started.message}\n`);
    return false;
  }
  io.err(`升级会结束所有正在进行的会话。升级进程已独立启动，日志：${updateLog(paths, started.id)}\n`);
  await follow(ctx, started.id);
  return true;
}

interface Found extends PublicRelease {
  waiting?: Waiting;
}

/** What the public release is, told to the person; undefined when there is nothing to install. */
async function newest(ctx: AdminContext, options: UpgradeOptions): Promise<Found | undefined> {
  const { io, paths } = ctx;
  const { current } = readState(paths);
  const found = await fetchRelease(ctx);
  const { version: latest } = found.manifest;
  const available = current !== latest;
  const waiting = available ? await waitingFor(ctx, found) : undefined;
  if (options.json) {
    const phone = affectsPhone(installedBuild(ctx), found.manifest);
    const missing = waiting ? { platforms: waiting.platforms, devices: waiting.devices } : null;
    io.out(JSON.stringify({ current, latest, available, affectsPhone: phone, waiting: missing }) + '\n');
  } else if (!available) io.out(`已经是最新的 ${latest}\n`);
  else {
    io.out(`稳定版 ${current} → ${latest}\n`);
    io.out(printable(notesText(latest, notesSince(found.manifest, current))));
    if (waiting) io.err(`\n${waiting.notice}\n`);
  }
  return available || options.force ? { ...found, waiting } : undefined;
}

/** All of them, under their versions when there are several. */
function notesText(version: string, { notes, skipped }: { notes: string; skipped: VersionNotes[] }): string {
  if (skipped.length === 0) return notes && `${notes}\n`;
  return [{ version, notes }, ...skipped].map((each) => `${each.version}\n${each.notes}\n`).join('\n');
}

const printable = (text: string) => text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '');

/** Devices of this host that may not get back in after the update, for their programs are not public yet. */
interface Waiting {
  platforms: string[];
  devices: string[];
  /** For the person. */
  notice: string;
  /** Said for a day already: the web offers the version all the same (apps/server/src/domain/update-waiting.ts). */
  late: boolean;
}

/** Of the devices the running Server knows; without one nobody can tell. */
async function waitingFor(ctx: AdminContext, release: PublicRelease): Promise<Waiting | undefined> {
  const { paths } = ctx;
  const { version, devices: published = [] } = release.manifest;
  const status = await serverStatus(paths.relay, 1500).catch(() => undefined);
  const others = (status?.otherDevices ?? []).filter(({ platform }) => !published.includes(platform));
  const asked = [...new Set(others.map(({ platform }) => platform))];
  const there = await Promise.all(asked.map((platform) => programsThere(ctx, release, platform)));
  const platforms = asked.filter((_, at) => !there[at]);
  if (platforms.length === 0) return undefined;
  const devices = others.filter(({ platform }) => platforms.includes(platform)).map(({ name }) => name);
  const late = status?.update?.latest?.version === version;
  const programs = programsFor(platforms);
  const names = devicesNamed(devices);
  const daily = settings(readConfig(paths.config).config).update.check;
  const notice = late
    ? `${version} 还没有 ${programs}。更新后${names}可能连不上，要等程序好了或下一版才能重新连上。`
    : `${version} 已发布，正在等 ${programs}${daily ? '，好了会在网页上提示你' : ''}。` +
      `现在就更新的话，${names}可能连不上，要等程序好了才能重新连上。`;
  return { platforms, devices, notice, late };
}

/** The person may choose not to wait. */
async function ratherNow({ io }: AdminContext, waiting: Waiting | undefined, yes: boolean): Promise<void> {
  if (!waiting || waiting.late || yes) return;
  if (!io.interactive) throw new Error('没有终端可以确认，不等就加 --yes');
  if (!(await confirm(io, '不等了，现在就更新吗？'))) throw new Error('没有确认，什么都没有改');
}

async function release(ctx: AdminContext, options: UpgradeOptions): Promise<Staged | undefined> {
  const found = await newest(ctx, options);
  if (!found) return undefined;
  await ratherNow(ctx, found.waiting, options.yes);
  const { version } = found.manifest;
  const notes = notesSince(found.manifest, readState(ctx.paths).current);
  const progress = begin(ctx, version, { source: { release: true }, force: options.force }, notes);
  return interruptible(progress, (signal) =>
    obtain(ctx, progress, { release: found, signal, received: (received, size) => bar(ctx, received, size) }),
  );
}

async function ownPackage(ctx: AdminContext, from: string, { force }: UpgradeOptions): Promise<Staged> {
  const path = resolve(from);
  const { version } = parseRelease(readFileSync(locatePackage(path).release, 'utf8'));
  const progress = begin(ctx, version, { source: { path }, force }, { notes: null });
  return interruptible(progress, (signal) => obtain(ctx, progress, { signal }));
}

function begin(
  ctx: AdminContext,
  to: string,
  request: Pick<UpdateRequest, 'source' | 'force'>,
  about: { notes: string | null; skipped?: VersionNotes[] },
): Progress {
  const from = readState(ctx.paths).current;
  return Progress.begin(ctx.paths, {
    kind: 'download',
    from,
    to,
    step: 'path' in request.source! ? 'checking' : 'downloading',
    ...about,
    pid: process.pid,
    request: { ...request, by: 'terminal', env: {} },
  });
}

/** Ctrl-C and a closed terminal leave nothing of it. */
async function interruptible(progress: Progress, work: (signal: AbortSignal) => Promise<Staged>): Promise<Staged> {
  const stop = new AbortController();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const abort = () => stop.abort();
  for (const signal of signals) process.on(signal, abort);
  try {
    const staged = await work(stop.signal);
    progress.succeeded();
    return staged;
  } finally {
    for (const signal of signals) process.off(signal, abort);
  }
}

function bar({ io }: AdminContext, received: number, size: number): void {
  const mb = (bytes: number) => (bytes / 1e6).toFixed(1);
  if (io.tty) io.err(`\r${mb(received)} / ${mb(size)} MB${received === size ? '\n' : ''}`);
}

/** Asks. When the answer is no, one of the public release stays for later (updater.md「终端」). */
async function confirmed(ctx: AdminContext, staged: Staged, yes: boolean): Promise<void> {
  const { paths, io } = ctx;
  const { from, version } = staged.info;
  const counts = (await serverStatus(paths.relay, 1500).catch(() => undefined))?.sessions;
  const detail = counts ? `（本机有 ${counts.working} 条会话在工作，${counts.waiting} 条在等你）` : '';
  try {
    await confirmStop(io, `升级 ${from} → ${version}${detail}`, yes);
  } catch (error) {
    if (staged.root === updatePaths(paths.root).ready)
      io.err(`已下载好，之后在网页上点「重启更新」，或再运行 \`${CLI} upgrade\`\n`);
    else dropStaged(staged.root);
    throw error;
  }
}

async function restart(ctx: AdminContext, staged: Staged, { force }: UpgradeOptions): Promise<void> {
  const { paths, io } = ctx;
  const { from, version, notes, skipped } = staged.info;
  const ready = staged.root === updatePaths(paths.root).ready;
  const request: UpdateRequest = {
    by: 'terminal',
    expect: version,
    restart: ready ? {} : { staged: basename(staged.root) },
    force,
    env: passedOn(ctx.env),
  };
  const about = { from, to: version, ...(ready ? { notes, skipped } : { notes: null }) };
  if (ctx.env[FOREGROUND_VARIABLE] !== '1') {
    const started = await start(ctx, request, about);
    if (started.ok) return follow(ctx, started.id);
    if (started.code !== 'launchd_failed') {
      if (!ready) dropStaged(staged.root);
      throw new Error(started.message);
    }
    io.err(`${started.message}\n改在这个终端里升级，做完之前不要关掉它。\n`);
  }
  try {
    await withLock(paths, () => {
      const progress = Progress.begin(paths, { kind: 'upgrade', ...about, step: 'checking', request, pid: process.pid });
      return commit(ctx, staged, progress).catch((error: unknown) => {
        const { failure } = progress.run;
        if (failure) io.err(`没有更新成功。${failure.message}\n`);
        throw error;
      });
    });
  } catch (error) {
    // Also when the lock was taken meanwhile.
    if (!ready) dropStaged(staged.root);
    throw error;
  }
}
