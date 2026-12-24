import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@vibench/test-kit';
import { DEVICE_PLATFORMS, PROTOCOL_VERSION } from '@vibench/protocol';
import { loadConfig } from '../src/config.ts';
import { removeAfter, startTestServer } from './support/harness.ts';

// The programs of a device of another platform than the host's (kb/plans/2026-12-22-device-pack.md, D3): the file on
// this machine, else a redirect to the release, which the package's devices.json vouches for or, without one, the file
// next to the programs on GitHub (kb/plans/2026-12-24-continuous-release/device-programs.md), else an error that says why.
// The host's own platform is in cli-install.test.ts, server-version.test.ts and binary-download.test.ts.

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const BASE = 'https://downloads.example/releases';
const LISTED = {
  schema: 1,
  platforms: { 'linux-x64': { dispatcher: { sha256: 'a'.repeat(64), size: 111 }, cli: { sha256: 'b'.repeat(64), size: 222 } } },
};

/** A host with package files under one temporary directory; `local`: <platform>/<file> → content. */
async function host(
  options: { version?: string; channel?: string; manifest?: unknown; local?: Record<string, string>; base?: string } = {},
) {
  const root = removeAfter(mkdtempSync(join(tmpdir(), 'vibench-device-programs-')));
  mkdirSync(join(root, 'package/server'), { recursive: true });
  if (options.manifest !== undefined) writeFileSync(join(root, 'package/devices.json'), JSON.stringify(options.manifest));
  for (const [path, content] of Object.entries(options.local ?? {})) {
    mkdirSync(join(root, 'local', path, '..'), { recursive: true });
    writeFileSync(join(root, 'local', path), content);
  }
  // Its own programs are there in every case: they must never go out for another platform.
  for (const name of ['vibench-dispatcher', 'vibench']) writeFileSync(join(root, name), `${name} of the host`);
  return startTestServer({
    version: options.version ?? '1.3.0',
    update: { channel: options.channel ?? 'stable', check: false, url: 'https://app.vibench.dev/release.json' },
    devicesManifest: join(root, 'package/devices.json'),
    deviceBinariesDir: join(root, 'local'),
    deviceDownloadBase: options.base ?? BASE,
    dispatcherBinary: join(root, 'vibench-dispatcher'),
    cliBinary: join(root, 'vibench'),
  });
}

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** What the release page has, by path. A stand-in for GitHub; `asked` are the paths it was asked for. */
async function github(files: Record<string, unknown> | RequestListener) {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url!);
    if (typeof files === 'function') return files(request, response);
    const file = files[request.url!];
    response.writeHead(file === undefined ? 404 : 200);
    response.end(typeof file === 'string' ? file : JSON.stringify(file));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}

/** The file GitHub Actions attaches last, once both programs of the platform are there. */
const attached = (version: string, platform: string, changes: object = {}) => ({
  schema: 1,
  version,
  platform,
  build: 'c'.repeat(40),
  programs: { dispatcher: { sha256: 'd'.repeat(64), size: 333 }, cli: { sha256: 'e'.repeat(64), size: 444 } },
  ...changes,
});
const pathOf = (version: string, platform: string) => `/v${version}/vibench-devices-${version}-${platform}.json`;

const DISPATCHER = '/dispatcher/download/';
const CLI = '/cli/download/';
const get = (url: string, method = 'GET') => fetch(url, { method, redirect: 'manual' });
const error = async (response: Response) => ((await response.json()) as { error: { code: string; message: string } }).error;

