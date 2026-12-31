// pnpm release prepare [--ref COMMIT] [--notes FILE] [--minor] (kb/docs/deployment.md「准备」): everything before the
// user is asked once. It picks the version number, makes the version commit and its public snapshot, looks for all that
// would stop the release later and says all of it at once. What is online is only read. The commit gets its place on
// master and its tag source/vX.Y.Z only when nothing is in the way; until then nothing of it is to be seen.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { commitOf, prepareSnapshot, short as confirmation } from '../../scripts/public-snapshot/publish.ts';
import { git, rawGit, snapshotSource } from '../../scripts/public-snapshot/tree.ts';
import { relayChanges } from '../hosted/relay-changes.ts';
import { checkPolicy } from './app-site.ts';
import { missingPlatforms } from './attach-device.ts';
import { checkBrowsers } from './browsers.ts';
import { changes, notesFor, rollbackRestores, writeJson } from './candidate.ts';
import { checkIdentity, compatibilityAt } from './hotfix.ts';
import { liveCli, liveStatus } from './live.ts';
import { releaseLock } from './lock.ts';
import { archiveName, compareSemver } from './manifest.ts';
import { measureReads } from './measure-reads.ts';
import { order, snapshotDir, titles, type State } from './public.ts';
import {
  current,
  isStable,
  priorBuild,
  releaseOf,
  releases,
  repository,
  stableVersions,
  trialRepository,
  type PriorBuild,
  type Release,
} from './published.ts';
import { lastBatch, pendingPlans } from './review-plans.ts';
import { curl, look, read, run } from './shell.ts';
import { sourceTag } from './snapshot.ts';

const CLI = 'apps/cli/package.json';
const CHANGELOG = 'CHANGELOG.md';
/** The only files a version commit changes; deploy_all.sh holds one that is not on master to them. */
const versionFiles = [CLI, CHANGELOG];
const RELAY_MESSAGES = 'packages/connection/src/relay.ts';
const DEVICES_WORKFLOW = '.github/workflows/devices.yml';
const SAMPLE = 'packages/connection/fixtures/stable-relay.ts';
/** For the maintainer's Discord server. The public repository does not have it. */
const DISCORD = 'scripts/discord/cli.ts';
/** What a user can notice a change of. */
const program = [
  '.',
  ...['kb', '*.md', 'landing-design', 'video', 'experiments', 'scripts', '.github', CLI].map((path) => ':!' + path),
];
/** A build takes 1 GB while it runs. The rest is for the package, its copy that goes to GitHub, and the hosted Web. */
const GIGABYTES = 2;
const DAY = 24 * 60 * 60_000;

export interface PrepareOptions {
  /** The commit the version commit goes on; HEAD without it. */
  ref?: string;
  /** What is new, one to six lines. */
  notes?: string;
  minor: boolean;
  log: (line: string) => void;
}

interface Previous {
  version: string;
  /** The private commit it is from. */
  source: string;
  build: PriorBuild;
}

const short = (commit: string) => commit.slice(0, 9);
const isAncestor = (a: string, b: string) => spawnSync('git', ['merge-base', '--is-ancestor', a, b]).status === 0;
const differs = (a: string, b: string, ...paths: string[]) =>
  spawnSync('git', ['diff', '--quiet', a, b, '--', ...paths]).status !== 0;
const show = (commit: string, path: string) => rawGit(['show', commit + ':' + path]).toString();

/**
 * The number of the next version. The one the program already calls itself is taken when nobody ever had it: master is
 * on it since the version before, and so are the packages live gets in between, which only a higher one can follow.
 */
export function nextVersion(used: string[], own: string, minor: boolean): string {
  const highest = [...used].sort(compareSemver).at(-1);
  if (!highest) return own;
  const [major, middle, patch] = highest.split('.').map(Number);
  const next = minor ? `${major}.${middle + 1}.0` : `${major}.${middle}.${patch + 1}`;
  return compareSemver(own, next) > 0 ? own : next;
}

/**
 * The numbers that are used up: what GitHub has in any state, and what a package was made of here, which live may have
 * had. A number that was only prepared is free again.
 */
function usedVersions(all: Release[]): string[] {
  const tagged = git('tag', '--list', 'source/v*', 'v*')
    .split('\n')
    .map((tag) => tag.replace(/^(source\/)?v/, ''));
  const online = all.map((release) => release.tag_name.replace(/^v/, ''));
  const isPublic = (version: string) => !!git('tag', '--list', 'v' + version) || online.includes(version);
  const made = (version: string) =>
    existsSync(join('tmp/releases/vibench', archiveName(version))) ||
    existsSync(join('tmp/release', version, 'state.json')) ||
    existsSync(join('tmp/release', version, 'candidate.json'));
  return [...new Set([...tagged, ...online])].filter(isStable).filter((version) => isPublic(version) || made(version));
}

