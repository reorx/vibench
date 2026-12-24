// A Mac whose live runs the signed package 1.0.0-local.1, with the public snapshot of its commit and nothing released
// yet, for `pnpm release stable` (deploy/release/stable.ts). git is the real one but for the pinned first public
// commit; gh, curl, pnpm and the installed vibench are stand-ins over files in `cwd`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { archiveName, releaseFileFor, sha256File, type BuildManifest } from '../release/manifest.ts';
import { addDevices, scratch } from './release-fixture.ts';

export const fixtureBuild: BuildManifest = {
  schema: 1,
  platform: 'darwin-arm64',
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

export const releaseCli = resolve(import.meta.dirname, '../release/cli.ts');

export function liveRelease(t: { after(fn: () => void): void }) {
  const cwd = scratch(t, 'release-cli-');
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
  const lists = ['scripts/public-snapshot/include.txt', 'scripts/public-snapshot/reviewed.txt'];
  for (const file of ['local-operations.md', 'operations-guide.md', 'public-snapshot-scan.txt'])
    writeFileSync(join(cwd, 'kb/confidential', file), 'private');
  writeFileSync(join(cwd, hidden), 'private');
  const left = [rules, 'kb/confidential/', ...lists, hidden];
  writeFileSync(join(cwd, rules), left.map((path) => '# why\n' + path).join('\n'));
  writeFileSync(join(cwd, lists[0]), 'deploy/ x\npackages/ x\napps/ x\n');
  writeFileSync(join(cwd, lists[1]), '');
  git('add', 'kb', 'scripts');
  git('commit', '-qm', 'private');
  const files = { ...fixtureBuild.files, ...addDevices(join(home, 'current'), join(cwd, 'tmp/releases/vibench'), version) };
  const build = { ...fixtureBuild, build: git('rev-parse', 'HEAD'), files };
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
  execFileSync('tar', ['-czf', tar, '-C', join(home, 'current'), 'build.json', 'devices.json']);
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
  writeFileSync(join(home, 'current/release.json'), readFileSync(releaseFileFor(tar)));
  // A call that has the text in the file `inject` in it fails, with the message in the file `says`.
  const inject = `if test -s '${cwd}/inject'; then case "$(basename "$0") $*" in *"$(cat '${cwd}/inject')"*) cat '${cwd}/says' >&2 2> /dev/null || echo injected failure >&2; exit 1;; esac; fi\n`;
  function tool(name: string, body: string) {
    writeFileSync(join(cwd, name), '#!/bin/sh\nset -eu\n' + inject + body, { mode: 0o755 });
  }
  tool('sleep', `echo "$*" >> '${cwd}/waits'`);
  tool('.vibench/bin/vibench', "echo '" + JSON.stringify({ home, version, build: build.build }) + "'");
  // The keychain: what `security find-identity -v -p codesigning` prints.
  tool('security', "cat '" + cwd + "/identities'");
  // Only the pinned public root is synthetic. Perform all object and history checks with real git.
  // /usr/bin/git looks the real one up on every call, which takes longer than most of the calls themselves.
  const real = execFileSync('/usr/bin/xcrun', ['-f', 'git'], { encoding: 'utf8' }).trim();
  tool(
    'git',
    `case "$*" in
    *'rev-list --max-parents=0 '*) roots=$('${real}' "$@")
      if test "$roots" = "${root}"; then echo 5fe1162b15858a28e4991d8b7db9c55faaedd8c4; else echo "$roots"; fi;;
    *) exec '${real}' "$@";;
  esac`,
  );
  tool(
    'curl',
    `case "$*" in
 *redirect_url*) echo premature > early; exit 1;;
 *frame.html*) echo "content-security-policy: $(cat policy)";;
 *app.vibench.dev/build.json*) if test -f switched; then tar -xOf web.tar ./build.json; else echo '{}'; fi;;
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
 api*) if test -s bad-digests; then jq -cs '.[0].assets[0].digest="sha256:0" | [.]' draft
 elif test -e draft; then
   # Wrong only once all ten were seen: the step that uploads them has read them back by then.
   if test -e bad-digests && test "$(jq '.assets|length' draft)" = 10; then echo now > bad-digests; fi
   jq -cs '[.]' draft; else echo '[]'; fi;;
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
 *'release verify'*) echo '{"intel":null}';;
 *'hosted build'*)
 cd tmp/release/1.0.0
 jq '{build,apiVersion,tunnelVersion,sandboxCsp:"new",files:{"release.json":$r,"install.sh":$s}}' --arg r "$(shasum -a 256 release.json|cut -d' ' -f1)" --arg s "$(shasum -a 256 install.sh|cut -d' ' -f1)" release.json >../../../web/build.json
 cp release.json install.sh ../../../web/; cd ../../..; tar -cf web.tar -C web .
 echo "{\\"archive\\":\\"web.tar\\",\\"sha256\\":\\"$(shasum -a 256 web.tar|cut -d' ' -f1)\\"}";;
 *--local-target*) ;;
 *'hosted status'*) echo '{"releases":[]}';;
 *'hosted deploy'*) echo switched >> switched;;
 *) exit 1;;
 esac`,
  );
  const env = { HOME: cwd, PATH: cwd + ':' + process.env.PATH };
  return { cwd, dir, home, version, git, point, script, hidden, rules, lists, root, tree, trailer, snapshot, build, target, tar, env };
}