describe('GET /dispatcher/download/:platform, /cli/download/:platform', () => {
  it('本机有这个平台的文件：直接发，头和主机自己平台的一样齐全', async () => {
    const server = await host({
      channel: 'local',
      version: '1.3.0-local.202612230100',
      local: { 'linux-arm64/vibench-dispatcher': 'arm dispatcher', 'linux-arm64/vibench': 'arm cli' },
    });
    const dispatcher = await get(`${server.url}${DISPATCHER}linux-arm64`);
    expect(dispatcher.status).toBe(200);
    expect(await dispatcher.text()).toBe('arm dispatcher');
    expect(Object.fromEntries(dispatcher.headers)).toMatchObject({
      'x-vibench-sha256': sha256('arm dispatcher'),
      'x-vibench-version': '1.3.0-local.202612230100',
      'x-vibench-protocol': String(PROTOCOL_VERSION),
      'cache-control': 'no-store',
    });
    const cli = await get(`${server.url}${CLI}linux-arm64`);
    expect(await cli.text()).toBe('arm cli');
    expect(cli.headers.get('x-vibench-sha256')).toBe(sha256('arm cli'));
    expect(cli.headers.get('x-vibench-cli-version')).toBe('1.3.0-local.202612230100');
  });

  it('本机的文件优先于清单', async () => {
    const server = await host({ manifest: LISTED, local: { 'linux-x64/vibench-dispatcher': 'local' } });
    expect(await (await get(`${server.url}${DISPATCHER}linux-x64`)).text()).toBe('local');
    expect((await get(`${server.url}${CLI}linux-x64`)).status).toBe(302);
  });

  it.each(['GET', 'HEAD'])('稳定版、清单里有：%s 跳转到 Release 上的文件，版本和校验值由主机给', async (method) => {
    const server = await host({ manifest: LISTED });
    const dispatcher = await get(`${server.url}${DISPATCHER}linux-x64`, method);
    expect(dispatcher.status).toBe(302);
    expect(Object.fromEntries(dispatcher.headers)).toMatchObject({
      location: `${BASE}/v1.3.0/vibench-dispatcher-1.3.0-linux-x64`,
      'x-vibench-sha256': 'a'.repeat(64),
      'x-vibench-version': '1.3.0',
      'x-vibench-protocol': String(PROTOCOL_VERSION),
      'cache-control': 'no-store',
    });
    const cli = await get(`${server.url}${CLI}linux-x64`, method);
    expect(cli.status).toBe(302);
    expect(Object.fromEntries(cli.headers)).toMatchObject({
      location: `${BASE}/v1.3.0/vibench-cli-1.3.0-linux-x64`,
      'x-vibench-sha256': 'b'.repeat(64),
      'x-vibench-cli-version': '1.3.0',
    });
  });

  it('旧包的清单里没有这个平台，GitHub 上也没有：404，说明这个版本没有，不叫人等', async () => {
    const { base } = await github({});
    const server = await host({ manifest: LISTED, base });
    for (const path of [DISPATCHER, CLI]) {
      const response = await get(`${server.url}${path}linux-arm64`);
      expect(response.status).toBe(404);
      expect(await error(response)).toMatchObject({
        code: 'device_binary_missing',
        message: expect.stringContaining('1.3.0'),
      });
    }
  });

  it('本地构建的主机：GitHub 上没有它的文件，清单里有也不跳转', async () => {
    const server = await host({ channel: 'local', version: '1.3.0-local.202612230100', manifest: LISTED });
    const response = await get(`${server.url}${DISPATCHER}linux-x64`);
    expect(response.status).toBe(404);
    expect(await error(response)).toMatchObject({
      code: 'device_binary_missing',
      message: expect.stringContaining('本地构建'),
    });
  });

  it.each(['darwin-ia32', 'linux-ia32', 'windows-x64', '..%2Fvibench', '__proto__'])('名单外的平台 %s：404 platform_unsupported', async (platform) => {
    const server = await host({ manifest: LISTED });
    for (const path of [DISPATCHER, CLI]) {
      const response = await get(`${server.url}${path}${platform}`);
      expect(response.status).toBe(404);
      const { code, message } = await error(response);
      expect(code).toBe('platform_unsupported');
      for (const known of DEVICE_PLATFORMS) expect(message).toContain(known);
    }
  });

  it('主机自己的平台不受这些影响：发的还是它自己的两个程序', async () => {
    const server = await host({ manifest: LISTED, local: { 'darwin-arm64/vibench-dispatcher': 'not this one' } });
    expect(await (await get(`${server.url}${DISPATCHER}darwin-arm64`)).text()).toBe('vibench-dispatcher of the host');
    expect(await (await get(`${server.url}${CLI}darwin-arm64`)).text()).toBe('vibench of the host');
  });
});

