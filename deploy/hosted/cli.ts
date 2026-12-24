import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build as bundle } from 'esbuild';
import { makePublicOutputDirectory } from '../public-artifacts.ts';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// Built archives and local rehearsal targets; tmp/ is ignored by git.
const releases = join(repo, 'tmp/releases');
const nodeVersion = '24.18.0';
const nodeSha = '55aa7153f9d88f28d765fcdad5ae6945b5c0f98a36881703817e4c450fa76742';
const profiles = {
  app: { root: '/srv/vibench-web', site: 'https://app.vibench.dev', sandbox: 'https://artifact.vibench.dev' },
  nightly: {
    root: '/srv/vibench-web-nightly',
    site: 'https://nightly.vibench.dev',
    sandbox: 'https://artifact-nightly.vibench.dev',
  },
};
type Profile = keyof typeof profiles;
function siteArgs(profile?: Profile) {
  if (!profile) return [];
  const { site, sandbox } = profiles[profile];
  return ['--profile', profile, '--site', site, '--sandbox-site', sandbox];
}
function outputDir(profile?: Profile) {
  return join(releases, profile ? 'hosted-' + profile : 'relay');
}
const sshOptions = ['-o', 'BatchMode=yes', '-o', 'ForwardAgent=no', '-o', 'StrictHostKeyChecking=yes'];
function run(command: string, args: string[], cwd = repo, input?: string) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    input,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.error || result.stdout}`);
  return result.stdout;
}
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
function files(root: string, prefix = ''): Record<string, string> {
  return Object.fromEntries(
    readdirSync(join(root, prefix), { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((entry) => {
        const name = prefix + entry.name;
        if (entry.isSymbolicLink()) throw new Error('symlinks are not release files');
        return entry.isDirectory() ? Object.entries(files(root, name + '/')) : [[name, hash(join(root, name))]];
      }),
  );
}
async function relayBuild(source: string, output: string) {
  mkdirSync(join(output, 'src'), { recursive: true });
  const entry = join(source, 'apps/relay/src');
  writeFileSync(
    join(entry, 'release-smoke.ts'),
    `import {Store} from './store.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const dir=mkdtempSync(join(tmpdir(),'relay-smoke-'));
