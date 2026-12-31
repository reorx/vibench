// How a device fetches one of its programs from its host (kb/plans/2026-12-22-device-pack.md, D3). The dispatcher
// (apps/dispatcher/src/download.ts) and the command line (apps/cli/src/update.ts) share it; the install script does
// the same with curl (apps/server/src/http/dispatcher-install.ts).

/** Redirects after the host's: GitHub sends a release file's address on to its file store. */
const MAX_REDIRECTS = 5;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The host answered, but the connection to the published file failed. */
export class PublishedDownloadError extends Error {}

export interface DeviceDownloadOptions {
  /** Given up when nothing arrives for this long, however long the whole takes (KI-150). Absent: no such limit. */
  stallMs?: number;
  /** Ends the download, for a caller with a limit of its own. */
  signal?: AbortSignal;
  /** Runs what goes on after the host's redirect, for a caller that must reach the internet another way than its host. */
  published?: <T>(run: () => Promise<T>) => Promise<T>;
  fetch?: typeof fetch;
  /** Only after the host has given the checksum. Earlier redirects still reach the host. */
  fetchPublished?: typeof fetch;
}

/**
 * GETs `url` and follows the host's redirect to where the program is published. `headers` are the host's own answer,
 * the first one that names a SHA-256, whatever comes after: the version, the protocol version and the SHA-256 to
 * check the bytes with are only believed from there. (A proxy in front of the host may redirect first, saying
 * nothing.) Every redirect must lead to HTTPS (or to this machine, for tests); anything else is refused unasked.
 */
export async function fetchDeviceProgram(
  url: URL,
  options: DeviceDownloadOptions = {},
): Promise<{ headers: Headers; bytes: Uint8Array }> {
  const stall = stallLimit(options.stallMs);
  const signals = [stall.signal, options.signal].filter((signal) => signal !== undefined);
  const failed = (error: unknown): never => {
    if (options.signal?.aborted) throw error;
    const cause = stall.signal?.aborted ? stall.signal.reason : error;
    throw new PublishedDownloadError(cause instanceof Error ? cause.message : String(cause));
  };
  const get = (target: URL, external = false) => {
    const request = external && options.fetchPublished ? options.fetchPublished : (options.fetch ?? fetch);
    return request(target, { redirect: 'manual', signal: AbortSignal.any(signals) });
  };
  const published = options.published ?? ((run) => run());
  try {
    const host = await get(url);
    const target = redirectOf(host, url);
    const { response, bytes } = target
      ? await published(() => follow(target, host, get, stall.touch, failed))
      : { response: host, bytes: await read(host, stall.touch) };
    return { headers: response.headers, bytes };
  } catch (error) {
    // The stall aborts the request, which rejects with the runtime's own words for it.
    if (error instanceof PublishedDownloadError) throw error;
    throw stall.signal?.aborted ? stall.signal.reason : error;
  } finally {
    stall.stop();
  }
}

const vouches = (response: Response) => response.headers.has('X-Vibench-Sha256');

/** The bytes at the end of the redirects from `first`, and the answer on the way that vouches for them. */
async function follow(
  first: URL,
  host: Response,
  get: (url: URL, external: boolean) => Promise<Response>,
  touch: () => void,
  failed: (error: unknown) => never,
) {
  let url = first;
  let vouching = host;
  for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
    touch();
    const external = vouches(vouching);
    const response = await get(url, external).catch(external ? failed : undefined);
    if (!vouches(vouching) && vouches(response)) vouching = response;
    const next = redirectOf(response, url);
    if (!next) {
      const bytes = await read(response, touch).catch(external && response.ok ? failed : undefined);
      return { response: vouching, bytes };
    }
    url = next;
  }
  throw new Error('Too many redirects');
}

function redirectOf(response: Response, from: URL): URL | undefined {
  const location = response.headers.get('Location');
  if (response.status < 300 || response.status >= 400 || !location) return undefined;
  const target = new URL(location, from);
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && LOOPBACK.has(target.hostname)))
    throw new Error(`The download redirects to an address that is not HTTPS: ${target.origin}`);
  return target;
}

async function read(response: Response, touch: () => void): Promise<Uint8Array> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const chunks: Uint8Array[] = [];
  let length = 0;
  touch();
  if (response.body)
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      touch();
      chunks.push(chunk);
      length += chunk.length;
    }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** Aborts when `touch` has not been called for `ms`. */
function stallLimit(ms: number | undefined) {
  if (ms === undefined) return { signal: undefined, touch: () => undefined, stop: () => undefined };
  const controller = new AbortController();
  const stalled = () => controller.abort(new Error(`The download received no data for ${ms / 1000} seconds`));
  let timer = setTimeout(stalled, ms);
  const stop = () => clearTimeout(timer);
  const touch = () => {
    stop();
    timer = setTimeout(stalled, ms);
  };
  return { signal: controller.signal, touch, stop };
}
