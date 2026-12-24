import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  symlinkSync,
  rmSync,
  realpathSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';

process.env.COPYFILE_DISABLE = '1';
const worker = resolve('deploy/hosted/remote.py');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
// The deploy repo's Vibench roles (vibench-web, vibench-relay, backup), i.e. what Ansible installs on vibench-hosted, read
// from its checkout on this Mac as they stand, uncommitted edits included: a session there tests a change before it
// applies it. The tests on them render its templates and run its tasks in temporary copies, never in the checkout.
// Without the checkout they are skipped; the release transaction's own tests run anyway.
const DEPLOY_DIR =
  process.env.VIBENCH_DEPLOY_DIR || join(homedir(), 'Code/deploy');
const roles = existsSync(DEPLOY_DIR) ? join(DEPLOY_DIR, 'ansible/roles') : null;
const NO_DEPLOY_REPO = `no deploy repo at ${DEPLOY_DIR}: set VIBENCH_DEPLOY_DIR to its checkout to test its roles`;
if (roles && !existsSync(join(roles, 'vibench-web')))
  throw new Error(`no ansible/roles/vibench-web in ${DEPLOY_DIR}: VIBENCH_DEPLOY_DIR must be the deploy repo's checkout`);
{
  const git = (...args: string[]) => spawnSync('git', ['-C', DEPLOY_DIR, ...args], { encoding: 'utf8' }).stdout?.trim();
  const read = ['vibench-web', 'vibench-relay', 'backup'].map((role) => `ansible/roles/${role}`);
  const commit = roles && (git('log', '-1', '--format=%h %s') || 'not a git checkout');
  const changed = roles && git('status', '--porcelain', '--', ...read) ? ', with uncommitted changes to them' : '';
  console.log(roles ? `roles from ${DEPLOY_DIR} (${commit})${changed}` : NO_DEPLOY_REPO);
}
/** A test on the deploy repo's roles: skipped without its checkout. */
const roleTest = (name: string, fn: (t: any) => void | Promise<void>) =>
  test(name, { skip: roles ? false : NO_DEPLOY_REPO }, fn);
/** A file of the deploy repo's roles, as `vibench-web/defaults/main.yml`. */
const roleFile = (path: string) => readFileSync(join(roles!, path), 'utf8');
const roleVariable = (name: string): string => {
  const value = roleFile('vibench-web/defaults/main.yml').match(new RegExp(`^${name}: (".*")$`, 'm'));
  assert.ok(value, `missing role variable ${name}`);
  return JSON.parse(value[1]!);
};
// The CSPs a release carries in build.json: the role's, which its vhosts must send exactly. Without the role, any
// values a header can carry: the tests that run then never compare them with what a site sends.
const CSP = roles ? roleVariable('vibench_web_csp') : "default-src 'none'";
const SANDBOX_CSP = roles
  ? roleVariable('vibench_web_sandbox_csp')
  : "default-src 'none'; frame-ancestors https://app.vibench.dev";
// What the kept pages need of a site (kb/plans/2026-12-24-continuous-release/phone-page.md). The role gets the same
// block; one that has it not yet is tested with it put in.
const PAGES_RULE = readFileSync('deploy/hosted/pages.caddy', 'utf8');
const NIGHTLY = 'https://nightly.vibench.dev';
const NIGHTLY_SANDBOX = 'https://artifact-nightly.vibench.dev';
const SANDBOX_ORIGIN = 'https://artifact.vibench.dev';
/**
 * A hosted release: its own build id in index.html and an asset; with a sandbox CSP (by default), the page
 * sandbox's two files and the two keys a build made with VIBENCH_SANDBOX_ORIGIN has; null: a build before it.
 */
function fixture(
  base: string,
  build: string,
  extra: Record<string, string> = {},
  csp: string | null = CSP,
  sandboxCsp: string | null = SANDBOX_CSP,
  nightly = false,
  apiVersion = 1,
) {
  const dir = join(base, build);
  mkdirSync(dir, { recursive: true });
  const files = {
    'index.html': build,
    'sw.js': '// worker',
    'manifest.webmanifest': '{}',
    [`assets/main-${build}.js`]: build,
    ...(sandboxCsp === null ? {} : { 'sandbox/frame.html': `shell ${build}`, 'sandbox/frame.js': `// shell ${build}` }),
    ...extra,
  };
  for (const [file, value] of Object.entries(files)) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), value);
  }
  writeFileSync(
    join(dir, 'build.json'),
    JSON.stringify({
      build,
      mode: 'hosted',
      apiVersion,
      tunnelVersion: 1,
      origin: nightly ? NIGHTLY : 'https://app.vibench.dev',
      relayUrl: 'wss://relay.vibench.dev/ws',
      ...(csp === null ? {} : { csp }),
      ...(sandboxCsp === null ? {} : { sandboxOrigin: nightly ? NIGHTLY_SANDBOX : SANDBOX_ORIGIN, sandboxCsp }),
      files: Object.fromEntries(Object.entries(files).map(([p, v]) => [p, sha(v)])),
    }),
  );
  const archive = join(base, `${build}.tar`);
  assert.equal(spawnSync('tar', ['-cf', archive, '-C', dir, '.']).status, 0);
  return { dir, archive };
}
/** The build.json of a fixture rewritten by `change`, and its archive made again. */
function rewrite({ dir, archive }: { dir: string; archive: string }, change: (manifest: any) => void) {
  const manifest = JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8'));
  change(manifest);
  writeFileSync(join(dir, 'build.json'), JSON.stringify(manifest));
  assert.equal(spawnSync('tar', ['-cf', archive, '-C', dir, '.']).status, 0);
  return archive;
}
/** The local Caddy's two sites (caddy() below), for the probe of a rehearsal. */
type Sites = { url: string; sandboxUrl: string };
function run(root: string, command: string, arg?: string, fault?: string, probe?: Sites | string, nightly = false) {
  const urls = typeof probe === 'string' ? { url: probe } : probe;
  const result = spawnSync(
    'uv',
    [
      'run',
      '--no-project',
      'python',
      worker,
      command,
      '--kind',
      'hosted',
      '--profile', nightly ? 'nightly' : 'app',
      '--site', nightly ? NIGHTLY : 'https://app.vibench.dev',
      '--sandbox-site', nightly ? NIGHTLY_SANDBOX : SANDBOX_ORIGIN,
      '--root',
      root,
      '--local-test',
      ...(command === 'deploy' ? ['--archive', arg!] : command === 'rollback' ? ['--build', arg!] : []),
      ...(fault ? ['--fault', fault] : []),
      ...(urls?.url ? ['--probe-url', urls.url] : []),
      ...(urls && 'sandboxUrl' in urls ? ['--sandbox-probe-url', urls.sandboxUrl] : []),
    ],
    { encoding: 'utf8' },
  );
  if (result.status) process.stderr.write(result.stderr);
  return result;
}

