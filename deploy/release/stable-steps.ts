// The steps of a stable release (kb/docs/deployment.md「发布稳定版」), each of which runs on its own:
//   pnpm release step <step> X.Y.Z [--dir DIR]
// No step asks anything. What it needs and what it found is in the candidate's folder (candidate.ts), what is public
// is asked of GitHub and the app site, so a step that is run again does not upload, publish or switch a second time,
// and one that is run too early refuses. GitHub Actions runs them from the public tag; `pnpm release stable` runs
// all of them here (stable.ts).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  checkInstall,
  checkSandbox,
  deployPage,
  isServed,
  openPage,
  switchTo,
  tryInstall,
  type Page,
} from './app-site.ts';
import {
  candidateFiles,
  candidateProblems,
  changes,
  makeCandidate,
  notesFor,
  recentNotes,
  previousFacts,
  readCandidate,
  unpack,
  writeJson,
  type Candidate,
} from './candidate.ts';
import { compareSemver, parseRelease, releaseFileFor, sha256File } from './manifest.ts';
import {
  assets,
  checkTag,
  createDraft,
  current,
  gh,
  isStable,
  priorBuild,
  releaseOf,
  repository,
  releases,
  requireFreeTag,
  stableVersions,
  trialRepository,
  type Release,
} from './published.ts';
import { pnpm, read, run, settled, show } from './shell.ts';
import { releaseSnapshot } from './snapshot.ts';

export const steps = [
  'verify',
  'checks',
  'web',
  'rehearse',
  'accept',
  'draft',
  'upload',
  'digests',
  'public',
  'deploy',
  'external',
] as const;
export type Step = (typeof steps)[number];

export interface StepOptions {
  /** accept: the file with the results of trying the package on a real Mac. */
  accepted?: string;
  /** public, deploy: every check, but nothing is published or switched. */
  dry?: boolean;
  /** public: the last word before it, after the checks. Throws to stop. */
  approve?: () => Promise<void>;
}

interface Context extends StepOptions {
  dir: string;
  candidate: Candidate;
  tag: string;
  files: ReturnType<typeof candidateFiles>;
}
type Result = Record<string, unknown>;

export interface VerifyOptions {
  version: string;
  /** Built from the public tag by `pnpm release build` or its stages, with --channel stable. */
  archive: string;
  dir: string;
  hotfix: boolean;
}

/** The first step: a package built from the public tag becomes the candidate. */
export function verifyTagged({ version, archive, dir, hotfix }: VerifyOptions): Result {
  if (!isStable(version)) throw Error('需要 X.Y.Z 版本号');
  const release = parseRelease(read(releaseFileFor(archive)));
  if (release.channel !== 'stable' || release.version !== version)
    throw Error(
      `${archive} 不是 ${version} 的稳定版包，用 --ref v${version} --version ${version} --channel stable 构建`,
    );
  const build = unpack(archive);
  const problems = candidateProblems(archive, release, build);
  if (problems.length) throw Error(problems.join('\n'));
  checkTag('v' + version, build.build);
  const previous = stableVersions(releases()).find((v) => v !== version);
  if (previous && compareSemver(version, previous) <= 0) throw Error('版本必须高于 ' + previous);
  const old = previous ? priorBuild(previous) : undefined;
  if (old?.build === build.build) throw Error('网页按提交保存，不能复用同一个提交');
  const changelog = run('git', 'show', build.build + ':CHANGELOG.md');
  const candidate = makeCandidate(dir, {
    version,
    archive,
    notes: notesFor(changelog, version),
    recent: recentNotes(changelog, version),
    target: build.build,
    ...(hotfix ? { hotfix: true as const } : {}),
    ...(old ? { previous: previousFacts(previous!, old, build) } : {}),
    compatibility: changes(build, old, hotfix),
  });
  return {
    step: 'verify',
    version,
    dir,
    build: candidate.build,
    contentId: build.contentId,
    sha256: release.sha256,
    previous: previous ?? null,
    compatibility: candidate.compatibility,
    rollbackNeedsSnapshot: !!candidate.previous?.restores?.length,
  };
}

/** Every step after `verify`. */
export async function runStep(
  step: Exclude<Step, 'verify'>,
  dir: string,
  version: string,
  options: StepOptions = {},
): Promise<Result> {
  const candidate = readCandidate(dir, version);
  const context = { ...options, dir, candidate, tag: 'v' + version, files: candidateFiles(dir, candidate) };
  return { step, version, ...(await actions[step](context)) };
}

