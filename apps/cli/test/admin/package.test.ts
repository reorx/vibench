// Reading a package for `vibench upgrade --from` (spec C3, package.ts): where its release.json is, the tar's
// checksum and size, every file against build.json, the platform, test packages, and the labels an install
// writes. The manifest checks are a copy of deploy/release/manifest.ts; the last test holds the two together.
import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as release from '../../../../deploy/release/manifest.ts';
import {
  contentIdOf,
  locatePackage,
  openPackage,
  parseBuild,
  parseRelease,
  sha256File,
} from '../../src/admin/package.ts';
import { buildPackage } from './support/fake-package.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-pkg-');
afterAll(() => work.remove());
let count = 0;
const fresh = () => join(work.path, `case-${++count}`);

const V = '0.16.0-local.202611130002';

describe('locatePackage', () => {
  test('a tar with its release.json next to it, or a folder with one release.json and its tar', () => {
    const out = fresh();
    const pkg = buildPackage(out, { version: V, migrations: 1 });
    expect(locatePackage(pkg.archive)).toEqual({ archive: pkg.archive, release: pkg.release });
    expect(locatePackage(out)).toEqual({ archive: pkg.archive, release: pkg.release });
  });

  test('says what is missing', () => {
    const out = fresh();
    const pkg = buildPackage(out, { version: V, migrations: 1 });
    expect(() => locatePackage(join(out, 'nothing.tar.gz'))).toThrow('没有这个文件或目录');
    expect(() => locatePackage(pkg.release)).toThrow('包是一个 .tar.gz 文件');
    const lonely = join(out, 'lonely.tar.gz');
    writeFileSync(lonely, '');
    expect(() => locatePackage(lonely)).toThrow('包旁边没有它的 release.json');
    buildPackage(out, { version: '0.16.0-local.202611130003', migrations: 1 });
    expect(() => locatePackage(out)).toThrow('里有 2 个 release.json');
    expect(() => locatePackage(work.path)).toThrow('不是一个发布包的目录');
  });
});

describe('openPackage', () => {
  test('unpacks into a new folder and labels it as install.sh does', () => {
    const out = fresh();
    const pkg = buildPackage(out, { version: V, migrations: 2 });
    const dir = join(out, 'incoming');
    const opened = openPackage(locatePackage(pkg.archive), dir, { allowTestOnly: false });
    expect(opened.release.version).toBe(V);
    expect(opened.build.migrations).toBe(2);
    expect(readFileSync(join(dir, 'release.json'), 'utf8')).toBe(readFileSync(pkg.release, 'utf8'));
    expect(readFileSync(join(dir, 'bin', 'vibench.version'), 'utf8')).toBe(`${V}\n`);
    expect(readFileSync(join(dir, 'bin', 'vibench-dispatcher.version'), 'utf8')).toBe(`${V}\n`);
    expect(existsSync(join(dir, 'server', 'main.mjs'))).toBe(true);
  });

  test('a package compressed with xz, under the name that ends in .tar.gz', () => {
    const out = fresh();
    const pkg = buildPackage(out, { version: V, migrations: 2, compression: 'xz' });
    expect(readFileSync(pkg.archive).subarray(1, 5).toString()).toBe('7zXZ');
    const dir = join(out, 'incoming');
    expect(openPackage(locatePackage(pkg.archive), dir, { allowTestOnly: false }).build.migrations).toBe(2);
    expect(existsSync(join(dir, 'server', 'main.mjs'))).toBe(true);
  });

  test('refuses a tar whose checksum or size is not the release.json’s', () => {
    const out = fresh();
    const pkg = buildPackage(out, { version: V, migrations: 1 });
    const text = readFileSync(pkg.release, 'utf8');
    writeFileSync(pkg.release, text.replace(/"sha256":"[a-f0-9]+"/, `"sha256":"${'0'.repeat(64)}"`));
    expect(() => openPackage(locatePackage(pkg.archive), join(out, 'a'), { allowTestOnly: false })).toThrow(
      'SHA-256 和 release.json 说的不一样',
    );
    writeFileSync(pkg.release, text.replace(/"size":\d+/, '"size":1'));
    expect(() => openPackage(locatePackage(pkg.archive), join(out, 'b'), { allowTestOnly: false })).toThrow(
      '大小和 release.json 说的不一样',
    );
    expect(existsSync(join(out, 'a'))).toBe(false);
  });

  test('refuses a package whose files are not its build.json’s, even with a matching release.json', () => {
    const out = fresh();
    const pkg = buildPackage(out, { version: V, migrations: 1 });
    // The same build.json over a changed file: rebuild the tar and a release.json that fits the new tar.
    const changed = join(out, 'changed');
    cpSync(pkg.dir, changed, { recursive: true });
    writeFileSync(join(changed, 'server', 'main.mjs'), 'tampered');
    const archive = join(out, 'changed.tar.gz');
    Bun.spawnSync(['/usr/bin/tar', '--no-xattrs', '-czf', archive, '-C', changed, '.'], {
      env: { COPYFILE_DISABLE: '1' },
    });
    const manifest = JSON.parse(readFileSync(pkg.release, 'utf8'));
    writeFileSync(
      join(out, 'changed.release.json'),
      JSON.stringify({ ...manifest, sha256: sha256File(archive), size: Bun.file(archive).size }),
    );
    expect(() => openPackage(locatePackage(archive), join(out, 'x'), { allowTestOnly: false })).toThrow(
      'server/main.mjs 和 build.json 不一样',
    );
  });

  test('refuses another platform and a release.json of another build', () => {
    const out = fresh();
    const pkg = buildPackage(out, { version: V, migrations: 1 });
    const manifest = JSON.parse(readFileSync(pkg.release, 'utf8'));
    writeFileSync(pkg.release, JSON.stringify({ ...manifest, build: 'f'.repeat(40) }));
    expect(() => openPackage(locatePackage(pkg.archive), join(out, 'a'), { allowTestOnly: false })).toThrow(
      '不是同一个提交',
    );
    const intel = fresh();
    const other = buildPackage(intel, { version: V, migrations: 1 });
    const build = JSON.parse(readFileSync(join(other.dir, 'build.json'), 'utf8'));
    writeFileSync(join(other.dir, 'build.json'), JSON.stringify({ ...build, platform: 'darwin-x64' }));
    const archive = join(intel, 'intel.tar.gz');
    Bun.spawnSync(['/usr/bin/tar', '--no-xattrs', '-czf', archive, '-C', other.dir, '.'], {
      env: { COPYFILE_DISABLE: '1' },
    });
    writeFileSync(
      join(intel, 'intel.release.json'),
      JSON.stringify({
        ...JSON.parse(readFileSync(other.release, 'utf8')),
        sha256: sha256File(archive),
        size: Bun.file(archive).size,
      }),
    );
    expect(() => openPackage(locatePackage(archive), join(intel, 'b'), { allowTestOnly: false })).toThrow(
      '不是给 Apple Silicon 的 macOS 的',
    );
  });

  test('a test package (--test-break) only with the variable that allows it', () => {
    const out = fresh();
    const pkg = buildPackage(out, { version: V, migrations: 1, testOnly: true, start: 'exit' });
    expect(() => openPackage(locatePackage(pkg.archive), join(out, 'a'), { allowTestOnly: false })).toThrow(
      '这是只给测试用的坏包（build.json 的 testOnly，用 --test-break 构建）',
    );
    expect(openPackage(locatePackage(pkg.archive), join(out, 'b'), { allowTestOnly: true }).build.testOnly).toBe(true);
  });
});

