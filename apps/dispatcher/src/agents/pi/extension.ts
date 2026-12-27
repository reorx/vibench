// The driver's side of the extension (vibench.ts): writes it out, tells it what the session is to have, and reads what
// it reports.
import { join } from 'node:path';
import type { JsonObject } from '@vibench/protocol';
import { CommandError } from '../../errors.ts';
import type { OpenOptions } from '../interface.ts';
import { ownProgram } from '../own-program.ts';
import type { Report, Wanted } from './vibench.ts';
// Its text, not the module: Bun puts it into the binary. The type is the module's all the same.
import extension from './vibench.ts' with { type: 'text' };

export type { Report } from './vibench.ts';

export const SESSION_VARIABLE = 'VIBENCH_PI_SESSION';

/** Skills that make an Agent work through the user's terminal panes: not for a session Vibench runs. */
const HIDDEN_SKILLS = ['herdr', 'herdr-coordinator'];

/** The path of the extension; written again when somebody changed it. */
export function writeExtension(stateDir: string): string {
  const dir = join(stateDir, 'pi');
  const file = ownProgram(dir, 'vibench.ts', extension as unknown as string);
  if (!file) throw new CommandError('internal_error', `cannot write the Pi extension into ${dir}`);
  return file;
}

/** The value of SESSION_VARIABLE. Credentials are only named in it. */
export function sessionVariable(
  { model, mcpServers, mcpToolTimeoutMs, systemAppend }: OpenOptions,
  resumed = false,
): string {
  const wanted: Wanted = {
    resumed,
    model,
    servers: (mcpServers ?? []).map(({ name, url, bearerTokenEnv }) => ({ name, url, bearerTokenEnv })),
    callTimeoutMs: mcpToolTimeoutMs ?? 60_000,
    words: systemAppend,
    hiddenSkills: HIDDEN_SKILLS,
  };
  return JSON.stringify(wanted);
}

/** The report, when that is what the line is. */
export function reportIn(event: JsonObject): Report | undefined {
  if (event.type !== 'extension_ui_request' || event.method !== 'setStatus' || event.statusKey !== 'vibench')
    return undefined;
  return JSON.parse(String(event.statusText)) as Report;
}
