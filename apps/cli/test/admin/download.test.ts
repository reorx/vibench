// Getting the public release over a bad network (updater.md「下载」): a connection that ends, stands still or cannot go on
// from the middle, a host reached only through a proxy, and a user who cancels. The host is a plain HTTP server on this
// Mac, whose answers each test writes; curl is the real one.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createSecureServer } from 'node:http2';
import { createServer as createTlsServer } from 'node:https';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { updateDispatcherToml } from '../../src/admin/config.ts';
import type { AdminContext } from '../../src/admin/context.ts';
import {
  downloadPackage,
  fetchRelease,
  fetchSmall,
  programsThere,
  readPublic,
  retrying,
  routesTo,
  systemProxy,
  type PublicRelease,
} from '../../src/admin/download.ts';
import { UpdateError } from '../../src/admin/progress.ts';
import { fixedSystem, testContext, type TestContextOptions } from './support/context.ts';
import { writeTestConfig } from './support/fake-package.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-dl-');
afterAll(() => work.remove());
let count = 0;

const SIZE = 300_000;
const HALF = 100_000;
/** Different everywhere, so that a part put in the wrong place shows. */
const PACKAGE = Buffer.from(Array.from({ length: SIZE }, (_, i) => (i * 7 + (i >> 8)) & 255));
const VERSION = '1.4.0';
const ARCHIVE = `vibench-${VERSION}-darwin-arm64.tar.gz`;
const MANIFEST = {
  schema: 1,
  version: VERSION,
  channel: 'stable',
  build: 'b'.repeat(40),
  contentId: 'c'.repeat(64),
  archive: ARCHIVE,
  sha256: 'd'.repeat(64),
  size: SIZE,
  createdAt: '2026-12-24T00:00:00.000Z',
};

type Answer = (request: IncomingMessage, response: ServerResponse, from: number) => void;

/** Sends what is missing from `from` on, up to `until`; then the connection ends, stands still, or it is all there. */
function send(response: ServerResponse, from: number, until = SIZE, after: 'breaks' | 'stalls' | 'ends' = 'ends'): void {
  const range = from ? { 'content-range': `bytes ${from}-${SIZE - 1}/${SIZE}` } : {};
  response.writeHead(from ? 206 : 200, { 'content-length': SIZE - from, ...range });
  if (after === 'ends') return void response.end(PACKAGE.subarray(from, until));
  response.write(PACKAGE.subarray(from, until), () => {
    if (after === 'breaks') setTimeout(() => response.destroy(), 20);
  });
}

