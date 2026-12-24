// The scripts of the release workflow (deploy/release/ci/, kb/docs/deployment.md「自动发布」), each run as the workflow
// runs it: a process of its own in a checkout, with the environment GitHub Actions gives and a fake gh.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { realMacPaths } from '../release/ci/plan.ts';
import { intelFact, packageSize } from '../release/ci/report.ts';
import { compileRelease } from '../release/compile.ts';
import type { Tried } from '../release/try-programs.ts';
import { hashFiles, listFiles } from '../release/manifest.ts';
import { publicRelease, publishedRelease, worldIn } from './public-release-fixture.ts';
import {
  FAKE_TOOLS_ENV,
  NO_INTEL,
  cliPackage,
  fakeSteps,
  fixtureRepo,
  machO,
  scratch,
  write,
} from './release-fixture.ts';

type T = { after(fn: () => void): void };
const root = resolve(import.meta.dirname, '../..');
const script = (name: string) => join(root, 'deploy/release/ci', name);
const SNAPSHOT = 'Vibench 快照 2026-12-22\n\nSnapshot-Of: ' + 'd'.repeat(40);

/** A checkout of the public repository at the tag v1.1.0, the version after the public 1.0.0. */
function checkout(t: T) {
  const cwd = scratch(t, 'release-ci-');
  // Without this machine's own configuration, whose hooks may add lines to a message.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const commit = (message = SNAPSHOT) => {
    git('add', '-A', 'apps', 'deploy', 'CHANGELOG.md');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message);
    git('update-ref', 'refs/remotes/origin/master', 'HEAD');
  };
  git('init', '-qb', 'master', '--template=');
  write(cwd, 'apps/cli/package.json', cliPackage('1.0.0'));
  write(cwd, 'deploy/release/install.sh', '#!/bin/sh\n');
  write(cwd, 'CHANGELOG.md', '## 1.0.0\n\n- 旧的\n');
  commit();
  git('tag', 'v1.0.0');
  write(cwd, 'apps/cli/package.json', cliPackage('1.1.0'));
  write(cwd, 'CHANGELOG.md', '## 1.1.0\n\n- 新的\n\n## 1.0.0\n\n- 旧的\n');
  commit();
  mkdirSync(join(cwd, 'world'));
  const world = worldIn(cwd);
  world.set('releases', '[{"tag_name":"v1.0.0","draft":false,"prerelease":false,"assets":[]}]');
  const run = (extra: Record<string, string> = {}) =>
    world.node(script('plan.ts'), [], {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF_TYPE: 'tag',
      GITHUB_REF_NAME: 'v1.1.0',
      ...extra,
    });
  const plan = async (extra?: Record<string, string>) => {
    const { status, stderr, result } = await run(extra);
    assert.equal(status, 0, stderr);
    return result;
  };
  return { ...world, cwd, git, commit, run, plan };
}

test('plan: a pushed version tag is a release', async (t) => {
  const f = checkout(t);
  assert.deepEqual(await f.plan(), { mode: 'release', version: '1.1.0', previous: '1.0.0', realMac: '' });
  assert.equal(
    readFileSync(f.at('outputs'), 'utf8'),
    'mode=release\nversion=1.1.0\nprevious=1.0.0\nrealMac=\n',
    'the jobs after it read these',
  );
});

test('plan: a run started by hand only rehearses, also on the tag', async (t) => {
  const f = checkout(t);
  const byHand = { GITHUB_EVENT_NAME: 'workflow_dispatch' };
  const rehearsal = { mode: 'rehearsal', version: '1.1.0', previous: '1.0.0', realMac: '' };
  assert.deepEqual(await f.plan(byHand), rehearsal);
  const onBranch = { GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'master' };
  assert.deepEqual(await f.plan({ ...byHand, ...onBranch }), rehearsal);
  assert.deepEqual(await f.plan(onBranch), rehearsal);
  // master keeps the version of the last release until the next one is cut, and an upgrade needs a higher one.
  write(f.cwd, 'apps/cli/package.json', cliPackage('1.0.0'));
  assert.equal((await f.plan(onBranch)).version, '1.0.1');
});

