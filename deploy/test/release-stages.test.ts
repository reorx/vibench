// The three stages of a package run one by one (deploy/release/compile.ts, package.ts, verify.ts): what they hand
// over, and that they make the package `pnpm release build` makes. GitHub Actions runs each on its own machine.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildRelease } from '../release/build.ts';
import { compileRelease } from '../release/compile.ts';
import { hashFiles, listFiles, type BuildManifest, type ReleaseManifest } from '../release/manifest.ts';
import { packageRelease } from '../release/package.ts';
import { verifyRelease } from '../release/verify.ts';
import {
  FAKE_CODESIGN,
  FAKE_TOOLS,
  NO_INTEL,
  TEST_IDENTITY,
  deviceProgram,
  fakeSteps,
  fixtureRepo,
  scratch,
  write,
} from './release-fixture.ts';

type T = { after(fn: () => void): void };
const deploy = resolve(import.meta.dirname, '..');
const now = () => new Date('2026-12-22T05:07:09Z');
const signed = { signIdentity: TEST_IDENTITY, codesign: FAKE_CODESIGN };
const json = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T;

function compiled(
  t: T,
  repo: string,
  options: { testBreak?: 'server-start'; steps?: ReturnType<typeof fakeSteps> } = {},
) {
  const out = join(scratch(t), 'unsigned');
  const { steps = fakeSteps(), testBreak } = options;
  return { out, steps, result: compileRelease({ repo, ref: 'HEAD', out, testBreak }, steps) };
}

test('the three stages one by one make the package that build makes in one go, byte for byte', async (t) => {
  const { repo, sha, git } = fixtureRepo(t);
  git('tag', 'v0.21.0');
  for (const signing of [signed, { codesign: FAKE_CODESIGN }]) {
    const common = { version: '0.21.0-local.1', now, ...signing };
    const whole = await buildRelease(
      { repo, ref: 'HEAD', out: join(scratch(t), 'out'), arch: FAKE_TOOLS.arch, ...common },
      fakeSteps(),
    );
    const { out: unsigned, steps, result } = compiled(t, repo);
    const devices = ['darwin-x64', 'linux-x64', 'linux-arm64'].map((platform) => 'devices ' + platform);
    assert.deepEqual(steps.calls, ['install', 'web', 'binaries', ...devices, 'app'], 'nothing compiled is run');
    assert.equal(result.build, sha);
    const out = join(scratch(t), 'out');
    const parts = await packageRelease({ unsigned, out, channel: 'local', ...common });
    assert.equal(parts.contentId, whole.contentId);
    assert.equal(parts.sha256, whole.sha256);
    assert.deepEqual(json(parts.release), json(whole.release));
    const elsewhere = { archive: '', release: '', devices: [] };
    assert.deepEqual({ ...parts, ...elsewhere, intel: { result: 'passed' } }, { ...whole, ...elsewhere });
    assert.deepEqual(hashFiles(out), hashFiles(dirname(whole.archive)), 'the device programs too');
    assert.equal((await verifyRelease(parts.archive, FAKE_TOOLS)).contentId, whole.contentId);
  }
});

