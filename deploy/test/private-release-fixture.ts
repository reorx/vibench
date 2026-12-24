// The private repository around a stable release that is made public from this Mac, for `pnpm release prepare` and
// `pnpm release public`: 1.0.0 is what everybody has. git is the real one with bare repositories for the private and the
// public one on GitHub; gh, curl and pnpm are the stand-ins of public-release-fixture.ts, the others are here.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { archiveName, releaseFileFor, sha256File } from '../release/manifest.ts';
import { INSTALLER, toolsDir, worldIn } from './public-release-fixture.ts';
import { addDevices, scratch, write } from './release-fixture.ts';

export type T = { after(fn: () => void): void };
export const lists = 'scripts/public-snapshot/';

/** Its own tools, for all tests: macOS checks each new program it runs. */
let own: string | undefined;
function ownTools(): string {
  if (own) return own;
  own = scratch({ after: (fn) => void process.on('exit', fn) }, 'release-public-tools-');
  const log = '#!/bin/sh\nset -eu\nname=$(basename "$0")\necho "$name $*" >> $WORLD/calls\n';
  const fail =
    'if test -s $WORLD/fail; then case "$name $*" in *"$(cat $WORLD/fail)"*) echo "injected failure" >&2; exit 1;; esac; fi\n';
  // /usr/bin/git looks the real one up on every call, which takes longer than most of the calls themselves.
  const real = execFileSync('/usr/bin/xcrun', ['-f', 'git'], { encoding: 'utf8' }).trim();
  const tools = {
    // Only the pinned first public commit is synthetic.
    git: `${fail}case "$*" in
 *' push '*|'push '*) echo "git $*" >> $WORLD/calls;;
 *'rev-list --max-parents=0 '*) test "$('${real}' "$@")" = "$(cat $WORLD/root)"; echo 5fe1162b15858a28e4991d8b7db9c55faaedd8c4; exit;;
esac
exec '${real}' "$@"`,
    vibench: `echo "$name $*" >> $WORLD/calls\ntest "$*" = 'status --json' && test -z "\${VIBENCH_SESSION+x}" || exit 41\ncat $WORLD/live.json`,
    gitleaks: 'exit 0',
    codesign: 'echo TeamIdentifier=TESTTEAM01 >&2',
    security: 'cat $WORLD/identities',
  };
  for (const [name, body] of Object.entries(tools))
    writeFileSync(join(own, name), (name === 'git' ? '#!/bin/sh\nset -eu\nname=git\n' : log) + body + '\n', { mode: 0o755 });
  return own;
}