describe('稳定版的包里没有清单：校验值从 GitHub 上同一版的文件读', () => {
  it('程序已经附加：跳转过去，两个程序、GET 和 HEAD 一共只读一次', async () => {
    const { base, asked } = await github({ [pathOf('1.3.0', 'linux-x64')]: attached('1.3.0', 'linux-x64') });
    const server = await host({ base });
    for (const method of ['HEAD', 'GET']) {
      const dispatcher = await get(`${server.url}${DISPATCHER}linux-x64`, method);
      expect(dispatcher.status).toBe(302);
      expect(Object.fromEntries(dispatcher.headers)).toMatchObject({
        location: `${base}/v1.3.0/vibench-dispatcher-1.3.0-linux-x64`,
        'x-vibench-sha256': 'd'.repeat(64),
        'x-vibench-version': '1.3.0',
        'x-vibench-protocol': String(PROTOCOL_VERSION),
      });
      const cli = await get(`${server.url}${CLI}linux-x64`, method);
      expect(cli.headers.get('location')).toBe(`${base}/v1.3.0/vibench-cli-1.3.0-linux-x64`);
      expect(cli.headers.get('x-vibench-sha256')).toBe('e'.repeat(64));
    }
    expect(asked).toEqual([pathOf('1.3.0', 'linux-x64')]);
  });

  it('包里的清单优先：列着这个平台就不去问 GitHub', async () => {
    const { base, asked } = await github({ [pathOf('1.3.0', 'linux-x64')]: attached('1.3.0', 'linux-x64') });
    const server = await host({ manifest: LISTED, base });
    const response = await get(`${server.url}${DISPATCHER}linux-x64`);
    expect(response.headers.get('x-vibench-sha256')).toBe('a'.repeat(64));
    expect(asked).toEqual([]);
  });

  it('还没有附加：404 device_program_pending，叫人过一会儿再来；附加之后马上能用', async () => {
    const files: Record<string, unknown> = {};
    const { base } = await github(files);
    const server = await host({ base });
    for (const path of [DISPATCHER, CLI]) {
      const response = await get(`${server.url}${path}linux-x64`);
      expect(response.status).toBe(404);
      const { code, message } = await error(response);
      expect(code).toBe('device_program_pending');
      expect(message).toContain('1.3.0');
      expect(message).toContain('linux-x64');
      expect(message).toContain('过一会儿');
      // The install script takes it out of the JSON up to the next quote.
      expect(message).not.toContain('"');
    }
    files[pathOf('1.3.0', 'linux-x64')] = attached('1.3.0', 'linux-x64');
    expect((await get(`${server.url}${DISPATCHER}linux-x64`)).status).toBe(302);
  });

  it('连不上 GitHub，或者它答不了：503 device_program_unreachable，不说成还没有', async () => {
    const { base } = await github((_, response) => response.writeHead(502).end());
    for (const unreachable of ['http://127.0.0.1:9', base]) {
      const server = await host({ base: unreachable });
      const response = await get(`${server.url}${DISPATCHER}linux-x64`);
      expect(response.status).toBe(503);
      expect(await error(response)).toMatchObject({
        code: 'device_program_unreachable',
        message: expect.stringContaining('GitHub'),
      });
    }
  });

  it.each([
    ['别的版本的', attached('1.2.9', 'linux-x64')],
    ['别的平台的', attached('1.3.0', 'linux-arm64')],
    ['校验值写错的', attached('1.3.0', 'linux-x64', { programs: { dispatcher: { sha256: 'x', size: 1 } } })],
    ['不是 JSON 的', '<html>'],
    ['超过 16 KB 的', JSON.stringify(attached('1.3.0', 'linux-x64', { more: 'x'.repeat(17_000) }))],
  ])('%s文件：拒绝，不跳转', async (_, file) => {
    const { base } = await github({ [pathOf('1.3.0', 'linux-x64')]: file });
    const server = await host({ base });
    const response = await get(`${server.url}${DISPATCHER}linux-x64`);
    expect(response.status).toBe(404);
    expect(response.headers.get('location')).toBeNull();
    expect(await error(response)).toMatchObject({ code: 'device_binary_missing', message: expect.stringContaining('对不上') });
  });

  it('同时来问的只向 GitHub 问一次', async () => {
    const { base, asked } = await github({ [pathOf('1.3.0', 'linux-x64')]: attached('1.3.0', 'linux-x64') });
    const server = await host({ base });
    const answers = await Promise.all([1, 2, 3, 4].map(() => get(`${server.url}${DISPATCHER}linux-x64`)));
    expect(answers.map(({ status }) => status)).toEqual([302, 302, 302, 302]);
    expect(asked).toHaveLength(1);
  });
});

