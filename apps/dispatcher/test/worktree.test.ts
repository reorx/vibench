// worktree.create / worktree.status / worktree.remove against real git, in throwaway repositories.
// Each case has its own repositories, so the cases run concurrently: they spend their time waiting for git.
// Their limit is 15 s, not the usual 5 (kb/plans/2026-12-25-compute-usage/hot-timeouts.md): a case starts up to some 25
// git, one after another, 20 cases at once, and on a busy machine each takes 0.2 s or more. It is what they are about,
// so there is no doing without: whatever a case can take from the template instead of git, it does.
import { afterAll, describe, expect, it as bunIt } from 'bun:test';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  worktreeCreate,
  worktreeFastForward,
  worktreeRemove as remove,
  worktreeRepair,
  worktreeStatus,
} from '../src/commands/worktree.ts';
import { occupancy } from '../src/commands/occupancy.ts';
import { CommandError } from '../src/errors.ts';
import { traced } from './support/hang-trace.ts';

const LIMIT_MS = 15_000;

// Not resolved on purpose: on macOS this is under /var, a symlink to /private/var, as the real worktree_root may be.
const root = mkdtempSync(join(tmpdir(), 'vibench-wt-'));
const worktreeRoot = join(root, 'worktrees');
const worktreeRemove = (payload: Parameters<typeof remove>[0]) => remove(payload, worktreeRoot);
afterAll(() => rmSync(root, { recursive: true, force: true }), LIMIT_MS);

/** One that hangs says what it waits for (support/hang-trace.ts). */
const it = (name: string, body: () => unknown) => bunIt(name, traced(name, body, LIMIT_MS), LIMIT_MS);

async function git(cwd: string, ...args: string[]) {
  const proc = Bun.spawn(['git', ...args], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${stderr}`);
  return stdout.trim();
}

function gitSync(cwd: string, ...args: string[]) {
  const proc = Bun.spawnSync(['git', ...args], { cwd, stderr: 'pipe' });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${proc.stderr}`);
}

async function commit(dir: string, file: string, content: string, message = `change ${file}`) {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), content);
  await git(dir, 'add', file);
  await git(dir, 'commit', '-q', '-m', message);
}

async function committed(...args: Parameters<typeof commit>) {
  await commit(...args);
  return git(args[0], 'rev-parse', 'HEAD');
}

/** A repository on main with one commit. tmp/ and node_modules/ are ignored, as in most projects. Made once, copied per case. */
const template = join(root, 'template');
mkdirSync(template);
gitSync(template, 'init', '-q', '-b', 'main', '--template=');
gitSync(template, 'config', 'user.email', 'test@example.com');
gitSync(template, 'config', 'user.name', 'test');
gitSync(template, 'config', 'commit.gpgsign', 'false');
// Every commit and merge would start one more git, which looks whether there is something to pack.
gitSync(template, 'config', 'maintenance.auto', 'false');
writeFileSync(join(template, '.gitignore'), 'tmp/\nnode_modules/\n.env\n');
writeFileSync(join(template, 'README.md'), '# demo\n');
gitSync(template, 'add', '.gitignore', 'README.md');
gitSync(template, 'commit', '-q', '-m', 'init');

let repos = 0;
/** A copy of the template repository, on `branch`. */
function makeRepo(branch = 'main') {
  const dir = join(root, `repo-${++repos}`);
  cpSync(template, dir, { recursive: true });
  if (branch !== 'main') gitSync(dir, 'branch', '-m', branch);
  return dir;
}

const BRANCH = 'vibench/iss_1';

async function newWorktree(repo: string, branch = BRANCH) {
  return worktreeCreate({ repoPath: repo, branch, mode: 'new' }, worktreeRoot);
}

/** The template with the worktree of BRANCH, where worktree.create puts it. Made once, copied per case as well. */
const templateWithWorktree = join(root, 'with-worktree');
cpSync(template, templateWithWorktree, { recursive: true });
gitSync(templateWithWorktree, 'worktree', 'add', '-q', '-b', BRANCH, join(worktreeRoot, 'with-worktree', 'iss_1'));
const baseCommit = readFileSync(join(templateWithWorktree, '.git/refs/heads/main'), 'utf8').trim();

/** A repository and its worktree, for the cases that are about what comes after worktree.create: starts no git. */
function makeRepoWithWorktree() {
  const name = `repo-${++repos}`;
  const [repo, path] = [join(root, name), join(worktreeRoot, name, 'iss_1')];
  cpSync(templateWithWorktree, repo, { recursive: true });
  cpSync(join(worktreeRoot, 'with-worktree', 'iss_1'), path, { recursive: true });
  // The two files by which they find each other.
  for (const file of [join(path, '.git'), join(repo, '.git/worktrees/iss_1/gitdir')])
    writeFileSync(file, readFileSync(file, 'utf8').replace('/with-worktree/', `/${name}/`));
  return { repo, path, baseCommit };
}

