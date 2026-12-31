import type { AgentId } from '@vibench/protocol';

export interface TerminalVariables {
  passed: Record<string, string>;
  names: string[];
}

let terminal: TerminalVariables = { passed: {}, names: [] };

export function setTerminalVariables(variables: TerminalVariables): void {
  terminal = variables;
}

/** Start each read from scratch. A previous snapshot must not keep a removed export alive. */
export function dispatcherEnvironment(env = process.env): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('VIBENCH_')));
}

/**
 * The environment of every claude and codex process the dispatcher starts, sessions and probes,
 * and of git and other device-check tools: the dispatcher's own without its VIBENCH_ variables, plus the session's env
 * (session.start, v9; git gets none).
 * Those variables configure the dispatcher; in dev, stack and e2e VIBENCH_DISPATCHER_TOKEN is the
 * server's dispatcherSecret, and a dispatcher started inside a Vibench session carries that
 * session's VIBENCH_SESSION and VIBENCH_SESSION_AUTH.
 */
export function agentEnvironment(env: Record<string, string> = {}): Record<string, string | undefined> {
  const inherited = dispatcherEnvironment();
  if (terminal.passed.SSH_AUTH_SOCK) inherited.SSH_AUTH_SOCK = terminal.passed.SSH_AUTH_SOCK;
  return { ...terminal.passed, ...inherited, ...env };
}

/**
 * Tells every session the Vibench home this Dispatcher runs from. The command line replaces itself with the
 * Server's version only when it is `<that home>/bin/vibench` (apps/cli/src/update.ts, same name; KI-94): a
 * session that writes out another home's command line, ~/.vibench/bin/vibench in a dev or stack session, then
 * reads as usual and leaves that binary alone. Ours wins over the Server's env.
 */
export const DEVICE_HOME_VARIABLE = 'VIBENCH_DEVICE_HOME';

export function sessionEnvironment(
  env: Record<string, string> | undefined,
  vibenchHome: string,
  agent: AgentId,
): Record<string, string> {
  const result: Record<string, string> = { ...env, [DEVICE_HOME_VARIABLE]: vibenchHome };
  // Codex already loads the exports in its own shell snapshot.
  if (agent !== 'codex' && terminal.names.length) result.VIBENCH_TERMINAL_ONLY = terminal.names.join(' ');
  else delete result.VIBENCH_TERMINAL_ONLY;
  return result;
}