test('plan: a version `pnpm release stable` made public with its tag has nothing left to do', async (t) => {
  const f = checkout(t);
  f.edit('releases', (all) => all.push({ tag_name: 'v1.1.0', draft: false, prerelease: false, assets: [] }));
  assert.equal((await f.plan()).mode, 'none');
  f.edit('releases', (all) => (all[1].prerelease = true));
  assert.equal((await f.plan()).mode, 'none', 'withdrawn');
  f.edit('releases', (all) => Object.assign(all[1], { draft: true, prerelease: false }));
  assert.equal((await f.plan()).mode, 'release', 'a draft is what an earlier run left');
});

test('plan: names the changes a machine at GitHub cannot try', async (t) => {
  for (const path of realMacPaths) assert.ok(existsSync(join(root, path)), path + ' was moved');
  const f = checkout(t);
  write(f.cwd, 'deploy/release/install.sh', '#!/bin/sh\n# new\n');
  write(f.cwd, 'deploy/release/app/main.c', '// new\n');
  write(f.cwd, 'deploy/release/verify.ts', '// new\n');
  f.commit();
  assert.equal((await f.plan()).realMac, 'deploy/release/app/main.c、deploy/release/install.sh');
});

test('plan: refuses a tag that is no release', async (t) => {
  const refuses = async (f: ReturnType<typeof checkout>, reason: RegExp, extra = {}) => {
    const { status, stderr } = await f.run(extra);
    assert.equal(status, 1);
    assert.match(stderr, reason);
  };
  const f = checkout(t);
  for (const name of ['v1.1.0-rc.1', 'v1.1.0.1', '1.1.0', 'v01.1.0'])
    await refuses(f, /标签要写成 vX\.Y\.Z/, { GITHUB_REF_NAME: name });
  await refuses(f, /apps\/cli\/package\.json 是 1\.1\.0，标签是 1\.2\.0[\s\S]*CHANGELOG\.md 需要唯一的 ## 1\.2\.0/, {
    GITHUB_REF_NAME: 'v1.2.0',
  });
  f.edit('releases', (all) => (all[0].tag_name = 'v1.1.1'));
  f.git('tag', 'v1.1.1', 'v1.0.0');
  await refuses(f, /版本必须高于 1\.1\.1/);
  f.set('releases', '[]');
  await refuses(f, /没有公开的稳定版/);

  const beside = checkout(t);
  beside.git('update-ref', 'refs/remotes/origin/master', 'v1.0.0');
  await refuses(beside, /不在公开 master 上/);

  const byHand = checkout(t);
  write(byHand.cwd, 'deploy/release/install.sh', '#!/bin/sh\n# by hand\n');
  byHand.commit('a change made on GitHub');
  await refuses(byHand, /不是公开快照/);
});

/** ci/intel.ts on compiled files whose Intel Dispatcher has `text` in it, as on a Mac that runs Intel programs. */
async function intel(t: T, text = '', extra: Record<string, string> = {}) {
  const { repo } = fixtureRepo(t);
  const steps = fakeSteps();
  const { devices } = steps;
  steps.devices = (source, platform) => {
    devices(source, platform);
    if (platform === 'darwin-x64')
      write(source, 'apps/dispatcher/dist/darwin-x64/vibench-dispatcher', machO(text + '\n'));
  };
  const out = join(scratch(t), 'unsigned');
  await compileRelease({ repo, ref: 'HEAD', out }, steps);
  // An artifact between two jobs drops the modes.
  for (const path of listFiles(out)) chmodSync(join(out, path), 0o644);
  const before = hashFiles(out);
  const written = scratch(t);
  const { status, stdout, stderr } = spawnSync(process.execPath, [script('intel.ts'), out], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...FAKE_TOOLS_ENV,
      GITHUB_STEP_SUMMARY: join(written, 'page'),
      GITHUB_OUTPUT: join(written, 'outputs'),
      ...extra,
    },
  });
  assert.deepEqual(hashFiles(out), before, 'what is packed next is what was compiled');
  const left = (name: string) => (existsSync(join(written, name)) ? readFileSync(join(written, name), 'utf8') : '');
  return { status, stdout, stderr, page: left('page'), outputs: left('outputs') };
}

test('intel: the compiled programs run, and the Dispatcher opens its database and stops when told', async (t) => {
  const { status, stdout, stderr, page, outputs } = await intel(t);
  assert.equal(status, 0, stderr);
  assert.deepEqual(JSON.parse(stdout), { result: 'passed' });
  assert.equal(outputs, 'result=passed\n');
  assert.match(page, /通过/);
});