function setup(t: any) {
  const base = mkdtempSync(join(tmpdir(), 'hpr-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { base, root: join(base, 'target') };
}
const first = 'a'.repeat(40),
  second = 'b'.repeat(40);
test('atomic deploy, status, old assets and rollback', (t) => {
  const { base, root } = setup(t);
  for (const id of [first, second]) assert.equal(run(root, 'deploy', fixture(base, id).archive).status, 0);
  assert.equal(JSON.parse(run(root, 'status').stdout).current, second);
  assert.equal(readFileSync(join(root, 'assets', `main-${first}.js`), 'utf8'), first);
  assert.equal(run(root, 'rollback', first).status, 0);
  assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
});
for (const fault of ['upload', 'checksum', 'permission', 'rename', 'health'])
  test(`${fault} failure preserves old current`, (t) => {
    const { base, root } = setup(t);
    assert.equal(run(root, 'deploy', fixture(base, first).archive).status, 0);
    assert.notEqual(run(root, 'deploy', fixture(base, second).archive, fault).status, 0);
    assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
  });
test('first health failure restores unpublished state', (t) => {
  const { base, root } = setup(t);
  assert.notEqual(run(root, 'deploy', fixture(base, first).archive, 'health').status, 0);
  assert.equal(existsSync(join(root, 'current')), false);
});
for (const target of ['../escape', '/tmp/escape', 'missing', 'c'.repeat(40)])
  test(`reject rollback ${target}`, (t) => {
    const { base, root } = setup(t);
    assert.equal(run(root, 'deploy', fixture(base, first).archive).status, 0);
    assert.notEqual(run(root, 'rollback', target).status, 0);
    assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
  });
test('reject symlink archive', (t) => {
  const { base, root } = setup(t);
  const { dir, archive } = fixture(base, first);
  symlinkSync('/etc/passwd', join(dir, 'leak'));
  spawnSync('tar', ['-cf', archive, '-C', dir, '.']);
  assert.notEqual(run(root, 'deploy', archive).status, 0);
  assert.equal(existsSync(join(root, 'current')), false);
});
test('reject mismatched file checksum', (t) => {
  const { base, root } = setup(t);
  const { dir, archive } = fixture(base, first);
  writeFileSync(join(dir, 'index.html'), 'changed');
  spawnSync('tar', ['-cf', archive, '-C', dir, '.']);
  assert.notEqual(run(root, 'deploy', archive).status, 0);
});
test('same shared asset name cannot change contents', (t) => {
  const { base, root } = setup(t);
  assert.equal(run(root, 'deploy', fixture(base, first, { 'assets/shared-deadbeef.js': 'one' }).archive).status, 0);
  assert.notEqual(run(root, 'deploy', fixture(base, second, { 'assets/shared-deadbeef.js': 'two' }).archive).status, 0);
  assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
});
test('published build is immutable', (t) => {
  const { base, root } = setup(t);
  const f = fixture(base, first);
  assert.equal(run(root, 'deploy', f.archive).status, 0);
  assert.notEqual(run(root, 'deploy', f.archive).status, 0);
});

test('concurrent publisher cannot enter the transaction', async (t) => {
  const { base, root } = setup(t);
  mkdirSync(root);
  const { spawn } = await import('node:child_process');
  const lock = spawn('uv', ['run', '--no-project', 'python', 'deploy/test/publish-lock.py', root], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => lock.kill());
  await new Promise<void>((resolve) => lock.stdout.once('data', () => resolve()));
  assert.notEqual(run(root, 'deploy', fixture(base, first).archive).status, 0);
  assert.equal(existsSync(join(root, 'current')), false);
  lock.stdin.end();
});

test('CLI rejects the former Singapore hosted target before connecting', (t) => {
  const { base } = setup(t);
  const bin = join(base, 'bin');
  mkdirSync(bin);
  for (const tool of ['scp', 'ssh'])
    writeFileSync(join(bin, tool), '#!/bin/sh\necho unexpected-network >&2\nexit 90\n', { mode: 0o755 });
  const result = spawnSync(
    process.execPath,
    ['deploy/hosted/cli.ts', 'hosted', 'deploy', '--profile', 'app', '--host', 'legacy-web', '--yes'],
    { encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH } },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /wrong host/);
  assert.doesNotMatch(result.stderr, /unexpected-network/);
});

/**
 * The app's CSP and vhost as the role had them before the page sandbox (deploy repo 3dac19a), i.e. after rolling
 * the role back: no frame-src for it, no sandbox site (the last site of the file). Made from the role's in memory.
 */
const CSP_BEFORE_SANDBOX = CSP.replace('frame-src blob: https://artifact.vibench.dev;', 'frame-src blob:;');
const beforeSandbox = (template: string) =>
  template.replace(' /sandbox /sandbox/*', '').split('\nartifact.vibench.dev {')[0]! + '\n';

// The role's vhosts (the app and its page sandbox) served by a real Caddy, rooted at a local release target.
// `before`: the vhost and CSP as before the page sandbox, as a role rolled back to before 3dac19a installs them.
// `change`: the rendered config as a drifted role would have it.
async function caddy(
  t: any,
  base: string,
  root: string,
  { nightly = false, before = false, change = (config: string) => config } = {},
): Promise<Sites> {
  const [port, sandboxPort] = [await freePort(), await freePort()];
  const sites = roleFile('vibench-web/templates/site.caddy.j2');
  const split = sites.indexOf('\nnightly.vibench.dev {');
  if (nightly) assert.ok(split >= 0, 'missing nightly vhosts');
  const template = nightly ? sites.slice(split) : split < 0 ? sites : sites.slice(0, split);
  const suffix = nightly ? '-nightly' : '';
  const config = withPages(before ? beforeSandbox(template) : template, suffix)
    .replace('{{ ansible_managed }}', 'test')
    .replace('{{ vibench_web_csp }}', before ? CSP_BEFORE_SANDBOX : CSP)
    .replace('{{ vibench_web_sandbox_csp }}', SANDBOX_CSP)
    .replace('{{ vibench_web_nightly_csp }}', () => roleVariable('vibench_web_nightly_csp'))
    .replace('{{ vibench_web_nightly_sandbox_csp }}', () => roleVariable('vibench_web_nightly_sandbox_csp'))
    .replace(nightly ? 'nightly.vibench.dev {' : 'app.vibench.dev {', `http://127.0.0.1:${port} {`)
    .replace(nightly ? 'artifact-nightly.vibench.dev {' : 'artifact.vibench.dev {', `http://127.0.0.1:${sandboxPort} {`)
    .replaceAll('/srv/vibench-web' + suffix, root)
    .replace('/var/log/caddy/vibench-web' + suffix + '.log', join(base, 'access.log'))
    .replace('/var/log/caddy/vibench-artifact' + suffix + '.log', join(base, 'artifact-access.log'));
  assert.ok(!config.includes('{{'), 'every role variable of the vhost is filled in');
  const url = `http://127.0.0.1:${port}`;
  await startCaddy(t, base, change(config), url);
  return { url, sandboxUrl: `http://127.0.0.1:${sandboxPort}` };
}

/** The app's site with the rule for the kept pages, before its fallback to index.html. */
function withPages(site: string, suffix = '') {
  if (site.includes('handle /pages/*')) return site;
  const fallback = `    handle {\n        root * /srv/vibench-web${suffix}/current\n`;
  assert.ok(site.includes(fallback), 'the vhost falls back to index.html in a block of its own');
  return site.replace(fallback, PAGES_RULE.replaceAll('/srv/vibench-web', '/srv/vibench-web' + suffix) + fallback);
}

/** The app's site alone in a real Caddy, without the deploy repo: the rules a release is probed for. */
async function plainSite(t: any, base: string, root: string, change = withPages): Promise<string> {
  const port = await freePort();
  const site = `http://127.0.0.1:${port} {
    header {
        Content-Security-Policy "${CSP}"
        X-Content-Type-Options nosniff
        Cache-Control no-cache
    }
    @private path /api /api/* /dispatcher /dispatcher/* /agent /agent/* /cli /cli/* /__download /__download/* /sandbox /sandbox/*
    handle @private {
        respond 404
    }
    handle /assets/* {
        root * /srv/vibench-web
        @asset file
        header @asset Cache-Control "public, max-age=31536000, immutable"
        file_server
    }
    handle {
        root * /srv/vibench-web/current
        @manifest {
            path *.webmanifest
            file
        }
        header @manifest Content-Type application/manifest+json
        try_files {path} /index.html
        file_server
    }
}
`;
  const url = `http://127.0.0.1:${port}`;
  await startCaddy(t, base, change(site).replaceAll('/srv/vibench-web', root), url);
  return url;
}

async function startCaddy(t: any, base: string, sites: string, url: string) {
  const configFile = join(base, 'Caddyfile');
  writeFileSync(configFile, '{\n admin off\n auto_https off\n}\n' + sites);
  const { spawn } = await import('node:child_process');
  const server = spawn('mise', ['exec', '--', 'caddy', 'run', '--config', configFile], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errors = '';
  server.stderr.on('data', (data) => (errors += data));
  t.after(() => server.kill('SIGTERM'));
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) assert.fail(errors);
    if (
      await fetch(url + '/build.json').then(
        () => true,
        () => false,
      )
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

roleTest(
  'real Caddy sends the build CSP and cache headers, serves deep links and old assets, never falls back for private paths',
  async (t) => {
    const { base, root } = setup(t);
    mkdirSync(join(root, 'assets'), { recursive: true });
    const sites = await caddy(t, base, root);
    const { url } = sites;
    // The deploy probe itself checks status, bytes, CSP, cache and content types of every public file.
    assert.equal(run(root, 'deploy', fixture(base, first).archive, undefined, sites).status, 0);
    const extras = { 'release.json': '{"version":"1.0.0"}', 'install.sh': '#!/bin/sh\nexit 0\n' };
    const candidate = fixture(base, second);
    for (const [name, body] of Object.entries(extras)) writeFileSync(join(base, name), body);
    const built = spawnSync(
      process.execPath,
      [
        'deploy/hosted/cli.ts',
        'hosted',
        'build',
        '--profile',
        'app',
        '--fixture',
        candidate.dir,
        '--release',
        join(base, 'release.json'),
        '--install-script',
        join(base, 'install.sh'),
      ],
      { encoding: 'utf8' },
    );
    assert.equal(built.status, 0, built.stderr);
    assert.equal(run(root, 'deploy', JSON.parse(built.stdout).archive, undefined, sites).status, 0);
    for (const [name, body] of Object.entries(extras)) {
      const response = await fetch(url + '/' + name);
      assert.equal(await response.text(), body);
      assert.match(
        response.headers.get('content-type')!,
        name.endsWith('json') ? /^application\/json/ : /^(text\/plain|application\/x-(shellscript|sh)\b)/,
      );
    }
    for (const path of [
      '/__download/file',
      '/__download/',
      '/__download',
      '/api/auth/methods',
      '/dispatcher/x',
      '/agent/x',
      '/cli/download',
      '/assets/missing.js',
      '/sandbox',
      '/sandbox/',
      '/sandbox/frame.html',
      '/sandbox/frame.js',
      '/pages/9-9.json',
      `/pages/${'9'.repeat(40)}/index.html`,
    ]) {
      const response = await fetch(url + path);
      assert.equal(response.status, 404, path);
      assert.equal(response.headers.get('content-security-policy'), CSP, path);
      assert.equal(response.headers.get('cache-control'), 'no-cache', path);
    }
    for (const path of ['/', '/issues/deep', '/probe']) {
      const response = await fetch(url + path);
      assert.equal(await response.text(), second, path);
      assert.equal(response.headers.get('content-security-policy'), CSP, path);
      assert.equal(response.headers.get('cache-control'), 'no-cache', path);
    }
    const old = await fetch(url + `/assets/main-${first}.js`);
    assert.equal(await old.text(), first);
    assert.equal(old.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(old.headers.get('content-security-policy'), CSP);
    const worker = await fetch(url + '/sw.js');
    assert.equal(worker.headers.get('cache-control'), 'no-cache');
    assert.equal(worker.headers.get('content-security-policy'), CSP);
    assert.match(worker.headers.get('content-type')!, /^text\/javascript/);
    assert.equal((await fetch(url + '/manifest.webmanifest')).headers.get('content-type'), 'application/manifest+json');
    assert.equal(run(root, 'rollback', first, undefined, sites).status, 0);
    assert.equal(await (await fetch(url + '/issues/deep')).text(), first);
  },
);

roleTest("real Caddy's sandbox site serves only the current release's shell, with the sandbox CSP", async (t) => {
  const { base, root } = setup(t);
  mkdirSync(join(root, 'assets'), { recursive: true });
  const sites = await caddy(t, base, root);
  const { sandboxUrl } = sites;
  // Probed too: the shell's status, bytes, CSP, cache and type; the app's files are not there.
  assert.equal(run(root, 'deploy', fixture(base, first).archive, undefined, sites).status, 0);
  assert.equal(run(root, 'deploy', fixture(base, second).archive, undefined, sites).status, 0);
  for (const [path, type, body] of [
    ['/frame.html', 'text/html', `shell ${second}`],
    ['/frame.js', 'text/javascript', `// shell ${second}`],
  ] as const) {
    const response = await fetch(sandboxUrl + path);
    assert.equal(response.status, 200, path);
    assert.equal(await response.text(), body, path);
    assert.equal(response.headers.get('content-security-policy'), SANDBOX_CSP, path);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(response.headers.get('cache-control'), 'no-cache', path);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer', path);
    assert.equal(response.headers.get('x-frame-options'), null, path);
    assert.match(response.headers.get('content-type')!, new RegExp(`^${type}`), path);
  }
  for (const path of ['/', '/index.html', '/build.json', '/sw.js', '/probe', '/sandbox/frame.html', `/assets/main-${second}.js`]) {
    const response = await fetch(sandboxUrl + path);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get('content-security-policy'), SANDBOX_CSP, path);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer', path);
  }
  // It follows current: a rollback brings back that release's shell.
  assert.equal(run(root, 'rollback', first, undefined, sites).status, 0);
  assert.equal(await (await fetch(sandboxUrl + '/frame.html')).text(), `shell ${first}`);
});

roleTest('a build before the page sandbox deploys and rolls back under the new vhosts; its sandbox site is empty', async (t) => {
  const { base, root } = setup(t);
  mkdirSync(join(root, 'assets'), { recursive: true });
  const sites = await caddy(t, base, root);
  assert.equal(run(root, 'deploy', fixture(base, first, {}, CSP, null).archive, undefined, sites).status, 0);
  assert.equal(run(root, 'deploy', fixture(base, second).archive, undefined, sites).status, 0);
  // Not asked for the sandbox site at all: a role without it (rolled back) does not even name it in /etc/hosts.
  assert.equal(run(root, 'rollback', first, undefined, sites.url).status, 0);
  assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
  assert.equal((await fetch(sites.sandboxUrl + '/frame.html')).status, 404);
  assert.equal((await fetch(sites.url + '/sandbox/frame.html')).status, 404);
});

roleTest('under a role rolled back to before the page sandbox, builds before it deploy and roll back; a build with it is switched back', async (t) => {
  const { base, root } = setup(t);
  mkdirSync(join(root, 'assets'), { recursive: true });
  assert.notEqual(CSP_BEFORE_SANDBOX, CSP);
  const { url } = await caddy(t, base, root, { before: true });
  assert.equal(run(root, 'deploy', fixture(base, first, {}, CSP_BEFORE_SANDBOX, null).archive, undefined, url).status, 0);
  assert.equal(await (await fetch(url + '/sandbox/frame.html')).text(), first, 'the vhost before the sandbox falls back to index.html');
  assert.equal(run(root, 'deploy', fixture(base, second, {}, CSP_BEFORE_SANDBOX, null).archive, undefined, url).status, 0);
  assert.equal(run(root, 'rollback', first, undefined, url).status, 0);
  // The new build's CSP frames artifact.vibench.dev, which the old vibench_web_csp does not: the role goes first.
  const third = 'c'.repeat(40);
  const result = run(root, 'deploy', fixture(base, third).archive, undefined, { url, sandboxUrl: 'http://127.0.0.1:9' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Content-Security-Policy differs from build\.json csp/);
  assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
});

roleTest('rolling the release back to before the page sandbox is switched back until the role is rolled back first', async (t) => {
  const { base, root } = setup(t);
  mkdirSync(join(root, 'assets'), { recursive: true });
  const [now, before] = ['now', 'before'].map((name) => join(base, name));
  for (const dir of [now, before]) mkdirSync(dir);
  // Two Caddies on the same release target: the role as it is, and the role rolled back.
  const sites = await caddy(t, now, root);
  const old = await caddy(t, before, root, { before: true });
  assert.equal(run(root, 'deploy', fixture(base, first, {}, CSP_BEFORE_SANDBOX, null).archive, undefined, old.url).status, 0);
  assert.equal(run(root, 'deploy', fixture(base, second).archive, undefined, sites).status, 0);
  // The role still frames artifact.vibench.dev, the old build's csp does not: the probe switches back.
  const result = run(root, 'rollback', first, undefined, sites.url);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Content-Security-Policy differs from build\.json csp/);
  assert.equal(JSON.parse(run(root, 'status').stdout).current, second);
  assert.equal(await (await fetch(sites.sandboxUrl + '/frame.html')).text(), `shell ${second}`);
  // With the role rolled back first, the release follows.
  assert.equal(run(root, 'rollback', first, undefined, old.url).status, 0);
  assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
});

roleTest('a build that requires another CSP than the site sends is switched back', async (t) => {
  const { base, root } = setup(t);
  mkdirSync(join(root, 'assets'), { recursive: true });
  const sites = await caddy(t, base, root);
  const { url } = sites;
  assert.equal(run(root, 'deploy', fixture(base, first).archive, undefined, sites).status, 0);
  const result = run(
    root,
    'deploy',
    fixture(base, second, {}, CSP + "; script-src-attr 'none'").archive,
    undefined,
    sites,
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Content-Security-Policy/);
  assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
  assert.equal(await (await fetch(url + '/issues/deep')).text(), first);
});

roleTest('a build that requires another sandbox CSP than the sandbox site sends is switched back', async (t) => {
  const { base, root } = setup(t);
  mkdirSync(join(root, 'assets'), { recursive: true });
  const sites = await caddy(t, base, root);
  assert.equal(run(root, 'deploy', fixture(base, first).archive, undefined, sites).status, 0);
  const wider = SANDBOX_CSP.replace("connect-src 'none'", 'connect-src https:');
  const result = run(root, 'deploy', fixture(base, second, {}, CSP, wider).archive, undefined, sites);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /differs from build\.json sandboxCsp/);
  assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
  assert.equal(await (await fetch(sites.sandboxUrl + '/frame.html')).text(), `shell ${first}`);
});

// The sandbox site's Referrer-Policy as a drifted role could send it (security review SEC-C02): the probe asks
// for exactly one no-referrer, on the shell and on the 404s. `sends`: what the shell and a 404 then carry.
const REFERRER = '        Referrer-Policy no-referrer\n';
const ON_THE_SHELL = 'handle @shell {\n';
const referrerDrifts: [string, (config: string) => string, string, [string | null, string | null]][] = [
  ['missing', (config) => config.replace(REFERRER, ''), '/', [null, null]],
  ['unsafe-url', (config) => config.replace(REFERRER, REFERRER.replace('no-referrer', 'unsafe-url')), '/', ['unsafe-url', 'unsafe-url']],
  [
    'no-referrer beside a wider one',
    // Both added: Caddy adds before it sets, so a set one would replace the wider one.
    (config) =>
      config.replace(REFERRER, '        +Referrer-Policy no-referrer\n        +Referrer-Policy unsafe-url\n'),
    '/',
    ['no-referrer, unsafe-url', 'no-referrer, unsafe-url'],
  ],
  [
    'only on the shell',
    (config) => config.replace(REFERRER, '').replace(ON_THE_SHELL, ON_THE_SHELL + '        header Referrer-Policy no-referrer\n'),
    '/',
    ['no-referrer', null],
  ],
  [
    'wider on the shell',
    (config) => config.replace(ON_THE_SHELL, ON_THE_SHELL + '        header Referrer-Policy unsafe-url\n'),
    '/frame.html',
    ['unsafe-url', 'no-referrer'],
  ],
];
for (const [drift, change, at, sends] of referrerDrifts) {
  roleTest(`a sandbox site whose Referrer-Policy is ${drift} is switched back`, async (t) => {
    const { base, root } = setup(t);
    mkdirSync(join(root, 'assets'), { recursive: true });
    const sites = await caddy(t, base, root, { change });
    assert.equal(run(root, 'deploy', fixture(base, first).archive).status, 0);
    const seen = await Promise.all(
      ['/frame.html', '/index.html'].map(async (path) => (await fetch(sites.sandboxUrl + path)).headers.get('referrer-policy')),
    );
    assert.deepEqual(seen, sends, 'the drifted site sends this');
    const result = run(root, 'deploy', fixture(base, second).archive, undefined, sites);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(`Referrer-Policy must be no-referrer, once: ${at.replace('.', '\\.')}(?![\\w./])`));
    assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
    assert.equal(await (await fetch(sites.sandboxUrl + '/frame.html')).text(), `shell ${first}`);
  });
}

roleTest('a rehearsal of a build with the page sandbox never probes the public sandbox site', async (t) => {
  const { base, root } = setup(t);
  mkdirSync(join(root, 'assets'), { recursive: true });
  const sites = await caddy(t, base, root);
  const result = run(root, 'deploy', fixture(base, first).archive, undefined, sites.url);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--sandbox-probe-url/);
  assert.equal(existsSync(join(root, 'current')), false);
});

