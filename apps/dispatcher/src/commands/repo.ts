import { realpathSync, statSync } from 'node:fs';
import type { CommandPayload, ResultPayload } from '@vibench/protocol';
import { CommandError } from '../errors.ts';
import { gitQuery, outsideRepository, statusEntries } from '../git.ts';

export async function repoValidate({ path }: CommandPayload<'repo.validate'>): Promise<ResultPayload<'repo.validate'>> {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    throw new CommandError('path_not_found', `directory does not exist: ${path}`);
  }
  const dir = realpathSync(path);
  const toplevel = await gitQuery(path, ['rev-parse', '--show-toplevel']);
  if (toplevel.exitCode !== 0) {
    if (outsideRepository(toplevel)) return { dir, gitRoot: null, currentBranch: null };
    throw new CommandError('git_failed', 'cannot locate repository', toplevel.stderr);
  }

  const branch = await gitQuery(path, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return {
    dir,
    gitRoot: realpathSync(toplevel.stdout.replace(/\n$/, '')),
    currentBranch: branch.exitCode === 0 ? branch.stdout.trim() : null,
  };
}

export async function gitRootOf(path: string) {
  const result = await repoValidate({ path });
  if (!result.gitRoot) throw new CommandError('not_a_git_repo', `not a git repository: ${path}`);
  return { path: result.gitRoot, currentBranch: result.currentBranch };
}

export async function repoStatus({
  path,
  branch,
}: CommandPayload<'repo.status'>): Promise<ResultPayload<'repo.status'>> {
  const validated = await gitRootOf(path);
  const head = await gitQuery(path, ['rev-parse', '--verify', 'HEAD']);
  const dirty = (await statusEntries(path)).length;
  let branchHead: ResultPayload<'repo.status'>['branchHead'] = null;
  if (branch) {
    const valid = await gitQuery(path, ['check-ref-format', `refs/heads/${branch}`]);
    if (valid.exitCode) throw new CommandError('git_failed', 'invalid branch name');
    const log = await gitQuery(path, ['log', '-1', '--format=%H%x00%cI', `refs/heads/${branch}`, '--']);
    if (!log.exitCode) {
      const [commit, date] = log.stdout.trim().split('\0');
      branchHead = { commit: commit!, committedAt: new Date(date!).toISOString() };
    }
  }
  return { currentBranch: validated.currentBranch, head: head.exitCode ? null : head.stdout.trim(), dirty, branchHead };
}

async function gitFacts(path: string, args: string[]): Promise<string> {
  const result = await gitQuery(path, args);
  if (result.exitCode) throw new CommandError('git_failed', 'cannot read git changes', result.stderr);
  return result.stdout;
}

async function history(path: string, args: string[]) {
  const result = await gitQuery(path, ['log', '--no-show-signature', '--no-notes', ...args]);
  if (result.exitCode) throw new CommandError('git_failed', 'cannot read commit history', result.stderr);
  return result.stdout;
}

type LocalCommit = ResultPayload<'repo.commits'>['commits'][number];

async function commitDetails(path: string, hashes: string[], email: string) {
  const log = await history(path, [
    '--no-walk=unsorted',
    '--no-renames',
    '--diff-merges=first-parent',
    '--name-only',
    '-z',
    '--format=%x00%H%x00%at%x00%ae%x00%s',
    ...hashes,
  ]);
  // The extra NUL starts a commit. A path cannot be empty, but a title can.
  const fields = log.split('\0');
  const commits: LocalCommit[] = [];
  for (let i = 0; i < fields.length - 1; ) {
    if (fields[i++] !== '') throw new CommandError('git_failed', 'invalid git log record');
    const commit = fields[i++]!;
    const authoredAt = new Date(Number(fields[i++]) * 1000).toISOString();
    const own = fields[i++] === email && email !== '';
    const title = fields[i++]!;
    let code = false;
    while (fields[i]) if (!/\.(md|mdx|rst|adoc)$/.test(fields[i++]!)) code = true;
    commits.push({ commit, authoredAt, title, own, code });
  }
  return commits;
}