test('intel: when a program does not run, the step fails with the reason in one line for the jobs after it', async (t) => {
  for (const [text, reason] of [
    ['broken --version', /^reason=darwin-x64\/vibench-dispatcher --version: 134 .*injected failure\n$/],
    ['broken start', /^reason=the Dispatcher did not open its database: exit 134.*injected failure\n$/],
  ] as const) {
    const { status, stderr, outputs, page } = await intel(t, text);
    assert.equal(status, 1, text);
    assert.match(outputs, reason);
    assert.match(stderr, /injected failure/);
    assert.equal(page, '');
  }
  // The programs are to run here: a machine on which they cannot shows nothing.
  const other = await intel(t, '', { VIBENCH_ARCH: NO_INTEL });
  assert.equal(other.status, 1);
  assert.match(other.outputs, /^reason=.*Rosetta\n$/);

  const probe = await intel(t, 'broken permission-probe');
  assert.equal(probe.status, 0, probe.stderr);
  assert.match(probe.stdout, /^::warning::Intel Mac .*权限探测没有结果/m);
});

const JOBS = {
  jobs: [
    { name: 'plan', conclusion: 'success', started_at: '2026-12-22T06:00:00Z', completed_at: '2026-12-22T06:00:20Z' },
    { name: 'accept (macos-15)', conclusion: 'success', started_at: '2026-12-22T06:10:00Z', completed_at: '2026-12-22T06:17:40Z' },
    { name: 'macOS 15 SQLite (server)', conclusion: 'failure', started_at: '2026-12-22T06:00:00Z', completed_at: '2026-12-22T06:13:00Z' },
    { name: 'macOS 15 SQLite (others)', conclusion: null, started_at: '2026-12-22T06:00:00Z', completed_at: null },
    { name: 'publish', conclusion: null, started_at: '2026-12-22T06:30:00Z', completed_at: null },
    { name: 'withdraw', conclusion: 'skipped', started_at: '2026-12-22T06:00:00Z', completed_at: '2026-12-22T06:00:00Z' },
  ],
};

/** What the workflow's page shows after the script. */
async function page(f: ReturnType<typeof worldIn>, name: string, args: string[], extra: Record<string, string> = {}) {
  writeFileSync(f.at('page.md'), '');
  const env = { GITHUB_RUN_ID: '70', GITHUB_STEP_SUMMARY: f.at('page.md'), ...extra };
  const done = await f.node(script(name), args, env);
  return { ...done, text: readFileSync(f.at('page.md'), 'utf8') };
}

test('report: what the approver reads, and what stays of the release', async (t) => {
  const f = publicRelease(t);
  f.set('jobs', JSON.stringify(JOBS));
  for (const step of ['verify', 'web', 'draft', 'upload']) assert.equal((await f.step(step)).status, 0, step);
  const { files } = JSON.parse(readFileSync(join(f.dir, 'candidate.json'), 'utf8'));
  const web = JSON.parse(readFileSync(join(f.dir, 'web.json'), 'utf8')).sha256;

  const asked = await page(f, 'report.ts', ['approval', '1.1.0'], { ROLLBACK_NEEDS_SNAPSHOT: 'false', REAL_MAC: '' });
  assert.equal(asked.status, 0, asked.stderr);
  assert.match(asked.text, /1\.1\.0 等待批准公开/);
  assert.match(asked.text, new RegExp(f.commit));
  assert.match(asked.text, /apiVersion 2 → 2.*手机兼容/);
  assert.match(asked.text, /回滚不用恢复快照/);
  assert.match(asked.text, /没有改到/);
  const devices = ['dispatcher', 'cli'].flatMap((program) =>
    ['x64', 'arm64'].map((arch) => `vibench-${program}-1.1.0-linux-${arch}`),
  );
  for (const name of ['vibench-1.1.0-darwin-arm64.tar.gz', 'release.json', 'install.sh', 'SHA256SUMS', ...devices])
    assert.ok(asked.text.includes(`| ${name} | \`${files[name]}\` |`), name);
  assert.ok(asked.text.includes(web), 'the page `pnpm release switch-app` gets');
  assert.match(asked.text, /\| accept \(macos-15\) \| 通过 \| 7 分 40 秒 \|/);
  assert.doesNotMatch(asked.text, /withdraw|publish/, 'only jobs that are done');
  assert.match(asked.text, /\| macOS 15 SQLite \(server\) \| 没有全过，不拦发布[^|]* \| 13 分 0 秒 \|/);
  assert.match(asked.text, /\| macOS 15 SQLite \(others\) \| 还没跑完，不拦发布 \| — \|/);
  assert.match(asked.text, /- 新的/);

  const facts = join(f.dir, 'candidate.json');
  const candidate = JSON.parse(readFileSync(facts, 'utf8'));
  assert.deepEqual(candidate.previous.restores, []);
  candidate.previous.restores = ['会话数据的迁移 4 → 5'];
  writeFileSync(facts, JSON.stringify(candidate));
  const careful = { ROLLBACK_NEEDS_SNAPSHOT: 'true', REAL_MAC: 'deploy/release/install.sh' };
  const { text } = await page(f, 'report.ts', ['approval', '1.1.0'], careful);
  assert.match(text, /回滚要恢复升级前的快照，.*会话数据的迁移 4 → 5$/m);
  assert.match(text, /建议在真实的 Mac 上试装.*deploy\/release\/install\.sh/);

  const early = await page(f, 'report.ts', ['published', '1.1.0'], careful);
  assert.equal(early.status, 1);
  assert.match(early.stderr, /还没有公开/);
  assert.equal((await f.step('public')).status, 0);
  const done = await page(f, 'report.ts', ['published', '1.1.0'], careful);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.text, /1\.1\.0 已公开/);
  assert.match(done.text, /没有锁定.*附加其他平台的程序/);
  assert.match(done.text, /pnpm release switch-app 1\.1\.0/);
  assert.equal(readFileSync(f.at(done.result.file as string), 'utf8'), done.text, 'the artifact');

  f.edit('releases', (all) => (all[1].immutable = true));
  assert.match((await page(f, 'report.ts', ['published', '1.1.0'], careful)).text, /\*\*Release 锁定了\*\*/);
  f.edit('releases', (all) => (all[1].assets[0].digest = 'sha256:0'));
  assert.match((await page(f, 'report.ts', ['published', '1.1.0'], careful)).stderr, /GitHub 摘要不符/);
});

