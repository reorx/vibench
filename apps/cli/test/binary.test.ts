// The compiled binary, as it runs on a device: outside a session, replacing itself with the version
// of the server it talks to (up or down, labelled by <binary>.version) and running the command again,
// also when it does not know the command yet, only when it is the command line of the session's own
// device (KI-94), and installed by scripts/install-local.ts. Builds binaries into temporary
// directories, never into dist/, ~/.vibench or ~/.vibench.dev.
import { afterAll, beforeAll, describe as suite, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { productionHome } from '@vibench/home';
import { fakeLaunchctlEnv } from './admin/support/context.ts';
import { buildPackage, installFake, writeTestConfig } from './admin/support/fake-package.ts';
import { releaseSite } from './admin/support/release-site.ts';
import pkg from '../package.json' with { type: 'json' };
import { SESSION_REFUSAL } from '../src/admin/commands.ts';
import { adminPaths } from '../src/admin/home.ts';
import { readUpdate } from '../src/admin/progress.ts';
import { waitFor } from '../src/admin/services.ts';
import { lockHeld } from '../src/admin/state.ts';
import { VERSION_CHECK_TIMEOUT_MS } from '../src/client.ts';
import { fakeServer, recordingProxy } from './support/fake-server.ts';
import { run, sessionEnv, tempDir } from './support/run.ts';

const PACKAGE = join(import.meta.dirname, '..');
/** `pnpm test --changed` leaves these out unless the change can break them (BINARY in scripts/test-run.ts). */
const SKIPPED = process.env.VIBENCH_TEST_BINARY === 'skip';
const describe = SKIPPED ? suite.skip : suite;
const work = tempDir('vibench-cli-binary-');
afterAll(() => work.remove());

function bump(version: string): string {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch! + 1}`;
}
const current = pkg.version;
const newer = bump(current);
const newest = bump(newer);

/**
 * What the newer build knows and this one does not, as a later release would: the command
 * `next-command` (it lists the issues) and report's option `--next-option`.
 */
const TEACH_NEXT: Array<[string, string]> = [
  ["    case 'issues':\n", "    case 'next-command':\n      return { kind: 'issues', json };\n    case 'issues':\n"],
  [
    "  '--name': reportFlag('--name', true),\n",
    "  '--name': reportFlag('--name', true),\n  '--next-option': reportFlag('--next-option'),\n",
  ],
];

function teachNext(copy: string): void {
  const file = join(copy, 'src/args.ts');
  let source = readFileSync(file, 'utf8');
  for (const [old, taught] of TEACH_NEXT) {
    if (source.split(old).length !== 2)
      throw new Error(`src/args.ts no longer has ${JSON.stringify(old)} once: update TEACH_NEXT`);
    source = source.replace(old, taught);
  }
  writeFileSync(file, source);
}

/** The options package.json's build compiles with (bytecode, the define, no .env): what ships is what is tested. */
const BUILD_OPTIONS = ((words: string[]) => words.slice(words.indexOf('build') + 1, words.indexOf('src/main.ts')))(
  (pkg as { scripts: { build: string } }).scripts.build.split(' '),
);

/**
 * Compiles the command line as `pnpm build` does; with a version, from a copy whose package.json
 * says so and which knows TEACH_NEXT.
 */
function build(out: string, version?: string): string {
  let entry = join(PACKAGE, 'src/main.ts');
  if (version) {
    // As deep as apps/cli is in the repository: src imports some of packages/ by relative path.
    const root = join(work.path, `source-${version}`);
    const copy = join(root, 'apps/cli');
    cpSync(join(PACKAGE, 'src'), join(copy, 'src'), { recursive: true });
    symlinkSync(join(PACKAGE, '../../packages'), join(root, 'packages'));
    teachNext(copy);
    writeFileSync(join(copy, 'package.json'), JSON.stringify({ ...pkg, version }));
    // Its dependencies (@vibench/prompts) are the package's own.
    symlinkSync(join(PACKAGE, 'node_modules'), join(copy, 'node_modules'));
    entry = join(copy, 'src/main.ts');
  }
  const result = Bun.spawnSync([process.execPath, 'build', ...BUILD_OPTIONS, entry, '--outfile', out], {
    env: { PATH: process.env.PATH, HOME: work.path, VIBENCH_CONFIG_DIR: join(work.path, 'build-config') },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0) throw new Error(`build failed: ${result.stderr.toString()}`);
  return out;
}

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
let oldBinary: string;
let newBinary: string;
/** Taken right after the build: a binary changed in place no longer matches. */
let oldSha: string;
let newSha: string;

/**
 * A device's own old binary, as <home>/bin/vibench of a Vibench home of its own (the layout of stack and of an
 * install). A hard link, not a copy: on macOS the first run of every new executable file waits for XProtect, about a
 * second for these 60 MB. The upgrade renames a new file over it and never writes into it, and oldSha would tell if
 * it did.
 */
function installedOld(name: string): string {
  const dir = join(work.path, name, 'bin');
  mkdirSync(dir, { recursive: true });
  linkSync(oldBinary, join(dir, 'vibench'));
  return join(dir, 'vibench');
}

/** The variables of a session whose device runs from the Vibench home `binary` is the command line of. */
function inSession(url: string, binary: string): Record<string, string> {
  return { ...sessionEnv(url), VIBENCH_DEVICE_HOME: dirname(dirname(binary)) };
}
const UPGRADED = ['vibench', 'vibench.version'];

const listBin = (binary: string) => readdirSync(dirname(binary)).sort();

beforeAll(() => {
  if (SKIPPED) return;
  oldBinary = build(join(work.path, 'old/vibench'));
  newBinary = build(join(work.path, 'new/vibench'), newer);
  oldSha = sha(oldBinary);
  newSha = sha(newBinary);
}, 60_000);

describe('the compiled binary', () => {
  test('installed binary previews without creating run/ and refuses piped full removal', async () => {
    const home = realpathSync(work.path);
    const root = join(home, '.vibench');
    const env = { HOME: home, ...fakeLaunchctlEnv(home), VIBENCH_HOME: join(home, 'wrong') };
    installFake(root, buildPackage(join(home, 'fake'), { version: '1.0.0', migrations: 1 }));
    const binary = join(root, 'bin/vibench');
    cpSync(oldBinary, binary);
    const before = readdirSync(root).sort();
    const preview = await run(['uninstall', '--full', '--dry-run'], env, binary);
    expect(preview.stderr).toBe('');
    expect(preview.stdout).toContain(root);
    const refused = await run(['uninstall', '--full'], env, binary);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('终端');
    expect(readdirSync(root).sort()).toEqual(before);
  });
  // The Server runs `start` and `cancel` with bin/vibench, launchd `run` with versions/<version>/bin/vibench; what they do
  // is in admin/updater.test.ts and updater-process.test.ts.
  test('the updater: start, run and cancel are in it, and it takes the installation it is part of for its own', async () => {
    const root = realpathSync(mkdtempSync(join(work.path, 'updater-')));
    const home = join(root, 'h');
    const packages = join(root, 'p');
    installFake(home, buildPackage(packages, { version: '1.3.1', migrations: 2 }));
    const binary = join(home, 'bin/vibench');
    for (const file of [binary, join(home, 'versions/1.3.1/bin/vibench')]) {
      rmSync(file);
      linkSync(oldBinary, file);
    }
    const site = releaseSite();
    site.offer(buildPackage(packages, { version: '1.4.0', migrations: 2 }));
    writeTestConfig(home, [1, 2], { 'update.manifest_url': `${site.url}release.json` });
    const supervise = join(import.meta.dirname, 'admin/support/supervise.ts');
    const env: Record<string, string> = {
      ...{ HOME: root, PATH: process.env.PATH!, VIBENCH_HOME: home },
      ...{ FAKE_LAUNCHCTL_RUNS: `${process.execPath} ${supervise}`, ...fakeLaunchctlEnv(root) },
    };
    const paths = adminPaths(home);
    const update = async (...args: string[]) => JSON.parse((await run(['__update', ...args], env, binary)).stdout);
    const until = (state: string) => waitFor(async () => readUpdate(paths)?.state === state, 15, 20);
    try {
      expect(await run(['__update', 'probe'], env, binary)).toEqual({ code: 0, stdout: '', stderr: '' });
      expect(await update('start', 'download', '--expect', '1.4.0')).toMatchObject({ ok: true });
      // The package is signed by nobody.
      expect(await until('failed')).toBe(true);
      expect(readUpdate(paths)?.failure?.code).toBe('verify');
      expect(await waitFor(async () => !lockHeld(paths), 5, 20)).toBe(true);
      site.answer = () => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new Uint8Array(1)) }));
      expect(await update('start', 'download', '--expect', '1.4.0')).toMatchObject({ ok: true });
      expect(await update('cancel')).toEqual({ ok: true });
      expect(readUpdate(paths)?.state).toBe('cancelled');
    } finally {
      await update('cancel');
      Bun.spawnSync([env.VIBENCH_LAUNCHCTL!, 'bootout', 'gui/1/com.vibench.updater'], { env });
      site.stop();
    }
  }, 40_000);
  test('in a fresh HOME outside a session: only usable in a session vibench started', async () => {
    const home = tempDir('vibench-cli-home-');
    try {
      const r = await run(['issue'], { HOME: home.path }, oldBinary);
      expect(r.code).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain('这个命令只能在 Vibench 启动的会话里使用');
      expect(readdirSync(home.path)).toEqual([]);
    } finally {
      home.remove();
    }
  });

  test('命令行客户端用编译出的二进制登录、读概况并生成指向自身的 skill', async () => {
    const server = fakeServer();
    const env = { HOME: work.path, VIBENCH_CONFIG_DIR: join(work.path, 'client-config'), VIBENCH_SERVER: server.url };
    try {
      expect(await run(['login', '--name', 'binary'], env, oldBinary)).toMatchObject({ code: 0, stderr: '' });
      const result = await run(['overview'], env, oldBinary);
      expect(result).toMatchObject({ code: 0, stderr: '' });
      expect(result.stdout).toContain('Example');
      expect(result.stdout).toContain('Rewrite the login page');
      expect((await run(['skill'], env, oldBinary)).stdout).toContain(realpathSync(oldBinary) + ' whoami');
    } finally {
      server.stop();
    }
  });

  test('--version', async () => {
    expect((await run(['--version'], {}, oldBinary)).stdout).toBe(current + '\n');
    expect((await run(['--version'], {}, newBinary)).stdout).toBe(newer + '\n');
  });

  test('a management command inside a session: refused before anything is read or sent (spec C5)', async () => {
    const server = fakeServer();
    const home = tempDir('vibench-cli-home-');
    try {
      const r = await run(
        ['upgrade', '--from', 'x.tar.gz', '--yes'],
        { ...sessionEnv(server.url), HOME: home.path },
        oldBinary,
      );
      expect(r).toEqual({ code: 1, stdout: '', stderr: `vibench：${SESSION_REFUSAL}\n` });
      expect(readdirSync(home.path)).toEqual([]);
      expect(server.requests).toEqual([]);
    } finally {
      server.stop();
      home.remove();
    }
  });
});

// First executions of downloaded binaries compete for macOS executable scanning. Keep downloads
// sequential: each child has a real 10-second --version deadline, independent of the test timeout.
describe('upgrading', () => {
  test('a newer version on the server replaces the binary, which then runs the command once', async () => {
    const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(newBinary), version: newer } });
    const proxy = await recordingProxy();
    const binary = installedOld('upgrade');
    try {
      const env = {
        ...inSession(server.url, binary),
        HTTP_PROXY: proxy.url,
        HTTPS_PROXY: proxy.url,
        http_proxy: proxy.url,
        NO_PROXY: '',
        no_proxy: '',
      };
      const r = await run(['issue'], env, binary);
      expect(r).toMatchObject({ code: 0, stderr: '' });
      expect(r.stdout.match(/^Issue #1 \(iss_01\): /gm)).toHaveLength(1);
      expect(sha(binary)).toBe(newSha);
      expect(statSync(binary).mode & 0o777).toBe(0o755);
      expect((await run(['--version'], {}, binary)).stdout).toBe(newer + '\n');
      expect(server.downloads).toBe(1);
      // The old binary asked once, the new one asked again and printed its answer.
      expect(server.requests.filter((q) => q.path === '/agent/v1/issue')).toHaveLength(2);
      expect(listBin(binary)).toEqual(UPGRADED);
      expect(readFileSync(`${binary}.version`, 'utf8')).toBe(newer + '\n');
      expect(proxy.connections).toEqual([]);

      const again = await run(['issue'], env, binary);
      expect(again).toMatchObject({ code: 0, stderr: '' });
      expect(server.downloads).toBe(1);
    } finally {
      server.stop();
      proxy.stop();
    }
  }, 30_000);

  test.each([
    [
      'report',
      (report: string) => [
        'report',
        '--development',
        'done',
        '--verification',
        'done',
        '--verdict',
        'pass',
        '--report',
        report,
        '--conclusion',
        '通过',
      ],
      '已收下',
      '/agent/v1/reports',
    ],
    [
      'comment',
      () => ['comment', '--issue', '2', '--text', '写给 #2'],
      'Comment added to #2.',
      '/agent/v1/issues/2/comments',
    ],
  ] as const)(
    '%s posts once and keeps the answer while upgrading for the next command',
    async (name, argsFor, said, path) => {
      const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(newBinary), version: newer } });
      const binary = installedOld(`${name}-once`);
      const report = join(work.path, `${name}-verification.md`);
      writeFileSync(report, '# Verification\n');
      try {
        const r = await run([...argsFor(report)], inSession(server.url, binary), binary);
        expect(r).toMatchObject({ code: 0, stderr: '' });
        expect(r.stdout.match(new RegExp(said.replace(/\./g, '\\.'), 'g'))).toHaveLength(1);
        expect(server.requests.filter((q) => q.method === 'POST')).toHaveLength(1);
        expect(server.requests.filter((q) => q.path === path)).toHaveLength(1);
        expect(server.downloads).toBe(1);
        expect(sha(binary)).toBe(newSha);
      } finally {
        server.stop();
      }
    },
    30_000,
  );

  test('retired commands never request or upgrade the compiled binary', async () => {
    const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(newBinary), version: newer } });
    const binary = installedOld('retired');
    try {
      const r = await run(['handoff'], inSession(server.url, binary), binary);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('这条命令已停用');
      expect(server.requests).toEqual([]);
      expect(sha(binary)).toBe(oldSha);
    } finally {
      server.stop();
    }
  }, 30_000);

  test('the version is the one next to the binary: a build without it compiled in becomes it, and --version says so', async () => {
    // The same bytes as the device's own binary, as a release labels them: only <binary>.version says the version.
    const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(oldBinary), version: newer } });
    const binary = installedOld('sidecar');
    try {
      const first = await run(['sessions'], inSession(server.url, binary), binary);
      expect(first).toMatchObject({ code: 0, stderr: '' });
      expect(sha(binary)).toBe(oldSha);
      expect(readFileSync(`${binary}.version`, 'utf8')).toBe(newer + '\n');
      expect((await run(['--version'], {}, binary)).stdout).toBe(newer + '\n');
      expect(server.downloads).toBe(1);
      expect(await run(['sessions'], inSession(server.url, binary), binary)).toMatchObject({ code: 0, stderr: '' });
      expect(server.downloads).toBe(1);
    } finally {
      server.stop();
    }
  }, 30_000);

  test('a download that says another version than the server advertised: warned once, not downloaded on every run', async () => {
    const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(newBinary), version: newest } });
    const binary = installedOld('mismatch');
    try {
      const first = await run(['issue'], inSession(server.url, binary), binary);
      expect(first.code).toBe(0);
      expect(first.stdout).toStartWith('Issue #1 (iss_01): ');
      expect(first.stderr).toContain(`没能升级到 ${newer}`);
      expect(sha(binary)).toBe(oldSha);
      const second = await run(['issue'], inSession(server.url, binary), binary);
      expect(second).toMatchObject({ code: 0, stderr: '' });
      expect(server.downloads).toBe(1);
      expect(listBin(binary)).toEqual(['.vibench-update.json', 'vibench']);
    } finally {
      server.stop();
    }
  }, 30_000);
});

// KI-94: a session that writes out another home's command line, say ~/.vibench/bin/vibench of live in a dev or
// stack session, gets its reads as usual but never replaces that binary with its own server's version.
describe.concurrent("only the command line of the session's own device replaces itself", () => {
  const usage = ['no-such-command'];

  test("another home's command line: reads as usual, not replaced, one line on stderr", async () => {
    const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(newBinary), version: newer } });
    const production = installedOld('ki94-production');
    const device = installedOld('ki94-dev');
    try {
      const env = inSession(server.url, device);
      const r = await run(['issue'], env, production);
      expect(r.code).toBe(0);
      expect(r.stdout).toStartWith('Issue #1 (iss_01): ');
      // The binary names itself with its directory's links followed (/private/var/folders for /var/folders).
      expect(r.stderr).toStartWith('vibench：/');
      expect(r.stderr).toEndWith(
        `/ki94-production/bin/vibench 不是这个会话所在设备的命令行（${device}），不替换它（Server 的版本是 ${newer}）；请用会话说明里的路径\n`,
      );
      expect(r.stderr.split('\n')).toHaveLength(2);
      // A usage error does not ask for the version: nothing would come of it.
      expect((await run(usage, env, production)).code).toBe(2);
      expect(server.requests.map((q) => q.path)).toEqual(['/agent/v1/issue']);
      expect(server.downloads).toBe(0);
      expect(sha(production)).toBe(oldSha);
      expect(listBin(production)).toEqual(['vibench']);
    } finally {
      server.stop();
    }
  }, 30_000);

  test('a session without VIBENCH_DEVICE_HOME (its Dispatcher predates it): reads as usual, not replaced, nothing said', async () => {
    const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(newBinary), version: newer } });
    const binary = installedOld('ki94-unknown');
    try {
      expect(await run(['issue'], sessionEnv(server.url), binary)).toMatchObject({ code: 0, stderr: '' });
      expect((await run(usage, sessionEnv(server.url), binary)).code).toBe(2);
      expect(server.requests.map((q) => q.path)).toEqual(['/agent/v1/issue']);
      expect(server.downloads).toBe(0);
      expect(sha(binary)).toBe(oldSha);
      expect(listBin(binary)).toEqual(['vibench']);
    } finally {
      server.stop();
    }
  }, 30_000);
});

// The arguments of a newer version on a device whose command line is older (KI-100): this version
// cannot parse them, so the binary asks the server which version it hands out, upgrades, and runs
// the same arguments with the new one. It had sent nothing before, so even a report goes once.
describe('arguments only a newer version knows', () => {
  const unknownCommand = 'vibench：不认识的命令 no-such-command\n运行 vibench --help 查看用法。\n';
  const report = [
    'report',
    '--development',
    'done',
    '--verification',
    'none',
    '--conclusion',
    '完成',
    '--next-option',
    'x',
  ];
  const asked = (server: ReturnType<typeof fakeServer>) => server.requests.map((q) => `${q.method} ${q.path}`);

  test('a new command: upgraded, then the new version runs it with the same arguments', async () => {
    const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(newBinary), version: newer } });
    const proxy = await recordingProxy();
    const binary = installedOld('next-command');
    try {
      const env = {
        ...inSession(server.url, binary),
        HTTP_PROXY: proxy.url,
        http_proxy: proxy.url,
        NO_PROXY: '',
        no_proxy: '',
      };
      const r = await run(['next-command'], env, binary);
      expect(r).toMatchObject({ code: 0, stderr: '' });
      expect(r.stdout).toStartWith('Issue #1 [');
      expect(sha(binary)).toBe(newSha);
      // The old one asked only for the version; the new one ran the command.
      expect(asked(server)).toEqual(['GET /agent/v1/issues', 'GET /cli/download/darwin-arm64', 'GET /agent/v1/issues']);
      expect(proxy.connections).toEqual([]);
      expect(r.stdout).toBe((await run(['issues'], inSession(server.url, binary), binary)).stdout);
    } finally {
      server.stop();
      proxy.stop();
    }
  }, 30_000);

  test('report with a new option: staged once, by the new version', async () => {
    const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(newBinary), version: newer } });
    const binary = installedOld('next-option');
    try {
      const r = await run(report, inSession(server.url, binary), binary);
      expect(r).toMatchObject({ code: 0, stderr: '' });
      expect(r.stdout.match(/已收下/g)).toHaveLength(1);
      // Nothing was staged before the upgrade: the only POST comes after the download.
      expect(asked(server)).toEqual([
        'GET /agent/v1/issues',
        'GET /cli/download/darwin-arm64',
        'POST /agent/v1/reports',
      ]);
      expect(server.reports).toHaveLength(1);
      expect(server.reports[0]!.fields.manifest).toContain('"conclusion":"完成"');
      expect(sha(binary)).toBe(newSha);
    } finally {
      server.stop();
    }
  }, 30_000);

  test('unknown to the newer version too: run once more, then the usage error', async () => {
    const server = fakeServer({ cliVersion: newer, download: { bytes: readFileSync(newBinary), version: newer } });
    const binary = installedOld('unknown-to-both');
    try {
      expect(await run(['no-such-command'], inSession(server.url, binary), binary)).toEqual({
        code: 2,
        stdout: '',
        stderr: unknownCommand,
      });
      expect(sha(binary)).toBe(newSha);
      // One check by each version, one download: the new one has the server's version and does not download again.
      expect(asked(server)).toEqual(['GET /agent/v1/issues', 'GET /cli/download/darwin-arm64', 'GET /agent/v1/issues']);
    } finally {
      server.stop();
    }
  }, 30_000);

  test('nothing newer on the server: one version check, then the usage error as before, nothing staged', async () => {
    const server = fakeServer({ cliVersion: current, download: { bytes: readFileSync(newBinary), version: newer } });
    const binary = installedOld('nothing-newer');
    try {
      expect(await run(['no-such-command'], inSession(server.url, binary), binary)).toEqual({
        code: 2,
        stdout: '',
        stderr: unknownCommand,
      });
      expect(asked(server)).toEqual(['GET /agent/v1/issues']);
      expect(await run(report, inSession(server.url, binary), binary)).toEqual({
        code: 2,
        stdout: '',
        stderr: 'vibench：不认识的选项 --next-option\n运行 vibench --help 查看用法。\n',
      });
      expect(asked(server)).toEqual(['GET /agent/v1/issues', 'GET /agent/v1/issues']);
      expect(server.reports).toEqual([]);
      expect(sha(binary)).toBe(oldSha);
      expect(listBin(binary)).toEqual(['vibench']);
    } finally {
      server.stop();
    }
  }, 30_000);

  test('outside a session, the default installation gives commands independent of PATH', async () => {
    const binary = installedOld('default/.vibench');
    const HOME = realpathSync(join(work.path, 'default'));
    const help = await run(['help', '--all'], { HOME }, binary);
    expect(help.stdout).toContain('~/.vibench/bin/vibench setup');
    expect(help.stdout).toContain('~/.vibench/bin/vibench upgrade --recover');
    expect(help.stdout).toContain('~/.vibench/bin/vibench login');
  });

  test('no version to be had (outside a session, server down, no answer in time): the usage error as before, soon', async () => {
    const hanging = fakeServer({
      cliVersion: newer,
      hang: true,
      download: { bytes: readFileSync(newBinary), version: newer },
    });
    const binary = installedOld('no-version');
    try {
      for (const env of [{}, inSession('http://127.0.0.1:1', binary), inSession(hanging.url, binary)]) {
        const started = Date.now();
        const stderr = 'VIBENCH_SESSION' in env ? unknownCommand : unknownCommand.replace('vibench --help', `'${realpathSync(binary)}' --help`);
        expect(await run(['no-such-command'], env, binary)).toEqual({ code: 2, stdout: '', stderr });
        expect(Date.now() - started).toBeLessThan(VERSION_CHECK_TIMEOUT_MS + 2_000);
      }
      expect(asked(hanging)).toEqual(['GET /agent/v1/issues']);
      expect(sha(binary)).toBe(oldSha);
      expect(listBin(binary)).toEqual(['vibench']);
    } finally {
      hanging.stop();
    }
  }, 30_000);
});

describe('install-local', () => {
  function install(env: Record<string, string>, source = oldBinary) {
    const child = Bun.spawnSync([process.execPath, join(PACKAGE, 'scripts/install-local.ts'), source], {
      // No transpiler cache: Bun keeps it in $HOME/Library/Caches/bun, and these cases list what HOME holds.
      env: {
        PATH: process.env.PATH,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        VIBENCH_CONFIG_DIR: join(env.HOME!, '.config/vibench'),
        ...env,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
  }

  test('installs the binary as ~/.vibench.dev/bin/vibench of the given HOME, not into ~/.vibench', async () => {
    const home = tempDir('vibench-cli-install-');
    try {
      const r = install({ HOME: home.path });
      expect(r.code).toBe(0);
      const target = join(home.path, '.vibench.dev/bin/vibench');
      expect(r.stdout).toContain(target);
      expect(sha(target)).toBe(oldSha);
      expect(statSync(target).mode & 0o777).toBe(0o755);
      expect((await run(['--version'], {}, target)).stdout).toBe(current + '\n');
      expect(readdirSync(join(home.path, '.vibench.dev/bin'))).toEqual(['vibench']);
      expect(readdirSync(home.path)).toEqual(['.vibench.dev']);
    } finally {
      home.remove();
    }
  }, 30_000);

  test('VIBENCH_HOME chooses the home, absolute or under ~/', () => {
    const home = tempDir('vibench-cli-install-');
    try {
      // A small script, not the 60 MB binary: the copy each install makes waits for XProtect on its first run.
      const script = join(home.path, 'script');
      writeFileSync(script, '#!/bin/sh\necho 0.9.0\n', { mode: 0o755 });
      for (const [value, root] of [
        [join(home.path, 'absolute'), join(home.path, 'absolute')],
        ['~/tilde', join(home.path, 'tilde')],
      ]) {
        const r = install({ HOME: home.path, VIBENCH_HOME: value! }, script);
        expect(r.code).toBe(0);
        expect(r.stdout).toBe(`installed ${join(root!, 'bin/vibench')}: 0.9.0\n`);
      }
      expect(readdirSync(home.path).sort()).toEqual(['absolute', 'script', 'tilde']);
    } finally {
      home.remove();
    }
  });

  test('refuses the production home, and a relative VIBENCH_HOME, before anything else', () => {
    const home = tempDir('vibench-cli-install-');
    try {
      // The real production home, so the source does not exist: whatever the order of the checks, nothing
      // could be copied there. The guard has to answer before the missing source does.
      const missing = join(home.path, 'missing');
      const refused = install({ HOME: home.path, VIBENCH_HOME: productionHome() }, missing);
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain(`refusing to use ${productionHome()} as the Vibench home`);
      expect(refused.stderr).not.toContain('does not exist');
      const relative = install({ HOME: home.path, VIBENCH_HOME: '.vibench' }, missing);
      expect(relative.code).toBe(1);
      expect(relative.stderr).toContain('VIBENCH_HOME must be an absolute path');
      expect(readdirSync(home.path)).toEqual([]);
    } finally {
      home.remove();
    }
  });
});
