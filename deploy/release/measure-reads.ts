import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { git } from '../../scripts/public-snapshot/tree.ts';
import { trialRepository } from './published.ts';
import { sourceTag } from './snapshot.ts';

// A number can be prepared more than once. Only the source actually published can be a baseline.
const file = (version: string, commit: string) => resolve('tmp/release', version, 'perf-' + commit + '.json');

function matches(commit: string) {
  const paths = ['apps/server', 'packages', 'pnpm-lock.yaml', 'package.json', 'mise.toml', 'tsconfig.base.json'];
  return (
    !git('diff', '--name-only', commit, '--', ...paths) &&
    !git('ls-files', '--others', '--exclude-standard', '--', ...paths)
  );
}

export function measureReads(commit: string, version: string, previous?: string): string {
  if (trialRepository || process.env.CI) return '跳过，试运行或 CI 不读 live 库';
  const db = join(homedir(), '.vibench/data/vibench.sqlite');
  if (!existsSync(db)) return '跳过，没有 live 库';
  const skipped = '跳过，工作区与版本提交的代码不同';
  if (!matches(commit)) return skipped;
  const tag = previous && sourceTag(previous);
  const baseline = previous && tag && git('tag', '--list', tag) && file(previous, git('rev-parse', tag + '^{commit}'));
  const compare = baseline && existsSync(baseline) ? ['--compare', baseline] : [];
  const target = file(version, commit);
  const pending = target + '.' + process.pid;
  mkdirSync(resolve('tmp/release', version), { recursive: true });
  try {
    const args = ['src/cli/perf-bench.ts', '--json', '--db', db, '--save', pending, '--grow', '3', ...compare];
    const result = spawnSync('bun', args, { cwd: 'apps/server', encoding: 'utf8', timeout: 300_000 });
    if (result.status !== 0)
      throw Error('量测失败，' + (result.error?.message ?? result.signal ?? '退出码 ' + result.status));
    if (!matches(commit)) return skipped;
    const { summary, growth } = JSON.parse(result.stdout);
    if (typeof growth !== 'string') throw Error('没有读到放大后的比较结果');
    if (compare.length && typeof summary !== 'string') throw Error('没有读到比较结果');
    renameSync(pending, target);
    const comparison = compare.length ? `与 ${previous} 比，${summary}` : `没有基准，只保存了 ${version} 的结果`;
    return comparison + '\n' + growth;
  } finally {
    rmSync(pending, { force: true });
  }
}