test('report: whether an Intel Mac can be a device of this version, and what follows when not', async (t) => {
  const with_ = (intel?: Tried) => intelFact({ devices: ['darwin-x64', 'linux-x64'], intel });
  assert.match(with_({ result: 'passed' }), /通过了检查；正式签名的那一份经 Rosetta 也能运行$/);
  assert.match(with_({ result: 'failed', reason: 'exit 134\n dyld: no' }), /\*\*.*没有通过\*\*：exit 134 dyld: no$/);
  assert.match(with_({ result: 'not run', reason: 'no Rosetta' }), /没有运行过：no Rosetta$/);
  const without = intelFact({ devices: ['linux-x64', 'linux-arm64'] }, 'exit 134');
  assert.match(without, /^\*\*这一版没有 Intel Mac 的设备程序\*\*，原因：exit 134。.*不能再接入新的.*会离线/);
  assert.match(intelFact({}), /device programs \(Intel Mac\)/, 'nobody said why');

  const f = publicRelease(t, { devices: ['linux-x64', 'linux-arm64'] });
  f.set('jobs', JSON.stringify(JOBS));
  for (const step of ['verify', 'web', 'draft', 'upload']) assert.equal((await f.step(step)).status, 0, step);
  const { text, stderr } = await page(f, 'report.ts', ['approval', '1.1.0'], { INTEL_REASON: 'exit 134' });
  assert.ok(text.includes(`- ${without}\n`), stderr + text);
  assert.doesNotMatch(text, /darwin-x64/);

  const whole = publicRelease(t);
  whole.set('jobs', JSON.stringify(JOBS));
  whole.set('verified', JSON.stringify({ intel: { result: 'not run', reason: 'no Rosetta' } }));
  for (const step of ['verify', 'web', 'draft', 'upload']) assert.equal((await whole.step(step)).status, 0, step);
  const said = await page(whole, 'report.ts', ['approval', '1.1.0'], { INTEL_REASON: '' });
  assert.ok(said.text.includes(`- ${with_({ result: 'not run', reason: 'no Rosetta' })}\n`), said.stderr + said.text);
});

