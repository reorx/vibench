// The updater (kb/plans/2026-12-23-in-app-update/updater.md): a job of launchd's of its own, so that an update goes on when
// the Server that was asked for it is stopped and when the terminal is closed. start() writes down what is to be done
// (run/update.json) and has launchd run `versions/<old>/bin/vibench __update run`, which does it and ends: downloading and
// restarting are two runs, and nothing waits in between. Killed, launchd starts it again, and it puts things in order
// instead of going on: the same cause would interrupt the sessions over and over (P4).
import { CLI } from '../display-command.ts';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { macosRefusal, UPDATER_GONE_MS, updatePaths } from '@vibench/home';
import type { VersionNotes } from '@vibench/http';
import { Interrupted, type AdminContext } from './context.ts';
import { fetchRelease, PROXY_VARIABLES } from './download.ts';
import type { AdminPaths } from './home.ts';
import { UPDATER_LABEL, updaterPlistContent } from './launchd.ts';
import { earlierVersionFirst, obtain } from './obtain.ts';
import { notesSince, TEST_PACKAGE_VARIABLE } from './package.ts';
import { decide, Progress, readUpdate, UpdateError, updateLog, type UpdateFile, type UpdateRequest } from './progress.ts';
import { foreignLabel, foreignTo, requireOwnJobs } from './services.ts';
import { SIGNER_CHANGE_VARIABLE } from './signature.ts';
import { dropAbandoned, dropStaged, dropStaleReady, readyVersion, stagedIn, type Staged } from './staged.ts';
import { interruptedNotice, LockBusy, lockHeld, readMarker, readState, versionDir, withLock } from './state.ts';
import { commit, cutShortBy, PATIENT, recoverLocked, startAndCheck } from './upgrade.ts';

/** What the Server gets as one line of JSON from `__update start`. */
export type Started = { ok: true; id: string } | { ok: false; code: StartRefusal; message: string };
export type StartRefusal =
  | 'busy'
  | 'update_changed'
  | 'update_not_ready'
  | 'needs_earlier_version'
  | 'macos_too_old'
  | 'launchd_failed';

/** … and from `__update cancel`. */
export type CancelAnswer = { ok: true } | { ok: false; code: 'not_running' | 'not_cancellable' | 'failed'; message: string };

export interface About {
  from: string;
  to: string;
  notes: string | null;
  skipped?: VersionNotes[];
}

class Refused extends Error {
  readonly code: StartRefusal;

  constructor(code: StartRefusal, message: string) {
    super(message);
    this.code = code;
  }
}

/** Of the terminal an update was asked in: its proxies, and what it lets through. */
const PASSED_ON = [...PROXY_VARIABLES, 'NO_PROXY', 'no_proxy', TEST_PACKAGE_VARIABLE, SIGNER_CHANGE_VARIABLE];

export function passedOn(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(PASSED_ON.flatMap((name) => (env[name] ? [[name, env[name]]] : [])));
}

/** What the web may ask for: a version, and nothing else about it (P8). */
export function webRequest(action: 'download' | 'restart', expect: string): UpdateRequest {
  const what = action === 'download' ? { source: { release: true } as const } : { restart: {} };
  return { by: 'web', expect, force: false, env: {}, ...what };
}

/** Has launchd do `request`. `about`: whoever asked knows already what it is. Nothing has changed when it is refused. */
export async function start(ctx: AdminContext, request: UpdateRequest, about?: About): Promise<Started> {
  try {
    const old = macosRefusal(ctx.system.output(['/usr/bin/sw_vers', '-productVersion']));
    if (old) throw new Refused('macos_too_old', old);
    const id = await withLock(ctx.paths, async () => {
      const pending = readMarker(ctx.paths);
      if (pending) throw new Refused('busy', interruptedNotice(pending, false));
      if (justBegun(ctx.paths)) throw new Refused('busy', '另一次更新刚刚开始，等它结束再试');
      requireOwnJobs(ctx);
      return register(ctx, request, about ?? (await whatFor(ctx, request)));
    });
    return { ok: true, id };
  } catch (error) {
    const code = error instanceof Refused ? error.code : error instanceof LockBusy ? 'busy' : 'launchd_failed';
    return { ok: false, code, message: (error as Error).message };
  }
}

