import { stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { ReadableStreamDefaultReader } from 'node:stream/web';
import type { Logger } from '../log.ts';
import { dispatcherEnvironment, setTerminalVariables, type TerminalVariables } from './environment.ts';
import { ProcessGroup } from './process-group.ts';

type Environment = Record<string, string | undefined>;
type Exists = (path: string) => Promise<boolean>;
const reserved =
  /^(VIBENCH_|CLAUDE|ANTHROPIC_|CODEX_|OPENAI_|GEMINI_|PI_|HERDR_|__)|^(HOME|PATH|PWD|OLDPWD|SHELL|SHLVL|TMPDIR|USER|LOGNAME|_)$/;
const interactive = /^(EDITOR|VISUAL|PAGER|BROWSER|MANPAGER|GIT_EDITOR|GIT_PAGER)$/;

/** Only a single existing absolute path or a locale. Never put arbitrary shell output into the list of names. */
export async function sortVariables(
  terminal: Record<string, string>,
  own: Environment,
  exists: Exists,
): Promise<TerminalVariables> {
  const passed: Record<string, string> = {};
  const names: string[] = [];
  await Promise.all(
    Object.entries(terminal).map(async ([name, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || reserved.test(name)) return;
      const present = Object.hasOwn(own, name) && own[name] !== undefined;
      if (present && (name !== 'SSH_AUTH_SOCK' || own[name] === value)) return;
      const automatic = !interactive.test(name) && !/_PROXY$/i.test(name);
      if (
        automatic &&
        (name === 'LANG' ||
          name.startsWith('LC_') ||
          (value.startsWith('/') && !value.includes(':') && (await exists(value))))
      ) {
        passed[name] = value;
      } else if (!present) names.push(name);
    }),
  );
  return { passed, names: names.sort() };
}

class ReadFailure extends Error {}

interface ReadOptions {
  shell?: string;
  env?: Environment;
  timeoutMs?: number;
  exists?: Exists;
  signal?: AbortSignal;
  cleanup?: (stopping: Promise<void>) => void;
}

/** A broken startup script can fill memory well before the deadline. */
async function readOutput(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder();
  let output = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return output + decoder.decode();
    bytes += value.byteLength;
    if (bytes > 4 * 1024 * 1024) throw new ReadFailure('output limit');
    output += decoder.decode(value, { stream: true });
  }
}

function parseDump(text: string, marker: string) {
  const start = text.indexOf(marker);
  if (start < 0 || !text.endsWith('\0')) throw new ReadFailure('marker');
  const entries: [string, string][] = [];
  for (const pair of text.slice(start + marker.length).split('\0')) {
    const at = pair.indexOf('=');
    if (at > 0) entries.push([pair.slice(0, at), pair.slice(at + 1)]);
  }
  return Object.fromEntries(entries);
}

const existsOnDisk: Exists = (path) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** One deadline covers both the detached shell and the filesystem. Never log stdout, stderr or a native error. */
export async function readTerminal({
  shell = process.env.SHELL,
  env = process.env,
  timeoutMs = 10_000,
  exists = existsOnDisk,
  signal,
  cleanup,
}: ReadOptions = {}): Promise<TerminalVariables> {
  if (!shell || !['bash', 'zsh', 'fish'].includes(basename(shell))) throw new ReadFailure('unsupported');
  const own = dispatcherEnvironment(env);
  const marker = crypto.randomUUID();
  const child = Bun.spawn([shell, '-lic', "printf '%s' '" + marker + "'; exec /usr/bin/env -0"], {
    env: { ...own, VIBENCH_READING_ENVIRONMENT: '1' },
    cwd: own.HOME,
    detached: true,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const expired = Promise.withResolvers<never>();
  const timer = setTimeout(() => expired.reject(new ReadFailure('timeout')), timeoutMs);
  const abort = () => expired.reject(new ReadFailure('stopped'));
  signal?.addEventListener('abort', abort, { once: true });
  const reader = child.stdout.getReader();
  const read = Promise.all([child.exited, readOutput(reader)]).then(([code, text]) => {
    if (code !== 0) throw new ReadFailure('exit');
    return sortVariables(parseDump(text, marker), own, exists);
  });
  try {
    return await Promise.race([read, expired.promise]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    // Stop reading even when the shell already exited and a descendant inherited the pipe.
    const stopped =
      child.exitCode === null && child.signalCode === null
        ? new ProcessGroup(child.pid, 'terminal shell', 100).stop()
        : undefined;
    const done = Promise.all([reader.cancel(), stopped]).then(() => {});
    if (cleanup) cleanup(done);
    else await done;
  }
}

export class TerminalEnvironment {
  private readonly stop = new AbortController();
  private reading?: Promise<void>;
  private readonly pending = new Set<Promise<void>>();
  private cleanupFailed = false;

  constructor(
    private readonly log: Logger,
    private readonly read: (options: ReadOptions) => Promise<TerminalVariables> = readTerminal,
  ) {
    this.refresh();
  }

  /** The first open waits for startup, later ones only for a refresh already started by the previous open. */
  get ready(): Promise<void> {
    return this.reading ?? Promise.resolve();
  }

  refresh(): void {
    if (!this.stop.signal.aborted) this.reading ??= this.update();
  }

  cancel(): void {
    this.stop.abort();
  }

  async close(): Promise<void> {
    this.cancel();
    await this.reading;
    await Promise.all(this.pending);
    if (this.cleanupFailed) throw new Error('terminal shell cleanup failed');
  }

  /** A timed out shell's TERM/KILL grace period must not delay a session past the deadline. */
  private cleanup(stopping: Promise<void>): void {
    const pending = stopping
      .catch(() => {
        this.cleanupFailed = true;
        this.log.warn('terminal shell cleanup failed');
      })
      .finally(() => this.pending.delete(pending));
    this.pending.add(pending);
  }

  private async update(): Promise<void> {
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    try {
      const variables = await this.read({ signal: this.stop.signal, cleanup: (p) => this.cleanup(p) });
      if (this.stop.signal.aborted) return;
      setTerminalVariables(variables);
      this.log.info('terminal environment read', {
        passed: Object.keys(variables.passed).length,
        names: variables.names.length,
        ms: elapsed(),
      });
    } catch (error) {
      if (!this.stop.signal.aborted)
        this.log.warn('terminal environment unavailable', {
          reason: error instanceof ReadFailure ? error.message : 'read failed',
          ms: elapsed(),
        });
    } finally {
      this.reading = undefined;
    }
  }
}
