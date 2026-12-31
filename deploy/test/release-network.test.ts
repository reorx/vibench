// What the release commands do when GitHub or the app site does not answer, and while GitHub still shows what was
// there before a change. Both happened while 1.2.6 was released (2026-12-22): the messages are from its logs.
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { unanswered } from '../release/shell.ts';
import { liveRelease } from './live-release-fixture.ts';
import { publicRelease, releaseCli } from './public-release-fixture.ts';

const TLS = 'Get "https://api.github.com/repos/reorx/vibench/releases?per_page=100": net/http: TLS handshake timeout';

test('no answer is told from an answer that says no', () => {
  for (const text of [
    TLS,
    '  X Timeout trying to log in to github.com account reorx (/Users/me/.config/gh/hosts.yml)',
    'curl: (35) LibreSSL SSL_connect: SSL_ERROR_SYSCALL in connection to app.vibench.dev:443 ',
    'curl: (28) Operation timed out after 30001 milliseconds with 0 bytes received',
    'curl: (6) Could not resolve host: app.vibench.dev',
    'curl: (22) The requested URL returned error: 503',
    "fatal: unable to access 'https://github.com/reorx/vibench.git/': LibreSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443 ",
    "fatal: unable to access 'https://github.com/reorx/vibench.git/': Could not resolve host: github.com",
    'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host',
    'Get "https://api.github.com/": read tcp 10.0.0.2:5->140.82.112.5:443: read: connection reset by peer',
    'Get "https://api.github.com/": unexpected EOF',
    'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com',
    'gh: Server Error (HTTP 502)',
    'gh: too many requests (HTTP 429)',
    // Uploading to a private repository on 2026-12-24.
    'HTTP 408: Upload body timed out due to inactivity (https://uploads.github.com/repos/reorx/vibench/releases/1/assets?label=&name=a.tar.gz)',
  ])
    assert.ok(unanswered(text), text);
  for (const text of [
    '',
    'injected failure',
    'gh: Not Found (HTTP 404)',
    'gh: Bad credentials (HTTP 401)',
    'release not found',
    '  X Failed to log in to github.com account reorx (keyring)\n  - The token in keyring is invalid.',
    'curl: (22) The requested URL returned error: 404',
    'curl: (56) The requested URL returned error: 404',
    'curl: (47) Maximum (1) redirects followed',
    'curl: (60) SSL certificate problem: certificate has expired',
    "fatal: unable to access 'https://github.com/reorx/vibench.git/': The requested URL returned error: 403",
    "fatal: couldn't find remote ref refs/heads/master",
  ])
    assert.ok(!unanswered(text), text);
});