/** launchd has been told and it does not have the lock yet, or it was killed and is started again. */
function justBegun(paths: AdminPaths): boolean {
  if (readUpdate(paths)?.state !== 'running') return false;
  return Date.now() - statSync(updatePaths(paths.root).progress).mtimeMs < UPDATER_GONE_MS;
}

async function whatFor(ctx: AdminContext, { source, expect }: UpdateRequest): Promise<About> {
  const from = readState(ctx.paths).current;
  if (!expect) throw new Error('没有说更新到哪个版本');
  if (!source) {
    const ready = readyVersion(ctx.paths, from)?.info;
    if (ready?.version !== expect) throw new Refused('update_not_ready', `${expect} 没有下载好，或者已经不能用了`);
    return { from, to: expect, notes: ready.notes, skipped: ready.skipped };
  }
  // Out of reach: the job tries for longer.
  const found = await fetchRelease(ctx).catch(() => undefined);
  if (!found) return { from, to: expect, notes: null };
  const { version } = found.manifest;
  if (version !== expect || version === from) throw new Refused('update_changed', `可以更新的已经不是 ${expect} 了`);
  const first = earlierVersionFirst(found, from);
  if (first) throw new Refused('needs_earlier_version', first);
  return { from, to: expect, ...notesSince(found.manifest, from) };
}

async function register(ctx: AdminContext, request: UpdateRequest, about: About): Promise<string> {
  const { paths } = ctx;
  const kind = request.restart ? 'upgrade' : 'download';
  const step = request.source && 'release' in request.source ? 'downloading' : 'checking';
  const progress = Progress.begin(paths, { kind, ...about, step, request, logged: true });
  const { id } = progress.run;
  try {
    // P2: bin/ is replaced on the way, and what is started again after a crash has to be the same program.
    await load(ctx, join(versionDir(paths, about.from), 'bin', 'vibench'), kind === 'download' ? 'download' : 'restart', id);
  } catch (error) {
    rmSync(updatePaths(paths.root).progress, { force: true });
    throw new Refused('launchd_failed', `后台更新程序没有启动：${(error as Error).message}`);
  }
  return id;
}

const KEPT_LOGS = 10;

/** Registers the job anew, with a log of its own. */
async function load(ctx: AdminContext, program: string, action: string, id: string): Promise<void> {
  const { paths, launchctl, env, osHome, home } = ctx;
  const plist = join(paths.run, 'updater.plist');
  const job = launchctl.print(UPDATER_LABEL);
  const foreign = foreignTo(job, plist, home);
  if (foreign) throw new Error(foreignLabel(UPDATER_LABEL, foreign, '再试一次'));
  if (job && !(await launchctl.stop(UPDATER_LABEL)).gone) throw new Error('上次的更新程序停不下来');
  const log = updateLog(paths, id);
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  keepNewestLogs(paths, KEPT_LOGS - 1);
  // Before launchd makes it, readable to everyone.
  closeSync(openSync(log, 'a', 0o600));
  const content = updaterPlistContent({
    program: [...ctx.runtime.binary(program), '__update', 'run', action, id],
    home,
    log,
    env: {
      HOME: osHome,
      PATH: env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin',
      VIBENCH_HOME: home,
      // A host in a temporary HOME: its services are not the real launchd's either.
      ...(env.VIBENCH_LAUNCHCTL && { VIBENCH_LAUNCHCTL: env.VIBENCH_LAUNCHCTL }),
    },
  });
  rmSync(plist, { force: true });
  writeFileSync(plist, content, { mode: 0o600, flag: 'wx' });
  launchctl.bootstrap(plist);
}

