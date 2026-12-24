import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { Config } from '../config.ts';

// The one program the Server starts on this Mac: the hidden entry of its own installation's command line
// (apps/cli/src/admin/update-entry.ts), which does an update, or gets what an update is looked for in.

/** Longer than the command line takes to find the newest version through each proxy, or to stop a download. */
const COMMAND_MS = 120_000;

/** Standard output of `<root>/bin/vibench __update <args…>` in `env` alone. */
export function runUpdater(
  { root, env }: NonNullable<Config['install']>,
  args: string[],
  { timeout = COMMAND_MS, signal }: { timeout?: number; signal?: AbortSignal } = {},
): Promise<string> {
  return output(join(root, 'bin', 'vibench'), ['__update', ...args], { cwd: root, env, timeout, signal });
}

interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeout: number;
  signal?: AbortSignal;
}

export function output(file: string, args: string[], options: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, options, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    child.stdin?.end();
  });
}
