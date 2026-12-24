// run/update.json (kb/plans/2026-12-23-in-app-update/index.md U4): what the web and other terminals see of the update
// under way, and of the last one. Whoever does the work writes it, holding the lock; what each failure is called for the
// user is here too, one text for the web and the terminal (pages.md「没成功」).
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateFailure, UpdateRun, VersionNotes } from '@vibench/http';
import {
  failureMessage,
  goneRun,
  managementLockHeld,
  parseUpdateFile,
  UPDATER_GONE_MS,
  updatePaths,
  type Failure,
  type StoredRun,
} from '@vibench/home';
import type { AdminPaths } from './home.ts';

/** What an update was asked to do; only the command line reads it. */
export interface UpdateRequest {
  /** A session's agent and a person at a terminal are not cancelled from the web. */
  by: 'web' | 'terminal' | 'session';
  /** Got and checked first: the newest public version, or the package at `path`. Without, it was already. */
  source?: { release: true } | { path: string };
  /** The version the user saw; another one is not taken. */
  expect?: string;
  /** Restart into it. `staged`: the folder under versions/ it was put in. */
  restart?: { staged?: string };
  force: boolean;
  /** Of the terminal it was asked in: its proxies and what it lets through (updater.ts PASSED_ON). Never from the web. */
  env: Record<string, string>;
}

export type UpdateFile = StoredRun & {
  request: UpdateRequest;
  /** The process doing it, once it has begun: the next one to find it there knows that the first one died. */
  pid?: number;
};

/** An update that did not go through. `message` is for the terminal and the log, the user's sentence comes from the code. */
export class UpdateError extends Error {
  readonly code: UpdateFailure;
  /** Bytes, when it is the disk. */
  readonly missing: number | undefined;

  constructor(code: UpdateFailure, message: string, missing?: number) {
    super(message);
    this.code = code;
    this.missing = missing;
  }
}

/** What stopped it, for the user: anything that does not say was in the way of stopping or switching. */
export function codeOf(error: unknown): UpdateFailure {
  return error instanceof UpdateError ? error.code : 'stop';
}

/** The user took it back while it could be. */
export class Cancelled extends Error {
  constructor() {
    super('已取消');
  }
}

/** Whatever goes wrong in `fn` is this kind of failure, unless it says which itself. */
export function failsAs<T>(code: UpdateFailure, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof UpdateError || error instanceof Cancelled) throw error;
    throw new UpdateError(code, (error as Error).message);
  }
}

export function readUpdate(paths: AdminPaths): UpdateFile | undefined {
  const { progress } = updatePaths(paths.root);
  return existsSync(progress) ? (parseUpdateFile(readFileSync(progress, 'utf8')) as UpdateFile | undefined) : undefined;
}

/** As it is told: one that nobody is doing any more has stopped (updater.md P5). */
export function readUpdateNow(paths: AdminPaths, now = Date.now()): UpdateFile | undefined {
  const file = readUpdate(paths);
  if (file?.state !== 'running' || managementLockHeld(paths.lock)) return file;
  const at = statSync(updatePaths(paths.root).progress).mtimeMs;
  return now - at > UPDATER_GONE_MS ? goneRun(file, at) : file;
}

