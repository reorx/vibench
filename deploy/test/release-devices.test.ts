// The device programs of a version (deploy/release/devices.ts, kb/plans/2026-12-22-device-pack.md): built with the
// package, next to it under the names a Release has them by, and vouched for by devices.json in it. The ones for an
// Intel Mac are signed like the package's own two.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { DEVICE_PLATFORMS as KNOWN_TO_THE_SERVER } from '../../packages/protocol/src/platforms.ts';
import { buildRelease, type BuildOptions } from '../release/build.ts';
import {
  DEVICE_PLATFORMS,
  deviceFiles,
  devicePrograms,
  parseDevices,
  type DevicesManifest,
} from '../release/devices.ts';
import {
  contentIdOf,
  hashFiles,
  PLATFORM,
  sha256File,
  type BuildManifest,
  type ReleaseManifest,
} from '../release/manifest.ts';
import { verifyRelease } from '../release/verify.ts';
import {
  FAKE_CODESIGN,
  FAKE_TOOLS,
  NO_INTEL,
  TEST_IDENTITY,
  deviceProgram,
  fakeSteps,
  fixtureRepo,
  machO,
  scratch,
} from './release-fixture.ts';

type T = { after(fn: () => void): void };
const json = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T;
const verify = (archive: string) => verifyRelease(archive, FAKE_TOOLS);
const VERSION = '0.21.0-local.1';
const NAMES = [
  'vibench-dispatcher-0.21.0-local.1-darwin-x64',
  'vibench-cli-0.21.0-local.1-darwin-x64',
  'vibench-dispatcher-0.21.0-local.1-linux-x64',
  'vibench-cli-0.21.0-local.1-linux-x64',
  'vibench-dispatcher-0.21.0-local.1-linux-arm64',
  'vibench-cli-0.21.0-local.1-linux-arm64',
];

function build(t: T, repo: string, options: Partial<BuildOptions> = {}, steps = fakeSteps()) {
  const out = options.out ?? join(scratch(t), 'out');
  return buildRelease({ repo, ref: 'HEAD', version: VERSION, out, ...FAKE_TOOLS, ...options }, steps);
}

function unpack(t: T, archive: string): string {
  const root = scratch(t);
  execFileSync('tar', ['-xf', archive, '-C', root]);
  return root;
}

/** A program as the compile stage leaves it, then signed by the fake codesign. */
const signedBy = (bytes: Buffer, identifier: string, identity: string) =>
  Buffer.concat([bytes, Buffer.from(`# fake-signature ${identifier}|${identity}\n`)]);
const identifiers = { dispatcher: 'dev.vibench.dispatcher', cli: 'dev.vibench.cli' };

/** The package and its programs again in another folder, with `bytes` for one that its devices.json vouches for. */
function vouched(t: T, archive: string, name: string, bytes: Buffer): string {
  const out = scratch(t);
  for (const each of NAMES) writeFileSync(join(out, each), readFileSync(join(dirname(archive), each)));
  writeFileSync(join(out, name), bytes);
  const root = unpack(t, archive);
  const devices = json<DevicesManifest>(join(root, 'devices.json'));
  const { platform, program } = devicePrograms(DEVICE_PLATFORMS).find((each) => each.released(VERSION) === name)!;
  devices.platforms[platform]![program] = { sha256: sha256File(join(out, name)), size: bytes.length };
  writeFileSync(join(root, 'devices.json'), JSON.stringify(devices));
  const files = hashFiles(root, ['build.json']);
  const contentId = contentIdOf(files);
  writeFileSync(
    join(root, 'build.json'),
    JSON.stringify({ ...json<object>(join(root, 'build.json')), files, contentId }),
  );
  const tar = join(out, basename(archive));
  execFileSync('tar', ['-czf', tar, '-C', root, '.']);
  const release = json<ReleaseManifest>(archive.replace(/\.tar\.gz$/, '.release.json'));
  const facts = { contentId, sha256: sha256File(tar), size: statSync(tar).size };
  writeFileSync(tar.replace(/\.tar\.gz$/, '.release.json'), JSON.stringify({ ...release, ...facts }));
  return tar;
}

