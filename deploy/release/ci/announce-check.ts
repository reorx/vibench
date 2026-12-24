// node deploy/release/ci/announce-check.ts X.Y.Z: whether a stable version can be announced (kb/docs/deployment.md
// 「公布前核对」). What a visitor gets has to be this version everywhere: the Release, the app site and the installer;
// the README and the home page name no version. Runs every check, writes them on the run's page and fails when one did.
// Only reads what is public, so it runs anywhere with `gh`; .github/workflows/site-deploy.yml runs it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capacity, shareProblems } from '../../../landing-design/publish/ci/site.ts';
import { fetchInstaller } from '../app-site.ts';
import { archiveName, parseRelease, sha256File } from '../manifest.ts';
import { runScript, summarize } from '../outputs.ts';
import { isStable, landing, releaseOf, releases, site, stableVersions } from '../published.ts';
import { curl, run } from '../shell.ts';

interface Check {
  name: string;
  /** What was found, for a person. Throws with what is wrong. */
  run(version: string): string | Promise<string>;
}

const digestOf = (version: string, name: string) =>
  releaseOf('v' + version)?.assets.find((asset) => asset.name === name)?.digest;

function expect(version: string, found: string | undefined): string {
  if (found !== version) throw Error(`写的是 ${found ?? '（没有找到版本号）'}，不是 ${version}`);
  return version;
}

const checks: Check[] = [
  {
    name: 'GitHub Release',
    run(version) {
      const all = releases();
      const release = releaseOf('v' + version, all);
      if (!release || release.draft) throw Error('还没有公开');
      if (release.prerelease) throw Error('是预发布，撤回过的版本也是');
      return expect(version, stableVersions(all)[0]) + '，最新的稳定版';
    },
  },
  {
    name: 'app 站 release.json',
    run(version) {
      const text = curl(site + '/release.json');
      const { version: found, build, sha256 } = parseRelease(text);
      expect(version, found);
      if (digestOf(version, archiveName(version)) !== 'sha256:' + sha256)
        throw Error('指向的包不是 Release 上的那一个');
      const served: string = JSON.parse(curl(site + '/build.json')).build;
      if (served !== build) throw Error(`网页的构建是 ${served}，包的是 ${build}`);
      return `${found}，构建 \`${build}\``;
    },
  },
  {
    name: '安装地址',
    run(version) {
      const dir = mkdtempSync(join(tmpdir(), 'vibench-announce-'));
      try {
        const file = join(dir, 'install.sh');
        fetchInstaller(file);
        if (digestOf(version, 'install.sh') !== 'sha256:' + sha256File(file))
          throw Error('拿到的安装脚本和 Release 上的不同');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return `${landing} 单跳到 app 站，脚本和 Release 上的相同`;
    },
  },
  {
    name: '申请准入码',
    async run() {
      const state = await capacity();
      if (state === 'checking') throw Error('中转的名额读不到，申请的人看到的是「正在核对」');
      return state === 'open' ? '还有名额' : '名额已满，申请会排队';
    },
  },
  {
    name: '分享图',
    async run() {
      const problems = await shareProblems();
      if (problems.length) throw Error(problems.join('；'));
      return '1200×630，首页四项分享信息都在';
    },
  },
];

/**
 * Runs one check up to three times: a request can get no answer, and GitHub and the caches in front of the sites can be
 * some seconds behind. Never throws.
 */
async function outcome({ run: check }: Check, version: string): Promise<{ found?: string; reason?: string }> {
  for (let tries = 1; ; tries++)
    try {
      return { found: await check(version) };
    } catch (error) {
      if (tries === 3) return { reason: (error as Error).message.trim().replaceAll(/\s*\n\s*/g, ' ') };
      run('sleep', '5');
    }
}

async function announceCheck(version: string) {
  if (!isStable(version ?? '')) throw Error('用法：announce-check.ts X.Y.Z');
  const rows: string[] = [];
  const failed: string[] = [];
  for (const check of checks) {
    const { found, reason } = await outcome(check, version);
    rows.push(`| ${check.name} | ${reason ? '**没通过**' : '通过'} | ${(reason ?? found!).replaceAll('|', '\\|')} |`);
    if (reason) failed.push(`${check.name}：${reason}`);
  }
  const title = failed.length ? `Vibench ${version} 还不能公布` : `Vibench ${version} 可以公布`;
  summarize([`## ${title}`, ['| 核对 | 结果 | 内容 |', '| --- | --- | --- |', ...rows].join('\n')].join('\n\n') + '\n');
  if (failed.length) throw Error('公布前核对没有通过\n' + failed.map((line) => '- ' + line).join('\n'));
  return { version };
}

if (import.meta.main) await runScript(() => announceCheck(process.argv[2]));
