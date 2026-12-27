// What the web sees and does of an update of this installation (kb/plans/2026-12-23-in-app-update/updater.md). The work
// is the command line's: here it is started (`vibench __update`) and read (run/update.json, versions/.ready), never done.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  begunOnWeb,
  goneRun,
  macosRefusal,
  managementLockHeld,
  parseReadyPackage,
  parseUpdateFile,
  updatePaths,
  UPDATER_GONE_MS,
  updateRunOf,
} from '@vibench/home';
import type { UpdateRun, UpdateStatus } from '@vibench/http';
import type { Config } from '../config.ts';
import { AppError } from '../errors.ts';
import type { Logger } from '../logger.ts';
import { newer, type UpdateCheck, type UpdateChecks } from './update-check.ts';
import { output, runUpdater } from './updater-command.ts';

/** Every action answers with what is so after it. */
export interface Updates {
  view(): UpdateStatus;
  check(): Promise<UpdateStatus>;
  download(version: string): Promise<UpdateStatus>;
  restart(version: string): Promise<UpdateStatus>;
  cancel(): Promise<UpdateStatus>;
}

/** Without an installation: a checkout, `pnpm stack`. */
export function noUpdates(checked: () => UpdateCheck): Updates {
  const message = '这个 Vibench 不是安装版，不能更新。';
  const view = (): UpdateStatus => ({
    ...checked(),
    daily: false,
    blocked: { code: 'not_installed', message, command: null },
    ready: null,
    impact: { working: 0, waiting: 0, resumes: false },
    run: null,
  });
  const refuse = async (): Promise<never> => {
    throw new AppError(409, 'update_blocked', message);
  };
  return { view, check: refuse, download: refuse, restart: refuse, cancel: async () => view() };
}

type Install = NonNullable<Config['install']>;

/** The world around it; tests replace it. */
export interface UpdateIO {
  now(): number;
  /** Calls `fn` once, after `ms`; returns what calls it off. */
  schedule(fn: () => void, ms: number): () => void;
  run: typeof runUpdater;
  /** `sw_vers -productVersion`, null when it did not answer. */
  macos(): Promise<string | null>;
}