test('a hosted release with half a page sandbox, or one for another origin, is rejected', (t) => {
  const { base, root } = setup(t);
  const cases: Record<string, (manifest: any) => void> = {
    'no sandboxCsp': (manifest) => delete manifest.sandboxCsp,
    'no sandboxOrigin': (manifest) => delete manifest.sandboxOrigin,
    'another origin': (manifest) => (manifest.sandboxOrigin = 'https://sandbox.vibench.dev'),
    'a CSP that cannot be a header': (manifest) => (manifest.sandboxCsp = 'default-src "none"'),
  };
  for (const [name, change] of Object.entries(cases)) {
    const archive = rewrite(fixture(join(base, name.replaceAll(' ', '-')), first), change);
    assert.notEqual(run(root, 'deploy', archive).status, 0, name);
  }
  // Keys of the sandbox without its files.
  const keysOnly = rewrite(fixture(join(base, 'keys-only'), first, {}, CSP, null), (manifest) =>
    Object.assign(manifest, { sandboxOrigin: SANDBOX_ORIGIN, sandboxCsp: SANDBOX_CSP }),
  );
  assert.notEqual(run(root, 'deploy', keysOnly).status, 0);
  // Another file in sandbox/: the site would serve only the two it knows.
  assert.notEqual(run(root, 'deploy', fixture(join(base, 'extra'), first, { 'sandbox/other.html': 'x' }).archive).status, 0);
  assert.equal(existsSync(join(root, 'current')), false);
});