/** The nth request for the package gets the nth answer, later ones the last. */
async function site(...answers: Answer[]) {
  const asked: Array<string | undefined> = [];
  const server = createServer((request, response) => {
    if (request.url === '/release.json') return void response.end(JSON.stringify(MANIFEST));
    const { range } = request.headers;
    asked.push(range);
    answers[Math.min(asked.length, answers.length) - 1]!(request, response, Number(/=(\d+)-/.exec(range ?? '')?.[1] ?? 0));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return { url, asked, stop: () => (server.closeAllConnections(), server.close()) };
}

function context(manifestUrl: string, options: TestContextOptions = {}, config: Record<string, string> = {}) {
  const home = join(work.path, String(++count), 'h');
  const { ctx, io } = testContext(home, options);
  writeTestConfig(home, [1, 2], { 'update.manifest_url': manifestUrl, ...config });
  ctx.waits = { retries: [5, 5, 5], stallSeconds: 1 };
  return { ctx, io };
}

async function get(answers: Answer[], signal?: AbortSignal, waits: AdminContext['waits'] = {}) {
  const there = await site(...answers);
  const { ctx } = context(`${there.url}release.json`);
  Object.assign(ctx.waits!, waits);
  const seen: number[] = [];
  const release = await fetchRelease(ctx);
  const got = await downloadPackage(ctx, release, { progress: (received) => void seen.push(received), signal }).then(
    ({ archive }) => readFileSync(archive),
    (error: Error) => error,
  );
  there.stop();
  return { got, asked: there.asked, seen };
}

describe.concurrent('a download', () => {
  test('that breaks is taken up where it stopped, and again', async () => {
    const { got, asked, seen } = await get([
      (_, response, from) => send(response, from, HALF, 'breaks'),
      (_, response, from) => send(response, from, 2 * HALF, 'breaks'),
      (_, response, from) => send(response, from),
    ]);
    expect(PACKAGE.equals(got as Buffer)).toBe(true);
    expect(asked).toEqual([undefined, `bytes=${HALF}-`, `bytes=${2 * HALF}-`]);
    // Never backwards.
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.at(-1)).toBe(SIZE);
  });

  test('that stands still is given up after a while and taken up', async () => {
    const answers: Answer[] = [
      (_, response, from) => send(response, from, HALF, 'stalls'),
      (_, response, from) => send(response, from),
    ];
    // What came at first is slower than this as well: curl does not have to forget it before it sees the standstill.
    const { got, asked } = await get(answers, undefined, { stallBytes: 1e9 });
    expect(PACKAGE.equals(got as Buffer)).toBe(true);
    expect(asked).toEqual([undefined, `bytes=${HALF}-`]);
  });

  test('from a host that does not go on from the middle starts over', async () => {
    const { got, asked } = await get([
      (_, response) => send(response, 0, HALF, 'breaks'),
      (_, response) => send(response, 0),
    ]);
    expect(PACKAGE.equals(got as Buffer)).toBe(true);
    expect(asked).toEqual([undefined, `bytes=${HALF}-`, undefined]);
  });

  test('that is cut short every time fails after three more tries, and says how far it came', async () => {
    const short: Answer = (_, response) => {
      response.writeHead(200, { 'content-length': HALF });
      response.end(PACKAGE.subarray(0, HALF));
    };
    const { got, asked } = await get([short, (_, response) => response.writeHead(416).end()]);
    expect(got).toBeInstanceOf(UpdateError);
    expect(got).toMatchObject({ code: 'download' });
    expect((got as Error).message).toContain('可设置 HTTPS_PROXY 或手工下载后用 --from 指定');
    expect(asked).toHaveLength(4);
  });

  test('bigger than release.json says does not fill the disk', async () => {
    const big: Answer = (_, response) => {
      response.writeHead(200, { 'transfer-encoding': 'chunked' });
      const more = setInterval(() => response.write(PACKAGE), 1);
      response.on('close', () => clearInterval(more));
    };
    // Cut off at the size: whether what there is is the package, its SHA-256 says (upgrade.test.ts).
    expect((await get([big])).got).toHaveLength(SIZE);
  });

  test('that is cancelled ends at once, whether data is coming or it waits for the next try', async () => {
    for (const after of ['stalls', 'breaks'] as const) {
      const stop = new AbortController();
      const { got, asked } = await get([
        (_, response, from) => (send(response, from, HALF, after), setTimeout(() => stop.abort(), after === 'breaks' ? 22 : 50)),
      ], stop.signal);
      expect((got as Error).message).toBe('已取消');
      expect(asked.length).toBeLessThanOrEqual(2);
    }
  });
});

test('the tries together outlast a break of twenty seconds', async () => {
  const { ctx, io } = context('http://127.0.0.1:1/release.json');
  // The real waits, not waited for.
  delete ctx.waits!.retries;
  const waited: number[] = [];
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms: number) => (waited.push(ms), real(fn, 0))) as typeof setTimeout;
  try {
    await expect(retrying(ctx, () => fetchRelease(ctx))).rejects.toMatchObject({ code: 'download' });
  } finally {
    globalThis.setTimeout = real;
  }
  const waits = waited.filter((ms) => ms >= 1000);
  expect(waits).toEqual([5_000, 10_000, 20_000]);
  expect(io.stderr).toContain('5 秒后再试');
});

const PROXIED = `<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 10.0.0.2
}
`;

const PUBLIC = new URL('https://app.vibench.dev/release.json');
const [P, S, C] = ['http://10.0.0.3:3', 'http://10.0.0.2:7890', 'http://10.0.0.4:4'];

interface Proxies {
  push?: string;
  /** Whether the system settings have theirs, which is S. */
  system?: boolean;
  /** dispatcher.toml's; undefined: it says none, null: there is no such file. */
  claude?: string | null;
  env?: Record<string, string>;
}

function waysWith({ push, system, claude = null, env }: Proxies) {
  const { ctx } = context(
    PUBLIC.href,
    { system: fixedSystem({ outputs: { '/usr/sbin/scutil --proxy': system ? PROXIED : '' } }), env },
    push ? { 'server.push_proxy': push } : {},
  );
  if (claude !== null) updateDispatcherToml(ctx.paths.dispatcherToml, { claude_proxy: claude, token: 'device-token' });
  return routesTo(ctx, PUBLIC).map(({ name, env }) => (env.https_proxy ? `${name} ${env.https_proxy}` : name));
}