describe('安装版：主机的命令行去取，代理也试过', () => {
  /** An installed host, whose command line answers `answers`, one after the other. */
  async function installed(...answers: string[]) {
    const root = removeAfter(mkdtempSync(join(tmpdir(), 'vibench-device-installed-')));
    const asked: string[] = [];
    const options = {
      updateIO: {
        now: Date.now,
        schedule: () => () => {},
        macos: async () => '26.0',
        run: async (_: unknown, args: string[]) => (asked.push(args.join(' ')), answers.shift() ?? ''),
      },
    };
    const config = { version: '1.3.0', update: { channel: 'stable', check: false, url: 'https://app.vibench.dev/release.json' } };
    const server = await startTestServer({ ...config, install: { root, env: {} }, deviceDownloadBase: BASE }, undefined, options);
    return { asked, ask: () => get(`${server.url}${DISPATCHER}linux-x64`) };
  }
  const got = (text: string | null) => JSON.stringify({ ok: true, text, way: 'server.push_proxy' });

  it('没有附加、连不上、附加好了各是各的；说连不上时不提走法和代理', async () => {
    const failed = JSON.stringify({ ok: false, message: '直连：curl 7；server.push_proxy：curl 56' });
    const { asked, ask } = await installed(got(null), failed, got(JSON.stringify(attached('1.3.0', 'linux-x64'))));
    expect(await error(await ask())).toMatchObject({ code: 'device_program_pending' });
    const unreachable = await error(await ask());
    expect(unreachable).toMatchObject({ code: 'device_program_unreachable', message: expect.stringContaining('没有连上') });
    expect(unreachable.message).not.toMatch(/proxy|curl|直连/);
    for (let i = 0; i < 2; i++) {
      const response = await ask();
      expect([response.status, response.headers.get('x-vibench-sha256')]).toEqual([302, 'd'.repeat(64)]);
    }
    // What is there stays, and is not asked for again.
    expect(asked).toEqual(Array(3).fill('get devices 1.3.0 linux-x64'));
  });
});

describe('配置', () => {
  const env = { VIBENCH_AGENT_KEY: 'k' };

  it('默认从 GitHub Release 取，没有本机的设备程序；清单在包的根目录', () => {
    const config = loadConfig({ ...env, VIBENCH_RESOURCE_DIR: '/Users/me/.vibench/current/server' });
    expect(config.deviceDownloadBase).toBe('https://github.com/reorx/vibench/releases/download');
    expect(config.deviceBinariesDir).toBeUndefined();
    expect(config.devicesManifest).toBe('/Users/me/.vibench/current/devices.json');
    expect(loadConfig(env).devicesManifest).toBeUndefined();
  });

  it('两个变量可以换掉它们；下载地址只能是 HTTPS 或本机', () => {
    const config = loadConfig({ ...env, VIBENCH_DEVICE_BINARIES_DIR: '/opt/devices', VIBENCH_DEVICE_DOWNLOAD_BASE: 'http://127.0.0.1:9000/files/' });
    expect(config.deviceBinariesDir).toBe('/opt/devices');
    expect(config.deviceDownloadBase).toBe('http://127.0.0.1:9000/files');
    for (const base of ['http://example.com/files', 'ftp://127.0.0.1/', 'files'])
      expect(() => loadConfig({ ...env, VIBENCH_DEVICE_DOWNLOAD_BASE: base }), base).toThrow('VIBENCH_DEVICE_DOWNLOAD_BASE');
    expect(() => loadConfig({ ...env, VIBENCH_DEVICE_BINARIES_DIR: 'devices' })).toThrow('VIBENCH_DEVICE_BINARIES_DIR');
  });
});
