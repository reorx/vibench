import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkOmissions } from '../../scripts/public-snapshot/approved.ts';
import { askToRegister, filteredTree } from '../../scripts/public-snapshot/filtered.ts';
import { ask, run } from './shell.ts';
import { checkPublicHistory, fetchPublic, git, local, snapshotSource } from '../../scripts/public-snapshot/tree.ts';

function expectedTree(source: string) {
  const temp = mkdtempSync(join(tmpdir(), 'vibench-filter-'));
  try {
    const filtered = filteredTree(source, temp);
    const { tree, registered, unregistered } = filtered;
    // Independently pin the complete approved tree for the historical redactions.
    if (source === '270b8d6933366230547b2edcacc8f57033668062' && tree !== '91d257932ab778c1c669e1247794a47d97be3dcc')
      throw Error('脱敏后的完整文件树与批准结果不符');
    // A source from before the lists only has to be what is public already, which releaseSnapshot looks at.
    if (unregistered.length) throw Error(askToRegister(unregistered));
    if (registered) checkOmissions(filtered);
    return tree;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function releaseSnapshot(source: string) {
  if (local !== undefined) throw Error('发布核验禁止覆盖公开仓库地址');
  const tree = expectedTree(source);
  console.log('过滤文件树 ' + tree);
  const head = ask(() => fetchPublic(true));
  checkPublicHistory(head);
  const matches = git('log', '--format=%H', '--fixed-strings', '--grep=Snapshot-Of: ' + source, head)
    .split('\n')
    .filter(Boolean);
  if (matches.length !== 1 || snapshotSource(matches[0]) !== source)
    throw Error('公开 master 缺少唯一有效的 Snapshot-Of: ' + source);
  const target = matches[0];
  if (git('rev-parse', target + '^{tree}') !== tree) throw Error('公开快照文件树与私有来源过滤结果不一致');
  console.log('公开快照 ' + target);
  return { target, tree };
}

export const sourceTag = (version: string) => 'source/v' + version;

/**
 * Keeps the private commit a version is of, for good: the public snapshot names it, the next snapshot is compared with
 * it, and the next hotfix starts there. A hotfix's is on no branch that stays, and git deletes what nothing points at.
 * The tag of a version that is not public yet moves with it.
 */
export function keepSource(version: string, source: string, repo = process.cwd()): void {
  const tag = sourceTag(version);
  run('git', '-C', repo, 'tag', '--force', '--no-sign', tag, source);
  console.error(`${version} 的私有来源 ${source} 由标签 ${tag} 留住。推到私有仓库：git push origin ${tag}`);
}
