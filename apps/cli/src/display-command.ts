import { join } from 'node:path';
import { inSession } from './admin/commands.ts';
import { COMPILED } from './version.ts';

/** Only for instructions. An installed binary manages its own root, even when VIBENCH_HOME differs. */
export function displayCommand(executable: string, home: string | undefined, updaterRoot?: string): string {
  // Background updates run a pinned copy under versions/, not the launcher the user should invoke.
  if (updaterRoot) executable = join(updaterRoot, 'bin/vibench');
  if (!executable || (home && executable === join(home, '.vibench/bin/vibench'))) return '~/.vibench/bin/vibench';
  return "'" + executable.replaceAll("'", "'\\''") + "'";
}

const updaterRoot = process.argv[2] === '__update' ? process.env.VIBENCH_HOME : undefined;
export const CLI = displayCommand(COMPILED ? process.execPath : '', process.env.HOME, updaterRoot);
export const SESSION_CLI = inSession(process.env) ? 'vibench' : CLI;
