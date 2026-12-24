// pnpm release stable | withdraw (kb/docs/deployment.md「急修」「撤回」): a hotfix made on this Mac. `pnpm release public`
// makes every other version public. It promotes the signed package live is running, or builds a hotfix, and then runs the
// steps of stable-steps.ts after each other; state.json says how far it got. What only this source of the package
// needs is here: live's version and files, and the public snapshot of the private commit.
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { switchBack } from './app-site.ts';
import {
  candidateProblems,
  changes,
  devicesIn,
  makeCandidate,
  notesFor,
  recentNotes,
  previousFacts,
  readCandidate,
  unpack,
  writeJson,
} from './candidate.ts';
import { platformsOf, type DevicePlatform } from './devices.ts';
import { checkIdentity, checkStart, compatibilityAt, scriptChanges } from './hotfix.ts';
import { INTEL } from './try-programs.ts';
import {
  archiveName,
  compareSemver,
  parseBuild,
  parseRelease,
  releaseFileFor,
} from './manifest.ts';
import {
  checkTag,
  current,
  gh,
  isStable,
  priorBuild,
  priorRelease,
  releaseOf,
  releases,
  repository,
  requireFreeTag,
  stableVersions,
  trialRepository,
  type PriorBuild,
  type Release,
} from './published.ts';
import { look, pnpm, read, run, Unreachable } from './shell.ts';
import { keepSource, releaseSnapshot, sourceTag } from './snapshot.ts';
import { runStep, steps, type Step } from './stable-steps.ts';

/** How far `stable` got, and with what. */
export interface State {
  done?: Step;
  source?: string;
  previous?: string;
}
const devicesLine = (platforms: DevicePlatform[]) =>
  platforms.length
    ? '设备程序 ' +
      platforms.join('、') +
      (platforms.includes(INTEL) ? '' : '。这一版没有 Intel Mac 的，主机装了它就不能再接入新的 Intel Mac')
    : '设备程序不在包里，由 GitHub 在公开后打';

export async function publish(state: State, save: (s: State) => void, execute: (step: Step) => Promise<void>) {
  for (const step of steps.slice(state.done ? steps.indexOf(state.done) + 1 : 0)) {
    console.error('执行 ' + step);
    await execute(step);
    state.done = step;
    save(state);
  }
}

export function withdraw(
  version: string,
  versions: string[],
  rollback: (v: string) => void,
  hide: (v: string) => void,
) {
  if (versions[0] !== version || !versions[1]) throw Error('只能撤回最新稳定版，且必须有上一个稳定版');
  rollback(versions[1]);
  hide(version);
}

async function confirm(prompt: string) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (!process.stdin.isTTY || (await rl.question(prompt + ' [yes] ')) !== 'yes')
      throw Error('尚未确认，重新运行可继续');
  } finally {
    rl.close();
  }
}

export interface StableOptions {
  /** A hotfix's branch; without it the package is the one live is running. */
  ref?: string;
  dry: boolean;
  yes: boolean;
  /** The file with the results on a real Mac, for the step `accept`. */
  accepted?: string;
}