roleTest("the role's CSP values are the ones apps/web builds for app.vibench.dev and artifact.vibench.dev", async () => {
  const web = await import('../../apps/web/build/web-build.ts');
  assert.equal(CSP, web.hostedCsp(web.HOSTED_RELAY_URL, SANDBOX_ORIGIN));
  assert.equal(SANDBOX_CSP, web.sandboxCsp(web.HOSTED_ORIGIN));
  const hosts = roleFile('vibench-web/tasks/main.yml');
  assert.match(hosts, /block: '127\.0\.0\.1 app\.vibench\.dev artifact\.vibench\.dev\b/);
});

// The role's own tasks, from reading the main Caddyfile to writing the complete config for validation, run by
// the local Ansible against a temporary /etc/caddy; owner/group are dropped because the test is not root.
function renderValidation(t: any, role: 'vibench-web' | 'vibench-relay', sites: string[], state = 'present') {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hpr-validate-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const etc = join(base, 'etc/caddy');
  const local = (text: string) =>
    text.replaceAll('/etc/caddy', etc).replaceAll('/var/log/', join(base, 'var/log') + '/');
  mkdirSync(join(etc, 'sites'), { recursive: true });
  mkdirSync(join(base, 'var/log/caddy'), { recursive: true });
  mkdirSync(join(base, 'templates'));
  writeFileSync(join(etc, 'Caddyfile'), local('{\n\tadmin off\n}\nimport /etc/caddy/sites/*.caddy\n'));
  sites.forEach((site, i) =>
    writeFileSync(join(etc, 'sites', site + '.caddy'), `http://127.0.0.1:${2000 + i} {\n\trespond "${site}"\n}\n`),
  );
  for (const name of ['site.caddy.j2', 'validate.caddy.j2'])
    if (existsSync(join(roles!, role, 'templates', name)))
      writeFileSync(join(base, 'templates', name), local(roleFile(`${role}/templates/${name}`)) + '\n');
  writeFileSync(join(base, 'defaults.yml'), roleFile(`${role}/defaults/main.yml`) + '\n');
  const tasks = roleFile(`${role}/tasks/main.yml`);
  const slice = tasks.slice(
    tasks.indexOf('- name: Read current Caddy main config'),
    tasks.indexOf('- name: Validate candidate'),
  );
  const body = local(slice)
    .split('\n')
    .filter((line) => !/^\s+(owner|group): /.test(line) && !line.startsWith('#'))
    .map((line) => '    ' + line)
    .join('\n');
  writeFileSync(
    join(base, 'play.yml'),
    `- hosts: localhost\n  connection: local\n  gather_facts: false\n  vars_files: [defaults.yml]\n  tasks:\n${body}\n`,
  );
  const stateVar = role === 'vibench-web' ? 'vibench_web_state' : 'vibench_relay_state';
  const play = spawnSync('ansible-playbook', ['-i', 'localhost,', 'play.yml', '-e', `${stateVar}=${state}`], {
    cwd: base,
    encoding: 'utf8',
    env: { ...process.env, ANSIBLE_NOCOLOR: '1', ANSIBLE_LOCALHOST_WARNING: 'false' },
  });
  assert.equal(play.status, 0, play.stdout + play.stderr);
  const config = join(etc, role + '.validate');
  const validate = () =>
    spawnSync('mise', ['exec', '--', 'caddy', 'validate', '--config', config, '--adapter', 'caddyfile'], {
      encoding: 'utf8',
    });
  const imports = readFileSync(config, 'utf8')
    .split('\n')
    .filter((line) => line.includes('import'));
  return { etc, candidate: join(etc, role + '.candidate'), imports, validate };
}

roleTest('Ansible renders the validation config with one import per line, and Caddy checks the candidate', (t) => {
  const web = renderValidation(t, 'vibench-web', ['decky-mirror', 'vocalflow-api', 'vibench-web']);
  // The installed copy of this site is replaced by the candidate, never imported twice.
  assert.deepEqual(web.imports, [
    `import ${web.etc}/sites/decky-mirror.caddy`,
    `import ${web.etc}/sites/vocalflow-api.caddy`,
    `import ${web.candidate}`,
  ]);
  const valid = web.validate();
  assert.equal(valid.status, 0, valid.stderr);
  writeFileSync(web.candidate, 'app.vibench.dev {\n\tnot_a_directive\n}\n');
  const broken = web.validate();
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /vibench-web\.candidate:2: unrecognized directive: not_a_directive/);

  const relay = renderValidation(t, 'vibench-relay', []);
  assert.deepEqual(relay.imports, [`import ${relay.candidate}`]);
  const relayValid = relay.validate();
  assert.equal(relayValid.status, 0, relayValid.stderr);
});

