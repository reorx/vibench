// `pnpm release step` (deploy/release/stable-steps.ts) for a package built from the public tag: each step run alone,
// the way GitHub Actions does, in the world of public-release-fixture.ts.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { archiveName, hashFiles, releaseFileFor, sha256File } from '../release/manifest.ts';
import { acceptProblems, steps, type Step } from '../release/stable-steps.ts';
import { liveRelease } from './live-release-fixture.ts';
import { INSTALLER, fillForm, publicRelease, releaseCli } from './public-release-fixture.ts';

/** What a Release of 1.1.0 has besides the package. */
const DEVICES = [
  'vibench-dispatcher-1.1.0-darwin-x64',
  'vibench-cli-1.1.0-darwin-x64',
  'vibench-dispatcher-1.1.0-linux-x64',
  'vibench-cli-1.1.0-linux-x64',
  'vibench-dispatcher-1.1.0-linux-arm64',
  'vibench-cli-1.1.0-linux-arm64',
];

/** The call that breaks each step. */
const failures: Record<Step, string> = {
  verify: 'release verify',
  checks: 'test:hosted',
  web: 'hosted build',
  rehearse: '--local-target',
  accept: '',
  draft: 'release create',
  upload: 'SHA256SUMS',
  digests: 'releases?per_page',
  public: 'release edit',
  deploy: 'hosted deploy',
  external: 'https://vibench.dev/install.sh',
};

