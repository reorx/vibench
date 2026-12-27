// The part of an upgrade that touches the services, `vibench rollback` and `upgrade --recover` (spec T8, 逻辑变动
// upgrade/rollback): a transaction the installed (old) vibench orchestrates, in the updater's process or the terminal's
// (updater.ts, upgrade-command.ts). The new version is unpacked and checked already (prepare.ts); commit() asks again what may
// have changed since. Then, with run/upgrade.json recording the phase, stop (Dispatcher first), snapshot the database with
// the old version's db-tools (node-admin.ts), switch current/previous and bin/, start (Server first) and check health. Any
// failure from stopping on reverts: stop what came up, put the snapshot back when the database's migrations no longer match
// it, switch back and start the old version. A process that died leaves run/upgrade.json, and the updater launchd starts
// again, `upgrade --recover` (which service-run starts by itself, recovery.ts) or `rollback` does that same revert.
// The device store of this Mac's Dispatcher goes along (device-store.ts): copied with the snapshot, put back first.
// Every step and what came of it goes to run/update.json (progress.ts), for the web.
import { CLI } from '../display-command.ts';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
  lstatSync,
} from 'node:fs';
import { uptime } from 'node:os';
import { join, relative } from 'node:path';
import { updatePaths } from '@vibench/home';
import type { UpdateFailure } from '@vibench/http';
import { isVersion } from '../version.ts';
import { installApp } from './app.ts';
import { filesToTurn, readsColon, turnBack } from './config-notation.ts';
import { readConfig, settings } from './config.ts';
import { at, Interrupted, type AdminContext } from './context.ts';
import {
  copyStoreFiles,
  COPY_DIR,
  deviceStoreBytes,
  deviceStorePath,
  pruneStoreCopies,
  putStoreBack,
  UNREADABLE,
} from './device-store.ts';
import { placeDevices, pruneDevices } from './devices.ts';
import { affectsPhone, fetchRelease } from './download.ts';
import { serverStatus } from './owner.ts';
import { confirm, confirmStop } from './io.ts';
import { dbTools } from './node-admin.ts';
import { installBinaries, parseBuild, type BuildManifest } from './package.ts';
import {
  buildOf,
  checkDiskSpace,
  databaseBytes,
  installedAlready,
  installedBuild,
  rehearse,
  sameStore,
  verifyAgain,
} from './prepare.ts';
import { Cancelled, codeOf, decide, Progress, readUpdate, UpdateError } from './progress.ts';
import { startProblem } from './recovery.ts';
import {
  dispatcherConfigured,
  dispatcherOnline,
  hostDevice,
  logOf,
  serverHealthy,
  requireOwnJobs,
  stopAll,
  waitFor,
} from './services.ts';
import { rollbackNotice } from './signature.ts';
import { devicesIn, dropAbandoned, dropStaged, dropStaleReady, packageIn, type Staged } from './staged.ts';
import {
  changeOf,
  cutShort,
  clearMarker,
  linkedVersion,
  pointLink,
  readMarker,
  readState,
  versionDir,
  withLock,
  writeMarker,
  writeState,
  interruptedNotice,
  type HistoryEntry,
  type HostState,
  type Marker,
  type Phase,
} from './state.ts';

const DATABASE_FILES = ['vibench.sqlite', 'vibench.sqlite-wal', 'vibench.sqlite-shm'];
/** backups/<UTC>-<version>: the snapshots `upgrade` takes, the only ones it ever removes. */
const UPGRADE_SNAPSHOT = /^\d{8}T\d{6}(?:\.\d{3})?Z-(.+)$/;

/** What is known this long ago is asked again: the database has gone on since. */
const STALE_MS = 10 * 60_000;
/** For the Server to tell every page that the connection is about to go, and why (updater.md P6). */
const BEFORE_STOP_MS = 1500;

/**
 * Installs what `staged` has, under the lock: asks again what may have changed since it was checked, with nothing stopped
 * yet, then stops the services and changes the version. Whatever comes of it is in `progress` when it returns or throws.
 */
export async function commit(ctx: AdminContext, staged: Staged, progress: Progress): Promise<void> {
  const { paths, io } = ctx;
  const { from, version: to } = staged.info;
  const state = readState(paths);
  let sessionsBefore: Marker['sessionsBefore'];
  try {
    progress.step('checking');
    await checkAgain(ctx, staged, state.current);
    at(ctx, 'checked');
    const status = await serverStatus(paths.relay, 1500).catch(() => undefined);
    sessionsBefore = status && hostDevice(ctx, status)?.sessionsStore?.state;
    if (decide(paths, progress.run.id, 'go on') === 'cancel') throw new Cancelled();
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    if (!isReady(ctx, staged) || UNUSABLE.has(codeOf(error))) dropStaged(staged.root);
    progress.gaveUp(error);
    throw error;
  }
  await announce(ctx, progress);
  const build = buildOf(packageIn(staged.root));
  const reuse = installedAlready(ctx, to, build);
  const marker: Marker = {
    kind: 'upgrade',
    from,
    to,
    previous: state.previous,
    phase: 'stopping',
    snapshot: null,
    snapshotMigrations: null,
    createdVersion: !reuse,
    sessionsBefore,
    startedAt: now(),
  };
  let devices: string[];
  try {
    enter(ctx, marker, 'stopping');
    await stopAll(ctx.services);
    enter(ctx, marker, 'snapshotting');
    const dir = join(paths.backups, `${stamp()}-${from}`);
    const fromBuild = installedBuild(ctx);
    takeSnapshot(ctx, marker, dir, { kind: 'upgrade', fromBuild: fromBuild.build });
    at(ctx, 'snapshotted');
    const stores = copyStores(ctx, marker, dir, sameStore(fromBuild, build));
    enter(ctx, marker, 'switching');
    if (!reuse) renameSync(packageIn(staged.root), versionDir(paths, to));
    devices = placeDevices(devicesIn(staged.root), join(paths.deviceBinaries, to));
    at(ctx, 'placed');
    switchTo(ctx, to, from);
    enter(ctx, marker, 'starting');
    progress.step('confirming');
    await startAndCheck(ctx, {
      serverMigrates: build.migrations !== marker.snapshotMigrations,
      storeMigrates: build.deviceMigrations !== stores,
      sessions: marker.sessionsBefore !== 'unavailable',
    });
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    return failed(ctx, marker, error, '升级', progress, staged.root);
  }
  const history = await finish(ctx, marker, state, progress);
  dropStaged(staged.root);
  const pruned = prune(ctx, { current: to, previous: from, history });
  io.out(`已升级到 ${to}（构建 ${build.build.slice(0, 12)}）。上一个版本 ${from} 留着，${CLI} rollback 可以回去。\n`);
  if (devices.length) io.out(`设备程序：${devices.join('、')}，放在 ${join(paths.deviceBinaries, to)}\n`);
  if (marker.snapshot) io.out(`升级前的快照：${join(ctx.home, marker.snapshot)}\n`);
  if (pruned.length) io.out(`清理了：${pruned.join('、')}\n`);
}