const actions: Record<Exclude<Step, 'verify'>, (context: Context) => Result | Promise<Result>> = {
  checks,
  web,
  rehearse,
  accept,
  draft,
  upload,
  digests,
  public: publish,
  deploy,
  external,
};

/** A log of deploy_all.sh in which this commit passed the complete hosted checks. */
function deployLog(sha: string): string | undefined {
  const logs = 'tmp/deploy-all';
  if (!existsSync(logs)) return undefined;
  return readdirSync(logs)
    .filter((name) => name.startsWith(sha.slice(0, 9) + '.log.'))
    .map((name) => join(logs, name))
    .find((file) => {
      const log = read(file);
      return ['archiving ' + sha, '构建前检查：pnpm test:hosted', 'Verified: hosted'].every((text) =>
        log.includes(text),
      );
    });
}

function hostedChecks(sha: string, dir: string) {
  const tree = mkdtempSync(join(resolve(dir), 'checks-'));
  run('git', 'worktree', 'add', '--detach', tree, sha);
  try {
    for (const name of ['.pc_env', 'apps/web/.env']) if (existsSync(name)) copyFileSync(name, join(tree, name));
    // Not on the test machine that this repository may name, which its worktrees read as well, and all of it again.
    const env = { ...process.env, VIBENCH_TEST_LOCAL: '1', VIBENCH_TEST_FRESH: '1' };
    for (const args of [['install', '--frozen-lockfile'], ['test:hosted']]) show('pnpm', args, { cwd: tree, env });
  } finally {
    run('git', 'worktree', 'remove', '--force', tree);
  }
}

function checks({ dir, candidate }: Context): Result {
  const file = join(dir, 'checks.json');
  if (existsSync(file)) {
    const done = JSON.parse(read(file));
    if (done.build === candidate.build) return done;
  }
  // A hotfix is not what deploy_all.sh released.
  const log = candidate.hotfix ? undefined : deployLog(candidate.build);
  if (!log) hostedChecks(candidate.build, dir);
  const result = { build: candidate.build, by: log ?? 'pnpm test:hosted' };
  writeJson(file, result);
  return result;
}

/** The page's archive in the candidate's folder, still the one `web` made for these files. */
function builtPage({ dir, candidate, files }: Context): Page {
  const file = join(dir, 'web.json');
  if (!existsSync(file)) throw Error('还没有网页包，先运行 web');
  const { sha256 } = JSON.parse(read(file)) as { sha256: string };
  return openPage(join(dir, 'web.tar'), sha256, candidate.build, files);
}

function web(context: Context): Result {
  const { dir, candidate, files } = context;
  const file = join(dir, 'web.json');
  // Two builds of a page differ in the times in their archive, so the one that is there stays.
  if (!existsSync(file)) {
    const args = ['--ref', candidate.build, '--release', files.manifest, '--install-script', files.script];
    const built = JSON.parse(pnpm('hosted', 'build', '--profile', 'app', ...args));
    copyFileSync(built.archive, join(dir, 'web.tar'));
    writeJson(file, { build: candidate.build, sha256: built.sha256 });
  }
  const { archive, sha256 } = builtPage(context);
  return { build: candidate.build, archive, sha256 };
}