test('signing and packing runs without node_modules, git or the package’s programs, on files that lost their modes', async (t) => {
  const { repo, git } = fixtureRepo(t);
  const home = scratch(t);
  const ran = join(home, 'ran');
  const steps = fakeSteps();
  const { binaries } = steps;
  steps.binaries = (source, testBreak, notices) => {
    binaries(source, testBreak, notices);
    for (const file of ['apps/cli/dist/vibench', 'apps/dispatcher/dist/vibench-dispatcher'])
      write(source, file, `#!/bin/sh\necho "$0" >> '${ran}'\n`, 0o755);
  };
  const { out: unsigned } = compiled(t, repo, { steps });
  // What an artifact between two jobs does to them.
  for (const path of listFiles(unsigned)) chmodSync(join(unsigned, path), 0o644);

  for (const path of ['release', 'public-artifacts.ts'])
    cpSync(join(deploy, path), join(home, 'deploy', path), { recursive: true });
  for (const tool of ['git', 'pnpm', 'mise', 'bun', 'uv', 'python3', 'xz'])
    write(home, 'tools/' + tool, `#!/bin/sh\necho ${tool} >> '${ran}'\nexit 1\n`, 0o755);
  const run = (out: string, ...options: string[]) =>
    spawnSync(
      process.execPath,
      [
        'deploy/release/cli.ts',
        'package',
        unsigned,
        '--out',
        join(home, out),
        '--version',
        '0.21.0-local.1',
        ...options,
      ],
      {
        cwd: home,
        encoding: 'utf8',
        env: {
          PATH: join(home, 'tools') + ':/usr/bin:/bin',
          VIBENCH_CODESIGN: FAKE_CODESIGN,
          VIBENCH_CODESIGN_IDENTITY: TEST_IDENTITY,
          GITHUB_OUTPUT: join(home, 'outputs'),
        },
      },
    );
  const first = run('one');
  assert.equal(first.status, 0, first.stderr);
  const result = JSON.parse(first.stdout);
  assert.ok(!existsSync(ran), existsSync(ran) ? readFileSync(ran, 'utf8') : '');
  const root = scratch(t);
  // -p: the modes the archive records, not what is left of them under this machine's umask.
  execFileSync('tar', ['-xpzf', result.archive, '-C', root]);
  const modes = Object.fromEntries(listFiles(root).map((path) => [path, statSync(join(root, path)).mode & 0o777]));
  assert.deepEqual(
    Object.keys(modes).filter((path) => modes[path] === 0o755),
    ['app/Vibench.app/Contents/MacOS/Vibench', 'bin/vibench', 'bin/vibench-dispatcher'],
  );
  assert.equal(json<BuildManifest>(join(root, 'build.json')).signing?.identity, TEST_IDENTITY);
  const committed = Number(git('show', '-s', '--format=%ct', 'HEAD'));
  for (const path of ['build.json', 'bin/vibench']) assert.equal(statSync(join(root, path)).mtimeMs / 1000, committed);
  // For the jobs after it.
  const outputs = readFileSync(join(home, 'outputs'), 'utf8').split('\n');
  for (const name of ['archive', 'sha256', 'contentId', 'build'])
    assert.ok(outputs.includes(`${name}=${result[name]}`));

  assert.equal(result.compression, 'gzip');
  const second = run('two', '--compression', 'xz');
  assert.equal(second.status, 0, second.stderr);
  const smaller = JSON.parse(second.stdout);
  assert.equal(smaller.contentId, result.contentId, 'what it was given is still unsigned');
  assert.equal(smaller.compression, 'xz');
  assert.notEqual(smaller.sha256, result.sha256);
  assert.ok(!existsSync(ran), 'neither python3 nor xz of the PATH');
  assert.match(run('two').stderr, /already there/);

  // A platform that did not pass is left out here, and the one who asks knows its name.
  const third = run('three', '--without', 'darwin-x64');
  assert.equal(third.status, 0, third.stderr);
  const fewer = JSON.parse(third.stdout);
  assert.deepEqual(fewer.leftOut, ['darwin-x64']);
  assert.deepEqual(
    fewer.devices.map((file: string) => basename(file)),
    ['linux-x64', 'linux-arm64'].flatMap((platform) =>
      ['dispatcher', 'cli'].map((program) => `vibench-${program}-0.21.0-local.1-${platform}`),
    ),
  );
  assert.notEqual(fewer.contentId, result.contentId, 'devices.json does not list it');
  assert.equal(readdirSync(join(home, 'three')).length, 6);
  const typo = run('four', '--without', 'darwin-x86');
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /--without must be one of darwin-x64, linux-x64, linux-arm64: darwin-x86/);
  assert.ok(!existsSync(join(home, 'four')));
});

test('packing refuses files that are not the compiled ones', async (t) => {
  const { repo } = fixtureRepo(t);
  const { out: unsigned } = compiled(t, repo);
  const out = join(scratch(t), 'out');
  const attempt = (change: (root: string) => void) => {
    const copy = join(scratch(t), 'unsigned');
    cpSync(unsigned, copy, { recursive: true });
    change(copy);
    return packageRelease({ unsigned: copy, out, version: '0.21.0-local.1', channel: 'local', ...signed });
  };
  await assert.rejects(
    attempt((root) => write(root, 'package/bin/vibench', 'other')),
    /bin\/vibench/,
  );
  await assert.rejects(
    attempt((root) => write(root, 'package/web/extra.js', '')),
    /web\/extra\.js/,
  );
  await assert.rejects(
    attempt((root) => rmSync(join(root, 'package/LICENSE'))),
    /LICENSE/,
  );
  await assert.rejects(
    attempt((root) => write(root, 'devices/linux-x64/vibench', deviceProgram('linux-x64', 'cli for linux-x65\n'))),
    /linux-x64\/vibench is not/,
  );
  await assert.rejects(
    attempt((root) => rmSync(join(root, 'devices/linux-arm64/vibench-dispatcher'))),
    /missing linux-arm64\/vibench-dispatcher/,
  );
  // What is compiled is checked before it is signed, not only after.
  await assert.rejects(
    attempt((root) => write(root, 'devices/darwin-x64/vibench', deviceProgram('darwin-x64', 'cli for darwin-x65\n'))),
    /darwin-x64\/vibench is not/,
  );
  await assert.rejects(
    attempt((root) => write(root, 'devices/linux-x64/other', '')),
    /linux-x64\/other/,
  );
  await assert.rejects(
    attempt((root) => {
      const file = join(root, 'unsigned.json');
      writeFileSync(file, JSON.stringify({ ...json<object>(file), executables: ['../../outside'] }));
    }),
    /executables/,
  );
  // Written last: a compile that stopped half way has none.
  await assert.rejects(
    attempt((root) => rmSync(join(root, 'unsigned.json'))),
    /unsigned\.json/,
  );
  assert.ok(!existsSync(out));
});