/** The failures after which what was downloaded would fail again: it does not go on waiting for a restart (P12). */
const UNUSABLE = new Set(['damaged', 'verify', 'withdrawn', 'rehearse']);

/** It is the downloaded one that waits for the user, not one of `--from`. */
function isReady(ctx: AdminContext, staged: Staged): boolean {
  return staged.root === updatePaths(ctx.paths.root).ready;
}

/** updater.md P11: it may have waited for days. */
async function checkAgain(ctx: AdminContext, staged: Staged, current: string): Promise<void> {
  const { from, version, checkedAt } = staged.info;
  const pending = readMarker(ctx.paths);
  if (pending) throw new Error(interruptedNotice(pending, false));
  requireOwnJobs(ctx);
  if (from !== current)
    throw new UpdateError('damaged', `${version} 是按 ${from} 检查的，现在的版本是 ${current}。重新下载再升级`);
  verifyAgain(ctx, staged, { downloaded: isReady(ctx, staged) });
  if (isReady(ctx, staged)) await requireNotWithdrawn(ctx, version);
  checkDiskSpace(ctx, staged.root);
  if (Date.now() - checkedAt > STALE_MS) rehearse(ctx, staged.root, from);
}

/** The public release is older than it: it was taken back. Out of reach: it was checked when it was downloaded. */
async function requireNotWithdrawn(ctx: AdminContext, version: string): Promise<void> {
  const release = await fetchRelease(ctx, AbortSignal.timeout(10_000)).catch(() => undefined);
  if (release && Bun.semver.order(release.manifest.version, version) < 0)
    throw new UpdateError('withdrawn', `${version} 已撤回，现在的稳定版是 ${release.manifest.version}`);
}

/** Tells the web that the connection is about to go, and until when it need not worry. */
async function announce(ctx: AdminContext, progress: Progress): Promise<void> {
  progress.write({ step: 'restarting', restartLimitMs: restartLimitMs(ctx) });
  await Bun.sleep(ctx.waits?.beforeStop ?? BEFORE_STOP_MS);
}

/** updater.md P6b: the longest both ways take, there and back. */
export function restartLimitMs(ctx: AdminContext): number {
  const { config } = ctx.paths;
  if (!existsSync(config)) return 0;
  const { healthSeconds } = settings(readConfig(config).config).service;
  const store = deviceStorePath(ctx);
  const [database, sessions] = [databaseBytes(ctx), store ? deviceStoreBytes(store) : 0];
  const copying = waitSeconds(0, database + sessions, true);
  const starting = waitSeconds(healthSeconds, database, true) + waitSeconds(healthSeconds, sessions, true);
  return (STOPPING_SECONDS + copying + starting) * 2 * 1000;
}

/** Both services, each as long as services.ts waits for it. */
const STOPPING_SECONDS = 40;