function rehearse(context: Context): Result {
  // The transaction refuses a build it already has, so each rehearsal starts with an empty site.
  const targets = join(process.cwd(), 'tmp/releases/rehearsal');
  mkdirSync(targets, { recursive: true });
  const target = mkdtempSync(join(targets, context.candidate.version + '-'));
  try {
    deployPage(builtPage(context), '--local-target', target);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
  return { contentId: tryInstall(context.dir, context.files, context.files.archive) };
}

/** What has to work on a Mac with the previous version installed (kb/plans/2026-12-17-distribution/publish.md「表一」). */
function acceptRows({ previous }: Pick<Candidate, 'previous'>): Record<string, string> {
  const app = previous?.keepsApp ? '' : '，App 换成了候选包里的那份';
  const phone = previous?.keepsPhone ? '' : '，有关于手机的那句说明';
  return {
    upgrade: 'vibench upgrade --from <候选包>：数据在，服务正常，授权没丢' + app,
    resume: '会话工作中升级：升级后自动接着做',
    rollback: 'vibench rollback 再升级：两次都正常' + phone,
    after: '升级之后：pnpm test status 正常，~/vibench-remote/ 没被动过',
  };
}
/** Lets a row through that did not pass: why, and the Question (`Q289`) in which the user agreed to this one. */
interface Waiver {
  reason: string;
  question: string;
}
interface AcceptedRow {
  check: string;
  passed: boolean;
  waived?: Waiver;
  /** What was seen, or for a waived row what is known without it. */
  evidence: string;
}
interface Accepted {
  version: string;
  sha256: string;
  testedBy: string;
  results: Record<string, AcceptedRow>;
}

/** The file is written by hand: nothing in it has to be of its type. */
function waiverProblems({ passed, waived }: AcceptedRow): string[] {
  if (passed !== false) return ['写了 waived，passed 只能是 false：一行要么通过，要么豁免'];
  const { reason, question } = (waived ?? {}) as Partial<Waiver>;
  const problems: string[] = [];
  if (typeof reason !== 'string' || !reason.trim()) problems.push('的豁免没写理由（waived.reason）');
  if (typeof question !== 'string' || !/^Q[1-9]\d*$/.test(question))
    problems.push('的豁免没写用户在哪个问题里同意的（waived.question，写成 Q289 这样）');
  return problems;
}

export function acceptProblems(
  accepted: Partial<Accepted>,
  candidate: Pick<Candidate, 'version' | 'previous'>,
  sha256: string,
): string[] {
  const problems: string[] = [];
  if (accepted.version !== candidate.version || accepted.sha256 !== sha256) problems.push('验的不是这个候选包');
  if (!accepted.testedBy?.trim()) problems.push('testedBy 没写谁在哪台机器上做的');
  for (const [name, check] of Object.entries(acceptRows(candidate))) {
    const row = accepted.results?.[name];
    const waived = row?.waived !== undefined;
    if (waived) problems.push(...waiverProblems(row).map((problem) => name + ' ' + problem));
    else if (row?.passed !== true) problems.push(name + ' 没有通过（' + check + '）');
    if ((waived || row?.passed === true) && !row.evidence?.trim()) problems.push(name + ' 没写看到了什么');
  }
  return problems;
}

/** Says on stderr which rows go through without having passed, and returns their waivers by name. */
function tellWaived({ results }: Accepted, candidate: Candidate): Record<string, Waiver> {
  const waivers: Record<string, Waiver> = {};
  for (const [name, check] of Object.entries(acceptRows(candidate))) {
    const { waived } = results[name];
    if (!waived) continue;
    waivers[name] = waived;
    console.error(
      '表一有一行没有通过，按豁免放行：' +
        name +
        '（' +
        check +
        '）\n  理由：' +
        waived.reason +
        '\n  用户同意的问题：' +
        waived.question,
    );
  }
  return waivers;
}

function accept({ dir, candidate, files, accepted }: Context): Result {
  const { version } = candidate;
  const sha256 = sha256File(files.archive);
  const kept = join(dir, 'accepted.json');
  const file = accepted ?? (existsSync(kept) ? kept : undefined);
  if (!file) {
    const form = join(dir, 'accept-form.json');
    const results = Object.entries(acceptRows(candidate)).map(([name, check]) => [
      name,
      { check, passed: false, evidence: '' },
    ]);
    if (!existsSync(form)) writeJson(form, { version, sha256, testedBy: '', results: Object.fromEntries(results) });
    throw Error(
      '缺少表一的结果，--yes 不能跳过表一。把 ' +
        files.archive +
        ' 和同名 .release.json 复制到测试机长期账号，在所在目录执行 vibench upgrade --from <包>，按表一做完，把结果填进 ' +
        form +
        '，再用 --accepted 传入',
    );
  }
  const text = read(file);
  const results = JSON.parse(text) as Accepted;
  const problems = acceptProblems(results, candidate, sha256);
  if (problems.length) throw Error('表一的结果 ' + file + ' 不能用\n' + problems.map((p) => '- ' + p).join('\n'));
  writeFileSync(kept, text);
  const waived = tellWaived(results, candidate);
  return { testedBy: results.testedBy, sha256, ...(Object.keys(waived).length ? { waived } : {}) };
}

/** The Release is still of its commit: a tag is on it, or, before the emergency path makes the tag, its name is free. */
function checkCommit({ candidate, tag }: Context, isPublic: boolean) {
  const { build, target, tree } = candidate;
  if (!target) throw Error('公开快照还没有推送');
  if (tree) {
    const now = releaseSnapshot(build);
    if (now.target !== target || now.tree !== tree) throw Error('公开快照已变化');
  }
  if (tree && !isPublic) requireFreeTag(tag);
  else checkTag(tag, target);
}

/** With a tag the target of its Release means nothing to GitHub: the tag is what checkCommit looks at. */
function ownRelease({ candidate, tag }: Context, release = releaseOf(tag)): Release {
  if (!release || release.prerelease) throw Error('找不到可发布的 ' + tag);
  if (candidate.tree && release.target_commitish !== candidate.target) throw Error('Release 目标与公开快照不符');
  return release;
}

/** A private source's tag is made by GitHub when the Release goes public; a public one has its tag already. */
const tagArgs = ({ tree, target }: Candidate) => (tree ? ['--target', target] : ['--verify-tag']);

/** The list can lag a write by several seconds. Only a successful read can establish absence. */
function afterCreate(tag: string): Release | undefined {
  for (const seconds of [0, 2, 4, 8, 16]) {
    if (seconds) run('sleep', String(seconds));
    const release = releaseOf(tag);
    if (release) return release;
  }
}

function draft(context: Context): Result {
  const { candidate, tag, files } = context;
  let release = releaseOf(tag);
  const limit = 3;
  for (let attempt = 1; !release; attempt++) {
    checkCommit(context, false);
    const { notes } = parseRelease(read(files.manifest));
    const result = createDraft(tag, tagArgs(candidate), notes ?? '');
    if (result === 'unknown') console.error(`建 ${tag} 草稿时断线，正在核对 GitHub 上有没有这一版。`);
    release = afterCreate(tag);
    if (result === 'created') {
      if (release) return { created: true };
      throw Error(
        `草稿已经建好，但半分钟后 GitHub 的列表里还查不到。在 https://github.com/${repository}/releases 看到它之后再重跑，早了会建出第二份`,
      );
    }
    if (!release && attempt === limit)
      throw Error(`试了 ${limit} 次，仍然查不到 ${tag} 的草稿或公开版本。网络恢复后重跑同一条命令。`);
  }
  checkCommit(context, !ownRelease(context, release).draft);
  return { created: false };
}

function upload(context: Context): Result {
  const uploaded = assets(ownRelease(context), context.files.uploads, true);
  if (uploaded.length) settled(() => digests(context));
  return { uploaded };
}

function digests(context: Context): Result {
  assets(ownRelease(context), context.files.uploads, false);
  return { files: context.candidate.files };
}

/** The app site is where this version comes after: at the one it was compared with, or already at this one. */
function checkApp({ previous, version }: Candidate) {
  if (!previous) return;
  const app = current();
  if (app.version !== version && app.contentId !== previous.contentId)
    throw Error('app 站是 ' + app.version + '，不是上一个稳定版 ' + previous.version);
}

async function publish(context: Context): Promise<Result> {
  const { candidate, tag, dry, approve } = context;
  const release = ownRelease(context);
  assets(release, context.files.uploads, false);
  checkApp(candidate);
  console.error('请先核对沙箱响应头。如需应用 role，由 deploy 会话经用户确认后操作。');
  checkSandbox(builtPage(context));
  if (!dry) await approve?.();
  checkCommit(context, !release.draft);
  if (dry || !release.draft) return { published: false, public: !release.draft };
  gh('edit', tag, '--draft=false', ...tagArgs(candidate));
  settled(() => {
    if (ownRelease(context).draft) throw Error(tag + ' 已经公开，但半分钟后 GitHub 的列表里还是草稿。等它变了再接着做');
  });
  return { published: true, public: true };
}

function deploy(context: Context): Result {
  const { candidate, tag, dry } = context;
  if (trialRepository) throw Error('VIBENCH_RELEASE_REPO 只用来试跑到公开为止，不能切真实的 app 站');
  const release = ownRelease(context);
  assets(release, context.files.uploads, false);
  if (release.draft) throw Error('GitHub 尚未公开 ' + tag);
  checkCommit(context, true);
  const page = builtPage(context);
  if (isServed(page)) return { switched: false, live: true };
  checkApp(candidate);
  if (dry) return { switched: false, live: false };
  switchTo(page);
  return { switched: true, live: true };
}

function external(context: Context): Result {
  console.error('若安装地址或脚本未就绪，请在站点部署正确跳转后重跑，不会重复切站。');
  return { contentId: checkInstall(context.dir, context.files) };
}
