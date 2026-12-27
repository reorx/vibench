// deploy/release/install.sh in a throwaway HOME (spec「install.sh」, PRD 验证表第一行的自动部分): the real
// ~/.zprofile and ~/.vibench are never touched. Packages come from deploy/release/build.ts with fake steps.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { buildRelease } from '../release/build.ts';
import type { ReleaseManifest } from '../release/manifest.ts';
import { FAKE_CODESIGN, NO_INTEL, fakeSteps, fixtureRepo, scratch, write } from './release-fixture.ts';

const script = join(import.meta.dirname, '../release/install.sh');
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const PATH_LINE = 'export PATH="$HOME/.vibench/bin:$PATH"';
/**
 * A terminal's locale. macOS's /bin/sh is bash 3.2, which in a UTF-8 locale reads a multi-byte character right
 * after `$name` as part of the name: `$path_line）` is then unbound under `set -u` and the script ends with 1.
 * Without a locale every byte is a character of its own and the bug does not show.
 */
const UTF8 = { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };

type T = { after(fn: () => void): void };

/** Packages of one fixture repository, by version. */
async function packages(
  t: T,
  versions: string[],
  steps = fakeSteps({ smoke: false }),
  compression?: 'gzip' | 'xz',
) {
  const fixture = fixtureRepo(t);
  const out = join(scratch(t, 'vibench install pkg '), 'releases');
  const built: Record<string, { archive: string; release: string }> = {};
  for (const version of versions) {
    // Another commit for each, so that two versions are two contents.
    fixture.write('apps/web/index.html', `<!doctype html><title>${version}</title>\n`);
    fixture.commit(version);
    built[version] = await buildRelease(
      {
        repo: fixture.repo,
        codesign: FAKE_CODESIGN,
        arch: NO_INTEL,
        ref: 'HEAD',
        out,
        version,
        compression,
        now: () => new Date('2026-11-13T05:07:00Z'),
      },
      steps,
    );
  }
  return built;
}

function account(t: T) {
  const home = join(scratch(t, 'vibench install home '), 'home');
  mkdirSync(home);
  write(
    home,
    'codesign',
    `#!/bin/sh
case "$*" in
  *'anchor apple generic'*YU3FMV36N2*dev.vibench.cli*bin/vibench) id=cli ;;
  *'anchor apple generic'*YU3FMV36N2*dev.vibench.dispatcher*bin/vibench-dispatcher) id=dispatcher ;;
  *'anchor apple generic'*YU3FMV36N2*dev.vibench.host*app/Vibench.app) id=host ;;
  *) exit 1 ;;
esac
[ "$id" != "$REJECT" ]
`,
    0o755,
  );
  return { home, root: join(home, '.vibench') };
}

