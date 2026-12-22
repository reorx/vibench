import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, renameSync, writeFileSync } from 'node:fs';
import { labelBinary } from './version.ts';

const PLATFORM = process.arch === 'x64' ? 'darwin-x64' : 'darwin-arm64';

/**
 * Shared by gate installation and self-update; never executes downloaded bytes. `version` is the Server's
 * X-Vibench-Version for this binary (spec T3), null when it sends none.
 */
export async function downloadBinary(serverUrl: string, protocol: number): Promise<{ bytes: Buffer; version: string | null }> {
  const url = new URL(serverUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
  url.pathname = `/dispatcher/download/${PLATFORM}`; url.search = ''; url.hash = '';
  const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
  if (!response.ok) throw new Error(`Dispatcher download failed: HTTP ${response.status}`);
  if (response.headers.get('X-Vibench-Protocol') !== String(protocol)) throw new Error('Dispatcher download protocol mismatch');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || createHash('sha256').update(bytes).digest('hex') !== response.headers.get('X-Vibench-Sha256'))
    throw new Error('Dispatcher download checksum mismatch');
  return { bytes, version: response.headers.get('X-Vibench-Version') };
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
