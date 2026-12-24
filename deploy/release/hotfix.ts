// A hotfix: a version with nothing but fixes on top of the one before it, which has to fit the phones, devices and
// databases of that one. `pnpm release tag` (tag.ts) refuses one that does not. `pnpm release stable --ref` (stable.ts)
// also looks at how its package will be made, before it builds it on this Mac: the build and the checks after it take
// long, and what is wrong with the package shows only at their end.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { snapshotSource } from '../../scripts/public-snapshot/tree.ts';
import type { Compatibility } from './candidate.ts';
import type { BuildManifest } from './manifest.ts';
import { run } from './shell.ts';

export function compatibilityAt(sha: string, repo = process.cwd()): Compatibility {
  const git = (...args: string[]) => run('git', '-C', repo, ...args);
  const constant = (file: string, key: string) => {
    const match = git('show', sha + ':' + file).match(new RegExp('export const ' + key + '\\s*=\\s*(\\d+);'));
    if (!match) throw Error('无法读取 ' + key);
    return Number(match[1]);
  };
  return {
    apiVersion: constant('packages/connection/src/version.ts', 'API_VERSION'),
    tunnelVersion: constant('packages/connection/src/version.ts', 'TUNNEL_VERSION'),
    protocolVersion: constant('packages/protocol/src/common.ts', 'PROTOCOL_VERSION'),
    migrations: git('ls-tree', '--name-only', sha + ':apps/server/drizzle')
      .split('\n')
      .filter((name) => /^\d{14}_/.test(name)).length,
  };
}

const names = {
  apiVersion: '接口版本',
  tunnelVersion: '隧道版本',
  protocolVersion: '协议版本',
  migrations: '数据库迁移数',
};

/** What is not the same at two commits, for a person to read. */
export function incompatibilities(old: string, commit: string, repo: string): string[] {
  const [before, after] = [old, commit].map((sha) => compatibilityAt(sha, repo));
  return (Object.keys(names) as (keyof typeof names)[])
    .filter((key) => before[key] !== after[key])
    .map((key) => `${names[key]} ${before[key]} → ${after[key]}`);
}

export const sameSeries = (a: string, b: string) => a.replace(/\.\d+$/, '') === b.replace(/\.\d+$/, '');

/**
 * Whether the private commit `source` only adds to `previous`, the one of the version before it: its branch left master
 * no later than that version did. Commits that master does not have are not enough to tell, because the release branch
 * of a regular version has some too, on top of a newer master.
 */
export function addsOnlyTo(previous: string, source: string, repo: string): boolean {
  const git = (...args: string[]) => run('git', '-C', repo, ...args);
  const own = git('rev-list', '--first-parent', source, '--not', 'refs/heads/master');
  if (!own) return false;
  const left = own.split('\n').at(-1) + '^';
  return !git('rev-list', '-1', left, '--not', previous);
}

/**
 * The hotfix starts at the version before it. A package of GitHub Actions names the public commit it was built from,
 * whose private source is what the hotfix can start at.
 */
export function checkStart(sha: string, version: string, old: BuildManifest): void {
  const source = snapshotSource(old.build) ?? old.build;
  const args = ['merge-base', '--is-ancestor', source, sha];
  if (spawnSync('git', args, { stdio: ['ignore', 'ignore', 'inherit'] }).status !== 0)
    throw Error(`不是从 ${version} 的来源提交 ${source} 开始的`);
}

/** The scripts of this checkout that make a package, whatever commit it is of: these two and all they import. */
function buildScripts(): string[] {
  const found = new Set([join(import.meta.dirname, 'entitlements.plist')]);
  const visit = (file: string) => {
    if (found.has(file)) return;
    found.add(file);
    for (const [, path] of readFileSync(file, 'utf8').matchAll(/ from '(\.{1,2}\/[^']+)'/g))
      visit(resolve(dirname(file), path));
  };
  for (const name of ['build.ts', 'steps.ts']) visit(join(import.meta.dirname, name));
  const root = resolve(import.meta.dirname, '../..');
  return [...found].map((file) => relative(root, file)).sort();
}

/** What a person has to know: the package is not made the way the commit itself would make it. */
export function scriptChanges(sha: string): string {
  const scripts = buildScripts();
  const changed = run('git', 'diff', '--name-only', sha, '--', ...scripts)
    .split('\n')
    .filter(Boolean);
  if (!changed.length) return '构建脚本和来源提交里的相同';
  return [
    `打包用的是当前检出的构建脚本，和来源提交里的不同的有 ${changed.length} 个，包会带上这些差异：`,
    ' ' + run('git', 'diff', '--stat', sha, '--', ...changed),
    '逐行看：git diff ' + [sha, '--', ...changed].join(' '),
  ].join('\n');
}

/** codesign takes an identity by its hash or by a part of its name, and refuses when two match. */
export function checkIdentity(): void {
  const advice = '。填 security find-identity -v -p codesigning 列出的 SHA-1 或引号里的全名';
  const wanted = process.env.VIBENCH_CODESIGN_IDENTITY;
  if (!wanted) throw Error('没有设 VIBENCH_CODESIGN_IDENTITY，打出的包没有签名' + advice);
  const listed = run('security', 'find-identity', '-v', '-p', 'codesigning').matchAll(/\) ([0-9A-F]{40}) "(.*)"$/gm);
  const hashes = [...listed]
    .filter(([, hash, name]) => hash === wanted.toUpperCase() || name.includes(wanted))
    .map(([, hash]) => hash);
  const count = new Set(hashes).size;
  if (count !== 1)
    throw Error(`钥匙串里有效的身份，对得上 VIBENCH_CODESIGN_IDENTITY 的有 ${count} 个，要正好一个` + advice);
}