/** The version before this one: what the app site serves, as in public.ts. */
function previousVersion(): Previous {
  const { version, build } = current();
  const tag = sourceTag(version);
  const source = git('tag', '--list', tag) ? commitOf(tag) : (snapshotSource(build) ?? build);
  const old = priorBuild(version);
  // It comes with a download of the whole package.
  const kept = join('tmp/release', version, 'build.json');
  mkdirSync(join('tmp/release', version), { recursive: true });
  if (!existsSync(kept)) writeJson(kept, old);
  return { version, source, build: old };
}

export function noteProblems(notes: string): string[] {
  const lines = notes.split('\n').filter((line) => line.trim());
  return [
    ...(lines.length < 1 || lines.length > 6 ? [`要 1–6 行，现在 ${lines.length} 行`] : []),
    ...(lines.some((line) => !line.startsWith('- ')) ? ['每行一条，以「- 」开头'] : []),
    ...(notes.includes('待写') ? ['还有「待写」'] : []),
  ];
}

/**
 * The announcement of the version on Discord. Once the version is public it is made of the changelog and goes out by
 * itself, so it is read together with the notes, and what cannot be announced is found while they can still change.
 */
function announcement(version: string, changelog: string): string {
  if (!existsSync(DISCORD)) return `跳过，这里没有 ${DISCORD}`;
  const upgrade = notesFor(changelog, version)
    .split('\n')
    .filter((line) => /`(?:~\/\.vibench\/bin\/)?vibench upgrade`/.test(line));
  if (upgrade.length > 1 || upgrade[0]?.startsWith('- **'))
    throw Error(
      '写着 `~/.vibench/bin/vibench upgrade` 的那条会整条挪到公告最后，前面加上「升级：」。把怎么升级单独写成一条，只写一条，开头不加粗',
    );
  const dir = mkdtempSync(join(tmpdir(), 'vibench-announcement-'));
  try {
    writeFileSync(join(dir, CHANGELOG), changelog);
    const args = [DISCORD, 'announce', '--version', version, '--dry-run', '--changelog', join(dir, CHANGELOG)];
    const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: 'utf8' });
    // What is wrong with the notes is said on standard output, a crash on the other.
    if (status !== 0) throw Error([stdout, stderr].join('').trim() || `${DISCORD} 退出码 ${status}`);
    return `公开后原样自动发出，全文在两条横线之间\n---\n${stdout.trimEnd()}\n---`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The changelog with the notes of `version`, on top or in the place of the ones it has. */