test('the six programs are next to the package as compiled, the Mac ones signed, and devices.json has their SHA-256', async (t) => {
  const { repo } = fixtureRepo(t);
  const previous = process.umask(0o077);
  const result = await build(t, repo).finally(() => process.umask(previous));
  const out = dirname(result.archive);
  assert.deepEqual(
    result.devices,
    NAMES.map((name) => join(out, name)),
  );
  assert.deepEqual(
    deviceFiles(parseDevices(readFileSync(join(unpack(t, result.archive), 'devices.json'), 'utf8')), VERSION),
    NAMES,
  );
  for (const { platform, program, released } of devicePrograms(DEVICE_PLATFORMS)) {
    const compiled = deviceProgram(platform, `${program} for ${platform}\n`);
    const expected = platform === 'darwin-x64' ? signedBy(compiled, identifiers[program], '-') : compiled;
    assert.deepEqual(readFileSync(join(out, released(VERSION))), expected, released(VERSION));
  }
  for (const file of result.devices) assert.equal(statSync(file).mode & 0o777, 0o644, file);

  const root = unpack(t, result.archive);
  const entry = (name: string) => ({ sha256: sha256File(join(out, name)), size: statSync(join(out, name)).size });
  assert.deepEqual(json(join(root, 'devices.json')), {
    schema: 1,
    platforms: {
      'darwin-x64': { dispatcher: entry(NAMES[0]), cli: entry(NAMES[1]) },
      'linux-x64': { dispatcher: entry(NAMES[2]), cli: entry(NAMES[3]) },
      'linux-arm64': { dispatcher: entry(NAMES[4]), cli: entry(NAMES[5]) },
    },
  });
  const { files } = json<BuildManifest>(join(root, 'build.json'));
  assert.equal(files['devices.json'], sha256File(join(root, 'devices.json')));
  const programs = NAMES.map((name) => sha256File(join(out, name)));
  assert.ok(!Object.values(files).some((sha) => programs.includes(sha)), 'the package does not carry them');
  assert.deepEqual((await verify(result.archive)).devices, ['darwin-x64', 'linux-x64', 'linux-arm64']);
});

test('the Mac programs are signed as the package’s own two are, ad-hoc without an identity, and no Linux one is', async (t) => {
  const { repo } = fixtureRepo(t);
  const args = join(scratch(t), 'args');
  process.env.FAKE_CODESIGN_ARGS = args;
  t.after(() => delete process.env.FAKE_CODESIGN_ARGS);
  for (const signIdentity of [TEST_IDENTITY, undefined]) {
    writeFileSync(args, '');
    const { archive } = await build(t, repo, { signIdentity });
    const devices = readFileSync(args, 'utf8')
      .split('\n')
      .filter((call) => /\/(darwin|linux)-/.test(call))
      .slice(-2) // Before the package's: as they are signed to be tried.
      .map((call) => call.replace(/\S*\/(?=entitlements\.plist|darwin-|linux-)/g, ''));
    const how = signIdentity ? `--sign ${signIdentity} --force --timestamp` : '--sign - --force';
    const signing = `${how} --options runtime --entitlements entitlements.plist --identifier`;
    assert.deepEqual(devices, [
      `${signing} dev.vibench.dispatcher darwin-x64/vibench-dispatcher`,
      `${signing} dev.vibench.cli darwin-x64/vibench`,
    ]);
    // The bytes devices.json vouches for are the signed ones.
    const { signatures } = await verify(archive);
    assert.equal(signatures['darwin-x64/vibench-dispatcher'], signIdentity ?? 'adhoc');
    assert.equal(signatures['darwin-x64/vibench'], signIdentity ?? 'adhoc');
  }
});

