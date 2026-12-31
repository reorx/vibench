// What is public around a stable release built from its tag, for `pnpm release step` and `pnpm release switch-app`.
// Version 1.0.0 is public and on the app site, from before there were device programs; 1.1.0 has its tag, and its
// package is built, with four of them next to it. gh, curl and pnpm are stand-ins over the files in <cwd>/world; git
// is the real one.
import { execFile, execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { archiveName, releaseFileFor, sha256File } from '../release/manifest.ts';
import type { DevicePlatform } from '../release/devices.ts';
import { addDevices, scratch } from './release-fixture.ts';

type T = { after(fn: () => void): void };
export const releaseCli = resolve(import.meta.dirname, '../release/cli.ts');
export const INSTALLER =
  '#!/bin/sh\ndownloads=https://github.com/reorx/vibench/releases/download\nmkdir -p "$VIBENCH_HOME/current"\ncp package/build.json "$VIBENCH_HOME/current/"\n';
export const oldBuild = '1'.repeat(40);
/** The private commit 1.1.0 is of. world/pushed says that the private repository on GitHub has it. */
export const privateSource = 'd'.repeat(40);

// A call that has the text in world/fail in it is refused. world/offline is `<times> <text>`: that many calls with the
// text get no answer. With a number in world/slow, that many reads after a change of the Releases show the ones before.
const HEAD = `#!/bin/sh
set -eu
name=$(basename "$0")
echo "$name $*" >> $WORLD/calls
if test -s $WORLD/fail; then case "$name $*" in *"$(cat $WORLD/fail)"*) echo "injected failure" >&2; exit 1;; esac; fi
if test -s $WORLD/offline; then
  read -r times text < $WORLD/offline || :
  case "$name $*" in *"$text"*) if test "$times" -gt 0; then
    echo "$((times - 1)) $text" > $WORLD/offline
    case $name in
      curl) echo 'curl: (35) LibreSSL SSL_connect: SSL_ERROR_SYSCALL in connection to app.vibench.dev:443 ' >&2;;
      *) echo 'Get "https://api.github.com/": net/http: TLS handshake timeout' >&2;;
    esac
    exit 1
  fi;; esac
fi
`;
const TOOLS = {
  sleep: ':',
  gh: `before() { test ! -s $WORLD/slow || { cp $WORLD/releases $WORLD/stale; cp $WORLD/slow $WORLD/behind; }; }
list() {
  behind=$(cat $WORLD/behind 2> /dev/null || echo 0)
  if test "$behind" -gt 0; then echo $((behind - 1)) > $WORLD/behind; cat $WORLD/stale; else cat $WORLD/releases; fi
}
edit() { before; jq "$1" $WORLD/releases > next; mv next $WORLD/releases; }
case "$*" in
 'auth status '*) ;;
 'repo view '*) echo PUBLIC;;
 'api repos/reorx/vibench --jq .permissions.push') cat $WORLD/may-push;;
 'run list --workflow daily.yml '*) cat $WORLD/daily;;
 'run view 55 --json jobs --repo reorx/vibench') cat $WORLD/daily-jobs;;
 'run list --workflow devices.yml '*) cat $WORLD/devices-runs;;
 'run view 56 --json jobs --repo reorx/vibench') cat $WORLD/devices-jobs;;
 'api repos/reorx/vibench/commits/'*' --jq .commit.message') cat $WORLD/snapshot;;
 'api repos/reorx/vibench-full/commits/tags/source/v1.1.0 --jq .sha')
   test -e $WORLD/pushed || { echo 'gh: No commit found for SHA: tags/source/v1.1.0 (HTTP 422)' >&2; exit 1; }
   sed -n 's/^Snapshot-Of: //p' $WORLD/snapshot;;
 'api repos/reorx/vibench-full/actions/'*'?per_page=100 --jq '*)
   list=\${2##*/}; jq -r "$4" "$WORLD/private-\${list%%\\?*}";;
 'workflow run site-deploy.yml --repo reorx/vibench-full --ref source/v1.1.0 '*)
   echo https://github.com/reorx/vibench-full/actions/runs/90;;
 'run view 90 --repo reorx/vibench-full --json '*)
   cat $WORLD/website; test ! -e $WORLD/website-next || mv $WORLD/website-next $WORLD/website;;
 *git/ref/tags/v1.1.0*) cat $WORLD/tag;;
 *git/matching-refs/tags/v1.1.0) jq -Rnc '[inputs | {ref:"refs/tags/v1.1.0",object:{sha:.}}]' $WORLD/tag;;
 *git/matching-refs/tags/v*)
   name=\${2##*/}
   cat "$WORLD/tag-$name" 2> /dev/null | jq -Rnc --arg ref "refs/tags/$name" '[inputs | {$ref,object:{sha:.}}]';;
 'api --paginate'*) echo "[$(list)]";;
 'api repos/'*'/actions/artifacts?name=app-site-1.1.0&per_page=100') cat $WORLD/artifacts;;
 'api repos/'*'/actions/runs/70/jobs?per_page=100') cat $WORLD/jobs;;
 'api repos/'*'/actions/runs/'*) cat $WORLD/run-\${2##*/};;
 'api repos/'*'/actions/artifacts/7/zip') cat $WORLD/zip;;
 'release create v1.1.0 --draft --verify-tag '*)
   edit '. + [{tag_name:"v1.1.0",draft:true,prerelease:false,immutable:false,target_commitish:"master",assets:[]}]'
   if test -s $WORLD/lost-reply; then
     case "$(cat $WORLD/lost-reply)" in
       public) edit '.[-1].draft=false';;
       unreadable) echo '99 api --paginate' > $WORLD/offline;;
       prerelease) edit '.[-1].prerelease=true';;
     esac
     echo 'Post "https://api.github.com/repos/reorx/vibench/releases": EOF' >&2
     exit 1
   fi;;
 'release create v1.1.0 --draft --target '*)
   edit '. + [{tag_name:"v1.1.0",draft:true,prerelease:false,immutable:false,target_commitish:"'$6'",assets:[]}]';;
 'release upload v1.1.0 '*)
   before; mkdir -p $WORLD/assets; cp "$4" $WORLD/assets/; name=$(basename "$4")
   digest="sha256:$(shasum -a 256 "$4" | cut -d' ' -f1)"
   if test "$name" = "$(cat $WORLD/garble 2> /dev/null)"; then digest=sha256:0; fi
   jq --arg name "$name" --arg digest "$digest" '.[-1].assets |= map(select(.name != $name)) + [{$name,$digest}]' $WORLD/releases > next; mv next $WORLD/releases;;
 'release download v1.1.0 --pattern SHA256SUMS --output - '*) cat $WORLD/assets/SHA256SUMS;;
 'release edit v1.1.0 --draft=false --verify-tag '*) edit '.[-1].draft=false';;
 'release edit v1.1.0 --draft=false --target '*)
   edit '.[-1].draft=false'; echo "$6" > $WORLD/tag;;
 'release edit v1.1.0 --prerelease '*) edit '.[-1].prerelease=true';;
 'release delete v'*' --yes '*) edit 'map(select(.tag_name != "'$3'"))';;
 'release verify-asset v1.1.0 '*) cmp -s "$4" $WORLD/assets/$(basename "$4");;
 *) exit 9;;
esac`,
  curl: `out=; previous=
for argument; do test "$previous" != -o || out=$argument; previous=$argument; done
send() { if test -n "$out"; then cp "$1" "$out"; else cat "$1"; fi; }
case "$*" in
 *releases/download/v1.0.0/release.json*) send tmp/release/1.0.0/release.json;;
 *releases/download/v1.1.0/*) send $WORLD/assets/\${previous##*/};;
 *app.vibench.dev/release.json*) send $WORLD/site/release.json;;
 *app.vibench.dev/build.json*) send $WORLD/site/build.json;;
 *artifact.vibench.dev/frame.html*) echo "content-security-policy: $(cat $WORLD/policy)";;
 *https://vibench.dev/install.sh*) send $WORLD/site/install.sh; printf '200\\nhttps://app.vibench.dev/install.sh\\ntext/plain';;
 *) exit 9;;
esac`,
  // Like the real ones: no two archives of a page are the same, and the site's machine takes a build only once. It
  // keeps every build it took, also one it switched back from because its probe failed.
  pnpm: `current() { ln -sfn "host/$2" $WORLD/site; echo "$1 $2" >> $WORLD/switched; }
case "$*" in
 '-s relay:release status --host vibench-hosted') jq -Rnc '{current:input}' $WORLD/relay;;
 '-s release verify '*) cat $WORLD/verified 2> /dev/null || echo '{"intel":null}';;
 'install --frozen-lockfile') ;;
 # The checks of a release stay on this machine and run whether or not they passed before.
 test:hosted) test "$VIBENCH_TEST_LOCAL$VIBENCH_TEST_FRESH" = 11 || exit 9;;
 '-s hosted build --profile app --ref '*' --release '*' --install-script '*)
   rm -rf page; mkdir page; echo built >> $WORLD/builds; cp $WORLD/builds page/index.html
   cp "$9" page/release.json; cp "\${11}" page/install.sh
   jq --arg r "$(shasum -a 256 "$9" | cut -d' ' -f1)" --arg s "$(shasum -a 256 "\${11}" | cut -d' ' -f1)" \\
     '{build,apiVersion,tunnelVersion,sandboxCsp:"new",files:{"release.json":$r,"install.sh":$s}}' "$9" > page/build.json
   tar -cf page.tar -C page .
   echo "{\\"archive\\":\\"$PWD/page.tar\\",\\"sha256\\":\\"$(shasum -a 256 page.tar | cut -d' ' -f1)\\"}";;
 '-s hosted deploy '*' --local-target '*) for target; do :; done; test ! -e "$target/current"; touch "$target/current";;
 '-s hosted status --profile app --host vibench-hosted') ls $WORLD/host | jq -Rnc --arg current "$(basename "$(readlink $WORLD/site)")" '{$current,releases:[inputs]}';;
 '-s hosted rollback '*' --profile app --host vibench-hosted --yes') test -d $WORLD/host/$4; current rollback $4;;
 '-s hosted deploy --profile app --host vibench-hosted --yes --archive '*)
   test "$(shasum -a 256 "\${10}" | cut -d' ' -f1)" = "\${12}"
   case "$*" in *' --check-only') exit 0;; esac
   build=$(tar -xOf "\${10}" ./build.json | jq -r .build)
   test ! -e $WORLD/host/$build || { echo 'immutable build already exists; use rollback' >&2; exit 1; }
   mkdir $WORLD/host/$build; tar -xf "\${10}" -C $WORLD/host/$build
   test ! -e $WORLD/probe-fails || { echo 'probe failed' >&2; exit 1; }
   current deploy $build;;
 *) exit 9;;
esac`,
};

/** The stand-ins, written once: macOS checks each new program it runs. */
let tools: string | undefined;
export function toolsDir(): string {
  if (tools) return tools;
  tools = scratch({ after: (fn) => void process.on('exit', fn) }, 'public-release-tools-');
  for (const [name, body] of Object.entries(TOOLS)) {
    writeFileSync(join(tools, name), HEAD + body + '\n');
    chmodSync(join(tools, name), 0o755);
  }
  return tools;
}

/** What the person who tried the package fills in. */
export function fillForm(dir: string, to: string) {
  const form = JSON.parse(readFileSync(join(dir, 'accept-form.json'), 'utf8'));
  for (const row of Object.values<Record<string, unknown>>(form.results))
    Object.assign(row, { passed: true, evidence: '看到了' });
  writeFileSync(to, JSON.stringify({ ...form, testedBy: '测试机' }));
}

/** The world in `cwd`, as it is there: a copy of one goes on from where the first was. */
export function worldIn(cwd: string) {
  const at = (...path: string[]) => join(cwd, ...path);
  const world = (name: string) => readFileSync(at('world', name), 'utf8');
  const dir = at('tmp/release/1.1.0');
  const tar = at('built', archiveName('1.1.0'));
  const env = {
    HOME: cwd,
    WORLD: at('world'),
    PATH: toolsDir() + ':' + process.env.PATH,
    GITHUB_OUTPUT: at('outputs'),
  };
  /** Runs one of our scripts in `cwd`. */
  const node = (script: string, args: string[], extra: Record<string, string> = {}) =>
    new Promise<{ status: number; stdout: string; stderr: string; result: Record<string, unknown> }>((done) =>
      execFile(process.execPath, [script, ...args], { cwd, env: { ...env, ...extra } }, (error, stdout, stderr) =>
        done({ status: error ? Number(error.code) : 0, stdout, stderr, result: stdout[0] === '{' ? JSON.parse(stdout) : {} }),
      ),
    );
  const cli = (args: string[], extra: Record<string, string> = {}) => node(releaseCli, args, extra);
  const run = (step: string, ...flags: string[]) => cli(['step', step, '1.1.0', ...flags]);
  const flags = (step: string) =>
    ({
      verify: ['--package', tar],
      accept: ['--accepted', at('accepted.json')],
      public: ['--yes'],
      deploy: ['--yes'],
    })[step] ?? [];
  return {
    at,
    dir,
    tar,
    env,
    node,
    cli,
    run,
    /** With what the step needs. */
    step: (step: string) => run(step, ...flags(step)),
    world,
    set: (name: string, text: string) => writeFileSync(at('world', name), text),
    /** Changes a JSON file of the world. */
    edit: (name: string, change: (value: any) => void) => {
      const value = JSON.parse(world(name));
      change(value);
      writeFileSync(at('world', name), JSON.stringify(value));
    },
    /** What the app site was switched with and to, in order. */
    switches: () => (existsSync(at('world/switched')) ? world('switched').trim().split('\n') : []),
    /** The version `vibench upgrade` gets. */
    appVersion: () => JSON.parse(world('site/release.json')).version as string,
    isPublic: () => !JSON.parse(world('releases')).at(-1).draft,
    calls: () => (existsSync(at('world/calls')) ? world('calls').split('\n').filter(Boolean) : []),
    acceptForm: () => fillForm(dir, at('accepted.json')),
  };
}

export function publicRelease(t: T, { devices: platforms }: { devices?: DevicePlatform[] } = {}) {
  const cwd = scratch(t, 'public-release-');
  const at = (...path: string[]) => join(cwd, ...path);
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  for (const dir of ['deploy/release', 'world/host/' + oldBuild, 'package', 'built'])
    mkdirSync(at(dir), { recursive: true });
  writeFileSync(at('deploy/release/install.sh'), INSTALLER);
  writeFileSync(at('CHANGELOG.md'), '## 1.1.0\n\n- 新的\n\n## 1.0.0\n\n- 旧的\n');
  git('init', '-qb', 'master');
  git('add', 'deploy', 'CHANGELOG.md');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', '1.1.0');
  const commit = git('rev-parse', 'HEAD');

  function release(version: string, build: string, dir: string, patch: { build?: object; release?: object } = {}) {
    mkdirSync(at(dir), { recursive: true });
    const devices = version === '1.0.0' ? {} : addDevices(at('package'), at(dir), version, platforms);
    const manifest = {
      schema: 1,
      platform: 'darwin-arm64',
      builtAt: '2026-12-22',
      build,
      contentId: (version === '1.0.0' ? 'a' : 'b').repeat(64),
      signing: { identity: 'test', teamId: 'TESTTEAM01' },
      files: { 'app/Vibench.app/Contents/Info.plist': 'c'.repeat(64), ...devices },
      apiVersion: 2,
      tunnelVersion: 1,
      protocolVersion: 10,
      migrations: 9,
      deviceMigrations: 4,
      ...patch.build,
    };
    writeFileSync(at('package/build.json'), JSON.stringify(manifest));
    const tar = at(dir, archiveName(version));
    execFileSync('tar', ['-czf', tar, '-C', at('package'), 'build.json', ...Object.keys(devices)]);
    const facts = { schema: 1, version, channel: 'stable', build, contentId: manifest.contentId };
    const file = { archive: archiveName(version), sha256: sha256File(tar), size: readFileSync(tar).length };
    const text = JSON.stringify({ ...facts, ...file, createdAt: manifest.builtAt, ...patch.release });
    writeFileSync(releaseFileFor(tar), text);
    return { tar, text };
  }
  const old = release('1.0.0', oldBuild, 'tmp/release/1.0.0').text;
  writeFileSync(at('tmp/release/1.0.0/release.json'), old);
  symlinkSync('host/' + oldBuild, at('world/site'));
  writeFileSync(at('world/site/release.json'), old);
  writeFileSync(at('world/site/install.sh'), INSTALLER);
  writeFileSync(at('world/site/build.json'), JSON.stringify({ build: oldBuild }));
  writeFileSync(at('world/tag'), commit);
  writeFileSync(at('world/policy'), 'new');
  writeFileSync(at('world/releases'), '[{"tag_name":"v1.0.0","draft":false,"prerelease":false,"assets":[]}]');
  release('1.1.0', commit, 'built');
  return { ...worldIn(cwd), cwd, commit, release };
}

/** Puts what a run of the release workflow uploads where `gh` finds it: the two files `step web` made. */
export function uploadPage(f: Pick<ReturnType<typeof worldIn>, 'at' | 'dir' | 'set'>, commit: string) {
  const zip = f.at('page.zip');
  execFileSync('zip', ['-qj', zip, join(f.dir, 'web.tar'), join(f.dir, 'web.json')]);
  cpSync(zip, f.at('world/zip'));
  const artifact = {
    id: 7,
    name: 'app-site-1.1.0',
    digest: 'sha256:' + sha256File(zip),
    expired: false,
    created_at: '2026-12-22T06:00:00Z',
    workflow_run: { id: 70, head_branch: 'v1.1.0', head_sha: commit },
  };
  const run = { id: 70, event: 'push', path: '.github/workflows/release.yml', head_branch: 'v1.1.0', head_sha: commit };
  f.set('artifacts', JSON.stringify({ total_count: 1, artifacts: [artifact] }));
  f.set('run-70', JSON.stringify(run));
  return { artifact, run };
}

async function publishOnce() {
  const f = publicRelease({ after: (fn) => void process.on('exit', fn) });
  for (const step of ['verify', 'web', 'draft', 'upload', 'public']) {
    const { status, stderr } = await f.step(step);
    if (status) throw Error(step + ' ' + stderr);
  }
  uploadPage(f, f.commit);
  f.set('snapshot', 'Vibench 快照 2026-12-22\n\nSnapshot-Of: ' + privateSource);
  f.set('pushed', '');
  const named = (...names: string[]) => names.map((name) => ({ name }));
  const site = { path: '.github/workflows/site-deploy.yml', state: 'active' };
  f.set('private-workflows', JSON.stringify({ workflows: [site] }));
  f.set('private-secrets', JSON.stringify({ secrets: named('CLOUDFLARE_API_TOKEN', 'DISCORD_RELEASE_BOT_TOKEN') }));
  f.set('private-variables', JSON.stringify({ variables: named('CLOUDFLARE_ACCOUNT_ID', 'SITE_BINDINGS') }));
  f.set('website', JSON.stringify(websiteRun));
  writeFileSync(f.at('world/calls'), '');
  return { cwd: f.cwd, commit: f.commit };
}

let published: ReturnType<typeof publishOnce> | undefined;
/** The run of the private repository that publishes the website and announces the version, when all goes well. */
export const websiteRun = {
  status: 'completed',
  conclusion: 'success',
  jobs: ['plan', 'build', 'publish', '公布前核对', 'Discord 公告 / 发公告'].map((name) => ({
    name,
    status: 'completed',
    conclusion: 'success',
  })),
};

/** 1.1.0 as the release workflow leaves it: the Release public, the page among the run's files, the app site at 1.0.0. */
export async function publishedRelease(t: T) {
  // Made once for all tests of a file, each of which gets its own copy.
  const ready = await (published ??= publishOnce());
  const cwd = scratch(t, 'published-');
  for (const name of readdirSync(ready.cwd))
    cpSync(join(ready.cwd, name), join(cwd, name), { recursive: true, verbatimSymlinks: true });
  return { ...worldIn(cwd), commit: ready.commit };
}
