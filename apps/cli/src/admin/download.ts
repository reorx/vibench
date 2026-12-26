// The public release: its release.json, the package it names and the lists of its device programs, for an update and for
// the Server that looks for one (`vibench __update get`). Nobody can name another address than the one in config.toml
// (updater.md P8). A connection that ends or stalls is taken up where it stopped, a few times; a host that is not reached
// directly is tried through the proxies this Mac has (P7, kb/plans/2026-12-24-update-proxy/index.md).
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig, readDispatcherToml, settings } from './config.ts';
import type { AdminContext } from './context.ts';
import { parseRelease, type BuildManifest, type PackageSource, type ReleaseManifest } from './package.ts';
import { Cancelled, UpdateError } from './progress.ts';

export function affectsPhone(
  current: BuildManifest,
  next: Pick<BuildManifest, 'apiVersion' | 'tunnelVersion'>,
): boolean {
  return (
    (next.apiVersion !== undefined && next.apiVersion !== current.apiVersion) ||
    (next.tunnelVersion !== undefined && next.tunnelVersion !== current.tunnelVersion)
  );
}

/** One way to the network: what curl gets on top of its environment. */
export interface Route {
  name: string;
  env: Record<string, string>;
  /** Where its proxy is, written the same for the same one. */
  proxy?: string;
}

export const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
const DIRECT: Route = { name: '直连', env: { NO_PROXY: '*', no_proxy: '*' } };

