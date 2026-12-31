import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from '@vibench/test-kit';
import { startTestServer } from './support/harness.ts';

// The install script on Linux and on a Mac with an Intel chip (kb/plans/2026-12-22-device-pack.md): the same script
// the host's own kind of Mac runs (cli-install.test.ts), here with stand-ins for what tells it the machine. The
// programs come from the host or, like from GitHub, from another address the host redirects to.

const VERSION = '1.3.0';
const CLI = 'the linux command line';
/** Notes each call: the VIBENCH_HOME it runs with, then its arguments. */
const DISPATCHER = '#!/bin/sh\nprintf \'VIBENCH_HOME=%s %s\\n\' "${VIBENCH_HOME-unset}" "$*" >> "$HOME/dispatcher-calls"\n';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Shared by the file, driven by the environment: every new executable costs a malware scan on its first run. */
let tools: string;
const TOOLS: Record<string, string> = {
  uname: 'case "$1" in -s) echo "${SYSTEM-Linux}";; -m) echo "${CHIP-x86_64}";; -r) echo "${KERNEL-6.8.0-134-generic}";; esac',
  id: 'case "$1" in -un) echo somebody;; *) echo "${USER_ID-1000}";; esac',
  getconf: '[ "${LIBC-glibc}" = glibc ] || { echo "getconf: GNU_LIBC_VERSION: unknown variable" >&2; exit 1; }; echo "glibc 2.39"',
  systemctl: `printf '%s %s\\n' "\${XDG_RUNTIME_DIR-unset}" "$*" >> "$HOME/systemctl-calls"
case "$*" in
  --version) [ "\${SYSTEMD-255}" != none ] || exit 127; echo "systemd \${SYSTEMD-255} (255.4)";;
  *) [ "\${MANAGER-running}" = running ] || { echo "Failed to connect to bus: No medium found" >&2; exit 1; };;
esac`,
  sha256sum: 'exec /usr/bin/shasum -a 256',
  // TRANSLATED: 1 in a terminal under Rosetta, 0 in one that is not; a Mac with an Intel chip knows no such name.
  sysctl: '[ "$*" = "-n sysctl.proc_translated" ] && [ -n "${TRANSLATED-}" ] || { echo "sysctl: unknown oid" >&2; exit 1; }; echo "$TRANSLATED"',
  sw_vers: 'echo "${MACOS-15.7.1}"',
  curl: 'for arg in "$@"; do case "$arg" in http*) printf \'%s\\n\' "$arg" >> "$HOME/curl-urls";; esac; done\nexec /usr/bin/curl "$@"',
};
beforeAll(() => {
  tools = mkdtempSync(join(tmpdir(), 'vibench-linux-tools-'));
  mkdirSync(join(tools, 'getent'));
  for (const [name, body] of Object.entries(TOOLS)) writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  writeFileSync(join(tools, 'getent/getent'), '#!/bin/sh\n', { mode: 0o755 });
  // With this one the script gets as far as looking for its tools without /usr/bin on its PATH.
  symlinkSync('/usr/bin/awk', join(tools, 'awk'));
});
afterAll(() => rmSync(tools, { recursive: true, force: true }));

const dirs: string[] = [];
const published: Server[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const server of published.splice(0)) server.close();
});
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-linux-install-'));
  dirs.push(dir);
  return dir;
}

type Files = Partial<Record<'dispatcher' | 'cli', string>>;
const PLATFORMS = ['darwin-x64', 'linux-x64', 'linux-arm64'];

/** Where the releases are, as the host redirects to it: /v<version>/<file>. It names a checksum of its own, too. */
async function release(files: Files): Promise<{ base: string; asked: string[] }> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url!);
    const name = /^\/v1\.3\.0\/vibench-(dispatcher|cli)-1\.3\.0-(?:darwin-x64|linux-x64|linux-arm64)$/.exec(request.url!)?.[1];
    const content = files[name as 'dispatcher' | 'cli'];
    response.writeHead(content === undefined ? 404 : 200, {
      'X-Vibench-Sha256': sha256(content ?? ''),
      'X-Vibench-Version': '9.9.9',
      'X-Vibench-Cli-Version': '9.9.9',
    });
    response.end(content);
  });
  published.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}

