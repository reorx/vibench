// deploy/release/ci/announce-check.ts, after `pnpm release switch-app` in the world of public-release-fixture.ts, with the
// website of site-fixture.ts.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { publishedRelease } from './public-release-fixture.ts';
import { picture, website, writePages, type Served } from './site-fixture.ts';

type T = { after(fn: () => void): void };
const script = resolve(import.meta.dirname, '../release/ci/announce-check.ts');

/** 1.1.0 is on GitHub, the app site and the website. */
async function announced(t: T) {
  const f = await publishedRelease(t);
  const { status, stderr } = await f.cli(['switch-app', '1.1.0']);
  assert.equal(status, 0, stderr);
  const served: Served = { dist: f.at('pages'), routes: ['/survey/capacity'], capacity: '{"state":"open"}' };
  writePages(served.dist);
  const origin = await website(t, () => served);
  const check = async (version = '1.1.0') => {
    writeFileSync(f.at('summary.md'), '');
    const env = { SITE_ORIGIN: origin, GITHUB_STEP_SUMMARY: f.at('summary.md') };
    const done = await f.node(script, [version], env);
    return { ...done, summary: readFileSync(f.at('summary.md'), 'utf8') };
  };
  return { ...f, served, check };
}
type World = Awaited<ReturnType<typeof announced>>;

describe('announce-check.ts', { concurrency: 4 }, () => {
  test('a version that is the same everywhere can be announced', async (t) => {
    const f = await announced(t);
    const { status, stderr, summary, result } = await f.check();
    assert.equal(status, 0, stderr);
    assert.deepEqual(result, { version: '1.1.0' });
    assert.match(readFileSync(f.at('outputs'), 'utf8'), /^version=1\.1\.0$/m, 'the job after it reads this');
    assert.match(summary, /## Vibench 1\.1\.0 可以公布/);
    assert.equal(summary.match(/\| 通过 \|/g)?.length, 5);
    f.served.capacity = '{"state":"full"}';
    assert.match((await f.check()).summary, /名额已满，暂停新申请/);
  });

  const failures: [string, (f: World) => void, RegExp][] = [
    [
      'a prerelease',
      (f) => f.edit('releases', (all) => (all.at(-1).prerelease = true)),
      /GitHub Release \| \*\*没通过\*\* \| 是预发布/,
    ],
    ['an old app site', (f) => f.edit('site/release.json', (r) => (r.version = '1.0.0')), /app 站 .*写的是 1\.0\.0/],
    ['another page than the package', (f) => f.edit('site/build.json', (b) => (b.build = 'x')), /app 站 .*构建是 x/],
    ['another package', (f) => f.edit('site/release.json', (r) => (r.sha256 = '0'.repeat(64))), /不是 Release 上的/],
    ['another installer', (f) => f.set('site/install.sh', '#!/bin/sh\n'), /安装地址 \| \*\*没通过/],
    ['a relay nobody can read', (f) => (f.served.capacity = '{"state":"checking"}'), /申请准入码 .*名额读不到/],
    [
      'a small picture',
      (f) => writeFileSync(join(f.served.dist, 'og.png'), picture(600, 315)),
      /分享图 .*实际 HTTP 200 600×315/,
    ],
  ];
  for (const [name, change, reason] of failures)
    test('says so of ' + name + ', and goes on with the other checks', async (t) => {
      const f = await announced(t);
      change(f);
      const { status, stderr, summary, result } = await f.check();
      assert.equal(status, 1);
      assert.match(summary, /1\.1\.0 还不能公布/);
      assert.match(summary, reason);
      assert.equal(summary.match(/^\| .* \| (通过|\*\*没通过\*\*) \|/gm)?.length, 5);
      assert.match(stderr, /公布前核对没有通过\n- /);
      assert.deepEqual(result, {});
    });

  test('looks again before it says that something is wrong', async (t) => {
    const f = await announced(t);
    const { dist } = f.served;
    writePages(f.at('old'));
    writeFileSync(join(f.at('old'), 'og.png'), picture(600, 315));
    let asked = 0;
    // The first round of requests: the capacity, the home page and its picture.
    Object.defineProperty(f.served, 'dist', { get: () => (asked++ > 2 ? dist : f.at('old')) });
    const { status, stderr } = await f.check();
    assert.equal(status, 0, stderr);
  });

  test('takes a stable version', async (t) => {
    const f = await announced(t);
    for (const version of ['', 'v1.1.0', '1.1.0-nightly.1']) assert.match((await f.check(version)).stderr, /X\.Y\.Z/);
  });
});
