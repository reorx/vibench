// What a local build removes of the ones before it (deploy/release/tidy.ts, #183): the packages beyond the newest two
// with everything that lies next to them, and nothing that something still needs or that is not a local build's.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdirSync, openSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildRelease, type BuildOptions } from '../release/build.ts';
import { DEVICE_PLATFORMS, devicePrograms } from '../release/devices.ts';
import { archiveName, releaseFileFor, type Channel, type ReleaseManifest } from '../release/manifest.ts';
import { removeOlder } from '../release/tidy.ts';
import { FAKE_CODESIGN, NO_INTEL, TEST_IDENTITY, fakeSteps, fixtureRepo, scratch } from './release-fixture.ts';

type T = { after(fn: () => void): void };

/** Oldest first. Neither the order of the names nor that of the versions: 1.2.9 was built after 1.2.10. */
const [FIRST, SECOND, THIRD, FOURTH] = [
  '1.2.5-local.202612211545',
  '1.2.10-local.202612221438',
  '1.2.9-local.202612230231',
  '1.2.12-local.202612230952',
] as const;

const filesOf = (version: string) => [
  archiveName(version),
  releaseFileFor(archiveName(version)),
  ...devicePrograms(DEVICE_PLATFORMS).map((each) => each.released(version)),
];
const list = (dir: string) => readdirSync(dir).sort();
const all = (...versions: string[]) => versions.flatMap(filesOf).sort();

/** The files of a package of `version` in `dir`, as a build leaves them. */
function place(dir: string, version: string, channel: Channel = 'local', createdAt = '2026-12-23T00:00:00.000Z'): void {
  const release: ReleaseManifest = {
    schema: 1,
    version,
    channel,
    build: 'a'.repeat(40),
    contentId: 'b'.repeat(64),
    archive: archiveName(version),
    sha256: 'c'.repeat(64),
    size: 1,
    createdAt,
  };
  for (const name of filesOf(version))
    writeFileSync(join(dir, name), name.endsWith('.json') ? JSON.stringify(release) : name);
}

function world(t: T, versions: readonly string[] = [FIRST, SECOND, THIRD, FOURTH]) {
  const root = scratch(t);
  const [dir, home] = [join(root, 'out'), join(root, 'home')];
  mkdirSync(dir);
  mkdirSync(join(home, 'run'), { recursive: true });
  for (const version of versions) place(dir, version);
  const logged: string[] = [];
  /** As after a build of the newest one. */
  const tidy = () =>
    removeOlder(dir, { keep: 2, home, built: versions.at(-1)!, log: (line: string) => logged.push(line) });
  const install = (current: string, history: object[]) => {
    symlinkSync(`versions/${current}`, join(home, 'current'));
    writeFileSync(join(home, 'run/state.json'), JSON.stringify({ current, previous: null, history }));
  };
  return { dir, home, logged, tidy, install };
}

/** A build with stand-ins for the steps, at a time after all of the above. */
function build(repo: string, out: string, options: Partial<BuildOptions>, steps = fakeSteps()) {
  const now = () => new Date('2026-12-23T11:24:00Z');
  return buildRelease({ repo, ref: 'HEAD', out, codesign: FAKE_CODESIGN, arch: NO_INTEL, now, ...options }, steps);
}

test('a local build leaves itself and the one built before it; the older ones go with all their files', async (t) => {
  const { dir, home } = world(t);
  const { repo } = fixtureRepo(t);
  const logged: string[] = [];
  const log = (line: string) => logged.push(line);
  const built = await build(repo, dir, { tidy: { keep: 2, home }, log });
  assert.equal(built.version, '0.21.0-local.202612231124', 'the lowest version, and the newest package');
  assert.deepEqual(list(dir), all(FOURTH, built.version));
  const said = logged.at(-1)!;
  for (const version of [FIRST, SECOND, THIRD]) assert.ok(said.includes(version), said);
});

test('only a finished local build that was asked to removes anything', async (t) => {
  const { dir, home } = world(t);
  const { repo } = fixtureRepo(t);
  const before = list(dir);
  const tidy = { keep: 2, home };

  const broken = fakeSteps();
  broken.smoke = () => {
    throw new Error('it does not run');
  };
  await assert.rejects(build(repo, dir, { tidy }, broken), /it does not run/);
  assert.deepEqual(list(dir), before, 'a failed build');

  const nightly = { version: '1.3.0-nightly.1', channel: 'nightly', signIdentity: TEST_IDENTITY } as const;
  await build(repo, dir, { ...nightly, compression: 'gzip', tidy });
  assert.deepEqual(list(dir), [...before, ...filesOf(nightly.version)].sort(), 'a build to publish');

  const { version } = await build(repo, dir, {});
  assert.deepEqual(list(dir), [...before, ...filesOf(nightly.version), ...filesOf(version)].sort(), 'not asked to');
});