test.each<[string, Proxies, string[]]>([
  ['none is set', {}, ['直连']],
  ['all are', { push: P, system: true, claude: C }, ['直连', `server.push_proxy ${P}`, `系统代理 ${S}`, `dispatcher.claude_proxy ${C}`]],
  ['only the one for Claude', { claude: C }, ['直连', `dispatcher.claude_proxy ${C}`]],
  ['Claude goes directly', { claude: 'none' }, ['直连']],
  ['dispatcher.toml has none', { claude: undefined }, ['直连']],
  ['it is no address of a proxy', { claude: 'socks5://10.0.0.4:4' }, ['直连']],
  ['it cannot be read', { claude: 'http://user:secret@bad host' }, ['直连']],
  ['one for everything', { push: S, system: true, claude: `${S}/` }, ['直连', `server.push_proxy ${S}`]],
  ['the system’s for Claude too', { push: P, system: true, claude: S }, ['直连', `server.push_proxy ${P}`, `系统代理 ${S}`]],
  ['the terminal’s comes first', { push: P, env: { https_proxy: C } }, ['终端的代理', '直连', `server.push_proxy ${P}`]],
  ['the terminal’s is one of them', { push: P, claude: C, env: { ALL_PROXY: P } }, ['终端的代理', '直连', `dispatcher.claude_proxy ${C}`]],
  ['the terminal’s, but not for every host', { push: P, env: { https_proxy: P, NO_PROXY: 'vibench.dev' } }, ['终端的代理', '直连', `server.push_proxy ${P}`]],
])('the ways to the public host, in order: %s', (_, proxies, ways) => {
  expect(waysWith(proxies)).toEqual(ways);
});

test('directly means past every proxy; a host on this Mac is reached in no other way', () => {
  const { ctx } = context(PUBLIC.href, { env: { https_proxy: P } }, { 'server.push_proxy': S });
  expect(routesTo(ctx, PUBLIC).map(({ env }) => env.NO_PROXY)).toEqual([undefined, '*', '']);
  expect(routesTo(ctx, new URL('http://127.0.0.1:1/release.json')).map(({ name }) => name)).toEqual(['直连']);
  expect(systemProxy(PROXIED.replace('HTTPSEnable : 1', 'HTTPSEnable : 0'))).toBeUndefined();
  expect(systemProxy('<dictionary> {\n}\n')).toBeUndefined();
  expect(systemProxy(null)).toBeUndefined();
});

test('dispatcher.toml that cannot be read does not keep anybody from the other ways', () => {
  const { ctx } = context(PUBLIC.href, {}, { 'server.push_proxy': P });
  writeFileSync(ctx.paths.dispatcherToml, 'token = "device-token\n');
  expect(routesTo(ctx, PUBLIC).map(({ name }) => name)).toEqual(['直连', 'server.push_proxy']);
});

