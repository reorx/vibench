// `pnpm release stable X.Y.Z --ref BRANCH --dry-run` (deploy/release/hotfix.ts): a hotfix, whose package is built on
// this Mac. What is found here is found before the build and the half hour of checks after it.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { archiveName, releaseFileFor, sha256File } from '../release/manifest.ts';
import { fixtureBuild, liveRelease, releaseCli } from './live-release-fixture.ts';
import { TEST_IDENTITY, write } from './release-fixture.ts';

const HASH = 'AB'.repeat(20);
const IDENTITIES = `  1) ${HASH} "${TEST_IDENTITY}"\n  2) ${'CD'.repeat(20)} "Apple Development: Test Person (OTHER12345)"\n     2 valid identities found\n`;

/** 1.0.0 is public. The hotfix 1.0.1 is on stable/1.0, which starts at 1.0.0's private commit, and has its snapshot. */
function hotfix(t: { after(fn: () => void): void }, releasedBy: 'this Mac' | 'Actions') {
  const f = liveRelease(t);
  const { cwd, git, snapshot, point } = f;
  const commit = (message: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) write(cwd, path, text);
    git('add', '--', ...Object.keys(files));
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };

  /** The package of `version` from the commit `build`, and its release.json. */
  const pack = (version: string, build: string, dir: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'build.json'), JSON.stringify({ ...fixtureBuild, build }));
    const tar = join(dir, archiveName(version));
    execFileSync('tar', ['-czf', tar, '-C', dir, 'build.json']);
    const facts = { schema: 1, version, channel: 'stable', build, contentId: fixtureBuild.contentId };
    const file = { archive: archiveName(version), sha256: sha256File(tar), size: readFileSync(tar).length };
    writeFileSync(releaseFileFor(tar), JSON.stringify({ ...facts, ...file, createdAt: fixtureBuild.builtAt }));
    return releaseFileFor(tar);
  };

  const dir = join(cwd, 'tmp/release/1.0.0');
  // A package from Actions is built from the public commit, one from this Mac from the private one behind it.
  const manifest = pack('1.0.0', releasedBy === 'Actions' ? f.target : f.build.build, dir);
  copyFileSync(manifest, join(dir, 'release.json'));
  writeFileSync(
    join(cwd, 'draft'),
    JSON.stringify({ tag_name: 'v1.0.0', draft: false, prerelease: false, target_commitish: f.target, assets: [] }),
  );
  writeFileSync(join(cwd, 'CHANGELOG.md'), '## 1.0.1\n- 修好了\n## 1.0.0\n- 一行说明');

  git('switch', '-qc', 'stable/1.0');
  const { apiVersion, tunnelVersion, protocolVersion, migrations } = fixtureBuild;
  const source = commit('发布 1.0.1', {
    'packages/connection/src/version.ts': `export const API_VERSION = ${apiVersion};\nexport const TUNNEL_VERSION = ${tunnelVersion};\n`,
    'packages/protocol/src/common.ts': `export const PROTOCOL_VERSION = ${protocolVersion};\n`,
    ...Object.fromEntries(
      Array.from({ length: migrations }, (_, i) => [`apps/server/drizzle/2026010100000${i}_x/migration.sql`, '--\n']),
    ),
    'deploy/release/compile.ts': 'as it was\n',
    'deploy/release/prepare.ts': 'as it was\n',
    'deploy/release/entitlements.plist': 'as it was\n',
  });
  const index = { ...process.env, GIT_INDEX_FILE: join(cwd, '.git/filtered') };
  const filtered = (...args: string[]) =>
    execFileSync('/usr/bin/git', args, { cwd, env: index, encoding: 'utf8' }).trim();
  filtered('read-tree', source);
  filtered('rm', '-rq', '--cached', 'kb', f.rules, ...f.lists);
  point(snapshot('Snapshot-Of: ' + source, filtered('write-tree'), f.target));

  git('switch', '-q', 'master');
  commit('newer scripts', {
    'deploy/release/compile.ts': 'another way\n',
    'deploy/release/prepare.ts': 'another way\n',
    'deploy/release/entitlements.plist': 'as it was\n',
  });
  writeFileSync(join(cwd, 'identities'), IDENTITIES);
  const run = (ref: string, identity: string, ...flags: string[]) => {
    const env = { ...f.env, VIBENCH_CODESIGN_IDENTITY: identity };
    const args = [releaseCli, 'stable', '1.0.1', '--ref', ref, ...flags];
    return new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
      execFile(process.execPath, args, { cwd, env }, (error, stdout, stderr) =>
        done({ status: error ? Number(error.code) : 0, stdout, stderr }),
      ),
    );
  };
  const built = () => pack('1.0.1', source, join(cwd, 'tmp/release/1.0.1/source'));
  return { ...f, source, built, run, dry: (ref: string, identity = TEST_IDENTITY) => run(ref, identity, '--dry-run') };
}

