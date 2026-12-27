// How every Pi process is started: its arguments for the three kinds of session, its environment, its files.
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CommandError } from '../../errors.ts';
import type { RecordProcess } from '../../orphans.ts';
import { agentEnvironment } from '../environment.ts';
import type { OpenOptions } from '../interface.ts';
import { PiRpc, type PiRpcHandlers } from './rpc.ts';

const PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'];

export interface PiProcessOptions {
  /** The dispatcher's; Pi's part of it is `pi/`. */
  stateDir: string;
  /** An HTTP(S) proxy URL; unset: Pi connects directly, whatever proxy the dispatcher has itself. */
  proxy?: string;
  record?: RecordProcess;
  /** How long a session whose stdin was closed gets to end its commands and exit. */
  exitGraceMs?: number;
  /** Where the latest version is published; tests give their own. */
  releases?: string;
}

/**
 * - user: Pi as the user has it, with our tools added.
 * - tools_only: nothing but our prompt and our tools.
 * - project: our prompt and our tools, and it can read the project and has its instructions and skills.
 */
type Kind = 'user' | 'tools_only' | 'project';

/** Throws capability_unavailable for anything but the three. */
export function kindOf(options: OpenOptions): Kind {
  const { permissions, cli, planMode, systemPrompt, mcpStrict, builtinTools, loadSettings } = options;
  const refused = [
    ...(permissions !== 'full' ? [`${permissions} permissions`] : []),
    ...(cli !== undefined ? ['cli'] : []),
    ...(planMode ? ['planMode'] : []),
  ];
  const ours = systemPrompt !== undefined && mcpStrict === true;
  if (!refused.length && ours && builtinTools === 'none' && loadSettings === false) return 'tools_only';
  if (!refused.length && ours && builtinTools === 'read_bash' && loadSettings === true) return 'project';
  if (systemPrompt !== undefined) refused.push('this systemPrompt combination');
  if (mcpStrict && systemPrompt === undefined) refused.push('mcpStrict');
  if (systemPrompt === undefined && builtinTools !== undefined && builtinTools !== 'all')
    refused.push(`builtinTools ${builtinTools}`);
  if (systemPrompt === undefined && loadSettings === false) refused.push('loadSettings false');
  if (refused.length) throw new CommandError('capability_unavailable', `Pi sessions cannot take ${refused.join(', ')}`);
  return 'user';
}

/** What the three have in common comes first; --append-system-prompt '' keeps the user's APPEND_SYSTEM.md out. */
export function piArguments(
  options: OpenOptions,
  files: { extension: string; prompt?: string },
  resumeId?: string,
): string[] {
  const { model, effort, sessionId = randomUUID(), mcpServers = [] } = options;
  const kind = kindOf(options);
  const ours = mcpServers.map(({ name }) => `mcp__${name}__*`);
  const prompt = ['--system-prompt', files.prompt ?? '', '--append-system-prompt', ''];
  return [
    '--mode',
    'rpc',
    '-e',
    files.extension,
    ...(model === undefined ? [] : ['--model', model]),
    ...(effort === undefined ? [] : ['--thinking', effort]),
    // A session with a name is not given one by an extension of the user's, which would ask a model for it.
    ...(resumeId === undefined ? ['--name', `vibench-${sessionId.slice(-8)}`] : ['--session', resumeId]),
    ...{
      user: ['--approve'],
      tools_only: [
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-themes',
        '--no-context-files',
        '--no-approve',
        '--tools',
        ours.join(','),
        ...prompt,
      ],
      project: [
        '--no-extensions',
        '--no-prompt-templates',
        '--no-themes',
        '--approve',
        '--tools',
        ['read', 'bash', ...ours].join(','),
        ...prompt,
      ],
    }[kind],
  ];
}

/** The environment of a Pi process. inherited is for tests: the dispatcher's own, cleaned (environment.ts). */
export function piEnvironment(
  proxy: string | undefined,
  inherited: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const dropped = new Set([...PROXY_VARIABLES, ...PROXY_VARIABLES.map((name) => name.toLowerCase())]);
  return {
    ...Object.fromEntries(Object.entries(inherited).filter(([name]) => !dropped.has(name))),
    // What is on this machine, a model of the user's among them, is not behind the proxy.
    ...(proxy && { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: 'localhost,127.0.0.1,::1' }),
  };
}

export function startPi(
  path: string,
  { proxy, record, exitGraceMs = 5000 }: PiProcessOptions,
  { args, cwd, env }: { args: string[]; cwd: string; env?: Record<string, string> },
  handlers: PiRpcHandlers,
): PiRpc {
  return new PiRpc(
    {
      agent: 'pi',
      name: 'Pi',
      command: path,
      args,
      env: piEnvironment(proxy, agentEnvironment(env)),
      cwd,
      // It ends the commands it runs, each in a process group of its own, that a signal to its own does not reach.
      exitGraceMs,
      // An extension of the user's can print whatever it likes.
      skipNonJson: true,
      record,
    },
    handlers,
  );
}

const promptsDir = (stateDir: string) => join(stateDir, 'pi', 'prompts');

/** The system prompt as a file, for Pi to read as it starts: on the command line everybody on the machine sees it. */
export function writePrompt(stateDir: string, { sessionId = randomUUID(), systemPrompt }: OpenOptions) {
  if (systemPrompt === undefined) return undefined;
  const dir = promptsDir(stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${encodeURIComponent(sessionId)}.md`);
  writeFileSync(path, systemPrompt, { mode: 0o600 });
  return { path, remove: () => rmSync(path, { force: true }) };
}

/** What a dispatcher that was killed while it opened a session left behind. */
export function removePrompts(stateDir: string): void {
  rmSync(promptsDir(stateDir), { recursive: true, force: true });
}
