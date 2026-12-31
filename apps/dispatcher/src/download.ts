import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, renameSync, writeFileSync } from 'node:fs';
import { fetchDeviceProgram, PublishedDownloadError } from '@vibench/protocol/device-download';
import { devicePlatform } from '@vibench/protocol/platforms';
import { labelBinary } from './version.ts';

/** Given up when nothing arrives for this long; a slow link that keeps sending has all the time it needs (KI-150). */
const STALL_MS = 30_000;

/**
 * Shared by gate installation and self-update; never executes downloaded bytes. Fetches the dispatcher built for
 * this machine: the server sends it or redirects to where it is published, and everything checked here is the
 * server's own word (fetchDeviceProgram). A platform no dispatcher is built for asks for nothing: another
 * platform's program in place of this one would not start again. `version` is the server's X-Vibench-Version for
 * this binary (spec T3), null when it sends none.
 */
export async function downloadBinary(
  serverUrl: string,
  protocol: number,
  machine: { platform: string; arch: string } = process,
  proxy?: string,
): Promise<{ bytes: Buffer; version: string | null }> {
  const platform = devicePlatform(machine.platform, machine.arch);
  if (!platform) throw new Error(`There is no Dispatcher for ${machine.platform}-${machine.arch}`);
  const url = new URL(serverUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
  url.pathname = `/dispatcher/download/${platform}`;
  url.search = '';
  url.hash = '';
  const fetchPublished = proxy ? (((target, init) => fetch(target, { ...init, proxy })) as typeof fetch) : undefined;
  const { headers, bytes } = await fetchDeviceProgram(url, { stallMs: STALL_MS, fetchPublished }).catch(
    (error: Error) => {
      if (error instanceof PublishedDownloadError)
        throw new PublishedDownloadError(
          proxy ? 'Dispatcher download failed through claude_proxy' : `Dispatcher download failed: ${error.message}`,
        );
      throw new Error(`Dispatcher download failed: ${error.message}`);
    },
  );
  if (headers.get('X-Vibench-Protocol') !== String(protocol)) throw new Error('Dispatcher download protocol mismatch');
  if (!bytes.length || createHash('sha256').update(bytes).digest('hex') !== headers.get('X-Vibench-Sha256'))
    throw new Error('Dispatcher download checksum mismatch');
  return { bytes: Buffer.from(bytes.buffer), version: headers.get('X-Vibench-Version') };
}

/**
 * The caller owns cleanup on failure; replacement is atomic on the executable's filesystem. The binary first,
 * then `<destination>.version` (labelBinary).
 */
export function replaceBinary(destination: string, { bytes, version }: { bytes: Buffer; version: string | null }, temporary = destination + '.' + randomUUID()): void {
  writeFileSync(temporary, bytes, { mode: 0o700, flag: 'wx' });
  chmodSync(temporary, 0o700);
  renameSync(temporary, destination);
  labelBinary(destination, version);
}