test('verify refuses a Mac program signed by someone else, as something else, or not for sure an Intel one', async (t) => {
  const { repo } = fixtureRepo(t);
  const [name] = NAMES;
  const bytes = machO('x\n');
  const other = 'Developer ID Application: Someone Else (OTHER12345)';
  for (const signIdentity of [TEST_IDENTITY, undefined]) {
    const { archive } = await build(t, repo, { signIdentity });
    const own = signIdentity ?? '-';
    const refused = (program: Buffer, reason: RegExp) =>
      assert.rejects(() => verify(vouched(t, archive, name, program)), reason);
    assert.ok((await verify(vouched(t, archive, name, signedBy(bytes, 'dev.vibench.dispatcher', own)))).ok);
    for (const [identifier, identity] of [
      ['dev.vibench.dispatcher', other],
      ['dev.vibench.dispatcher', signIdentity ? '-' : TEST_IDENTITY],
      ['dev.vibench.cli', own],
    ] as const)
      await refused(signedBy(bytes, identifier, identity), /darwin-x64\/vibench-dispatcher is signed by/);
    // As Bun left it: what it had, if anything, is not valid, which the fake cannot tell.
    await refused(bytes, /darwin-x64\/vibench-dispatcher is signed by adhoc \(a\.out\)/);

    const notIntel = new RegExp(`${name} is not a program for darwin-x64`);
    const universal = Buffer.concat([Buffer.from('cafebabe00000002', 'hex'), bytes]);
    const library = Buffer.from(bytes);
    library.writeUInt32LE(6, 12);
    for (const wrong of [machO('x\n', 0x0100000c), universal, library, deviceProgram('linux-x64', 'x\n')])
      await refused(signedBy(wrong, 'dev.vibench.dispatcher', own), notIntel);
  }
});

test('verify runs the packed Mac programs where Intel programs run, and only says what came of it', async (t) => {
  const { repo } = fixtureRepo(t);
  const { archive } = await build(t, repo);
  assert.deepEqual((await verify(archive)).intel, { result: 'passed' });
  const { ok, intel } = await verifyRelease(archive, { ...FAKE_TOOLS, arch: NO_INTEL });
  assert.ok(ok);
  assert.equal(intel!.result, 'not run');
  assert.match(JSON.stringify(intel), /Rosetta/);

  const broken = vouched(t, archive, NAMES[1], signedBy(machO('broken --version\n'), 'dev.vibench.cli', '-'));
  const report = await verify(broken);
  assert.ok(report.ok, 'the host’s release goes on');
  assert.equal(report.intel!.result, 'failed');
  assert.match(JSON.stringify(report.intel), /darwin-x64\/vibench --version: 134 .*injected failure/);
});

/** Steps whose Intel program for `app` has `text` in it. */
function stepsWith(app: 'cli' | 'dispatcher', text: string) {
  const steps = fakeSteps();
  const { devices } = steps;
  const file = app === 'cli' ? 'vibench' : 'vibench-dispatcher';
  steps.devices = (source, platform) => {
    devices(source, platform);
    if (platform === 'darwin-x64')
      writeFileSync(join(source, 'apps', app, 'dist/darwin-x64', file), machO(text + '\n'));
  };
  return steps;
}

test('programs for an Intel Mac that do not run are left out, and the package is made with the rest', async (t) => {
  const { repo } = fixtureRepo(t);
  for (const [app, text, reason] of [
    ['cli', 'broken --version', /darwin-x64\/vibench --version: 134 .*injected failure/],
    ['dispatcher', 'broken start', /Dispatcher did not open its database: exit 134.*injected failure/],
  ] as const) {
    const logged: string[] = [];
    const result = await build(t, repo, { log: (line) => logged.push(line) }, stepsWith(app, text));
    assert.deepEqual(result.leftOut, ['darwin-x64']);
    assert.equal(result.intel!.result, 'failed');
    assert.match(JSON.stringify(result.intel), reason);
    assert.ok(logged.some((line) => /^!!! WITHOUT .*darwin-x64/.test(line)), logged.join('\n'));
    assert.deepEqual(
      readdirSync(dirname(result.archive)).filter((name) => /^vibench-(dispatcher|cli)-/.test(name)).sort(),
      NAMES.slice(2).sort(),
    );
    assert.deepEqual(result.devices.map((file) => basename(file)), NAMES.slice(2));
    const { platforms } = json<DevicesManifest>(join(unpack(t, result.archive), 'devices.json'));
    assert.deepEqual(Object.keys(platforms), ['linux-x64', 'linux-arm64']);
    const { devices, intel } = await verify(result.archive);
    assert.deepEqual([devices, intel], [['linux-x64', 'linux-arm64'], null]);
  }
});

test('programs that were not tried go out, with a warning', async (t) => {
  const { repo } = fixtureRepo(t);
  const logged: string[] = [];
  const options = { arch: NO_INTEL, log: (line: string) => logged.push(line) };
  const { devices, leftOut, intel } = await build(t, repo, options, stepsWith('cli', 'broken --version'));
  assert.deepEqual([devices.length, leftOut, intel!.result], [6, [], 'not run']);
  assert.ok(logged.some((line) => /^warning: .*not tried.*Rosetta/.test(line)), logged.join('\n'));
});

