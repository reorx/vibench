import { afterAll, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { repoCommits, repoValidate } from '../src/commands/repo.ts';

const root = mkdtempSync(join(tmpdir(), 'commits-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const path = join(root, 'repo');
const since = '2031-01-02T03:04:05.000Z';
const args = { path, since, until: since, max: 20 };
function git(...args: string[]) {
  const p = Bun.spawnSync(['git', ...args], {
    cwd: path,
    env: { ...process.env, GIT_AUTHOR_DATE: since, GIT_COMMITTER_DATE: '2030-01-01T00:00:00Z' },
  });
  if (p.exitCode) throw new Error(p.stderr.toString());
}
it('reads all local branches once by author time, including first-parent merges and empty commits', async () => {
  mkdirSync(path);
  git('init', '-b', 'main');
  git('config', 'user.email', 'me@example.test');
  git('config', 'user.name', 'Me');
  writeFileSync(join(path, 'hello\nthere.mdx'), 'hello');
  git('add', '.');
  git('commit', '-m', 'docs');
  git('checkout', '-b', 'other');
  writeFileSync(join(path, 'index.ts'), 'hello');
  git('add', '.');
  git('commit', '-m', 'code', '--author=Other <other@example.test>');
  git('checkout', 'main');
  git('merge', '--no-ff', 'other', '-m', 'merge');
  git('checkout', 'other');
  git('commit', '--allow-empty', '-m', 'empty');
  const { commits, more } = await repoCommits(args);
  expect(more).toBe(0);
  expect(commits).toHaveLength(4);
  expect(Object.fromEntries(commits.map((c) => [c.title, [c.code, c.own, c.authoredAt]]))).toEqual({
    docs: [false, true, since],
    code: [true, false, since],
    merge: [true, true, since],
    empty: [false, true, since],
  });
  expect((await repoCommits({ ...args, max: 1 })).more).toBe(3);
  expect((await repoCommits({ ...args, until: '2031-01-02T03:04:04Z' })).commits).toEqual([]);
});
it('distinguishes a plain directory from a removed path', async () => {
  expect(await repoCommits({ ...args, path: root })).toEqual({ commits: [], more: 0 });
  await expect(repoCommits({ ...args, path: join(root, 'gone') })).rejects.toMatchObject({ code: 'path_not_found' });
});

/** What the command gives in the root directory, run by itself with a stand-in for git on its PATH. */
function withGit(script: string, command: string, env: Record<string, string> = {}): unknown {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const result = Bun.spawnSync(
    [
      process.execPath,
      join(import.meta.dir, 'support/git-command.ts'),
      command,
      JSON.stringify([{ ...args, path: root }]),
    ],
    { env: { ...process.env, ...env, PATH: `${bin}:${process.env.PATH}` } },
  );
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return JSON.parse(result.stdout.toString());
}

it('returns no commits for a plain directory under a Chinese locale', () => {
  // Apple Git may lack translations. Simulate the localized diagnostic unless Git runs in C.
  const script = `if [ "$LC_ALL" != C ]; then
  echo '致命错误：不是 Git 仓库（或者任何父目录）：.git' >&2
  exit 128
fi
exec "$REAL_GIT" "$@"`;
  const env = { LC_ALL: 'zh_CN.UTF-8', REAL_GIT: Bun.which('git')! };
  expect(withGit(script, 'repoCommits', env)).toEqual({ commits: [], more: 0 });
});

// What git 2.54 and 2.56.1 say, each run on 2026-12-25.
it.each([
  ['a plain directory', 'not a git repository (or any of the parent directories): .git'],
  ['a worktree whose repository moved, git 2.54', 'not a git repository: (null)'],
  ['a worktree whose repository moved, git 2.56.1', 'gitfile does not point to a valid repository: /w/.git'],
])('is outside git: %s', (_where, words) => {
  const script = `echo 'fatal: ${words}' >&2; exit 128`;
  expect(withGit(script, 'repoCommits')).toEqual({ commits: [], more: 0 });
  expect(withGit(script, 'repoValidate')).toEqual({ dir: realpathSync(root), gitRoot: null, currentBranch: null });
});

it('is outside git: a worktree whose repository moved, with the git of this machine', async () => {
  const tree = join(root, 'tree');
  git('worktree', 'add', '-q', '-b', 'tree', tree);
  renameSync(path, join(root, 'moved'));
  expect(await repoCommits({ ...args, path: tree })).toEqual({ commits: [], more: 0 });
  expect(await repoValidate({ path: tree })).toMatchObject({ gitRoot: null });
});
