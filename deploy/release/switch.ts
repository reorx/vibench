// pnpm release switch-app X.Y.Z [--dry-run] (kb/docs/deployment.md「切 app 站」): makes a stable release that GitHub
// Actions built and published the one `vibench upgrade` and the install script get. Everything it goes by is public:
// the Release says what the page has to contain, the page is one of the files of the workflow's run for the tag.
// Run again, it does what is left; an app site that has this release already is only checked. The website follows last.
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkInstall,
  checkSandbox,
  deployPage,
  openPage,
  switchTo,
  type Page,
  type ReleaseFiles,
} from './app-site.ts';
import { archiveName, compareSemver, parseRelease, sha256File } from './manifest.ts';
import {
  isStable,
  releaseOf,
  repository,
  site,
  SUMS,
  tagCommit,
  trialRepository,
  unknownAssets,
  type Release,
} from './published.ts';
import { curl, look, read, run, save } from './shell.ts';
import { publishWebsite, websiteReady } from './website.ts';

/** The release workflow uploads web.tar and web.json, as the step `web` leaves them, under this name. */
const pageName = (version: string) => 'app-site-' + version;
const workflow = '.github/workflows/release.yml';

export interface SwitchOptions {
  version: string;
  /** Keeps what is downloaded, for the next run. */
  dir: string;
  /** Every check there is before the switch, and no more. */
  dry: boolean;
}

export function switchApp({ version, dir, dry }: SwitchOptions) {
  if (!isStable(version)) throw Error('需要 X.Y.Z 版本号');
  if (trialRepository && !dry) throw Error('VIBENCH_RELEASE_REPO 只能加 --dry-run 预演，不能切真实的 app 站');
  mkdirSync(dir, { recursive: true });
  const { files, build } = publicRelease(version, dir);
  const live = isLive(version, files);
  if (!live) {
    const page = fetchPage(version, build, files, dir);
    checkSandbox(page);
    if (dry) deployPage(page, '--check-only');
    else {
      if (!websiteReady(version, build)) console.error('app 站照样切换，发官网之前会再查一次');
      switchTo(page);
    }
  }
  // The commits of a trial repository are of no private one.
  if (dry && trialRepository) return { version, build, switched: false, live };
  if (dry) return { version, build, switched: false, live, websiteReady: websiteReady(version, build) };
  console.error('app 站已经是 ' + version + '。接下来从官网安装地址真实下载安装，失败了重跑同一条命令，只补这一步');
  const contentId = checkInstall(dir, files);
  return { version, build, switched: !live, live: true, contentId, website: followWebsite(version, build) };
}

/** The app site stays whatever becomes of the website. */
function followWebsite(version: string, build: string): string {
  try {
    return publishWebsite(version, build);
  } catch (error) {
    throw Error(
      `${(error as Error).message}\napp 站保持 ${version}，安装和升级不受影响。` +
        '查清后重跑同一条命令，app 站不会再切，只重发官网、做公布前核对和发 Discord 公告，发过的公告不会再发',
    );
  }
}

/** What GitHub has made public of the version, once all of it fits together. */
function publicRelease(version: string, dir: string): { files: ReleaseFiles; build: string } {
  const tag = 'v' + version;
  const release = releaseOf(tag);
  if (!release || release.draft) throw Error('GitHub 尚未公开 ' + tag);
  if (release.prerelease) throw Error(tag + ' 是预发布，撤回过的版本也是。不切 app 站');
  const missing = [archiveName(version), 'release.json', 'install.sh', SUMS].filter((name) => !digestOf(release, name));
  if (missing.length) throw Error(tag + ' 的附件缺少 ' + missing.join('、'));
  const sums = attachment(release, SUMS, dir);
  const files = { manifest: attachment(release, 'release.json', dir), script: attachment(release, 'install.sh', dir) };
  const manifest = parseRelease(read(files.manifest));
  if (
    manifest.version !== version ||
    manifest.channel !== 'stable' ||
    digestOf(release, archiveName(version)) !== 'sha256:' + manifest.sha256
  )
    throw Error('release.json 写的不是 ' + tag + ' 上的这个包');
  checkListed(release, read(sums));
  const commit = tagCommit(tag);
  if (commit !== manifest.build)
    throw Error(
      `${tag} 指向 ${commit}，包是从 ${manifest.build} 构建的。本机整条发布的版本用 pnpm release stable 续做`,
    );
  attest(release, [...Object.values(files), sums]);
  return { files, build: manifest.build };
}

