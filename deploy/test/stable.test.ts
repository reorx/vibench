import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { candidateProblems, changes, publish, withdraw, notesFor, checkPolicy, type State } from '../release/stable.ts';
import {
  archiveName,
  PLATFORM,
  releaseFileFor,
  sha256File,
  type BuildManifest,
  type ReleaseManifest,
} from '../release/manifest.ts';

test('require the sandbox response to match this exact build before going public', () => {
  assert.throws(() => checkPolicy('Content-Security-Policy: old', 'new'));
  assert.throws(() => checkPolicy('Content-Security-Policy: new\r\nContent-Security-Policy: old', 'new'));
  checkPolicy('HTTP/2 200\r\ncontent-security-policy: new\r\n', 'new');
});
const fixtureBuild: BuildManifest = {
  schema: 1,
  platform: PLATFORM,
  builtAt: '2026-12-18',
  build: 'a'.repeat(40),
  contentId: 'b'.repeat(64),
  signing: { identity: 'test', teamId: 'TESTTEAM01' },
  files: { 'app/Vibench.app/Contents/Info.plist': 'c'.repeat(64) },
  apiVersion: 2,
  tunnelVersion: 1,
  protocolVersion: 10,
  migrations: 9,
};
test('promotion checks the actual tar against the live package', (t) => {
  const build = fixtureBuild;
  const dir = mkdtempSync(join(tmpdir(), 'stable-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'tar');
  writeFileSync(path, 'a');
  const release = { ...build, size: 1, sha256: sha256File(path) } as unknown as ReleaseManifest;
  assert.deepEqual(candidateProblems(path, release, build, build), []);
  for (const patch of [{ contentId: 'x' }, { signing: null }, { testOnly: true as const }, { files: {} }])
    assert.ok(candidateProblems(path, release, { ...build, ...patch }, build).length);
  writeFileSync(path, 'b');
  assert.match(candidateProblems(path, release, build, build).join(), /SHA-256/);
});
test('every incompatible change blocks hotfixes', () => {
  const build = fixtureBuild;
  for (const key of ['apiVersion', 'tunnelVersion', 'protocolVersion', 'migrations']) {
    const next = { ...build, [key]: 99 };
    assert.throws(() => changes(next, build, true), new RegExp(key));
    assert.match(changes(next, build, false), new RegExp(key));
  }
  assert.throws(() => changes(build, undefined, true));
});
test('notes end at the next version and match literal dots', () => {
  assert.equal(notesFor('## 1x0x0\nwrong\n## 1.0.0\n\n- hello\n## 0.9.0\nold', '1.0.0'), '- hello');
  assert.throws(() => notesFor('## 1x0x0\nwrong', '1.0.0'));
});
const order = [
  'verify',
  'checks',
  'web',
  'rehearse',
  'accept',
  'draft',
  'upload',
  'digests',
  'public',
  'deploy',
  'external',
] as const;
for (const failure of order)
  test('resume after ' + failure, async () => {
    const seen: string[] = [];
    let fail = true;
    let saved: State = {};
    const run = () =>
      publish(
        structuredClone(saved),
        (s) => {
          saved = structuredClone(s);
        },
        async (step) => {
          seen.push(step);
          if (fail && step === failure) throw Error('interrupted');
        },
      );
    await assert.rejects(run(), /interrupted/);
    assert.deepEqual(seen, order.slice(0, order.indexOf(failure) + 1));
    fail = false;
    seen.length = 0;
    await run();
    assert.equal(seen.at(-1), 'external');
    if (order.indexOf(failure) > 5) assert.ok(!seen.includes('accept'));
    if (failure === 'external') assert.ok(!seen.includes('deploy'));
  });
test('withdraw only current and restore its predecessor before marking prerelease', () => {
  const calls: string[] = [];
  const run = (versions: string[]) =>
    withdraw(
      '1.1.0',
      versions,
      (v) => calls.push('rollback ' + v),
      (v) => calls.push('hide ' + v),
    );
  assert.throws(() => run(['1.1.0']));
  assert.throws(() => run(['1.2.0', '1.1.0']));
  run(['1.1.0', '1.0.0']);
  assert.deepEqual(calls, ['rollback 1.0.0', 'hide 1.1.0']);
});

test('CLI rehearses live bytes and resumes a partial draft only after approval and matching CSP', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'release-cli-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dir = join(cwd, 'tmp/release/1.0.0');
  const home = join(cwd, '.vibench');
  for (const d of ['tmp/deploy-all', 'tmp/releases/vibench', '.vibench/current', '.vibench/bin', 'web'])
    mkdirSync(join(cwd, d), { recursive: true });
  const version = '1.0.0-local.1';
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-qb', 'master');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('init', '--bare', '-qb', 'master', 'public.git');
  writeFileSync(join(cwd, 'public.git/objects/info/alternates'), join(cwd, '.git/objects') + '\n');
  git('config', 'url.' + join(cwd, 'public.git') + '.insteadOf', 'https://github.com/reorx/vibench.git');
  const point = (commit: string) => git('--git-dir=public.git', 'update-ref', 'refs/heads/master', commit);
  const script =
    '#!/bin/sh\ndownloads=https://github.com/reorx/vibench/releases/download\necho installed >> runs\nmkdir -p "$VIBENCH_HOME/current"\ncp .vibench/current/build.json "$VIBENCH_HOME/current/"\n';
  for (const d of ['deploy/release', 'scripts/public-snapshot', 'kb/confidential', 'kb/plans'])
    mkdirSync(join(cwd, d), { recursive: true });
  writeFileSync(join(cwd, 'deploy/release/install.sh'), script);
  git('add', 'deploy');
  const tree = git('write-tree');
  const root = git('commit-tree', tree, '-m', 'first');
  const hidden = 'kb/plans/2026-12-17-coordinator-memory-claude-code-prompts.md';
  const rules = 'scripts/public-snapshot/exclude.txt';
  for (const file of ['local-operations.md', 'operations-guide.md', 'public-snapshot-scan.txt'])
    writeFileSync(join(cwd, 'kb/confidential', file), 'private');
  writeFileSync(join(cwd, hidden), 'private');
  writeFileSync(join(cwd, rules), '# rules\n' + rules + '\n# internal\nkb/confidential/\n# note\n' + hidden);
  git('add', 'kb', 'scripts');
  git('commit', '-qm', 'private');
  const build = { ...fixtureBuild, build: git('rev-parse', 'HEAD') };
  const trailer = 'Snapshot-Of: ' + build.build;
  const snapshot = (message: string, content = tree, parent = root) =>
    git('commit-tree', content, '-p', parent, '-m', message);
  const target = snapshot(trailer);
  point(target);
  writeFileSync(join(cwd, 'CHANGELOG.md'), '## 1.0.0\n- 一行说明');
  writeFileSync(
    join(cwd, 'tmp/deploy-all/' + build.build.slice(0, 9) + '.log.test'),
    '构建前检查：pnpm test:hosted\nVerified: hosted\narchiving ' + build.build,
  );
  writeFileSync(join(home, 'current/build.json'), JSON.stringify(build));
  const tar = join(cwd, 'tmp/releases/vibench', archiveName(version));
  execFileSync('tar', ['-czf', tar, '-C', join(home, 'current'), 'build.json']);
  writeFileSync(
    releaseFileFor(tar),
    JSON.stringify({
      schema: 1,
      version,
      channel: 'local',
      build: build.build,
      contentId: build.contentId,
      archive: archiveName(version),
      createdAt: build.builtAt,
      sha256: sha256File(tar),
      size: readFileSync(tar).length,
    }),
  );
  function tool(name: string, body: string) {
    writeFileSync(join(cwd, name), '#!/bin/sh\nset -eu\n' + body, { mode: 0o755 });
  }
  tool('.vibench/bin/vibench', "echo '" + JSON.stringify({ home, version, build: build.build }) + "'");
  // Only the pinned public root is synthetic. Perform all object and history checks with real git.
  tool(
    'git',
    `case "$*" in
    *'rev-list --max-parents=0 '*) roots=$(/usr/bin/git "$@")
      if test "$roots" = "${root}"; then echo 5fe1162b15858a28e4991d8b7db9c55faaedd8c4; else echo "$roots"; fi;;
    *) exec /usr/bin/git "$@";;
  esac`,
  );
  tool(
    'curl',
    `case "$*" in
 *redirect_url*) echo premature > early; exit 1;;
 *frame.html*) echo "content-security-policy: $(cat policy)";;
 *release.json*) cat tmp/release/1.0.0/release.json;;
 *https://vibench.dev/install.sh*)
   test -f switched || { touch early; exit 1; }
   case "$*" in *-L*url_effective*content_type*) ;; *) exit 1;; esac
   while test "$1" != -o; do shift; done
   cp response "$2"
   cat metadata;;
 *) exit 1;;
 esac`,
  );
  tool(
    'gh',
    `case "$*" in
 auth*) ;;
 repo*) echo PUBLIC;;
 *git/ref/tags/v1.0.0*) if test -e wrong-tag; then echo ${root}; else echo ${target}; fi;;
 *commits*) echo ${target};;
 *matching-refs*) echo '[]';;
 api*) if test -e draft; then jq -cs '[.]' draft; else echo '[]'; fi;;
 'release create'*) test "$5" = --target && test "$6" = ${target} || exit 3; echo '{"tag_name":"v1.0.0","draft":true,"target_commitish":"${target}","assets":[]}' >draft;;
 'release upload'*) if test -e fail && test "$(basename "$4")" = release.json; then exit 1; fi
 jq --arg name "$(basename "$4")" --arg digest "sha256:$(shasum -a 256 "$4" | cut -d' ' -f1)" '.assets += [{$name,$digest}]' draft >next; mv next draft;;
 'release edit'*) test "$5" = --target && test "$6" = ${target} || exit 3; jq '.draft=false' draft >next; mv next draft;;
 *) exit 1;;
 esac`,
  );
  tool(
    'pnpm',
    `case "$*" in
 *'release verify'*) ;;
 *'hosted build'*)
 cd tmp/release/1.0.0
 jq '{build,apiVersion,tunnelVersion,sandboxCsp:"new",files:{"release.json":$r,"install.sh":$s}}' --arg r "$(shasum -a 256 release.json|cut -d' ' -f1)" --arg s "$(shasum -a 256 install.sh|cut -d' ' -f1)" release.json >../../../web/build.json
 cd ../../..; tar -cf web.tar -C web .
 echo "{\\"archive\\":\\"web.tar\\",\\"sha256\\":\\"$(shasum -a 256 web.tar|cut -d' ' -f1)\\"}";;
 *--local-target*) ;;
 *'hosted deploy'*) echo switched >> switched;;
 *) exit 1;;
 esac`,
  );
  const run = (...flags: string[]) =>
    spawnSync(process.execPath, [resolve('deploy/release/cli.ts'), 'stable', '1.0.0', '--yes', ...flags], {
      cwd,
      encoding: 'utf8',
      env: { HOME: cwd, PATH: cwd + ':' + process.env.PATH },
    });
  const installed = join(home, 'current/release.json');
  // The same number of exclusions, but a product input substituted for a document.
  writeFileSync(join(cwd, rules), readFileSync(join(cwd, rules), 'utf8').replace(hidden, 'deploy/release/install.sh'));
  git('commit', '-qam', 'hide code');
  const badRules = run('--dry-run', '--ref', 'HEAD');
  assert.match(badRules.stderr, /排除范围/);
  const source = readFileSync(releaseFileFor(tar), 'utf8');
  writeFileSync(installed, source.replace(sha256File(tar), '0'.repeat(64)));
  assert.match(run('--dry-run').stderr, /live.*SHA-256/);
  writeFileSync(installed, source);
  for (const [bad, reason] of [
    [root, /Snapshot-Of/],
    [snapshot(trailer, 'HEAD^{tree}'), /文件树/],
    [snapshot(trailer + '\n' + trailer), /Snapshot-Of/],
    [snapshot(trailer, tree, target), /Snapshot-Of/],
    [snapshot(trailer, tree, build.build), /公开历史/],
  ] as const) {
    point(bad);
    const failed = run('--dry-run');
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, reason);
  }
  point(target);
  const dry = run('--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(dry.stdout.includes(target) && dry.stdout.includes(tree));
  assert.ok(!existsSync(dir));
  assert.match(run().stderr, /不能跳过表一/);
  assert.ok(!existsSync(join(cwd, 'draft')));
  assert.equal(sha256File(join(dir, archiveName('1.0.0'))), sha256File(tar));
  const path = join(dir, 'state.json');
  const state = () => JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(state().done, 'rehearse');
  assert.equal(JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8')).build, build.build);
  for (const id of [build.build, tree, target, sha256File(tar)]) assert.ok(state().source.includes(id));
  point(snapshot('replacement\n\n' + trailer));
  assert.match(run().stderr, /断点/);
  point(snapshot('next\n\nSnapshot-Of: ' + root, tree, target));
  writeFileSync(path, JSON.stringify({ ...state(), done: 'accept' }));
  writeFileSync(join(cwd, 'fail'), '');
  const partial = run();
  assert.notEqual(partial.status, 0);
  assert.equal(state().done, 'draft', partial.stderr);
  rmSync(join(cwd, 'fail'));
  const draft = join(cwd, 'draft');
  const saved = readFileSync(draft, 'utf8');
  writeFileSync(draft, saved.replace(target, build.build));
  assert.match(run().stderr, /不能覆盖已有 Release/);
  assert.equal(state().done, 'draft');
  writeFileSync(draft, saved);
  writeFileSync(join(cwd, 'policy'), 'old');
  assert.match(run().stderr, /CSP/);
  assert.equal(state().done, 'digests');
  assert.ok(!existsSync(join(cwd, 'switched')));
  writeFileSync(join(cwd, 'policy'), 'new');
  writeFileSync(join(cwd, 'wrong-tag'), '');
  assert.match(run().stderr, /公开标签/);
  assert.ok(!existsSync(join(cwd, 'switched')));
  rmSync(join(cwd, 'wrong-tag'));
  const reply = (body: string, type: string, url = 'https://app.vibench.dev/install.sh', code = 200) => {
    writeFileSync(join(cwd, 'response'), body);
    writeFileSync(join(cwd, 'metadata'), [code, url, type].join('\n'));
  };
  const plain = 'text/plain; charset=utf-8';
  for (const [body, type, url, code, reason] of [
    [script, plain, 'https://vibench.dev/install.sh', 200, /跳转/],
    [script, plain, undefined, 404, /404/],
    ['<!doctype html>', 'text/html; charset=UTF-8', undefined, 200, /Content-Type/],
    [script, 'TeXt/HtMl; charset=UTF-8', undefined, 200, /Content-Type/],
    [script, 'application/xhtml+xml', undefined, 200, /Content-Type/],
    [script, '', undefined, 200, /Content-Type/],
    [script.slice(10), plain, undefined, 200, /shebang/],
    ['#!/bin/sh\necho hello', plain, undefined, 200, /下载地址/],
    [script + '# changed', plain, undefined, 200, /SHA-256/],
  ] as const) {
    reply(body, type, url, code);
    const stopped = run();
    assert.notEqual(stopped.status, 0);
    assert.match(stopped.stderr, reason);
    assert.equal(state().done, 'deploy');
    assert.equal(readFileSync(join(cwd, 'runs'), 'utf8'), 'installed\n');
  }
  assert.ok(!existsSync(join(cwd, 'early')));
  reply(script, plain);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(cwd, 'switched'), 'utf8'), 'switched\n');
  assert.equal(readFileSync(join(cwd, 'runs'), 'utf8'), 'installed\ninstalled\n');
  assert.equal(state().done, 'external');
});
