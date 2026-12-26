import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from '@vibench/test-kit';
import { loadConfig } from '../src/config.ts';
import { SECRET, type TestServer, startSession, startTestServer } from './support/harness.ts';

// The agents' command line is handed out like the dispatcher (kb/plans/2026-10-23-session-naming-and-acceptance/agent-cli-and-summary.md,
// PRD 验收标准 1): GET /cli/download/darwin-arm64 serves the binary with its checksum, and the install
// script of a new device puts it at ~/.vibench/bin/vibench after the dispatcher. A device paired before
// the command line existed gets it with `install.sh --cli-only`. Both go under $VIBENCH_HOME instead when
// it is set (kb/plans/2026-11-13-release-install/vibench-home.md), and the dispatcher's pair and service install
// run with it.

const CLI_VERSION: string = JSON.parse(
  readFileSync(new URL('../../cli/package.json', import.meta.url), 'utf8'),
).version;
const DISPATCHER_VERSION: string = JSON.parse(
  readFileSync(new URL('../../dispatcher/package.json', import.meta.url), 'utf8'),
).version;
const CLI_BYTES = '#!/bin/sh\necho 0.1.0\n';
/** Notes each call: the VIBENCH_HOME it runs with, then its arguments. */
const DISPATCHER_BYTES =
  '#!/bin/sh\nprintf \'VIBENCH_HOME=%s %s\\n\' "${VIBENCH_HOME-unset}" "$*" >> "$HOME/dispatcher-calls"\n';
const DARWIN_ARM64 = process.platform === 'darwin' && process.arch === 'arm64';

/** Shared by the file, driven by the environment: every new executable costs a malware scan on its first run. */
let tools: string;
beforeAll(() => {
  tools = mkdtempSync(join(tmpdir(), 'vibench-cli-tools-'));
  binary(
    tools,
    'curl',
    '#!/bin/sh\nfor arg in "$@"; do case "$arg" in http*) printf \'%s\\n\' "$arg" >> "$HOME/curl-urls";; esac; done\nexec /usr/bin/curl "$@"\n',
  );
  binary(tools, 'sw_vers', '#!/bin/sh\n[ "$MACOS" != fail ] || exit 1\nprintf \'%s\\n\' "$MACOS"\n');
});
afterAll(() => rmSync(tools, { recursive: true, force: true }));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-cli-install-'));
  dirs.push(dir);
  return dir;
}

function sha256(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A file standing in for a compiled binary. */
function binary(dir: string, name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content, { mode: 0o755 });
  return path;
}

describe('GET /cli/download/darwin-arm64', () => {
  it('不用登录；返回 VIBENCH_CLI_BINARY 那个文件，带它的 sha256 和 apps/cli/package.json 的版本', async () => {
    const dir = temp();
    const server = await startTestServer({ cliBinary: binary(dir, 'vibench', CLI_BYTES) });
    const response = await fetch(`${server.url}/cli/download/darwin-arm64`);
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.toString()).toBe(CLI_BYTES);
    expect(response.headers.get('content-type')).toBe('application/octet-stream');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-vibench-sha256')).toBe(sha256(bytes));
    expect(response.headers.get('x-vibench-cli-version')).toBe(CLI_VERSION);
  });

  it('文件不存在：404 cli_binary_missing', async () => {
    const server = await startTestServer({ cliBinary: join(temp(), 'missing') });
    const response = await fetch(`${server.url}/cli/download/darwin-arm64`);
    expect(response.status).toBe(404);
    expect(((await response.json()) as any).error.code).toBe('cli_binary_missing');
  });

  it('读不到 CLI 的版本号：下载报 CLI 不可用，/agent/v1 的响应不带 X-Vibench-Cli-Version', async () => {
    const dir = temp();
    const server = await startTestServer({
      cliBinary: binary(dir, 'vibench', CLI_BYTES),
      cliPackage: join(dir, 'no-package.json'),
    });
    const response = await fetch(`${server.url}/cli/download/darwin-arm64`);
    expect(response.status).toBe(404);
    expect(((await response.json()) as any).error.code).toBe('cli_unavailable');

    const { sessionId } = await startSession(server);
    const auth = credential(sessionId);
    const agent = await fetch(`${server.url}/agent/v1/issue`, {
      headers: { 'X-Vibench-Session': sessionId, Authorization: `Bearer ${auth}` },
    });
    expect(agent.status).toBe(200);
    expect(agent.headers.has('x-vibench-cli-version')).toBe(false);
  });

  it('VIBENCH_CLI_BINARY 是配置项', () => {
    expect(
      loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET, VIBENCH_CLI_BINARY: '/opt/vibench/cli/vibench' }).cliBinary,
    ).toBe('/opt/vibench/cli/vibench');
    expect(loadConfig({ VIBENCH_DISPATCHER_SECRET: SECRET }).cliBinary).toBeUndefined();
  });
});

