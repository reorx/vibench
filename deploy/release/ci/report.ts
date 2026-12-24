// node deploy/release/ci/report.ts approval|published X.Y.Z, in the release workflow: a page about the version on the
// run's summary. `approval` is what is read before the click on Approve; `published` is the release report, which is
// also left as a file for an artifact. Reads the candidate's folder and GitHub, changes nothing. The two facts the
// folder does not have come from the jobs before: ROLLBACK_NEEDS_SNAPSHOT (step verify), REAL_MAC (plan.ts). So does
// INTEL_REASON, why the programs for an Intel Mac were left out (intel.ts).
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { candidateFiles, readCandidate, type Candidate } from '../candidate.ts';
import { INTEL, inOneLine } from '../try-programs.ts';
import { parseRelease } from '../manifest.ts';
import { runScript, summarize } from '../outputs.ts';
import { assets, releaseOf, repository } from '../published.ts';
import { look, read } from '../shell.ts';

interface Job {
  name: string;
  conclusion: string | null;
  started_at: string;
  completed_at: string | null;
}

/** What the jobs are called that nothing waits for: on that machine a test also fails for being slow. */
export const recorded = ({ name }: { name: string }) => name.startsWith('macOS 15 SQLite');

/** The jobs of this run that are done, as GitHub has them, and those that are only recorded, done or not. */
function jobsToShow(): Job[] {
  const path = `repos/${repository}/actions/runs/${process.env.GITHUB_RUN_ID}/jobs?per_page=100`;
  const { jobs } = JSON.parse(look('gh', 'api', path)) as { jobs: Job[] };
  return jobs.filter((job) => job.conclusion !== 'skipped' && (job.conclusion || recorded(job)));
}

function duration({ started_at, completed_at }: Job): string {
  if (!completed_at) return '—';
  const seconds = Math.round((Date.parse(completed_at) - Date.parse(started_at)) / 1000);
  const minutes = Math.floor(seconds / 60);
  return (minutes ? minutes + ' 分 ' : '') + (seconds % 60) + ' 秒';
}

const table = (head: string[], rows: string[][]) =>
  [head, head.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');

const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1) + ' MB';

/** Nothing else before a release shows that the package has grown. */
export function packageSize(size: number, previous: Candidate['previous']): string {
  const now = '安装包 ' + megabytes(size);
  if (!previous?.size) return now;
  const difference = megabytes(Math.abs(size - previous.size));
  if (difference === megabytes(0)) return `${now}，和 ${previous.version} 相差不到 0.1 MB`;
  return `${now}，比 ${previous.version} ${size > previous.size ? '多' : '少'} ${difference}`;
}

/** Whether an Intel Mac can be a device of this version, what that is known from, and what follows when it cannot. */
export function intelFact({ devices, intel }: Pick<Candidate, 'devices' | 'intel'>, reason?: string): string {
  if (!devices?.includes(INTEL))
    return (
      `**这一版没有 Intel Mac 的设备程序**，原因：${reason || '这次运行没有写明，看任务「device programs (Intel Mac)」的日志'}。` +
      '主机装了这一版，就不能再接入新的 Intel Mac；已经接入的，协议版本变了之后会离线，直到主机升到带 Intel 程序的版本'
    );
  const packed = {
    passed: () => '正式签名的那一份经 Rosetta 也能运行',
    failed: (why: string) => `**正式签名的那一份经 Rosetta 运行没有通过**：${inOneLine(why)}`,
    'not run': (why: string) => `正式签名的那一份没有运行过：${inOneLine(why)}`,
  }[intel?.result ?? 'not run'](intel && 'reason' in intel ? intel.reason : '没有记录');
  return `带 Intel Mac 的设备程序，签名打包前在 GitHub 的 Intel Mac 上通过了检查；${packed}`;
}