function isLocal(url: URL): boolean {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

/**
 * The ways to `url` in the order they are tried: the terminal's own proxy, directly, server.push_proxy, macOS's, and last
 * the one given for Claude, which is all that many who need a proxy have set. Each proxy once.
 */
export function routesTo(ctx: Pick<AdminContext, 'env' | 'paths' | 'system'>, url: URL): Route[] {
  if (isLocal(url)) return [DIRECT];
  const through = (name: string, proxy: string | undefined): Route[] =>
    proxy ? [{ name, env: { https_proxy: proxy, HTTPS_PROXY: proxy, NO_PROXY: '', no_proxy: '' }, proxy: sameWritten(proxy) }] : [];
  const { config, dispatcherToml } = ctx.paths;
  const ways: Route[] = [
    ...(PROXY_VARIABLES.some((name) => ctx.env[name]) ? [{ name: '终端的代理', env: {}, proxy: terminalProxy(ctx.env) }] : []),
    DIRECT,
    ...through('server.push_proxy', existsSync(config) ? settings(readConfig(config).config).server.pushProxy : undefined),
    ...through('系统代理', systemProxy(ctx.system.output(['/usr/sbin/scutil', '--proxy']))),
    ...through('dispatcher.claude_proxy', claudeProxy(dispatcherToml)),
  ];
  return ways.filter(({ proxy }, at) => !proxy || ways.findIndex((way) => way.proxy === proxy) === at);
}

const sameWritten = (proxy: string) => (URL.canParse(proxy) ? new URL(proxy).href : proxy);

/** The one curl takes of them for an HTTPS address; undefined when some hosts are not to be reached through it. */
function terminalProxy(env: AdminContext['env']): string | undefined {
  const proxy = env.https_proxy || env.HTTPS_PROXY || env.all_proxy || env.ALL_PROXY;
  return proxy && !env.no_proxy && !env.NO_PROXY ? sameWritten(proxy) : undefined;
}

/** undefined for `none` as well, and for a file that cannot be read: it is the last way, not to stand before the others. */
function claudeProxy(dispatcherToml: string): string | undefined {
  try {
    const proxy = readDispatcherToml(dispatcherToml)?.claude_proxy;
    return typeof proxy === 'string' && URL.canParse(proxy) && /^https?:$/.test(new URL(proxy).protocol) ? proxy : undefined;
  } catch {
    return undefined;
  }
}

/** The fixed HTTPS proxy of the system settings; one from an automatic configuration script is not known. */
export function systemProxy(scutil: string | null): string | undefined {
  const value = (key: string) => new RegExp(`^\\s*${key} : (.+)$`, 'm').exec(scutil ?? '')?.[1]?.trim();
  const host = value('HTTPSProxy');
  if (value('HTTPSEnable') !== '1' || !host) return undefined;
  return `http://${host.includes(':') ? `[${host}]` : host}:${value('HTTPSPort') ?? '443'}`;
}

interface Got {
  code: number;
  output: string;
  error: string;
}

/** The environment is runAdmin's before it turned the proxies off for this Mac's own requests (cli.ts). */
async function curl(ctx: AdminContext, url: URL, route: Route, args: string[], signal?: AbortSignal): Promise<Got> {
  const local = isLocal(url);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new UpdateError('download', '下载地址必须使用 HTTPS（本机回环除外）');
  const proto = local ? '=http,https' : '=https';
  const child = Bun.spawn(
    ['/usr/bin/curl', '-q', '-fgsS', '--proto', proto, '--connect-timeout', '10', ...args, url.href],
    { env: { ...ctx.env, ...route.env }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', signal },
  );
  const [code, output, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, output, error: error.trim() };
}

interface Try {
  route: Route;
  got: Got & { status?: number };
}

/** How a way ended. Not in curl's words: with a proxy they may have its address and its password in them. */
function ended({ route, got }: Try): string {
  return `${route.name}：${got.status && got.status >= 300 ? `HTTP ${got.status}` : `curl ${got.code}`}`;
}

/** For the terminal: curl's words where there was no proxy. */
const inWords = (tried: Try) =>
  tried.route.name === DIRECT.name && tried.got.error ? `${DIRECT.name}：${tried.got.error}` : ended(tried);

/** No way got to the file. */
class NotReached extends Error {
  readonly tries: Try[];

  constructor(tries: Try[]) {
    super(tries.map(ended).join('；'));
    this.tries = tries;
  }
}

/** curl's exit code for a file that is too big. */
const TOO_BIG = 63;

/** Of a small file: more than `maxBytes` is not it, and what one way may take. */
interface Limits {
  maxBytes: number;
  seconds: number;
  connectSeconds: number;
  /** GitHub sends the address of a release file on to its file store. */
  redirects?: true;
}

/** A small public file by each way until one brings it, or its site says that there is none (404: text null). Throws NotReached. */
export async function fetchSmall(
  ctx: AdminContext,
  url: URL,
  ways: Route[],
  { maxBytes, seconds, connectSeconds, redirects }: Limits,
  signal?: AbortSignal,
): Promise<{ text: string | null; route: Route }> {
  const tries: Try[] = [];
  const args = [
    ...['--connect-timeout', String(connectSeconds), '--max-time', String(seconds), '--max-filesize', String(maxBytes)],
    ...(redirects ? ['-L', '--proto-redir', '=https'] : []),
    ...['-w', '\n%{http_code}'],
  ];
  for (const route of ways) {
    const got = await curl(ctx, url, route, args, signal);
    const end = got.output.lastIndexOf('\n');
    const [text, status] = [got.output.slice(0, end), Number(got.output.slice(end + 1))];
    // By the site's answer, not by curl's exit code, which is 22 for it over HTTP/1.1 and 56 over HTTP/2. When it was the
    // proxy that said no, there is no answer: 0.
    if (status === 404) return { text: null, route };
    const code = got.code === 0 && Buffer.byteLength(text) > maxBytes ? TOO_BIG : got.code;
    if (code === 0 && status < 300) return { text, route };
    tries.push({ route, got: { ...got, code, status } });
    if (signal?.aborted) break;
  }
  throw new NotReached(tries);
}

export interface PublicRelease {
  url: URL;
  text: string;
  manifest: ReleaseManifest;
  /** The way that worked first: the package is asked for the same way. */
  route: Route;
}

const MANIFEST_LIMITS: Limits = { maxBytes: 65536, seconds: 15, connectSeconds: 10 };

function manifestUrl({ paths: { config } }: AdminContext): URL {
  return new URL(
    existsSync(config) ? settings(readConfig(config).config).update.manifestUrl : 'https://app.vibench.dev/release.json',
  );
}

/** The newest public version's release.json. Throws when it cannot be had by any way, or is not one. */
export async function fetchRelease(ctx: AdminContext, signal?: AbortSignal): Promise<PublicRelease> {
  const url = manifestUrl(ctx);
  const failed = (errors: string[]) => new UpdateError('download', notDownloaded(url, errors));
  const { text, route } = await fetchSmall(ctx, url, routesTo(ctx, url), MANIFEST_LIMITS, signal).catch((error: Error) => {
    throw error instanceof NotReached ? failed(error.tries.map(inWords)) : error;
  });
  if (text === null) throw failed([`${route.name}：HTTP 404`]);
  return { url, text, manifest: stable(text), route };
}

function stable(text: string): ReleaseManifest {
  const release = parseRelease(text);
  const { version, archive, channel } = release;
  if (
    channel !== 'stable' ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    archive !== `vibench-${version}-darwin-arm64.tar.gz`
  )
    throw new UpdateError('download', 'release.json 不是 Apple Silicon 稳定版清单');
  return release;
}

function notDownloaded(url: URL, errors: string[]): string {
  return `下载失败：${url.href} 。可设置 HTTPS_PROXY 或手工下载后用 --from 指定（${[...new Set(errors)].join('；')}）`;
}

/** Before each new try: together longer than a short break in the network. */
const RETRY_MS = [5_000, 10_000, 20_000];

/** Runs `attempt` again, a few times, while it says that the download failed. */
export async function retrying<T>(ctx: AdminContext, attempt: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (const wait of ctx.waits?.retries ?? RETRY_MS) {
    try {
      return await attempt();
    } catch (error) {
      if (signal?.aborted) throw new Cancelled();
      if (!(error instanceof UpdateError) || error.code !== 'download') throw error;
      ctx.io.err(`${error.message}\n${Math.round(wait / 1000)} 秒后再试\n`);
      await pause(wait, signal);
    }
  }
  return attempt();
}

async function pause(ms: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done);
  });
  if (signal?.aborted) throw new Cancelled();
}

