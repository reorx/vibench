// The `vibench` command line the agents of a session run (apps/cli), as it ships: the binary that
// `bun build --compile` makes, compiled straight into the run's Vibench home (<run>/vibench-home/bin)
// so that neither apps/cli/dist (which dev's server hands out) nor the real ~/.vibench/bin is touched.
// The server of the run hands out the same file (VIBENCH_CLI_BINARY), and both carry the checkout's
// version, so the command line never replaces itself during a run.
import { execFile, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { vibenchPaths } from '@vibench/home';
import { E2E_DIR, type Run, childEnv } from './run.ts';
import { assertRunHome, runVibenchHome } from './vibench-home.ts';

const CLI_DIR = resolve(E2E_DIR, '..', 'cli');

/** Compiles the command line to <run>/vibench-home/bin/vibench and returns its path. */
export function buildCli(run: Run): string {
  const home = runVibenchHome(run);
  assertRunHome(run, home);
  const binary = vibenchPaths(home).cli;
  mkdirSync(dirname(binary), { recursive: true });
  // apps/cli's `build` script, with the run directory as the output.
  const build = spawnSync(
    'mise',
    ['exec', '--', 'bun', 'build', '--compile', 'src/main.ts', '--outfile', binary],
    { cwd: CLI_DIR, env: childEnv({}), encoding: 'utf8' },
  );
  writeFileSync(join(run.logDir, 'cli-build.log'), `${build.stdout}${build.stderr}`);
  if (build.status !== 0) throw new Error(`compiling apps/cli failed:\n${build.stdout}${build.stderr}`);
  return binary;
}

/**
 * The credential a session's agent gets in VIBENCH_SESSION_AUTH: base64url(HMAC-SHA256(dispatcher
 * secret, 'vibench-cli:' + session id)). Written from kb/docs/server-api.md ("会话的环境变量").
 */
export function cliCredential(secret: string, sessionId: string): string {
  return createHmac('sha256', secret).update(`vibench-cli:${sessionId}`).digest('base64url');
}

/** The three variables the server puts in the environment of a session's agent. */
export function sessionVariables(serverUrl: string, secret: string, sessionId: string): Record<string, string> {
  return {
    VIBENCH_URL: serverUrl,
    VIBENCH_SESSION: sessionId,
    VIBENCH_SESSION_AUTH: cliCredential(secret, sessionId),
  };
}

export interface CliRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the command line the way a shell outside any session would, plus `variables`: none of the
 * VIBENCH_ variables of the surrounding environment, and a HOME of the run's own, so that nothing of
 * the user's home is read or written. An upgrade would replace the binary itself, in the run directory.
 */
export function runCli(run: Run, binary: string, args: string[], variables: Record<string, string> = {}): CliRun {
  const home = join(run.root, 'cli-home');
  mkdirSync(home, { recursive: true });
  const result = spawnSync(binary, args, {
    cwd: run.root,
    env: childEnv({ HOME: home, ...variables }),
    encoding: 'utf8',
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * runCli without blocking the test process: needed when the command makes the server ask the main
 * dispatcher something (`vibench issue` delivers the issue's attachments first), since that
 * dispatcher reaches the server through a relay in this process.
 */
export function runCliAsync(run: Run, binary: string, args: string[], variables: Record<string, string> = {}): Promise<CliRun> {
  const home = join(run.root, 'cli-home');
  mkdirSync(home, { recursive: true });
  return new Promise((resolve) => {
    execFile(binary, args, { cwd: run.root, env: childEnv({ HOME: home, ...variables }), encoding: 'utf8' }, (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }),
    );
  });
}