let store;
try {
  store=Store.open(join(dir,'relay.sqlite'));
  if(store.sql.prepare('PRAGMA user_version').get().user_version !== 2) throw new Error('schema');
  const invitation=store.createInvite('smoke');
  const host=store.redeem(invitation.invite);
  store.authenticate(host.hostId,host.credential);
  store.revokeHost(host.hostId);
  store.changeMember('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'suspend', 0);
  store.close();
  store=Store.open(join(dir,'relay.sqlite'));
  if(!store.listHosts()[0]?.revokedAt || store.listInvites().length || store.pendingEvents()[0]?.state !== 'suspended') throw new Error('persistence');
} finally {store?.close();rmSync(dir,{recursive:true,force:true});}
`,
  );
  for (const [name, input] of [
    ['main', 'main'],
    ['cli', 'cli'],
    ['smoke', 'release-smoke'],
  ]) {
    await bundle({
      entryPoints: [join(entry, input + '.ts')],
      outfile: join(output, 'src', name + '.mjs'),
      bundle: true,
      platform: 'node',
      target: 'node24',
      format: 'esm',
      packages: 'bundle',
      external: ['bufferutil', 'utf-8-validate'],
      banner: {
        js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
      },
    });
  }
  cpSync(join(source, 'apps/relay/drizzle'), join(output, 'drizzle'), { recursive: true });
  const archive = join(source, 'node.tar.xz');
  run('curl', [
    '--fail',
    '--silent',
    '--show-error',
    '--location',
    `https://nodejs.org/dist/v${nodeVersion}/node-v${nodeVersion}-linux-x64.tar.xz`,
    '-o',
    archive,
  ]);
  if (hash(archive) !== nodeSha) throw new Error('Node checksum mismatch');
  run('tar', ['-xf', archive, '-C', source]);
  mkdirSync(join(output, 'node/bin'), { recursive: true });
  const nodeRoot = join(source, `node-v${nodeVersion}-linux-x64`);
  cpSync(join(nodeRoot, 'bin/node'), join(output, 'node/bin/node'));
  cpSync(join(nodeRoot, 'LICENSE'), join(output, 'node/LICENSE'));
  mkdirSync(join(output, 'bin'));
  writeFileSync(
    join(output, 'bin/relay-admin'),
    '#!/bin/sh\nbase=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$base/node/bin/node" "$base/src/cli.mjs" "$@"\n',
    { mode: 0o755 },
  );
  cpSync(join(source, 'pnpm-lock.yaml'), join(output, 'dependency-lock.yaml'));
  // Smoke with this Mac's Node now; the transaction also executes bundled Linux Node before switching.
  run(process.execPath, [join(output, 'src/smoke.mjs')]);
}
function commit(ref: string) {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', ref + '^{commit}'], {
    cwd: repo,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`${ref} is not a commit`);
  return result.stdout.trim();
}
async function build(
  kind: 'hosted' | 'relay',
  fixture: string | undefined,
  ref: string,
  profile?: Profile,
  extras?: Record<string, string>,
) {
  const sha = commit(ref);
  if (profile === 'app' && !extras) throw new Error('app builds require --release and --install-script');
  const scratch = mkdtempSync(join(tmpdir(), 'vibench-release-'));
  const out = join(scratch, 'output');
  mkdirSync(out);
  try {
    if (fixture) {
      cpSync(resolve(fixture), out, { recursive: true });
      const manifest = JSON.parse(readFileSync(join(out, 'build.json'), 'utf8'));
      manifest.testOnly = true;
      writeFileSync(join(out, 'build.json'), JSON.stringify(manifest, null, 2) + '\n');
    } else {
      const source = join(scratch, 'source');
      mkdirSync(source);
      const archive = join(scratch, 'source.tar');
      run('git', ['archive', '--format=tar', '--output', archive, sha]);
      run('tar', ['-xf', archive, '-C', source]);
      run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], source);
      if (profile) {
        const { site, sandbox: sandboxOrigin } = profiles[profile];
        const result = spawnSync('pnpm', ['--filter', '@vibench/web', 'build:hosted'], {
          cwd: source,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            VIBENCH_BUILD_ID: sha,
            VIBENCH_WEB_MODE: 'hosted',
            VIBENCH_WEB_ORIGIN: site,
            VIBENCH_RELAY_URL: 'wss://relay.vibench.dev/ws',
            VIBENCH_SANDBOX_ORIGIN: sandboxOrigin,
          },
          maxBuffer: 16 * 1024 * 1024,
        });
        if (result.status !== 0) throw new Error('build:hosted failed: ' + result.stderr + result.stdout);
        cpSync(join(source, 'apps/web/dist-hosted'), out, { recursive: true });
        const manifest = JSON.parse(readFileSync(join(out, 'build.json'), 'utf8'));
        if (manifest.build !== sha) throw new Error('W2 build SHA does not match archived commit');
        // A commit before the page sandbox ignores the variable: its build would leave the sandbox site empty.
        if (manifest.sandboxOrigin !== sandboxOrigin)
          throw new Error(`build.json has no page sandbox for ${sandboxOrigin}`);
      } else {
        await relayBuild(source, out);
        writeFileSync(
          join(out, 'build.json'),
          JSON.stringify(
            {
              build: sha,
              mode: 'relay',
              schemaVersion: 2,
              nodeVersion,
              nodeSha,
              platform: 'linux-x64',
              files: files(out),
            },
            null,
            2,
          ) + '\n',
        );
      }
    }
    const manifest = JSON.parse(readFileSync(join(out, 'build.json'), 'utf8'));
    if (!/^[a-f0-9]{40}$/.test(manifest.build)) throw new Error('invalid build');
    if (extras) {
      for (const [name, path] of Object.entries(extras)) {
        const body = readFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), path));
        writeFileSync(join(out, name), body);
        manifest.files[name] = createHash('sha256').update(body).digest('hex');
      }
      writeFileSync(join(out, 'build.json'), JSON.stringify(manifest, null, 2) + '\n');
    }
    const directory = fixture && extras ? join(outputDir(profile), 'fixtures') : outputDir(profile);
    makePublicOutputDirectory(directory);
    const archive = join(directory, manifest.build + '.tar');
    run('tar', ['-cf', archive, '-C', out, '.']);
    chmodSync(archive, 0o644);
    // Validation uses a disposable target, including complete file inventory and link checks.
    run('uv', [
      'run',
      '--no-project',
      'python',
      join(repo, 'deploy/hosted/remote.py'),
      'deploy',
      '--kind',
      kind,
      ...siteArgs(profile),
      '--root',
      join(scratch, 'validation'),
      '--archive',
      archive,
      '--local-test',
    ]);
    writeFileSync(
      join(directory, 'latest.json'),
      JSON.stringify({ archive, build: manifest.build, testOnly: !!fixture, sha256: hash(archive) }, null, 2) + '\n',
    );
    console.log(JSON.stringify({ archive, build: manifest.build, testOnly: !!fixture, sha256: hash(archive) }));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      profile: { type: 'string', multiple: true },
      release: { type: 'string' },
      'install-script': { type: 'string' },
      host: { type: 'string' },
      yes: { type: 'boolean' },
      fixture: { type: 'string' },
      'local-target': { type: 'string' },
      'probe-url': { type: 'string' },
      'sandbox-probe-url': { type: 'string' },
      archive: { type: 'string' },
      sha256: { type: 'string' },
      'check-only': { type: 'boolean' },
      ref: { type: 'string' },
      'keep-days': { type: 'string' },
    },
  });
  const [kind, command, buildId] = positionals;
  if (kind !== 'hosted' && kind !== 'relay') throw new Error('component must be hosted or relay');
  const profile = values.profile?.[0];
  if (kind === 'hosted' ? values.profile?.length !== 1 : values.profile !== undefined)
    throw new Error('hosted requires exactly one --profile app|nightly; relay takes none');
  if (profile !== undefined && profile !== 'app' && profile !== 'nightly')
    throw new Error('invalid --profile app|nightly');
  if (
    !['build', 'deploy', 'status', 'rollback', 'prune'].includes(command ?? '') ||
    positionals.length > (command === 'rollback' ? 3 : 2)
  )
    throw new Error(
      'usage: build [--ref COMMIT] | deploy --host HOST --yes [--archive TAR [--sha256 DIGEST]] [--check-only] | status --host HOST | rollback SHA --host HOST --yes | prune --host HOST [--keep-days 90] [--yes: without it only prints]',
    );
  if (values.sha256 !== undefined && (command !== 'deploy' || !values.archive || !/^[a-f0-9]{64}$/.test(values.sha256)))
    throw new Error('--sha256 requires deploy with --archive and a SHA-256 digest');
  if (values['check-only'] && (command !== 'deploy' || values['local-target']))
    throw new Error('--check-only requires a production deploy');
  const keepDays = values['keep-days'];
  if (command === 'prune' && kind !== 'hosted') throw new Error('prune is only of a hosted site');
  if (keepDays !== undefined && (command !== 'prune' || !/^[1-9][0-9]{0,3}$/.test(keepDays)))
    throw new Error('--keep-days takes a number of days, on prune');
  const script = values['install-script'];
  if (
    (values.release !== undefined || script !== undefined) &&
    (command !== 'build' || profile !== 'app' || !values.release || !script)
  )
    throw new Error('--release and --install-script belong together on hosted build --profile app');
  if (command === 'build') {
    await build(
      kind,
      values.fixture,
      values.ref ?? 'HEAD',
      profile,
      values.release && script ? { 'release.json': values.release, 'install.sh': script } : undefined,
    );
    return;
  }
  if (values.fixture || values.ref) throw new Error('--fixture and --ref only belong to build');
  if (values['probe-url'] && !values['local-target'])
    throw new Error('--probe-url only belongs to a --local-target rehearsal');
  if (values['sandbox-probe-url'] && !values['probe-url'])
    throw new Error('--sandbox-probe-url only belongs to a --probe-url rehearsal');
  // prune without it says what it would remove.
  if (command !== 'status' && command !== 'prune' && !values.yes) throw new Error('--yes required');
  const target = { host: 'vibench-hosted', root: profile ? profiles[profile].root : '/opt/vibench-relay' };
  if (values.host !== target.host) throw new Error('wrong host for component');
  if (command === 'rollback' && !/^[a-f0-9]{40}$/.test(buildId ?? ''))
    throw new Error('rollback requires full git SHA');
  const root = values['local-target'] ? resolve(values['local-target']) : target.root;
  if (values['local-target'] && !root.startsWith(releases + '/'))
    throw new Error('local targets must be inside tmp/releases/');
  let archive: string | undefined;
  if (command === 'deploy') {
    const metadata: { archive: string; sha256?: string } = values.archive
      ? { archive: resolve(values.archive), sha256: values.sha256 }
      : JSON.parse(readFileSync(join(outputDir(profile), 'latest.json'), 'utf8'));
    archive = metadata.archive;
    if (kind === 'hosted' && !values['local-target']) {
      const info = statSync(archive);
      // scp preserves the mode of a new remote file. The remote service runs as vibench-web.
      if (!info.isFile()) throw new Error(`hosted archive is not a regular file: ${archive}`);
      if (!(info.mode & 0o004)) throw new Error(`hosted archive is not readable by other users: ${archive}`);
    }
    if ((!values.archive || values.sha256 !== undefined) && hash(archive) !== metadata.sha256)
      throw new Error('local archive changed since build');
  }
  const args = [
    command!,
    '--kind',
    kind,
    ...siteArgs(profile),
    '--root',
    root,
    ...(command === 'rollback' ? ['--build', buildId!] : []),
    ...(keepDays ? ['--keep-days', keepDays] : []),
    ...(command === 'prune' && values.yes ? ['--apply'] : []),
  ];
  if (values['local-target']) {
    console.log(
      run('uv', [
        'run',
        '--no-project',
        'python',
        join(repo, 'deploy/hosted/remote.py'),
        ...args,
        '--local-test',
        ...(archive ? ['--archive', archive] : []),
        ...(values['probe-url'] ? ['--probe-url', values['probe-url']] : []),
        ...(values['sandbox-probe-url'] ? ['--sandbox-probe-url', values['sandbox-probe-url']] : []),
      ]).trim(),
    );
    return;
  }
  if (archive) {
    const manifest = JSON.parse(run('tar', ['-xOf', archive, './build.json']));
    if (manifest.testOnly) throw new Error('test fixture cannot be uploaded to production');
    if (manifest.mode !== kind) throw new Error('wrong component archive');
    if (profile && (manifest.origin !== profiles[profile].site || manifest.sandboxOrigin !== profiles[profile].sandbox))
      throw new Error('archive does not match --profile');
  }
  if (values['check-only']) return;
  const upload = '/tmp/vibench-' + kind + '-' + randomUUID() + '.tar';
  try {
    if (archive) run('scp', [...sshOptions, archive, target.host + ':' + upload]);
    const remote = [
      ...(kind === 'hosted' ? ['runuser', '-u', 'vibench-web', '--'] : []),
      'python3',
      '-',
      ...args,
      ...(archive ? ['--archive', upload] : []),
    ]
      .map(quote)
      .join(' ');
    console.log(
      run(
        'ssh',
        [...sshOptions, target.host, remote],
        repo,
        readFileSync(join(repo, 'deploy/hosted/remote.py'), 'utf8'),
      ).trim(),
    );
  } finally {
    if (archive) run('ssh', [...sshOptions, target.host, 'rm -f -- ' + quote(upload)]);
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