export async function rollback(ctx: AdminContext, options: { yes: boolean }): Promise<void> {
  const { paths, io } = ctx;
  await withLock(paths, async () => {
    const pending = readMarker(paths);
    if (pending) return recoverLocked(ctx, pending);
    requireOwnJobs(ctx);
    dropAbandoned(paths);
    const state = readState(paths);
    const from = state.current;
    const to = state.previous;
    if (!to) throw new Error('没有上一个版本可以回去（还没有升级过）');
    const toDir = versionDir(paths, to);
    if (!existsSync(join(toDir, 'build.json')))
      throw new Error(`上一个版本 ${to} 的目录 ${toDir} 已经不在了，不能回去`);
    const toBuild = parseBuild(readFileSync(join(toDir, 'build.json'), 'utf8'), join(toDir, 'build.json'));
    const fromBuild = installedBuild(ctx);
    const signers = rollbackNotice(
      ctx.system.signature(join(paths.bin, 'vibench')),
      ctx.system.signature(join(toDir, 'bin', 'vibench')),
      to,
    );
    if (signers) io.err(`${signers}\n`);
    const before = join(paths.backups, `before-rollback-${stamp()}`);
    const restore = existsSync(paths.database) ? snapshotToRestore(ctx, state, from, to, toBuild) : undefined;
    if (restore)
      io.err(
        `${to} 的表结构比现在的库旧（库有 ${restore.applied} 条迁移，${to} 只认 ${toBuild.migrations} 条）：` +
          `要把库恢复成升级到 ${from} 之前的快照（${restore.at}）。快照之后写入的数据（Issue、会话、配置变更）会丢，` +
          `丢失的库留在 ${before}\n`,
      );
    const store = storeToRestore(ctx, state, from, to, toBuild);
    if (store)
      io.err(
        `${store.why}：要把本机的会话数据换回升级到 ${from} 之前的（${store.at}）。那之后新开的会话不能接着聊；` +
          `原有的会话可以接着聊，但那之后的对话会从页面上消失。换下来的留在 ${store.copy.path}.failed-<时间>\n`,
      );
    const status = await serverStatus(paths.relay, 1500).catch(() => undefined);
    await confirmStop(io, `回滚 ${from} → ${to}`, options.yes);
    const request = { by: 'terminal', force: false, env: {} } as const;
    const progress = Progress.begin(paths, { kind: 'rollback', from, to, step: 'checking', request, pid: process.pid });
    await announce(ctx, progress);
    const marker: Marker = {
      kind: 'rollback',
      from,
      to,
      previous: to,
      phase: 'stopping',
      snapshot: null,
      snapshotMigrations: null,
      createdVersion: false,
      sessionsBefore: status && hostDevice(ctx, status)?.sessionsStore?.state,
      startedAt: new Date().toISOString(),
    };
    let left: string | undefined;
    try {
      enter(ctx, marker, 'stopping');
      await stopAll(ctx.services);
      enter(ctx, marker, 'snapshotting');
      takeSnapshot(ctx, marker, before, { kind: 'before-rollback', fromBuild: fromBuild.build });
      copyStores(ctx, marker, before, !store);
      marker.replaced = { database: !!restore, stores: !!store };
      enter(ctx, marker, 'switching');
      // The program last, as in revert(): the one there now knows both databases, whichever is in place.
      if (store) left = putStoreBack(store.copy, ctx.home, stamp());
      at(ctx, 'store-replaced');
      if (restore) putDatabase(ctx, join(restore.dir, 'vibench.sqlite'));
      at(ctx, 'database-replaced');
      if (endPiSessions(ctx, from, to)) {
        // Cut short or failed after this, `from` gets the store back with them as they were.
        marker.replaced.stores = true;
        writeMarker(ctx.paths, marker);
      }
      switchTo(ctx, to, from);
      enter(ctx, marker, 'starting');
      progress.step('confirming');
      await startAndCheck(ctx, { ...PATIENT, sessions: marker.sessionsBefore !== 'unavailable' });
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      return failed(ctx, marker, error, '回滚', progress);
    }
    await finish(ctx, marker, state, progress, { restored: restore ? relative(ctx.home, restore.dir) : null });
    // Only for going back from this: what was replaced lies beside the store.
    dropStoreCopies(ctx, marker);
    io.out(`已回到 ${to}。${from} 留着，可以 ${CLI} upgrade --from <包> 再升上去。\n`);
    if (affectsPhone(fromBuild, toBuild)) io.out('手机要等 Mac 再升级后才能用，Mac 上的浏览器不受影响。\n');
    if (restore) io.out(`库已恢复成 ${restore.at} 的快照；回滚前的库留在 ${before}\n`);
    else io.out('表结构没变，库没有动。\n');
    if (store) io.out(`会话数据已换回 ${store.at} 的；回滚前的留在 ${left}\n`);
  });
}

/**
 * The change went through: into the history, then for the web to read, then the files of a version gone back to, and only
 * then the marker goes, which opens the Server's doors (T5, updater.md P6a).
 */
async function finish(
  ctx: AdminContext,
  marker: Marker,
  state: HostState,
  progress: Progress,
  about: Pick<HistoryEntry, 'restored'> = {},
): Promise<HistoryEntry[]> {
  const { kind, from, to, snapshot, deviceStores } = marker;
  const stores = kind === 'upgrade' && deviceStores ? { deviceStores } : {};
  const entry: HistoryEntry = { kind, from, to, snapshot, ...about, ...stores, at: now() };
  const history = [...state.history, entry];
  writeState(ctx.paths, { current: to, previous: from, history });
  at(ctx, 'recorded');
  progress.succeeded();
  at(ctx, 'told');
  await turnFilesBack(ctx, marker);
  clearMarker(ctx.paths);
  dropStaleReady(ctx.paths, to);
  return history;
}

/** While there is a marker: cut short here, the next recovery comes to finished() and does it again. */
async function turnFilesBack(ctx: AdminContext, { kind, from, to, snapshot }: Marker): Promise<void> {
  if (kind !== 'rollback') return;
  // What it goes back from had the Projects; the database in place may be the one from before the update.
  const database = snapshot ? join(ctx.home, snapshot, 'vibench.sqlite') : ctx.paths.database;
  await turnBack(ctx, filesToTurn(ctx, { from, to, database }));
  at(ctx, 'files-turned');
}

const now = () => new Date().toISOString();

/** `upgrade --recover`: an upgrade or rollback cut short goes back to where it started. */
export async function recover(ctx: AdminContext): Promise<void> {
  await withLock(ctx.paths, async () => {
    const marker = readMarker(ctx.paths);
    if (!marker) return void ctx.io.out('没有中断的升级或回滚，不用恢复。\n');
    await recoverLocked(ctx, marker);
  });
}

/** A recovery that is killed is begun again from the start, this many times; then it has failed. */
const MAX_ATTEMPTS = 3;