function writeUpdate(paths: AdminPaths, file: UpdateFile): void {
  const { progress } = updatePaths(paths.root);
  mkdirSync(paths.run, { recursive: true, mode: 0o700 });
  const temp = `${progress}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
  writeFileSync(temp, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 });
  renameSync(temp, progress);
}

/** The log of the updater's run `id`; the oldest beyond ten go when a new one is begun. */
export function updateLog(paths: AdminPaths, id: string): string {
  return join(paths.logs, `upgrade-${id}.log`);
}

const THROTTLE_MS = 500;

/** The one writer of run/update.json for the update it is about. */
export class Progress {
  private file: UpdateFile;
  private readonly paths: AdminPaths;
  private readonly now: () => number;
  private written = 0;

  private constructor(paths: AdminPaths, file: UpdateFile, now: () => number) {
    this.paths = paths;
    this.file = file;
    this.now = now;
  }

  static begin(
    paths: AdminPaths,
    about: Pick<UpdateRun, 'kind' | 'from' | 'to' | 'step'> & {
      request: UpdateRequest;
      notes?: string | null;
      skipped?: VersionNotes[];
      logged?: boolean;
      pid?: number;
    },
    now: () => number = Date.now,
  ): Progress {
    const id = randomUUID();
    const { kind, from, to, step, request, notes = null, skipped = [], logged = false, pid } = about;
    const progress = new Progress(
      paths,
      {
        schema: 1,
        id,
        kind,
        from,
        to,
        notes,
        skipped,
        log: logged ? updateLog(paths, id) : null,
        state: 'running',
        step,
        download: null,
        startedAt: now(),
        finishedAt: null,
        restartLimitMs: 0,
        failure: null,
        request,
        ...(pid !== undefined && { pid }),
      },
      now,
    );
    forgetDecisions(paths);
    progress.write({});
    return progress;
  }

  /** Of the update that is there, to go on with it. */
  static of(paths: AdminPaths, file: UpdateFile, now: () => number = Date.now): Progress {
    return new Progress(paths, file, now);
  }

  get run(): Readonly<UpdateFile> {
    return this.file;
  }

  /** What becomes known on the way, or another step. */
  write(patch: Partial<Omit<UpdateFile, 'schema' | 'id'>>): void {
    this.file = { ...this.file, ...patch };
    this.written = this.now();
    writeUpdate(this.paths, this.file);
  }

  step(step: UpdateRun['step']): void {
    if (this.file.step !== step) this.write({ step, download: null });
  }

  /** Often called: written twice a second at most. */
  downloaded(received: number, size: number): void {
    const download = { received, size };
    if (this.now() - this.written >= THROTTLE_MS) this.write({ download });
    else this.file = { ...this.file, download };
  }

  succeeded(): void {
    this.write({ state: 'succeeded', finishedAt: this.now(), download: null });
  }

  cancelled(): void {
    this.write({ state: 'cancelled', finishedAt: this.now(), download: null });
  }

  /** Nothing was stopped or changed: cancelled, or what went wrong. */
  gaveUp(error: unknown): void {
    if (error instanceof Cancelled) return this.cancelled();
    const missing = error instanceof UpdateError ? error.missing : undefined;
    this.failed({ code: codeOf(error), outcome: 'unchanged', missing });
  }

  /** Back to the old version, by another process than the one that began, or once more. */
  goingBack(restartLimitMs: number): void {
    const again = { state: 'running', step: 'reverting', finishedAt: null, failure: null } as const;
    this.write({ ...again, restartLimitMs, pid: process.pid });
  }

  failed(failure: Failure): void {
    const { code, outcome } = failure;
    const message = failureMessage(this.file, failure);
    this.write({ state: 'failed', finishedAt: this.now(), download: null, failure: { code, message, outcome } });
  }
}

const DECISION = /^update-.+\.decided(\.\d+)?$/;

function forgetDecisions(paths: AdminPaths): void {
  for (const name of existsSync(paths.run) ? readdirSync(paths.run) : [])
    if (DECISION.test(name)) rmSync(join(paths.run, name), { force: true });
}

/**
 * Up to a point an update can be cancelled, after it not, and the two may come at the same moment, from two processes:
 * the first to ask has it. Returns what it is now. link(2) puts the file there with its content or not at all.
 */
export function decide(paths: AdminPaths, id: string, what: 'go on' | 'cancel'): 'go on' | 'cancel' {
  const file = join(paths.run, `update-${id}.decided`);
  const mine = `${file}.${process.pid}`;
  writeFileSync(mine, what, { mode: 0o600 });
  try {
    linkSync(mine, file);
    return what;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return readFileSync(file, 'utf8') as 'go on' | 'cancel';
  } finally {
    rmSync(mine, { force: true });
  }
}