/** Where GitHub has a file of `version`. */
function assetOf(manifest: URL, version: string, name: string): URL {
  const base = manifest.protocol === 'http:' ? manifest.origin : 'https://github.com';
  return new URL(`${base}/reorx/vibench/releases/download/v${version}/${name}`);
}

/** The checksums of a platform's device programs, which GitHub gets last: with them, the programs are there. */
const listOf = (version: string, platform: string) => `vibench-devices-${version}-${platform}.json`;
/** Shorter ones: a device that wants its program waits for the Server, which waits for all the ways (public-files.ts). */
const LIST_LIMITS: Limits = { maxBytes: 16384, seconds: 10, connectSeconds: 5, redirects: true };

/** Whether GitHub has put the device programs of `platform` next to the package. */
export async function programsThere(ctx: AdminContext, release: PublicRelease, platform: string): Promise<boolean> {
  const { version } = release.manifest;
  const url = assetOf(release.url, version, listOf(version, platform));
  const ways = [release.route, ...routesTo(ctx, url).filter(({ name }) => name !== release.route.name)];
  const found = await fetchSmall(ctx, url, ways, LIST_LIMITS).catch((error: Error) => {
    if (error instanceof NotReached) return { text: null };
    throw error;
  });
  return found.text !== null;
}

/** One line of JSON for the Server. `text` null: the release has no such file. `way`, `message`: for its log. */
export type PublicFile = { ok: true; text: string | null; way: string } | { ok: false; message: string };

/** What the Server reads of the public release. Which file is all it can say, never an address (P8). */
export async function readPublic(ctx: AdminContext, file: 'release' | { version: string; platform: string }): Promise<PublicFile> {
  const manifest = manifestUrl(ctx);
  const [url, limits] =
    file === 'release'
      ? [manifest, MANIFEST_LIMITS]
      : [assetOf(manifest, file.version, listOf(file.version, file.platform)), LIST_LIMITS];
  try {
    const { text, route } = await fetchSmall(ctx, url, routesTo(ctx, url), limits);
    return file === 'release' && text === null
      ? { ok: false, message: `${route.name}：HTTP 404` }
      : { ok: true, text, way: route.name };
  } catch (error) {
    if (!(error instanceof NotReached)) throw error;
    return { ok: false, message: error.message };
  }
}

export interface Fetching {
  /** Bytes there are so far. */
  progress(received: number, size: number): void;
  signal?: AbortSignal;
}

/** The package and its release.json into run/download-<pid>, which the caller removes. Whether it is the right one, prepare() says. */
export async function downloadPackage(ctx: AdminContext, release: PublicRelease, fetching: Fetching): Promise<PackageSource> {
  const { archive, size } = release.manifest;
  const dir = join(ctx.paths.run, `download-${process.pid}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const source = { archive: join(dir, archive), release: join(dir, 'release.json') };
  writeFileSync(source.release, release.text);
  const url = assetOf(release.url, release.manifest.version, archive);
  let first = release.route;
  await retrying(
    ctx,
    async () => {
      first = await fetchRest(ctx, url, source.archive, size, fetching, first);
    },
    fetching.signal,
  );
  return source;
}

const POLL_MS = 200;
/** The connection stands still for this long: it is given up and taken up again. */
const STALLED_SECONDS = 30;
/** Fewer bytes a second than this are standing still. */
const STALLED_BYTES = 1;

/** What is still missing of `file`, by each way until one brings something; the one that brought the last of it. */
async function fetchRest(
  ctx: AdminContext,
  url: URL,
  file: string,
  size: number,
  { progress, signal }: Fetching,
  first: Route,
): Promise<Route> {
  const received = () => (existsSync(file) ? statSync(file).size : 0);
  const stalled = ['--speed-limit', String(ctx.waits?.stallBytes ?? STALLED_BYTES), '--speed-time', String(ctx.waits?.stallSeconds ?? STALLED_SECONDS)];
  const errors: string[] = [];
  for (const route of [first, ...routesTo(ctx, url).filter((other) => other.name !== first.name)]) {
    const before = received();
    const timer = setInterval(() => progress(received(), size), POLL_MS);
    const got = await curl(
      ctx,
      url,
      route,
      ['-L', '--proto-redir', '=https', ...stalled, '--max-filesize', String(size), '-C', '-', '-o', file],
      signal,
    ).finally(() => clearInterval(timer));
    if (signal?.aborted) throw new Cancelled();
    const now = received();
    progress(now, size);
    if (now === size) return route;
    errors.push(got.code === 0 ? `${route.name}：只收到 ${now} / ${size} 字节` : inWords({ route, got }));
    // 33: this server does not go on from the middle. More than there should be is not the package either.
    if (got.code === 33 || now > size) rmSync(file, { force: true });
    if (now > before) break;
  }
  throw new UpdateError('download', notDownloaded(url, errors));
}
