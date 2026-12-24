// node deploy/release/ci/settings.ts [--apply]: the settings of the public repository that the release workflow counts
// on (kb/docs/deployment.md「自动发布」). Without --apply it only reads and says what is different; with it, what is
// different is set, so running it again changes nothing. Runs on the maintainer's machine with their `gh`, never in a
// workflow. VIBENCH_RELEASE_REPO=owner/name is another repository to try it on. It writes no secret: that is
// signing-secret.ts.
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { repository } from '../published.ts';

/** A call to `repos/<repository>/<path>`. A GET of something that is not there gives undefined. */
export type Api = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: object) => any;

export interface Setting {
  name: string;
  /** What is not as it should be, for a person. */
  differences(api: Api): string[];
  apply(api: Api): void;
}

/** The only tags that are releases. Both environments and the tag rules go by it. */
const TAGS = 'v*';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A deployment environment only runs of a version tag get, with the approval of `reviewers` when there are any. */
export function environment(name: string, reviewers: number[]): Setting {
  const path = 'environments/' + name;
  const policies = (api: Api): { id: number; name: string; type: string }[] =>
    api('GET', path + '/deployment-branch-policies').branch_policies;
  const wanted = ({ name: pattern, type }: { name: string; type: string }) => pattern === TAGS && type === 'tag';
  return {
    name: `环境 ${name}`,
    differences(api) {
      const now = api('GET', path);
      if (!now) return ['还没有'];
      const found: string[] = [];
      const rule = now.protection_rules.find((entry: { type: string }) => entry.type === 'required_reviewers');
      const ids = (rule?.reviewers ?? []).map((entry: { reviewer: { id: number } }) => entry.reviewer.id);
      if (!same(ids, reviewers))
        found.push(`批准人是 ${ids.join('、') || '（没有）'}，应为 ${reviewers.join('、') || '（没有）'}`);
      // The tag is pushed by the one who approves.
      if (rule?.prevent_self_review) found.push('禁止了自己批准自己触发的运行');
      if (!now.deployment_branch_policy?.custom_branch_policies) return [...found, '没有限制哪些标签能用'];
      const rules = policies(api);
      if (!rules.some(wanted)) found.push(`标签 ${TAGS} 不能用`);
      for (const other of rules.filter((entry) => !wanted(entry)))
        found.push(`${other.type === 'tag' ? '标签' : '分支'} ${other.name} 也能用`);
      return found;
    },
    apply(api) {
      api('PUT', path, {
        wait_timer: 0,
        prevent_self_review: false,
        reviewers: reviewers.map((id) => ({ type: 'User', id })),
        deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
      });
      const rules = policies(api);
      for (const other of rules.filter((entry) => !wanted(entry)))
        api('DELETE', `${path}/deployment-branch-policies/${other.id}`);
      if (!rules.some(wanted)) api('POST', path + '/deployment-branch-policies', { name: TAGS, type: 'tag' });
    },
  };
}

/** Only `user` can make, move or delete a version tag. */
export function tagRules(user: number): Setting {
  const wanted = {
    name: 'Version tags',
    target: 'tag',
    enforcement: 'active',
    bypass_actors: [{ actor_id: user, actor_type: 'User', bypass_mode: 'always' }],
    conditions: { ref_name: { include: ['refs/tags/' + TAGS], exclude: [] } },
    rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }],
  };
  const find = (api: Api) => {
    const listed = api('GET', 'rulesets?per_page=100').find((entry: { name: string }) => entry.name === wanted.name);
    return listed && api('GET', 'rulesets/' + listed.id);
  };
  const types = (ruleset: { rules: { type: string }[] }) => ruleset.rules.map((rule) => rule.type).sort();
  return {
    name: `标签规则 ${TAGS}`,
    differences(api) {
      const now = find(api);
      if (!now) return ['还没有'];
      const parts: [string, unknown, unknown][] = [
        ['对象', now.target, wanted.target],
        ['是否生效', now.enforcement, wanted.enforcement],
        ['能绕过的人', now.bypass_actors, wanted.bypass_actors],
        ['标签范围', now.conditions?.ref_name, wanted.conditions.ref_name],
        ['限制的操作', types(now), types(wanted)],
      ];
      return parts
        .filter(([, actual, expected]) => !same(sorted(actual), sorted(expected)))
        .map(([part, actual]) => `${part}不对：${JSON.stringify(actual)}`);
    },
    apply(api) {
      const now = find(api);
      if (now) api('PUT', 'rulesets/' + now.id, wanted);
      else api('POST', 'rulesets', wanted);
    },
  };
}

/** Objects with their keys in one order: GitHub answers in its own. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, inner]) => [key, sorted(inner)]),
  );
}

/**
 * Off: a version is public with the package for Apple Silicon alone, and GitHub adds the programs for other platforms to
 * the same Release afterwards (devices.yml), which it refuses for a locked one. The price is that whoever can write to
 * the repository can replace a public file. The package is safe from that: `vibench upgrade` and the install script
 * compare it with the checksum on the app site. Releases that were locked before stay locked.
 */
export const openReleases: Setting = {
  name: '公开后不锁定 Release',
  differences: (api) =>
    api('GET', 'immutable-releases')?.enabled ? ['锁定开着，公开以后就不能再附加其他平台的程序'] : [],
  apply: (api) => void api('DELETE', 'immutable-releases'),
};

export const settingsFor = (owner: number): Setting[] => [
  environment('signing', []),
  environment('production', [owner]),
  tagRules(owner),
  openReleases,
];

/** Returns whether everything is as it should be, at the end. */
export function settle(settings: Setting[], api: Api, apply: boolean, log: (line: string) => void): boolean {
  let right = true;
  for (const setting of settings) {
    let found = setting.differences(api);
    if (found.length && apply) {
      log(`改 ${setting.name}：${found.join('；')}`);
      setting.apply(api);
      found = setting.differences(api);
    }
    log(`${found.length ? '不对' : '正确'} ${setting.name}${found.length ? '：' + found.join('；') : ''}`);
    right &&= !found.length;
  }
  return right;
}

export const github: Api = (method, path, body) => {
  const args = ['api', '--method', method, `repos/${repository}${path && '/' + path}`];
  const input = body && JSON.stringify(body);
  const result = spawnSync('gh', input ? [...args, '--input', '-'] : args, { input, encoding: 'utf8' });
  if (method === 'GET' && result.status !== 0 && result.stderr.includes('(HTTP 404)')) return undefined;
  if (result.status !== 0) throw Error(`${method} ${path} 失败：${result.stderr.trim() || result.error}`);
  return result.stdout.trim() ? JSON.parse(result.stdout) : undefined;
};

function main(): void {
  const { values } = parseArgs({ options: { apply: { type: 'boolean' } } });
  const repo = github('GET', '');
  if (repo.visibility !== 'public') throw Error(`${repository} 不是公开仓库，环境的批准和标签限制在那里不起作用`);
  if (repo.owner.type !== 'User') throw Error(`${repository} 的所有者不是个人账号，批准人要另外指定`);
  console.log(`${repository}，批准人是 ${repo.owner.login}（${repo.owner.id}）`);
  const right = settle(settingsFor(repo.owner.id), github, !!values.apply, console.log);
  const { secrets } = github('GET', 'environments/signing/secrets') ?? { secrets: [] };
  for (const { name, updated_at } of secrets) console.log(`signing 里有 ${name}，${updated_at} 写入`);
  if (right) return;
  if (!values.apply) console.log('加 --apply 改成上面说的样子');
  process.exitCode = 1;
}

if (import.meta.main)
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
