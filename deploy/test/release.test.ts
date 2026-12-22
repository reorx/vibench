// deploy/release/: building a package from a commit and verifying it (kb/plans/2026-11-13-release-install/release-package.md
// A5,「测试与验证」; signing: brief-p3a P8, kb/plans/2026-11-16-privacy-consent-prompts.md). The heavy steps
// (pnpm install, Web, the two Bun compiles) are fakes from release-fixture.ts and codesign is
// deploy/test/fake-codesign; the real build runs by hand (`pnpm release build`), never in daily tests.
import assert from 'node:assert/strict';
import './stable.test.ts';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { buildRelease, type BuildOptions } from '../release/build.ts';
import {
  compareSemver,
  contentIdOf,
  defaultLocalVersion,
  hashFiles,
  listFiles,
  PLATFORM,
  type BuildManifest,
  type ReleaseManifest,
} from '../release/manifest.ts';
import { cliBuildScript, realSteps } from '../release/steps.ts';
import { verifyRelease } from '../release/verify.ts';
import { FAKE_CODESIGN, TEST_IDENTITY, cliPackage, fakeSteps, fixtureRepo, scratch, write } from './release-fixture.ts';

type T = { after(fn: () => void): void };
const cli = join(import.meta.dirname, '../release/cli.ts');
const at = (iso: string) => () => new Date(iso);
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const json = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T;
const signed = { signIdentity: TEST_IDENTITY, codesign: FAKE_CODESIGN };
const verify = (archive: string, release?: string) => verifyRelease(archive, { release, codesign: FAKE_CODESIGN });

function unpack(t: T, archive: string): string {
  const dir = scratch(t, 'vibench release unpack ');
  execFileSync('tar', ['-xzf', archive, '-C', dir]);
  return dir;
}

async function build(t: T, repo: string, options: Partial<BuildOptions> = {}, steps = fakeSteps()) {
  const out = options.out ?? join(scratch(t, 'vibench release out '), 'releases');
  return buildRelease(
    { repo, ref: 'HEAD', out, codesign: FAKE_CODESIGN, now: at('2026-11-13T05:07:09Z'), ...options },
    steps,
  );
}

/** Unpacks, changes the tree, and packs it again with a build.json and a release.json that match the new files. */
function repack(t: T, archive: string, change: (root: string) => void): string {
  const release = json<ReleaseManifest>(archive.replace(/\.tar\.gz$/, '.release.json'));
  const root = unpack(t, archive);
  change(root);
  const manifest = json<BuildManifest>(join(root, 'build.json'));
  const files = hashFiles(root, ['build.json']);
  writeFileSync(join(root, 'build.json'), JSON.stringify({ ...manifest, files, contentId: contentIdOf(files) }));
  const out = join(scratch(t), 'repacked.tar.gz');
  execFileSync('tar', ['-czf', out, '-C', root, '.']);
  writeFileSync(
    out.replace(/\.tar\.gz$/, '.release.json'),
    JSON.stringify({ ...release, contentId: contentIdOf(files), sha256: sha256(out), size: readFileSync(out).length }),
  );
  return out;
}