describe('the steps of a stable release', { concurrency: 3 }, () => {
  test('each step fails, is run again, and once more: nothing is uploaded, published or switched twice or early', async (t) => {
    const f = publicRelease(t);
    const switched = () => f.switches().length > 0;
    /** The calls that change what is public, or build a page. */
    const changing = /release (create|upload|edit)|hosted build|hosted (deploy|rollback)(?!.*--local-target)/;
    const changed = () => f.calls().filter((call) => changing.test(call));
    const told = ['created', 'uploaded', 'published', 'switched'];
    const settled = (result: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(result).filter(([key]) => !told.includes(key)));
    for (const step of steps) {
      const later = (other: Step) => steps.indexOf(step) > steps.indexOf(other);
      f.set('fail', failures[step]);
      const failed = step === 'accept' ? await f.run('accept') : await f.step(step);
      assert.equal(failed.status, 1, step);
      assert.match(failed.stderr, step === 'accept' ? /表一/ : /injected failure/);
      assert.equal(f.isPublic(), step === 'draft' || !later('draft') ? true : later('public'), step);
      assert.equal(switched(), later('deploy'), step);

      f.set('fail', '');
      if (step === 'accept') f.acceptForm();
      const first = await f.step(step);
      assert.equal(first.status, 0, step + ' ' + first.stderr);
      assert.equal(switched(), step === 'deploy' || later('deploy'), step);
      const [files, changes] = [hashFiles(f.dir), changed()];

      const again = await f.step(step);
      assert.equal(again.status, 0, step + ' ' + again.stderr);
      assert.deepEqual(settled(again.result), settled(first.result), step);
      assert.deepEqual(hashFiles(f.dir), files, step);
      assert.deepEqual(changed(), changes, step);
    }
    const count = (text: string) => changed().filter((call) => call.includes(text)).length;
    // Each with the one that failed, and of the ten uploads only the missing one again.
    assert.deepEqual(['create', 'upload', 'edit', 'hosted build', 'hosted deploy'].map(count), [2, 11, 2, 2, 2]);
    assert.equal(f.world('site/release.json'), readFileSync(join(f.dir, 'release.json'), 'utf8'));
    const outputs = readFileSync(f.at('outputs'), 'utf8');
    assert.ok(outputs.includes('\nsha256=' + sha256File(join(f.dir, 'web.tar')) + '\n'), 'for the job that switches');
    const { build, notes, channel, promotedFrom, recent, devices } = JSON.parse(f.world('site/release.json'));
    assert.deepEqual([build, notes, channel, promotedFrom], [f.commit, '- 新的', 'stable', undefined]);
    assert.deepEqual(recent, [{ version: '1.0.0', notes: '- 旧的' }]);
    assert.deepEqual(devices, ['darwin-x64', 'linux-x64', 'linux-arm64'], 'nobody waits for what is there already');
  });

  test('a step run too early, on changed files or on something else that is public refuses', async (t) => {
    const f = publicRelease(t);
    const switched = () => f.switches().length > 0;
    const refused = async (step: string, reason: RegExp, ...flags: string[]) => {
      const result = flags.length ? await f.run(step, ...flags) : await f.step(step);
      assert.equal(result.status, 1, step);
      assert.match(result.stderr, reason);
      assert.ok(!switched());
    };
    const ok = async (step: string, ...flags: string[]) => {
      const { status, stderr, result } = flags.length ? await f.run(step, ...flags) : await f.step(step);
      assert.equal(status, 0, stderr);
      return result;
    };
    await refused('web', /candidate\.json/);
    const { compatibility, rollbackNeedsSnapshot, previous } = await ok('verify');
    assert.match(String(compatibility), /apiVersion 2 → 2.*手机兼容/);
    assert.deepEqual([rollbackNeedsSnapshot, previous], [false, '1.0.0']);
    await refused('rehearse', /先运行 web/);
    await ok('web');
    await refused('deploy', /找不到可发布的/);
    f.set('tag', '2'.repeat(40));
    await refused('draft', /公开标签/);
    f.set('tag', f.commit);
    await ok('draft');
    await refused('public', /摘要不符/);
    await ok('upload');
    await refused('deploy', /尚未公开/);

    f.set('policy', 'old');
    await refused('public', /CSP/);
    f.set('policy', 'new');
    const site = f.world('site/release.json');
    f.set('site/release.json', site.replace('1.0.0', '1.0.1').replaceAll('a'.repeat(64), 'd'.repeat(64)));
    await refused('public', /app 站是 1\.0\.1/);
    f.set('site/release.json', site);
    assert.deepEqual(await ok('public', '--dry-run'), {
      step: 'public',
      version: '1.1.0',
      published: false,
      public: false,
    });
    assert.ok(!f.isPublic());
    await ok('public');
    await ok('deploy', '--dry-run');
    assert.ok(!switched());
    await refused('external', /app 站清单/);

    const web = join(f.dir, 'web.tar');
    const bytes = readFileSync(web);
    writeFileSync(web, 'other');
    await refused('deploy', /网页包 SHA-256/);
    writeFileSync(web, bytes);
    writeFileSync(join(f.dir, 'install.sh'), INSTALLER + '# changed');
    await refused('deploy', /候选文件 SHA-256/);
    // On another machine the folder has another name.
    writeFileSync(join(f.dir, 'install.sh'), INSTALLER);
    cpSync(f.dir, f.at('downloaded'), { recursive: true });
    assert.equal((await ok('deploy', '--yes', '--dir', 'downloaded')).switched, true);
  });

  test('the device programs go out with the package, and without one of them nothing goes public', async (t) => {
    const f = publicRelease(t);
    // On this disk, before the candidate is made: gone, or not the one the package vouches for.
    for (const name of DEVICES) {
      const file = f.at('built', name);
      const bytes = readFileSync(file);
      rmSync(file);
      assert.match((await f.step('verify')).stderr, new RegExp(`设备程序.*${name}`));
      writeFileSync(file, Buffer.concat([bytes, Buffer.from('x')]));
      assert.match((await f.step('verify')).stderr, new RegExp(`设备程序.*${name}`));
      writeFileSync(file, bytes);
    }
    assert.ok(!existsSync(f.dir));
    for (const step of ['verify', 'web', 'draft', 'upload']) {
      const { status, stderr } = await f.step(step);
      assert.equal(status, 0, step + ' ' + stderr);
    }

    const sums = readFileSync(join(f.dir, 'SHA256SUMS'), 'utf8');
    for (const name of DEVICES) {
      const sha256 = sha256File(f.at('built', name));
      assert.ok(sums.includes(`${sha256}  ${name}\n`), name);
      assert.equal(sha256File(f.at('world/assets', name)), sha256, 'as they were built');
    }
    assert.equal(sums.trimEnd().split('\n').length, 9);
    execFileSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: f.dir });

    // On GitHub: one was not uploaded, or is another file there.
    const releases = f.world('releases');
    for (const name of DEVICES)
      for (const change of [
        (own: any) => (own.assets = own.assets.filter((asset: any) => asset.name !== name)),
        (own: any) => (own.assets.find((asset: any) => asset.name === name).digest = 'sha256:' + '0'.repeat(64)),
      ]) {
        f.edit('releases', (all) => change(all.at(-1)));
        for (const step of ['digests', 'public']) {
          const { status, stderr } = await f.step(step);
          assert.equal(status, 1, step);
          assert.match(stderr, new RegExp(`摘要不符 .*${name}`));
        }
        assert.ok(!f.isPublic(), name);
        f.set('releases', releases);
      }
    // The folder on its way from one machine to the next lost one.
    rmSync(join(f.dir, DEVICES[0]));
    assert.equal((await f.step('public')).status, 1);
    assert.ok(!f.isPublic());
  });

  test('a version whose programs for an Intel Mac did not run goes out with the Linux ones', async (t) => {
    const f = publicRelease(t, { devices: ['linux-x64', 'linux-arm64'] });
    for (const step of ['verify', 'web', 'draft', 'upload', 'digests', 'public']) {
      const { status, stderr } = await f.step(step);
      assert.equal(status, 0, step + ' ' + stderr);
    }
    const linux = DEVICES.filter((name) => !name.endsWith('darwin-x64'));
    const names = JSON.parse(f.world('releases')).at(-1).assets.map((asset: { name: string }) => asset.name);
    assert.deepEqual(names.sort(), ['SHA256SUMS', 'install.sh', 'release.json', archiveName('1.1.0'), ...linux].sort());
    const sums = readFileSync(join(f.dir, 'SHA256SUMS'), 'utf8').trimEnd().split('\n');
    assert.deepEqual(
      sums.map((line) => line.slice(66)).sort(),
      ['install.sh', 'release.json', archiveName('1.1.0'), ...linux].sort(),
    );
  });

  test('a candidate of a package without device programs has the four files it always had', async (t) => {
    const f = publicRelease(t);
    const files = { 'app/Vibench.app/Contents/Info.plist': 'c'.repeat(64) };
    const { tar } = f.release('1.1.0', f.commit, 'older', { build: { files } });
    const { status, stderr } = await f.run('verify', '--package', tar);
    assert.equal(status, 0, stderr);
    for (const step of ['web', 'draft', 'upload', 'public']) assert.equal((await f.step(step)).status, 0, step);
    const names = JSON.parse(f.world('releases')).at(-1).assets.map((asset: { name: string }) => asset.name);
    assert.deepEqual(names.sort(), ['SHA256SUMS', 'install.sh', 'release.json', archiveName('1.1.0')]);
  });

  test('verify takes only a stable package of the tag’s commit, above the version before', async (t) => {
    const f = publicRelease(t);
    const refused = async (reason: RegExp, tar: string, ...flags: string[]) => {
      const { status, stderr } = await f.run('verify', '--package', tar, ...flags);
      assert.equal(status, 1);
      assert.match(stderr, reason);
      assert.ok(!existsSync(f.dir));
    };
    const other = (name: string, patch: { build?: object; release?: object }) =>
      f.release('1.1.0', f.commit, name, patch).tar;
    await refused(/--channel stable/, other('nightly', { release: { channel: 'nightly' } }));
    await refused(/没有签名/, other('unsigned', { build: { signing: null } }));
    f.set('tag', '2'.repeat(40));
    await refused(/公开标签/, f.tar);
    f.set('tag', f.commit);
    const newer = other('newer', { build: { migrations: 10 } });
    await refused(/migrations/, newer, '--hotfix');
    const releases = f.world('releases');
    f.set('releases', releases.replace('v1.0.0', 'v1.2.0'));
    await refused(/必须高于 1\.2\.0/, f.tar);
    f.set('releases', releases);

    await refused(/deviceMigrations/, other('newer store', { build: { deviceMigrations: 5 } }), '--hotfix');
    const { status, result, stderr } = await f.run('verify', '--package', newer);
    assert.equal(status, 0, stderr);
    assert.equal(result.rollbackNeedsSnapshot, true);
    const second = await f.step('verify');
    assert.match(second.stderr, /另一个包/, 'a candidate is not silently replaced');
  });

  test('verify reads packages compressed with xz: the one it is given, and the version before from the network', async (t) => {
    const f = publicRelease(t);
    const recompress = (tar: string, manifest: string) => {
      const script = 'mkdir x && tar -xf "$0" -C x && (cd x && tar -cJf "$0" *) && rm -r x';
      execFileSync('/bin/sh', ['-c', script, tar], { cwd: f.at() });
      const facts = { sha256: sha256File(tar), size: readFileSync(tar).length };
      writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), ...facts }));
    };
    recompress(f.tar, releaseFileFor(f.tar));
    recompress(f.at('tmp/release/1.0.0', archiveName('1.0.0')), f.at('tmp/release/1.0.0/release.json'));
    const { status, stderr, result } = await f.step('verify');
    assert.equal(status, 0, stderr);
    assert.equal(result.previous, '1.0.0');
  });

  test('pnpm release stable: each step fails once, the next run goes on from it, and none before `deploy` switches', async (t) => {
    const { cwd, dir, env, script, git, build } = liveRelease(t);
    const at = (name: string) => join(cwd, name);
    const log = at('tmp/deploy-all/' + readdirSync(at('tmp/deploy-all'))[0]);
    const checked = readFileSync(log, 'utf8');
    writeFileSync(at('policy'), 'new');
    writeFileSync(at('response'), script);
    writeFileSync(at('metadata'), '200\nhttps://app.vibench.dev/install.sh\ntext/plain');
    // Neither has a call of its own to fail: the log of the checks is gone, GitHub has another digest than right after the upload.
    const breaks: Partial<Record<Step, [() => void, () => void]>> = {
      checks: [() => rmSync(log), () => writeFileSync(log, checked)],
      digests: [() => writeFileSync(at('bad-digests'), ''), () => rmSync(at('bad-digests'))],
      accept: [() => {}, () => resume({ passed: false, waived: { reason: '没有改动', question: 'Q289' } })],
    };
    const resume = (patch: object) => {
      fillForm(dir, at('accepted.json'));
      const table = JSON.parse(readFileSync(at('accepted.json'), 'utf8'));
      Object.assign(table.results.resume, patch);
      writeFileSync(at('accepted.json'), JSON.stringify(table));
    };
    const run = (accepted: boolean) =>
      new Promise<{ status: number; stderr: string; ran: string[] }>((done) => {
        const args = ['stable', '1.0.0', '--yes', ...(accepted ? ['--accepted', 'accepted.json'] : [])];
        execFile(process.execPath, [releaseCli, ...args], { cwd, env }, (error, _stdout, stderr) => {
          const ran = [...stderr.matchAll(/^执行 (.+)$/gm)].map((match) => match[1]);
          done({ status: error ? Number(error.code) : 0, stderr, ran });
        });
      });
    for (const [index, step] of steps.entries()) {
      const [breakIt, mend] = breaks[step] ?? [
        () => writeFileSync(at('inject'), failures[step]),
        () => rmSync(at('inject')),
      ];
      breakIt();
      const { status, stderr, ran } = await run(steps.indexOf('accept') < index);
      assert.equal(status, 1, step);
      assert.deepEqual(ran, steps.slice(Math.max(index - 1, 0), index + 1), step + ' ' + stderr);
      assert.equal(existsSync(at('switched')), step === 'external', step);
      const isPublic = steps.indexOf(step) > steps.indexOf('public');
      assert.equal(git('tag', '--list', 'source/*'), isPublic ? 'source/v1.0.0' : '', step);
      if (step === 'draft') assert.match(stderr, /豁免[^]*resume[^]*没有改动[^]*Q289/);
      if (step === 'accept') {
        resume({ passed: false });
        const refused = await run(true);
        assert.deepEqual([refused.status, refused.ran], [1, ['accept']], '--yes is no waiver');
        assert.match(refused.stderr, /resume 没有通过/);
      }
      mend();
    }
    const last = await run(false);
    assert.deepEqual([last.status, last.ran], [0, ['external']], last.stderr);
    assert.equal(readFileSync(at('switched'), 'utf8'), 'switched\n');
    assert.equal(git('rev-parse', 'source/v1.0.0'), build.build);
    assert.equal(JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8')).promotedFrom, '1.0.0-local.1');
  });

  test('accept lets a waived row through and says which, why and by which Question', async (t) => {
    const f = publicRelease(t);
    assert.equal((await f.step('verify')).status, 0);
    assert.equal((await f.run('accept')).status, 1);
    f.acceptForm();
    const passed = await f.step('accept');
    assert.equal(passed.status, 0, passed.stderr);
    assert.doesNotMatch(passed.stderr, /豁免/);
    assert.ok(!('waived' in passed.result));

    const kept = readFileSync(join(f.dir, 'accepted.json'), 'utf8');
    const table = JSON.parse(kept);
    const resume = (patch: object) => {
      Object.assign(table.results.resume, patch);
      writeFileSync(f.at('accepted.json'), JSON.stringify(table));
    };
    resume({ passed: false, evidence: '这一版没有实测' });
    const refused = await f.run('accept', '--accepted', f.at('accepted.json'));
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /resume 没有通过/);
    assert.equal(readFileSync(join(f.dir, 'accepted.json'), 'utf8'), kept);

    const waived = { reason: '1.2.5 上实测过，这部分没有改动', question: 'Q289' };
    resume({ waived });
    const allowed = await f.step('accept');
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.match(allowed.stderr, /豁免[^]*resume（会话工作中升级[^]*1\.2\.5 上实测过，这部分没有改动[^]*Q289/);
    assert.doesNotMatch(allowed.stderr, /upgrade（|rollback（|after（/);
    assert.deepEqual(allowed.result, { ...passed.result, waived: { resume: waived } });
    assert.deepEqual(JSON.parse(readFileSync(join(f.dir, 'accepted.json'), 'utf8')), table);
  });

  test('the form asks for a new App and the line about the phone only when the package brings them', async (t) => {
    const f = publicRelease(t);
    const rows = async (name: string, build: object) => {
      rmSync(f.dir, { recursive: true, force: true });
      const { status, stderr } = await f.run('verify', '--package', f.release('1.1.0', f.commit, name, { build }).tar);
      assert.equal(status, 0, stderr);
      const refused = await f.run('accept');
      const { results } = JSON.parse(readFileSync(join(f.dir, 'accept-form.json'), 'utf8'));
      assert.deepEqual(Object.keys(results), ['upgrade', 'resume', 'rollback', 'after']);
      assert.equal(refused.status, 1);
      assert.match(results.upgrade.check, /数据在，服务正常，授权没丢/);
      assert.match(results.rollback.check, /两次都正常/);
      return [/App 换成/.test(results.upgrade.check), /手机/.test(results.rollback.check)];
    };
    const plist = { 'app/Vibench.app/Contents/Info.plist': 'e'.repeat(64) };
    assert.deepEqual(await rows('same', {}), [false, false]);
    assert.deepEqual(await rows('app', { files: plist }), [true, false]);
    assert.deepEqual(await rows('team', { signing: { identity: 'test', teamId: 'OTHERTEAM1' } }), [true, false]);
    assert.deepEqual(await rows('api', { apiVersion: 3 }), [false, true]);
    assert.deepEqual(await rows('tunnel', { tunnelVersion: 2 }), [false, true]);
    assert.deepEqual(await rows('protocol', { protocolVersion: 11 }), [false, false]);

    // Nothing is known of the version before: a first release, or a candidate from before these facts were kept.
    const marker = join(f.dir, 'candidate.json');
    const candidate = JSON.parse(readFileSync(marker, 'utf8'));
    for (const previous of [undefined, { version: '1.0.0', contentId: candidate.previous.contentId }]) {
      writeFileSync(marker, JSON.stringify({ ...candidate, previous }));
      rmSync(join(f.dir, 'accept-form.json'));
      await f.run('accept');
      const form = readFileSync(join(f.dir, 'accept-form.json'), 'utf8');
      assert.ok(/App 换成/.test(form) && /手机/.test(form));
    }
  });

  test('the command line names each step, and what cannot be taken back needs --yes or --dry-run', async (t) => {
    const f = publicRelease(t);
    for (const [step, ...flags] of [
      ['verify'],
      ['nope'],
      ['web', '--yes'],
      ['public'],
      ['deploy'],
      ['deploy', '--yes', '--dry-run'],
    ]) {
      const { status, stderr } = await f.run(step, ...flags);
      assert.equal(status, 1);
      assert.match(stderr, /step deploy X\.Y\.Z --yes \| --dry-run/);
    }
    assert.ok(!existsSync(f.at('world/calls')));
  });
});

