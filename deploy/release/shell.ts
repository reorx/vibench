// How the stable release runs other programs: without a terminal, their messages on standard error, a failure thrown.
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, renameSync } from 'node:fs';

export const read = (path: string) => readFileSync(path, 'utf8');

export const run = (cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();

/** For a program whose output is for a person: all of it goes to standard error, which leaves ours for the result. */
export function show(cmd: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  execFileSync(cmd, args, { ...options, stdio: ['ignore', 2, 2] });
}

/** Nobody answered, so nothing is known about what is public now. Not for an answer that says no. */
export class Unreachable extends Error {}

const signs = [
  /^curl: \((5|6|7|16|18|28|35|52|55|56|92)\)/m,
  /(returned error:|HTTP) (408|429|5\d\d)\b/,
  /net\/http: |dial tcp|i\/o timeout|\bEOF$|error connecting to|Timeout trying to log in/m,
  /SSL_connect|SSL_ERROR|connection (reset|refused|timed out)|could ?n[o']t (resolve|connect)|no such host/i,
];
/** An answer that says no. curl ends with 56 for it as well, over HTTP/2. */
const refused = /returned error: 4(?!08|29)\d\d\b/;
/** Whether this is how curl, gh or git say that there was no answer. */
export const unanswered = (text: string) => !refused.test(text) && signs.some((sign) => sign.test(text));

/**
 * For what only reads the network: asks again after each of `waits`, in seconds, while there is no answer. Not for a
 * change, which may have been made although nobody said so, but for one that replaces what it left (`makeAgain`).
 */
export function ask<T>(question: () => T, waits = [2, 5, 10]): T {
  for (let tries = 1; ; tries++)
    try {
      return question();
    } catch (error) {
      const said = String((error as { stderr?: unknown }).stderr ?? '').trim();
      if (!unanswered(said)) throw error;
      if (tries > waits.length)
        throw new Unreachable(
          `连不上，试了 ${tries} 次，线上现在是什么样没有读到。网络恢复后重跑同一条命令。最后一次：` +
            said.replaceAll(/\s*\n\s*/g, ' '),
        );
      run('sleep', String(waits[tries - 1]));
    }
}

const answer = (cmd: string, args: string[]) =>
  // Without `stdio` its messages go to standard error and into the error, which `ask` reads.
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, input: '' }).trim();

/** `run` for a program that only reads the network. */
export const look = (cmd: string, ...args: string[]) => ask(() => answer(cmd, args));

/**
 * For a change that can be made again whatever became of it the last time: a file of a draft, which is replaced. The
 * waits are longer than for a question: it was cut off after minutes.
 */
export const makeAgain = (cmd: string, ...args: string[]) => ask(() => answer(cmd, args), [10, 30, 60, 120]);

/** `look` for a command that runs for hours with nobody there: a network that is away for a quarter of an hour. */
export const lookLong = (cmd: string, ...args: string[]) =>
  ask(() => answer(cmd, args), [5, 10, 30, 60, 120, 300, 300, 300]);

/**
 * For reading back what was just changed on GitHub, whose answers can be some seconds behind: reads until `read` does
 * not throw, for half a minute.
 */
export function settled<T>(read: () => T): T {
  for (let tries = 1; ; tries++)
    try {
      return read();
    } catch (error) {
      if (error instanceof Unreachable || tries > 15) throw error;
      run('sleep', '2');
    }
}

/** Keeps the output of a download in `file`, which is only there once all of it is. */
export function save(file: string, cmd: string, ...args: string[]): void {
  ask(() => {
    const out = openSync(file + '.part', 'w');
    try {
      execFileSync(cmd, args, { stdio: ['ignore', out, 'pipe'], timeout: 600_000 });
    } finally {
      closeSync(out);
    }
  });
  renameSync(file + '.part', file);
}

export const pnpm = (...args: string[]) => run('pnpm', '-s', ...args);

export const curl = (...args: string[]) =>
  look('curl', '-fsS', '--proto', '=https', '--connect-timeout', '10', '--max-time', '30', ...args);