test('the copy agrees with deploy/release/manifest.ts', () => {
  const out = fresh();
  const pkg = buildPackage(out, {
    version: V,
    migrations: 3,
    deviceMigrations: 2,
    signing: { identity: 'Developer ID Application: Someone (ABCDE12345)', teamId: 'ABCDE12345' },
  });
  const buildText = readFileSync(join(pkg.dir, 'build.json'), 'utf8');
  const releaseText = readFileSync(pkg.release, 'utf8');
  const theirs = release.parseBuild(buildText);
  const ours = parseBuild(buildText);
  expect(ours).toMatchObject({
    build: theirs.build,
    contentId: theirs.contentId,
    migrations: theirs.migrations,
    deviceMigrations: 2,
    signing: theirs.signing,
    files: theirs.files,
  });
  expect(theirs.deviceMigrations).toBe(2);
  // Packages from before it have none; anything but a count is refused.
  const { deviceMigrations: _, ...older } = JSON.parse(buildText);
  for (const parse of [parseBuild, release.parseBuild]) {
    expect(parse(JSON.stringify(older)).deviceMigrations).toBeUndefined();
    for (const wrong of [-1, 1.5, '2', null])
      expect(() => parse(JSON.stringify({ ...older, deviceMigrations: wrong }))).toThrow('deviceMigrations');
  }
  expect(contentIdOf(ours.files)).toBe(release.contentIdOf(theirs.files));
  expect(parseRelease(releaseText)).toEqual(release.parseRelease(releaseText) as never);
  const extras = {
    ...{ notes: '说明', apiVersion: 44, tunnelVersion: 1, promotedFrom: V, minUpgradeFrom: '0.1.0' },
    ...{ recent: [{ version: '0.1.0', notes: '- 一' }], devices: ['linux-x64'] },
  };
  const text = JSON.stringify({ ...JSON.parse(releaseText), ...extras });
  expect(parseRelease(text)).toEqual(release.parseRelease(text) as never);
  for (const key of Object.keys(extras)) {
    const invalid = JSON.stringify({ ...JSON.parse(text), [key]: false });
    for (const parse of [parseRelease, release.parseRelease]) expect(() => parse(invalid)).toThrow(key);
  }
  release.checkTree(pkg.dir, theirs);
});
