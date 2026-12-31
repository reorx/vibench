import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { CommandPayload, ResultPayload } from '@vibench/protocol';
import type { CommandOutcome, DispatcherGateway } from '../../src/gateway/gateway.ts';
import { removeAfter } from './harness.ts';

// The Dispatcher's own worktree commands on a throwaway repository: what the Coordinators' worktrees come to on a disk.

type Name = 'repo.validate' | 'worktree.create' | 'worktree.status' | 'worktree.remove';
type Command<N extends Name> = (payload: CommandPayload<N>, worktreeRoot: string) => Promise<ResultPayload<N>>;

// Loaded by its path and typed here: this package has no Bun types to check the Dispatcher's source with.
const source = resolve(import.meta.dirname, '../../../dispatcher/src/commands/worktree.ts');
const commands = (await import(source)) as {
  worktreeCreate: Command<'worktree.create'>;
  worktreeStatus: Command<'worktree.status'>;
  worktreeRemove: Command<'worktree.remove'>;
};

const { repoValidate } = (await import(resolve(import.meta.dirname, '../../../dispatcher/src/commands/repo.ts'))) as {
  repoValidate(payload: CommandPayload<'repo.validate'>): Promise<ResultPayload<'repo.validate'>>;
};

const exec = promisify(execFile);
export async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec('git', args, { cwd })).stdout.trim();
}
export async function commit(cwd: string, file: string): Promise<void> {
  writeFileSync(join(cwd, file), file);
  await git(cwd, 'add', file);
  await git(cwd, 'commit', '-q', '-m', `add ${file}`);
}

export interface RealWorktrees {
  /** A repository named app, on master with one commit; its tmp/ is ignored. */
  repo: string;
  /** Where the device puts worktrees. */
  root: string;
  /** For worktree.* only. */
  sendCommand: DispatcherGateway['sendCommand'];
}

/** In a temporary directory, deleted at the end of the test. */
export async function realWorktrees(repoName = 'app'): Promise<RealWorktrees> {
  const dir = removeAfter(realpathSync(mkdtempSync(join(tmpdir(), 'vibench-crd-wt-'))));
  const repo = join(dir, repoName);
  const root = join(dir, 'worktrees');
  mkdirSync(repo);
  await git(repo, 'init', '-q', '-b', 'master');
  for (const [key, value] of [
    ['user.email', 'test@example.com'],
    ['user.name', 'test'],
    ['commit.gpgsign', 'false'],
  ])
    await git(repo, 'config', key!, value!);
  writeFileSync(join(repo, '.git', 'info', 'exclude'), 'tmp/\n');
  await commit(repo, 'README.md');

  const run = async (name: Name, payload: CommandPayload<Name>) => {
    if (name === 'repo.validate') return repoValidate(payload as CommandPayload<'repo.validate'>);
    if (name === 'worktree.create') return commands.worktreeCreate(payload as CommandPayload<'worktree.create'>, root);
    if (name === 'worktree.status') return commands.worktreeStatus(payload as CommandPayload<'worktree.status'>, root);
    return commands.worktreeRemove(payload as CommandPayload<'worktree.remove'>, root);
  };
  const answer = (name: Name, payload: CommandPayload<Name>) =>
    run(name, payload).then(
      (result) => ({ ok: true, payload: result }),
      ({ code, message, detail }: { code: string; message: string; detail?: string }) => ({
        ok: false,
        error: { code, message, ...(detail ? { detail } : {}) },
      }),
    ) as Promise<CommandOutcome<Name>>;
  const sendCommand = (_deviceId: string, name: Name, payload: CommandPayload<Name>) => answer(name, payload);
  return { repo, root, sendCommand: sendCommand as DispatcherGateway['sendCommand'] };
}
