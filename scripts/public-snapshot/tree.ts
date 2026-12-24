import { execFileSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { redaction } from './redaction.ts';

export const local = process.env.VIBENCH_PUBLIC_REPO_URL;
const trial = process.env.VIBENCH_RELEASE_REPO;
/** The public repository, or another one to try a release on (VIBENCH_RELEASE_REPO=owner/name), which may be private. */
export const repository = trial || 'reorx/vibench';
const url = local ?? 'git@github.com:' + repository + '.git';
const first = '5fe1162b15858a28e4991d8b7db9c55faaedd8c4';
const original = '5c1d8839c7e6eb07d81df677073c01c9a49fd174';

export function rawGit(args: string[], cwd = process.cwd(), input = '', env = {}) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    input,
    maxBuffer: 512 * 1024 * 1024,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', ...env },
  });
}

export function git(...args: string[]) {
  return rawGit(args).toString().trimEnd();
}

/** Those of `blobs` that this repository does not have. */
export function missingBlobs(blobs: string[]): string[] {
  if (!blobs.length) return [];
  return rawGit(['cat-file', '--batch-check=%(objectname) %(objecttype)'], process.cwd(), blobs.join('\n') + '\n')
    .toString()
    .trimEnd()
    .split('\n')
    .filter((line) => !line.endsWith(' blob'))
    .map((line) => line.split(' ')[0]);
}

/** The tree of `rev` without `excluded`, and with another version of the files in `replaced`. */
export function buildTree(
  rev: string,
  excluded: string[],
  cwd: string,
  temp = cwd,
  replaced: { path: string; blob: string; mode: string }[] = [],
) {
  const index = join(temp, 'tmp-index-' + crypto.randomUUID());
  const indexed = (args: string[], input = '') => rawGit(args, cwd, input, { GIT_INDEX_FILE: index });
  indexed(['read-tree', rev]);
  for (const { path, original, replacement, transform } of rev === redaction.source ? redaction.files : []) {
    if (indexed(['ls-files', '-s', '--', path]).toString() !== '100644 ' + original + ' 0\t' + path + '\n')
      throw Error('脱敏来源文件不符');
    const text = indexed(['cat-file', 'blob', original]).toString();
    const blob = indexed(['hash-object', '-w', '--stdin'], transform(text)).toString().trim();
    if (blob !== replacement) throw Error('脱敏结果不符');
    indexed(['update-index', '--cacheinfo', '100644,' + blob + ',' + path]);
  }
  if (replaced.length)
    indexed(
      ['update-index', '-z', '--index-info'],
      replaced.map(({ path, blob, mode }) => mode + ' ' + blob + '\t' + path + '\0').join(''),
    );
  if (excluded.length) indexed(['update-index', '--force-remove', '-z', '--stdin'], excluded.join('\0') + '\0');
  return indexed(['write-tree']).toString().trim();
}

export function fetchPublic(anonymous = false) {
  if (
    local !== undefined &&
    (!isAbsolute(local) || git('--git-dir=' + local, 'rev-parse', '--is-bare-repository') !== 'true')
  ) {
    throw new Error('测试地址必须是本地裸仓库绝对路径');
  }
  const target = anonymous && !local && !trial ? 'https://github.com/' + repository + '.git' : url;
  const config = anonymous ? ['-c', 'credential.helper=', '-c', 'http.extraHeader='] : [];
  rawGit(
    [...config, 'fetch', '-q', '--no-tags', '--no-recurse-submodules', target, 'refs/heads/master'],
    process.cwd(),
    '',
    { GIT_TERMINAL_PROMPT: '0' },
  );
  const head = git('rev-parse', 'FETCH_HEAD^{commit}');
  const remote = rawGit([...config, 'ls-remote', '--exit-code', target, 'refs/heads/master'], process.cwd(), '', {
    GIT_TERMINAL_PROMPT: '0',
  });
  if (remote.toString().split('\t')[0] !== head) throw new Error('公开 master 或 FETCH_HEAD 发生变化，请重新准备');
  return head;
}

export function checkPublicHistory(parent: string) {
  const roots = git('rev-list', '--max-parents=0', parent);
  if (roots !== first || git('rev-list', '--merges', parent)) throw new Error('公开历史异常，先手工核对外部改动');
}

export function snapshotSource(commit: string, cwd = process.cwd()) {
  const message = rawGit(['show', '-s', '--format=%B', commit], cwd).toString().trimEnd();
  if (message.split('Snapshot-Of:').length !== 2) return undefined;
  return message
    .split('\n')
    .at(-1)
    ?.match(/^Snapshot-Of: ([a-f0-9]{40})$/)?.[1];
}

export function sourceOf(parent: string) {
  if (!local) {
    checkPublicHistory(parent);
    if (parent === first) return original;
  }
  const source = snapshotSource(parent);
  if (!source) throw new Error('公开 master 有外部改动，请先手工搬回私有仓库');
  return git('rev-parse', '--verify', source + '^{commit}');
}

export function snapshot(tree: string, parent: string, message: string) {
  const commit = rawGit(['commit-tree', tree, '-p', parent, '-F', '-'], process.cwd(), message).toString().trim();
  if (
    git('show', '-s', '--format=%T %P', commit) !== tree + ' ' + parent ||
    git('rev-list', commit, '^' + parent) !== commit
  )
    throw new Error('快照历史异常，禁止推送');
  return commit;
}

export function push(commit: string, parent: string) {
  if (fetchPublic() !== parent) throw new Error('公开 master 已变化，请先手工核对并重新准备');
  git('push', '--no-follow-tags', '--recurse-submodules=no', url, commit + ':refs/heads/master');
}

/**
 * Puts a lightweight tag on a public commit. `replaces` is the commit the tag is on now: the push fails when it is on
 * another one by then, and without `replaces` when there is such a tag at all.
 */
export function pushTag(tag: string, commit: string, replaces = '') {
  const ref = 'refs/tags/' + tag;
  const lease = '--force-with-lease=' + ref + ':' + replaces;
  git('push', '--no-follow-tags', '--recurse-submodules=no', lease, url, commit + ':' + ref);
}