test('a package that cannot be tidied after is still built, with a warning', async (t) => {
  const { dir, home } = world(t);
  const { repo } = fixtureRepo(t);
  writeFileSync(join(home, 'run/state.json'), '{ not JSON');
  const before = list(dir);
  const logged: string[] = [];
  const built = await build(repo, dir, { tidy: { keep: 2, home }, log: (line) => logged.push(line) });
  assert.deepEqual(list(dir), [...before, ...filesOf(built.version)].sort());
  assert.match(logged.at(-1)!, /^warning: .*older packages.*JSON/);
});

test('nightly packages, versions someone chose and files of no package stay, and do not count', (t) => {
  const { dir, tidy } = world(t);
  place(dir, '1.3.0-nightly.20261223.1', 'nightly');
  place(dir, '1.3.0-rc.1');
  // Called like a local build, and not one by its release.json.
  place(dir, '1.2.4-local.202612010000', 'nightly');
  // No package: the build was cut short, or is putting its files there right now.
  const unfinished = filesOf('1.2.4-local.202612020000').slice(1);
  for (const name of [...unfinished, 'notes.txt', 'vibench-cli-1.2.4-local.202612030000-linux-x64'])
    writeFileSync(join(dir, name), '{}');
  mkdirSync(join(dir, archiveName('1.2.4-local.202612040000')));
  const others = list(dir).filter((name) => !all(FIRST, SECOND, THIRD, FOURTH).includes(name));

  tidy();
  assert.deepEqual(list(dir), [...others, ...filesOf(THIRD), ...filesOf(FOURTH)].sort());
});

test('stable packages count with the local ones, by when they were built; the installed one stays', (t) => {
  const { dir, tidy, install } = world(t);
  place(dir, '1.3.1', 'stable', '2026-12-22T00:00:00.000Z');
  place(dir, '1.4.0', 'stable', '2026-12-23T10:00:00.000Z');
  tidy();
  assert.deepEqual(list(dir), all('1.4.0', FOURTH));
  place(dir, '1.3.2', 'stable', '2026-12-22T00:00:00.000Z');
  install('1.3.2', []);
  tidy();
  assert.deepEqual(list(dir), all('1.3.2', '1.4.0', FOURTH));
});

test('the package just built stays, however old its version says it is', (t) => {
  const { dir, tidy } = world(t, [SECOND, THIRD, FOURTH, FIRST]);
  tidy();
  assert.deepEqual(list(dir), all(THIRD, FOURTH, FIRST));
});

test('the installed version keeps its package, which `release stable` publishes; the one before it does not', (t) => {
  const { dir, logged, tidy, install } = world(t);
  install(SECOND, [{ kind: 'upgrade', from: FIRST, to: SECOND }]);
  tidy();
  assert.deepEqual(list(dir), all(SECOND, THIRD, FOURTH));
  assert.ok(
    logged.some((line) => line.includes(SECOND) && line.includes('installed')),
    logged.join('\n'),
  );
});

test('after a rollback the version it left keeps its package too: `vibench upgrade --from` goes back up with it', (t) => {
  const oldest = '1.2.4-local.202612010000';
  const { dir, tidy, install } = world(t, [oldest, FIRST, SECOND, THIRD, FOURTH]);
  install(FIRST, [
    { kind: 'upgrade', from: FIRST, to: SECOND },
    { kind: 'rollback', from: SECOND, to: FIRST },
  ]);
  tidy();
  assert.deepEqual(list(dir), all(FIRST, SECOND, THIRD, FOURTH));
});

test('a package a process has open stays until a later build', (t) => {
  const { dir, logged, tidy } = world(t);
  // deploy_all.sh has the tar open from the build to the end; any file of a package will do.
  const fd = openSync(join(dir, devicePrograms(DEVICE_PLATFORMS)[0]!.released(FIRST)), 'r');
  try {
    tidy();
  } finally {
    closeSync(fd);
  }
  assert.deepEqual(list(dir), all(FIRST, THIRD, FOURTH));
  assert.ok(
    logged.some((line) => line.includes(FIRST) && line.includes('in use')),
    logged.join('\n'),
  );
  tidy();
  assert.deepEqual(list(dir), all(THIRD, FOURTH));
});

test('a package a running command was given stays, open or not', async (t) => {
  const { dir, tidy } = world(t);
  // Reads its standard input first, and has not opened the package.
  const command = spawn('/bin/cat', ['-', join(dir, archiveName(SECOND))], { stdio: ['pipe', 'ignore', 'ignore'] });
  await once(command, 'spawn');
  try {
    tidy();
  } finally {
    command.kill();
    await once(command, 'exit');
  }
  assert.deepEqual(list(dir), all(SECOND, THIRD, FOURTH));
});