test('build.json lists every file of the package with its SHA-256, the commit and the interface versions; no Node', async (t) => {
  const { repo, sha } = fixtureRepo(t);
  const steps = fakeSteps();
  const result = await build(t, repo, { version: '0.16.0-local.202611130507' }, steps);
  assert.deepEqual(steps.calls, ['install', 'web', 'binaries', 'app', 'smoke']);
  assert.deepEqual(steps.testBreaks, [undefined]);

  const root = unpack(t, result.archive);
  const manifest = json<BuildManifest>(join(root, 'build.json'));
  const files = listFiles(root).filter((path) => path !== 'build.json');
  assert.deepEqual(Object.keys(manifest.files), files, 'every file but build.json, in byte order');
  for (const path of files) assert.equal(manifest.files[path], sha256(join(root, path)), path);
  assert.deepEqual(
    files.filter((path) => !path.startsWith('web/')),
    [
      'LICENSE',
      'SOURCE.md',
      'THIRD_PARTY_NOTICES.md',
      'app/Vibench.app/Contents/Info.plist',
      'app/Vibench.app/Contents/MacOS/Vibench',
      'bin/vibench',
      'bin/vibench-dispatcher',
      'server/drizzle/20260101000000_init/migration.sql',
    ],
    'the Server is in bin/vibench; only the migrations stay on disk (server-on-bun B6 C)',
  );
  assert.ok(files.includes('web/index.html'));
  assert.ok(readFileSync(join(root, 'SOURCE.md'), 'utf8').includes('/tree/' + sha));
  for (const dependency of ['fixture-cli', 'fixture-dispatcher', 'fixture-font', 'fixture-web'])
    assert.ok(readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8').includes(dependency));
  // An old version's `vibench upgrade` runs a version's db-tools with its Node whenever node/ is there.
  assert.ok(!files.some((path) => path === 'node' || path.startsWith('node/') || basename(path) === 'node'));
  assert.ok(!files.some((path) => path.endsWith('.version')), 'no version file in the tar (spec T1, T3)');
  assert.deepEqual(
    { ...manifest, files: undefined },
    {
      schema: 1,
      build: sha,
      builtAt: '2026-11-13T05:07:09.000Z',
      contentId: contentIdOf(manifest.files),
      platform: PLATFORM,
      apiVersion: 44,
      tunnelVersion: 1,
      protocolVersion: 17,
      migrations: 1,
      signing: null,
      files: undefined,
    },
  );
  assert.match(readFileSync(join(root, 'web/index.html'), 'utf8'), new RegExp(sha), 'the Web is built with the commit');

  const release = json<ReleaseManifest>(result.release);
  assert.deepEqual(release, {
    schema: 1,
    version: '0.16.0-local.202611130507',
    channel: 'local',
    build: sha,
    contentId: manifest.contentId,
    archive: `vibench-0.16.0-local.202611130507-${PLATFORM}.tar.gz`,
    sha256: sha256(result.archive),
    size: readFileSync(result.archive).length,
    apiVersion: 44,
    tunnelVersion: 1,
    createdAt: '2026-11-13T05:07:09.000Z',
  });
  assert.equal(result.release, result.archive.replace(/\.tar\.gz$/, '.release.json'));
  assert.equal(result.signed, null);
});

test('contentId depends only on the content: a rebuild later has the same one, a changed file another', async (t) => {
  const fixture = fixtureRepo(t);
  const first = await build(t, fixture.repo, { version: '0.16.0-local.1', now: at('2026-11-13T05:00:00Z') });
  const later = await build(t, fixture.repo, { version: '0.16.0-local.2', now: at('2026-11-14T09:30:00Z') });
  const a = json<ReleaseManifest>(first.release);
  const b = json<ReleaseManifest>(later.release);
  assert.equal(a.contentId, b.contentId);
  assert.notEqual(a.sha256, b.sha256, 'builtAt is in the tar');

  fixture.write('apps/web/index.html', '<!doctype html><title>Vibench 2</title>\n');
  fixture.commit();
  const changed = json<ReleaseManifest>((await build(t, fixture.repo, { version: '0.16.0-local.3' })).release);
  assert.notEqual(changed.contentId, a.contentId);
  // The documented formula: SHA-256 of the sha256sum-style lines, in byte order of the paths.
  const files = { 'b/x': '1'.repeat(64), a: '2'.repeat(64), 'a/b': '3'.repeat(64) };
  const lines = `${'2'.repeat(64)}  a\n${'3'.repeat(64)}  a/b\n${'1'.repeat(64)}  b/x\n`;
  assert.equal(contentIdOf(files), createHash('sha256').update(lines).digest('hex'));
});

test('another --version or --channel changes only release.json: the tar is the same, byte for byte', async (t) => {
  const { repo } = fixtureRepo(t);
  const local = await build(t, repo, { version: '0.16.0-local.202611130507', ...signed });
  const nightly = await build(t, repo, { version: '1.0.0-nightly.20261113.1', channel: 'nightly', ...signed });
  assert.equal(sha256(local.archive), sha256(nightly.archive));
  const a = json<ReleaseManifest>(local.release);
  const b = json<ReleaseManifest>(nightly.release);
  assert.deepEqual(
    { ...b, version: a.version, channel: a.channel, archive: a.archive },
    a,
    'the same build, contentId, sha256 and size',
  );
  assert.equal(b.channel, 'nightly');
  assert.equal(b.archive, `vibench-1.0.0-nightly.20261113.1-${PLATFORM}.tar.gz`);
});

test('umask 077 still gives the public installation package, release.json and output directory their distribution modes', async (t) => {
  const { repo } = fixtureRepo(t);
  const parent = scratch(t);
  const out = join(parent, 'releases/vibench');
  const previous = process.umask(0o077);
  try {
    const { archive, release } = await build(t, repo, { out });
    assert.deepEqual(
      [archive, release, out, join(out, '..')].map((path) => (statSync(path).mode & 0o777).toString(8)),
      ['644', '644', '755', '755'],
    );
    assert.equal(statSync(parent).mode & 0o777, 0o700);
    assert.equal(process.umask(), 0o077);
  } finally {
    process.umask(previous);
  }
});

test('with an identity both binaries are signed before build.json is written, and verify reports who signed them', async (t) => {
  const { repo } = fixtureRepo(t);
  const calls = join(scratch(t), 'codesign.log');
  process.env.FAKE_CODESIGN_LOG = calls;
  t.after(() => delete process.env.FAKE_CODESIGN_LOG);
  const logged: string[] = [];
  const result = await build(t, repo, { version: '0.16.0-local.1', ...signed, log: (line) => logged.push(line) });
  assert.deepEqual(
    readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .filter((line) => line.startsWith('sign')),
    [
      'sign dev.vibench.cli build.json=no',
      'sign dev.vibench.dispatcher build.json=no',
      'sign dev.vibench.host build.json=no',
    ],
  );
  const root = unpack(t, result.archive);
  const manifest = json<BuildManifest>(join(root, 'build.json'));
  assert.deepEqual(manifest.signing, { identity: TEST_IDENTITY, teamId: 'TEAM123456' });
  for (const [path, identifier] of [
    ['bin/vibench', 'dev.vibench.cli'],
    ['bin/vibench-dispatcher', 'dev.vibench.dispatcher'],
    ['app/Vibench.app/Contents/MacOS/Vibench', 'dev.vibench.host'],
  ]) {
    const bytes = readFileSync(join(root, path!), 'utf8');
    assert.match(bytes, new RegExp(`# fake-signature ${identifier}\\|`), 'the tar has the signed bytes');
    assert.equal(manifest.files[path!], sha256(join(root, path!)), 'build.json lists the signed bytes');
  }
  assert.equal(result.signed, TEST_IDENTITY);
  assert.ok(!logged.some((line) => /warning/.test(line)));

  const report = verify(result.archive);
  assert.deepEqual(report.signatures, {
    vibench: TEST_IDENTITY,
    'vibench-dispatcher': TEST_IDENTITY,
    'Vibench.app': TEST_IDENTITY,
  });
  // A --test-break package is signed the same way.
  const broken = await build(t, repo, { version: '0.16.0-local.2', testBreak: 'server-start', ...signed });
  assert.deepEqual(json<BuildManifest>(join(unpack(t, broken.archive), 'build.json')).signing, manifest.signing);
});

test('without an identity the build warns and records signing: null; a failed codesign fails the build', async (t) => {
  const { repo } = fixtureRepo(t);
  const logged: string[] = [];
  const unsigned = await build(t, repo, { version: '0.16.0-local.1', log: (line) => logged.push(line) });
  assert.ok(
    logged.some((line) => /warning: VIBENCH_CODESIGN_IDENTITY.*privacy-consent-prompts/.test(line)),
    logged.join('\n'),
  );
  assert.equal(json<BuildManifest>(join(unpack(t, unsigned.archive), 'build.json')).signing, null);

  process.env.FAKE_CODESIGN_FAIL = 'sign';
  t.after(() => delete process.env.FAKE_CODESIGN_FAIL);
  const out = join(scratch(t), 'out');
  await assert.rejects(
    build(t, repo, { out, version: '0.16.0-local.2', ...signed }),
    /codesign --sign.*no identity found/s,
  );
  assert.ok(!existsSync(out) || readdirSync(out).length === 0, 'no package from a failed signature');
});

test('verify refuses binaries whose signature is not valid or not the one build.json records', async (t) => {
  const { repo } = fixtureRepo(t);
  const result = await build(t, repo, { version: '0.16.0-local.1', ...signed }, fakeSteps({ smoke: false }));
  const wrongApp = repack(t, result.archive, (root) => {
    const file = join(root, 'app/Vibench.app/Contents/MacOS/Vibench');
    writeFileSync(file, readFileSync(file, 'utf8').replace('dev.vibench.host', 'dev.vibench.other'));
  });
  assert.throws(() => verify(wrongApp), /Vibench.app is signed by .*dev.vibench.other/);
  const failing = spawnSync(process.execPath, [cli, 'verify', result.archive], {
    encoding: 'utf8',
    env: { ...process.env, VIBENCH_CODESIGN: FAKE_CODESIGN, FAKE_CODESIGN_FAIL: 'verify' },
  });
  assert.equal(failing.status, 1);
  assert.match(failing.stderr, /codesign --verify --strict .*invalid signature/s);

  const stripped = repack(t, result.archive, (root) => {
    const file = join(root, 'bin/vibench');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/^# fake-signature .*\n/m, ''));
  });
  assert.throws(
    () => verify(stripped),
    /bin\/vibench is signed by adhoc .*build\.json says Developer ID Application: Test Person/,
  );
});

test('--test-break server-start compiles a testOnly bin/vibench whose Server exits at once; others have no testOnly', async (t) => {
  const { repo } = fixtureRepo(t);
  const steps = fakeSteps();
  const broken = await build(t, repo, { version: '0.16.0-local.9', testBreak: 'server-start' }, steps);
  assert.deepEqual(steps.testBreaks, ['server-start'], 'the break is compiled in, not written over a file');
  const root = unpack(t, broken.archive);
  assert.equal(json<BuildManifest>(join(root, 'build.json')).testOnly, true);
  const start = spawnSync(join(root, 'bin/vibench'), ['__server'], { encoding: 'utf8' });
  assert.equal(start.status, 1);
  assert.match(start.stderr, /test-break server-start/);
  assert.equal(verify(broken.archive).testOnly, true, 'the package is whole: only its Server does not start');

  const normal = unpack(t, (await build(t, repo, { version: '0.16.0-local.10' })).archive);
  assert.equal(Object.hasOwn(json<BuildManifest>(join(normal, 'build.json')), 'testOnly'), false);
  assert.equal(spawnSync(join(normal, 'bin/vibench'), ['__server']).status, 0);
});

test('the real build compiles bin/vibench with apps/cli’s build script, or its build:test-break', () => {
  const cli = JSON.parse(readFileSync(join(import.meta.dirname, '../../apps/cli/package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.equal(cliBuildScript(undefined), 'build');
  assert.equal(cliBuildScript('server-start'), 'build:test-break');
  for (const script of ['build', 'build:test-break'])
    assert.match(cli.scripts[script] ?? '', /--compile .*--outfile dist\/vibench$/);
});

test('a build.json of a package with Node (node: {version, sha256}) still reads; the field is ignored', async (t) => {
  const { repo } = fixtureRepo(t);
  const result = await build(t, repo, { version: '0.16.0-local.11' }, fakeSteps({ smoke: false }));
  const old = repack(t, result.archive, (root) => {
    const manifest = json<BuildManifest>(join(root, 'build.json'));
    writeFileSync(
      join(root, 'build.json'),
      JSON.stringify({ ...manifest, node: { version: '24.18.0', sha256: 'f'.repeat(64) } }),
    );
  });
  assert.equal(verify(old).version, '0.16.0-local.11');
  assert.equal(json<{ node?: unknown }>(join(unpack(t, old), 'build.json')).node !== undefined, true);
});

test("the default version is the commit's apps/cli/package.json version -local.<UTC yyyymmddHHMM>, below every 1.0.0 nightly in semver", async (t) => {
  assert.equal(defaultLocalVersion('0.18.0', new Date('2026-11-13T05:07:59Z')), '0.18.0-local.202611130507');
  assert.equal(defaultLocalVersion('0.18.0', new Date('2026-01-02T23:04:00+08:00')), '0.18.0-local.202601021504');
  assert.ok(
    compareSemver('0.17.4', '0.18.0-local.202611130507') < 0,
    'above the 0.17.x packages Orbit was accepted with',
  );
  assert.ok(compareSemver('0.18.0-local.202611130507', '1.0.0-nightly.20261113.1') < 0);
  assert.ok(compareSemver('1.0.0-nightly.20261113.1', '1.0.0') < 0);
  assert.ok(compareSemver('1.0.0-nightly.20261113.2', '1.0.0-nightly.20261113.10') < 0, 'numeric identifiers by value');
  assert.ok(compareSemver('0.16.0-local.202611130507', '0.16.0-local.202611130508') < 0);
  assert.ok(compareSemver('0.16.0', '0.16.0-local.202611130507') > 0);
  assert.equal(compareSemver('1.0.0+a', '1.0.0+b'), 0, 'build metadata does not count');

  const fixture = fixtureRepo(t);
  const result = await build(t, fixture.repo, {});
  assert.equal(result.version, '0.21.0-local.202611130507');
  assert.equal(json<ReleaseManifest>(result.release).version, '0.21.0-local.202611130507');
  assert.equal(json<ReleaseManifest>(result.release).channel, 'local');

  // From the commit --ref names, not the working tree: a later commit and an uncommitted edit do not count.
  fixture.write('apps/cli/package.json', cliPackage('0.22.0'));
  fixture.commit('0.22.0');
  fixture.write('apps/cli/package.json', cliPackage('0.99.0'));
  assert.equal((await build(t, fixture.repo, { ref: fixture.sha })).version, '0.21.0-local.202611130507');
  assert.equal((await build(t, fixture.repo, {})).version, '0.22.0-local.202611130507');

  // A version given is taken as it is; a base that is not x.y.z is refused before any work.
  assert.equal((await build(t, fixture.repo, { version: '0.16.0-local.1' })).version, '0.16.0-local.1');
  fixture.write('apps/cli/package.json', cliPackage('0.22.0-rc.1'));
  fixture.commit('prerelease');
  const steps = fakeSteps();
  await assert.rejects(build(t, fixture.repo, {}, steps), /apps\/cli\/package\.json.*0\.22\.0-rc\.1/);
  assert.deepEqual(steps.calls, []);
});

test('the package is built from the commit: files the working tree has not committed are not in it', async (t) => {
  const fixture = fixtureRepo(t);
  fixture.write('apps/server/drizzle/20260102000000_wip/migration.sql', 'ALTER TABLE a ADD b text;\n');
  fixture.write('apps/web/index.html', '<!doctype html><title>uncommitted</title>\n');
  const result = await build(t, fixture.repo, { version: '0.16.0-local.1' });
  const root = unpack(t, result.archive);
  assert.deepEqual(readdirSync(join(root, 'server/drizzle')), ['20260101000000_init']);
  assert.equal(json<BuildManifest>(join(root, 'build.json')).migrations, 1);
  assert.doesNotMatch(readFileSync(join(root, 'web/index.html'), 'utf8'), /uncommitted/);
});

test('verify unpacks, checks every file and signature, and runs the smoke and both binaries with the version files', async (t) => {
  const { repo, sha } = fixtureRepo(t);
  const result = await build(t, repo, { version: '0.16.0-local.202611130507' });
  const run = spawnSync(process.execPath, [cli, 'verify', result.archive], {
    encoding: 'utf8',
    env: { ...process.env, VIBENCH_CODESIGN: FAKE_CODESIGN },
  });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.deepEqual(report, {
    ok: true,
    version: '0.16.0-local.202611130507',
    channel: 'local',
    build: sha,
    contentId: json<ReleaseManifest>(result.release).contentId,
    testOnly: false,
    files: report.files,
    signatures: { vibench: 'adhoc', 'vibench-dispatcher': 'adhoc', 'Vibench.app': 'adhoc' },
    smoke: { ok: true, version: '0.16.0-local.202611130507', migrations: 1, checks: ['fake'] },
    binaries: { vibench: '0.16.0-local.202611130507', 'vibench-dispatcher': '0.16.0-local.202611130507' },
  });
  // Also include the Web licenses and three distribution files.
  assert.equal(report.files, 12);
});

test('verify refuses a tar that does not match release.json, a changed, extra or missing file', async (t) => {
  const { repo } = fixtureRepo(t);
  const result = await build(t, repo, { version: '0.16.0-local.1' }, fakeSteps({ smoke: false }));
  const release = json<ReleaseManifest>(result.release);
  const work = scratch(t);

  const wrongSum = join(work, 'wrong-sum.release.json');
  writeFileSync(wrongSum, JSON.stringify({ ...release, sha256: '0'.repeat(64) }));
  assert.throws(() => verify(result.archive, wrongSum), /SHA-256/);

  // Repack the tree after changing it, with a release.json that matches the new tar: build.json has to catch it.
  const tamper = (name: string, change: (root: string) => void) => {
    const root = unpack(t, result.archive);
    change(root);
    const archive = join(work, `${name}.tar.gz`);
    execFileSync('tar', ['-czf', archive, '-C', root, '.']);
    const manifest = join(work, `${name}.release.json`);
    writeFileSync(
      manifest,
      JSON.stringify({ ...release, sha256: sha256(archive), size: readFileSync(archive).length }),
    );
    return archive;
  };
  assert.throws(
    () => verify(tamper('changed', (root) => write(root, 'web/index.html', 'changed'))),
    /web\/index\.html/,
  );
  assert.throws(() => verify(tamper('extra', (root) => write(root, 'server/extra.mjs', ''))), /server\/extra\.mjs/);
  assert.throws(
    () => verify(tamper('missing', (root) => execFileSync('rm', [join(root, 'web/assets/index.js')]))),
    /web\/assets\/index\.js/,
  );
  assert.throws(
    () =>
      verify(
        tamper('other-content', (root) => {
          const manifest = json<BuildManifest>(join(root, 'build.json'));
          writeFileSync(join(root, 'build.json'), JSON.stringify({ ...manifest, contentId: 'a'.repeat(64) }));
        }),
      ),
    /contentId/,
  );
});

test('build refuses before any work: a bad --version, an unsigned or unnumbered nightly, an archive already there', async (t) => {
  const { repo } = fixtureRepo(t);
  const out = join(scratch(t), 'out');
  await assert.rejects(build(t, repo, { out, version: '0.16' }), /--version/);
  await assert.rejects(build(t, repo, { out, testBreak: 'nope' as 'server-start' }), /--test-break/);
  await assert.rejects(build(t, repo, { out, version: '1.0.0-nightly.01' }), /--version/);
  await assert.rejects(build(t, repo, { out, channel: 'nightly' }), /nightly.*--version/);
  await assert.rejects(
    build(t, repo, { out, channel: 'nightly', version: '1.0.0-nightly.20261113.1' }),
    /VIBENCH_CODESIGN_IDENTITY/,
  );
  await assert.rejects(build(t, repo, { out, ref: 'no-such-ref' }), /no-such-ref/);
  const steps = fakeSteps({ smoke: false });
  await build(t, repo, { out, version: '0.16.0-local.1' }, steps);
  const again = fakeSteps({ smoke: false });
  await assert.rejects(build(t, repo, { out, version: '0.16.0-local.1' }, again), /already/);
  assert.deepEqual(again.calls, []);
  assert.deepEqual(readdirSync(out).sort(), [
    `vibench-0.16.0-local.1-${PLATFORM}.release.json`,
    `vibench-0.16.0-local.1-${PLATFORM}.tar.gz`,
  ]);

  const usage = spawnSync(process.execPath, [cli, 'build', '--version', 'nope'], { encoding: 'utf8' });
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /--version/);
});

test(
  'native app only starts its two fixed children and waits through TERM, INT and HUP',
  { timeout: 15000 },
  async (t) => {
    const home = scratch(t, 'Vibench 安装 ');
    const app = join(home, 'Vibench.app');
    realSteps().app(join(import.meta.dirname, '../..'), app);
    const program = join(app, 'Contents/MacOS/Vibench');
    const run = (...args: string[]) => spawnSync(program, args, { encoding: 'utf8', timeout: 3000 });
    assert.equal(run().status, 0);
    assert.equal(run('sh').status, 64);
    assert.equal(run('dispatcher', 'extra').status, 64);
    write(home, 'bin/vibench-dispatcher', '#!/bin/sh\necho "$@"\nexit 23\n', 0o755);
    const probe = run('permission-probe');
    assert.equal(probe.stdout, 'permission-probe\n');
    assert.equal(probe.status, 23);
    write(home, 'bin/vibench', '#!/bin/sh\nkill -TERM $$\n', 0o755);
    assert.equal(run('dispatcher').status, 143);
    write(
      home,
      'bin/vibench',
      '#!/bin/sh\ntrap "exit 41" TERM\ntrap "exit 42" INT\ntrap "exit 43" HUP\necho "$@"\nread line\n',
      0o755,
    );
    for (const [signal, status] of [
      ['SIGTERM', 41],
      ['SIGINT', 42],
      ['SIGHUP', 43],
    ] as const) {
      const child = spawn(program, ['dispatcher'], { env: { VIBENCH_HOME: '/wrong' } });
      const exit = once(child, 'exit');
      try {
        const [line] = await once(child.stdout, 'data');
        assert.equal(String(line), 'service-run dispatcher\n');
        child.kill(signal);
        assert.deepEqual(await exit, [status, null]);
      } finally {
        child.stdin.end();
        if (child.exitCode === null) child.kill('SIGKILL');
      }
    }
    const plist = (path: string) =>
      JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' }));
    const info = plist(join(app, 'Contents/Info.plist'));
    assert.equal(info.CFBundleIdentifier, 'dev.vibench.host');
    assert.equal(info.LSUIElement, true);
    assert.ok(statSync(join(app, 'Contents/Resources', info.CFBundleIconFile)).size > 0);
    for (const lang of ['en', 'zh-Hans']) {
      const strings = plist(join(app, 'Contents/Resources', lang + '.lproj/InfoPlist.strings'));
      assert.deepEqual(
        Object.keys(strings).sort(),
        Object.keys(info)
          .filter((k) => k.endsWith('UsageDescription'))
          .sort(),
      );
      assert.doesNotMatch(JSON.stringify(strings), /Microphone|Camera|Location/);
      for (const name of [
        'Contacts',
        'CalendarsFullAccess',
        'CalendarsWriteOnlyAccess',
        'PhotoLibrary',
        'PhotoLibraryAdd',
      ])
        assert.match(strings['NS' + name + 'UsageDescription'], /agent.*Vibench/i);
    }
    const rights = plist(join(import.meta.dirname, '../release/app/entitlements.plist'));
    assert.doesNotMatch(JSON.stringify(rights), /audio-input|camera|location/);
  },
);
