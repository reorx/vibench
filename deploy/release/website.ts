// The website's part of a stable release, once the app site has the version: one of the last steps of `pnpm release
// public` (public.ts) and of `switch-app` (switch.ts). Starts .github/workflows/site-deploy.yml in the private
// repository, whose sources the website is made from, and waits for it. The run then holds everything public against
// the version and announces it on Discord (kb/docs/deployment.md「公布前核对」「Discord 公告」). Published already, it is
// only that.
import { repository } from './published.ts';
import { look, lookLong, run } from './shell.ts';
import { sourceTag } from './snapshot.ts';

const sources = 'reorx/vibench-full';
const workflow = 'site-deploy.yml';
/** What a run needs of the private repository's settings, by name. */
export const needs = { secrets: ['CLOUDFLARE_API_TOKEN'], variables: ['SITE_BINDINGS', 'CLOUDFLARE_ACCOUNT_ID'] };
/** Builds, tests, publishes and reads back in a quarter of an hour; another run may be in front of it. */
const patience = 60 * 60_000;
/** The last jobs, by what they are called there. The website is out before they start. */
const [checkBefore, announcement] = ['公布前核对', 'Discord 公告'];
const behindWebsite = (name: string) => name.startsWith(checkBefore) || name.startsWith(announcement);
/** What only the announcement needs. */
const botToken = 'DISCORD_RELEASE_BOT_TOKEN';
const noBot = `专用 Bot 还没启用（私有仓库没有密钥 ${botToken}）`;

/** The website is published. Only the announcement of the version did not get out. */
export class NotAnnounced extends Error {}

/** The private commit a public one is the snapshot of. */
function websiteSource(build: string): string {
  const message = look('gh', 'api', `repos/${repository}/commits/${build}`, '--jq', '.commit.message');
  const source = /\nSnapshot-Of: ([a-f0-9]{40})$/.exec(message)?.[1];
  if (!source) throw Error(`公开提交 ${build} 没有写私有来源，官网要手动发布`);
  return source;
}

/** Whether the private repository has the tag of the version, which the run is started from. */
function isPushed(version: string, source: string): boolean {
  try {
    return look('gh', 'api', `repos/${sources}/commits/tags/${sourceTag(version)}`, '--jq', '.sha') === source;
  } catch (error) {
    if (/No commit found/.test((error as Error).message)) return false;
    throw error;
  }
}

/** One line for each of the workflows, secrets or variables of the private repository, of which only names are read. */
const settings = (list: string, line: string) =>
  look('gh', 'api', `repos/${sources}/actions/${list}?per_page=100`, '--jq', `.${list}[]|${line}`).split('\n');

/** What the website still needs before it can be published, each with what to do about it. Only reads. */
function problemsOf(version: string, source: string): string[] {
  const problems: string[] = [];
  if (!isPushed(version, source))
    problems.push(`私有仓库里还没有 ${version} 的来源提交 ${source}。先推送：git push origin ${sourceTag(version)}`);
  const path = '.github/workflows/' + workflow;
  const state = settings('workflows', '.path+" "+.state')
    .find((line) => line.startsWith(path + ' '))
    ?.slice(path.length + 1);
  if (!state) problems.push(`私有仓库的 master 上没有 ${path}。先推送：git push origin master`);
  else if (state !== 'active')
    problems.push(`${workflow} 在私有仓库里停用了（${state}）。打开：gh workflow enable ${workflow} --repo ${sources}`);
  const [secrets, variables] = [settings('secrets', '.name'), settings('variables', '.name')];
  for (const name of needs.secrets.filter((name) => !secrets.includes(name)))
    problems.push(`私有仓库没有密钥 ${name}。由用户写入：gh secret set ${name} --repo ${sources}`);
  for (const name of needs.variables.filter((name) => !variables.includes(name)))
    problems.push(`私有仓库没有变量 ${name}。写入：gh variable set ${name} --repo ${sources}`);
  return problems;
}