/**
 * A host: `local` has the programs itself, otherwise it is a stable release whose devices.json vouches for `released`.
 * `stable` without them: its package has no such list, as when GitHub builds the programs later.
 */
async function host(options: { local?: Files; released?: Files; base?: string; stable?: boolean } = {}) {
  const dir = temp();
  for (const platform of PLATFORMS) {
    mkdirSync(join(dir, platform));
    const { dispatcher, cli } = options.local ?? {};
    if (dispatcher !== undefined) writeFileSync(join(dir, platform, 'vibench-dispatcher'), dispatcher);
    if (cli !== undefined) writeFileSync(join(dir, platform, 'vibench'), cli);
  }
  if (options.released) {
    const { dispatcher = '', cli = '' } = options.released;
    const programs = { dispatcher: { sha256: sha256(dispatcher), size: 1 }, cli: { sha256: sha256(cli), size: 1 } };
    const platforms = Object.fromEntries(PLATFORMS.map((platform) => [platform, programs]));
    writeFileSync(join(dir, 'devices.json'), JSON.stringify({ schema: 1, platforms }));
  }
  const server = await startTestServer({
    version: VERSION,
    update: { channel: options.released || options.stable ? 'stable' : 'local', check: false, url: 'https://app.vibench.dev/release.json' },
    deviceBinariesDir: dir,
    // Never serve the checkout's compiled binaries for the host platform.
    cliBinary: join(dir, 'vibench'),
    dispatcherBinary: join(dir, 'vibench-dispatcher'),
    devicesManifest: join(dir, 'devices.json'),
    deviceDownloadBase: options.base ?? 'https://downloads.invalid',
  });
  // The script names the server by its public address, which a test server only knows once it listens.
  server.runtime.config.publicUrl = server.url;
  const script = await (await fetch(`${server.url}/dispatcher/install.sh`)).text();
  return { url: server.url, script };
}

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** A machine with an empty HOME; `env` drives the stand-ins. The script runs as `curl … | sh -s -- <code>` runs it. */
function machine(script: string, env: Record<string, string> = {}, path = `${tools}:${tools}/getent:/usr/bin:/bin`) {
  const home = temp();
  const lines = (name: string) =>
    existsSync(join(home, name)) ? readFileSync(join(home, name), 'utf8').trim().split('\n') : [];
  return {
    home,
    root: join(home, '.vibench'),
    downloads: () => lines('curl-urls'),
    dispatcherCalls: () => lines('dispatcher-calls'),
    systemctlCalls: () => lines('systemctl-calls'),
    /** Not spawnSync: the test server answers curl from this same process. */
    run: (...args: string[]): Promise<Ran> =>
      new Promise((resolve, reject) => {
        const child = spawn('/bin/sh', ['-s', '--', ...args], { env: { HOME: home, PATH: path, ...env } });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => (stdout += chunk));
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.on('error', reject);
        child.on('close', (status) => resolve({ status, stdout, stderr }));
        child.stdin.end(script);
      }),
  };
}

const BOTH: Files = { dispatcher: DISPATCHER, cli: CLI };

