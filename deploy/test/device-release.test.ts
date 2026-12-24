// The two programs of one platform that GitHub makes for a public version (deploy/release/device-release.ts): built and
// tried on a machine of the platform, an Intel Mac's signed on another one.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildDevice, readDevice, signDevice } from '../release/device-release.ts';
import { attachedFiles, attachedLater, DEVICE_PLATFORMS } from '../release/devices.ts';
import { sha256File } from '../release/manifest.ts';
import { assets, unknownAssets, type Release } from '../release/published.ts';
import {
  FAKE_CODESIGN,
  FAKE_TOOLS,
  TEST_IDENTITY,
  deviceProgram,
  fakeSteps,
  fixtureRepo,
  scratch,
} from './release-fixture.ts';

type T = { after(fn: () => void): void };
const VERSION = '0.21.0';
const signed = { signIdentity: TEST_IDENTITY, codesign: FAKE_CODESIGN };

function tagged(t: T, devices?: Parameters<typeof fixtureRepo>[1]) {
  const f = fixtureRepo(t, devices);
  f.git('tag', 'v' + VERSION);
  return f;
}

function build(t: T, repo: string, platform: string, options: { steps?: ReturnType<typeof fakeSteps>; out?: string; arch?: string } = {}) {
  const { steps = fakeSteps(), out = join(scratch(t), 'out'), arch = FAKE_TOOLS.arch } = options;
  return buildDevice({ repo, version: VERSION, platform, out, codesign: FAKE_CODESIGN, arch }, steps);
}

const checksums = (dir: string, platform: (typeof DEVICE_PLATFORMS)[number]) =>
  JSON.parse(readFileSync(join(dir, attachedFiles(VERSION, platform).checksums), 'utf8'));

test('a platform gets its two programs and nothing else is built, from the tag and not from what came after', async (t) => {
  const { repo, sha, commit, write } = tagged(t);
  write('apps/web/index.html', 'later');
  commit('later');
  for (const platform of ['linux-x64', 'linux-arm64'] as const) {
    const steps = fakeSteps();
    const { out, build: from } = await build(t, repo, platform, { steps });
    assert.equal(from, sha);
    assert.deepEqual(steps.calls, ['install', 'devices ' + platform]);
    const [dispatcher, cli] = attachedFiles(VERSION, platform).programs;
    assert.deepEqual([dispatcher, cli], [`vibench-dispatcher-0.21.0-${platform}`, `vibench-cli-0.21.0-${platform}`]);
    assert.deepEqual(readdirSync(out).sort(), [cli, `vibench-devices-0.21.0-${platform}.json`, dispatcher].sort());
    const facts = (name: string) => ({ sha256: sha256File(join(out, name)), size: statSync(join(out, name)).size });
    assert.deepEqual(checksums(out, platform), {
      schema: 1,
      version: VERSION,
      platform,
      build: sha,
      programs: { dispatcher: facts(dispatcher), cli: facts(cli) },
    });
    assert.deepEqual(readFileSync(join(out, cli)), deviceProgram(platform, `cli for ${platform}\n`));
    assert.throws(() => signDevice(out, signed), /not waiting for a signature/);
  }
});

test('the programs carry the licenses of what is in them, without the page', async (t) => {
  const { repo } = tagged(t);
  const steps = fakeSteps();
  let text = '';
  const { devices } = steps;
  steps.devices = (source, platform, notices) => {
    devices(source, platform, notices);
    text = readFileSync(join(source, 'apps/cli/src/licenses.ts'), 'utf8');
  };
  await build(t, repo, 'linux-x64', { steps });
  for (const part of ['fixture license', 'fixture-cli', 'fixture-dispatcher', 'bun-v1.4.2']) assert.ok(text.includes(part), part);
});

test('an Intel Mac’s are signed with the Developer ID before they count, and never run there', async (t) => {
  const { repo, sha } = tagged(t);
  const { out } = await build(t, repo, 'darwin-x64');
  const { programs, unsigned } = checksums(out, 'darwin-x64');
  assert.equal(unsigned, true);
  assert.throws(() => signDevice(out, { codesign: FAKE_CODESIGN }), /VIBENCH_CODESIGN_IDENTITY/);
  assert.equal(signDevice(out, signed).build, sha);
  const after = readDevice(out);
  assert.equal(after.unsigned, undefined);
  for (const [program, name] of [
    ['dispatcher', 'vibench-dispatcher-0.21.0-darwin-x64'],
    ['cli', 'vibench-cli-0.21.0-darwin-x64'],
  ] as const) {
    assert.match(
      readFileSync(join(out, name), 'latin1'),
      new RegExp(`# fake-signature dev\\.vibench\\.${program}\\|Developer ID Application: Test Person \\(TEAM123456\\)\n$`),
    );
    assert.notEqual(after.programs[program].sha256, programs[program].sha256);
    assert.equal(after.programs[program].sha256, sha256File(join(out, name)));
  }
  assert.throws(() => signDevice(out, signed), /not waiting for a signature/);

  // An identity that is none: as codesign leaves it, ad-hoc.
  const other = await build(t, repo, 'darwin-x64');
  assert.throws(() => signDevice(other.out, { ...signed, signIdentity: '-' }), /without a Developer ID/);
});