const notReady = (problems: string[]) =>
  ['官网现在还发不了：', ...problems.map((problem) => '- ' + problem)].join('\n') +
  '\n令牌的权限、变量的内容和手工发布见 landing-design/publish/README.md';

/**
 * Says, while the app site is still at the version before, whether the website could follow. Never throws: the
 * version is public by then, and `vibench upgrade` does not wait for the website, which can also be published by hand.
 */
export function websiteReady(version: string, build: string): boolean {
  try {
    const source = websiteSource(build);
    const problems = problemsOf(version, source);
    console.error(problems.length ? notReady(problems) : `官网会从私有提交 ${source} 发布`);
    return !problems.length;
  } catch (error) {
    console.error('官网能不能发没有查成：' + (error as Error).message.trim().replaceAll(/\s*\n\s*/g, ' '));
    return false;
  }
}

interface Run {
  status: string;
  conclusion: string;
  jobs: { name: string; status: string; conclusion: string }[];
}

/** The address of a run that has ended, when all of it went well. */
function resultOf(version: string, url: string, { conclusion, jobs }: Run, bot: boolean): string {
  const failed = jobs.filter((job) => !['success', 'skipped'].includes(job.conclusion)).map(({ name }) => name);
  if (failed.length ? !failed.every(behindWebsite) : conclusion !== 'success')
    throw Error(`官网的发布没有通过（${failed.join('、') || conclusion}）：${url}`);
  if (failed.some((name) => name.startsWith(checkBefore)))
    throw new NotAnnounced(`官网 ${version} 已发布，公布前核对没有通过，Discord 公告没有发：${url}`);
  if (!jobs.some(({ name, conclusion }) => name.startsWith(announcement) && conclusion === 'success'))
    throw new NotAnnounced(`官网 ${version} 已发布，Discord 公告没有发成${bot ? '' : '，' + noBot}：${url}`);
  console.error(`官网 ${version} 已发布，公布前核对通过，Discord 公告已发出：${url}`);
  return url;
}

/**
 * Starts the run for the version and waits for its end. Returns its address; one that is not green is an error, a
 * NotAnnounced when only the announcement is missing. The run knows which version to announce because it is told.
 */
export function publishWebsite(version: string, build: string): string {
  const source = websiteSource(build);
  const problems = problemsOf(version, source);
  if (problems.length) throw Error(notReady(problems));
  const bot = settings('secrets', '.name').includes(botToken);
  if (!bot) console.error(noBot + '。官网照发，Discord 公告发不出去，要另外补');
  const inputs = ['action=all', 'commit=' + source, 'version=' + version].flatMap((input) => ['-f', input]);
  // From the tag: the scripts of the run are then the ones of this version, however old master is over there.
  const said = run('gh', 'workflow', 'run', workflow, '--repo', sources, '--ref', sourceTag(version), ...inputs);
  const [url, id] = /https:\/\/github\.com\/\S+\/actions\/runs\/(\d+)/.exec(said) ?? [];
  if (!url || !id) throw Error('官网的发布触发了，但 gh 没有给出运行链接，到私有仓库的 Actions 页面看');
  console.error(`官网 ${version} 开始发布：${url}`);
  let shown = '';
  const end = Date.now() + patience;
  for (; ; run('sleep', '15')) {
    const now: Run = JSON.parse(
      lookLong('gh', 'run', 'view', id, '--repo', sources, '--json', 'status,conclusion,jobs'),
    );
    if (now.status === 'completed') return resultOf(version, url, now, bot);
    const job = now.jobs.find((job) => job.status === 'in_progress')?.name ?? '排队';
    if (job !== shown) console.error('官网的发布：' + job);
    shown = job;
    if (Date.now() > end) throw Error(`官网的发布过了 ${patience / 60_000} 分钟还没结束，不再等：${url}`);
  }
}
