import type { Subprocess } from 'bun';
import { agentEnvironment } from './agents/environment.ts';
import { CommandError } from './errors.ts';

export interface GitOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * How long a read-only query gets (T4, ri-tcc-back). One that has not answered by then is stuck: behind a
 * macOS privacy prompt, a hung fsmonitor hook, a volume that went away. The server waits 30 s for a
 * command's result, so ending the query at 20 s still gets a named failure to it, and no git is left behind.
 */
export const GIT_QUERY_TIMEOUT_MS = 20_000;

function spawnGit(cwd: string, args: string[], extra: Record<string, string> = {}) {
  // outsideRepository reads Git's diagnostic.
  const env = agentEnvironment({ ...extra, LC_ALL: 'C' });
  return Bun.spawn(['git', ...args], { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
}

async function output(proc: Subprocess<'ignore', 'pipe', 'pipe'>): Promise<GitOutput> {
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

/**
 * The failure is that there is no repository here, which only git's words tell. The second are those of git 2.56.1 in a
 * worktree whose repository was moved or deleted; 2.54 has the first there too.
 */
export const outsideRepository = ({ stderr }: GitOutput): boolean =>
  /not a git repository|gitfile does not point to a valid repository/.test(stderr);

/**
 * Runs git in `cwd`. Never throws on a non-zero exit; the caller decides what that means.
 * With agentEnvironment: git runs the repository's hooks and core.fsmonitor, which the Agent can write.
 * No time limit: for commands that change the repository (worktree add/remove/prune, branch -D), which,
 * killed half-way, would leave a half-made worktree or a stale lock. They run after queries in the same
 * repository have answered.
 */
export async function git(cwd: string, args: string[]): Promise<GitOutput> {
  return output(spawnGit(cwd, args));
}

/**
 * git for a query that changes nothing, under a time limit: a query that does not answer in time is
 * killed and fails git_failed, without waiting for the pipes a child of it may still hold. Takes no
 * optional locks (GIT_OPTIONAL_LOCKS=0: git status does not write the index), so a killed query leaves
 * no index.lock behind and a query never contends with the Agent's own git.
 */
export async function gitQuery(cwd: string, args: string[], timeoutMs = GIT_QUERY_TIMEOUT_MS): Promise<GitOutput> {
  const proc = spawnGit(cwd, args, { GIT_OPTIONAL_LOCKS: '0' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(
        new CommandError(
          'git_failed',
          `git ${args.find((arg) => !arg.startsWith('-') && !arg.includes('=')) ?? args[0]} did not answer within ${timeoutMs / 1000} s in ${cwd}`,
        ),
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([output(proc), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Entries of `git status --porcelain` in `cwd`, e.g. ` M src/a.ts`. A rename is one entry; ignored files are not listed. */
export async function statusEntries(cwd: string, listUntrackedFiles = false): Promise<string[]> {
  const status = await gitQuery(cwd, [
    'status',
    '--porcelain=v1',
    '-z',
    ...(listUntrackedFiles ? ['--untracked-files=all'] : []),
  ]);
  if (status.exitCode) throw new CommandError('git_failed', 'cannot read repository status', status.stderr);
  const records = status.stdout.split('\0').filter(Boolean);
  const entries: string[] = [];
  for (let i = 0; i < records.length; i++) {
    entries.push(records[i]!);
    // A rename or copy is followed by a record holding the original path.
    if (/^[RC]|^.[RC]/.test(records[i]!)) i++;
  }
  return entries;
}