test('accepted results are of this package, every row passed, and say who saw what', () => {
  const row = { check: '', passed: true, evidence: '看到了' };
  const good = {
    version: '1.1.0',
    sha256: 'x',
    testedBy: '测试机',
    results: { upgrade: row, resume: row, rollback: row, after: row },
  };
  const candidate = { version: '1.1.0' };
  assert.deepEqual(acceptProblems(good, candidate, 'x'), []);
  const problems = (patch: object, sha256 = 'x') => acceptProblems({ ...good, ...patch }, candidate, sha256).join();
  assert.match(problems({}, 'y'), /不是这个候选包/);
  assert.match(problems({ testedBy: ' ' }), /testedBy/);
  assert.match(problems({ results: { ...good.results, rollback: { ...row, passed: false } } }), /rollback 没有通过/);
  assert.match(problems({ results: { ...good.results, after: { ...row, evidence: '' } } }), /after 没写/);
  assert.match(problems({ results: undefined }), /upgrade.*resume.*rollback.*after/);
});

test('a row that did not pass needs a waiver with a reason and the Question where the user agreed', () => {
  const row = { check: '', passed: true, evidence: '看到了' };
  const waived = { reason: '没有改动', question: 'Q289' };
  const problems = (resume: object) => {
    const results = { upgrade: row, resume: { ...row, ...resume }, rollback: row, after: row };
    return acceptProblems({ version: '1.1.0', sha256: 'x', testedBy: '测试机', results }, { version: '1.1.0' }, 'x');
  };
  assert.deepEqual(problems({ passed: false, waived }), []);
  const refused: [RegExp, object][] = [
    [/^resume 没有通过/, { passed: false }],
    [/^resume 没写看到了什么/, { passed: false, waived, evidence: ' ' }],
    [/^resume .*passed.*false/, { passed: true, waived }],
    [/^resume .*passed.*false/, { passed: true, waived: null }],
    [/^resume .*passed.*false/, { passed: undefined, waived }],
    [/^resume .*passed.*false/, { passed: 'false', waived }],
    ...['', ' ', undefined, 1].map((reason): [RegExp, object] => [
      /^resume .*waived\.reason/,
      { passed: false, waived: { ...waived, reason } },
    ]),
    ...['', ' ', undefined, 289, ['Q289'], '289', 'q289', 'Q', 'Q0', 'Q01', 'Q289 ', 'Q289\n', 'Q289, Q290', 'E4787'].map(
      (question): [RegExp, object] => [
        /^resume .*waived\.question/,
        { passed: false, waived: { ...waived, question } },
      ],
    ),
  ];
  for (const [reason, resume] of refused) {
    const found = problems(resume);
    assert.equal(found.length, 1, JSON.stringify(resume) + ' ' + found);
    assert.match(found[0], reason);
  }
  for (const empty of [true, 'Q289', {}, null, []])
    assert.match(problems({ passed: false, waived: empty }).join(), /waived\.reason.*waived\.question/);
});
