// What .github/workflows/devices.yml must keep to, read as text like release.yml: which jobs may have the certificate,
// write to the repository or run other people's code. Then its scripts with a stand-in for GitHub: what is missing of a
// public Release, and that attaching goes on where it stopped (deploy/release/attach-device.ts).
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildDevice, signDevice } from '../release/device-release.ts';
import { attachedFiles, DEVICE_PLATFORMS, type DevicePlatform } from '../release/devices.ts';
import { sha256File } from '../release/manifest.ts';
import { worldIn } from './public-release-fixture.ts';
import { FAKE_CODESIGN, FAKE_TOOLS, TEST_IDENTITY, fakeSteps, fixtureRepo, scratch } from './release-fixture.ts';

type T = { after(fn: () => void): void };
const root = resolve(import.meta.dirname, '../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const workflow = (name: string) => read('.github/workflows/' + name).replace(/^ *# .*\n/gm, '');

/** The jobs by name, with the steps of another one in place where they are named after it. */
function jobsOf(text: string): Record<string, string> {
  const jobs = text.split(/^jobs:\n/m)[1].split(/^ {2}(?=[a-z])/m).filter((job) => job.trim());
  const steps = Object.fromEntries(
    [...text.matchAll(/^ {4}steps: &(\w+)\n((?: {6}.*\n|\n)+)/gm)].map((match) => [match[1], match[2]]),
  );
  return Object.fromEntries(
    jobs.map((job) => [
      job.slice(0, job.indexOf(':')),
      job.replace(/^ {4}steps: \*(\w+)\n/m, (_, name) => 'steps:\n' + steps[name]),
    ]),
  );
}
const text = workflow('devices.yml');
const head = text.split(/^jobs:\n/m)[0];
const jobs = jobsOf(text);
const only = (condition: (job: string) => boolean) => Object.keys(jobs).filter((name) => condition(jobs[name]));
const attaching = DEVICE_PLATFORMS.map((platform) => 'attach-' + platform).sort();

test('runs when a Release becomes public and by hand, in the public repository only', () => {
  assert.match(head, /^on:\n {2}release:\n {4}types: \[published\]\n {2}workflow_dispatch:\n {4}inputs:\n {6}version:\n/m);
  assert.doesNotMatch(text, /pull_request|push:|schedule:/);
  assert.deepEqual(Object.keys(jobs).sort(), ['plan', 'sign', ...DEVICE_PLATFORMS, ...attaching].sort());
  for (const [name, job] of Object.entries(jobs))
    assert.match(job, /^ {4}if: github\.repository == 'reorx\/vibench'( && contains\(.*\))?$/m, name);
  // One version's runs one after another, however many, and none is stopped in an upload.
  assert.match(head, /^ {2}group: devices-\$\{\{ github\.event\.release\.tag_name \|\| format\('v\{0\}', inputs\.version\) \}\}\n {2}queue: max\n/m);
  assert.doesNotMatch(text, /cancel-in-progress/);
});

test('one job has the certificate, only the ones that attach can write, and neither runs other people’s code', () => {
  const release = workflow('release.yml');
  const uses = [...text.matchAll(/uses: (.*)/g)].map((match) => match[1]);
  for (const action of uses) assert.ok(release.includes('uses: ' + action + '\n'), action + ' is as in release.yml');
  const foreign = only((job) => /jdx\/|\b(pnpm|npm|mise|bun)\b/.test(job));
  assert.deepEqual(foreign.sort(), [...DEVICE_PLATFORMS].sort());
  assert.deepEqual(only((job) => job.includes('secrets.')), ['sign']);
  assert.deepEqual(only((job) => /^ {4}environment:/m.test(job)), ['sign']);
  assert.match(jobs.sign, /^ {4}environment: signing$/m);
  assert.match(head, /^permissions:\n {2}contents: read\n\n/m);
  assert.deepEqual(only((job) => job.includes(': write')).sort(), attaching);
  for (const name of attaching) assert.match(jobs[name], /^ {4}permissions:\n {6}contents: write\n {4}env:/m, name);
  for (const name of foreign) {
    assert.match(jobs[name], /cache: false/, name);
    assert.doesNotMatch(jobs[name], /GH_TOKEN|github\.token/, name);
  }
  for (const job of Object.values(jobs))
    for (const checkout of job.match(/uses: actions\/checkout.*\n {8}with:\n(?: {10}.*\n)+/g)!)
      assert.match(checkout, /persist-credentials: false/);
  // The keychain is made as in the release workflow.
  const keychain = (job: string) => /^ {6}- name: Certificate into a temporary keychain\n(?: {8}.*\n)+/m.exec(job)![0];
  assert.equal(keychain(jobs.sign), keychain(jobsOf(release).sign));
});

test('each platform is made on a machine of its own and attached without waiting for another', () => {
  const machines: Record<DevicePlatform, string> = {
    'linux-x64': 'ubuntu-24.04',
    'linux-arm64': 'ubuntu-24.04-arm',
    'darwin-x64': 'macos-15-intel',
  };
  for (const platform of DEVICE_PLATFORMS) {
    const job = jobs[platform];
    assert.match(job, new RegExp(`^ {4}runs-on: ${machines[platform]}$`, 'm'));
    assert.match(job, /^ {4}needs: plan$/m);
    assert.ok(job.includes(`contains(needs.plan.outputs.platforms, '${platform}')\n`));
    assert.ok(job.includes(`      PLATFORM: ${platform}\n`));
    assert.match(job, /pnpm release device "\$PLATFORM" --version "\$VERSION" --out "\$RUNNER_TEMP\/device"\n/);
    const mac = platform.startsWith('darwin-');
    const attach = jobs['attach-' + platform];
    assert.match(attach, new RegExp(`^ {4}needs: \\[plan, ${mac ? 'sign' : platform}\\]$`, 'm'));
    assert.ok(attach.includes(`      ARTIFACT: ${mac ? 'signed' : 'built'}-${platform}\n`));
    assert.match(attach, /^ {4}runs-on: ubuntu-24\.04$/m);
  }
  assert.match(jobs.sign, /^ {4}needs: \[plan, darwin-x64\]$/m);
  assert.match(jobs.sign, /name: built-darwin-x64\n[\s\S]*name: signed-darwin-x64\n/);
});

const VERSION = '1.1.0';
const script = join(root, 'deploy/release/ci/devices.ts');

/** v1.1.0 is public, with its package and the files in `also` that SHA256SUMS lists. */
function published(t: T, also: string[] = []) {
  const cwd = scratch(t, 'devices-');
  mkdirSync(join(cwd, 'world/assets'), { recursive: true });
  const w = worldIn(cwd);
  const own = ['vibench-1.1.0-darwin-arm64.tar.gz', 'release.json', 'install.sh', ...also];
  w.set('assets/SHA256SUMS', own.map((name) => 'a'.repeat(64) + '  ' + name + '\n').join(''));
  const assets = [...own, 'SHA256SUMS'].map((name) => ({ name, digest: 'sha256:' + 'a'.repeat(64), state: 'uploaded' }));
  const release = { tag_name: 'v1.1.0', draft: false, prerelease: false, immutable: false, assets };
  w.set('releases', JSON.stringify([release]));
  const run = (command: string, argument: string, extra: Record<string, string> = {}) =>
    w.node(script, [command, argument], { GITHUB_REF: 'refs/tags/v1.1.0', ...extra });
  return {
    ...w,
    release: (change: (release: any) => void) => w.edit('releases', (all) => change(all[0])),
    assets: () => JSON.parse(w.world('releases'))[0].assets as { name: string; digest: string }[],
    run,
    platforms: async (name = 'v1.1.0', extra?: Record<string, string>) => {
      const { status, result, stderr } = await run('plan', name, extra);
      assert.equal(status, 0, stderr);
      return result.platforms;
    },
    uploads: () => w.calls().filter((call) => call.startsWith('gh release upload')).map((call) => /([^/]+) --clobber /.exec(call)![1]),
  };
}

test('plan: what a public version lacks, and nothing for one that is withdrawn or none', async (t) => {
  const f = published(t);
  const all = DEVICE_PLATFORMS.join(' ');
  assert.equal(await f.platforms(), all);
  assert.equal(await f.platforms('1.1.0'), all, 'by hand, as typed');
  assert.match(readFileSync(f.at('outputs'), 'utf8'), new RegExp(`^version=1\\.1\\.0\nplatforms=${all}\n`));

  // Only the tag gets the certificate.
  const elsewhere = await f.run('plan', '1.1.0', { GITHUB_REF: 'refs/heads/master' });
  assert.equal(elsewhere.result.platforms, 'linux-x64 linux-arm64');
  assert.match(elsewhere.stderr, /^::warning::.*--ref v1\.1\.0 -f version=1\.1\.0$/m);

  // The programs without the checksums are a part, the checksums say that the platform is complete.
  const add = (name: string, state = 'uploaded') => f.release((r) => r.assets.push({ name, digest: 'sha256:b', state }));
  const { programs, checksums } = attachedFiles(VERSION, 'linux-x64');
  for (const name of programs) add(name);
  assert.equal(await f.platforms(), all);
  add(checksums, 'starter');
  assert.equal(await f.platforms(), all, 'an upload that was cut off is none');
  f.release((r) => (r.assets.at(-1).state = 'uploaded'));
  assert.equal(await f.platforms(), 'darwin-x64 linux-arm64');

  assert.equal(await f.platforms('v1.1.0-rc.1'), '');
  f.release((r) => (r.immutable = true));
  assert.match((await f.run('plan', '1.1.0')).stderr, /已经锁定/);
  f.release((r) => (r.prerelease = true));
  assert.equal(await f.platforms(), '');
  f.release((r) => (r.draft = true));
  assert.match((await f.run('plan', '1.1.0')).stderr, /没有公开的 Release/);
});

test('plan: a version the release workflow published has its programs already', async (t) => {
  const programs = DEVICE_PLATFORMS.flatMap((platform) => attachedFiles(VERSION, platform).programs);
  const f = published(t, programs);
  assert.equal(await f.platforms(), '');
  f.release((r) => (r.immutable = true));
  assert.equal(await f.platforms(), '', 'and being locked does not matter');
  const without = published(t, programs.filter((name) => !name.endsWith('darwin-x64')));
  assert.equal(await without.platforms(), 'darwin-x64');
});

/** What the jobs before `attach` leave for a platform, of the commit world/tag names. */
async function made(t: T, f: ReturnType<typeof published>, platform: DevicePlatform): Promise<string> {
  const { repo, sha, git } = fixtureRepo(t);
  git('tag', 'v1.1.0');
  const out = join(scratch(t), 'device');
  await buildDevice({ repo, version: VERSION, platform, out, ...FAKE_TOOLS }, fakeSteps());
  if (platform === 'darwin-x64') signDevice(out, { signIdentity: TEST_IDENTITY, codesign: FAKE_CODESIGN });
  f.set('tag', sha);
  return out;
}

test('attach: the two programs, then the checksums; a second run changes nothing', async (t) => {
  for (const platform of ['linux-arm64', 'darwin-x64'] as const) {
    const f = published(t);
    const dir = await made(t, f, platform);
    const before = f.assets();
    const { programs, checksums } = attachedFiles(VERSION, platform);
    const { status, result, stderr } = await f.run('attach', dir);
    assert.equal(status, 0, stderr);
    assert.deepEqual(result, { version: VERSION, platform, attached: true });
    assert.deepEqual(f.uploads(), [...programs, checksums]);
    const after = f.assets();
    assert.deepEqual(after.slice(0, before.length), before, 'what was there is as it was');
    assert.deepEqual(
      after.slice(before.length).map(({ name, digest }) => [name, digest]),
      [...programs, checksums].map((name) => [name, 'sha256:' + sha256File(join(dir, name))]),
    );
    const again = await f.run('attach', dir);
    assert.deepEqual(again.result, { version: VERSION, platform, attached: false });
    assert.equal(f.uploads().length, 3);

    // Made once more, as after a run by hand: other bytes, and the public ones stay.
    const other = join(scratch(t), 'other');
    cpSync(dir, other, { recursive: true });
    f.release((r) => r.assets.forEach((asset: any) => (asset.digest = 'sha256:' + 'e'.repeat(64))));
    assert.equal((await f.run('attach', other)).result.attached, false);
    assert.equal(f.uploads().length, 3);
  }
});

test('attach: cut short at each file, the next run goes on, and there are no checksums before the programs', async (t) => {
  const f = published(t);
  const dir = await made(t, f, 'linux-x64');
  const { programs, checksums } = attachedFiles(VERSION, 'linux-x64');
  for (const name of [...programs, checksums]) {
    f.set('fail', name + ' --clobber');
    assert.notEqual((await f.run('attach', dir)).status, 0, name);
    assert.ok(!f.assets().some((asset) => asset.name === checksums));
  }
  f.set('fail', '');
  // Another program of the same name, as from a run before, makes way.
  f.release((r) => (r.assets.find((asset: any) => asset.name === programs[0]).digest = 'sha256:' + 'f'.repeat(64)));
  const from = f.uploads().length;
  const { status, stderr } = await f.run('attach', dir);
  assert.equal(status, 0, stderr);
  assert.deepEqual(f.uploads().slice(from), [programs[0], checksums], 'the one that is right is not sent again');
  const names = f.assets().map(({ name }) => name);
  assert.equal(new Set(names).size, names.length);
  assert.equal(await f.platforms(), 'darwin-x64 linux-arm64');
});

test('attach: what GitHub has differs from what was sent, so the checksums stay away', async (t) => {
  const f = published(t);
  const dir = await made(t, f, 'linux-x64');
  f.set('garble', attachedFiles(VERSION, 'linux-x64').programs[1]);
  const { status, stderr } = await f.run('attach', dir);
  assert.notEqual(status, 0);
  assert.match(stderr, /摘要和传上去的不符：vibench-cli-1\.1\.0-linux-x64/);
  assert.ok(!f.uploads().includes(attachedFiles(VERSION, 'linux-x64').checksums));
});

test('attach refuses before it changes anything', async (t) => {
  const refusals: [string, RegExp, (f: ReturnType<typeof published>, dir: string) => void][] = [
    ['another commit than the tag’s', /公开标签指向错误/, (f) => f.set('tag', '9'.repeat(40))],
    ['a locked Release', /已经锁定/, (f) => f.release((r) => (r.immutable = true))],
    ['a withdrawn version', /撤回了/, (f) => f.release((r) => (r.prerelease = true))],
    ['a draft', /没有公开的 Release/, (f) => f.release((r) => (r.draft = true))],
    ['a file that changed on the way', /is not the one in/, (_, dir) => writeFileSync(join(dir, 'vibench-cli-1.1.0-linux-x64'), 'x')],
    [
      'programs without a signature',
      /还没有签名/,
      (_, dir) => {
        const file = join(dir, 'vibench-devices-1.1.0-linux-x64.json');
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), unsigned: true }));
      },
    ],
  ];
  for (const [what, reason, change] of refusals) {
    const f = published(t);
    const dir = await made(t, f, 'linux-x64');
    change(f, dir);
    const { status, stderr } = await f.run('attach', dir);
    assert.notEqual(status, 0, what);
    assert.match(stderr, reason, what);
    assert.deepEqual(f.uploads(), [], what);
  }
  // Published with the package: listed there, and not ours to replace.
  const programs = attachedFiles(VERSION, 'linux-x64').programs;
  const f = published(t, programs);
  assert.equal((await f.run('attach', await made(t, f, 'linux-x64'))).result.attached, false);
  assert.deepEqual(f.uploads(), []);
});

test('sign: the job’s step needs the identity from the keychain', async (t) => {
  const f = published(t);
  const { repo, git } = fixtureRepo(t);
  git('tag', 'v1.1.0');
  const out = join(scratch(t), 'device');
  await buildDevice({ repo, version: VERSION, platform: 'darwin-x64', out, ...FAKE_TOOLS }, fakeSteps());
  const env = { VIBENCH_CODESIGN: FAKE_CODESIGN };
  assert.match((await f.run('sign', out, { ...env, VIBENCH_CODESIGN_IDENTITY: '' })).stderr, /VIBENCH_CODESIGN_IDENTITY/);
  const { status, stderr } = await f.run('sign', out, { ...env, VIBENCH_CODESIGN_IDENTITY: TEST_IDENTITY });
  assert.equal(status, 0, stderr);
  assert.ok(!('unsigned' in JSON.parse(readFileSync(join(out, 'vibench-devices-1.1.0-darwin-x64.json'), 'utf8'))));
  assert.ok(existsSync(join(out, 'vibench-cli-1.1.0-darwin-x64')));
});