/** The spec's credential, worked out here without the server's code. */
function credential(sessionId: string): string {
  return createHmac('sha256', SECRET).update(`vibench-cli:${sessionId}`).digest('base64url');
}

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Not spawnSync: the test server answers curl from this same process. */
function sh(script: string, args: string[], env: Record<string, string>): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-s', '--', ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(script);
  });
}

interface Machine {
  home: string;
  /** Before the shared tools on its PATH; made by the test that puts one there. */
  bin: string;
  run(...args: string[]): Promise<Ran>;
  /** The URLs curl was asked for, in order. */
  downloads(): string[];
}

/**
 * A new Mac: an empty HOME, the system tools, macOS 15.0 unless `env.MACOS` says otherwise (`fail`: sw_vers does not
 * answer), and a curl that notes what it was asked for. The script runs the way the pairing command runs it:
 * `curl … | sh -s -- <code>`.
 */
function machine(server: TestServer, script: string, env: Record<string, string> = {}): Machine {
  const home = temp();
  const bin = join(home, 'tools');
  return {
    home,
    bin,
    run: (...args) => sh(script, args, { HOME: home, PATH: `${bin}:${tools}:/usr/bin:/bin:/usr/sbin:/sbin`, MACOS: '15.0', ...env }),
    downloads: () =>
      existsSync(join(home, 'curl-urls')) ? readFileSync(join(home, 'curl-urls'), 'utf8').trim().split('\n') : [],
  };
}

async function installScript(server: TestServer): Promise<string> {
  // The script names the server by its public address, which a test server only knows once it listens.
  server.runtime.config.publicUrl = server.url;
  const response = await fetch(`${server.url}/dispatcher/install.sh`);
  expect(response.status).toBe(200);
  return response.text();
}

