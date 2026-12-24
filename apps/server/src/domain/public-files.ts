// The two small files the Server reads of a public release: release.json, and the list of the programs GitHub attached for
// another platform. An installed Server has its command line get them (`vibench __update get`), as it has it do an update:
// that knows the proxies this Mac has and tries them in the same order as for the download, so that who can download a new
// version also hears of it (kb/plans/2026-12-24-update-proxy/index.md). Without an installation it goes there directly.
import type { DevicePlatform } from '@vibench/protocol';
import { z } from 'zod';
import type { Config } from '../config.ts';
import type { Logger } from '../logger.ts';
import { runUpdater } from './updater-command.ts';

export interface PublicFiles {
  /** release.json of the newest public version. */
  release(): Promise<string>;
  /** `vibench-devices-<version>-<platform>.json`; null when the release has none. */
  devices(version: string, platform: DevicePlatform): Promise<string | null>;
  /** Ends what is under way. */
  close(): void;
}

/** A file could not be had. The message goes to anybody who can reach the host: it has nobody else's words in it. */
export class NotRead extends Error {
  readonly timedOut: boolean;

  constructor(message: string, timedOut = false) {
    super(message);
    this.timedOut = timedOut;
  }
}
const tooLate = (seconds: number) => new NotRead(`${seconds} 秒内没有读完`, true);
const NOT_REACHED = '没有连上';

const answered = z.union([
  z.object({ ok: z.literal(true), text: z.string().nullable(), way: z.string() }),
  z.object({ ok: z.literal(false), message: z.string() }),
]);

/** For every way together: release.json has each of four for up to 15 seconds; a device waits for its list. */
const [RELEASE_SECONDS, LIST_SECONDS] = [60, 25];

export function installedFiles(
  install: NonNullable<Config['install']>,
  logger: Logger,
  { run = runUpdater, seconds = { release: RELEASE_SECONDS, devices: LIST_SECONDS } }: InstalledIO = {},
): PublicFiles {
  const stop = new AbortController();
  const get = async (file: string[], limit: number): Promise<string | null> => {
    const failed = (why: string, error = new NotRead(NOT_REACHED)) => {
      if (!stop.signal.aborted) logger.warn('could not read a public file', { file: file.join(' '), why });
      return error;
    };
    const said = await run(install, ['get', ...file], { timeout: limit * 1000, signal: stop.signal }).catch(
      ({ killed, code }: { killed?: boolean; code?: unknown }) => {
        // Not its message: that has all the command line said.
        throw killed
          ? failed(`took more than ${limit} s`, tooLate(limit))
          : failed(`the command line ended with ${code}`);
      },
    );
    const { data: answer } = answered.safeParse(parsed(said));
    if (!answer) throw failed('the command line said something else');
    if (!answer.ok) throw failed(answer.message);
    logger.info('read a public file', { file: file.join(' '), way: answer.way, there: answer.text !== null });
    return answer.text;
  };
  return {
    release: async () => (await get(['release'], seconds.release)) ?? '',
    devices: (version, platform) => get(['devices', version, platform], seconds.devices),
    close: () => stop.abort(),
  };
}

interface InstalledIO {
  run?: typeof runUpdater;
  seconds?: { release: number; devices: number };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export interface DirectIO {
  fetch(
    url: URL,
    init: { redirect: 'manual'; headers: Record<string, string>; signal: AbortSignal },
  ): Promise<Response>;
  /** Ends the whole reading, redirects included. */
  timeout(seconds: number): AbortSignal;
}
const realIO: DirectIO = {
  fetch: (url, init) => fetch(url, init),
  timeout: (seconds) => AbortSignal.timeout(seconds * 1000),
};

interface Limits {
  maxBytes: number;
  seconds: number;
  /** GitHub sends the address of a release file on to its file store. */
  redirects: number;
}
const RELEASE: Limits = { maxBytes: 64 * 1024, seconds: 15, redirects: 0 };
const LIST: Limits = { maxBytes: 16 * 1024, seconds: 10, redirects: 5 };

/** Throws a RangeError for a file that is too big. */
export function directFiles(
  { update, deviceDownloadBase }: Pick<Config, 'update' | 'deviceDownloadBase'>,
  io: Partial<DirectIO> = {},
): PublicFiles {
  const { fetch, timeout } = { ...realIO, ...io };
  const stop = new AbortController();
  const get = async (url: string, { maxBytes, seconds, redirects }: Limits): Promise<string | null> => {
    const late = timeout(seconds);
    const signal = AbortSignal.any([stop.signal, late]);
    try {
      const response = await follow(new URL(url), redirects, (to) =>
        fetch(to, { redirect: 'manual', headers: { 'user-agent': 'vibench' }, signal }),
      );
      if (response.status === 404) return null;
      if (!response.ok) throw new NotRead(`HTTP ${response.status}`);
      return await text(response, maxBytes);
    } catch (error) {
      if (late.aborted) throw tooLate(seconds);
      throw error instanceof NotRead || error instanceof RangeError ? error : new NotRead(NOT_REACHED);
    }
  };
  return {
    async release() {
      const found = await get(update!.url, RELEASE);
      if (found === null) throw new NotRead('HTTP 404');
      return found;
    },
    devices: (version, platform) =>
      get(`${deviceDownloadBase}/v${version}/vibench-devices-${version}-${platform}.json`, LIST),
    close: () => stop.abort(),
  };
}

/** Only on to HTTPS. An address on this machine is for a test whose release is there too. */
async function follow(first: URL, redirects: number, get: (url: URL) => Promise<Response>): Promise<Response> {
  let url = first;
  for (let hop = 0; hop <= redirects; hop++) {
    const response = await get(url);
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) return response;
    await response.body?.cancel();
    const next = new URL(location, url);
    if (next.protocol !== 'https:' && next.origin !== first.origin) throw new NotRead('跳转到了不是 HTTPS 的地址');
    url = next;
  }
  throw new NotRead('跳转次数太多');
}

async function text(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    length += value.length;
    if (length > maxBytes) {
      await reader.cancel();
      throw new RangeError(`超过 ${maxBytes / 1024} KB`);
    }
    chunks.push(value);
  }
}