roleTest('Ansible validation config for removal leaves the site out', (t) => {
  const web = renderValidation(t, 'vibench-web', ['decky-mirror', 'vibench-web'], 'absent');
  assert.deepEqual(web.imports, [`import ${web.etc}/sites/decky-mirror.caddy`]);
  const result = web.validate();
  assert.equal(result.status, 0, result.stderr);
});

test('hosted release without the CSP it requires is rejected', (t) => {
  const { base, root } = setup(t);
  assert.notEqual(run(root, 'deploy', fixture(base, first, {}, null).archive).status, 0);
  assert.equal(existsSync(join(root, 'current')), false);
});

test('CLI builds only a named commit and rehearses only inside tmp/releases', () => {
  for (const flags of [['app'], ['nightly', '--release', 'release.json']]) {
    const result = spawnSync(
      process.execPath,
      ['deploy/hosted/cli.ts', 'hosted', 'build', '--profile', ...flags, '--fixture', 'missing'],
      { encoding: 'utf8' },
    );
    assert.match(result.stderr, /--release and --install-script/);
  }
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, ['deploy/hosted/cli.ts', '--profile', 'app', ...args], { encoding: 'utf8' });
  const build = cli('hosted', 'build', '--ref', 'no-such-ref-for-test');
  assert.notEqual(build.status, 0);
  assert.match(build.stderr, /not a commit/);
  const status = cli('hosted', 'status', '--host', 'vibench-hosted', '--local-target', tmpdir());
  assert.notEqual(status.status, 0);
  assert.match(status.stderr, /tmp\/releases/);
  const probe = cli('hosted', 'status', '--host', 'vibench-hosted', '--probe-url', 'http://127.0.0.1:9');
  assert.notEqual(probe.status, 0);
  assert.match(probe.stderr, /--probe-url/);
  const sandbox = cli('hosted', 'status', '--host', 'vibench-hosted', '--sandbox-probe-url', 'http://127.0.0.1:9');
  assert.notEqual(sandbox.status, 0);
  assert.match(sandbox.stderr, /--sandbox-probe-url/);
  for (const [flags, why] of [
    [['prune', '--host', 'vibench-hosted', '--keep-days', '0'], /--keep-days takes a number of days/],
    [['status', '--host', 'vibench-hosted', '--keep-days', '9'], /--keep-days takes a number of days, on prune/],
    [['prune', '--host', 'elsewhere'], /wrong host/],
  ] as const) {
    const refused = cli('hosted', ...flags);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, why);
  }
});

test('relay production hooks back up SQLite and restore only relay on failed probe', () => {
  const result = spawnSync('uv', ['run', '--no-project', 'python', 'deploy/test/relay-publish.py'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
});

test('test-only archives are rejected before any upload', (t) => {
  const { base } = setup(t);
  const f = fixture(base, first);
  const manifest = JSON.parse(readFileSync(join(f.dir, 'build.json'), 'utf8'));
  manifest.testOnly = true;
  writeFileSync(join(f.dir, 'build.json'), JSON.stringify(manifest));
  spawnSync('tar', ['-cf', f.archive, '-C', f.dir, '.']);
  const bin = join(base, 'bin');
  mkdirSync(bin);
  for (const tool of ['scp', 'ssh'])
    writeFileSync(join(bin, tool), '#!/bin/sh\necho unexpected-network >&2\nexit 90\n', { mode: 0o755 });
  const result = spawnSync(
    process.execPath,
    ['deploy/hosted/cli.ts', 'hosted', 'deploy', '--profile', 'app', '--host', 'vibench-hosted', '--yes', '--archive', f.archive],
    { encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH } },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /test fixture/);
  assert.doesNotMatch(result.stderr, /unexpected-network/);
});

// A port below the ephemeral range (49152–65535 on macOS) that no socket uses on any address. Caddy binds the sites'
// ports on all addresses, some hundred milliseconds after this check: an ephemeral port free then was often taken by
// an outgoing connection in between on this busy Mac (`address already in use` in 4 runs of 8 on 2026-11-10).
async function freePort(): Promise<number> {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 25000);
    const socket = createServer();
    const free = await new Promise<boolean>((resolve) => {
      socket.once('error', () => resolve(false));
      socket.listen(port, () => resolve(true));
    });
    if (!free) continue;
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    return port;
  }
}
function status(url: string, headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    const req = request(url, { headers }, (response) => {
      response.resume();
      resolve(response.statusCode!);
    });
    req.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve(response.statusCode!);
    });
    req.on('error', reject);
    req.end();
  });
}