test('the compiled folder is new, and a failed compile leaves none', async (t) => {
  const { repo } = fixtureRepo(t);
  const { out } = compiled(t, repo);
  const steps = fakeSteps();
  assert.throws(() => compileRelease({ repo, ref: 'HEAD', out }, steps), /not empty/);
  assert.deepEqual(steps.calls, []);
  steps.app = () => {
    throw Error('clang failed');
  };
  const failed = join(scratch(t), 'unsigned');
  assert.throws(() => compileRelease({ repo, ref: 'HEAD', out: failed }, steps), /clang failed/);
  assert.ok(!existsSync(failed));
});

test('a stable package is X.Y.Z, signed, and from the commit of its own tag', async (t) => {
  const { repo, sha, git, write: edit, commit } = fixtureRepo(t);
  const out = join(scratch(t), 'out');
  const steps = fakeSteps();
  const build = (options: Partial<Parameters<typeof buildRelease>[0]> = {}) =>
    buildRelease(
      { repo, ref: sha, out, version: '0.21.0', channel: 'stable', now, arch: NO_INTEL, ...signed, ...options },
      steps,
    );
  await assert.rejects(build(), /v0\.21\.0/, 'no tag yet');
  git('tag', 'v0.21.0');
  await assert.rejects(build({ version: undefined }), /--version/);
  await assert.rejects(build({ version: '0.21.0-rc.1' }), /X\.Y\.Z/);
  await assert.rejects(build({ version: '0.21.1' }), /v0\.21\.1/);
  await assert.rejects(build({ signIdentity: undefined }), /VIBENCH_CODESIGN_IDENTITY/);
  await assert.rejects(build({ testBreak: 'server-start' }), /test-break/);
  edit('apps/web/index.html', '<title>next</title>');
  commit();
  await assert.rejects(build({ ref: 'HEAD' }), /v0\.21\.0/, 'the tag is on another commit');
  assert.deepEqual(steps.calls, [], 'refused before any work');

  const release = json<ReleaseManifest>((await build({ ref: 'v0.21.0' })).release);
  assert.deepEqual([release.channel, release.version, release.build], ['stable', '0.21.0', sha]);
  assert.ok(!('promotedFrom' in release));

  // The signing stage has no git: it goes by what the compile stage wrote down.
  const { out: unsigned } = compiled(t, repo);
  const pack = (from: string, version: string) =>
    packageRelease({ unsigned: from, out: join(scratch(t), 'out'), version, channel: 'stable', ...signed });
  await assert.rejects(pack(unsigned, '0.21.0'), /v0\.21\.0/);
  git('tag', 'v0.22.0');
  const { out: tagged } = compiled(t, repo);
  const packed = await pack(tagged, '0.22.0');
  assert.deepEqual([packed.channel, packed.compression], ['stable', 'xz']);
  await assert.rejects(pack(compiled(t, repo, { testBreak: 'server-start' }).out, '0.22.0'), /test-break/);
});

test('a stable package is also made before the public tag, from the private commit tagged source/vX.Y.Z', async (t) => {
  const { repo, sha, git, write: edit, commit } = fixtureRepo(t);
  const out = join(scratch(t), 'out');
  const build = (options: Partial<Parameters<typeof buildRelease>[0]>) =>
    buildRelease({ repo, ref: sha, out, now, arch: NO_INTEL, ...signed, ...options }, fakeSteps());
  const stable = { version: '0.21.0', channel: 'stable' } as const;
  const before = await build({});
  assert.match(before.version, /^0\.21\.0-local\./);
  git('tag', 'source/v0.21.1');
  await assert.rejects(build(stable), /source\/v0\.21\.0/, 'the tag of another version');
  git('tag', 'source/v0.21.0');
  assert.equal(json<ReleaseManifest>((await build(stable)).release).build, sha);
  // 0.21.0-local would be less than what is released, and be offered 0.21.0 as an update.
  edit('apps/web/index.html', '<title>next</title>');
  commit();
  assert.match((await build({ ref: 'HEAD' })).version, /^0\.21\.1-local\./);
});

test('compile from the command line is refused like build: by its options, before any work', (t) => {
  const cli = join(deploy, 'release/cli.ts');
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  const out = join(scratch(t), 'out');
  for (const args of [
    ['compile'],
    ['compile', '--out', out, '--version', '1.0.0'],
    ['package', out],
    ['package', out, '--out', out],
    ['package', '--out', out, '--version', '1.0.0'],
    ['compile', '--out', out, '--compression', 'xz'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /usage: pnpm release/);
  }
  for (const args of [['package', out, '--version', '1.0.0'], ['build']])
    assert.match(run(...args, '--out', out, '--compression', 'zstd').stderr, /--compression must be gzip or xz: zstd/);
  assert.equal(run('compile', '--out', out, '--ref', 'no-such-ref').status, 1);
  assert.deepEqual(readdirSync(dirname(out)), []);
});