function keepNewestLogs({ logs }: AdminPaths, count: number): void {
  const ours = (existsSync(logs) ? readdirSync(logs) : [])
    .filter((name) => /^upgrade-.+\.log$/.test(name))
    .map((name) => ({ file: join(logs, name), at: statSync(join(logs, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  for (const { file } of ours.slice(count)) rmSync(file, { force: true });
}

/** For the lock, held by whoever started this for a moment more, or by a management command. */
const LOCK_WAIT_MS = 60_000;

/**
 * The job itself: does what run/update.json says as `id`, or puts in order what one that was killed left. Its last line
 * in the log is what `vibench upgrade` would exit with; it always ends by itself, never with an error, so that launchd
 * starts it again only when it was killed.
 */
export async function run(ctx: AdminContext, id: string): Promise<void> {
  const { paths, io } = ctx;
  try {
    await onceFree(ctx, () => work(ctx, id));
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    io.err(`${(error as Error).message}\n`);
    const left = readUpdate(paths);
    if (error instanceof LockBusy && left?.id === id && left.state === 'running') Progress.of(paths, left).gaveUp(error);
  }
  const told = readUpdate(paths);
  io.out(`DONE ${told?.id === id && told.state !== 'succeeded' ? 1 : 0}\n`);
}

async function onceFree<T>({ paths, pollMs = 100 }: AdminContext, fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      return await withLock(paths, fn);
    } catch (error) {
      if (!(error instanceof LockBusy) || Date.now() >= deadline) throw error;
      await Bun.sleep(pollMs);
    }
  }
}

async function work(ctx: AdminContext, id: string): Promise<void> {
  const { paths } = ctx;
  const marker = readMarker(paths);
  const told = readUpdate(paths);
  const mine = told?.id === id && told.state === 'running' ? told : undefined;
  const fresh = mine && mine.pid === undefined && !marker;
  dropAbandoned(paths, fresh ? mine.request.restart?.staged : undefined);
  if (marker) {
    if (marker.recovery?.failedAt) throw new Error(interruptedNotice(marker, false));
    return recoverLocked(ctx, marker);
  }
  if (!mine) return;
  if (!fresh) return settle(ctx, mine);
  Object.assign(ctx.env, passedOn(mine.request.env));
  const progress = Progress.of(paths, mine);
  progress.write({ pid: process.pid });
  const { source, restart } = mine.request;
  const staged = source ? await obtain(ctx, progress) : waiting(ctx, progress);
  if (!restart) return progress.succeeded();
  await commit(ctx, staged, progress);
}

/** The new version that was got before, by another run or in the terminal. */
function waiting(ctx: AdminContext, progress: Progress): Staged {
  const { paths } = ctx;
  const { request, from, to } = progress.run;
  const name = request.restart?.staged;
  const staged = name ? stagedIn(join(paths.versions, name)) : readyVersion(paths, from);
  if (staged?.info.version === to) return staged;
  const error = new UpdateError('damaged', `检查过的 ${to} 已经不在了`);
  progress.gaveUp(error);
  throw error;
}

/** The one before was killed with no marker there: nothing had been stopped yet, or the old version was being started. */
async function settle(ctx: AdminContext, mine: UpdateFile): Promise<void> {
  const { paths } = ctx;
  const { from, to, step, request, startedAt } = mine;
  const progress = Progress.of(paths, mine);
  if (request.restart?.staged) dropStaged(join(paths.versions, request.restart.staged));
  const code = cutShortBy(startedAt);
  if (step === 'reverting') {
    dropStaleReady(paths, from, to);
    const problem = await startAndCheck(ctx, PATIENT).then(
      () => undefined,
      (error: Error) => error.message,
    );
    progress.failed({ code, outcome: problem ? 'down' : 'reverted' });
    throw new Error(`更新程序中断过；已换回 ${from}${problem ? `，但它没有起来：${problem}` : '，服务正常'}`);
  }
  // Killed with everything done but saying so.
  if (!request.restart && readyVersion(paths, from)?.info.version === to) return progress.succeeded();
  progress.failed({ code, outcome: 'unchanged' });
  throw new Error('更新程序中断过，还没有停过服务，什么都没有改');
}

/** Takes back what the web began, while nothing has been stopped. A version that waits for the restart goes on waiting. */
export async function cancel(ctx: AdminContext): Promise<CancelAnswer> {
  const { paths, launchctl } = ctx;
  const no = (code: 'not_running' | 'not_cancellable' | 'failed', message: string) => ({ ok: false, code, message }) as const;
  const told = readUpdate(paths);
  if (told?.state !== 'running') return no('not_running', '没有正在进行的更新');
  if (told.request.by !== 'web') return no('not_cancellable', '这次更新不是在网页上开始的，不能在这里取消');
  if (decide(paths, told.id, 'cancel') === 'go on')
    return no('not_cancellable', told.request.restart ? '已经开始重启，不能取消了' : '已经下载好了，不用取消');
  try {
    if (!(await launchctl.stop(UPDATER_LABEL)).gone) return no('failed', '更新程序停不下来');
    return await onceFree(ctx, async () => {
      dropAbandoned(paths);
      const now = readUpdate(paths);
      if (now?.id === told.id && now.state === 'running') Progress.of(paths, now).cancelled();
      return { ok: true } as const;
    });
  } catch (error) {
    return no('failed', (error as Error).message);
  }
}

/** Prints what the job says until it is done, at a terminal that may go away. Throws when the update did not go through. */
export async function follow(ctx: AdminContext, id: string): Promise<void> {
  const { paths, io } = ctx;
  const log = updateLog(paths, id);
  const leave = () => {
    io.err(`\n更新在后台继续，\`${CLI} status\` 看进度\n`);
    process.exit(130);
  };
  process.on('SIGINT', leave);
  try {
    let shown = 0;
    let freeSince = Date.now();
    for (;;) {
      const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
      const lines = text.slice(shown, text.lastIndexOf('\n') + 1);
      const done = /^DONE (\d+)$/m.exec(lines);
      io.out(done ? lines.slice(0, done.index) : lines);
      shown += lines.length;
      if (done) break;
      if (lockHeld(paths)) freeSince = Date.now();
      if (Date.now() - freeSince > UPDATER_GONE_MS) throw new Error(`更新程序没有在运行，看 ${CLI} status 和 ${log}`);
      await Bun.sleep(ctx.pollMs ?? 200);
    }
  } finally {
    process.off('SIGINT', leave);
  }
  const { failure, state } = readUpdate(paths) ?? {};
  if (state !== 'succeeded') throw new Error(`没有更新成功。${failure?.message ?? `见 ${log}`}`);
}

/**
 * Has a change that was cut short undone by the job, for service-run (recovery.ts): with the program of the version it
 * goes back to, which stays. False when that version does not know how, from before there was an updater.
 */
export async function recoverInBackground(ctx: AdminContext): Promise<boolean> {
  const { paths, launchctl } = ctx;
  const marker = readMarker(paths);
  if (!marker) return true;
  const job = launchctl.print(UPDATER_LABEL);
  // It is at it, or launchd starts it again.
  if (job?.state === 'running' && !foreignTo(job, join(paths.run, 'updater.plist'), ctx.home)) return true;
  const program = join(versionDir(paths, marker.from), 'bin', 'vibench');
  const knows = Bun.spawnSync([...ctx.runtime.binary(program), '__update', 'probe'], {
    env: { HOME: ctx.osHome, PATH: '/usr/bin:/bin', VIBENCH_HOME: ctx.home },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    timeout: 20_000,
  });
  if (knows.exitCode !== 0) return false;
  await load(ctx, program, 'restart', readUpdate(paths)?.id ?? 'recover');
  return true;
}