function install(home: string, args: string[], env: Record<string, string> = {}) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn('/bin/sh', [script, ...args], {
      detached: true,
      env: { HOME: home, PATH: `${home}:${SYSTEM_PATH}`, TMPDIR: process.env.TMPDIR ?? '/tmp', ...UTF8, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const read = (path: string) => readFileSync(path, 'utf8');
const lines = (path: string, line: string) =>
  read(path)
    .split('\n')
    .filter((l) => l === line).length;

test('install --package reaches both password prompts after the username in a terminal', async (t) => {
  const { home } = account(t);
  const steps = fakeSteps();
  const binaries = steps.binaries;
  steps.binaries = (...args) => {
    binaries(...args);
    write(args[0], 'apps/cli/dist/vibench', '#!/bin/sh\nexec "$BUN_PATH" "$HOME/questions.ts"\n', 0o755);
  };
  const admin = join(import.meta.dirname, '../../apps/cli/src/admin');
  write(
    home,
    'questions.ts',
    `
    import { terminalIO } from ${JSON.stringify(join(admin, 'io.ts'))};
    import { askPassword } from ${JSON.stringify(join(admin, 'ops.ts'))};
    const io = terminalIO();
    if (await io.ask('用户名（登录网页用）：') !== 'kk') throw Error('username');
    await askPassword({ io });
    if (await io.ask('中转：') !== '1') throw Error('relay');
    if (await io.ask('邀请码（输入不显示）：', { secret: true }) !== 'dummy-code') throw Error('invite');
    io.out('done\\n');
  `,
  );
  const pkg = (await packages(t, ['0.21.0'], steps))['0.21.0']!;
  const result = spawnSync(
    '/usr/bin/expect',
    [
      '-c',
      String.raw`
    set timeout 5
    proc see {text} {
      global timeout
      expect -re $text {return} timeout {puts stderr "missing $text"; exit 1} eof {exit 2}
    }
    foreach mode {file pipe} {
      if {$mode eq "file"} {
        spawn -noecho /bin/sh $env(INSTALL) --package $env(ARCHIVE)
      } else {
        spawn -noecho /bin/sh -c {cat "$INSTALL" | sh -s -- --package "$ARCHIVE"}
      }
      see "用户名（登录网页用）："
      # Check the terminal's echo mode before answering each kind of question.
      if {[regexp {(^| )-echo( |$)} [stty -a < $spawn_out(slave,name)]]} {exit 3}
      send "kk\r"
      see "密码（至少 8 个字符，输入不显示）："
      send "dummy-secret\r"
      see "再输一次（输入不显示）："
      send "dummy-secret\r"
      see "中转："
      send "1\r"
      see "邀请码（输入不显示）："
      send "dummy-code\r"
      see "done"
      expect eof
      wait
    }
  `,
    ],
    {
      encoding: 'utf8',
      timeout: 15000,
      env: {
        HOME: home,
        PATH: `${home}:${SYSTEM_PATH}`,
        ...UTF8,
        INSTALL: script,
        ARCHIVE: pkg.archive,
        BUN_PATH: execFileSync('which', ['bun'], { encoding: 'utf8' }).trim(),
      },
    },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /dummy-secret|dummy-code/);
});

test('installs a local package into ~/.vibench, labels the binaries and puts bin on the PATH in ~/.zprofile', async (t) => {
  const { '0.16.0-local.202611130507': pkg } = await packages(t, ['0.16.0-local.202611130507']);
  const { home, root } = account(t);
  const r = await install(home, ['--package', pkg.archive]);
  assert.equal(r.status, 0, r.stderr);

  const version = '0.16.0-local.202611130507';
  const dir = join(root, 'versions', version);
  assert.equal(readlinkSync(join(root, 'current')), `versions/${version}`);
  assert.deepEqual(JSON.parse(read(join(dir, 'release.json'))), JSON.parse(read(pkg.release)));
  assert.ok(existsSync(join(dir, 'build.json')));
  for (const name of ['vibench', 'vibench-dispatcher']) {
    assert.equal(read(join(dir, 'bin', `${name}.version`)), `${version}\n`);
    assert.equal(read(join(root, 'bin', `${name}.version`)), `${version}\n`);
    assert.ok(readFileSync(join(root, 'bin', name)).equals(readFileSync(join(dir, 'bin', name))), name);
    assert.ok(!statSync(join(root, 'bin', name)).isSymbolicLink());
    assert.equal(execFileSync(join(root, 'bin', name), ['--version'], { encoding: 'utf8' }), `${version}\n`);
  }
  assert.equal(statSync(root).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(join(root, 'versions')), [version], 'no .incoming left');
  assert.deepEqual(readdirSync(root).sort(), ['bin', 'current', 'versions']);

  assert.equal(read(join(home, '.zprofile')), `# Vibench\n${PATH_LINE}\n`);
  assert.ok(!existsSync(join(home, '.bash_profile')), 'no ~/.bash_profile when there was none');
  assert.match(r.stdout, /\.zprofile/);
  assert.ok(r.stdout.includes("~/.vibench/bin/vibench setup"));
});

test('appends to an existing ~/.bash_profile too; a second run adds no line and leaves config.toml and data alone', async (t) => {
  const pkgs = await packages(t, ['0.16.0-local.1']);
  const pkg = pkgs['0.16.0-local.1']!;
  const { home, root } = account(t);
  writeFileSync(join(home, '.zprofile'), 'eval "$(/opt/homebrew/bin/brew shellenv)"');
  writeFileSync(join(home, '.bash_profile'), 'export A=1\n');
  assert.equal((await install(home, ['--package', pkg.archive])).status, 0);
  assert.equal(read(join(home, '.zprofile')), `eval "$(/opt/homebrew/bin/brew shellenv)"\n\n# Vibench\n${PATH_LINE}\n`);
  assert.equal(read(join(home, '.bash_profile')), `export A=1\n\n# Vibench\n${PATH_LINE}\n`);

  write(root, 'config.toml', 'version = 1\n');
  write(root, 'data/vibench.sqlite', '1');
  const before = statSync(join(root, 'config.toml')).mtimeMs;
  const again = await install(home, ['--package', pkg.archive]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(lines(join(home, '.zprofile'), PATH_LINE), 1);
  assert.equal(lines(join(home, '.bash_profile'), PATH_LINE), 1);
  assert.doesNotMatch(again.stdout, /\.zprofile/, 'nothing to say about a file it did not change');
  assert.equal(read(join(root, 'config.toml')), 'version = 1\n');
  assert.equal(statSync(join(root, 'config.toml')).mtimeMs, before);
  assert.equal(read(join(root, 'data/vibench.sqlite')), '1');
});

/** A Mac that says it runs `$MACOS` (`fail`: sw_vers does not answer) and a curl that only notes what it was asked. */
function macWithoutNetwork(t: T) {
  const { home, root } = account(t);
  write(home, 'sw_vers', '#!/bin/sh\n[ "$MACOS" != fail ] || exit 1\nprintf \'%s\\n\' "$MACOS"\n', 0o755);
  write(home, 'curl', '#!/bin/sh\necho "$*" >> "$HOME/requests"\nexit 22\n', 0o755);
  const url = 'https://example.invalid/vibench-1.2.5-darwin-arm64.tar.gz';
  return {
    root,
    /** Each way to install, and whether anything was downloaded. */
    async run(macos: string) {
      const results = [];
      for (const args of [[], ['--version', '1.2.5'], ['--package', url]]) {
        const r = await install(home, args, { MACOS: macos });
        const requests = join(home, 'requests');
        const asked = existsSync(requests);
        rmSync(requests, { force: true });
        results.push({ macos, args, status: r.status, stdout: r.stdout, stderr: r.stderr, asked });
      }
      return results;
    },
  };
}

test('below macOS 15: refused before any download, an installation already there untouched', async (t) => {
  const mac = macWithoutNetwork(t);
  write(mac.root, 'versions/1.2.5/build.json', '{}');
  write(mac.root, 'config.toml', 'version = 1\n');
  const tree = () => readdirSync(mac.root, { recursive: true }).sort();
  const before = tree();
  for (const macos of ['14.8.3', '14.0', '14', '13.7.1', '9.0'])
    for (const r of await mac.run(macos)) {
      assert.equal(r.status, 1, `${macos} ${r.args}`);
      assert.equal(r.stderr, `vibench 安装：Vibench 需要 macOS 15 或更新版本，这台是 macOS ${macos}\n`);
      assert.equal(r.stdout, '');
      assert.equal(r.asked, false, `${macos} ${r.args}`);
    }
  assert.deepEqual(tree(), before);
  assert.equal(read(join(mac.root, 'config.toml')), 'version = 1\n');
});

test('macOS 15 and later go on to the download', async (t) => {
  const mac = macWithoutNetwork(t);
  for (const macos of ['15.0', '15', '15.8.3', '26.0', '26.6.1', '27.3.2', '100.1'])
    for (const r of await mac.run(macos)) {
      assert.equal(r.asked, true, `${macos} ${r.args}: ${r.stderr}`);
      assert.doesNotMatch(r.stderr, /macOS/);
    }
});

test('a macOS version that cannot be read is refused, saying so', async (t) => {
  const mac = macWithoutNetwork(t);
  for (const macos of ['fail', '', 'macOS 27', '.26', 'v27'])
    for (const r of await mac.run(macos)) {
      assert.equal(r.status, 1, `${macos} ${r.args}`);
      const said = macos === 'fail' ? '' : macos;
      assert.equal(
        r.stderr,
        `vibench 安装：读不出这台 Mac 的系统版本（sw_vers -productVersion 输出「${said}」），Vibench 需要 macOS 15 或更新版本\n`,
      );
      assert.equal(r.asked, false, `${macos} ${r.args}`);
      assert.ok(!existsSync(mac.root));
    }
});

test('downloads the package and its release.json with curl', async (t) => {
  const pkgs = await packages(t, ['0.16.0-local.1']);
  const pkg = pkgs['0.16.0-local.1']!;
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url!);
    const file = join(pkg.archive, '..', basename(request.url!));
    if (!existsSync(file)) return void response.writeHead(404).end();
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dl`;

  const { home, root } = account(t);
  const r = await install(home, ['--package', `${base}/${basename(pkg.archive)}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(requests.sort(), [`/dl/${basename(pkg.release)}`, `/dl/${basename(pkg.archive)}`].sort());
  assert.equal(readlinkSync(join(root, 'current')), 'versions/0.16.0-local.1');

  const other = account(t);
  const missing = await install(other.home, ['--package', `${base}/nothing.tar.gz`]);
  assert.notEqual(missing.status, 0);
  assert.ok(!existsSync(other.root), 'a failed download leaves nothing');
});

test('a package whose checksum is not the one in release.json installs nothing', async (t) => {
  const pkgs = await packages(t, ['0.16.0-local.1']);
  const pkg = pkgs['0.16.0-local.1']!;
  const release = JSON.parse(read(pkg.release)) as ReleaseManifest;
  const work = scratch(t);
  const wrong = join(work, 'wrong.release.json');
  writeFileSync(wrong, JSON.stringify({ ...release, sha256: '0'.repeat(64) }));
  const { home, root } = account(t);
  const r = await install(home, ['--package', pkg.archive, '--release', wrong]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /SHA-256 是 [0-9a-f]{64}，release\.json 说是 0{64}：/);
  assert.ok(!existsSync(join(root, 'current')));
  assert.ok(!existsSync(join(root, 'versions')) || readdirSync(join(root, 'versions')).length === 0);
  assert.ok(!existsSync(join(home, '.zprofile')));

  // A version that would leave versions/ is refused before anything is unpacked.
  const evil = join(work, 'evil.release.json');
  writeFileSync(evil, JSON.stringify({ ...release, version: '../../evil' }));
  const e = await install(home, ['--package', pkg.archive, '--release', evil]);
  assert.notEqual(e.status, 0);
  assert.match(e.stderr, /版本/);
  assert.ok(!existsSync(join(home, 'evil')));

  const newer = join(work, 'newer.release.json');
  writeFileSync(newer, JSON.stringify({ ...release, schema: 2 }));
  const s = await install(home, ['--package', pkg.archive, '--release', newer]);
  assert.equal(s.status, 1);
  assert.match(s.stderr, /格式版本是 2，这个安装脚本只认 1/);
});

test('a package compressed with xz installs like any other, under its name that ends in .tar.gz', async (t) => {
  const pkg = (await packages(t, ['1.2.3'], undefined, 'xz'))['1.2.3']!;
  assert.equal(readFileSync(pkg.archive).subarray(1, 5).toString(), '7zXZ');
  const { home, root } = account(t);
  const result = await install(home, ['--package', pkg.archive]);
  assert.equal(result.status, 0, result.stderr);
  const build = JSON.parse(read(join(root, 'current/build.json')));
  assert.equal(build.contentId, JSON.parse(read(pkg.release)).contentId);
});

test('a package without an App fails even with the local override', async (t) => {
  const pkg = (await packages(t, ['1.2.3']))['1.2.3']!;
  const { home, root } = account(t);
  const tree = scratch(t);
  execFileSync('tar', ['-xzf', pkg.archive, '-C', tree]);
  execFileSync('tar', ['-czf', pkg.archive, '-C', tree, 'build.json', 'bin']);
  const sha256 = execFileSync('shasum', ['-a', '256', pkg.archive], { encoding: 'utf8' }).split(' ')[0];
  writeFileSync(
    pkg.release,
    JSON.stringify({ ...JSON.parse(read(pkg.release)), sha256, size: statSync(pkg.archive).size }),
  );
  const result = await install(home, ['--package', pkg.archive], { VIBENCH_ALLOW_SIGNER_CHANGE: '1' });
  assert.match(result.stderr, /缺少 app\/Vibench.app/);
  assert.ok(!existsSync(root));
});

test('a rejected signature never installs a binary', async (t) => {
  const pkg = (await packages(t, ['1.2.3']))['1.2.3']!;
  const { home, root } = account(t);
  for (const REJECT of ['cli', 'dispatcher', 'host']) {
    const r = await install(home, ['--package', pkg.archive], { REJECT });
    assert.match(r.stderr, /签名/);
    assert.ok(!existsSync(root));
  }
  const r = await install(home, ['--no-setup', '--package', pkg.archive], {
    REJECT: 'host',
    VIBENCH_ALLOW_SIGNER_CHANGE: '1',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /警告/);
});

test('every incomplete pipeline prefix leaves HOME untouched', (t) => {
  const { home } = account(t);
  const before = readdirSync(home);
  const lines = read(script).trimEnd().split('\n');
  for (let n = 0; n < lines.length; n++) {
    const r = spawnSync('/bin/sh', [], {
      input: lines.slice(0, n).join('\n') + '\n',
      env: { HOME: home, PATH: SYSTEM_PATH },
    });
    assert.deepEqual(readdirSync(home), before);
    assert.equal(r.stdout.length, 0);
  }
});

const pointer = 'https://app.vibench.dev/release.json';
const tag = 'https://github.com/reorx/vibench/releases/download/v1.2.3';

async function stable(t: T) {
  const pkg = (await packages(t, ['1.2.3']))['1.2.3']!;
  const manifest = { ...(JSON.parse(read(pkg.release)) as ReleaseManifest), channel: 'stable' };
  const { home, root } = account(t);
  write(
    home,
    'curl',
    `#!/bin/sh
while [ "$#" -gt 1 ]; do
  if [ "$1" = -o ]; then shift; out=$1; fi
  shift
done
echo "$1" >> "$HOME/requests"
case "$1" in
  */release.json) cp "$HOME/manifest" "$out" ;;
  *.tar.gz) cp "$ARCHIVE" "$out" ;;
  *) exit 6 ;;
esac
echo 200
`,
    0o755,
  );
  const run = (args: string[], change = {}) => {
    write(home, 'manifest', JSON.stringify({ ...manifest, ...change }));
    return install(home, args, { PATH: `${home}:${SYSTEM_PATH}`, ARCHIVE: pkg.archive });
  };
  return { home, root, run, manifest };
}

for (const pinned of [false, true]) {
  test(`downloads a stable package by ${pinned ? 'explicit version' : 'default pointer'}`, async (t) => {
    const { home, root, run, manifest } = await stable(t);
    const r = await run(pinned ? ['--version', '1.2.3'] : []);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(read(join(home, 'requests')).trim().split('\n'), [
      pinned ? `${tag}/release.json` : pointer,
      `${tag}/${manifest.archive}`,
    ]);
    assert.equal(readlinkSync(join(root, 'current')), 'versions/1.2.3');
  });
}

test('promoting the same bytes under a different version cannot bypass the data guard', async (t) => {
  const { root, run } = await stable(t);
  assert.equal((await run([])).status, 0);
  write(root, 'data/vibench.sqlite', '1');
  const r = await run([], { version: '1.2.4', archive: 'vibench-1.2.4-darwin-arm64.tar.gz' });
  assert.equal(r.status, 1);
  assert.equal(readlinkSync(join(root, 'current')), 'versions/1.2.3');
});

test('a downloaded package never suggests passing a URL to upgrade --from', async (t) => {
  const { root, run } = await stable(t);
  write(root, 'data/vibench.sqlite', '1');
  write(root, 'current/build.json', '{}');
  const r = await run([]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /vibench upgrade/);
  assert.doesNotMatch(r.stderr, /--from https:/);
});

test('stable downloads fail closed on invalid manifests and corrupt packages', async (t) => {
  const { root, run } = await stable(t);
  for (const [change, error] of [
    [{ version: '1.2.4' }, /指定版本/],
    [{ channel: 'nightly' }, /稳定版/],
    [{ archive: '../other.tar.gz' }, /darwin-arm64/],
    [{ sha256: '0'.repeat(64) }, /SHA-256/],
    [{ sha256: '' }, /SHA-256 格式/],
    [{ size: 1 }, /大小/],
  ] as const) {
    const r = await run(['--version', '1.2.3'], change);
    assert.equal(r.status, 1);
    assert.match(r.stderr, error);
    assert.ok(!existsSync(root));
  }
});

test('missing version and network failure give distinct errors', async (t) => {
  const { home, root } = account(t);
  const env = { PATH: `${home}:${SYSTEM_PATH}` };
  write(home, 'curl', '#!/bin/sh\necho 404; exit 22\n', 0o755);
  assert.match((await install(home, ['--version', '1.2.3'], env)).stderr, /1\.2\.3.*不存在/);
  write(home, 'curl', '#!/bin/sh\nexit 6\n', 0o755);
  assert.match((await install(home, [], env)).stderr, /下载失败/);
  assert.ok(!existsSync(root));
});

test('rejects malformed versions and insecure URLs before curl', async (t) => {
  const { home, root } = account(t);
  write(home, 'curl', '#!/bin/sh\ntouch "$HOME/request"; exit 6\n', 0o755);
  const env = { PATH: `${home}:${SYSTEM_PATH}` };
  let seed = 49;
  for (const bad of ['/', '\n', '?', '#', ' ', '+', '-', '@', '\\']) {
    seed = (seed * 16807) % 2147483647;
    const version = `${seed}.0.1`;
    const i = seed % (version.length + 1);
    const r = await install(home, ['--version', version.slice(0, i) + bad + version.slice(i)], env);
    assert.match(r.stderr, /版本号/);
  }
  const r = await install(home, ['--package', 'http://localhost:80@example.org/pkg.tar.gz'], env);
  assert.match(r.stderr, /HTTPS/);
  assert.ok(!existsSync(join(home, 'request')));
  assert.ok(!existsSync(root));
});

test('anything but macOS on Apple Silicon is refused before fetching the pointer', async (t) => {
  const { home, root } = account(t);
  const tools = scratch(t);
  write(tools, 'intel/uname', '#!/bin/sh\n[ "$1" = -m ] && echo x86_64 || echo Darwin\n', 0o755);
  // As on a Mac with an Intel processor, which knows no such name.
  write(tools, 'intel/sysctl', '#!/bin/sh\necho "sysctl: unknown oid" >&2\nexit 1\n', 0o755);
  write(tools, 'linux/uname', '#!/bin/sh\n[ "$1" = -m ] && echo aarch64 || echo Linux\n', 0o755);
  write(tools, 'bsd/uname', '#!/bin/sh\n[ "$1" = -m ] && echo amd64 || echo FreeBSD\n', 0o755);
  for (const kind of ['intel', 'linux', 'bsd']) {
    const r = await install(home, [], {
      PATH: `${join(tools, kind)}:${SYSTEM_PATH}`,
    });
    assert.notEqual(r.status, 0, kind);
    assert.match(r.stderr, /Apple Silicon/, kind);
    assert.match(r.stderr, /https:\/\/github\.com\/reorx\/vibench\/blob\/master\/kb\/docs\/multi-device\.md/, kind);
    // An Intel Mac and a Linux machine can be a device.
    assert.equal(/这台机器只能作为设备接入/.test(r.stderr), kind !== 'bsd', r.stderr);
    assert.equal(/添加设备/.test(r.stderr), kind !== 'bsd', r.stderr);
  }
  assert.ok(!existsSync(root));
});

test('a terminal under Rosetta on Apple silicon says x86_64, and installs all the same', async (t) => {
  const pkgs = await packages(t, ['0.16.0-local.1']);
  const { home, root } = account(t);
  write(home, 'uname', '#!/bin/sh\n[ "$1" = -m ] && echo x86_64 || echo Darwin\n', 0o755);
  write(home, 'sysctl', '#!/bin/sh\n[ "$*" = "-n sysctl.proc_translated" ] && echo 1\n', 0o755);
  const r = await install(home, ['--package', pkgs['0.16.0-local.1']!.archive]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readlinkSync(join(root, 'current')), 'versions/0.16.0-local.1');
});

test('clears the quarantine flag a browser puts on a downloaded package', async (t) => {
  const pkgs = await packages(t, ['0.16.0-local.1']);
  const pkg = pkgs['0.16.0-local.1']!;
  execFileSync('xattr', ['-w', 'com.apple.quarantine', '0081;00000000;Safari;', pkg.archive]);
  const { home, root } = account(t);
  assert.equal((await install(home, ['--package', pkg.archive])).status, 0);
  const flagged = execFileSync('find', [root, '-xattrname', 'com.apple.quarantine'], { encoding: 'utf8' });
  assert.equal(flagged, '');
});

test('a host that has data only takes the package it runs: another version is for vibench upgrade', async (t) => {
  const pkgs = await packages(t, ['0.16.0-local.1', '0.16.0-local.2']);
  const { home, root } = account(t);
  assert.equal((await install(home, ['--package', pkgs['0.16.0-local.1']!.archive])).status, 0);

  // Before setup there is no data: installing another version just switches.
  assert.equal((await install(home, ['--package', pkgs['0.16.0-local.2']!.archive])).status, 0);
  assert.equal(readlinkSync(join(root, 'current')), 'versions/0.16.0-local.2');

  write(root, 'data/vibench.sqlite', '1');
  const r = await install(home, ['--package', pkgs['0.16.0-local.1']!.archive]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /已经装了 0\.16\.0-local\.2，并且有数据。换版本请用 ~\/\.vibench\/bin\/vibench upgrade --from .+\.tar\.gz：/);
  assert.equal(readlinkSync(join(root, 'current')), 'versions/0.16.0-local.2');
  assert.equal(read(join(root, 'bin/vibench.version')), '0.16.0-local.2\n');
});

test('after an uninstall that kept the data, a package older than the database is refused', async (t) => {
  const pkgs = await packages(t, ['0.16.0-local.1']);
  const pkg = pkgs['0.16.0-local.1']!;
  const { home, root } = account(t);
  // The fake database says it has had 2 migrations; the package has 1.
  write(root, 'data/vibench.sqlite', '2');
  const r = await install(home, ['--package', pkg.archive]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /比.*库.*旧|older/);
  assert.ok(!existsSync(join(root, 'current')));

  write(root, 'data/vibench.sqlite', '1');
  const ok = await install(home, ['--package', pkg.archive]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(readlinkSync(join(root, 'current')), 'versions/0.16.0-local.1');
});

test('VIBENCH_HOME installs elsewhere and the PATH line names it', async (t) => {
  const pkgs = await packages(t, ['0.16.0-local.1']);
  const { home } = account(t);
  const elsewhere = join(home, 'other place');
  const r = await install(home, ['--package', pkgs['0.16.0-local.1']!.archive], { VIBENCH_HOME: elsewhere });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`"${elsewhere}/bin/vibench" setup`));
  assert.equal(readlinkSync(join(elsewhere, 'current')), 'versions/0.16.0-local.1');
  assert.ok(!existsSync(join(home, '.vibench')));
  assert.equal(lines(join(home, '.zprofile'), `export PATH="${elsewhere}/bin:$PATH"`), 1);

  const relative = await install(home, ['--package', pkgs['0.16.0-local.1']!.archive], { VIBENCH_HOME: 'rel' });
  assert.notEqual(relative.status, 0);
  assert.match(relative.stderr, /VIBENCH_HOME/);
});
