// Pi in a stack: the user's own login and settings, but nothing of the user's is written.
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where Pi keeps the conversations of the run, below its root: not among the user's own. */
export const PI_SESSIONS = 'pi-sessions';
/** A key written here is used by the sessions that start from then on, in place of the login: to see a wrong one refused. */
export const PI_KEY = 'pi-key';

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

/**
 * The program the Dispatcher starts as pi. agentDir: another configuration than the user's, and with it the HOME of
 * the run. It never updates pi or its list of models.
 */
export function writePiWrapper(root: string, agentDir?: string): string {
  const path = join(root, 'pi-wrapper');
  const place = agentDir === undefined ? `HOME=${quote(homedir())}` : `PI_CODING_AGENT_DIR=${quote(agentDir)}`;
  const key = quote(join(root, PI_KEY));
  const script = `#!/bin/sh
export ${place}
if [ "$1" = update ]; then exit 1; fi
if [ "$1" != --mode ]; then exec pi "$@"; fi
case " $* " in
  *' --model '*) if [ -f ${key} ]; then set -- --api-key "$(cat ${key})" "$@"; fi ;;
esac
exec pi --session-dir ${quote(join(root, PI_SESSIONS))} "$@"
`;
  writeFileSync(path, script, { mode: 0o755 });
  return path;
}