test('what is tried is signed with the options of what is packed: only the identity and its timestamp differ', async (t) => {
  const { repo } = fixtureRepo(t);
  const args = join(scratch(t), 'args');
  process.env.FAKE_CODESIGN_ARGS = args;
  t.after(() => delete process.env.FAKE_CODESIGN_ARGS);
  await build(t, repo, { signIdentity: TEST_IDENTITY });
  const calls = readFileSync(args, 'utf8')
    .split('\n')
    .filter((call) => call.includes('/darwin-x64/'))
    .map((call) => call.replace(/\S*\/(?=darwin-x64)/, ''));
  assert.equal(calls.length, 4);
  const tried = calls.slice(0, 2);
  assert.ok(tried.every((call) => call.startsWith('--sign - --force --options runtime ')), tried.join('\n'));
  assert.deepEqual(
    calls.slice(2).map((call) => call.replace(`--sign ${TEST_IDENTITY} --force --timestamp`, '--sign - --force')),
    tried,
  );
});

test('verify refuses a program next to the package that is missing, changed or for another processor', async (t) => {
  const { repo } = fixtureRepo(t);
  const { archive } = await build(t, repo);
  for (const name of NAMES) {
    const file = join(dirname(archive), name);
    const bytes = readFileSync(file);
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] ^= 1;
    writeFileSync(file, changed);
    await assert.rejects(() => verify(archive), new RegExp(`${name} is not the one in devices\\.json`));
    rmSync(file);
    await assert.rejects(() => verify(archive), new RegExp(`missing ${name}`));
    writeFileSync(file, bytes);
  }
  assert.ok((await verify(archive)).ok);

  // devices.json vouches for it, but it does not run there.
  const name = NAMES[2];
  const tar = vouched(t, archive, name, deviceProgram('linux-arm64', 'x'));
  await assert.rejects(() => verify(tar), new RegExp(`${name} is not a program for linux-x64`));
});

test('a program compiled for another processor, or not compiled, fails the build and leaves nothing', async (t) => {
  const { repo } = fixtureRepo(t);
  for (const [change, reason] of [
    [
      (file: string) => writeFileSync(file, deviceProgram('linux-x64', '')),
      /linux-arm64\/vibench is not a program for/,
    ],
    [(file: string) => writeFileSync(file, ''), /linux-arm64\/vibench is not a program for/],
    [(file: string) => rmSync(file), /ENOENT.*linux-arm64\/vibench/],
  ] as const) {
    const steps = fakeSteps();
    const { devices } = steps;
    steps.devices = (source, platform) => {
      devices(source, platform);
      if (platform === 'linux-arm64') change(join(source, 'apps/cli/dist/linux-arm64/vibench'));
    };
    const out = join(scratch(t), 'out');
    await assert.rejects(build(t, repo, { out }, steps), reason);
    assert.ok(!existsSync(out));
  }
});

test('a commit that builds only the Linux programs makes them as it always did', async (t) => {
  const { repo } = fixtureRepo(t, { devices: ['linux-x64', 'linux-arm64'] });
  const { archive, devices } = await build(t, repo, { signIdentity: TEST_IDENTITY });
  assert.deepEqual(
    devices.map((file) => basename(file)),
    NAMES.slice(2),
  );
  const { platforms } = json<DevicesManifest>(join(unpack(t, archive), 'devices.json'));
  assert.deepEqual(Object.keys(platforms), ['linux-x64', 'linux-arm64']);
  assert.equal(platforms['linux-x64']!.cli.sha256, sha256File(join(dirname(archive), NAMES[3])));
  assert.deepEqual(Object.keys((await verify(archive)).signatures), ['vibench', 'vibench-dispatcher', 'Vibench.app']);
});

test('a commit without the build scripts still builds: no devices.json, no programs', async (t) => {
  const { repo } = fixtureRepo(t, { devices: [] });
  const result = await build(t, repo);
  assert.deepEqual(result.devices, []);
  assert.deepEqual(readdirSync(dirname(result.archive)).sort(), [
    'vibench-0.21.0-local.1-darwin-arm64.release.json',
    'vibench-0.21.0-local.1-darwin-arm64.tar.gz',
  ]);
  assert.ok(!existsSync(join(unpack(t, result.archive), 'devices.json')));
  assert.deepEqual((await verify(result.archive)).devices, []);
});