describe('安装脚本，Linux', () => {
  it.each([
    ['x86_64', 'linux-x64'],
    ['aarch64', 'linux-arm64'],
  ])('%s：下载 %s 的两个程序，核对后安装、配对、装服务', async (chip, platform) => {
    const { url, script } = await host({ local: BOTH });
    const linux = machine(script, { CHIP: chip });
    const result = await linux.run('ABCD-EFGH');
    expect(result.status, result.stderr).toBe(0);
    const [dispatcher, cli] = [`${url}/dispatcher/download/${platform}`, `${url}/cli/download/${platform}`];
    // Asked for first, both; then downloaded.
    expect(linux.downloads()).toEqual([dispatcher, cli, dispatcher, cli]);
    expect(readFileSync(join(linux.root, 'bin/vibench'), 'utf8')).toBe(CLI);
    expect(statSync(join(linux.root, 'bin/vibench')).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(linux.root, 'bin/vibench-dispatcher'), 'utf8')).toBe(DISPATCHER);
    expect(readFileSync(join(linux.root, 'bin/vibench-dispatcher.version'), 'utf8')).toBe(`${VERSION}\n`);
    expect(readdirSync(join(linux.root, 'bin')).sort()).toEqual([
      'vibench',
      'vibench-dispatcher',
      'vibench-dispatcher.version',
      'vibench.version',
    ]);
    expect(linux.dispatcherCalls()).toEqual([
      `VIBENCH_HOME=${linux.root} pair --server ${url} --code ABCD-EFGH`,
      `VIBENCH_HOME=${linux.root} service install`,
    ]);
  });

  it('arm64 也是 linux-arm64', async () => {
    const { url, script } = await host({ local: BOTH });
    const linux = machine(script, { CHIP: 'arm64' });
    expect((await linux.run('--cli-only')).status).toBe(0);
    expect(linux.downloads()).toEqual([`${url}/cli/download/linux-arm64`, `${url}/cli/download/linux-arm64`]);
  });

  it('主机给的是跳转：从发布的地方下载，版本和校验值只认主机给的', async () => {
    const { base, asked } = await release(BOTH);
    const { script } = await host({ released: BOTH, base });
    const linux = machine(script);
    const result = await linux.run('ABCD-EFGH');
    expect(result.status, result.stderr).toBe(0);
    expect(asked).toEqual([
      `/v${VERSION}/vibench-dispatcher-${VERSION}-linux-x64`,
      `/v${VERSION}/vibench-cli-${VERSION}-linux-x64`,
    ]);
    expect(readFileSync(join(linux.root, 'bin/vibench-dispatcher'), 'utf8')).toBe(DISPATCHER);
    expect(readFileSync(join(linux.root, 'bin/vibench-dispatcher.version'), 'utf8')).toBe(`${VERSION}\n`);
    expect(readFileSync(join(linux.root, 'bin/vibench.version'), 'utf8')).toBe(`${VERSION}\n`);
  });

  it.each(['dispatcher', 'cli'] as const)('发布的 %s 被换过，带着自己的校验值：什么都不装', async (which) => {
    const { base } = await release({ ...BOTH, [which]: 'tampered' });
    const { script } = await host({ released: BOTH, base });
    const linux = machine(script);
    const result = await linux.run('ABCD-EFGH');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('checksum mismatch');
    expect(readdirSync(join(linux.root, 'bin'))).toEqual([]);
    expect(linux.dispatcherCalls()).toEqual([]);
  });

  it('连不上发布的地方：什么都不装，说明要能访问 GitHub、怎么设代理', async () => {
    const { script } = await host({ released: BOTH, base: 'http://127.0.0.1:9' });
    const linux = machine(script);
    const result = await linux.run('ABCD-EFGH');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`http://127.0.0.1:9/v${VERSION}/vibench-dispatcher-${VERSION}-linux-x64`);
    expect(result.stderr).toContain('GitHub');
    expect(result.stderr).toContain('HTTPS_PROXY');
    expect(readdirSync(join(linux.root, 'bin'))).toEqual([]);
  });

  it('这一版的程序 GitHub 还没打好：说过一会儿再来，什么都不装', async () => {
    const { base } = await release({});
    const { script } = await host({ stable: true, base });
    const linux = machine(script);
    const result = await linux.run('ABCD-EFGH');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Vibench ${VERSION} 的 linux-x64 程序还没有准备好`);
    expect(result.stderr).toContain('请过一会儿重试');
    expect(result.stderr).toContain('Nothing was installed.');
    expect(existsSync(linux.root)).toBe(false);
  });

  it('主机连不上 GitHub：说是主机连不上，什么都不装', async () => {
    const { script } = await host({ stable: true, base: 'http://127.0.0.1:9' });
    const linux = machine(script);
    const result = await linux.run('ABCD-EFGH');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('HTTP 503');
    expect(result.stderr).toContain('请确认主机能访问 github.com');
    expect(existsSync(linux.root)).toBe(false);
  });

  it('主机不在这台机器上：跳转到不是 HTTPS 的地址就拒绝，不去下载', async () => {
    const { base, asked } = await release(BOTH);
    const { url, script } = await host({ released: BOTH, base });
    // The same address, spelled so that the script does not take it for this machine.
    const linux = machine(script.replaceAll(url, url.replace('127.0.0.1', '127.1')));
    const result = await linux.run('ABCD-EFGH');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Dispatcher download failed');
    expect(asked).toEqual([]);
    expect(readdirSync(join(linux.root, 'bin'))).toEqual([]);
  });

  it('重装失败：已有的两个程序不动', async () => {
    const { base } = await release({ ...BOTH, cli: 'tampered' });
    const { script } = await host({ released: BOTH, base });
    const linux = machine(script);
    mkdirSync(join(linux.root, 'bin'), { recursive: true });
    for (const name of ['vibench', 'vibench-dispatcher']) writeFileSync(join(linux.root, 'bin', name), 'installed');
    expect((await linux.run('ABCD-EFGH')).status).toBe(1);
    for (const name of ['vibench', 'vibench-dispatcher'])
      expect(readFileSync(join(linux.root, 'bin', name), 'utf8')).toBe('installed');
  });

  it('--cli-only：只装命令行，不要求 systemd', async () => {
    const { url, script } = await host({ local: BOTH });
    const linux = machine(script, { SYSTEMD: 'none' });
    const result = await linux.run('--cli-only');
    expect(result.status, result.stderr).toBe(0);
    expect(linux.downloads()).toEqual([`${url}/cli/download/linux-x64`, `${url}/cli/download/linux-x64`]);
    expect(readdirSync(join(linux.root, 'bin')).sort()).toEqual(['vibench', 'vibench.version']);
    expect(linux.dispatcherCalls()).toEqual([]);
  });
});

describe('安装脚本，Mac', () => {
  const INTEL = { SYSTEM: 'Darwin', CHIP: 'x86_64' };

  it('Intel 芯片的 Mac：下载 darwin-x64 的两个程序，核对后安装、配对、装服务；主机给的是跳转时从发布的地方下载', async () => {
    const { url, script } = await host({ local: BOTH });
    const mac = machine(script, INTEL);
    const result = await mac.run('ABCD-EFGH');
    expect(result.status, result.stderr).toBe(0);
    const [dispatcher, cli] = [`${url}/dispatcher/download/darwin-x64`, `${url}/cli/download/darwin-x64`];
    expect(mac.downloads()).toEqual([dispatcher, cli, dispatcher, cli]);
    expect(readFileSync(join(mac.root, 'bin/vibench-dispatcher'), 'utf8')).toBe(DISPATCHER);
    expect(readFileSync(join(mac.root, 'bin/vibench'), 'utf8')).toBe(CLI);
    for (const name of ['vibench-dispatcher', 'vibench'])
      expect(readFileSync(join(mac.root, 'bin', `${name}.version`), 'utf8')).toBe(`${VERSION}\n`);
    expect(mac.dispatcherCalls()).toEqual([
      `VIBENCH_HOME=${mac.root} pair --server ${url} --code ABCD-EFGH`,
      `VIBENCH_HOME=${mac.root} service install`,
    ]);
    // Nothing of what a Linux machine is asked.
    expect(mac.systemctlCalls()).toEqual([]);

    const { base, asked } = await release(BOTH);
    const redirected = machine((await host({ released: BOTH, base })).script, INTEL);
    expect((await redirected.run('--cli-only')).status).toBe(0);
    expect(asked).toEqual([`/v${VERSION}/vibench-cli-${VERSION}-darwin-x64`]);
    expect(readFileSync(join(redirected.root, 'bin/vibench'), 'utf8')).toBe(CLI);
  });

  it('Apple 芯片的 Mac，终端在 Rosetta 下（说自己是 x86_64）：还是装 Apple 芯片的程序', async () => {
    const { url, script } = await host({ local: BOTH });
    const mac = machine(script, { ...INTEL, TRANSLATED: '1' });
    // This test's host has no programs of its own platform: what matters is which it is asked for.
    expect((await mac.run('--cli-only')).status).toBe(1);
    expect(mac.downloads()).toEqual([`${url}/cli/download/darwin-arm64`]);
  });

  it.each([
    [{ MACOS: '14.7.2' }, 'requires macOS 15 or later; this Mac runs macOS 14.7.2'],
    [{ MACOS: '14.7.2', TRANSLATED: '1' }, 'requires macOS 15 or later'],
    [{ MACOS: '' }, 'could not read the version'],
  ])('系统太旧或读不出来 %o：在建目录之前退出', async (env, says) => {
    const { script } = await host({ local: BOTH });
    const mac = machine(script, { ...INTEL, ...env });
    const result = await mac.run('ABCD-EFGH');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(says);
    expect(existsSync(mac.root)).toBe(false);
    expect(mac.downloads()).toEqual([]);
  });

  it('主机没有 Intel 芯片的程序：说出原因，什么都不装', async () => {
    const { script } = await host();
    const mac = machine(script, INTEL);
    const result = await mac.run('ABCD-EFGH');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cannot provide the programs for darwin-x64 (HTTP 404)');
    expect(result.stderr).toContain('本地构建');
    expect(existsSync(mac.root)).toBe(false);
  });
});

describe('安装脚本，Linux：不满足要求时在建目录之前退出', () => {
  it.each([
    ['root', { USER_ID: '0' }, ['does not run as root', 'useradd --create-home', 'loginctl enable-linger']],
    ['内核太旧', { KERNEL: '5.0.21' }, ['Linux 5.1 or later', '5.0.21']],
    ['内核太旧', { KERNEL: '4.19.0-26-amd64' }, ['Linux 5.1 or later']],
    ['不用 glibc', { LIBC: 'musl' }, ['glibc', 'Alpine']],
    ['没有 systemd', { SYSTEMD: 'none' }, ['systemd 240 or later']],
    ['systemd 太旧', { SYSTEMD: '239' }, ['systemd 240 or later']],
    ['没有用户服务', { MANAGER: 'none' }, ['does not run services for the user somebody', 'over ssh']],
    ['别的芯片', { CHIP: 'riscv64' }, ['Linux riscv64']],
    ['32 位', { CHIP: 'i686' }, ['Linux i686']],
    ['别的系统', { SYSTEM: 'FreeBSD', CHIP: 'amd64' }, ['runs on Macs and on 64-bit Linux', 'FreeBSD amd64']],
  ])('%s %o', async (_, env, says) => {
    const { script } = await host({ local: BOTH });
    const linux = machine(script, env as Record<string, string>);
    const result = await linux.run('ABCD-EFGH');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    for (const words of says) expect(result.stderr).toContain(words);
    expect(existsSync(linux.root)).toBe(false);
    expect(linux.downloads()).toEqual([]);
  });

  it.each(['5.1.0', '5.15.0-1034-aws', '7.0-rc1'])('内核 %s 可以', async (kernel) => {
    const { script } = await host({ local: BOTH });
    expect((await machine(script, { KERNEL: kernel }).run('--cli-only')).status).toBe(0);
  });

  it('缺必需的工具：列出缺哪些', async () => {
    const { script } = await host({ local: BOTH });
    // Not /usr/bin: a real Linux machine has getent and the others there, and then nothing is missing.
    const linux = machine(script, {}, tools);
    const result = await linux.run('ABCD-EFGH');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('missing here: git rsync getent\n');
    expect(existsSync(linux.root)).toBe(false);
  });

  it.each(['ABCD-EFGH', '--cli-only'])('主机没有这个平台的程序（%s）：说出主机给的原因', async (argument) => {
    const { script } = await host();
    const linux = machine(script);
    const result = await linux.run(argument);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cannot provide the programs for linux-x64 (HTTP 404)');
    expect(result.stderr).toContain('本地构建');
    expect(existsSync(linux.root)).toBe(false);
  });

  it('用 su 换过来的终端没有 XDG_RUNTIME_DIR：补上再问 systemd', async () => {
    // A host without the programs: asking systemd comes before asking for them, and nothing is installed.
    const { script } = await host();
    const without = machine(script);
    expect((await without.run('ABCD-EFGH')).stderr).toContain('cannot provide the programs');
    expect(without.systemctlCalls()).toContain('/run/user/1000 --user show-environment');
    const own = machine(script, { XDG_RUNTIME_DIR: '/run/mine' });
    expect((await own.run('ABCD-EFGH')).stderr).toContain('cannot provide the programs');
    expect(own.systemctlCalls()).toContain('/run/mine --user show-environment');
  });
});