/** Under the lock. */
export async function recoverLocked(ctx: AdminContext, marker: Marker): Promise<void> {
  const progress = progressOf(ctx, marker);
  if (finished(readState(ctx.paths), marker)) {
    progress.succeeded();
    await turnFilesBack(ctx, marker);
    clearMarker(ctx.paths);
    dropStaleReady(ctx.paths, marker.to);
    return void ctx.io.out(`上次的${changeOf(marker)}已经完成，只差清掉标记；现在是 ${marker.to}。\n`);
  }
  requireOwnJobs(ctx);
  const failedBefore = marker.recovery?.failedAt !== undefined;
  if (failedBefore && (await chooseVersion(ctx, marker)) === 'stay') {
    await finish(ctx, marker, readState(ctx.paths), progress);
    return void ctx.io.out(`留在 ${marker.to}，数据没有动。${CLI} rollback 可以回到 ${marker.from}。\n`);
  }
  if (!failedBefore) ctx.io.err(`${cutShort(marker)}；现在回到 ${marker.from}。\n`);
  marker.recovery = { attempts: failedBefore ? 1 : (marker.recovery?.attempts ?? 0) + 1 };
  const code = (progress.run.failure?.code as UpdateFailure | undefined) ?? cutShortBy(progress.run.startedAt);
  progress.goingBack(restartLimitMs(ctx));
  let outcome: RevertOutcome;
  try {
    if (marker.recovery.attempts > MAX_ATTEMPTS) {
      marker.recovery.attempts = MAX_ATTEMPTS;
      throw new Error(`恢复了 ${MAX_ATTEMPTS} 次都没做完就中断了`);
    }
    outcome = await revert(ctx, marker);
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    const left = await leaveRunning(ctx, marker, error, () => progress.failed({ code, outcome: 'stuck' }));
    throw new Error(
      `退回 ${marker.from} 没有成功：${(error as Error).message}。${left}。修好后运行 ${CLI} upgrade --recover`,
    );
  }
  dropStaleReady(ctx.paths, marker.from, marker.to);
  progress.failed({ code, outcome: outcome.healthy ? 'reverted' : 'down' });
  report(ctx, marker, outcome);
  if (!outcome.healthy)
    throw new Error(
      `已回到 ${marker.from} 的文件，但它没有起来：${outcome.problem}。看 ${CLI} status 和 ${logOf(ctx, 'server')}`,
    );
}

/** What the web was told of this change, to go on with; a version from before run/update.json told it nothing. */
function progressOf(ctx: AdminContext, { kind, from, to }: Marker): Progress {
  const told = readUpdate(ctx.paths);
  if (told && told.kind === kind && told.from === from && told.to === to) return Progress.of(ctx.paths, told);
  const request = { by: 'terminal', force: false, env: {} } as const;
  return Progress.begin(ctx.paths, { kind, from, to, step: 'reverting', request, pid: process.pid });
}

/** The process that did it is gone: because the Mac was switched off since, or by itself. */
export function cutShortBy(startedAt: number): 'interrupted' | 'crashed' {
  return Date.now() - uptime() * 1000 > startedAt ? 'interrupted' : 'crashed';
}

/** The history has this very change as gone through: it was cut short before its marker went (T8). */
function finished(state: HostState, marker: Marker): boolean {
  const last = state.history.at(-1);
  return (
    last !== undefined &&
    !last.recovered &&
    state.current === marker.to &&
    (['kind', 'from', 'to'] as const).every((key) => last[key] === marker[key]) &&
    last.at >= marker.startedAt
  );
}

/**
 * Going back failed: noted in the marker, so that service-run neither tries it again nor holds the Server (T9), and
 * both services are started on what is there now, but where the program must not run on the database it would get.
 * What became of it, for the person. When it cannot even be noted they stay stopped: they would begin it all again.
 */
async function leaveRunning(ctx: AdminContext, marker: Marker, error: unknown, tell: () => void): Promise<string> {
  const reason = error instanceof Error ? error.message : String(error);
  marker.recovery = { attempts: marker.recovery?.attempts ?? 0, failedAt: now(), reason };
  writeMarker(ctx.paths, marker);
  tell();
  const problems: string[] = [];
  for (const service of ['server', 'dispatcher'] as const) {
    const problem = startProblem(ctx, service);
    if (problem) problems.push(problem);
    else
      await ctx.services
        .start(service)
        .catch((failure: Error) => void problems.push(`${service} 没有启动：${failure.message}`));
  }
  return problems.length ? problems.join('；') : `先用现在的版本 ${linkedVersion(ctx.paths.current)} 启动了服务`;
}

/**
 * After a recovery that failed (T9b) Vibench may have been used for days on what it left: what going back would lose,
 * and the choice, which nobody makes for the person.
 */
async function chooseVersion(ctx: AdminContext, marker: Marker): Promise<'back' | 'stay'> {
  const { io, paths } = ctx;
  const { from, to, recovery } = marker;
  const changed = databaseChanged(ctx, marker) || changedStores(ctx, marker).length > 0;
  const back =
    `回到 ${from}：会停掉 Dispatcher，结束所有正在进行的会话。` +
    (changed
      ? `库和会话数据换回 ${marker.startedAt} 的，之后写入的数据（Issue、会话、配置变更）会丢，换下来的留在 ${paths.data} 和会话数据旁边，名字里有 failed-`
      : '数据没有变过，不会丢');
  const canStay = await runsNow(ctx, to);
  io.err(
    `上次的${changeOf(marker)}中断后没能退回 ${from}（${recovery!.failedAt}：${recovery!.reason}）。之后 Vibench 可能照常用过。\n` +
      (canStay ? `  1) ${back}\n  2) 留在 ${to}：它现在运行正常，数据都不动\n` : `${back}\n`),
  );
  if (!io.interactive) throw new Error(`退回还是留下要在终端里选，什么都没有改。请在终端里运行 ${CLI} upgrade --recover`);
  if (!canStay) {
    if (await confirm(io, '继续吗？')) return 'back';
  } else {
    const answer = (await io.ask('选 1 还是 2？ ')).trim();
    if (answer === '1') return 'back';
    if (answer === '2') return 'stay';
  }
  throw new Error('没有选，什么都没有改');
}