/** 1.0.0 with `files` besides, in the `places` registered as public. */
export function publicBefore(t: T, files: Record<string, string> = {}, places: string[] = []) {
  const cwd = scratch(t, 'private-release-');
  const f = worldIn(cwd);
  const env = {
    ...f.env,
    PATH: `${ownTools()}:${toolsDir()}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    // As in a session of live.
    VIBENCH_SESSION: 'as_x',
  };
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8' }).trim();
  mkdirSync(f.at('world/host'), { recursive: true });
  git('init', '-qb', 'master');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  for (const name of ['public', 'origin']) git('init', '-q', '--bare', '-b', 'master', name + '.git');
  for (const url of ['https://github.com/', 'git@github.com:'])
    git('config', '--add', `url.${f.at('public.git')}.insteadOf`, url + 'reorx/vibench.git');
  git('remote', 'add', 'origin', f.at('origin.git'));
  const commit = (message: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) write(cwd, path, text);
    git('add', '--', ...Object.keys(files));
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const before = commit('1.0.0', {
    '.gitleaks.toml': '',
    'CHANGELOG.md': '## 1.0.0\n\n- 旧的\n',
    'deploy/release/install.sh': INSTALLER,
    'landing-design/index.html': 'the same website',
    'kb/confidential/public-snapshot-scan.txt': '机器名\tsecret-host\n',
    [lists + 'exclude.txt']: `# self\n${lists}exclude.txt\n# mine\nkb/confidential/\n`,
    [lists + 'include.txt']: [lists, 'deploy/', 'landing-design/', 'CHANGELOG.md', '.gitleaks.toml', ...places]
      .map((place) => place + ' x\n')
      .join(''),
    [lists + 'reviewed.txt']: '',
    ...files,
  });
  git('tag', 'source/v1.0.0');
  const root = git('commit-tree', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', '-m', 'first');
  const oldPublic = git('commit-tree', before + '^{tree}', '-p', root, '-m', 'Snapshot-Of: ' + before);
  git('push', '-q', f.at('public.git'), oldPublic + ':refs/heads/master');

  const pack = (version: string, build: string, contentId: string, dir: string) => {
    mkdirSync(f.at(dir), { recursive: true });
    const devices = version === '1.0.0' ? {} : addDevices(f.at('package'), f.at(dir), version);
    const manifest = {
      schema: 1,
      platform: 'darwin-arm64',
      builtAt: '2026-12-22',
      build,
      contentId,
      signing: { identity: 'test', teamId: 'TESTTEAM01' },
      files: { 'app/Vibench.app/Contents/Info.plist': 'c'.repeat(64), ...devices },
      ...{ apiVersion: 2, tunnelVersion: 1, protocolVersion: 10, migrations: 9, deviceMigrations: 4 },
    };
    writeFileSync(f.at('package/build.json'), JSON.stringify(manifest));
    const tar = f.at(dir, archiveName(version));
    execFileSync('tar', ['-czf', tar, '-C', f.at('package'), 'build.json', ...Object.keys(devices)]);
    const file = { archive: archiveName(version), sha256: sha256File(tar), size: readFileSync(tar).length };
    const facts = { schema: 1, version, channel: 'stable', build, contentId, createdAt: manifest.builtAt };
    writeFileSync(releaseFileFor(tar), JSON.stringify({ ...facts, ...file }));
    return tar;
  };
  mkdirSync(f.at('package'));
  const old = pack('1.0.0', oldPublic, 'a'.repeat(64), 'tmp/release/1.0.0');
  writeFileSync(f.at('tmp/release/1.0.0/release.json'), readFileSync(releaseFileFor(old)));
  mkdirSync(f.at('world/host', oldPublic));
  symlinkSync('host/' + oldPublic, f.at('world/site'));
  f.set('site/release.json', readFileSync(releaseFileFor(old), 'utf8'));
  f.set('site/install.sh', INSTALLER);
  f.set('site/build.json', JSON.stringify({ build: oldPublic }));
  const releases = [{ tag_name: 'v1.0.0', draft: false, prerelease: false, assets: [] }];
  f.set('releases', JSON.stringify(releases));
  for (const [name, text] of [['tag', ''], ['policy', 'new'], ['root', root], ['calls', '']] as const) f.set(name, text);
  f.set('pushed', '');
  const named = (...names: string[]) => names.map((name) => ({ name }));
  f.set('private-workflows', JSON.stringify({ workflows: [{ path: '.github/workflows/site-deploy.yml', state: 'active' }] }));
  f.set('private-secrets', JSON.stringify({ secrets: named('CLOUDFLARE_API_TOKEN') }));
  f.set('private-variables', JSON.stringify({ variables: named('CLOUDFLARE_ACCOUNT_ID', 'SITE_BINDINGS') }));
  f.set('website', JSON.stringify({ status: 'completed', conclusion: 'success', jobs: [] }));

  for (const dir of ['.vibench/bin', '.vibench/current']) mkdirSync(f.at(dir), { recursive: true });
  symlinkSync(join(ownTools(), 'vibench'), f.at('.vibench/bin/vibench'));
  return { ...f, cwd, env, git, commit, pack, before, oldPublic };
}