export async function stable(command: 'stable' | 'withdraw', version: string, options: StableOptions) {
  const { ref, dry, yes, accepted } = options;
  if (!isStable(version)) throw Error('需要 X.Y.Z 版本号');
  if (trialRepository) throw Error('VIBENCH_RELEASE_REPO 只用于单独运行的步骤');
  const tag = 'v' + version;
  const dir = join(process.cwd(), 'tmp/release', version);
  const checkpoint = join(dir, 'state.json');
  const state: State = existsSync(checkpoint) ? JSON.parse(read(checkpoint)) : {};
  const errors: string[] = [];
  function check(label: string, action: () => void) {
    try {
      action();
    } catch (e) {
      // Whatever is compared with something not read would be reported as wrong too.
      if (e instanceof Unreachable) throw e;
      errors.push(label + ' ' + (e instanceof Error ? e.message : String(e)).split('\n')[0]);
    }
  }
  let all: Release[] = [];
  check('GitHub', () => {
    look('gh', 'auth', 'status', '--active', '--hostname', 'github.com');
    if (look('gh', 'repo', 'view', repository, '--json', 'visibility', '--jq', '.visibility') !== 'PUBLIC')
      throw Error(repository + ' 尚未公开');
    all = releases();
  });
  if (errors.length) throw Error(errors.join('\n'));
  const versions = stableVersions(all);
  if (command === 'withdraw') {
    // GitHub's half can be done on GitHub too, before this one: the version is no stable one any more then.
    const own = releaseOf(tag, all);
    const hidden = !!own && !own.draft && own.prerelease;
    withdraw(
      version,
      hidden ? [version, ...versions].sort((a, b) => compareSemver(b, a)) : versions,
      (previous) => {
        const target = priorRelease(previous);
        const app = current();
        if (app.version === version) switchBack(target.build);
        else if (app.version !== previous) throw Error('app 站不是要撤回的版本');
        if (current().contentId !== target.contentId) throw Error('回滚后 app 清单不符');
      },
      () => void (hidden || gh('edit', tag, '--prerelease')),
    );
    console.log('已撤回 ' + version + '，app 恢复到 ' + versions[1]);
    return;
  }
  const changelog = read('CHANGELOG.md');
  const notes = notesFor(changelog, version);
  const bin = join(homedir(), '.vibench/bin/vibench');
  const live = ref ? undefined : JSON.parse(run(bin, 'status', '--json'));
  const sha: string = ref ? run('git', 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}') : live.build;
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('来源提交无效');
  console.log((dry ? '预演 ' : '发布 ') + tag + ' ← ' + sha + ' ' + (ref ?? live.version) + '\n' + notes);
  console.log(
    '验包 → 托管检查 → 构建 app → 本机演练 → 表一确认 → GitHub 草稿、上传和摘要核对 → 核对线上沙箱 CSP → 公开标签和发布包 → 更新 app → 核对安装跳转和脚本内容 → 外部安装',
  );
  let target = '',
    tree = '';
  check('公开来源', () => {
    ({ target, tree } = releaseSnapshot(sha));
  });
  const existing = releaseOf(tag, all);
  check('标签核对', () => (existing && !existing.draft ? checkTag(tag, target) : requireFreeTag(tag)));
  if (existing && (!state.done || existing.prerelease || existing.target_commitish !== target))
    errors.push('不能覆盖已有 Release');
  const previous = versions.find((v) => v !== version);
  if (previous && compareSemver(version, previous) <= 0) errors.push('版本必须高于 ' + previous);
  if (state.done && state.previous !== previous) errors.push('上一个稳定版已变更');
  let old: PriorBuild | undefined;
  if (previous)
    check('上一个稳定版', () => {
      old = priorBuild(previous);
      const app = current();
      if (app.contentId !== old.contentId && !(existing && !existing.draft && app.version === version))
        throw Error('app 与上一个稳定版不一致');
      if (old.build === sha) throw Error('网页按提交保存，不能复用同一个提交');
    });
  if (ref) {
    if (!previous || version.split('.').slice(0, 2).join('.') !== previous.split('.').slice(0, 2).join('.'))
      errors.push('急修必须来自上一稳定版的同一系列');
    if (old)
      check('急修来源', () => {
        checkStart(sha, previous!, old!);
        console.log(changes(compatibilityAt(sha), old, true));
      });
  }
  const sourceDir = ref ? join(dir, 'source') : join(process.cwd(), 'tmp/releases/vibench');
  const source = join(sourceDir, archiveName(ref ? version : live.version));
  if (ref && !existsSync(releaseFileFor(source))) {
    check('签名身份', checkIdentity);
    check('构建脚本', () => console.log(scriptChanges(sha)));
    if (dry || errors.length) {
      console.log('急修将另行构建并比较接口、隧道、协议、迁移，运行完整托管检查');
      if (errors.length) throw Error(errors.join('\n'));
      return;
    }
    pnpm('release', 'build', '--ref', sha, '--version', version, '--out', sourceDir);
  }
  const original = parseRelease(read(releaseFileFor(source)));
  if (live) {
    const installed = parseRelease(read(join(live.home, 'current/release.json')));
    if (installed.sha256 !== original.sha256 || installed.version !== live.version || installed.build !== sha)
      errors.push('live 安装清单与来源包的版本、提交或 SHA-256 不一致');
  }
  const build = unpack(source);
  if (original.build !== sha || original.version !== (ref ? version : live.version))
    errors.push('来源包版本或提交不符');
  errors.push(
    ...candidateProblems(
      source,
      original,
      build,
      live ? parseBuild(read(join(live.home, 'current/build.json'))) : undefined,
    ),
  );
  console.log('SHA-256 ' + original.sha256);
  check('设备程序', () => console.log(devicesLine(platformsOf(devicesIn(source, build)))));
  let compatibility = '';
  check('兼容性', () => {
    compatibility = changes(build, old, !!ref);
    console.log(compatibility);
  });
  const key = JSON.stringify({ sha, target, tree, sha256: original.sha256, notes, ref });
  if ((state.done || state.source) && state.source !== key) errors.push('断点与来源、公开快照或说明不一致');
  if (errors.length) throw Error('发布条件未满足\n' + errors.join('\n'));
  if (dry) return;
  mkdirSync(dir, { recursive: true });
  state.source = key;
  state.previous = previous;
  if (state.done) readCandidate(dir, version);
  await publish(
    state,
    (s) => writeJson(checkpoint, s),
    async (step) => {
      if (step === 'verify')
        makeCandidate(dir, {
          version,
          archive: source,
          notes,
          recent: recentNotes(changelog, version),
          target,
          tree,
          ...(ref ? { hotfix: true as const } : { promotedFrom: original.version }),
          ...(old ? { previous: previousFacts(previous!, old, build) } : {}),
          compatibility,
        });
      else
        await runStep(step, dir, version, {
          accepted,
          approve: yes ? undefined : () => confirm('确认推送 ' + tag + '、公开 GitHub Release 并更新 app 站？'),
        });
      // Public now, and no branch has to keep the commit: a hotfix's goes away with its own.
      if (step === 'public') keepSource(version, sha);
    },
  );
  console.log(
    '已核对 ' +
      tag +
      '。更新中转稳定版样例，' +
      (ref ? `把 ${sourceTag(version)} 推到私有仓库后清理急修分支` : '递增 CLI 次版本') +
      '，全新账号表二通过后再通知受邀者。',
  );
}