/** Whether `version` is the one installed and both its services are up. */
async function runsNow(ctx: AdminContext, version: string): Promise<boolean> {
  const { paths } = ctx;
  if (linkedVersion(paths.current) !== version || !existsSync(paths.config)) return false;
  if (!(await serverHealthy(settings(readConfig(paths.config).config)))) return false;
  return !dispatcherConfigured(ctx) || (await dispatcherOnline(ctx).catch(() => false));
}

/**
 * The upgrade snapshot rollback restores when the target is older than the database: the one taken when this
 * version was installed over `to`.
 */
function snapshotToRestore(ctx: AdminContext, state: HostState, from: string, to: string, toBuild: BuildManifest) {
  const applied = dbTools(ctx, versionDir(ctx.paths, from)).migrations(ctx.paths.database);
  if (applied <= toBuild.migrations) return undefined;
  const entry = upgradeBetween(state, to, from);
  const dir = entry?.snapshot ? join(ctx.home, entry.snapshot) : undefined;
  if (!dir || !existsSync(join(dir, 'vibench.sqlite')))
    throw new Error(
      `库已经有 ${applied} 条迁移，${to} 只认 ${toBuild.migrations} 条，要恢复升级到 ${from} 之前的快照，但找不到它` +
        `${dir ? `（${dir}）` : ''}，不能回去`,
    );
  const info = JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8')) as { at?: string };
  return { dir, applied, at: info.at ?? entry!.at };
}

/** The last upgrade from `from` to `to` that went through. */
function upgradeBetween(state: HostState, from: string, to: string): HistoryEntry | undefined {
  return [...state.history]
    .reverse()
    .find((item) => item.kind === 'upgrade' && item.from === from && item.to === to && !item.recovered);
}

/**
 * The copy of this Mac's sessions from before `from` was installed over `to`, when `to` does not know the store as it is
 * now: a Dispatcher that finds it newer than itself opens no session at all. A version from before build.json told its
 * number is taken to know what was there when it was replaced.
 */
function storeToRestore(ctx: AdminContext, state: HostState, from: string, to: string, toBuild: BuildManifest) {
  const path = deviceStorePath(ctx);
  const applied = path && storeState(ctx, from, path);
  if (!applied || applied.migrations === 0) return undefined;
  const entry = upgradeBetween(state, to, from);
  const copy = entry?.deviceStores?.find((item) => item.path === path);
  const at = entry?.snapshot ? snapshotTime(join(ctx.home, entry.snapshot)) : undefined;
  const known = toBuild.deviceMigrations;
  const knows =
    known !== undefined
      ? applied.migrations <= known
      : copy
        ? applied.migrations === copy.migrations
        : at !== undefined && applied.lastAppliedAt !== null && applied.lastAppliedAt <= at;
  if (knows) return undefined;
  const why = `${to} 不认识现在的会话数据（有 ${applied.migrations} 条迁移${known === undefined ? '，升级之后改过格式' : `，它只认 ${known} 条`}）`;
  if (!copy || !existsSync(join(ctx.home, copy.copy)))
    throw new Error(
      `${why}，要换回升级到 ${from} 之前的副本，但没有这份副本${copy ? `（${join(ctx.home, copy.copy)}）` : ''}，不能回去：` +
        '回去以后本机的会话都会打不开。什么都没有改',
    );
  return { copy, why, at: at ?? entry!.at };
}