const realIO: UpdateIO = {
  now: Date.now,
  schedule(fn, ms) {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
  run: runUpdater,
  macos: () => output('/usr/bin/sw_vers', ['-productVersion'], { timeout: 5_000 }).catch(() => null),
};

export interface UpdatesOptions {
  install: Install;
  checks: UpdateChecks;
  impact(): UpdateStatus['impact'];
  /** Something other than `impact` is not as it was. */
  changed(): void;
  logger: Logger;
  io?: UpdateIO;
}

/** What is there now, read from the files. */
interface Seen {
  run: UpdateRun | null;
  /** The web began it, and nothing has been stopped yet: it can be cancelled, or replaced. */
  open: boolean;
  ready: UpdateStatus['ready'];
  blocked: UpdateStatus['blocked'];
  /** Someone is changing the installation, or was a moment ago. */
  active: boolean;
}

const ACTIVE_MS = 500;
/** A terminal may begin an update at any time. Reading a few small files is cheaper than a watch that misses a rename. */
const IDLE_MS = 2000;
/** While it downloads. */
const PUSH_MS = 1000;
/** The updater puts away what is left after it has said how the update ended. */
const LEAVING_MS = 5000;

const RECOVER = '~/.vibench/bin/vibench upgrade --recover';
const UPGRADE = '~/.vibench/bin/vibench upgrade';
const OWN_BUILD = '这是自己编译的版本，不能从网页更新。';

/** What `__update start` and `cancel` answer (apps/cli/src/admin/updater.ts). */
type Answer = { ok: true } | { ok: false; code: string; message: string };

export class InstalledUpdates implements Updates {
  private readonly options: UpdatesOptions;
  private readonly io: UpdateIO;
  private readonly files: ReturnType<typeof updatePaths> & { marker: string; lock: string };
  private callOff: (() => void) | undefined;
  private closed = false;
  /** One after the other: ten requests at once are one update, and a cancel comes before or after a restart. */
  private last: Promise<unknown> = Promise.resolve();
  /** The command line is at it for this Server, and has the lock. */
  private asking = false;
  private macosTooOld: string | undefined;
  /** Since when a run says that it is under way and nobody holds the lock. */
  private freeSince: number | undefined;
  private told = '';
  private received = 0;
  private toldAt = 0;

  constructor(options: UpdatesOptions) {
    this.options = options;
    this.io = options.io ?? realIO;
    const { root } = options.install;
    this.files = { ...updatePaths(root), marker: join(root, 'run', 'upgrade.json'), lock: join(root, 'run', 'vibench.lock') };
    options.checks.onChecked = () => this.tell();
  }

  /** Not before the Server has opened its doors. */
  start(): void {
    this.remember(this.look());
    void this.io.macos().then((answer) => {
      this.macosTooOld = macosRefusal(answer);
      if (!this.closed) this.tell();
    });
    this.watch();
  }

  close(): void {
    this.closed = true;
    this.callOff?.();
  }

  view(): UpdateStatus {
    const { checks, impact } = this.options;
    const { run, ready, blocked } = this.look();
    return { ...checks.read(), daily: checks.daily, blocked, ready, impact: impact(), run };
  }

  async check(): Promise<UpdateStatus> {
    const { checks } = this.options;
    if (!checks.published) throw refused(OWN_BUILD);
    await checks.checkNow();
    return this.view();
  }

  download(version: string): Promise<UpdateStatus> {
    return this.act(async () => {
      const { run, ready, blocked } = this.look();
      if (run?.state === 'running' && run.kind === 'download' && run.to === version) return;
      if (blocked) throw refused(blocked.message);
      if (run?.state === 'running') throw refused(`正在${run.kind === 'download' ? '下载' : '更新到'} ${run.to}，等它结束再试。`);
      if (ready?.version === version) return;
      await this.begin('download', version);
    });
  }

  restart(version: string): Promise<UpdateStatus> {
    return this.act(async () => {
      const before = this.look();
      if (before.run?.state === 'running' && before.run.kind === 'upgrade' && before.run.to === version) return;
      if (before.blocked) throw refused(before.blocked.message);
      const missing = () => new AppError(409, 'update_not_ready', `${version} 没有下载好，或者已经不能用了。`);
      if (before.ready?.version !== version) throw missing();
      if (before.run?.state === 'running') {
        await this.takeBack();
        // It may have been done just before, and is what waits now.
        if (this.look().ready?.version !== version) throw missing();
      }
      await this.begin('restart', version);
    });
  }

  cancel(): Promise<UpdateStatus> {
    return this.act(async () => {
      const { run, open } = this.look();
      if (run?.state !== 'running') return;
      if (!open) {
        const message = run.step === 'downloading' || run.step === 'checking' ? '这次更新不是在网页上开始的，不能在这里取消。' : '已经开始重启，不能取消了。';
        throw new AppError(409, 'update_not_cancellable', message);
      }
      await this.takeBack();
    });
  }

  private act(work: () => Promise<void>): Promise<UpdateStatus> {
    const done = this.last.then(async () => {
      try {
        await work();
      } finally {
        this.tell();
        this.watch();
      }
      return this.view();
    });
    this.last = done.catch(() => undefined);
    return done;
  }

  private async begin(action: 'download' | 'restart', version: string): Promise<void> {
    const answer = await this.ask(['start', action, '--expect', version]);
    if (answer.ok) return;
    if (answer.code === 'launchd_failed') throw this.notStarted(answer.message);
    if (answer.code === 'update_not_ready') throw new AppError(409, 'update_not_ready', answer.message);
    if (answer.code !== 'update_changed') throw refused(answer.message);
    // What the user reads next is the new one.
    await this.options.checks.checkNow();
    throw new AppError(409, 'update_changed', `可以更新的已经不是 ${version} 了。`);
  }

  /** A download that was done first stays: there is nothing to take back. */
  private async takeBack(): Promise<void> {
    const { run } = this.look();
    const answer = await this.ask(['cancel']);
    if (answer.ok || answer.code === 'not_running') return;
    if (answer.code === 'not_cancellable' && run?.kind === 'download') return;
    throw new AppError(409, 'update_not_cancellable', answer.message);
  }

  private async ask(args: string[]): Promise<Answer> {
    const { install, logger } = this.options;
    this.asking = true;
    try {
      const answer = JSON.parse(await this.io.run(install, args)) as Answer;
      logger.info('asked the updater', { args, answer });
      return answer;
    } catch (error) {
      logger.warn('the updater did not answer', { args, error: String(error) });
      throw this.notStarted('后台更新程序没有启动');
    } finally {
      this.asking = false;
    }
  }

  private notStarted(why: string): AppError {
    return new AppError(502, 'update_start_failed', `${why}。什么都没改，可以在这台 Mac 的终端运行 ${UPGRADE}。`);
  }

  /** Reads everything anew. */
  private look(): Seen {
    const { files, io } = this;
    const now = io.now();
    const file = parsed(files.progress, parseUpdateFile);
    const locked = managementLockHeld(files.lock);
    const running = file?.state === 'running';
    this.freeSince = running && !locked ? (this.freeSince ?? now) : undefined;
    const gone = this.freeSince !== undefined && now - this.freeSince > UPDATER_GONE_MS;
    const run = file ? updateRunOf(gone ? goneRun(file, this.freeSince!) : file) : null;
    const underway = run?.state === 'running';
    const before = run?.step === 'downloading' || run?.step === 'checking';
    const open = underway && before && begunOnWeb(file!);
    const leaving = !underway && now - (run?.finishedAt ?? -Infinity) < LEAVING_MS;
    const busy = underway ? !open : locked && !leaving && !this.asking;
    const ready = this.ready();
    return { run, open, ready, blocked: this.blocked(run, busy, locked, ready), active: underway || locked };
  }

  private ready(): UpdateStatus['ready'] {
    const { checks } = this.options;
    const info = parsed(this.files.readyInfo, parseReadyPackage);
    if (!info || info.from !== checks.read().current) return null;
    const offered = checks.offered();
    // Withdrawn: the updater finds out too, before it stops anything.
    if (offered && newer(info.version, offered.version)) return null;
    const { version, notes, skipped = [], affectsPhone, downloadedAt } = info;
    return { version, notes, skipped, affectsPhone, downloadedAt };
  }

  private blocked(run: UpdateRun | null, busy: boolean, locked: boolean, ready: UpdateStatus['ready']): UpdateStatus['blocked'] {
    const { checks } = this.options;
    const underway = run?.state === 'running';
    if (!underway && unfinished(this.files.marker, locked))
      return { code: 'unfinished', message: '上次的更新没有正常结束，要先处理它。', command: RECOVER };
    if (!checks.published)
      return { code: 'own_build', message: OWN_BUILD, command: null };
    if (this.macosTooOld) return { code: 'macos_too_old', message: `${this.macosTooOld}。`, command: null };
    if (busy) {
      const what = underway ? `正在更新到 ${run.to}` : '正在运行另一个 vibench 管理命令';
      return { code: 'busy', message: `${what}，等它结束再试。`, command: UPGRADE };
    }
    const { minUpgradeFrom, version = '' } = checks.offered() ?? {};
    const { current } = checks.read();
    // One that is there already can be restarted into, whatever the newest one needs.
    if (!ready && !underway && current && minUpgradeFrom && newer(minUpgradeFrom, current))
      return {
        code: 'needs_earlier_version',
        message: `${version} 不能从 ${current} 直接更新，要先更新到 ${minUpgradeFrom}。`,
        command: UPGRADE,
      };
    return null;
  }

  private watch(): void {
    this.callOff?.();
    if (this.closed) return;
    this.callOff = this.io.schedule(() => this.tick(), this.look().active ? ACTIVE_MS : IDLE_MS);
  }

  private tick(): void {
    try {
      this.tell();
    } catch (error) {
      this.options.logger.error('could not read how the update is going', { error: String(error) });
    }
    this.watch();
  }

  /** Has the web read again when something is not as it was told last; how much has been downloaded, once a second. */
  private tell(): void {
    const seen = this.look();
    const [told, received, at] = [this.told, this.received, this.toldAt];
    const now = this.io.now();
    const { is, got } = this.signature(seen);
    if (is === told && (got === received || now - at < PUSH_MS)) return;
    this.remember(seen);
    this.options.changed();
  }

  private remember(seen: Seen): void {
    const { is, got } = this.signature(seen);
    [this.told, this.received, this.toldAt] = [is, got, this.io.now()];
  }

  private signature({ run, ready, blocked }: Seen): { is: string; got: number } {
    const { received = 0, size = 0 } = run?.download ?? {};
    const is = JSON.stringify([this.options.checks.read(), ready, blocked, run && { ...run, download: size }]);
    return { is, got: received };
  }
}

const refused = (message: string) => new AppError(409, 'update_blocked', message);

/** What cannot be read, or is taken away meanwhile, counts as not there. */
function parsed<T>(file: string, parse: (content: string) => T | undefined): T | undefined {
  try {
    return parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** A change was cut short, and could not be undone, or nobody is undoing it. */
function unfinished(marker: string, locked: boolean): boolean {
  if (!existsSync(marker)) return false;
  const failed = parsed(marker, (content) => (JSON.parse(content) as { recovery?: { failedAt?: string } }).recovery?.failedAt);
  return failed !== undefined || !locked;
}