describe.skipIf(!DARWIN_ARM64)('安装脚本', () => {
  async function serving(cli: string | null) {
    const dir = temp();
    return startTestServer({
      dispatcherBinary: binary(dir, 'vibench-dispatcher', DISPATCHER_BYTES),
      cliBinary: cli === null ? join(dir, 'missing') : binary(dir, 'vibench', cli),
    });
  }

  it('配对新设备：先下载 Dispatcher，再下载 CLI，校验后放到 ~/.vibench/bin/vibench（0755），然后配对、装服务', async () => {
    const server = await serving(CLI_BYTES);
    const mac = machine(server, await installScript(server));
    const result = await mac.run('ABCD-EFGH');
    expect(result.status, result.stderr).toBe(0);

    expect(mac.downloads()).toEqual([
      `${server.url}/dispatcher/download/darwin-arm64`,
      `${server.url}/cli/download/darwin-arm64`,
    ]);
    const cli = join(mac.home, '.vibench/bin/vibench');
    expect(readFileSync(cli, 'utf8')).toBe(CLI_BYTES);
    expect(statSync(cli).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench-dispatcher'), 'utf8')).toBe(DISPATCHER_BYTES);
    expect(readFileSync(join(mac.home, 'dispatcher-calls'), 'utf8').trim().split('\n')).toEqual([
      `VIBENCH_HOME=${mac.home}/.vibench pair --server ${server.url} --code ABCD-EFGH`,
      `VIBENCH_HOME=${mac.home}/.vibench service install`,
    ]);
    expect(result.stdout).toContain(`${mac.home}/.vibench/logs/dispatcher.stderr.log`);
  });

  it.each([
    ['14.8.3', 'Vibench requires macOS 15 or later; this Mac runs macOS 14.8.3'],
    ['9.0', 'Vibench requires macOS 15 or later; this Mac runs macOS 9.0'],
    ['fail', 'Vibench requires macOS 15 or later; could not read the version of this Mac (sw_vers -productVersion: "")'],
    ['v27', 'Vibench requires macOS 15 or later; could not read the version of this Mac (sw_vers -productVersion: "v27")'],
  ])('macOS %s：配对和 --cli-only 都拒绝，什么都不下载，已装的不动', async (macos, message) => {
    const server = await serving(CLI_BYTES);
    const mac = machine(server, await installScript(server), { MACOS: macos });
    for (const arg of ['ABCD-EFGH', '--cli-only']) {
      const result = await mac.run(arg);
      expect(result).toEqual({ status: 1, stdout: '', stderr: `${message}\n` });
      expect(existsSync(join(mac.home, '.vibench'))).toBe(false);
    }
    mkdirSync(join(mac.home, '.vibench/bin'), { recursive: true });
    writeFileSync(join(mac.home, '.vibench/bin/vibench'), 'old cli', { mode: 0o755 });
    expect((await mac.run('--cli-only')).status).toBe(1);
    expect(readdirSync(join(mac.home, '.vibench/bin'))).toEqual(['vibench']);
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench'), 'utf8')).toBe('old cli');
    expect(mac.downloads()).toEqual([]);
  });

  it.each(['15', '15.8.3', '27.3.2'])('macOS %s：照常安装', async (macos) => {
    const server = await serving(CLI_BYTES);
    const mac = machine(server, await installScript(server), { MACOS: macos });
    const result = await mac.run('--cli-only');
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench'), 'utf8')).toBe(CLI_BYTES);
  });

  it('设了 VIBENCH_HOME：Dispatcher 和 CLI 装在它的 bin 下，pair、service install 带着它，$HOME/.vibench 不建', async () => {
    const server = await serving(CLI_BYTES);
    const root = join(temp(), 'vibench home');
    const mac = machine(server, await installScript(server), { VIBENCH_HOME: root });
    const result = await mac.run('ABCD-EFGH');
    expect(result.status, result.stderr).toBe(0);

    expect(readFileSync(join(root, 'bin/vibench'), 'utf8')).toBe(CLI_BYTES);
    expect(statSync(join(root, 'bin/vibench')).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(root, 'bin/vibench-dispatcher'), 'utf8')).toBe(DISPATCHER_BYTES);
    expect(statSync(root).mode & 0o777).toBe(0o700);
    expect(existsSync(join(mac.home, '.vibench'))).toBe(false);
    expect(readFileSync(join(mac.home, 'dispatcher-calls'), 'utf8').trim().split('\n')).toEqual([
      `VIBENCH_HOME=${root} pair --server ${server.url} --code ABCD-EFGH`,
      `VIBENCH_HOME=${root} service install`,
    ]);
    expect(result.stdout).toContain(`${root}/logs/dispatcher.stderr.log`);
  });

  it('VIBENCH_HOME 以 ~/ 开头：按 HOME 展开，传给 Dispatcher 的是绝对路径', async () => {
    const server = await serving(CLI_BYTES);
    const mac = machine(server, await installScript(server), { VIBENCH_HOME: '~/.vibench.dev' });
    const result = await mac.run('ABCD-EFGH');
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(mac.home, '.vibench.dev/bin/vibench'), 'utf8')).toBe(CLI_BYTES);
    expect(readFileSync(join(mac.home, 'dispatcher-calls'), 'utf8')).toContain(
      `VIBENCH_HOME=${mac.home}/.vibench.dev service install`,
    );
  });

  it.each(['vibench', './vibench', '~', '~other/.vibench'])('VIBENCH_HOME=%s 不是绝对路径：非零退出，什么都不下载、不建', async (value) => {
    const server = await serving(CLI_BYTES);
    const mac = machine(server, await installScript(server), { VIBENCH_HOME: value });
    const result = await mac.run('ABCD-EFGH');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('VIBENCH_HOME');
    expect(mac.downloads()).toEqual([]);
    expect(existsSync(join(mac.home, 'dispatcher-calls'))).toBe(false);
  });

  it('两个二进制旁边各写一个 .version：内容是下载响应头里的版本（安装版的 VIBENCH_VERSION）', async () => {
    const server = await serving(CLI_BYTES);
    const script = await installScript(server);
    server.runtime.config.version = '0.16.0-local.202611131200';
    const mac = machine(server, script);
    const result = await mac.run('ABCD-EFGH');
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench-dispatcher.version'), 'utf8')).toBe('0.16.0-local.202611131200\n');
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench.version'), 'utf8')).toBe('0.16.0-local.202611131200\n');
    expect(readdirSync(join(mac.home, '.vibench/bin')).sort()).toEqual([
      'vibench',
      'vibench-dispatcher',
      'vibench-dispatcher.version',
      'vibench.version',
    ]);
  });

  it('checkout 里的 Server：.version 是各自 package.json 的版本', async () => {
    const server = await serving(CLI_BYTES);
    const mac = machine(server, await installScript(server));
    expect((await mac.run('ABCD-EFGH')).status).toBe(0);
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench-dispatcher.version'), 'utf8')).toBe(`${DISPATCHER_VERSION}\n`);
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench.version'), 'utf8')).toBe(`${CLI_VERSION}\n`);
  });

  it('响应头不像版本号：不写，旧的 .version 删掉（二进制回到自己编译时的版本）', async () => {
    const server = await serving(CLI_BYTES);
    const script = await installScript(server);
    server.runtime.config.version = 'bad;value';
    const mac = machine(server, script);
    mkdirSync(join(mac.home, '.vibench/bin'), { recursive: true });
    writeFileSync(join(mac.home, '.vibench/bin/vibench.version'), '0.15.0\n');
    writeFileSync(join(mac.home, '.vibench/bin/vibench-dispatcher.version'), '0.15.0\n');
    expect((await mac.run('ABCD-EFGH')).status).toBe(0);
    expect(existsSync(join(mac.home, '.vibench/bin/vibench.version'))).toBe(false);
    expect(existsSync(join(mac.home, '.vibench/bin/vibench-dispatcher.version'))).toBe(false);
  });

  it('--cli-only 也写 vibench.version，不碰 Dispatcher 的', async () => {
    const server = await serving(CLI_BYTES);
    const script = await installScript(server);
    server.runtime.config.version = '0.16.0';
    const mac = machine(server, script);
    expect((await mac.run('--cli-only')).status).toBe(0);
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench.version'), 'utf8')).toBe('0.16.0\n');
    expect(existsSync(join(mac.home, '.vibench/bin/vibench-dispatcher.version'))).toBe(false);
  });

  it('Server 没有 CLI：Dispatcher 照样装好、配对，CLI 不装，提示怎么补装', async () => {
    const server = await serving(null);
    const mac = machine(server, await installScript(server));
    const result = await mac.run('ABCD-EFGH');
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(mac.home, '.vibench/bin/vibench'))).toBe(false);
    expect(readFileSync(join(mac.home, 'dispatcher-calls'), 'utf8')).toContain('service install');
    expect(result.stderr).toContain('--cli-only');
  });

  it('CLI 的 sha256 对不上：不替换已有的 CLI，Dispatcher 照样装好', async () => {
    const server = await serving(CLI_BYTES);
    const mac = machine(server, await installScript(server));
    mkdirSync(join(mac.home, '.vibench/bin'), { recursive: true });
    writeFileSync(join(mac.home, '.vibench/bin/vibench'), 'old cli', { mode: 0o755 });
    mkdirSync(mac.bin);
    // shasum reports something else for the command line's download only.
    binary(
      mac.bin,
      'shasum',
      '#!/bin/sh\ncase "$3" in */vibench) echo "0000  $3";; *) exec /usr/bin/shasum "$@";; esac\n',
    );
    const result = await mac.run('ABCD-EFGH');
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench'), 'utf8')).toBe('old cli');
    expect(result.stderr).toMatch(/checksum/i);
    expect(readFileSync(join(mac.home, 'dispatcher-calls'), 'utf8')).toContain('service install');
  });

  it('--cli-only：已经配对的设备只装 CLI，不碰 Dispatcher、不配对', async () => {
    const server = await serving(CLI_BYTES);
    const mac = machine(server, await installScript(server));
    const result = await mac.run('--cli-only');
    expect(result.status, result.stderr).toBe(0);
    expect(mac.downloads()).toEqual([`${server.url}/cli/download/darwin-arm64`]);
    expect(readFileSync(join(mac.home, '.vibench/bin/vibench'), 'utf8')).toBe(CLI_BYTES);
    expect(statSync(join(mac.home, '.vibench/bin/vibench')).mode & 0o777).toBe(0o755);
    expect(existsSync(join(mac.home, '.vibench/bin/vibench-dispatcher'))).toBe(false);
    expect(existsSync(join(mac.home, 'dispatcher-calls'))).toBe(false);
  });

  it('--cli-only 也认 VIBENCH_HOME', async () => {
    const server = await serving(CLI_BYTES);
    const root = join(temp(), 'dev-home');
    const mac = machine(server, await installScript(server), { VIBENCH_HOME: root });
    const result = await mac.run('--cli-only');
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, 'bin/vibench'), 'utf8')).toBe(CLI_BYTES);
    expect(result.stdout).toContain(`${root}/bin/vibench`);
    expect(existsSync(join(mac.home, '.vibench'))).toBe(false);
  });

  it('--cli-only 下载失败：非零退出，什么都不装', async () => {
    const server = await serving(null);
    const mac = machine(server, await installScript(server));
    const result = await mac.run('--cli-only');
    expect(result.status).not.toBe(0);
    expect(existsSync(join(mac.home, '.vibench/bin/vibench'))).toBe(false);
  });
});