test('report: how big the package is, against the version before', async (t) => {
  const before = (size?: number) => ({ version: '1.3.0', contentId: 'a'.repeat(64), size });
  assert.equal(packageSize(31_796_104, before(91_004_233)), '安装包 31.8 MB，比 1.3.0 少 59.2 MB');
  assert.equal(packageSize(91_004_233, before(61_700_000)), '安装包 91.0 MB，比 1.3.0 多 29.3 MB');
  assert.equal(packageSize(61_712_000, before(61_700_000)), '安装包 61.7 MB，和 1.3.0 相差不到 0.1 MB');

  const f = publicRelease(t);
  f.set('jobs', JSON.stringify(JOBS));
  // Only release.json says 91 MB: nobody has to pack that much for this.
  const old = f.at('tmp/release/1.0.0/release.json');
  writeFileSync(old, JSON.stringify({ ...JSON.parse(readFileSync(old, 'utf8')), size: 91_004_233 }));
  for (const step of ['verify', 'web', 'draft', 'upload']) assert.equal((await f.step(step)).status, 0, step);
  const file = join(f.dir, 'candidate.json');
  const { previous, ...first } = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(previous.size, 91_004_233);
  const line = async (candidate: object) => {
    writeFileSync(file, JSON.stringify(candidate));
    const { status, stderr, text } = await page(f, 'report.ts', ['approval', '1.1.0']);
    assert.equal(status, 0, stderr);
    return text.split('\n').filter((each) => each.startsWith('- 安装包'));
  };
  assert.deepEqual(await line({ ...first, previous }), ['- 安装包 0.0 MB，比 1.0.0 少 91.0 MB']);
  assert.deepEqual(await line(first), ['- 安装包 0.0 MB'], 'the first version');
  const { size: _, ...older } = previous;
  assert.deepEqual(await line({ ...first, previous: older }), ['- 安装包 0.0 MB'], 'a folder made before it was kept');
});

test('preflight: the address on the website leads to the app site in one hop', async (t) => {
  const f = publicRelease(t);
  assert.equal((await f.node(script('preflight.ts'), [])).status, 0);
  f.set('fail', 'vibench.dev/install.sh');
  assert.equal((await f.node(script('preflight.ts'), [])).status, 1);
});

test("withdraw: GitHub's half, from the tag of the newest version", async (t) => {
  const f = await publishedRelease(t);
  const onTag = { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1.1.0' };
  const withdraw = (extra: Record<string, string>) => page(f, 'withdraw.ts', [], { ...onTag, ...extra });
  for (const [extra, reason] of [
    [{ GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'master' }, /从要撤回的版本的标签运行/],
    [{ GITHUB_REF_TYPE: 'branch' }, /从要撤回的版本的标签运行/],
    [{ GITHUB_REF_NAME: 'v1.0.0' }, /只能撤回最新稳定版/],
    [{ GITHUB_REF_NAME: 'v1.2.0' }, /没有公开/],
  ] as const) {
    const { status, stderr } = await withdraw(extra);
    assert.equal(status, 1);
    assert.match(stderr, reason);
  }
  assert.ok(!JSON.parse(f.world('releases')).some((release: { prerelease: boolean }) => release.prerelease));

  const done = await withdraw({});
  assert.deepEqual(done.result, { version: '1.1.0', previous: '1.0.0', withdrawn: true }, done.stderr);
  assert.match(done.text, /pnpm release withdraw 1\.1\.0 --yes/);
  assert.equal(JSON.parse(f.world('releases'))[1].prerelease, true);
  assert.deepEqual((await withdraw({})).result, { version: '1.1.0', previous: '1.0.0', withdrawn: false }, 'again');
  assert.deepEqual(f.switches(), [], 'the app site is switched on the maintainer’s Mac');
});

test('accept.sh: touches nothing outside GitHub Actions, or where Vibench is installed', (t) => {
  const home = scratch(t, 'accept-');
  mkdirSync(join(home, 'bin'));
  for (const name of ['curl', 'sh', 'launchctl', 'mkdir'])
    writeFileSync(join(home, 'bin', name), '#!/bin/bash\ntouch "$HOME/touched"\n', { mode: 0o755 });
  const accept = (extra: Record<string, string>) => {
    const env = { PATH: join(home, 'bin') + ':/usr/bin:/bin', HOME: home, ...extra };
    return spawnSync('/bin/bash', [script('accept.sh'), home, '1.0.0', join(home, 'logs')], { env, encoding: 'utf8' });
  };
  assert.match(accept({}).stdout, /only runs in GitHub Actions/);
  mkdirSync(join(home, '.vibench'));
  const installed = accept({ GITHUB_ACTIONS: 'true' });
  assert.match(installed.stdout, /not a throwaway machine/);
  assert.equal(installed.status, 1);
  assert.ok(!existsSync(join(home, 'touched')));
});