const digestOf = (release: Release, name: string) => release.assets.find((asset) => asset.name === name)?.digest;

/**
 * The files are SHA256SUMS and the ones it lists, the package and what installs it, and the device programs that came
 * later.
 */
function checkListed(release: Release, sums: string): void {
  const listed = new Map(sums.split('\n').filter(Boolean).map((line) => [line.slice(66), 'sha256:' + line.slice(0, 64)]));
  const wrong = [...listed].filter(([name, digest]) => digestOf(release, name) !== digest).map(([name]) => name);
  const extra = unknownAssets(release, [SUMS, ...listed.keys()]);
  if (wrong.length || extra.length)
    throw Error(`${release.tag_name} 的附件和 ${SUMS} 里列的不一致：${[...wrong, ...extra].join('、')}`);
}

function attachment(release: Release, name: string, dir: string): string {
  const file = join(dir, name);
  const right = () => 'sha256:' + sha256File(file) === digestOf(release, name);
  if (existsSync(file) && right()) return file;
  curl('-L', '-o', file, `https://github.com/${repository}/releases/download/${release.tag_name}/${name}`);
  if (!right()) throw Error(name + ' 和 GitHub 记的摘要不符');
  return file;
}

/** GitHub signs a statement about the files of an immutable Release, and of no other one. */
function attest(release: Release, files: string[]): void {
  if (!release.immutable) return console.error(release.tag_name + ' 没有锁定，GitHub 没有发布证明可验，附件只和它记的摘要核对过');
  for (const file of files) look('gh', 'release', 'verify-asset', release.tag_name, file, '--repo', repository);
}

/** Whether the app site has these files already. Refuses to go back, or to replace the same version. */
function isLive(version: string, files: ReleaseFiles): boolean {
  const served = curl(site + '/release.json');
  if (served === read(files.manifest).trim()) return true;
  const app = parseRelease(served);
  if (app.version === version) throw Error('app 站上的 ' + version + ' 和 GitHub 上公开的不是同一份，先查清');
  if (compareSemver(app.version, version) > 0)
    throw Error('app 站已经是 ' + app.version + '，不往回切。撤回用 pnpm release withdraw');
  return false;
}

interface Artifact {
  id: number;
  digest: string | null;
  expired: boolean;
  created_at: string;
  workflow_run: { id: number; head_branch: string; head_sha: string } | null;
}

const api = <T>(path: string) => JSON.parse(look('gh', 'api', 'repos/' + repository + '/actions/' + path)) as T;

/** The page of the workflow's newest run for this tag and commit. A run started by hand only rehearses. */
function pageArtifact(version: string, build: string): Artifact {
  const name = pageName(version);
  const { artifacts } = api<{ artifacts: Artifact[] }>(`artifacts?name=${name}&per_page=100`);
  const found = artifacts
    .filter(({ workflow_run: from }) => from?.head_sha === build && from.head_branch === 'v' + version)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .find(({ workflow_run: from }) => {
      const { event, path } = api<{ event: string; path: string }>('runs/' + from!.id);
      return event === 'push' && path === workflow;
    });
  if (!found) throw Error(`v${version} 的发布 workflow 没有 ${name} 这份产物`);
  if (found.expired) throw Error(name + ' 已过期，GitHub 删掉了它');
  return found;
}

function fetchPage(version: string, build: string, files: ReleaseFiles, dir: string): Page {
  const { id, digest } = pageArtifact(version, build);
  const zip = join(dir, 'app-site.zip');
  const right = () => 'sha256:' + sha256File(zip) === digest;
  if (!existsSync(zip) || !right()) {
    save(zip, 'gh', 'api', `repos/${repository}/actions/artifacts/${id}/zip`);
    if (!right()) throw Error('下载的网页产物和 GitHub 记的摘要不符，重跑会重新下载');
  }
  run('unzip', '-qo', zip, 'web.tar', 'web.json', '-d', dir);
  const archive = join(dir, 'web.tar');
  // `pnpm hosted deploy` sends the file with its mode, and another user reads it there.
  chmodSync(archive, 0o644);
  const { sha256 } = JSON.parse(read(join(dir, 'web.json'))) as { sha256: string };
  return openPage(archive, sha256, build, files);
}