/** When an upgrade took its snapshot, which is before the new version ran. */
function snapshotTime(dir: string): string | undefined {
  const file = join(dir, 'backup.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { at?: string }).at : undefined;
}

/** Records the phase. */
function enter(ctx: AdminContext, marker: Marker, phase: Phase): void {
  marker.phase = phase;
  writeMarker(ctx.paths, marker);
  at(ctx, phase);
}

/**
 * The database (when there is one) with the current version's db-tools into `dir`, with config.toml and
 * dispatcher.toml and backup.json; the marker knows the folder first and the migrations once it is complete.
 */
function takeSnapshot(
  ctx: AdminContext,
  marker: Marker,
  dir: string,
  about: { kind: string; fromBuild: string },
): void {
  const { paths } = ctx;
  if (!existsSync(paths.database)) return;
  marker.snapshot = relative(ctx.home, dir);
  writeMarker(paths, marker);
  const taken = dbTools(ctx, versionDir(paths, marker.from)).snapshot(paths.database, dir);
  for (const file of [paths.config, paths.dispatcherToml])
    if (existsSync(file)) {
      copyFileSync(file, join(dir, file === paths.config ? 'config.toml' : 'dispatcher.toml'));
      chmodSync(join(dir, file === paths.config ? 'config.toml' : 'dispatcher.toml'), 0o600);
    }
  const backup = {
    kind: about.kind,
    from: marker.from,
    fromBuild: about.fromBuild,
    to: marker.to,
    migrations: taken.migrations,
    at: new Date().toISOString(),
  };
  writeFileSync(join(dir, 'backup.json'), JSON.stringify(backup, null, 2) + '\n', { mode: 0o600 });
  marker.snapshotMigrations = taken.migrations;
  writeMarker(paths, marker);
}

/**
 * Copies the device store of this host's Dispatcher into `dir`, with both services stopped, and notes it in the marker
 * once it is complete. `same`: both versions leave it with the same migrations, so where it cannot be cloned there is no
 * copy. Resolves to its number of migrations; undefined when there is no Dispatcher.
 */
function copyStores(ctx: AdminContext, marker: Marker, dir: string, same: boolean): number | undefined {
  const path = deviceStorePath(ctx);
  if (!path) return undefined;
  const copy = join(dir, COPY_DIR);
  const copied = copyStoreFiles(path, copy, same);
  const migrations = storeMigrations(ctx, marker.from, path) ?? UNREADABLE;
  if (!copied) return migrations;
  marker.deviceStores = [{ path, copy: relative(ctx.home, copy), migrations }];
  writeMarker(ctx.paths, marker);
  return migrations;
}

/** By the db-tools of `version`; undefined when the store cannot be read. */
function storeState(ctx: AdminContext, version: string, path: string) {
  try {
    return dbTools(ctx, versionDir(ctx.paths, version)).deviceMigrations(path);
  } catch {
    return undefined;
  }
}

/**
 * The device store stays when both versions have its migrations, with the sessions of Pi in it. A version from before Pi,
 * which came together with the colon, cannot open any session when one of those is down as running: after a crash of
 * `from` it is. What the store is like does not keep a version from being changed. True: there were some.
 */
function endPiSessions(ctx: AdminContext, from: string, to: string): boolean {
  const store = deviceStorePath(ctx);
  const program = versionDir(ctx.paths, from);
  // Gone: this has been done before the folder was removed.
  if (!store || readsColon(ctx, to) || !existsSync(program)) return false;
  try {
    return dbTools(ctx, program).endDeviceSessions(store, 'pi').ended > 0;
  } catch (error) {
    ctx.io.err(`没能把 Pi 的会话标成已结束（${(error as Error).message}）。${to} 启动后如果会话打不开，见 ${logOf(ctx, 'dispatcher')}\n`);
    return false;
  }
}

function storeMigrations(ctx: AdminContext, version: string, path: string): number | undefined {
  return storeState(ctx, version, path)?.migrations;
}

function dropStoreCopies(ctx: AdminContext, marker: Marker): void {
  for (const { copy } of marker.deviceStores ?? []) rmSync(join(ctx.home, copy), { recursive: true, force: true });
}

/** current → versions/<to>, previous → versions/<previous>, and bin/ from versions/<to>/bin. */
function switchTo(ctx: AdminContext, to: string, previous: string | null): void {
  pointLink(ctx.paths, 'previous', previous);
  pointLink(ctx.paths, 'current', to);
  installBinaries(versionDir(ctx.paths, to), ctx.paths.bin);
  installApp(ctx);
}

interface StartCheck {
  /** The Server, the Dispatcher will migrate its database, or it is not known. */
  serverMigrates: boolean;
  storeMigrates: boolean;
  /** This Mac's sessions have to be usable. */
  sessions: boolean;
}

/** For a version that has run here before: what its databases are like by now is not looked into. */
export const PATIENT: StartCheck = { serverMigrates: true, storeMigrates: true, sessions: true };

const GB = 1024 ** 3;

/** service.health_seconds, and a minute for each GB that will be migrated (or checked) on the way up. */
export function waitSeconds(healthSeconds: number, bytes: number, migrates: boolean): number {
  return healthSeconds + (migrates ? Math.round((bytes / GB) * 60) : 0);
}

/**
 * Starts the Server and waits until it is healthy (the new Server migrates now), then the Dispatcher until it
 * is online with this Mac's sessions usable (T3; a Server that does not tell is believed); each within waitSeconds.
 * Without config.toml (setup has not run) nothing is started.
 */
export async function startAndCheck(ctx: AdminContext, check: StartCheck): Promise<void> {
  if (!existsSync(ctx.paths.config)) return void ctx.io.err(`还没运行过 ${CLI} setup：只换了版本，没有启动服务。\n`);
  const s = settings(readConfig(ctx.paths.config).config);
  const seconds = waitSeconds(s.service.healthSeconds, databaseBytes(ctx), check.serverMigrates);
  await ctx.services.start('server');
  if (!(await waitFor(() => serverHealthy(s), seconds, ctx.pollMs)))
    throw new UpdateError(
      'start_server',
      `Server ${seconds} 秒内没有起来（http://127.0.0.1:${s.server.port}/healthz、浏览器入口 ${s.server.webPort}），见 ${logOf(ctx, 'server')}`,
    );
  if (!dispatcherConfigured(ctx)) return;
  const store = deviceStorePath(ctx);
  const patience = waitSeconds(s.service.healthSeconds, store ? deviceStoreBytes(store) : 0, check.storeMigrates);
  await ctx.services.start('dispatcher');
  let device: ReturnType<typeof hostDevice>;
  const online = async () => (device = hostDevice(ctx, await serverStatus(ctx.paths.relay, 1500)))?.online === true;
  if (!(await waitFor(online, patience, ctx.pollMs)))
    throw new UpdateError(
      'start_dispatcher',
      `本机的 Dispatcher ${patience} 秒内没有连上 Server，见 ${logOf(ctx, 'dispatcher')}`,
    );
  // The Dispatcher says so once, when it connects: waiting longer changes nothing.
  if (check.sessions && device?.sessionsStore?.state === 'unavailable')
    throw new UpdateError(
      'device_store',
      `本机的会话数据不能用（${device.sessionsStore.reason ?? '原因未知'}），见 ${logOf(ctx, 'dispatcher')}`,
    );
}

interface RevertOutcome {
  healthy: boolean;
  problem?: string;
  /** Where the database the failed version had touched went, when the snapshot was put back. */
  failedDatabase?: string;
  /** The same of the device stores. */
  failedStores: string[];
}

/**
 * Back to `marker.from`: stop what runs, put the copies of the device stores and the snapshot back where the migrations
 * differ from them (or cannot be read), switch current/previous and bin/ back, remove what this change installed, start.
 * The programs last: cut short or failed before them, the version that stays knows every database as it is.
 */
async function revert(ctx: AdminContext, marker: Marker): Promise<RevertOutcome> {
  const { paths } = ctx;
  enter(ctx, marker, 'reverting');
  await stopAll(ctx.services);
  const failedStores = restoreStoresIfChanged(ctx, marker);
  at(ctx, 'stores-restored');
  // After a recovery that failed the new version was in use (T9) and may have turned the files. Whether one failed the
  // marker does not say any more when this is cut short and begun again, so any recovery looks.
  const files = marker.recovery
    ? filesToTurn(ctx, { from: marker.to, to: marker.from, database: paths.database })
    : undefined;
  const failedDatabase = restoreIfChanged(ctx, marker);
  at(ctx, 'database-restored');
  if (marker.snapshot && marker.snapshotMigrations === null)
    rmSync(join(ctx.home, marker.snapshot), { recursive: true, force: true });
  // As with the files: only after a recovery that failed was the new version in use.
  if (marker.recovery) endPiSessions(ctx, marker.to, marker.from);
  switchTo(ctx, marker.from, marker.previous);
  at(ctx, 'switched-back');
  // Not before: until then the new version may have to go on, and it has them down as turned. Nor after its folder is
  // gone: begun again, this asks its db-tools for the Projects.
  await turnBack(ctx, files);
  if (marker.createdVersion && marker.to !== marker.from)
    for (const dir of [versionDir(paths, marker.to), join(paths.deviceBinaries, marker.to)])
      rmSync(dir, { recursive: true, force: true });
  dropAbandoned(paths);
  if (marker.recovery) {
    noteRecovered(ctx, marker);
    at(ctx, 'noted');
  }
  clearMarker(paths);
  at(ctx, 'cleared');
  // Put back or not needed: the copy that a rollback may need is the one of the last upgrade that went through.
  dropStoreCopies(ctx, marker);
  const outcome = { failedDatabase, failedStores };
  try {
    await startAndCheck(ctx, { ...PATIENT, sessions: marker.sessionsBefore !== 'unavailable' });
    return { healthy: true, ...outcome };
  } catch (error) {
    return { healthy: false, problem: (error as Error).message, ...outcome };
  }
}

/** So that status can say what happened while nobody was looking. Once, also when it is cut short right after. */
function noteRecovered(ctx: AdminContext, marker: Marker): void {
  const state = readState(ctx.paths);
  const last = state.history.at(-1);
  if (last?.recovered && last.at >= marker.startedAt) return;
  const { kind, from, to } = marker;
  const entry: HistoryEntry = { kind, from, to, snapshot: null, recovered: true, at: now() };
  writeState(ctx.paths, { ...state, history: [...state.history, entry] });
}

/** The marker's copies whose store was replaced, no longer has their number of migrations, or cannot be read. */
function changedStores(ctx: AdminContext, marker: Marker): NonNullable<Marker['deviceStores']> {
  return (marker.deviceStores ?? []).filter(
    (copy) => marker.replaced?.stores || storeMigrations(ctx, marker.from, copy.path) !== copy.migrations,
  );
}

/** Puts them back; where the others went. */
function restoreStoresIfChanged(ctx: AdminContext, marker: Marker): string[] {
  const failed = changedStores(ctx, marker).flatMap((copy) => putStoreBack(copy, ctx.home, stamp()) ?? []);
  notReplaced(ctx, marker, 'stores');
  return failed;
}

/** Is there again: from here on its number of migrations tells, also when this is cut short and begun again. */
function notReplaced(ctx: AdminContext, marker: Marker, what: 'database' | 'stores'): void {
  if (!marker.replaced?.[what]) return;
  marker.replaced[what] = false;
  writeMarker(ctx.paths, marker);
}

/** The database was replaced, no longer has the number of migrations of the marker's snapshot, or cannot be read. */
function databaseChanged(ctx: AdminContext, marker: Marker): boolean {
  if (!marker.snapshot || marker.snapshotMigrations === null) return false;
  if (marker.replaced?.database) return true;
  try {
    const tools = dbTools(ctx, versionDir(ctx.paths, marker.from));
    return tools.migrations(ctx.paths.database) !== marker.snapshotMigrations;
  } catch {
    return true;
  }
}

/** Puts the marker's snapshot back when the database changed; where the other went. */
function restoreIfChanged(ctx: AdminContext, marker: Marker): string | undefined {
  if (!databaseChanged(ctx, marker)) return undefined;
  const failedDir = join(ctx.paths.data, `failed-${stamp()}`);
  putDatabase(ctx, join(ctx.home, marker.snapshot!, 'vibench.sqlite'), failedDir);
  notReplaced(ctx, marker, 'database');
  return failedDir;
}

/**
 * data/vibench.sqlite becomes a copy of `snapshot` (0600); the old one with its -wal and -shm goes to `aside`, or away.
 * Copied first: when that fails (a full disk, a snapshot that is gone) the database is still where it was.
 */
function putDatabase(ctx: AdminContext, snapshot: string, aside?: string): void {
  const { paths } = ctx;
  const temp = join(paths.data, `.vibench.sqlite.restore-${process.pid}`);
  rmSync(temp, { force: true });
  copyFileSync(snapshot, temp);
  chmodSync(temp, 0o600);
  if (aside) mkdirSync(aside, { recursive: true, mode: 0o700 });
  for (const name of DATABASE_FILES.filter((name) => existsSync(join(paths.data, name))))
    if (aside) renameSync(join(paths.data, name), join(aside, name));
    else rmSync(join(paths.data, name));
  renameSync(temp, paths.database);
}

/** A failed upgrade or rollback: revert, then say what happened; the command fails either way. */
async function failed(
  ctx: AdminContext,
  marker: Marker,
  error: unknown,
  what: string,
  progress: Progress,
  staged?: string,
): Promise<never> {
  const reason = error instanceof Error ? error.message : String(error);
  const code = codeOf(error);
  ctx.io.err(`${what}失败（${marker.phase}）：${reason}\n正在退回 ${marker.from}……\n`);
  progress.step('reverting');
  let outcome: RevertOutcome;
  try {
    outcome = await revert(ctx, marker);
  } catch (revertError) {
    if (revertError instanceof Interrupted) throw revertError;
    const left = await leaveRunning(ctx, marker, revertError, () => progress.failed({ code, outcome: 'stuck' }));
    throw new Error(
      `${what}失败，退回 ${marker.from} 时也出错：${(revertError as Error).message}。${left}。修好后运行 ${CLI} upgrade --recover`,
    );
  }
  if (staged) dropStaged(staged);
  dropStaleReady(ctx.paths, marker.from, marker.to);
  progress.failed({ code, outcome: outcome.healthy ? 'reverted' : 'down' });
  report(ctx, marker, outcome);
  throw new Error(
    outcome.healthy
      ? `${what}没有成功（${reason}），已退回 ${marker.from}`
      : `${what}没有成功（${reason}）；已换回 ${marker.from} 的文件，但它也没有起来（${outcome.problem}），停在这里。看 ${CLI} status 和 ${logOf(ctx, 'server')}`,
  );
}

function report(ctx: AdminContext, marker: Marker, outcome: RevertOutcome): void {
  const { io } = ctx;
  if (outcome.healthy) io.err(`已回到 ${marker.from}，服务正常。\n`);
  io.err(`日志：${logOf(ctx, 'server')}、${logOf(ctx, 'dispatcher')}\n`);
  if (outcome.failedDatabase)
    io.err(`库已从快照 ${join(ctx.home, marker.snapshot!)} 恢复；改动过的库留在 ${outcome.failedDatabase}\n`);
  if (outcome.failedStores.length)
    io.err(`会话数据已换回${marker.kind === 'upgrade' ? '升级' : '回滚'}前的；改动过的留在 ${outcome.failedStores.join('、')}\n`);
}

/** Old versions and upgrade snapshots beyond service.keep_versions and keep_snapshots; what went. */
function prune(ctx: AdminContext, state: HostState): string[] {
  const s = settings(readConfig(ctx.paths.config).config);
  const keep = latestUpgradeSnapshot(state);
  const stores = state.history.at(-1)?.deviceStores?.map(({ copy }) => copy) ?? [];
  return [
    ...pruneStoreCopies(ctx, stores),
    ...pruneVersions(ctx.paths.versions, s.service.keepVersions, [
      state.current,
      ...(state.previous ? [state.previous] : []),
    ]),
    ...pruneDevices(ctx.paths.deviceBinaries, ctx.paths.versions),
    ...pruneSnapshots(ctx.paths.backups, s.service.keepSnapshots, keep ? [keep] : []).map((name) => `backups/${name}`),
  ];
}

/** The snapshot rollback needs: the one taken when the current version was installed. */
function latestUpgradeSnapshot(state: HostState): string | undefined {
  const entry = [...state.history]
    .reverse()
    .find((item) => item.kind === 'upgrade' && item.to === state.current && !item.recovered);
  return entry?.snapshot ? relative('backups', entry.snapshot) : undefined;
}

/**
 * Removes the versions beyond the newest `keep` (by when they were installed: their release.json), never the
 * ones in `protect` (current, previous). Folders starting with a dot (install.sh's and upgrade's temporary ones)
 * are left alone. Returns `versions/<version>` for each removed.
 */
export function pruneVersions(versions: string, keep: number, protect: string[]): string[] {
  if (!existsSync(versions)) return [];
  const installed = readdirSync(versions)
    .filter((name) => !name.startsWith('.') && existsSync(join(versions, name, 'release.json')))
    .map((name) => ({ name, at: statSync(join(versions, name, 'release.json')).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  const removed: string[] = [];
  for (const [index, { name }] of installed.entries()) {
    if (index < keep || protect.includes(name)) continue;
    rmSync(join(versions, name), { recursive: true, force: true });
    removed.push(`versions/${name}`);
  }
  return removed;
}

/**
 * Removes upgrade snapshots beyond the newest `keep`: only folders this command made (`<UTC>-<version>` with a
 * backup.json), never `protect` (the one rollback needs), links (archived elsewhere), identity-*, pre-*,
 * before-rollback-* or anything else. Returns the names removed.
 */
export function pruneSnapshots(backups: string, keep: number, protect: string[]): string[] {
  if (!existsSync(backups)) return [];
  const ours = readdirSync(backups)
    .filter((name) => {
      const match = UPGRADE_SNAPSHOT.exec(name);
      if (!match || !isVersion(match[1]!)) return false;
      const path = join(backups, name);
      return lstatSync(path).isDirectory() && existsSync(join(path, 'backup.json'));
    })
    .sort()
    .reverse();
  const removed: string[] = [];
  for (const [index, name] of ours.entries()) {
    if (index < keep || protect.includes(name)) continue;
    rmSync(join(backups, name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

/** UTC to the millisecond, for folder names: 20261113T221530.123Z. */
export function stamp(date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, '');
}
