// What the installed Vibench of this Mac, live, says about itself. Only reads.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { SESSION_MARKERS } from '../../apps/cli/src/admin/commands.ts';

/** The part of `vibench status --json` a release looks at. */
export interface LiveStatus {
  home: string;
  version: string;
  build: string;
  services?: Record<string, { state: string }>;
  server?: {
    version?: string;
    error?: string;
    sessions?: { working: number; waiting: number };
    devices?: { online: boolean; version?: string }[];
  };
}

export const liveCli = () => join(homedir(), '.vibench/bin/vibench');

/** Asked as from outside a session: an older installed version refuses its management commands in one. */
export function liveStatus(): LiveStatus {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !SESSION_MARKERS.includes(name as never)));
  const { status, stdout, stderr, error } = spawnSync(liveCli(), ['status', '--json'], { encoding: 'utf8', env });
  if (status !== 0) throw Error('读不出本机的状态：' + (stderr?.trim() || error?.message));
  return JSON.parse(stdout);
}
