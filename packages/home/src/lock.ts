// run/vibench.lock, the installation's management lock: a file with the pid of the one management command that changes it.
// The command line takes it (apps/cli/src/admin/state.ts withLock); the Server only looks whether anyone has it.
import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

/** Looks only: the file is neither made nor taken. */
export function managementLockHeld(lock: string): boolean {
  let fd: number;
  try {
    fd = openSync(lock, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    // Anything else wrong with it: someone may be there.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  try {
    return lockHolder(readFileSync(fd, 'utf8'), fstatSync(fd).mtimeMs) !== undefined;
  } finally {
    closeSync(fd);
  }
}

/** ps gives whole seconds, and clocks are adjusted: later than this it is another process. */
const START_MARGIN_MS = 2000;

/**
 * The process that wrote its pid into the lock file at `writtenAt`, while it runs. After a power cut the pid may be
 * another process by now: one that was started after the file was written did not write it. When its start cannot be
 * told it counts as the holder.
 */
export function lockHolder(text: string, writtenAt: number): number | undefined {
  const pid = Number(text.trim());
  if (!Number.isSafeInteger(pid) || pid <= 0 || !alive(pid)) return undefined;
  const started = pid === process.pid ? Date.now() - process.uptime() * 1000 : startOf(pid);
  return started !== undefined && started > writtenAt + START_MARGIN_MS ? undefined : pid;
}

function startOf(pid: number): number | undefined {
  // In UTC and the C locale: a local time is ambiguous around a change of the clocks.
  const ps = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
    env: { LC_ALL: 'C', TZ: 'UTC' },
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
  });
  const at = Date.parse(`${ps.stdout?.trim()} UTC`);
  return Number.isNaN(at) ? undefined : at;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
