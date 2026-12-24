// One release at a time on this Mac: deploy_all.sh, `pnpm release public` and `withdraw` hold tmp/deploy-all/lock/ while
// they run. It says who has it. Whoever comes second stops at once; a lock whose process is gone is taken over.
//   node deploy/release/lock.ts acquire PID COMMIT WHAT   for a shell script: prints the token, or says who has it
//   node deploy/release/lock.ts release TOKEN
//   node deploy/release/lock.ts check                     says who has it, and changes nothing
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Owner {
  /** The command, for a person. */
  what: string;
  commit: string;
  pid: number;
  /** When the process started, as ps says it: another process can get the same number later. */
  started: string;
  since: string;
  token: string;
}

/** In a program started by the owner: the owner's token. */
export const LOCK_TOKEN = 'VIBENCH_RELEASE_LOCK';

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** Runs `action`; undefined when it fails with one of `codes`. */
function unless<T>(codes: string[], action: () => T): T | undefined {
  try {
    return action();
  } catch (error) {
    if (!codes.includes(code(error) ?? '')) throw error;
    return undefined;
  }
}

/** When the process started, or undefined when there is none. */
export function startOf(pid: number): string | undefined {
  try {
    const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC' };
    return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env }).trim() || undefined;
  } catch {
    return undefined;
  }
}

export class Busy extends Error {}

export function releaseLock(folder = 'tmp/deploy-all') {
  const lock = join(folder, 'lock');
  /** Where the lock of a dead owner goes. The name is the owner's, so only the first to find it dead can move it. */
  const dead = (token: string) => join(folder, 'lock-dead-' + token);

  const owner = (): Owner | undefined => {
    const text = unless(['ENOENT'], () => readFileSync(join(lock, 'owner.json'), 'utf8'));
    return text === undefined ? undefined : (JSON.parse(text) as Owner);
  };

  /** Throws while the owner is there. */
  function refuse({ what, commit, pid, started, since }: Owner): void {
    if (startOf(pid) !== started) return;
    throw new Busy(
      `已经有一次发布在进行：${what}（提交 ${commit.slice(0, 9)}，进程 ${pid}，${since} 开始）。等它结束再重跑`,
    );
  }

  function check(): void {
    const now = owner();
    if (now) refuse(now);
  }

  /** Folders of dead owners, long after anybody could still be looking at one. */
  function sweep(): void {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      const at = name.startsWith('lock-') && unless(['ENOENT'], () => statSync(path).mtimeMs);
      if (at && Date.now() - at > 24 * 3600_000) rmSync(path, { recursive: true, force: true });
    }
  }

  function acquire(what: string, commit: string, pid = process.pid): string {
    const started = startOf(pid);
    if (!started) throw Error('没有进程 ' + pid);
    mkdirSync(folder, { recursive: true });
    sweep();
    // Complete before it is there: nobody sees a lock without its owner.
    const mine = mkdtempSync(join(folder, 'lock-new-'));
    const token = crypto.randomUUID();
    const me: Owner = { what, commit, pid, started, since: new Date().toISOString(), token };
    writeFileSync(join(mine, 'owner.json'), JSON.stringify(me, null, 2) + '\n');
    try {
      for (;;) {
        const taken = unless(['ENOTEMPTY', 'EEXIST'], () => (renameSync(mine, lock), true));
        if (taken) return token;
        const now = owner();
        // Released since.
        if (!now) continue;
        refuse(now);
        const moved = unless(['ENOENT', 'ENOTEMPTY', 'EEXIST'], () => (renameSync(lock, dead(now.token)), true));
        if (moved) console.error(`上一次发布（${now.what}，进程 ${now.pid}）没有正常结束，锁由这一次接管`);
      }
    } finally {
      rmSync(mine, { recursive: true, force: true });
    }
  }

  function release(token: string): void {
    if (owner()?.token !== token) return;
    renameSync(lock, dead(token));
    rmSync(dead(token), { recursive: true, force: true });
  }

  /** Runs `action` with the lock, which a program started by the owner has already. */
  async function hold<T>(what: string, commit: string, action: () => Promise<T>): Promise<T> {
    const given = process.env[LOCK_TOKEN];
    if (given && owner()?.token === given) return action();
    const token = acquire(what, commit);
    try {
      return await action();
    } finally {
      release(token);
    }
  }

  return { acquire, release, check, hold, owner };
}

function main([command, ...args]: string[]): void {
  const { acquire, release, check } = releaseLock();
  if (command === 'acquire' && args.length === 3) console.log(acquire(args[2], args[1], Number(args[0])));
  else if (command === 'release' && args.length === 1) release(args[0]);
  else if (command === 'check' && !args.length) check();
  else throw Error('用法：lock.ts acquire PID COMMIT WHAT | release TOKEN | check');
}

if (import.meta.main)
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
