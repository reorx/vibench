import type { CommandPayload, ResultPayload, WorktreeObservation } from '@vibench/protocol';
import type { CoordinatorWorktrees, WorktreeAnswer } from '../../src/host.ts';

// The git worktrees of a device, for the package's tests: what the Dispatcher's worktree.create, status and remove do
// (apps/dispatcher/src/commands/worktree.ts), on branches and directories in memory. The real ones are held against what
// the package relies on in apps/server/test/coordinator-worktrees.test.ts.

export const WORKTREE_ROOT = '/vb/worktrees';

type Kind = 'create' | 'status' | 'remove';
interface Branch {
  /** Commits that the target does not have. */
  ahead: number;
}
interface Directory {
  repo: string;
  branch: string;
  dirty: number;
  /** It has a tmp/ with something in it. */
  tmp: boolean;
}

const failed = (code: string, message: string, detail?: string) =>
  ({ ok: false, error: { code, message, ...(detail === undefined ? {} : { detail }) } }) as const;

export class FakeWorktrees implements CoordinatorWorktrees {
  /** Whether the project directory is a git repository. */
  git = true;
  /** The branch the project directory is on. */
  current = 'master';
  readonly branches = new Map<string, Branch>([['master', { ahead: 0 }]]);
  readonly directories = new Map<string, Directory>();
  /** Where a tmp/ was copied to, and from which directory. */
  readonly copied = new Map<string, string>();
  readonly calls: { kind: Kind; deviceId: string; payload: Record<string, unknown> }[] = [];
  private readonly errors: Record<Kind, ReturnType<typeof failed>[]> = { create: [], status: [], remove: [] };
  private readonly held = new Set<Kind>();
  private readonly waiting: { kind: Kind; go(): void }[] = [];

  waitMs = 0;
  elapsed = () => {};
  waitForRemoval<T>(pending: Promise<T>, ms: number): Promise<T | null> {
    this.waitMs = ms;
    return Promise.race([
      pending,
      new Promise<null>((resolve) => {
        this.elapsed = () => resolve(null);
      }),
    ]);
  }

  usable = () => this.git;
  projectBranch = () => this.current;
  async validate(_deviceId: string, path: string): Promise<WorktreeAnswer<'repo.validate'>> {
    return { ok: true, payload: { dir: path, gitRoot: path === '/plain' ? null : path, currentBranch: this.current } };
  }

  /** The next call of a kind answers this instead. */
  fail(kind: Kind, code: string, message = code): void {
    this.errors[kind].push(failed(code, message));
  }
  hold(kind: Kind): void {
    this.held.add(kind);
  }
  release(kind: Kind): void {
    this.held.delete(kind);
    for (const waiting of this.waiting.filter((w) => w.kind === kind)) {
      this.waiting.splice(this.waiting.indexOf(waiting), 1);
      waiting.go();
    }
  }
  of(kind: Kind) {
    return this.calls.filter((call) => call.kind === kind).map(({ payload }) => payload);
  }
  /** Commits on a branch, and files not committed in the directory it is checked out in. */
  work(branch: string, { ahead, dirty, tmp }: { ahead?: number; dirty?: number; tmp?: boolean }): void {
    if (ahead !== undefined) this.branches.get(branch)!.ahead = ahead;
    const directory = [...this.directories.values()].find((d) => d.branch === branch);
    if (directory && dirty !== undefined) directory.dirty = dirty;
    if (directory && tmp !== undefined) directory.tmp = tmp;
  }
  /** `git worktree add` by hand. */
  add(path: string, branch: string, { repo = '/work/app', ahead = 0 } = {}): void {
    this.branches.set(branch, { ahead });
    this.directories.set(path, { repo, branch, dirty: 0, tmp: false });
  }

  private async gate(kind: Kind, deviceId: string, payload: Record<string, unknown>) {
    this.calls.push({ kind, deviceId, payload });
    if (this.held.has(kind)) await new Promise<void>((go) => this.waiting.push({ kind, go }));
    return this.errors[kind].shift();
  }

  async create(
    deviceId: string,
    payload: CommandPayload<'worktree.create'>,
  ): Promise<WorktreeAnswer<'worktree.create'>> {
    const error = await this.gate('create', deviceId, payload);
    if (error) return error;
    const { repoPath, branch, mode, base, path } = payload;
    const target = base ?? this.current;
    if (!this.branches.has(target)) return failed('worktree_no_target', `target branch does not exist: ${target}`);
    const at = path ?? `${WORKTREE_ROOT}/${repoPath.split('/').at(-1)}/${branch.split('/').at(-1)}`;
    const branchExists = this.branches.has(branch);
    if (mode === 'new' && branchExists) return failed('worktree_branch_exists', `branch already exists: ${branch}`);
    const there = this.directories.get(at);
    const made = (createdBranch: boolean): { ok: true; payload: ResultPayload<'worktree.create'> } => ({
      ok: true,
      payload: { path: at, branch, target, baseCommit: 'c0ffee', createdBranch },
    });
    if (there)
      return mode === 'restore' && there.repo === repoPath && there.branch === branch
        ? made(false)
        : failed('worktree_path_exists', `path is occupied: ${at}`);
    if (!branchExists) this.branches.set(branch, { ahead: 0 });
    this.directories.set(at, { repo: repoPath, branch, dirty: 0, tmp: false });
    return made(!branchExists);
  }

  async status(
    deviceId: string,
    payload: CommandPayload<'worktree.status'>,
  ): Promise<WorktreeAnswer<'worktree.status'>> {
    const error = await this.gate('status', deviceId, payload);
    if (error) return error;
    const directory = this.directories.get(payload.path);
    const exists = directory?.repo === payload.repoPath;
    const branch = this.branches.get(payload.branch);
    const known = branch !== undefined && this.branches.has(payload.target);
    const seen: WorktreeObservation = {
      exists,
      branchExists: branch !== undefined,
      head: known ? { commit: 'c0ffee', subject: 'work', committedAt: '2026-12-08T00:00:00.000Z' } : null,
      ahead: known ? branch.ahead : null,
      behind: known ? 0 : null,
      mergeBase: known ? 'c0ffee' : null,
      dirty: exists ? directory.dirty : null,
      wouldConflict: known ? false : null,
      ...(payload.checkOccupancy ? { occupied: null } : {}),
      integrated: known ? branch.ahead === 0 : null,
    };
    return { ok: true, payload: seen };
  }

  async remove(
    deviceId: string,
    payload: CommandPayload<'worktree.remove'>,
  ): Promise<WorktreeAnswer<'worktree.remove'>> {
    const error = await this.gate('remove', deviceId, payload);
    if (error) return error;
    const { path, branch, force, deleteMergedBranch, preserveTmpTo } = payload;
    const directory = this.directories.get(path);
    if (directory?.dirty && !force)
      return failed('worktree_dirty', `worktree has uncommitted changes: ${path}`, ' M a.ts');
    const preserved =
      preserveTmpTo && (directory ? directory.tmp : this.copied.has(preserveTmpTo)) ? preserveTmpTo : null;
    if (preserved) this.copied.set(preserved, path);
    this.directories.delete(path);
    const merged = !this.branches.has(branch) || (deleteMergedBranch && this.branches.get(branch)!.ahead === 0);
    if (merged) this.branches.delete(branch);
    return { ok: true, payload: { branchDeleted: merged, preserved } };
  }
}