test('programs that do not run, or cannot be tried on this machine, leave nothing', async (t) => {
  const { repo } = tagged(t);
  const broken = (text: string) => {
    const steps = fakeSteps();
    const { devices } = steps;
    steps.devices = (source, platform) => {
      devices(source, platform);
      writeFileSync(join(source, 'apps/dispatcher/dist', platform, 'vibench-dispatcher'), deviceProgram(platform, '\n' + text));
    };
    return steps;
  };
  const elsewhere = process.arch === 'arm64' ? 'linux-x64' : 'linux-arm64';
  for (const [platform, options, reason] of [
    ['linux-arm64', { steps: broken('broken --version\n') }, /linux-arm64\/vibench-dispatcher --version: 134 .*injected failure/],
    ['linux-x64', { steps: broken('broken start\n') }, /did not open its database: exit 134.*injected failure/s],
    [elsewhere, { arch: '' }, /not run, this machine is not linux-/],
  ] as const) {
    const out = join(scratch(t), 'out');
    await assert.rejects(build(t, repo, platform, { ...options, out }), reason);
    assert.ok(!existsSync(out));
  }
});

test('refused before any work: an unknown platform, a folder with something in it, no such version', async (t) => {
  const { repo } = tagged(t);
  const steps = fakeSteps();
  await assert.rejects(build(t, repo, 'darwin-arm64', { steps }), /must be one of darwin-x64, linux-x64, linux-arm64/);
  const out = scratch(t);
  writeFileSync(join(out, 'left'), '');
  await assert.rejects(build(t, repo, 'linux-x64', { steps, out }), /is not empty/);
  await assert.rejects(
    buildDevice({ repo, version: '0.22.0', platform: 'linux-x64', out: join(out, 'x') }, steps),
    /v0\.22\.0/,
  );
  assert.deepEqual(steps.calls, []);
  const { repo: older } = tagged(t, { devices: ['linux-x64'] });
  await assert.rejects(build(t, older, 'linux-arm64'), /does not build programs for linux-arm64/);
});

test('a folder that is not exactly what was described is refused', async (t) => {
  const { repo } = tagged(t);
  const [dispatcher, cli] = attachedFiles(VERSION, 'linux-x64').programs;
  for (const [change, reason] of [
    [(dir: string) => writeFileSync(join(dir, cli), deviceProgram('linux-x64', 'other\n')), /vibench-cli-0\.21\.0-linux-x64 is not the one in vibench-devices-/],
    [(dir: string) => rmSync(join(dir, dispatcher)), /missing vibench-dispatcher-0\.21\.0-linux-x64/],
    [(dir: string) => writeFileSync(join(dir, 'other'), ''), /extra file other/],
    [(dir: string) => rmSync(join(dir, attachedFiles(VERSION, 'linux-x64').checksums)), /exactly one/],
    [
      (dir: string) => {
        const file = join(dir, attachedFiles(VERSION, 'linux-x64').checksums);
        writeFileSync(file, readFileSync(file, 'utf8').replace('"version": "0.21.0"', '"version": "0.20.0"'));
      },
      /not the checksums of 0\.20\.0/,
    ],
  ] as const) {
    const { out } = await build(t, repo, 'linux-x64');
    change(out);
    assert.throws(() => readDevice(out), reason);
  }
});

test('nine files can come to a Release after it is public', () => {
  assert.deepEqual(attachedLater('1.3.5').sort(), [
    'vibench-cli-1.3.5-darwin-x64',
    'vibench-cli-1.3.5-linux-arm64',
    'vibench-cli-1.3.5-linux-x64',
    'vibench-devices-1.3.5-darwin-x64.json',
    'vibench-devices-1.3.5-linux-arm64.json',
    'vibench-devices-1.3.5-linux-x64.json',
    'vibench-dispatcher-1.3.5-darwin-x64',
    'vibench-dispatcher-1.3.5-linux-arm64',
    'vibench-dispatcher-1.3.5-linux-x64',
  ]);
});

test('those nine are expected on a public Release and on no draft; any other file never is', () => {
  const later = attachedLater('1.3.5');
  const release = (draft: boolean, ...names: string[]): Release => ({
    tag_name: 'v1.3.5',
    draft,
    prerelease: false,
    target_commitish: 'master',
    assets: names.map((name) => ({ name, digest: 'sha256:1' })),
  });
  const another = 'vibench-cli-1.3.6-linux-x64';
  assert.deepEqual(unknownAssets(release(false, 'install.sh', ...later), ['install.sh']), []);
  assert.deepEqual(unknownAssets(release(false, 'install.sh', ...later, another), ['install.sh']), [another]);
  assert.deepEqual(unknownAssets(release(true, 'install.sh', ...later), ['install.sh']), later);
  assert.throws(() => assets(release(true, later[0]), [], false), /额外文件/);
});