describe('a release while the network or GitHub is slow', { concurrency: 3 }, () => {
  test('reads and uploads are tried again, and creation only after checking for the missing draft', async (t) => {
    const f = publicRelease(t);
    const count = (text: string) => f.calls().filter((call) => call.includes(text)).length;
    assert.equal((await f.step('verify')).status, 0);
    assert.equal((await f.step('web')).status, 0);

    f.set('offline', '99 api --paginate');
    const gone = await f.step('draft');
    assert.equal(gone.status, 1);
    assert.match(gone.stderr, /连不上[^\n]*4 次[^\n]*TLS handshake timeout/);
    assert.equal(count('release create'), 0);

    f.set('offline', '3 api --paginate');
    f.set('lost-reply', 'draft');
    f.set('slow', '3');
    const back = await f.step('draft');
    assert.equal(back.status, 0, back.stderr);
    assert.equal(count('release create'), 1, 'a draft may take a few reads to appear');
    f.set('slow', '');

    // Nobody is there to start a release again that runs in the background, and what a draft has can be replaced.
    f.set('offline', '99 release upload');
    const upload = await f.step('upload');
    assert.equal(upload.status, 1);
    assert.match(upload.stderr, /连不上[^\n]*5 次/);
    assert.equal(count('release upload'), 5);
    f.set('offline', '3 release upload');
    assert.equal((await f.step('upload')).status, 0);
    assert.equal(count('release upload'), 5 + 3 + 10);

    f.set('offline', '99 app.vibench.dev/release.json');
    assert.match((await f.step('public')).stderr, /连不上[^\n]*SSL_ERROR_SYSCALL/);
    assert.ok(!f.isPublic());
    f.set('offline', '2 app.vibench.dev/release.json');
    assert.equal((await f.step('public')).status, 0);
    assert.ok(f.isPublic());
  });

  test('a missing draft is tried at most three times and even the last attempt is read back', async (t) => {
    const f = publicRelease(t);
    assert.equal((await f.step('verify')).status, 0);
    f.set('offline', '99 release create');
    const failed = await f.step('draft');
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /3 次.*草稿/);
    const attempts = f.calls().join('\n').split('gh release create').slice(1);
    assert.equal(attempts.length, 3);
    for (const attempt of attempts) assert.match(attempt, /gh api --paginate/);

    f.set('offline', '1 release create');
    const back = await f.step('draft');
    assert.equal(back.status, 0, back.stderr);
    assert.equal(back.result.created, true);
    assert.equal(f.calls().filter((s) => s.startsWith('gh release create')).length, 5);
  });

  for (const [after, refusal] of [
    ['public', null],
    ['unreadable', /连不上/],
    ['prerelease', /找不到可发布/],
  ] as const)
    test('lost draft reply, then ' + after + ' means no second write', async (t) => {
      const f = publicRelease(t);
      assert.equal((await f.step('verify')).status, 0);
      f.set('lost-reply', after);
      const done = await f.step('draft');
      assert.equal(done.status, refusal ? 1 : 0, done.stderr);
      if (refusal) assert.match(done.stderr, refusal);
      else assert.equal(done.result.created, false);
      assert.equal(f.calls().filter((s) => s.startsWith('gh release create')).length, 1);
    });

  test('each step is done once GitHub shows it, so the next one can go on at once', async (t) => {
    const f = publicRelease(t);
    // After each change the next three reads still show what was there before.
    f.set('slow', '3');
    for (const step of ['verify', 'web', 'draft', 'upload', 'digests', 'public', 'deploy']) {
      const { status, stderr } = await f.step(step);
      assert.equal(status, 0, step + ' ' + stderr);
    }
    const count = (text: string) => f.calls().filter((call) => call.includes(text)).length;
    // The archive, release.json, install.sh, SHA256SUMS and the six device programs.
    assert.deepEqual(['release create', 'release upload', 'release edit'].map(count), [1, 10, 1]);
  });

  test('a draft GitHub does not show is not made again by mistake', async (t) => {
    const f = publicRelease(t);
    for (const step of ['verify', 'web']) assert.equal((await f.step(step)).status, 0);
    f.set('slow', '999');
    const { status, stderr } = await f.step('draft');
    assert.equal(status, 1);
    assert.match(stderr, /草稿已经建好.*还查不到.*看到它之后再重跑/);
    assert.ok(f.calls().filter((call) => call === 'sleep 2').length < 20);
  });

  test('pnpm release stable compares nothing with what it could not read', (t) => {
    const { cwd, dir, env } = liveRelease(t);
    const run = (...flags: string[]) =>
      spawnSync(process.execPath, [releaseCli, 'stable', '1.0.0', ...flags], { cwd, encoding: 'utf8', env });
    // As it was on 2026-12-22: some steps are done, and the checkpoint names the snapshot and the version before.
    assert.match(run('--yes').stderr, /表一/);
    const checkpoint = join(dir, 'state.json');
    const saved = readFileSync(checkpoint, 'utf8');
    writeFileSync(checkpoint, JSON.stringify({ ...JSON.parse(saved), previous: '0.9.0' }));
    const wrong = /已变更|不一致|不能|兼容/;
    for (const [call, says] of [
      ['gh auth status', '  X Timeout trying to log in to github.com account reorx (hosts.yml)'],
      ['gh api --paginate', TLS],
      [
        'git -c core.quotePath=false -c credential.helper=',
        "fatal: unable to access 'https://github.com/reorx/vibench.git/': LibreSSL SSL_connect: SSL_ERROR_SYSCALL",
      ],
    ]) {
      writeFileSync(join(cwd, 'inject'), call);
      writeFileSync(join(cwd, 'says'), says);
      const { status, stderr } = run('--dry-run');
      assert.equal(status, 1);
      assert.match(stderr, /连不上/, call);
      assert.doesNotMatch(stderr, wrong, call);
    }
    // A login GitHub refuses is an answer, and what is public is not known then either.
    writeFileSync(join(cwd, 'inject'), 'gh auth status');
    writeFileSync(join(cwd, 'says'), 'The token in keyring is invalid.');
    const refused = run('--dry-run').stderr;
    assert.match(refused, /GitHub Command failed: gh auth status/);
    assert.doesNotMatch(refused, /连不上/);
    assert.doesNotMatch(refused, wrong);
    assert.deepEqual(readFileSync(join(cwd, 'waits'), 'utf8'), '2\n5\n10\n'.repeat(3));

    rmSync(join(cwd, 'inject'));
    assert.match(run('--dry-run').stderr, /上一个稳定版已变更/, 'with the network back it does compare');
    writeFileSync(checkpoint, saved);
    assert.equal(run('--dry-run').status, 0);
  });
});
