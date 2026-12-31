// One batch at a time, also across two services on the same data: the one running it keeps a file beside the database.
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';

/** A file left by a program that is gone: its process is, or the machine has started since. */
function stale(file: string): boolean {
  try {
    if (statSync(file).mtimeMs < Date.now() - uptime() * 1000) return true;
    process.kill(Number(readFileSync(file, 'utf8')), 0);
    return false;
  } catch {
    return true;
  }
}

/** Whether this process got it. */
export function takeLock(file: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (!stale(file)) return false;
      rmSync(file, { force: true });
    }
  }
  return false;
}

export function freeLock(file: string): void {
  rmSync(file, { force: true });
}