// Security review #8, decision 18: the relay vhost in a real Caddy whose upstream is down, as while the relay restarts
// or after it crashed. Caddy's own log goes to journald `caddy`, which Vector ships to VictoriaLogs for good.
roleTest("relay vhost: an upstream failure leaves no client address, URI or headers in Caddy's own log", async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hpr-relay-caddy-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const [port, dead] = [await freePort(), await freePort()];
  const config = roleFile('vibench-relay/templates/site.caddy.j2')
    .replace('{{ ansible_managed }}', 'test')
    .replace('relay.vibench.dev {', `http://127.0.0.1:${port} {`)
    .replace('127.0.0.1:3470', `127.0.0.1:${dead}`)
    .replace('/var/log/vibench-relay/access.log', join(base, 'access.log'));
  writeFileSync(join(base, 'Caddyfile'), '{\n admin off\n auto_https off\n}\n' + config);
  const { spawn } = await import('node:child_process');
  // Caddy's autosave and storage go to the temporary directory, not this user's.
  const xdg = [`XDG_CONFIG_HOME=${base}`, `XDG_DATA_HOME=${base}`];
  const server = spawn('mise', ['exec', '--', 'env', ...xdg, 'caddy', 'run', '--config', join(base, 'Caddyfile')], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let log = '';
  server.stderr.on('data', (data) => (log += data));
  const exited = new Promise((resolve) => server.once('exit', resolve));
  t.after(() => server.kill('SIGTERM'));
  const url = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) assert.fail(log);
    if (
      await status(url + '/other', {}).then(
        (code) => code === 404,
        () => false,
      )
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const upgrade = {
    Connection: 'Upgrade',
    Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    'Sec-WebSocket-Protocol': 'vibench-relay-v1',
    Origin: 'https://app.vibench.dev',
    'User-Agent': 'probe-ua',
  };
  assert.equal(await status(url + '/ws?probe=QUERY-SECRET', upgrade), 502);
  assert.equal(await status(url + '/healthz?probe=QUERY-SECRET', { 'User-Agent': 'probe-ua' }), 502);
  await new Promise((resolve) => setTimeout(resolve, 300));
  server.kill('SIGTERM');
  await exited;
  for (const secret of ['QUERY-SECRET', 'probe-ua', '"remote_ip"', '"level":"error"'])
    assert.ok(!log.includes(secret), log);
  // The local access log (not shipped) still records the failures, without URI and headers.
  const entries = readFileSync(join(base, 'access.log'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(entries.filter((entry) => entry.status === 502).length, 2);
  for (const entry of entries) assert.deepEqual([entry.request.uri, entry.request.headers], [undefined, undefined]);
});

// Security review #9: the six-hourly backup runs as root, and /var/lib/vibench-relay belongs to the relay user, who
// could plant links there. The rendered script runs with stand-ins for runuser (logs its arguments, runs the rest as
// this test's user) and rclone (copies into a local directory).
function relayBackup(t: any, prepare: (state: string) => void) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hpr-backup-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const [state, work, oss, bin] = ['state', 'vibench-relay', 'oss', 'bin'].map((name) => join(base, name));
  for (const dir of [state, work, oss, bin]) mkdirSync(dir, { mode: 0o700 });
  writeFileSync(
    join(base, 'env'),
    'OSS_ACCESS_KEY_ID=test\nOSS_SECRET_ACCESS_KEY=test\nOSS_BUCKET=b\nOSS_ENDPOINT=x\n',
  );
  writeFileSync(
    join(base, 'backup.sh'),
    roleFile('backup/templates/backup-vibench-relay.sh.j2')
      .replace('{{ ansible_managed }}', 'test')
      .replace('{{ backups_dir }}', base)
      .replace('/etc/backup/env', join(base, 'env'))
      .replaceAll('/var/lib/vibench-relay', state),
  );
  writeFileSync(join(bin, 'runuser'), '#!/bin/sh\necho "$@" >> "$0.log"\nshift 3\nexec "$@"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'rclone'), `#!/bin/sh\n[ "$1" = copyto ] && cp "$2" ${oss}/\nexit 0\n`, { mode: 0o755 });
  // Ubuntu 24.04's python3 is 3.12; macOS's /usr/bin/python3 predates Connection.serialize.
  const python = spawnSync('uv', ['python', 'find', '>=3.11'], { encoding: 'utf8' }).stdout.trim();
  symlinkSync(python, join(bin, 'python3'));
  prepare(state);
  const result = spawnSync('bash', [join(base, 'backup.sh')], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: base },
  });
  const runuser = existsSync(join(bin, 'runuser.log')) ? readFileSync(join(bin, 'runuser.log'), 'utf8') : '';
  return { result, state, uploads: readdirSync(oss).map((name) => join(oss, name)), runuser, work: readdirSync(work) };
}
function relayDatabase(path: string, revoked: number) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA user_version=1; CREATE TABLE hosts(id TEXT, revoked INTEGER);
    INSERT INTO hosts VALUES ('host', ${revoked});`);
  db.close();
}

roleTest('six-hourly backup reads the database as the relay user and uploads a consistent copy', (t) => {
  const run = relayBackup(t, (state) => relayDatabase(join(state, 'relay.sqlite'), 1));
  assert.equal(run.result.status, 0, run.result.stderr);
  assert.equal(run.runuser, `-u vibench-relay -- python3 -I - ${run.state}/relay.sqlite\n`);
  assert.equal(run.uploads.length, 1);
  assert.deepEqual(run.work, []);
  const restored = join(run.state, 'restored.sqlite');
  writeFileSync(restored, gunzipSync(readFileSync(run.uploads[0]!)));
  const db = new DatabaseSync(restored, { readOnly: true });
  assert.deepEqual({ ...db.prepare('PRAGMA user_version').get() }, { user_version: 1 });
  assert.deepEqual({ ...db.prepare('SELECT revoked FROM hosts').get() }, { revoked: 1 });
  db.close();
});

roleTest('six-hourly backup restores v2 suspension and pending receipt', (t) => {
  const run = relayBackup(t, (state) => {
    const db = new DatabaseSync(join(state, 'relay.sqlite'));
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    for (const name of ['0001-initial.sql', '0002-members.sql'])
      db.exec(readFileSync(join('apps/relay/drizzle', name), 'utf8'));
    db.exec(
      "INSERT INTO members VALUES ('anon','suspended',1,NULL); INSERT INTO member_events VALUES (1,'anon',1,'suspended','suspend','then',NULL)",
    );
    db.close();
  });
  assert.equal(run.result.status, 0, run.result.stderr);
  assert.equal(run.uploads.length, 1);
  const restored = join(run.state, 'v2.sqlite');
  writeFileSync(restored, gunzipSync(readFileSync(run.uploads[0]!)));
  const db = new DatabaseSync(restored, { readOnly: true });
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 2);
  assert.equal(db.prepare('SELECT status FROM members').get()?.status, 'suspended');
  assert.equal(db.prepare('SELECT revision FROM member_events WHERE syncedAt IS NULL').get()?.revision, 1);
  db.close();
});

roleTest('six-hourly backup refuses a linked database instead of uploading what it points at', (t) => {
  const run = relayBackup(t, (state) => {
    relayDatabase(join(state, 'other.sqlite'), 7);
    symlinkSync(join(state, 'other.sqlite'), join(state, 'relay.sqlite'));
  });
  assert.notEqual(run.result.status, 0);
  assert.match(run.result.stderr, /regular file owned by the relay user/);
  assert.deepEqual(run.uploads, []);
  assert.deepEqual(run.work, []);
});

roleTest('the six-hourly backup and the release transaction read the database with the same program', () => {
  const script = roleFile('backup/templates/backup-vibench-relay.sh.j2');
  const program = script.split("<<'PY'\n")[1]?.split('\nPY\n')[0];
  const reader = readFileSync('deploy/hosted/remote.py', 'utf8').match(/SNAPSHOT_READER = ('''|""")([\s\S]*?)\1/)?.[2];
  assert.ok(reader);
  assert.equal(program + '\n', reader);
});

test('every hosted action requires exactly one known profile', () => {
  for (const command of ['status', 'deploy', 'rollback', 'build']) {
    for (const flags of [[], ['--profile', 'other'], ['--profile', 'app', '--profile', 'nightly']]) {
      const result = spawnSync(
        process.execPath,
        ['deploy/hosted/cli.ts', 'hosted', command, '--ref', 'invalid-ref', ...flags],
        { encoding: 'utf8' },
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /--profile/);
    }
  }
});

test('a nightly release can only switch the nightly site', (t) => {
  const { base, root } = setup(t);
  const archive = fixture(base, first, {}, CSP, SANDBOX_CSP, true).archive;
  assert.notEqual(run(root, 'deploy', archive).status, 0);
  assert.equal(run(root, 'deploy', archive, undefined, undefined, true).status, 0);
  assert.notEqual(run(root, 'rollback', first).status, 0);
});

roleTest('nightly and its sandbox serve the build with their own CSP and roots', async (t) => {
  const { base, root } = setup(t);
  const web = await import('../../apps/web/build/web-build.ts');
  const csp = web.hostedCsp(web.HOSTED_RELAY_URL, NIGHTLY_SANDBOX);
  const sandbox = web.sandboxCsp(NIGHTLY);
  assert.equal(roleVariable('vibench_web_nightly_csp'), csp);
  assert.equal(roleVariable('vibench_web_nightly_sandbox_csp'), sandbox);
  assert.match(roleFile('vibench-web/tasks/main.yml'), /127\.0\.0\.1 .*nightly\.vibench\.dev artifact-nightly\.vibench\.dev/);
  const sites = await caddy(t, base, root, { nightly: true });
  const archive = fixture(base, first, {}, csp, sandbox, true).archive;
  assert.equal(run(root, 'deploy', archive, undefined, sites, true).status, 0);
});

roleTest('the relay service permits exactly the two hosted origins', () => {
  const unit = roleFile('vibench-relay/templates/vibench-relay.service.j2');
  const command = unit.replace(/\\\n/g, ' ').match(/^ExecStart=(.*)$/m)![1]!;
  const origins = Array.from(command.matchAll(/--origin(?:=|\s+)(\S+)/g), m => m[1]);
  assert.deepEqual(origins.sort(), ['https://app.vibench.dev', NIGHTLY]);
});

test('each hosted profile forwards its own production root and probe origins', (t) => {
  const { base } = setup(t);
  writeFileSync(join(base, 'ssh'), '#!/bin/sh\nprintf "%s" "$*"\n', { mode: 0o755 });
  for (const [profile, root, site, sandbox] of [
    ['app', '/srv/vibench-web', 'https://app.vibench.dev', SANDBOX_ORIGIN],
    ['nightly', '/srv/vibench-web-nightly', NIGHTLY, NIGHTLY_SANDBOX],
  ] as const) {
    const result = spawnSync(process.execPath, [
      'deploy/hosted/cli.ts', 'hosted', 'status', '--host', 'vibench-hosted', '--profile', profile,
    ], { encoding: 'utf8', env: { ...process.env, PATH: base } });
    assert.equal(result.status, 0, result.stderr);
    for (const arg of [profile, root, site, sandbox]) assert.ok(result.stdout.includes("'" + arg + "'"), result.stdout);
  }
  // prune only says what it would remove, unless told --yes.
  const prune = (...flags: string[]) =>
    spawnSync(
      process.execPath,
      ['deploy/hosted/cli.ts', 'hosted', 'prune', '--profile', 'app', '--host', 'vibench-hosted', ...flags],
      { encoding: 'utf8', env: { ...process.env, PATH: base } },
    ).stdout;
  assert.match(prune('--keep-days', '60'), /'prune'.*'--keep-days' '60'/);
  assert.doesNotMatch(prune(), /--apply/);
  assert.match(prune('--yes'), /'--apply'/);
});

// The pages kept for Macs that are not at the newest versions (kb/plans/2026-12-24-continuous-release/phone-page.md).

const DAY = 86_400;
const id = (n: number) => n.toString(16).padStart(40, '0');
const pagesOf = (root: string) => JSON.parse(run(root, 'status').stdout).pages as Record<string, string>;
const record = (root: string, pair: string) => JSON.parse(readFileSync(join(root, 'pages', pair + '.json'), 'utf8'));
/** A release of the API version, deployed; what the command printed. */
function release(base: string, root: string, build: string, apiVersion: number, extra: Record<string, string> = {}) {
  const { archive } = fixture(base, build, extra, CSP, SANDBOX_CSP, false, apiVersion);
  const result = run(root, 'deploy', archive);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
/** The release was unpacked, or its pair left, this many days ago. */
function aged(path: string, days: number) {
  const then = Date.now() / 1000 - days * DAY;
  utimesSync(path, then, then);
}

test('a release keeps its page for the phones: the record the service worker reads, its own files, no others', async (t) => {
  const { base, root } = setup(t);
  release(base, root, first, 191, { 'icons/icon-192.png': 'png', 'install.sh': '#!/bin/sh\n', 'third-party-licenses.md': 'MIT' });
  const web = await import('../../apps/web/build/web-build.ts');
  const { readPageRecord } = await import('../../apps/web/src/lib/shell-protocol.ts');

  const kept = record(root, '191-1');
  assert.deepEqual(readPageRecord(kept), kept);
  assert.equal(kept.csp, CSP);
  // The very cache the build's own worker fills: apps/web names it when it builds, the publisher here.
  const { cache, files } = web.shellManifest(join(root, 'releases', first), first);
  assert.deepEqual({ cache: kept.cache, files: kept.files }, { cache, files });
  assert.deepEqual(Object.keys(files), [`assets/main-${first}.js`, 'icons/icon-192.png', 'index.html', 'manifest.webmanifest']);
  assert.deepEqual(readdirSync(join(root, 'pages', first)).sort(), ['icons', 'index.html', 'manifest.webmanifest']);
  assert.equal(readFileSync(join(root, 'pages', first, 'icons/icon-192.png'), 'utf8'), 'png');
});

test('each pair of versions has its last build; a rollback points its pair at the build in use again', (t) => {
  const { base, root } = setup(t);
  const [x, y, z] = [id(1), id(2), id(3)];
  release(base, root, x, 191);
  release(base, root, y, 191);
  assert.deepEqual(pagesOf(root), { '191-1': y });
  release(base, root, z, 197);
  assert.deepEqual(pagesOf(root), { '191-1': y, '197-1': z });

  assert.equal(run(root, 'rollback', x).status, 0);

  // A Mac that is at 197 already still has its page.
  assert.deepEqual(pagesOf(root), { '191-1': x, '197-1': z });
  assert.equal(record(root, '191-1').files['index.html'], sha(x));
});

test('a release that fails its probe leaves the record of its pair as it was, its time too', (t) => {
  const { base, root } = setup(t);
  release(base, root, first, 191);
  const path = join(root, 'pages/191-1.json');
  aged(path, 3);
  const before = [readFileSync(path, 'utf8'), Math.round(statSync(path).mtimeMs / 1000)];

  assert.notEqual(run(root, 'deploy', fixture(base, second, {}, CSP, SANDBOX_CSP, false, 191).archive, 'health').status, 0);
  assert.deepEqual([readFileSync(path, 'utf8'), Math.round(statSync(path).mtimeMs / 1000)], before);

  const third = fixture(base, id(3), {}, CSP, SANDBOX_CSP, false, 197).archive;
  assert.notEqual(run(root, 'deploy', third, 'health').status, 0);
  assert.deepEqual(pagesOf(root), { '191-1': first });
});

test('the first release with kept pages takes those of the last ninety days from the releases still there', (t) => {
  const { base, root } = setup(t);
  // Pair 1 left 100 days ago; pair 2 left 80 days ago, though it came 100 days ago; pair 3 twice.
  const before: [string, number, number][] = [[id(1), 1, 200], [id(2), 2, 100], [id(3), 3, 80], [id(4), 3, 10], [id(5), 4, 5]];
  for (const [build, api] of before) release(base, root, build, api);
  for (const [build, , days] of before) aged(join(root, 'releases', build), days);
  // As the publisher before left it: no pages. One release was damaged since.
  rmSync(join(root, 'pages'), { recursive: true });
  writeFileSync(join(root, 'releases', id(5), 'index.html'), 'damaged');

  const said = release(base, root, id(6), 6);

  assert.deepEqual(pagesOf(root), { '2-1': id(2), '3-1': id(4), '6-1': id(6) });
  assert.match(said.skipped.join(), new RegExp(`${id(5)}: checksum mismatch`));
  const days = (Date.now() - statSync(join(root, 'pages/2-1.json')).mtimeMs) / 1000 / DAY;
  assert.ok(Math.abs(days - 80) < 0.1, `pair 2 was left ${days} days ago`);
});

test('a page taken off the site by hand stays off; a new build of its pair brings the pair back', (t) => {
  const { base, root } = setup(t);
  release(base, root, id(1), 191);
  release(base, root, id(2), 197);
  rmSync(join(root, 'pages/191-1.json'));

  release(base, root, id(3), 198);
  assert.deepEqual(pagesOf(root), { '197-1': id(2), '198-1': id(3) });

  release(base, root, id(4), 191);
  assert.equal(pagesOf(root)['191-1'], id(4));
});

/** A small generator with a seed (mulberry32): the same trees every time. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function prune(root: string, ...flags: string[]) {
  const site = ['--profile', 'app', '--site', 'https://app.vibench.dev', '--sandbox-site', SANDBOX_ORIGIN];
  const result = spawnSync(
    'uv',
    ['run', '--no-project', 'python', worker, 'prune', '--kind', 'hosted', ...site, '--root', root, '--local-test', ...flags],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const everyFile = (root: string) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    // The link to one of releases/.
    .filter((path) => !path.startsWith('current/'))
    .sort();

test('prune, whatever the releases and their ages: removes nothing a kept page or build uses, and leaves nothing unused', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'hpr-prune-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (let seed = 1; seed <= 12; seed++) {
    const random = seeded(seed);
    const pick = (n: number) => Math.floor(random() * n);
    const root = join(base, `${seed}`);
    // Written as the publisher leaves them: releases one after another, some with assets of the ones before.
    const count = 3 + pick(14);
    let [days, api] = [40 + pick(260), 100];
    const releases: { build: string; api: number; days: number; files: Record<string, string> }[] = [];
    for (let n = 1; n <= count; n++) {
      if (n > 1 && random() < 0.5) api += 1;
      const files: Record<string, string> = { 'index.html': `page ${n}`, [`assets/own-${id(n).slice(-8)}.js`]: `own ${n}` };
      for (const shared of [1, 2, 3, 4]) if (random() < 0.3) files[`assets/shared-0000000${shared}.js`] = `shared ${shared}`;
      releases.push({ build: id(n), api, days, files });
      days = Math.max(0, days - pick(60));
    }
    const current = releases.at(-1)!;
    for (const { build, api, files } of releases) {
      const manifest = { build, apiVersion: api, tunnelVersion: 1, csp: CSP, files: {} as Record<string, string> };
      for (const [name, body] of Object.entries(files)) {
        manifest.files[name] = sha(body);
        for (const path of [`releases/${build}/${name}`, name.startsWith('assets/') ? name : `pages/${build}/${name}`]) {
          mkdirSync(join(root, path, '..'), { recursive: true });
          writeFileSync(join(root, path), body);
        }
      }
      writeFileSync(join(root, 'releases', build, 'build.json'), JSON.stringify(manifest));
      writeFileSync(join(root, `pages/${api}-1.json`), JSON.stringify({ schema: 1, build, cache: 'c', files: manifest.files, csp: CSP }));
    }
    symlinkSync('releases/' + current.build, join(root, 'current'));
    // When each pair was left: when the first build of the next one came.
    const left = new Map(releases.map(({ api }) => [api, releases.find((next) => next.api > api)?.days ?? 0]));
    for (const [pair, ago] of left) aged(join(root, `pages/${pair}-1.json`), ago);
    for (const { build, days } of releases) aged(join(root, 'releases', build), days);
    writeFileSync(join(root, 'assets/leftover-00000000.js'), 'of no release');
    // One was removed by hand: a pair that names it still needs its assets.
    const gone = releases[pick(count - 1)]!;
    rmSync(join(root, 'releases', gone.build), { recursive: true });
    const there = releases.filter((release) => release !== gone);

    const all = everyFile(root);
    const would = prune(root).wouldRemove;
    assert.deepEqual(everyFile(root), all, 'without --apply nothing is removed');
    const { removed } = prune(root, '--apply');
    assert.deepEqual(removed, would);

    const kept = everyFile(root);
    const name = `seed ${seed}`;
    // Every pair the site left within ninety days, and the current one: whole.
    const records = kept.filter((path) => /^pages\/[^/]+\.json$/.test(path));
    assert.deepEqual(
      records,
      [...left].filter(([pair, ago]) => ago < 90 || pair === current.api).map(([pair]) => `pages/${pair}-1.json`).sort(),
      name,
    );
    const uses = new Set<string>(records);
    for (const path of records) {
      const { build, files } = JSON.parse(readFileSync(join(root, path), 'utf8'));
      for (const [file, expected] of Object.entries(files)) {
        const at = file.startsWith('assets/') ? file : `pages/${build}/${file}`;
        assert.equal(sha(readFileSync(join(root, at), 'utf8')), expected, `${name}: ${at}`);
      }
    }
    const builds = readdirSync(join(root, 'releases'));
    for (const { build } of there.slice(-5)) assert.ok(builds.includes(build), `${name}: one of the last five`);
    for (const { build, days } of there) if (days < 90) assert.ok(builds.includes(build), `${name}: ${days} days old`);
    // Nothing is left that none of them uses.
    const named = records.map((path) => JSON.parse(readFileSync(join(root, path), 'utf8')).build);
    for (const { build, files } of releases.filter(({ build }) => builds.includes(build) || named.includes(build)))
      for (const file of [...Object.keys(files), 'build.json']) {
        uses.add(`releases/${build}/${file}`);
        uses.add(file.startsWith('assets/') ? file : `pages/${build}/${file}`);
      }
    assert.deepEqual(kept.filter((path) => !uses.has(path)), [], name);
  }
});

test('after a release: the pair left behind starts its ninety days, the build before stays, what is old goes', (t) => {
  const { base, root } = setup(t);
  for (let n = 1; n <= 7; n++) release(base, root, id(n), n);
  // Rolled back to the first long ago: the seventh is newer than it, and the first is what the next release replaces.
  assert.equal(run(root, 'rollback', id(1)).status, 0);
  for (let n = 1; n <= 7; n++) {
    aged(join(root, 'releases', id(n)), 200 - n);
    aged(join(root, `pages/${n}-1.json`), 120);
  }

  const { tidied } = release(base, root, id(8), 8);

  assert.deepEqual(tidied.removed.releases, [id(2), id(3)]);
  assert.deepEqual(Object.keys(pagesOf(root)), ['1-1', '8-1']);
  // A release later the first pair is not the one before any more: its days go by when it was left, not when it came.
  release(base, root, id(9), 9);
  assert.deepEqual(Object.keys(pagesOf(root)), ['1-1', '8-1', '9-1']);
  assert.equal(run(root, 'rollback', id(1)).status, 0);
  aged(join(root, 'releases', id(1)), 200);

  // Its pair now names the new build: the one before is kept for a rollback all the same.
  release(base, root, id(10), 1);
  assert.equal(pagesOf(root)['1-1'], id(10));
  assert.equal(run(root, 'rollback', id(1)).status, 0);
});

test('real Caddy with deploy/hosted/pages.caddy: a phone gets the page of its Mac; what is not there is a 404', async (t) => {
  const { base, root } = setup(t);
  mkdirSync(join(root, 'assets'), { recursive: true });
  const url = await plainSite(t, base, root);
  const before = (build: string, api: number) => fixture(base, build, { 'icons/a.svg': '<svg/>' }, CSP, null, false, api).archive;
  assert.equal(run(root, 'deploy', before(first, 191), undefined, url).status, 0);
  const lost = join(root, 'assets', `main-${first}.js`);
  const kept = readFileSync(lost);
  // Of a release before, and asked for then: the probe goes by what this release writes.
  writeFileSync(lost, 'changed on the server');
  assert.equal(run(root, 'deploy', before(second, 197), undefined, url).status, 0);
  writeFileSync(lost, kept);

  const get = async (path: string) => {
    const response = await fetch(url + path);
    return { status: response.status, body: await response.text(), cache: response.headers.get('cache-control'), type: response.headers.get('content-type') };
  };
  const answer = await get('/pages/191-1.json');
  assert.deepEqual([answer.status, answer.cache], [200, 'no-cache']);
  const { build, files } = JSON.parse(answer.body);
  assert.equal(build, first);
  for (const [name, expected] of Object.entries(files)) {
    const file = await get(name.startsWith('assets/') ? '/' + name : `/pages/${build}/${name}`);
    assert.deepEqual([file.status, sha(file.body), file.cache], [200, expected, 'public, max-age=31536000, immutable'], name);
  }
  assert.equal((await get(`/pages/${first}/manifest.webmanifest`)).type, 'application/manifest+json');
  for (const path of ['/pages/1-1.json', `/pages/${'9'.repeat(40)}/index.html`, '/pages/', `/pages/${first}/nothing.js`]) {
    const { status, body, cache } = await get(path);
    assert.deepEqual([status, cache], [404, 'no-cache'], path);
    assert.ok(!body.includes(second), path);
  }
});

test('a site whose rule for the kept pages is missing or wrong: the release is switched back', async (t) => {
  const { base, root } = setup(t);
  mkdirSync(join(root, 'assets'), { recursive: true });
  assert.equal(run(root, 'deploy', fixture(base, first, {}, CSP, null).archive).status, 0);
  const cases: [(site: string) => string, RegExp][] = [
    [(site) => site, /private\/missing route must return 404: \/pages\/0-0\.json/],
    // A record a phone keeps for a year: it would never hear of the next build of its pair.
    [
      (site) => withPages(site).replace('            not path /pages/*.json\n', ''),
      /Cache-Control must be no-cache: \/pages\/2-1\.json/,
    ],
  ];
  for (const [index, [change, why]] of cases.entries()) {
    const url = await plainSite(t, base, root, change);
    const { archive } = fixture(base, id(index + 1), {}, CSP, null, false, 2);
    const result = run(root, 'deploy', archive, undefined, url);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, why);
    assert.equal(JSON.parse(run(root, 'status').stdout).current, first);
    assert.deepEqual(pagesOf(root), { '1-1': first });
  }
});