async function rejection(promise: Promise<unknown>): Promise<CommandError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof CommandError)) throw new Error(`expected a CommandError, got ${error}`);
  return error;
}

async function branchExists(repo: string, branch: string) {
  return (
    (await Bun.spawn(['git', 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repo }).exited) === 0
  );
}

async function registeredWorktrees(repo: string) {
  return (await git(repo, 'worktree', 'list', '--porcelain'))
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => realpathSync(line.slice('worktree '.length)));
}

/** Every file under dir except .git and tmp/, with its content. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      const name = relative(dir, path);
      if (name === '.git' || name === 'tmp') continue;
      if (entry.isDirectory()) walk(path);
      else files[name] = readFileSync(path, 'utf8');
    }
  };
  walk(dir);
  return files;
}

it('Linux 的 cwd 查根目录、子目录和相似前缀，读不到时保留', async () => {
  const proc = realpathSync(mkdtempSync(join(root, 'proc-')));
  const at = join(proc, 'work');
  mkdirSync(at);
  mkdirSync(join(proc, '12'));
  writeFileSync(join(proc, '12', 'comm'), 'shell\n');
  symlinkSync(at + '-other', join(proc, '12', 'cwd'));
  expect(await occupancy(at, 'linux', proc)).toBeNull();
  mkdirSync(join(proc, '34'));
  writeFileSync(join(proc, '34', 'comm'), 'editor\n');
  symlinkSync(at, join(proc, '34', 'cwd'));
  expect(await occupancy(at, 'linux', proc)).toBe('34 editor');
  expect(await occupancy(at, 'linux', join(proc, 'missing'))).not.toBeNull();
});

it('扫描与回收都拒绝已换分支的 worktree', async () => {
  const { repo, path } = makeRepoWithWorktree();
  await git(path, 'checkout', '-q', '-b', 'elsewhere');
  const order = { repoPath: repo, path, branch: BRANCH, target: 'main', deleteMergedBranch: true };
  expect((await rejection(worktreeStatus({ ...order, checkOccupancy: false }))).code).toBe('path_occupied');
  expect((await rejection(worktreeRemove({ ...order, requireMerged: true }))).code).toBe('path_occupied');
  expect(existsSync(path)).toBe(true);
});

it('回收前核对工作目录和分支，扫描不改仓库，手动删除沿用原规则', async () => {
  const { repo, path } = makeRepoWithWorktree();
  const order = { repoPath: repo, path, branch: BRANCH, target: 'main', deleteMergedBranch: true };
  mkdirSync(join(path, 'sub'));
  mkdirSync(path + '-other');
  const shell = Bun.spawn(['/bin/cat'], { cwd: join(path, 'sub'), stdin: 'pipe' });
  const neighbor = Bun.spawn(['/bin/cat'], { cwd: path + '-other', stdin: 'pipe' });
  try {
    const seen = await worktreeStatus({ ...order, checkOccupancy: true });
    expect(seen.occupied).toContain(String(shell.pid));
    expect(seen.occupied).not.toContain(String(neighbor.pid));
    const error = await rejection(worktreeRemove({ ...order, unlessOccupied: true }));
    expect(error.code).toBe('worktree_occupied');
    expect(error.detail).toContain('cat');
    expect(existsSync(path)).toBe(true);
    await git(path, 'commit', '--allow-empty', '-m', 'after scan');
    expect((await rejection(worktreeRemove({ ...order, requireMerged: true }))).code).toBe('worktree_unmerged');
    expect(existsSync(path)).toBe(true);
    expect((await worktreeRemove(order)).branchDeleted).toBe(false);
  } finally {
    shell.stdin.end();
    neighbor.stdin.end();
    await Promise.all([shell.exited, neighbor.exited]);
  }
});

describe.concurrent('worktree.create', () => {
  it('新 Issue：在 worktree_root/<仓库目录名>/<分支名的最后一段> 下建 worktree 和分支，起点是项目目录当前的分支，项目目录不变', async () => {
    const repo = makeRepo('trunk');
    const head = await git(repo, 'rev-parse', 'HEAD');
    const result = await newWorktree(repo);
    expect(result).toEqual({
      path: join(worktreeRoot, repo.split('/').pop()!, 'iss_1'),
      branch: BRANCH,
      target: 'trunk',
      baseCommit: head,
      createdBranch: true,
    });
    expect(await git(result.path, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(await git(result.path, 'rev-parse', 'HEAD')).toBe(head);
    expect(await git(repo, 'status', '--porcelain')).toBe('');
    expect(await git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('trunk');
  });

  it('序号分支和冲突后缀都取最后一段作为目录', async () => {
    for (const branch of ['vibench/12', 'vibench/12-2']) {
      const repo = makeRepo();
      const result = await worktreeCreate({ repoPath: repo, branch, mode: 'new' }, worktreeRoot);
      expect(result.path).toBe(join(worktreeRoot, repo.split('/').pop()!, branch.split('/').at(-1)!));
      expect(await git(result.path, 'symbolic-ref', '--short', 'HEAD')).toBe(branch);
    }
  });

  it('base 指定从哪个分支开始，它就是目标分支', async () => {
    const repo = makeRepo();
    await git(repo, 'checkout', '-q', '-b', 'release');
    const releaseHead = await committed(repo, 'release.txt', 'r');
    await git(repo, 'checkout', '-q', 'main');
    const result = await worktreeCreate({ repoPath: repo, branch: BRANCH, mode: 'new', base: 'release' }, worktreeRoot);
    expect(result).toMatchObject({ target: 'release', baseCommit: releaseHead });
  });

  it('项目目录是 detached HEAD 时报 worktree_no_target，什么也不建', async () => {
    const repo = makeRepo();
    await git(repo, 'checkout', '-q', '--detach');
    const error = await rejection(newWorktree(repo));
    expect(error.code).toBe('worktree_no_target');
    expect(await branchExists(repo, BRANCH)).toBe(false);
    expect(await registeredWorktrees(repo)).toHaveLength(1);
  });

  it('base 不是本地分支，或者当前分支还没有提交时，报 worktree_no_target', async () => {
    const repo = makeRepo();
    await git(repo, 'tag', 'v1');
    for (const base of ['nope', 'v1']) {
      const error = await rejection(
        worktreeCreate({ repoPath: repo, branch: BRANCH, mode: 'new', base }, worktreeRoot),
      );
      expect(error.code).toBe('worktree_no_target');
    }
    const empty = join(root, `repo-${++repos}`);
    mkdirSync(empty);
    await git(empty, 'init', '-q', '-b', 'main');
    expect((await rejection(newWorktree(empty))).code).toBe('worktree_no_target');
  });

  it('new：分支已经存在（例如在终端里建过）时报 worktree_branch_exists，不建目录', async () => {
    const repo = makeRepo();
    await git(repo, 'branch', BRANCH);
    const error = await rejection(newWorktree(repo));
    expect(error.code).toBe('worktree_branch_exists');
    expect(error.message).toContain(BRANCH);
    expect(existsSync(join(worktreeRoot, repo.split('/').pop()!))).toBe(false);
  });

  it('目标路径已被占用时报 worktree_path_exists，不建分支', async () => {
    const repo = makeRepo();
    const occupied = join(worktreeRoot, repo.split('/').pop()!, 'iss_1');
    mkdirSync(occupied, { recursive: true });
    writeFileSync(join(occupied, 'keep.txt'), 'mine');
    const error = await rejection(newWorktree(repo));
    expect(error.code).toBe('worktree_path_exists');
    expect(await branchExists(repo, BRANCH)).toBe(false);
    expect(readFileSync(join(occupied, 'keep.txt'), 'utf8')).toBe('mine');
  });

  it('分支名不合法时返回 invalid_command', async () => {
    const repo = makeRepo();
    for (const branch of ['-x', 'a b', 'a..b']) {
      expect((await rejection(newWorktree(repo, branch))).code).toBe('invalid_command');
    }
  });

  it('仓库不存在时返回 path_not_found', async () => {
    expect((await rejection(newWorktree(join(root, 'no-repo')))).code).toBe('path_not_found');
  });

  it('git 自己失败时返回 git_failed，并附上 git 的原始输出', async () => {
    const repo = makeRepo();
    await newWorktree(repo);
    // The branch is checked out in the first worktree, so git refuses to check it out again elsewhere.
    const error = await rejection(
      worktreeCreate(
        { repoPath: repo, branch: BRANCH, mode: 'restore', base: 'main', path: join(root, `second-${repos}`) },
        worktreeRoot,
      ),
    );
    expect(error.code).toBe('git_failed');
    expect(error.detail).toContain(BRANCH);
  });

  it('restore：分支还在就接着用它，在原路径重建', async () => {
    const { repo, ...created } = makeRepoWithWorktree();
    const work = await committed(created.path, 'feature.txt', 'work');
    await git(repo, 'worktree', 'remove', created.path);
    const restored = await worktreeCreate(
      { repoPath: repo, branch: BRANCH, mode: 'restore', base: 'main', path: created.path },
      worktreeRoot,
    );
    expect(restored).toEqual({
      path: created.path,
      branch: BRANCH,
      target: 'main',
      baseCommit: work,
      createdBranch: false,
    });
    expect(readFileSync(join(created.path, 'feature.txt'), 'utf8')).toBe('work');
  });

  it('restore：目录在终端里被直接删掉（git 还记着它）时，先清掉记录再在原路径重建', async () => {
    const { repo, ...created } = makeRepoWithWorktree();
    rmSync(created.path, { recursive: true, force: true });
    const restored = await worktreeCreate(
      { repoPath: repo, branch: BRANCH, mode: 'restore', base: 'main', path: created.path },
      worktreeRoot,
    );
    expect(restored).toMatchObject({ path: created.path, createdBranch: false });
    expect(await git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
  });

  it('restore：分支因为合并被删了，就从目标分支当前的位置重新建同名分支', async () => {
    const { repo, ...created } = makeRepoWithWorktree();
    await commit(created.path, 'feature.txt', 'work');
    await git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', BRANCH);
    await git(repo, 'worktree', 'remove', created.path);
    await git(repo, 'branch', '-D', BRANCH);
    const mainHead = await committed(repo, 'later.txt', 'later');
    const restored = await worktreeCreate(
      { repoPath: repo, branch: BRANCH, mode: 'restore', base: 'main', path: created.path },
      worktreeRoot,
    );
    expect(restored).toEqual({
      path: created.path,
      branch: BRANCH,
      target: 'main',
      baseCommit: mainHead,
      createdBranch: true,
    });
  });

  it('restore：原路径已经是这个分支的 worktree 时直接返回它，重复的重建请求不会失败', async () => {
    const repo = makeRepo();
    const created = await newWorktree(repo);
    const again = await worktreeCreate(
      { repoPath: repo, branch: BRANCH, mode: 'restore', base: 'main', path: created.path },
      worktreeRoot,
    );
    expect(again).toEqual({ ...created, createdBranch: false });
  });

  it('restore：原路径被别的东西占用时报 worktree_path_exists', async () => {
    const { repo, ...created } = makeRepoWithWorktree();
    await git(repo, 'worktree', 'remove', created.path);
    mkdirSync(created.path, { recursive: true });
    writeFileSync(join(created.path, 'other.txt'), 'other');
    const error = await rejection(
      worktreeCreate(
        { repoPath: repo, branch: BRANCH, mode: 'restore', base: 'main', path: created.path },
        worktreeRoot,
      ),
    );
    expect(error.code).toBe('worktree_path_exists');
  });
});

describe.concurrent('worktree.status', () => {
  function setup() {
    const made = makeRepoWithWorktree();
    const status = () => worktreeStatus({ repoPath: made.repo, path: made.path, branch: BRANCH, target: 'main' });
    return { ...made, status };
  }

  it('刚建好：没有新提交，不领先、不落后、干净、不冲突，算作已并入（head 等于 baseCommit）', async () => {
    const { status, baseCommit } = setup();
    const observed = await status();
    expect(observed).toEqual({
      exists: true,
      branchExists: true,
      head: {
        commit: baseCommit,
        subject: 'init',
        committedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/),
      },
      ahead: 0,
      behind: 0,
      mergeBase: baseCommit,
      dirty: 0,
      wouldConflict: false,
      integrated: true,
    });
  });

  it('ahead：任务分支上的提交数，最后一次提交的标题和时间', async () => {
    const { status, path } = setup();
    await commit(path, 'a.txt', 'a');
    const last = await committed(path, 'b.txt', 'b', 'Add the login endpoint');
    const observed = await status();
    expect(observed).toMatchObject({ ahead: 2, behind: 0, integrated: false, wouldConflict: false });
    expect(observed.head).toMatchObject({ commit: last, subject: 'Add the login endpoint' });
  });

  it('behind：目标分支上的新提交数', async () => {
    const { status, repo } = setup();
    await commit(repo, 'main.txt', 'main');
    expect(await status()).toMatchObject({ ahead: 0, behind: 1, integrated: true });
  });

  it('dirty：改过的已跟踪文件和未跟踪的文件都算，被忽略的文件不算', async () => {
    const { status, path } = setup();
    writeFileSync(join(path, 'README.md'), 'changed\n');
    writeFileSync(join(path, 'new.txt'), 'new');
    mkdirSync(join(path, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(path, 'node_modules', 'pkg', 'index.js'), '');
    writeFileSync(join(path, '.env'), 'SECRET=1');
    mkdirSync(join(path, 'tmp'));
    writeFileSync(join(path, 'tmp', 'a.png'), 'png');
    expect((await status()).dirty).toBe(2);
  });

  it('wouldConflict：两边改的是不同文件时为 false', async () => {
    const { status, repo, path } = setup();
    await commit(path, 'README.md', '# from the issue\n');
    await commit(repo, 'other.txt', 'other');
    expect(await status()).toMatchObject({ wouldConflict: false, ahead: 1, behind: 1 });
  });

  it('wouldConflict：两边改了同一行时为 true', async () => {
    const { status, repo, path } = setup();
    await commit(path, 'README.md', '# from the issue\n');
    await commit(repo, 'README.md', '# from main\n');
    expect(await status()).toMatchObject({ wouldConflict: true, ahead: 1, behind: 1 });
  });

  it('integrated：任务分支用合并提交并入目标分支之后为 true，不再领先', async () => {
    const { status, repo, path } = setup();
    await commit(path, 'a.txt', 'a');
    await git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', BRANCH);
    expect(await status()).toMatchObject({ integrated: true, ahead: 0, behind: 1 });
  });

  it('目录被删掉：exists 为 false、dirty 为 null，分支的数据照样给出', async () => {
    const { status, path } = setup();
    await commit(path, 'a.txt', 'a');
    rmSync(path, { recursive: true, force: true });
    expect(await status()).toMatchObject({
      exists: false,
      branchExists: true,
      ahead: 1,
      dirty: null,
      integrated: false,
    });
  });

  it('目录和分支都没了：只有 exists 和 branchExists 有值', async () => {
    const { status, repo, path } = setup();
    await git(repo, 'worktree', 'remove', path);
    await git(repo, 'branch', '-D', BRANCH);
    expect(await status()).toEqual({
      exists: false,
      branchExists: false,
      head: null,
      ahead: null,
      behind: null,
      mergeBase: null,
      dirty: null,
      wouldConflict: null,
      integrated: null,
    });
  });

  for (const [what, make] of [
    ['一个普通目录', () => join(root, `plain-${repos}`)],
    ['另一个仓库', () => makeRepo()],
    ['这个仓库里的一个目录', (repo: string) => join(repo, 'sub')],
  ] as const)
    it(`路径上是${what}，不是这个仓库的 worktree 时，exists 为 false`, async () => {
      const { repo } = setup();
      const path = make(repo);
      mkdirSync(path, { recursive: true });
      expect((await worktreeStatus({ repoPath: repo, path, branch: BRANCH, target: 'main' })).exists).toBe(false);
    });

  it('目标分支不存在：不报错，head、ahead、behind、wouldConflict、integrated 都为 null，目录和分支照常报告', async () => {
    const { repo, path } = setup();
    await commit(path, 'a.txt', 'a');
    writeFileSync(join(path, 'wip.txt'), 'wip');
    // merge-tree exits with 1 for a name it cannot resolve as well, which must not read as a conflict.
    expect(await worktreeStatus({ repoPath: repo, path, branch: BRANCH, target: 'gone' })).toEqual({
      exists: true,
      branchExists: true,
      head: null,
      ahead: null,
      behind: null,
      mergeBase: null,
      dirty: 1,
      wouldConflict: null,
      integrated: null,
    });
  });

  it('mergeBase：两边都有新提交时是分叉点', async () => {
    const { status, repo, path, baseCommit } = setup();
    await commit(path, 'a.txt', 'a');
    await commit(repo, 'main.txt', 'main');
    expect((await status()).mergeBase).toBe(baseCommit);
  });

  it('mergeBase：rebase 到目标分支之后是目标分支的头', async () => {
    const { status, repo, path } = setup();
    await commit(path, 'a.txt', 'a');
    const main = await committed(repo, 'main.txt', 'main');
    await git(path, 'rebase', '-q', 'main');
    expect(await status()).toMatchObject({ mergeBase: main, ahead: 1, behind: 0 });
  });

  it('mergeBase：两个分支没有共同的历史时为 null', async () => {
    const { status, path } = setup();
    await git(path, 'checkout', '-q', '--orphan', 'unrelated');
    await git(path, 'commit', '-q', '-m', 'unrelated root');
    await git(path, 'branch', '-f', BRANCH, 'unrelated');
    await git(path, 'checkout', '-q', BRANCH);
    expect(await status()).toMatchObject({ mergeBase: null, wouldConflict: expect.any(Boolean) });
  });
});

describe.concurrent('worktree.repair', () => {
  it('主仓库移走以后，在新位置修一次，原来的 worktree 又能用', async () => {
    const repo = makeRepo();
    const tree = await worktreeCreate({ repoPath: repo, branch: 'vibench/moved', mode: 'new' }, worktreeRoot);
    await worktreeCreate(
      { repoPath: repo, branch: 'inside', mode: 'new', path: `${repo}/.worktrees/in side` },
      worktreeRoot,
    );
    const moved = `${repo}-moved`;
    const inside = `${moved}/.worktrees/in side`;
    renameSync(repo, moved);
    // git() above says which command failed; git's own words come in the machine's language.
    // Not `expect(promise).rejects`: on one that has not settled, Bun loses the exits of the other cases' processes.
    expect(await git(tree.path, 'status').catch((error: Error) => error.message)).toStartWith('git status: ');
    await worktreeRepair({ repoPath: moved, paths: [inside] });
    expect(await git(tree.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('vibench/moved');
    expect(await git(inside, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('inside');
    expect(await git(moved, 'worktree', 'list', '--porcelain')).toContain(`worktree ${realpathSync(inside)}\n`);
    const { path, branch } = tree;
    expect((await worktreeStatus({ repoPath: moved, path, branch, target: 'main' })).exists).toBe(true);
  });

  it('不是仓库的，说明 git 的原因', async () => {
    const plain = join(root, 'plain-folder');
    mkdirSync(plain);
    expect((await rejection(worktreeRepair({ repoPath: plain, paths: [] }))).code).toBe('git_failed');
  });
});

describe.concurrent('worktree.fast_forward', () => {
  function setup() {
    const made = makeRepoWithWorktree();
    const payload = { repoPath: made.repo, path: made.path, branch: BRANCH, target: 'main' };
    const branchHead = () => git(made.repo, 'rev-parse', BRANCH);
    return { ...made, payload, branchHead };
  }

  it('没有自己的提交、没有改动：把分支快进到目标分支，worktree 里是目标分支的文件', async () => {
    const { repo, path, baseCommit, payload, branchHead } = setup();
    await commit(repo, 'one.txt', '1');
    const main = await committed(repo, 'two.txt', '2');
    expect(await worktreeFastForward(payload)).toEqual({ before: baseCommit, head: main, commits: 2 });
    expect(await branchHead()).toBe(main);
    expect(await git(path, 'rev-parse', 'HEAD')).toBe(main);
    expect(readFileSync(join(path, 'two.txt'), 'utf8')).toBe('2');
    expect(await worktreeStatus(payload)).toMatchObject({ ahead: 0, behind: 0, dirty: 0, mergeBase: main });
  });

  it('已经是最新：before 和 head 相同，什么也不变', async () => {
    const { baseCommit, payload } = setup();
    expect(await worktreeFastForward(payload)).toEqual({ before: baseCommit, head: baseCommit, commits: 0 });
  });

  it('有未提交的改动：报 worktree_dirty，detail 是 git status，分支不动', async () => {
    const { repo, path, baseCommit, payload, branchHead } = setup();
    await commit(repo, 'main.txt', 'main');
    writeFileSync(join(path, 'wip.txt'), 'wip');
    const error = await rejection(worktreeFastForward(payload));
    expect(error.code).toBe('worktree_dirty');
    expect(error.detail).toBe('?? wip.txt');
    expect(await branchHead()).toBe(baseCommit);
  });

  it('分支上有自己的提交：报 not_fast_forward，分支不动', async () => {
    const { repo, path, payload, branchHead } = setup();
    const own = await committed(path, 'a.txt', 'a');
    await commit(repo, 'main.txt', 'main');
    expect((await rejection(worktreeFastForward(payload))).code).toBe('not_fast_forward');
    expect(await branchHead()).toBe(own);
  });

  it('目录不在：path_not_found；路径上不是这个仓库的 worktree：path_occupied', async () => {
    const { repo, path, payload } = setup();
    const plain = join(root, `plain-ff-${repos}`);
    mkdirSync(plain);
    expect((await rejection(worktreeFastForward({ ...payload, path: plain }))).code).toBe('path_occupied');
    expect((await rejection(worktreeFastForward({ ...payload, path: join(root, 'nowhere') }))).code).toBe(
      'path_not_found',
    );
    await git(repo, 'worktree', 'remove', path);
    expect((await rejection(worktreeFastForward(payload))).code).toBe('path_not_found');
  });

  it('worktree 检出的不是这个分支：path_occupied，什么也不动', async () => {
    const { repo, path, baseCommit, payload } = setup();
    await commit(repo, 'main.txt', 'main');
    await git(path, 'checkout', '-q', '-b', 'other');
    expect((await rejection(worktreeFastForward(payload))).code).toBe('path_occupied');
    expect(await git(path, 'rev-parse', 'HEAD')).toBe(baseCommit);
  });
});

describe.concurrent('worktree.remove', () => {
  function setup() {
    const { repo, path } = makeRepoWithWorktree();
    const keep = join(repo, 'tmp', '2026-10-22-vibench-iss_1');
    const payload = { repoPath: repo, path, branch: BRANCH, target: 'main', deleteMergedBranch: true };
    return { repo, path, keep, payload };
  }

  it('目录整棵移走即答复，清理前可查和重试，启动清理包括只读目录', async () => {
    const { path, repo, payload, keep } = setup();
    const isolated = join(repo, 'cleanup');
    mkdirSync(join(path, 'tmp'));
    const pkg = join(path, 'node_modules', 'pkg');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'file'), 'kept until cleanup');
    const request = { ...payload, preserveTmpTo: keep };
    expect(await remove(request, isolated, { cleanup: () => {} })).toEqual({ branchDeleted: true, preserved: keep });
    expect(existsSync(path)).toBe(false);
    expect(await worktreeStatus(payload)).toMatchObject({ exists: false, dirty: null });
    expect(await remove(request, isolated)).toEqual({ branchDeleted: true, preserved: keep });
    const bin = join(isolated, '.removing');
    const [moved] = readdirSync(bin);
    expect(readFileSync(join(bin, moved!, 'node_modules/pkg/file'), 'utf8')).toBe('kept until cleanup');
    chmodSync(join(bin, moved!, 'node_modules/pkg'), 0o555);
    mkdirSync(join(isolated, 'neighbor'));
    const { cleanRemovals } = await import('../src/commands/worktree.ts');
    await cleanRemovals(isolated);
    expect(readdirSync(bin)).toEqual([]);
    expect(existsSync(join(isolated, 'neighbor'))).toBe(true);
  });

  it('挪走后 git 拒绝，目录原样放回', async () => {
    const { repo, path, payload } = setup();
    const before = snapshot(path);
    let moved = false;
    const error = await rejection(
      remove(payload, worktreeRoot, {
        move(from, to) {
          renameSync(from, to);
          moved = true;
          writeFileSync(join(repo, '.git/worktrees/iss_1/locked'), 'busy');
        },
      }),
    );
    expect(moved).toBe(true);
    expect(error.code).toBe('git_failed');
    expect(snapshot(path)).toEqual(before);
  });

  for (const reason of ['locked', 'modules']) {
    it(`git 拒绝 ${reason}，不挪走`, async () => {
      const { repo, path, payload } = setup();
      if (reason === 'locked') await git(repo, 'worktree', 'lock', path);
      else {
        await git(path, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', template, 'sub');
        await git(path, 'commit', '-qm', 'add submodule');
      }
      const error = await rejection(
        remove(payload, worktreeRoot, {
          move: () => {
            throw Error('unexpected move');
          },
        }),
      );
      expect(error.code).toBe('git_failed');
      expect(existsSync(path)).toBe(true);
    });
  }

  it('跨盘时退回 git 删除', async () => {
    const { path, payload } = setup();
    let attempted = false;
    await remove(payload, worktreeRoot, {
      move: () => {
        attempted = true;
        throw Object.assign(Error('cross-device'), { code: 'EXDEV' });
      },
    });
    expect(attempted).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  it('复制期间新写的文件也挡住删除', async () => {
    const { path, payload, keep } = setup();
    mkdirSync(join(path, 'tmp'));
    const error = await rejection(
      remove({ ...payload, preserveTmpTo: keep }, worktreeRoot, {
        copy: async () => writeFileSync(join(path, 'new'), 'work'),
      }),
    );
    expect(error.code).toBe('worktree_dirty');
    expect(readFileSync(join(path, 'new'), 'utf8')).toBe('work');
  });

  it('已并入目标分支：目录和分支都删掉', async () => {
    const { repo, path, payload } = setup();
    await commit(path, 'a.txt', 'a');
    await git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', BRANCH);
    expect(await worktreeRemove(payload)).toEqual({ branchDeleted: true, preserved: null });
    expect(existsSync(path)).toBe(false);
    expect(await branchExists(repo, BRANCH)).toBe(false);
    expect(await registeredWorktrees(repo)).toEqual([realpathSync(repo)]);
  });

  it('没有并入：只删目录，分支保留', async () => {
    const { repo, path, payload } = setup();
    await commit(path, 'a.txt', 'a');
    expect(await worktreeRemove(payload)).toEqual({ branchDeleted: false, preserved: null });
    expect(existsSync(path)).toBe(false);
    expect(await branchExists(repo, BRANCH)).toBe(true);
  });

  it('deleteMergedBranch 为 false 时，已并入的分支也保留', async () => {
    const { repo, payload } = setup();
    expect(await worktreeRemove({ ...payload, deleteMergedBranch: false })).toEqual({
      branchDeleted: false,
      preserved: null,
    });
    expect(await branchExists(repo, BRANCH)).toBe(true);
  });

  it('有未提交的改动：报 worktree_dirty，detail 是 git status 的前 20 行，tmp/ 不复制，目录不动', async () => {
    const { path, keep, payload } = setup();
    for (let i = 0; i < 25; i++) writeFileSync(join(path, `wip-${String(i).padStart(2, '0')}.txt`), 'wip');
    mkdirSync(join(path, 'tmp'));
    writeFileSync(join(path, 'tmp', 'a.png'), 'png');
    const error = await rejection(worktreeRemove({ ...payload, preserveTmpTo: keep }));
    expect(error.code).toBe('worktree_dirty');
    const lines = error.detail!.split('\n');
    expect(lines).toHaveLength(20);
    expect(lines[0]).toBe('?? wip-00.txt');
    expect(existsSync(keep)).toBe(false);
    expect(existsSync(join(path, 'wip-00.txt'))).toBe(true);
  });

  it('force：丢掉未提交的改动删除目录，tmp/ 照样复制', async () => {
    const { path, keep, payload } = setup();
    writeFileSync(join(path, 'README.md'), 'changed');
    mkdirSync(join(path, 'tmp'));
    writeFileSync(join(path, 'tmp', 'a.png'), 'png');
    expect(await worktreeRemove({ ...payload, force: true, preserveTmpTo: keep })).toEqual({
      branchDeleted: true,
      preserved: keep,
    });
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(join(keep, 'a.png'), 'utf8')).toBe('png');
  });

  it('回收前把 tmp/ 复制到 preserveTmpTo：node_modules/ 和 .env 不复制，目标里已有的文件不覆盖，项目目录其余文件不变', async () => {
    const { repo, path, keep, payload } = setup();
    mkdirSync(join(path, 'tmp', 'logs'), { recursive: true });
    writeFileSync(join(path, 'tmp', 'a.png'), 'new png');
    writeFileSync(join(path, 'tmp', 'logs', 'run.log'), 'log');
    mkdirSync(join(path, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(path, 'node_modules', 'pkg', 'index.js'), '');
    writeFileSync(join(path, '.env'), 'SECRET=1');
    mkdirSync(keep, { recursive: true });
    writeFileSync(join(keep, 'a.png'), 'kept png');
    const before = snapshot(repo);

    expect(await worktreeRemove({ ...payload, preserveTmpTo: keep })).toEqual({ branchDeleted: true, preserved: keep });
    expect(readFileSync(join(keep, 'a.png'), 'utf8')).toBe('kept png');
    expect(readFileSync(join(keep, 'logs', 'run.log'), 'utf8')).toBe('log');
    expect(readdirSync(keep).sort()).toEqual(['a.png', 'logs']);
    expect(existsSync(join(repo, 'tmp', 'node_modules'))).toBe(false);
    expect(snapshot(repo)).toEqual(before);
    expect(existsSync(path)).toBe(false);
  });

  it('worktree 里没有 tmp/ 时 preserved 为 null，也不建目标目录', async () => {
    const { keep, payload } = setup();
    expect(await worktreeRemove({ ...payload, preserveTmpTo: keep })).toEqual({ branchDeleted: true, preserved: null });
    expect(existsSync(keep)).toBe(false);
  });

  it('目录已经不在了：清掉 git 的记录，分支照常处理', async () => {
    const { repo, path, payload } = setup();
    rmSync(path, { recursive: true, force: true });
    expect(await worktreeRemove(payload)).toEqual({ branchDeleted: true, preserved: null });
    expect(await registeredWorktrees(repo)).toEqual([realpathSync(repo)]);
    expect(await branchExists(repo, BRANCH)).toBe(false);
  });

  it('分支已经不在了：branchDeleted 为 true', async () => {
    const { repo, path, payload } = setup();
    await git(repo, 'worktree', 'remove', path);
    await git(repo, 'branch', '-D', BRANCH);
    expect(await worktreeRemove({ ...payload, deleteMergedBranch: false })).toEqual({
      branchDeleted: true,
      preserved: null,
    });
  });

  it('路径上是别的东西、不是这个仓库的 worktree：报 path_occupied，不复制也不删除', async () => {
    const { repo, path, keep, payload } = setup();
    await git(repo, 'worktree', 'remove', path);
    mkdirSync(join(path, 'tmp'), { recursive: true });
    writeFileSync(join(path, 'tmp', 'mine.txt'), 'mine');
    const error = await rejection(worktreeRemove({ ...payload, preserveTmpTo: keep }));
    expect(error.code).toBe('path_occupied');
    expect(existsSync(join(path, 'tmp', 'mine.txt'))).toBe(true);
    expect(existsSync(keep)).toBe(false);
  });
});