// Each in a repository of its own.
describe('a hotfix before its package is built', { concurrency: 4 }, () => {
  for (const releasedBy of ['this Mac', 'Actions'] as const)
    test('a hotfix comes after the version before, released by ' + releasedBy, async (t) => {
      const { git, dry, source } = hotfix(t, releasedBy);
      const found = await dry('stable/1.0');
      assert.equal(found.status, 0, found.stderr);
      assert.match(found.stdout, /apiVersion 2 → 2.*手机兼容/);

      const unrelated = git('commit-tree', source + '^{tree}', '-m', 'the same files, without the history');
      const refused = await dry(unrelated);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /急修来源 .*不是从 1\.0\.0 的来源提交 [a-f0-9]{40} 开始的/);
    });

  test('a dry run lists the build scripts here that are not the ones of the hotfix’s commit', async (t) => {
    const { git, dry, source } = hotfix(t, 'this Mac');
    const { stdout } = await dry('stable/1.0');
    assert.match(stdout, /构建脚本.*1 个/);
    assert.match(stdout, /deploy\/release\/compile\.ts \| /);
    assert.doesNotMatch(stdout, /prepare\.ts|entitlements\.plist \|/, 'not part of the build, or the same');
    assert.ok(stdout.includes('git diff ' + source));

    git('checkout', '-q', 'stable/1.0', '--', 'deploy/release/compile.ts');
    assert.match((await dry('stable/1.0')).stdout, /构建脚本和来源提交里的相同/);
  });

  test('a hotfix is not built, and a dry run does not pass, without the one identity to sign it with', async (t) => {
    const { cwd, dry, run, built } = hotfix(t, 'this Mac');
    // By name it is what the other tests sign with.
    assert.equal((await dry('stable/1.0', HASH)).status, 0);
    for (const [identity, reason] of [
      ['', /签名身份 没有设 VIBENCH_CODESIGN_IDENTITY/],
      ['Developer ID Application: Nobody', /签名身份 .*对得上 VIBENCH_CODESIGN_IDENTITY 的有 0 个/],
      ['Test Person', /签名身份 .*对得上 VIBENCH_CODESIGN_IDENTITY 的有 2 个/],
    ] as const) {
      const refused = await dry('stable/1.0', identity);
      assert.equal(refused.status, 1, identity);
      assert.match(refused.stderr, reason);
    }
    writeFileSync(join(cwd, 'inject'), 'release build');
    writeFileSync(join(cwd, 'says'), 'the build was started');
    const real = await run('stable/1.0', '', '--yes');
    assert.equal(real.status, 1);
    assert.match(real.stderr, /签名身份/);
    assert.doesNotMatch(real.stderr, /the build was started/);

    // Built before, by an earlier run or by hand in a checkout of the commit: it is signed already.
    built();
    const ready = await dry('stable/1.0', '');
    assert.equal(ready.status, 0, ready.stderr);
    assert.match(ready.stdout, /SHA-256 [a-f0-9]{64}/);
  });
});
