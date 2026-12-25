// pnpm release public X.Y.Z --confirm TREE [--before-live [--package TAR]] (kb/docs/deployment.md「公开」): makes the
// version live is running the one everybody gets, from the same package. deploy_all.sh runs it twice: before
// it upgrades live for what needs nothing public, and after it for the rest. It never touches live. Run again, it goes
// on after the last finished step (state.json); a step that was cut short asks GitHub and the app site what is there
// already (stable-steps.ts), so nothing is pushed, uploaded, published or switched twice.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { publishSnapshot, short, snapshotOf } from '../../scripts/public-snapshot/publish.ts';
import { fetchPublic, snapshotSource } from '../../scripts/public-snapshot/tree.ts';
import {
  candidateFiles,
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
import { liveStatus } from './live.ts';
import { releaseLock } from './lock.ts';
import { archiveName, compareSemver, parseRelease, releaseFileFor, sha256File } from './manifest.ts';
import { current, gh, isStable, priorBuild, releases, stableVersions, trialRepository } from './published.ts';
import { ask, read, run } from './shell.ts';
import { releaseSnapshot, sourceTag } from './snapshot.ts';
import { runStep } from './stable-steps.ts';
import { NotAnnounced, publishWebsite } from './website.ts';

/** In order, and what each is called when the release stops there. */
export const titles = {
  verify: '核对安装包',
  checks: '托管检查',
  web: '构建手机网页',
  rehearse: '在本机演练安装和切站',
  snapshot: '推送公开快照',
  draft: '建 GitHub 草稿',
  upload: '上传附件',
  digests: '核对附件摘要',
  public: '公开 GitHub Release',
  deploy: '切换手机网页（app 站）',
  external: '从官网地址真实安装一次',
  source: '把来源标签推到私有仓库',
  website: '发布官网',
  cleanup: '清理大文件',
} as const;
type Step = keyof typeof titles;
export const order = Object.keys(titles) as Step[];
const beforeLive = order.slice(0, order.indexOf('snapshot'));
/** A trial repository has neither an app site nor a website. */
const onTrial = order.slice(0, order.indexOf('public') + 1);

export interface State {
  /** The private commit, the package and the public tree this folder is about. */
  source?: string;
  sha256?: string;
  tree?: string;
  /** The version everybody has until the app site is switched. */
  previous?: string;
  done?: Step;
  /** Why the version was not announced on Discord when it was made public. */
  unannounced?: string;
}

export interface PublicOptions {
  version: string;
  /** The first twelve characters of the public tree, as whoever read it confirmed. */
  confirm: string;
  /** Only the steps that change nothing online and need no upgraded live. */
  beforeLive: boolean;
  /** The package, for the first run. */
  archive?: string;
}

const folderOf = (version: string) => join(process.cwd(), 'tmp/release', version);
/** Where `pnpm release prepare` leaves the snapshot for its reader. */
export const snapshotDir = (version: string) => join(folderOf(version), 'snapshot');

const reached = ({ done }: State, step: Step) => !!done && order.indexOf(done) >= order.indexOf(step);

/** What is wrong with live as the source of this release: another version or package, or not healthy. */
function liveProblems({ version, build }: Candidate, sha256: string): string[] {
  const live = liveStatus();
  if (live.version !== version || live.build !== build) return [`本机是 ${live.version}（${live.build}）`];
  const installed = parseRelease(read(join(live.home, 'current/release.json')));
  if (installed.sha256 !== sha256) return ['本机装的包和要公开的不是同一份'];
  const problems = ['server', 'dispatcher']
    .filter((name) => live.services?.[name]?.state !== 'running')
    .map((name) => `${name} 服务没有在运行（${live.services?.[name]?.state}）`);
  if (live.server?.version !== version) problems.push('主服务没有应答：' + (live.server?.version ?? live.server?.error));
  if (!live.server?.devices?.some((device) => device.online && device.version === version)) problems.push('本机设备没有上线');
  return problems;
}

function problemsNow(candidate: Candidate, sha256: string): string[] {
  try {
    return liveProblems(candidate, sha256);
  } catch (error) {
    return [(error as Error).message];
  }
}

/** Throws unless live is this very package and healthy, for which it gets a minute: it may just have been upgraded. */
function checkLive(candidate: Candidate, sha256: string): void {
  if (trialRepository) return console.error('试跑用的仓库：不核对本机在跑的版本');
  for (let tries = 1; ; tries++) {
    const problems = problemsNow(candidate, sha256);
    if (!problems.length) return;
    if (tries === 12) throw Error(`本机不是正常运行的 ${candidate.version}：${problems.join('；')}`);
    run('sleep', '5');
  }
}

/** The version before this one: what the app site serves, also when GitHub is ahead of it after a release cut short. */
function previousVersion(version: string): string | undefined {
  const known = stableVersions(releases());
  const newer = known.filter((each) => compareSemver(each, version) > 0);
  if (newer.length) throw Error('GitHub 上已经公开了更高的 ' + newer[0]);
  const previous = trialRepository ? known.find((each) => each !== version) : current().version;
  if (previous && compareSemver(version, previous) <= 0) throw Error(`版本必须高于用户现在的 ${previous}`);
  return previous;
}

/** The candidate from the package that live runs, or is about to. */
function verify(dir: string, { version, archive }: PublicOptions, state: State): void {
  const { source, tree } = state;
  const from = archive ?? join('tmp/releases/vibench', archiveName(version));
  if (!existsSync(from)) throw Error('没有 ' + version + ' 的安装包 ' + from);
  const release = parseRelease(read(releaseFileFor(from)));
  const build = unpack(from);
  if (release.channel !== 'stable' || release.version !== version || release.build !== source)
    throw Error(`${from} 不是从 ${sourceTag(version)} 打的 ${version} 稳定版包`);
  const previous = previousVersion(version);
  state.previous = previous;
  const old = previous ? priorBuild(previous) : undefined;
  const compatibility = changes(build, old, false);
  console.error(compatibility);
  const changelog = run('git', 'show', source + ':CHANGELOG.md');
  makeCandidate(dir, {
    version,
    archive: from,
    notes: notesFor(changelog, version),
    recent: recentNotes(changelog, version),
    target: '',
    tree,
    ...(old ? { previous: previousFacts(previous!, old, build) } : {}),
    compatibility,
  });
  // What the next version is compared with, once the package is gone from here.
  writeJson(join(dir, 'build.json'), build);
  state.sha256 = release.sha256;
}

/** Pushes the snapshot unless this source has one already, and writes its commit into the candidate. */
function pushSnapshot(dir: string, version: string, source: string, confirm: string): void {
  const there = snapshotOf(source, ask(() => fetchPublic(true)));
  if (!there) publishSnapshot({ source, confirm, dir: snapshotDir(version) });
  const { target, tree } = releaseSnapshot(source);
  if (short(tree) !== confirm) throw Error('公开的快照不是确认过的那棵树');
  writeJson(join(dir, 'candidate.json'), { ...readCandidate(dir, version), target });
}

const hasTag = (version: string) => !!run('git', 'tag', '--list', sourceTag(version));

/** A draft of ours that never went public makes way for this version. One without a source tag is somebody else's. */
function dropOlderDrafts(version: string): void {
  for (const { draft, tag_name: tag } of releases()) {
    const other = tag.replace(/^v/, '');
    if (!draft || !isStable(other) || compareSemver(other, version) >= 0 || !hasTag(other)) continue;
    gh('delete', tag, '--yes');
    removeLarge(other);
    console.error(`删掉了没有公开过的草稿 ${tag}，由 ${version} 取代`);
  }
}

/** Removes the files GitHub has, or never will. What says what they were stays. */
function removeLarge(version: string): void {
  const dir = folderOf(version);
  if (!existsSync(join(dir, 'candidate.json'))) return;
  const { archive, programs } = candidateFiles(dir, JSON.parse(read(join(dir, 'candidate.json'))) as Candidate);
  for (const path of [archive, releaseFileFor(archive), ...programs, join(dir, 'web.tar'), snapshotDir(version)])
    rmSync(path, { recursive: true, force: true });
}

/** Whether the website of this version is another one than people see now. */
function websiteChanged({ previous }: Candidate, source: string): boolean {
  if (!previous) return true;
  const { build } = priorBuild(previous.version);
  const before = snapshotSource(build) ?? build;
  return !!run('git', 'diff', '--name-only', before, source, '--', 'landing-design');
}

/**
 * Publishes the website, by which every version is announced on Discord, also when nothing in the website is new.
 * Everybody has the version by then: an announcement that does not get out holds nothing up, a new website does.
 */
function website(candidate: Candidate, state: State): void {
  delete state.unannounced;
  try {
    publishWebsite(candidate.version, candidate.target);
  } catch (error) {
    if (!(error instanceof NotAnnounced) && websiteChanged(candidate, state.source!)) throw error;
    state.unannounced = (error as Error).message.trim().replaceAll(/\s*\n\s*/g, ' ');
    console.error('Discord 公告没有确认发出：' + state.unannounced);
  }
}

async function execute(step: Step, dir: string, options: PublicOptions, state: State): Promise<void> {
  const { version, confirm } = options;
  const { source } = state as Required<State>;
  if (step === 'verify') verify(dir, options, state);
  else if (step === 'snapshot') pushSnapshot(dir, version, source, confirm);
  else if (step === 'source') run('git', 'push', '--no-follow-tags', 'origin', 'refs/tags/' + sourceTag(version));
  else if (step === 'website') website(readCandidate(dir, version), state);
  else if (step === 'cleanup') removeLarge(version);
  else {
    if (step === 'draft') dropOlderDrafts(version);
    const candidate = readCandidate(dir, version);
    await runStep(step, dir, version, { approve: async () => checkLive(candidate, state.sha256!) });
  }
}

/** Where the release stands after `error`, and how to go on: the last lines of the log. */
function stopped(error: Error, step: Step | 'live', state: State, { version, confirm }: PublicOptions): Error {
  const reason = error.message.trim();
  if (step === 'live' && !reached(state, 'snapshot')) return Error(`${reason}\n没有公开 ${version}：本机没有在正常运行这一版`);
  const now = !reached(state, 'deploy')
    ? `本机已是 ${version}，用户还是${state.previous ? ' ' + state.previous : '上一版'}`
    : reached(state, 'external')
      ? `${version} 已公开，本机、GitHub、手机网页一致，还有一步没做完`
      : `${version} 已公开，手机网页已经切换，还没有从外面装成功过`;
  const at = step === 'live' ? '核对本机' : titles[step];
  return Error(`${reason}\n${now}。停在「${at}」。接着做：pnpm release public ${version} --confirm ${confirm}`);
}

function readState(dir: string): State {
  const file = join(dir, 'state.json');
  return existsSync(file) ? (JSON.parse(read(file)) as State) : {};
}

/** The private commit of the version and the tree `prepare` made of it; refuses another one than was confirmed. */
function confirmed(dir: string, { version, confirm }: PublicOptions, state: State): void {
  if (!hasTag(version)) throw Error(`没有标签 ${sourceTag(version)}，先运行 pnpm release prepare`);
  const source = run('git', 'rev-parse', sourceTag(version) + '^{commit}');
  if (!state.tree) {
    const file = join(snapshotDir(version), 'prepared.json');
    if (!existsSync(file)) throw Error(`${version} 还没有准备过，先运行 pnpm release prepare`);
    const prepared = JSON.parse(read(file)) as { source: string; tree: string };
    if (prepared.source !== source) throw Error(`准备好的快照不是 ${sourceTag(version)} 的，重新运行 pnpm release prepare`);
    Object.assign(state, { source, tree: prepared.tree });
  }
  if (state.source !== source) throw Error(`${dir} 里是另一个提交 ${state.source} 的发布，${sourceTag(version)} 指向 ${source}`);
  if (short(state.tree!) !== confirm)
    throw Error(`--confirm ${confirm} 不是 ${version} 准备好的那棵树 ${short(state.tree!)}`);
}

const silence = ({ unannounced }: State) =>
  unannounced ? `。Discord 公告没有确认发出：${unannounced} 。补法见 kb/docs/deployment.md「Discord 公告」` : '';

async function publicSteps(options: PublicOptions): Promise<void> {
  const { version } = options;
  const dir = folderOf(version);
  const state = readState(dir);
  confirmed(dir, options, state);
  const steps = options.beforeLive ? beforeLive : trialRepository ? onTrial : order;
  const left = steps.filter((step) => !reached(state, step));
  mkdirSync(dir, { recursive: true });
  let at: Step | 'live' = 'live';
  try {
    for (const step of left) {
      // Once GitHub has it, live may go on to the next version.
      if (step === 'snapshot') checkLive(readCandidate(dir, version), state.sha256!);
      at = step;
      const started = Date.now();
      console.error('执行：' + titles[step]);
      await execute(step, dir, options, state);
      state.done = step;
      writeJson(join(dir, 'state.json'), state);
      console.error(`完成：${titles[step]}，${Math.round((Date.now() - started) / 1000)} 秒`);
      at = 'live';
    }
  } catch (error) {
    if (options.beforeLive) throw error;
    throw stopped(error as Error, at, state, options);
  }
  if (options.beforeLive) console.log(`${version} 的安装包和手机网页已备好，本机演练通过，还没有公开任何东西`);
  else if (trialRepository) console.log(`${version} 在试跑的仓库 ${trialRepository} 上已公开，到此为止`);
  else console.log(`${version} 已公开，本机、GitHub、手机网页一致${silence(state)}`);
}

export async function releasePublic(options: PublicOptions): Promise<void> {
  const { version, confirm } = options;
  if (!isStable(version)) throw Error('需要 X.Y.Z 版本号');
  if (!/^[a-f0-9]{12}$/.test(confirm)) throw Error('--confirm 是 pnpm release prepare 打印的树的前 12 位');
  const commit = hasTag(version) ? run('git', 'rev-parse', sourceTag(version) + '^{commit}') : '';
  await releaseLock().hold('pnpm release public ' + version, commit, () => publicSteps(options));
}