export function withNotes(changelog: string, version: string, notes: string): string {
  const parts = changelog.split(/^(?=## )/m);
  const at = parts.findIndex((part) => part.split('\n')[0] === '## ' + version);
  if (at >= 0) parts.splice(at, 1);
  const top = at >= 0 ? at : parts[0]?.startsWith('## ') ? 0 : 1;
  parts.splice(top, 0, `## ${version}\n\n${notes.trim()}\n` + (top < parts.length ? '\n' : ''));
  return parts.join('');
}

/** `base` with other text in some files, as a commit that is on no branch yet; `base` itself when nothing differs. */
function commitOn(base: string, files: Record<string, string>, message: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-prepare-'));
  try {
    const indexed = (...args: string[]) =>
      rawGit(args, process.cwd(), '', { GIT_INDEX_FILE: join(dir, 'index') })
        .toString()
        .trim();
    indexed('read-tree', base);
    for (const [path, text] of Object.entries(files)) {
      const blob = rawGit(['hash-object', '-w', '--stdin'], process.cwd(), text).toString().trim();
      indexed('update-index', '--cacheinfo', '100644,' + blob + ',' + path);
    }
    const tree = indexed('write-tree');
    if (tree === git('rev-parse', base + '^{tree}')) return base;
    return git('commit-tree', tree, '-p', base, ...message.flatMap((part) => ['-m', part]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** How the relay online compares, as deploy_all.sh judges it, which publishes it before live. */
async function relay(base: string): Promise<string> {
  const status = look('pnpm', '-s', 'relay:release', 'status', '--host', 'vibench-hosted');
  const online = /"current": ?"([a-f0-9]{40})"/.exec(status)?.[1];
  if (!online) throw Error(`读不出线上的版本，命令的输出是：${status || '（空）'}`);
  if (spawnSync('git', ['cat-file', '-e', online + '^{commit}']).status !== 0)
    throw Error(`本地没有线上的提交 ${online}，先 git fetch 或找到它在哪台机器上`);
  if (isAncestor(base, online)) return `${short(online)} 已包含这个提交`;
  const { changed, reasons } = await relayChanges(process.cwd(), online, base);
  return changed ? `会一起发（${reasons.join('；')}）` : '不用发，它的包没有变化';
}

/** The identity deploy_all.sh signs live's package with: the one given, or the only one of the installed team. */
function identity(): string {
  if (process.env.VIBENCH_CODESIGN_IDENTITY) {
    checkIdentity();
    return '用 VIBENCH_CODESIGN_IDENTITY';
  }
  const installed = spawnSync('codesign', ['-dv', liveCli()], { encoding: 'utf8' }).stderr;
  const team = /^TeamIdentifier=(\w{10})$/m.exec(installed)?.[1];
  const advice = '。设 VIBENCH_CODESIGN_IDENTITY 再运行';
  if (!team) throw Error('读不出现在装的 live 是哪个团队签名的' + advice);
  const found = run('security', 'find-identity', '-v', '-p', 'codesigning')
    .split('\n')
    .filter((line) => line.includes('"Developer ID Application: ') && line.endsWith(`(${team})"`));
  if (found.length !== 1)
    throw Error(`钥匙串里团队 ${team} 的 Developer ID Application 有 ${found.length} 个，要正好一个` + advice);
  return `钥匙串里团队 ${team} 唯一的 Developer ID`;
}

function disk(): string {
  const { bavail, bsize } = statfsSync('.');
  const free = Math.floor((bavail * bsize) / 1e9);
  if (free < GIGABYTES) throw Error(`只剩 ${free} GB，打包和上传要 ${GIGABYTES} GB`);
  return `可用 ${free} GB`;
}

/** The sandbox site's policy as the Web build of `commit` writes it, from its text: the build needs all of the Web. */
export async function policyAt(commit: string): Promise<string> {
  const build = show(commit, 'apps/web/build/web-build.ts');
  const parts = [/^const PAGE_SCRIPT_KEYWORDS = .*;$/m, /^export function sandboxCsp\(.*?^}$/ms].map(
    (part) => part.exec(build)?.[0],
  );
  const origin = /^export const HOSTED_ORIGIN = '(.+)';$/m.exec(build)?.[1];
  if (!origin || parts.includes(undefined))
    throw Error('web-build.ts 里认不出 sandboxCsp，prepare.ts 的 policyAt 要跟着改');
  const dir = mkdtempSync(join(tmpdir(), 'vibench-policy-'));
  try {
    writeFileSync(join(dir, 'sources.ts'), show(commit, 'packages/connection/src/artifact-page.ts'));
    const names = 'PAGE_FONT_SOURCES, PAGE_SCRIPT_SOURCES, PAGE_STYLE_SOURCES';
    writeFileSync(join(dir, 'policy.ts'), [`import { ${names} } from './sources.ts';`, ...parts].join('\n'));
    const { sandboxCsp } = await import(pathToFileURL(join(dir, 'policy.ts')).href);
    return sandboxCsp(origin);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The stable version whose relay messages the frozen sample covers. */
export const registeredStable = (sample: string) =>
  /^export const stableVersion = '(\d+\.\d+\.\d+)';$/m.exec(sample)?.[1];

/** The sample has to follow only when the messages changed since: most versions change none. */
function sample(base: string, previous: Previous): string {
  const registered = registeredStable(show(base, SAMPLE));
  if (registered === previous.version) return `登记到 ${registered}`;
  const tag = registered && sourceTag(registered);
  if (tag && git('tag', '--list', tag) && !differs(tag, previous.source, RELAY_MESSAGES))
    return `登记到 ${registered}，到 ${previous.version} 为止中转的消息没有变过`;
  throw Error(
    `${SAMPLE} 登记的是 ${registered ?? '（没有 stableVersion）'}，${RELAY_MESSAGES} 到 ${previous.version} 为止变过。` +
      `对照 ${previous.version} 的那一份更新样例，把 stableVersion 改成 ${previous.version}，跑 connection 和 relay 的测试并提交`,
  );
}

/** Releases of this Mac that stopped before their end. The next one can go out anyway. */
function unfinished(online: string | undefined, all: Release[]): string[] {
  const [newest] = stableVersions(all);
  const cut = (existsSync('tmp/release') ? readdirSync('tmp/release') : [])
    .filter((version) => isStable(version) && existsSync(join('tmp/release', version, 'state.json')))
    .map((version) => ({ version, state: JSON.parse(read(join('tmp/release', version, 'state.json'))) as State }))
    .filter(({ version, state }) => state.done !== 'cleanup' && (!online || compareSemver(version, online) >= 0))
    .map(({ version, state: { done, tree } }) => {
      const next = titles[order[done ? order.indexOf(done) + 1 : 0]];
      const command = `pnpm release public ${version} --confirm ${confirmation(tree!)}`;
      return `${version} 没有做完，停在「${next}」。可以先接着做：${command}，也可以不管它，这一版会取代它`;
    });
  const behind = online && newest && newest !== online ? [`GitHub 最新是 ${newest}，手机网页还是 ${online}`] : [];
  return [...cut, ...behind];
}

/** A run of a workflow, as `gh run list` has it. */
interface Run {
  databaseId: number;
  status: string;
  conclusion: string;
  createdAt: string;
  headBranch: string;
  url: string;
}

const askRuns = (...args: string[]) => JSON.parse(look('gh', 'run', ...args, '--repo', repository));
const runsOf = (workflow: string, limit: number): Run[] =>
  askRuns('list', '--workflow', workflow, '--limit', String(limit), '--json', 'databaseId,status,conclusion,createdAt,headBranch,url');

/** The jobs that did not pass, each with the step it stopped at. */
function failedJobs({ databaseId, conclusion }: Run): string {
  const { jobs } = askRuns('view', String(databaseId), '--json', 'jobs') as {
    jobs: { name: string; conclusion: string; steps: { name: string; conclusion: string }[] }[];
  };
  const failed = jobs
    .filter((job) => !['success', 'skipped'].includes(job.conclusion))
    .map((job) =>
      [job.name, job.steps.find((step) => step.conclusion === 'failure')?.name].filter(Boolean).join(' / '),
    );
  return failed.join('、') || conclusion;
}

/** What the last daily run found. Nothing here stops a release: it is about the version before. */
function daily(): string {
  const [last] = runsOf('daily.yml', 1);
  if (!last) return '还没有跑过';
  const days = Math.floor((Date.now() - Date.parse(last.createdAt)) / DAY);
  const age = days > 3 ? `，已经 ${days} 天没有跑了` : '';
  if (last.status !== 'completed') return '正在跑：' + last.url + age;
  if (last.conclusion === 'success') return `${last.createdAt.slice(0, 10)} 通过` + age;
  return `${last.createdAt.slice(0, 10)} 没有通过（${failedJobs(last)}）：${last.url}` + age;
}

/** How GitHub got on with the other platforms of a version (devices.yml). By hand it runs on the version's tag too. */
function devicesRun(version: string, runs: Run[]): string {
  const last = runs.find((each) => each.headBranch === 'v' + version);
  if (last && last.status !== 'completed') return '正在打：' + last.url;
  const again = `。重跑：gh workflow run devices.yml --repo ${repository} --ref v${version} -f version=${version}`;
  if (!last) return 'GitHub 没有打过' + again;
  const how = last.conclusion === 'success' ? '运行通过了，发布页上却没有' : `没有通过（${failedJobs(last)}）`;
  return `${how}：${last.url}` + again;
}

/**
 * The device programs the last three versions should have got from GitHub once they were public (attach-device.ts):
 * those that have a devices.yml. Nothing here stops a release either.
 */
function otherPlatforms(all: Release[]): string {
  const has = (version: string) => git('ls-tree', '--name-only', sourceTag(version), DEVICES_WORKFLOW);
  const recent = stableVersions(all)
    .slice(0, 3)
    .filter((version) => git('tag', '--list', sourceTag(version)) && has(version));
  if (!recent.length) return '还没有公开以后再附加的版本';
  const lacking = recent
    .map((version) => ({ version, missing: missingPlatforms(releaseOf('v' + version, all)!) }))
    .filter(({ missing }) => missing.length);
  if (!lacking.length) return recent.join('、') + ' 都有';
  const runs = runsOf('devices.yml', 50);
  return lacking
    .map(({ version, missing }) => `${version} 缺 ${missing.join('、')}，${devicesRun(version, runs)}`)
    .join('\n  ');
}

function plans(commit: string): string {
  const last = lastBatch(commit);
  const days = Math.floor((Date.now() - Date.parse(last)) / DAY);
  const count = pendingPlans(commit, last).length;
  const due = days >= 7 && count ? '。满 7 天了，这一版发完后单独问用户要不要公开一批：pnpm release review-plans' : '';
  return `上次公开一批是 ${last}（${days} 天前），之后新写或改过 ${count} 份` + due;
}

function working(): string {
  const { sessions } = liveStatus().server ?? {};
  if (!sessions) throw Error('主服务没有应答');
  return `${sessions.working} 条`;
}

/** What went wrong, as the program that was run says it. */
function said(error: unknown): string {
  const { stderr, message } = error as Error & { stderr?: unknown };
  return (String(stderr ?? '').trim() || message).replaceAll(/\n(?=.)/g, '\n  ');
}

/** Where the version commit goes: master when that is still at `base`, a branch of its own otherwise. */
const branchFor = (base: string, version: string) =>
  git('branch', '--show-current') === 'master' && commitOf('HEAD') === base ? 'master' : 'release/' + version;

const onMaster = (base: string) => isAncestor(base, 'refs/heads/master');

/** What stands in the way of `branchFor`. A commit that is not on master is named: it is the line of a hotfix. */
function place(base: string, version: string, named: boolean): void {
  if (!named && !onMaster(base)) throw Error(`${short(base)} 不在 master 上。急修用 --ref 写明从哪个提交接`);
  const branch = branchFor(base, version);
  if (branch === 'master') {
    const changed = git('status', '--porcelain', '--', ...versionFiles);
    if (changed) throw Error('版本提交要改的文件有没提交的改动，先处理：\n' + changed);
    return;
  }
  const tip = git('for-each-ref', '--format=%(objectname)', 'refs/heads/' + branch);
  // Ours, from the last time this version was prepared.
  if (!tip || isAncestor(tip, base) || git('rev-parse', tip + '^') === base) return;
  throw Error(`分支 ${branch} 上已经有别的提交，先处理它`);
}

function adopt(commit: string, base: string, version: string): string {
  const branch = branchFor(base, version);
  if (commit !== base) {
    if (branch === 'master') run('git', 'merge', '--ff-only', '--quiet', commit);
    else run('git', 'branch', '--force', branch, commit);
  }
  run('git', 'tag', '--force', sourceTag(version), commit);
  return commit === base && branch !== 'master' ? '已有的提交' : branch;
}

async function prepareRelease(base: string, options: PrepareOptions): Promise<void> {
  const { log } = options;
  const problems: string[] = [];
  /** Runs one of the checks. What is wrong is kept for the end. */
  const attempt = async <T>(name: string, action: () => T | Promise<T>): Promise<T | undefined> => {
    try {
      return await action();
    } catch (error) {
      problems.push(name + '：' + said(error));
      return undefined;
    }
  };
  const check = async (name: string, action: () => string | Promise<string>) => {
    const found = await attempt(name, action);
    if (found !== undefined) log(`${name}：${found}`);
  };
  /** One that has something to say but nothing to stop. */
  const tell = (name: string, action: () => string) => {
    try {
      log(`${name}：${action()}`);
    } catch (error) {
      log(`${name}：没有读到。${said(error)}`);
    }
  };

  const published = (await attempt('GitHub 上的版本', releases)) ?? [];
  // A trial repository starts without a version.
  const previous = trialRepository ? undefined : await attempt('用户现在的版本', previousVersion);
  if (previous && !differs(previous.source, base, ...program))
    throw Error(`${previous.version} 以来没有改到程序，不用发新版本`);

  const cli = show(base, CLI);
  const version = nextVersion(usedVersions(published), JSON.parse(cli).version, options.minor);
  const before = show(base, CHANGELOG);
  const written = notesOf(before, version, options.notes);
  const changelog = options.notes === undefined ? before : withNotes(before, version, written!);
  const files = { [CLI]: cli.replace(/^( {2}"version": ")[^"]+/m, '$1' + version), [CHANGELOG]: changelog };
  if (JSON.parse(files[CLI]).version !== version) throw Error(`${CLI} 里认不出写版本号的那一行`);
  const body = `CLI 版本号和更新说明（pnpm release prepare）。没有跑测试，发布前 deploy_all.sh 会跑。`;
  const commit = commitOn(base, files, ['发布 ' + version, body, 'Verified: none']);
  log(`${version} ← ${short(base)}。只看提交里的内容，工作区没提交的改动不算`);

  if (written === undefined) {
    const since = previous ? previous.source + '..' + base : base + '^!';
    log(`${previous?.version ?? '上一版'} 以来改到程序的提交：`);
    log(git('log', '--no-merges', '--format=- %h %s', since, '--', ...program));
    problems.push('更新说明：还没有写。照上面的提交写 1–6 行，每行以「- 」开头，用 --notes <文件> 传入');
  } else {
    log('更新说明\n' + written);
    problems.push(...noteProblems(written).map((problem) => '更新说明：' + problem));
    await check('Discord 公告', () => announcement(version, changelog));
  }

  if (previous) {
    const { version: old, build } = previous;
    await check(`和 ${old} 比`, () => {
      const count = git('ls-tree', '--name-only', commit + ':packages/sessions/drizzle')
        .split('\n')
        .filter((name) => /^\d{14}_/.test(name)).length;
      const now = { ...compatibilityAt(commit), deviceMigrations: count };
      const restores = rollbackRestores(now, build);
      return `${changes(now, build, false)}。退回 ${old} ${restores.length ? '要恢复升级前的数据：' + restores.join('，') : '不用换数据'}`;
    });
    await check('中转兼容样例', () => sample(base, previous));
  }
  tell('会被打断的会话', working);
  await check('GitHub 登录', () => {
    if (look('gh', 'api', 'repos/' + repository, '--jq', '.permissions.push') !== 'true')
      throw Error(`登录的账号不能写 ${repository}`);
    return '有效，能写公开仓库';
  });
  await check('签名身份', identity);
  await check('磁盘', disk);
  await check('线上中转', () => relay(base));
  await check('沙箱站的响应头', async () => {
    checkPolicy(curl('-I', 'https://artifact.vibench.dev/frame.html'), await policyAt(base));
    return '和这一版的网页一致';
  });
  await attempt('版本提交', () => place(base, version, options.ref !== undefined));

  const dir = snapshotDir(version);
  const message = written ?? '- 待写';
  const snapshot = await attempt('公开快照', () => prepareSnapshot({ source: commit, body: message, dir }));
  if (snapshot?.unchanged) problems.push('公开快照：和公开仓库里现在的一样');
  problems.push(...(snapshot?.problems ?? []));
  for (const line of unfinished(previous?.version, published)) log('上一次公开：' + line);
  tell('每日检查', daily);
  tell('其他平台的程序', () => otherPlatforms(published));
  tell('方案和笔记', () => plans(commit));
  if (snapshot && !snapshot.unchanged) {
    const lines = read(join(dir, 'prose.diff')).split('\n').length;
    log(`要读的：改动过的说明文字 ${join(dir, 'prose.diff')}（${lines} 行）`);
    for (const image of snapshot.images) log('要看的图片：' + image);
    if (snapshot.problems.length) log(`扫描有命中，再看 ${join(dir, 'report.md')} 和 ${join(dir, 'code.diff')}`);
  }

  if (problems.length)
    throw Error(
      `${version} 还不能发，版本提交没有留下。一共 ${problems.length} 处：\n` +
        problems.map((problem) => '- ' + problem).join('\n'),
    );
  const where = adopt(commit, base, version);
  tell('性能对比', () => measureReads(commit, version, stableVersions(published)[0]));
  log(`版本提交 ${commit}，在 ${where} 上，标签 ${sourceTag(version)}`);
  if (where.startsWith('release/')) log(`发布以后合回：git merge ${where}`);
  const tree = confirmation(snapshot!.tree);
  if (!onMaster(base))
    return log(
      `准备好了。这是急修，不在 master 上，deploy_all.sh 不发它。接着按 kb/docs/deployment.md「急修」推送公开快照，确认的树是 ${tree}`,
    );
  log(
    '准备好了。读完上面列的内容，把版本号、更新说明、Discord 公告和会打断几条会话告诉用户，同意后运行：\n' +
      `./deploy_all.sh --detach --yes --ref ${commit} --confirm ${tree}`,
  );
}

/** The notes that were given, or the ones the changelog has for the version already. */
function notesOf(changelog: string, version: string, given: string | undefined): string | undefined {
  if (given !== undefined) return given.trim();
  return new RegExp(`^## ${version.replaceAll('.', '\\.')}$`, 'm').test(changelog)
    ? notesFor(changelog, version)
    : undefined;
}

export async function prepare(options: PrepareOptions): Promise<void> {
  const base = commitOf(options.ref ?? 'HEAD');
  checkBrowsers(base);
  await releaseLock().hold('pnpm release prepare', base, () => prepareRelease(base, options));
}
