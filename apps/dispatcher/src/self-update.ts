import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseVersionMismatch, type Hello } from '@vibench/protocol';
import { PublishedDownloadError } from '@vibench/protocol/device-download';
import { downloadBinary, replaceBinary } from './download.ts';

type Failed = Hello['dispatcher']['downloadFailed'];
interface Attempt {
  attemptedAt: number;
  failed?: Failed;
}
interface UpdateInput {
  serverUrl: string;
  reason: string;
  executable: string;
  stateDir: string;
  now?: number;
  claudeProxy?: string;
  onAttempt?: (route: 'direct' | 'proxy') => void;
}

export const updateMarker = (stateDir: string) => join(stateDir, 'self-update-backoff.json');

function previous(marker: string): Attempt | undefined {
  if (!existsSync(marker)) return;
  const last = JSON.parse(readFileSync(marker, 'utf8')) as Attempt;
  if (Number.isFinite(last?.attemptedAt)) return last;
}

export function lastDownloadFailure(stateDir: string): Failed {
  const failed = previous(updateMarker(stateDir))?.failed;
  return failed === 'direct' || failed === 'proxy' ? failed : undefined;
}

export function updateRoute(last: Attempt | undefined, now: number, allowed: boolean, configured: boolean) {
  if (!last || now - last.attemptedAt >= 600_000) return 'direct';
  return allowed && configured && last.failed === 'direct' ? 'proxy' : 'backoff';
}

/**
 * Top-level update operation. Failure persists across launchd restarts, without touching the old executable.
 * The new binary gets the version the Server gives for it next to it (`<executable>.version`, spec T3).
 */
export async function selfUpdate(input: UpdateInput): Promise<'updated' | 'backoff'> {
  const now = input.now ?? Date.now();
  const marker = updateMarker(input.stateDir);
  let route: 'direct' | 'proxy' | 'backoff' = 'direct';
  const temporary = input.executable + '.update-' + randomUUID();
  mkdirSync(input.stateDir, { recursive: true, mode: 0o700 });
  try {
    const mismatch = parseVersionMismatch(input.reason);
    const proxy = input.claudeProxy === 'none' ? undefined : input.claudeProxy;
    route = updateRoute(previous(marker), now, !!mismatch?.allowed, !!proxy);
    if (route === 'backoff') return 'backoff';
    // Mark before IO, so crashes or termination during a download also back off.
    writeFileSync(marker, JSON.stringify({ attemptedAt: now }), { mode: 0o600 });
    if (!mismatch) throw new Error('Unrecognized protocol upgrade reason');
    input.onAttempt?.(route);
    const binary = await downloadBinary(
      input.serverUrl,
      mismatch.version,
      process,
      route === 'proxy' ? proxy : undefined,
    );
    replaceBinary(input.executable, binary, temporary);
    rmSync(marker, { force: true });
    return 'updated';
  } catch (error) {
    const failed = error instanceof PublishedDownloadError ? route : undefined;
    writeFileSync(marker, JSON.stringify({ attemptedAt: now, failed }), { mode: 0o600 });
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}