export async function repoCommits({
  path,
  since,
  until,
  max,
}: CommandPayload<'repo.commits'>): Promise<ResultPayload<'repo.commits'>> {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory())
    throw new CommandError('path_not_found', 'directory does not exist');
  const probe = await gitQuery(path, ['rev-parse', '--git-dir']);
  if (probe.exitCode) {
    if (outsideRepository(probe)) return { commits: [], more: 0 };
    throw new CommandError('git_failed', 'cannot inspect repository', probe.stderr);
  }
  const identity = await gitQuery(path, ['config', '--get', 'user.email']);
  if (identity.exitCode > 1) throw new CommandError('git_failed', 'cannot read git identity');
  // --since and --until filter committer time, which can differ arbitrarily from author time.
  const log = await history(path, ['--branches', '--format=%at %H']);
  const start = Date.parse(since),
    end = Date.parse(until);
  const hashes: string[] = [];
  let more = 0;
  for (const line of log.split('\n')) {
    if (!line) continue;
    const [seconds, hash] = line.split(' ');
    const at = Number(seconds) * 1000;
    if (at < start || at > end) continue;
    if (hashes.length < max) hashes.push(hash!);
    else more++;
  }
  const commits: LocalCommit[] = [];
  for (let i = 0; i < hashes.length; i += 256)
    commits.push(...(await commitDetails(path, hashes.slice(i, i + 256), identity.stdout.trim())));
  return { commits, more };
}

export async function repoChanges({
  path,
  since,
  until,
  maxCommits,
  maxFiles,
}: CommandPayload<'repo.changes'>): Promise<ResultPayload<'repo.changes'>> {
  const repo = (await gitRootOf(path)).path;
  const head = await gitQuery(repo, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const commits: ResultPayload<'repo.changes'>['commits'] = [];
  let moreCommits = 0;
  if (head.exitCode === 0) {
    const range = [`--since=${since}`, `--until=${until}`, head.stdout.trim(), '--'];
    // Pin HEAD for the count too: the user can commit while we are inspecting it.
    const log = await gitFacts(repo, [
      'log',
      '-z',
      '--no-show-signature',
      '--format=%H%x00%ct%x00%s',
      '-n',
      String(maxCommits + 1),
      ...range,
    ]);
    const fields = log.split('\0');
    const count = (fields.length - 1) / 3;
    if (count > maxCommits) moreCommits = Number(await gitFacts(repo, ['rev-list', '--count', ...range])) - maxCommits;
    for (let i = 0; i < Math.min(count, maxCommits); i++) {
      const commit = fields[i * 3]!;
      // NUL-delimited status/path pairs preserve whitespace. Represent a rename as deletion and addition.
      const diff = await gitFacts(repo, [
        'diff-tree',
        '--root',
        '--diff-merges=first-parent',
        '--no-commit-id',
        '--no-renames',
        '-r',
        '-z',
        '--name-status',
        commit,
        '--',
      ]);
      const pairs = diff.split('\0');
      const fileCount = (pairs.length - 1) / 2;
      const files = [];
      for (let f = 0; f < Math.min(fileCount, maxFiles); f++)
        files.push({ status: pairs[2 * f]!, path: pairs[2 * f + 1]! });
      commits.push({
        commit,
        committedAt: new Date(Number(fields[3 * i + 1]) * 1000).toISOString(),
        subject: fields[3 * i + 2]!,
        files,
        moreFiles: fileCount - files.length,
      });
    }
  } else if (head.exitCode !== 1) {
    throw new CommandError('git_failed', 'cannot resolve HEAD', head.stderr);
  }
  const entries = await statusEntries(repo, true);
  const uncommitted = entries
    .slice(0, maxFiles)
    .map((entry) => ({ status: entry.slice(0, 2).trim(), path: entry.slice(3) }));
  return { commits, moreCommits, uncommitted, moreUncommitted: entries.length - uncommitted.length };
}
