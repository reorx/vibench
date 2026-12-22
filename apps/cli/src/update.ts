// Replacing this binary with the one the server hands out (GET /cli/download/<platform>), so that the
// command line on every device is the host's version (spec T2): up, and down after a rollback or a change
// of channel. The version of a binary is the line in <binary>.version (T3, version.ts); the download
// carries the server's in X-Vibench-Cli-Version, written next to the new binary. Only the command line of
// the device the session runs on replaces itself (ownership, KI-94). The caller runs the command again
// with the new binary.
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { vibenchPaths } from '@vibench/home';
import { endpoint } from './client.ts';
import { isVersion, sidecarPath } from './version.ts';

/** How long a server version whose download did not hold up is left alone. */
const RETRY_AFTER_MS = 10 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * Set by the Dispatcher in every session it starts: the Vibench home it runs from, the one whose
 * bin/vibench the session notes name (apps/dispatcher/src/agents/environment.ts, same name).
 */
export const DEVICE_HOME_VARIABLE = 'VIBENCH_DEVICE_HOME';

/** Whether this binary should become the server's version: a version, and not this one. Up or down. */
export function differs(advertised: string, current: string): boolean {
  return isVersion(advertised) && advertised !== current;
}

/**
 * The directory entry at `path`, with the links of its directory followed. Not the file's own: the replacement
 * renames over this entry, and macOS's realpath(3) of a file with several hard links may name any of them.
 */
function entry(path: string): string {
  return join(realpathSync.native(dirname(path)), basename(path));
}

/**
 * Whether `executable` is the command line of the device this session runs on, that is
 * `<VIBENCH_DEVICE_HOME>/bin/vibench`, comparing the entries with their directories' links followed.
 * - 'own': it may replace itself.
 * - 'foreign': it is another Vibench home's (an Agent wrote out ~/.vibench/bin/vibench in a dev or stack
 *   session, KI-94), or in no home's bin/. It must not: that binary belongs to another server.
 * - 'unknown': the session has no VIBENCH_DEVICE_HOME, its Dispatcher predates it. Not replaced either:
 *   nothing tells which home this binary belongs to.
 */
export function ownership(executable: string, env: Readonly<Record<string, string | undefined>>): 'own' | 'foreign' | 'unknown' {
  const home = env[DEVICE_HOME_VARIABLE];
  if (!home) return 'unknown';
  if (!isAbsolute(home)) return 'foreign';
  const cli = vibenchPaths(home).cli;
  if (!existsSync(cli) || !existsSync(executable)) return 'foreign';
  return entry(executable) === entry(cli) ? 'own' : 'foreign';
}

export interface UpdateContext {
  /** The version of the running binary. */
  current: string;
  /** The running binary, replaced in place. */
  executable: string;
  serverUrl: string;
  now?: number;
  /** The version a binary says it is; runs `<binary> --version` unless a test gives another. */
  versionOf?: (binary: string) => string | null;
}

interface Attempt {
  advertised: string;
  attemptedAt: number;
}

function reportedVersion(binary: string): string | null {
  const result = Bun.spawnSync([binary, '--version'], { env: {}, stdout: 'pipe', stderr: 'ignore', timeout: 10_000 });
  return result.exitCode === 0 ? result.stdout.toString().trim() : null;
}

const PLATFORM = process.arch === 'x64' ? 'darwin-x64' : 'darwin-arm64';

/** The binary, and the version the server says it is (absent from servers before 0.16.0 or not a version: null). */
async function download(serverUrl: string): Promise<{ bytes: Uint8Array; version: string | null }> {
  const response = await fetch(endpoint(serverUrl, `/cli/download/${PLATFORM}`), {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const expected = response.headers.get('X-Vibench-Sha256');
  const arrived = createHash('sha256').update(bytes).digest('hex');
  // What arrived goes into the message, so that a mismatch tells a cut download from other content (KI-125).
  if (!bytes.length || !expected || arrived !== expected)
    throw new Error(
      `下载的文件与 Server 给的 sha256 不符：收到 ${bytes.length} 字节，算出 ${arrived}，Server 给的是 ${expected ?? '（没有给）'}`,
    );
  const version = response.headers.get('X-Vibench-Cli-Version');
  return { bytes, version: version !== null && isVersion(version) ? version : null };
}

/**
 * Downloads the server's binary and puts it in place of `executable`, with `<executable>.version`.
 * 'backoff': this server version was tried less than RETRY_AFTER_MS ago and is skipped. Rejects without
 * touching `executable` or its version when the download or the checksum fails, or when the new binary,
 * with the download's version next to it, does not say `advertised` (the server's two answers disagree,
 * or a binary from before 0.16.0 that reads no version file and was built as another one).
 *
 * The binary goes first and its version second: a crash in between leaves the old version next to the new
 * binary, which the next run downloads again; never a version newer than the binary. Each try is recorded
 * next to the executable before the download and kept unless it was installed, so that a server whose
 * answers do not hold up is not downloaded from again for RETRY_AFTER_MS, by this run or the next ones.
 */
export async function installUpdate(advertised: string, context: UpdateContext): Promise<'installed' | 'backoff'> {
  const now = context.now ?? Date.now();
  const marker = join(dirname(context.executable), '.vibench-update.json');
  const last = existsSync(marker) ? (JSON.parse(readFileSync(marker, 'utf8')) as Attempt) : null;
  if (last?.advertised === advertised && now - last.attemptedAt < RETRY_AFTER_MS) return 'backoff';
  // Written whole and renamed into place: a half-written record would fail every later run.
  const record = `${marker}.${randomUUID()}`;
  writeFileSync(record, JSON.stringify({ advertised, attemptedAt: now } satisfies Attempt));
  renameSync(record, marker);

  const temporary = `${context.executable}.update-${randomUUID()}`;
  const label = sidecarPath(temporary);
  try {
    const { bytes, version: served } = await download(context.serverUrl);
    writeFileSync(temporary, bytes, { mode: 0o755, flag: 'wx' });
    chmodSync(temporary, 0o755);
    if (served !== null) writeFileSync(label, `${served}\n`, { flag: 'wx' });
    const version = (context.versionOf ?? reportedVersion)(temporary);
    if (version === null) throw new Error('下载的 CLI 运行不了');
    if (version !== advertised)
      throw new Error(
        `Server 给的 CLI 是 ${version}，不是它声称的 ${advertised}；${RETRY_AFTER_MS / 60_000} 分钟内不再下载`,
      );
    writeFileSync(label, `${version}\n`);
    renameSync(temporary, context.executable);
    renameSync(label, sidecarPath(context.executable));
    rmSync(marker, { force: true });
    return 'installed';
  } finally {
    rmSync(temporary, { force: true });
    rmSync(label, { force: true });
  }
}
