// agent.inspect: the version, the providers that are signed in and their models, asked of a Pi process that loads nothing
// of the user's but the sign-in and the settings, and leaves no session behind. auth.json is never read by us.
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AgentInspection } from '@vibench/protocol';
import { CommandError } from '../../errors.ts';
import { agentEnvironment } from '../environment.ts';
import { versionIn } from '../maintenance.ts';
import { runCommand, startRecorded, type Ran } from '../run-command.ts';
import { modelDirectory, type NativeModel } from './models.ts';
import { piEnvironment, startPi, type PiProcessOptions } from './process.ts';

/** How long the directory of models may take to be fetched; the one Pi has already is used after that. */
const REFRESH_MS = 5000;
const NOT_SIGNED_IN = {
  code: 'agent_not_authenticated',
  message: 'Pi is signed in to no provider: run pi on the device and use /login',
} as const;
const ALONE = [
  '--no-extensions',
  '--no-skills',
  '--no-prompt-templates',
  '--no-themes',
  '--no-context-files',
  '--no-approve',
];

export function notInstalled(message: string): AgentInspection {
  return {
    agent: 'pi',
    installed: false,
    authenticated: false,
    models: [],
    error: { code: 'agent_not_found', message },
  };
}

export async function inspectPi(
  path: string,
  options: PiProcessOptions,
  signal: AbortSignal,
): Promise<AgentInspection> {
  // Nothing is started for a Pi that is not there.
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return notInstalled(`Pi executable not found: ${path}`);
  const [version] = await Promise.all([
    runPi(path, ['--version'], options, signal),
    // It has models the release did not know of when it came out. Offline, or too slow: those Pi has are listed.
    runPi(path, ['update', '--models'], options, AbortSignal.any([signal, AbortSignal.timeout(REFRESH_MS)])),
  ]);
  signal.throwIfAborted();
  if (version.code === 127) return notInstalled(`Pi cannot run: ${version.output.trim()}`);
  const found = versionIn(version.stdout);
  const known = { agent: 'pi', installed: true, ...(found && { version: found }) } as const;
  const { native, state } = await directory(path, options, signal);
  if (!native.length) return { ...known, account: null, authenticated: false, models: [], error: NOT_SIGNED_IN };
  const providers = [...new Set(native.map(({ provider }) => provider))];
  return {
    ...known,
    account: { label: providers.join(', ') },
    authenticated: true,
    models: modelDirectory(native, state),
  };
}

async function directory(path: string, options: PiProcessOptions, signal: AbortSignal) {
  const rpc = startPi(
    path,
    options,
    { args: ['--mode', 'rpc', '--no-session', ...ALONE], cwd: tmpdir() },
    { event: () => {}, cancelled: () => {}, exit: () => {} },
  );
  try {
    const [{ models }, state] = await Promise.all([
      rpc.request({ type: 'get_available_models' }, signal),
      rpc.request({ type: 'get_state' }, signal),
    ]);
    if (!Array.isArray(models)) throw new CommandError('agent_protocol_error', 'Pi does not list its models');
    return { native: models as NativeModel[], state };
  } finally {
    await rpc.close();
  }
}

/** One command of Pi to its end; in its own process group and recorded, as every Agent process. */
export function runPi(
  path: string,
  args: string[],
  { proxy, record }: PiProcessOptions,
  signal: AbortSignal,
): Promise<Ran> {
  return runCommand(startRecorded('pi', record), path, args, { env: piEnvironment(proxy, agentEnvironment()), signal });
}