/** One certificate for every host the tests name: making one takes a while. */
const HOSTS = ['release.vibench.invalid', 'github.com'];
let made: { key: string; cert: string } | undefined;
function certificate() {
  if (made) return made;
  const dir = join(work.path, 'tls');
  mkdirSync(dir);
  const [key, cert, config] = ['key.pem', 'cert.pem', 'openssl.cnf'].map((name) => join(dir, name)) as [string, string, string];
  const names = HOSTS.map((host) => `DNS:${host}`).join(',');
  writeFileSync(config, `[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=test\n[v3]\nsubjectAltName=${names}\nbasicConstraints=CA:TRUE\n`);
  const done = Bun.spawnSync(
    ['/usr/bin/openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', key, '-out', cert, '-config', config],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
  return (made = { key, cert });
}

interface ProxyAnswers {
  /** What the site behind it says to everything, instead of having it. */
  status?: number;
  /** What the proxy itself says to CONNECT. */
  refuses?: number;
  /** The site speaks HTTP/2, as GitHub does: curl then ends with another exit code for the same answer. */
  http2?: boolean;
}

/** A proxy that takes every CONNECT to a server of ours, which is every host: its certificate says so. */
async function onlyThroughProxy({ status, refuses, http2 }: ProxyAnswers = {}) {
  const { key, cert } = certificate();
  const asked: string[] = [];
  const tls = { key: readFileSync(key), cert: readFileSync(cert) };
  const newer = createSecureServer(tls, (_, response) => (response.writeHead(status!), response.end('no')));
  const host = http2 ? newer : createTlsServer(tls, (request, response) => {
    asked.push(`${request.headers.host}${request.url}`);
    if (status) response.writeHead(status).end('no');
    else if (request.url === '/release.json') response.end(JSON.stringify(MANIFEST));
    else if (request.url!.endsWith('.json')) response.end('{"schema":1}');
    else send(response, 0);
  });
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
  const port = (host.address() as AddressInfo).port;
  const connects: string[] = [];
  const sockets: Socket[] = [];
  const proxy = createServer();
  proxy.on('connect', (request: IncomingMessage, client: Socket) => {
    connects.push(request.url!);
    if (refuses) return void client.end(`HTTP/1.1 ${refuses} No\r\nContent-Length: 0\r\n\r\n`);
    const there = connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      there.pipe(client);
      client.pipe(there);
    });
    sockets.push(there, client);
    for (const socket of [there, client]) socket.on('error', () => socket.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    cert,
    asked,
    connects,
    stop: () => {
      for (const socket of sockets) socket.destroy();
      proxy.close();
      host.close();
    },
  };
}

/** Nothing but `proxies` gets to the hosts of the tests. */
function behind(cert: string, config: Record<string, string>, claude?: string) {
  const made = context('https://release.vibench.invalid/release.json', { env: { CURL_CA_BUNDLE: cert } }, config);
  if (claude) updateDispatcherToml(made.ctx.paths.dispatcherToml, { claude_proxy: claude });
  return made;
}

test.each(['server.push_proxy', 'dispatcher.claude_proxy'])(
  'a host reached only through %s: tried after going there directly, and kept for the device programs and the package',
  async (way) => {
    const proxy = await onlyThroughProxy();
    try {
      const pushes = way === 'server.push_proxy';
      const { ctx } = behind(proxy.cert, pushes ? { [way]: proxy.url } : {}, pushes ? undefined : proxy.url);
      expect(await readPublic(ctx, 'release')).toEqual({ ok: true, text: JSON.stringify(MANIFEST), way });
      const release: PublicRelease = await fetchRelease(ctx);
      expect(release.route.name).toBe(way);
      expect(await programsThere(ctx, release, 'linux-x64')).toBe(true);
      const { archive } = await downloadPackage(ctx, release, { progress: () => {} });
      expect(PACKAGE.equals(readFileSync(archive))).toBe(true);
      const [first, , ...github] = proxy.connects;
      expect([first, ...github]).toEqual(['release.vibench.invalid:443', 'github.com:443', 'github.com:443']);
      const base = `github.com/reorx/vibench/releases/download/v${VERSION}`;
      expect(proxy.asked.slice(2)).toEqual([`${base}/vibench-devices-${VERSION}-linux-x64.json`, `${base}/${ARCHIVE}`]);
    } finally {
      proxy.stop();
    }
  },
  20_000,
);

const FILE = new URL('https://release.vibench.invalid/some.json');

test.each<[string, ProxyAnswers, string | null, string]>([
  // The site has been heard: it is not asked again in another way.
  ['the site says 404: there is none', { status: 404 }, null, 'server.push_proxy'],
  ['the site says 404 over HTTP/2: there is none', { status: 404, http2: true }, null, 'server.push_proxy'],
  ['the site says 503 over HTTP/2', { status: 503, http2: true }, '{"schema":1}', 'dispatcher.claude_proxy'],
  ['the site says 403', { status: 403 }, '{"schema":1}', 'dispatcher.claude_proxy'],
  ['the site sends it on to another address', { status: 302 }, '{"schema":1}', 'dispatcher.claude_proxy'],
  ['the site says 500', { status: 500 }, '{"schema":1}', 'dispatcher.claude_proxy'],
  ['the proxy itself says 404', { refuses: 404 }, '{"schema":1}', 'dispatcher.claude_proxy'],
  ['the proxy wants a password', { refuses: 407 }, '{"schema":1}', 'dispatcher.claude_proxy'],
])('a small file, when the first proxy is no help: %s', async (_, answers, text, way) => {
  const [first, second] = [await onlyThroughProxy(answers), await onlyThroughProxy()];
  try {
    const { ctx } = behind(first.cert, { 'server.push_proxy': first.url }, second.url);
    // Without going there directly first: how long that takes depends on the network the test runs in.
    const got = await fetchSmall(ctx, FILE, routesTo(ctx, FILE).slice(1), { maxBytes: 100, seconds: 5, connectSeconds: 5 });
    expect([got.text, got.route.name]).toEqual([text, way]);
    expect(second.connects).toHaveLength(text === null ? 0 : 1);
  } finally {
    first.stop();
    second.stop();
  }
});

test('when no way gets there, each is named with how it ended; where the proxies are and their passwords are not', async () => {
  const proxy = await onlyThroughProxy({ status: 502 });
  try {
    const { ctx } = behind(
      proxy.cert,
      { 'server.push_proxy': 'http://someone:secret@127.0.0.1:1' },
      proxy.url.replace('http://', 'http://another:hidden@'),
    );
    const rest = 'server.push_proxy：curl 7；dispatcher.claude_proxy：HTTP 502';
    // How going there directly ends depends on the network the test runs in.
    const answer = await readPublic(ctx, 'release');
    expect(answer).toEqual({ ok: false, message: expect.stringMatching(new RegExp(`^直连：curl \\d+；${rest}$`)) });
    const { message } = (await fetchRelease(ctx).catch((error: Error) => error)) as Error;
    // The terminal's words for the way that has no proxy.
    expect(message).toMatch(/直连：curl: \(\d+\) \w/);
    expect(message).toContain(rest);
    expect(message + JSON.stringify(answer)).not.toMatch(/secret|hidden|someone|another|127\.0\.0\.1/);
  } finally {
    proxy.stop();
  }
});
