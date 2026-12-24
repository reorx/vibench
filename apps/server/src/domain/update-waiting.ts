// Devices of other platforms get their programs from the public release, where GitHub puts them some minutes after it is
// public (kb/plans/2026-12-24-continuous-release/device-programs.md「主机晚一点提示」). A host updated before that may cut
// such a device off, so a new version is offered once they are there, or a day after it was first seen.
import { readFileSync, writeFileSync } from 'node:fs';
import { updatePaths } from '@vibench/home';
import { devicePlatform, type DevicePlatform } from '@vibench/protocol';
import type { DeviceView } from './views.ts';

export interface OtherDevice {
  name: string;
  platform: DevicePlatform;
}

/** What the check for a new version (update-check.ts) asks about them. */
export interface DevicePrograms {
  devices(): OtherDevice[];
  /** Whether the release of `version` has the programs of `platform`. */
  there(version: string, platform: DevicePlatform): Promise<boolean>;
  /** When `version` was first seen, Unix milliseconds: now, when it never was. */
  since(version: string): number;
}

const IN_USE_MS = 7 * 24 * 3_600_000;
/** The host's own: its programs are in the package. */
const OWN: DevicePlatform = 'darwin-arm64';

type Known = Pick<DeviceView, 'name' | 'os' | 'arch' | 'online' | 'lastConnectedAt' | 'lastDisconnectedAt'>;

/** The devices of other platforms that are still used: connected, or in the last week. */
export function otherDevices(devices: Known[], now: number): OtherDevice[] {
  return devices.flatMap(({ name, os, arch, online, lastConnectedAt, lastDisconnectedAt }) => {
    const platform = devicePlatform(os, arch);
    if (!platform || platform === OWN) return [];
    const last = Math.max(...[lastConnectedAt, lastDisconnectedAt].map((at) => (at ? Date.parse(at) : 0)));
    return online || now - last < IN_USE_MS ? [{ name, platform }] : [];
  });
}

/** Kept in run/update-seen.json, so that the day is not begun anew by every restart of the Server. */
export function firstSeen(root: string, now: () => number): DevicePrograms['since'] {
  const { seen } = updatePaths(root);
  return (version) => {
    const kept = read(seen);
    if (kept?.version === version && typeof kept.since === 'number' && kept.since <= now()) return kept.since;
    const since = now();
    writeFileSync(seen, `${JSON.stringify({ version, since })}\n`, { mode: 0o600 });
    return since;
  };
}

function read(file: string): { version?: unknown; since?: unknown } | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; since?: unknown };
  } catch {
    return undefined;
  }
}