test('a stable package goes without device programs, any other with them, unless it is said which', async (t) => {
  const { repo, git } = fixtureRepo(t);
  git('tag', 'v0.21.0');
  const stable = { version: '0.21.0', channel: 'stable', compression: 'gzip', signIdentity: TEST_IDENTITY } as const;
  const none = ['install', 'web', 'binaries', 'app', 'smoke'];
  const all = [...none.slice(0, 3), ...DEVICE_PLATFORMS.map((platform) => 'devices ' + platform), ...none.slice(3)];
  for (const [options, expected] of [
    [stable, none],
    [{ ...stable, devices: 'local' }, all],
    [{}, all],
    [{ devices: 'none' }, none],
  ] as const) {
    const steps = fakeSteps();
    const result = await build(t, repo, options, steps);
    assert.deepEqual(steps.calls, expected, JSON.stringify(options));
    const without = expected === none;
    assert.equal(result.devices.length, without ? 0 : 6);
    assert.equal(existsSync(join(unpack(t, result.archive), 'devices.json')), !without);
    assert.deepEqual([result.leftOut, result.intel], [[], without ? null : { result: 'passed' }]);
    assert.ok((await verify(result.archive)).ok);
  }
  const steps = fakeSteps();
  await assert.rejects(build(t, repo, { devices: 'github' as 'none' }, steps), /--devices must be none or local: github/);
  assert.deepEqual(steps.calls, []);
});

test('build refuses before any work when a program of that version is there, and cleans up after a failed copy', async (t) => {
  const { repo } = fixtureRepo(t);
  const out = join(scratch(t), 'out');
  mkdirSync(out);
  writeFileSync(join(out, NAMES[5]), 'left');
  const steps = fakeSteps();
  await assert.rejects(build(t, repo, { out }, steps), new RegExp(`${NAMES[5]} is already there`));
  assert.deepEqual(steps.calls, []);
  rmSync(join(out, NAMES[5]));

  // The copy into the folder stops at the third program.
  steps.smoke = () => mkdirSync(join(out, NAMES[2]));
  await assert.rejects(build(t, repo, { out }, steps));
  assert.deepEqual(readdirSync(out), [NAMES[2]], 'only what was not ours');
});

test('devices.json is refused unless it lists both programs of known platforms', () => {
  const each = { sha256: 'a'.repeat(64), size: 1 };
  const both = { dispatcher: each, cli: each };
  const parse = (platforms: unknown, schema = 1) => parseDevices(JSON.stringify({ schema, platforms }));
  assert.deepEqual(Object.keys(parse({ 'linux-x64': both }).platforms), ['linux-x64']);
  for (const [platforms, reason] of [
    [{}, /platforms/],
    [[], /platforms/],
    [{ 'linux-x64': { cli: each } }, /linux-x64/],
    [{ 'linux-x64': { ...both, other: each } }, /linux-x64/],
    [{ '../x': both }, /unknown platform/],
    [{ 'linux-x64': { ...both, cli: { ...each, size: 0 } } }, /size/],
    [{ 'linux-x64': { ...both, cli: { ...each, sha256: 'A'.repeat(64) } } }, /sha256/],
  ] as const)
    assert.throws(() => parse(platforms), reason, JSON.stringify(platforms));
  assert.throws(() => parse({ 'linux-x64': both }, 2), /schema/);
});

test('the platforms are the ones the Server sends programs for, and both apps have a script for each', () => {
  assert.deepEqual([PLATFORM, ...DEVICE_PLATFORMS].sort(), [...KNOWN_TO_THE_SERVER].sort());
  for (const { platform, built } of devicePrograms(DEVICE_PLATFORMS)) {
    const [, app, out] = /^(apps\/\w+)\/(.*)$/.exec(built)!;
    const { scripts } = json<{ scripts: Record<string, string> }>(
      join(import.meta.dirname, '../..', app, 'package.json'),
    );
    const script = scripts['build:' + platform] ?? '';
    assert.ok(
      script.includes(`--target=bun-${platform} `) && script.endsWith(`--outfile ${out}`),
      `${app} ${platform}`,
    );
  }
});