function facts(candidate: Candidate, size: number): string {
  const { version, target, previous, compatibility } = candidate;
  const realMac = process.env.REAL_MAC;
  return [
    `标签 \`v${version}\`，提交 \`${target}\`，上一个稳定版 ${previous?.version ?? '没有'}`,
    packageSize(size, previous),
    compatibility,
    process.env.ROLLBACK_NEEDS_SNAPSHOT === 'false'
      ? '数据库没有变化，回滚不用恢复快照'
      : `回滚要恢复升级前的快照，升级之后写入的数据会丢：${previous?.restores?.join('，') || '数据库有新的迁移'}`,
    intelFact(candidate, process.env.INTEL_REASON),
    realMac
      ? `**本版建议在真实的 Mac 上试装**，GitHub 的机器试不到系统授权和长期使用的环境，这一版改到了：${realMac}`
      : '没有改到安装脚本、setup、系统授权和 App 身份，不用另外在真实的 Mac 上试装',
  ]
    .map((line) => `- ${line}`)
    .join('\n');
}

function digests(dir: string, candidate: Candidate): string {
  const names = candidateFiles('', candidate).uploads;
  const web = JSON.parse(read(join(dir, 'web.json'))) as { sha256: string };
  const rows = [
    ...names.map((name) => [name, `\`${candidate.files[name]}\``]),
    ['app 站网页包 web.tar', `\`${web.sha256}\``],
  ];
  return table(['文件', 'SHA-256'], rows);
}

function result(job: Job): string {
  if (job.conclusion === 'success') return '通过';
  if (!recorded(job)) return job.conclusion!;
  return job.conclusion ? '没有全过，不拦发布，看日志里有没有 SQLite 报错' : '还没跑完，不拦发布';
}

function checks(): string {
  const rows = jobsToShow().map((job) => [job.name, result(job), duration(job)]);
  return table(['任务', '结果', '用时'], rows);
}

const headings = {
  approval: (version: string) => ({
    title: `Vibench ${version} 等待批准公开`,
    next:
      '批准后 Release 公开，用户会下载到它，附件和标签从此不要再改。\n' +
      `要改就拒绝，改好并推了新的快照后用 \`pnpm release tag ${version} --replace\` 重打标签。`,
  }),
  published: (version: string, immutable: boolean) => ({
    title: `Vibench ${version} 已公开`,
    next:
      (immutable
        ? '**Release 锁定了**，不能再附加其他平台的程序。仓库的「公开后锁定 Release」要关掉：`node deploy/release/ci/settings.ts`。'
        : 'Release 没有锁定，好让 GitHub 附加其他平台的程序。已有的附件和标签不要再改。') +
      `\n\n在开发主机运行 \`pnpm release switch-app ${version}\`。切完之后 \`vibench upgrade\` 和官网的安装命令才会拿到这一版。`,
  }),
};

function report(kind: string, version: string) {
  if (!Object.hasOwn(headings, kind) || !version) throw Error('用法：report.ts approval|published X.Y.Z');
  const dir = join('tmp/release', version);
  if (!existsSync(dir)) throw Error(dir + ' 不在，先下载候选目录');
  const candidate = readCandidate(dir, version);
  const files = candidateFiles(dir, candidate);
  const release = releaseOf('v' + version);
  if (!release) throw Error(`GitHub 上没有 v${version} 的 Release`);
  if (kind === 'published' && release.draft) throw Error(`v${version} 还没有公开`);
  assets(release, files.uploads, false);
  const { title, next } = headings[kind as keyof typeof headings](version, !!release.immutable);
  const { notes, size } = parseRelease(read(files.manifest));
  const page =
    [
      '## ' + title,
      facts(candidate, size),
      '### 下一步',
      next,
      '### 更新说明',
      notes,
      '### 附件',
      digests(dir, candidate),
      '### 检查',
      checks(),
    ].join('\n\n') + '\n';
  summarize(page);
  if (kind === 'approval') return { kind, version };
  const file = `tmp/release-report-${version}.md`;
  writeFileSync(file, page);
  return { kind, version, file };
}

if (import.meta.main) await runScript(() => report(process.argv[2], process.argv[3]));
