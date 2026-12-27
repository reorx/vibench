// An Agent process that talks over its stdin and stdout, one JSON value per line: the process group and its record,
// framing, and its end. What the values are is the layer's above (stdio-rpc.ts for JSON-RPC, pi/rpc.ts for Pi).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AgentId, JsonObject } from '@vibench/protocol';
import { CommandError } from '../errors.ts';
import type { RecordProcess } from '../orphans.ts';
import { yielding } from './priority.ts';

export interface ProcessExit {
  code: number | null;
  signal: string | null;
  error?: { message: string; detail?: string };
}

export interface StdioProcessHandlers {
  /** One line of stdout. An error it throws ends the process. */
  frame(value: unknown): void;
  /** From now on nothing is answered: it failed, is being closed or has exited. Can come more than once. */
  over(error: Error): void;
  /** Once, after the whole process group is gone. */
  exit(exit: ProcessExit): void;
}

export interface StdioProcessOptions {
  agent: AgentId;
  /** What the Agent is called in error messages. */
  name: string;
  command: string;
  args: string[];
  /** The whole environment of the process, not additions to the dispatcher's. */
  env: Record<string, string | undefined>;
  cwd?: string;
  /** How long a process whose stdin was closed gets to exit by itself before SIGTERM. */
  exitGraceMs: number;
  /** How long a process gets to be gone after SIGTERM, then after SIGKILL; 2 s each unless given. */
  signalWaitMs?: { term: number; kill: number };
  /** A stdout line that is not JSON is counted and skipped; without it the line ends the process. */
  skipNonJson?: boolean;
  record?: RecordProcess;
}

const SIGNAL_WAIT_MS = { term: 2000, kill: 2000 };
const STDERR_KEPT = 64 * 1024;

export class StdioProcess {
  readonly pid: number;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly done: Promise<void>;
  private stderr = '';
  private failure?: Error;
  private ended = false;
  private closing?: Promise<void>;
  private fragments: Buffer[] = [];
  private bufferedBytes = 0;
  private skipped = 0;

  constructor(
    private readonly options: StdioProcessOptions,
    private readonly handlers: StdioProcessHandlers,
  ) {
    const { command, args, env, cwd, name } = options;
    // One step below the dispatcher, with the commands it runs. A separate process group lets stop kill tool
    // descendants, including after the root exits.
    this.child = spawn(...yielding(command, args, env.PATH), { stdio: 'pipe', detached: true, env: env as NodeJS.ProcessEnv, cwd });
    this.pid = this.child.pid ?? 0;
    // Recorded at once, sessions and probes alike: <state_dir>/agent-processes (orphans.ts).
    if (this.pid) options.record?.(this.pid, options.agent);
    const { promise, resolve } = Promise.withResolvers<void>();
    this.done = promise;
    this.child.once('error', (error) =>
      this.fail(
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? new CommandError('agent_not_found', `${name} executable not found: ${command}`)
          : error,
      ),
    );
    // Descendants may inherit our pipes: waiting for close before killing them deadlocks.
    this.child.once('exit', () => void this.signalGroup('SIGKILL'));
    this.child.once('close', (code, signal) => void this.finish(code, signal).then(resolve));
    this.child.stdin.on('error', (error) => this.fail(error));
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-STDERR_KEPT);
    });
    this.child.stdout.on('data', (chunk: Buffer) => this.readChunk(chunk));
    this.child.stdout.on('error', (error) => this.fail(error));
    this.child.stdout.once('end', () => this.stdoutEnded());
  }

  /** Takes messages; false from the first sign of the end: closing, a failure, the exit. */
  get open(): boolean {
    return !this.ended && !this.closing;
  }

  /** Lines of stdout that were not JSON. Never their text: it can hold a login address. */
  get skippedLines(): number {
    return this.skipped;
  }

  /** Resolves once the process has the line. */
  write(frame: JsonObject): Promise<void> {
    const line = `${JSON.stringify(frame)}\n`;
    return new Promise((resolve, reject) => {
      this.child.stdin.write(line, (error) => (error ? reject(error) : resolve()));
    });
  }

  close(): Promise<void> {
    return (this.closing ??= this.dispose().catch((error) => {
      this.closing = undefined;
      throw error;
    }));
  }

  private readChunk(chunk: Buffer): void {
    // Delimited by LF bytes only. readline also splits on U+2028/U+2029, which are valid inside JSON
    // strings (including command output).
    let start = 0;
    while (start < chunk.length && !this.closing && !this.ended) {
      const end = chunk.indexOf(0x0a, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      this.fragments.push(part);
      this.bufferedBytes += part.length;
      if (end === -1) return;
      const frame = Buffer.concat(this.fragments, this.bufferedBytes);
      this.fragments = [];
      this.bufferedBytes = 0;
      // Decode only complete frames, preserving UTF-8 characters split across chunks.
      this.readFrame(frame);
      start = end + 1;
    }
  }

  private readFrame(frame: Buffer): void {
    const { name, skipNonJson } = this.options;
    let value: unknown;
    // Transport boundaries: distinguish decoding from downstream callback failures.
    // Do not include native parser text: it can quote private tool output.
    try {
      value = JSON.parse(frame.toString('utf8'));
    } catch {
      if (skipNonJson) this.skipped += 1;
      else this.fail(new Error(`Invalid ${name} JSONL frame (${frame.length} bytes)`));
      return;
    }
    try {
      this.handlers.frame(value);
    } catch (error) {
      this.fail(
        error instanceof CommandError
          ? error
          : new Error(`${name} message handler failed: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
  }

  private stdoutEnded(): void {
    if (this.closing || this.ended) return;
    const { name } = this.options;
    this.fail(
      new Error(
        this.bufferedBytes
          ? `${name} stdout ended with incomplete JSONL frame (${this.bufferedBytes} bytes)`
          : `${name} stdout closed before process exit`,
      ),
    );
  }

  private fail(error: Error): void {
    this.failure ??= error;
    this.handlers.over(error);
    void this.close().catch(() => {});
  }

  private async finish(code: number | null, signal: string | null): Promise<void> {
    const { name } = this.options;
    this.ended = true;
    this.handlers.over(new CommandError('agent_disconnected', `${name} process exited`));
    await this.signalGroup('SIGKILL');
    const message = this.failure?.message ?? (code ? `${name} exited (${code})` : undefined);
    this.handlers.exit({ code, signal, ...(message && { error: { message, detail: this.stderr || undefined } }) });
  }

  private async dispose(): Promise<void> {
    const { name, exitGraceMs, signalWaitMs = SIGNAL_WAIT_MS } = this.options;
    this.fragments = [];
    this.bufferedBytes = 0;
    this.handlers.over(new CommandError('agent_disconnected', `${name} transport is closing`));
    this.child.stdin.end();
    // Once it is gone nothing more is signalled: its group number may go to another program.
    if (exitGraceMs && (await this.doneWithin(exitGraceMs))) return;
    await this.signalGroup('SIGTERM');
    if (await this.doneWithin(signalWaitMs.term)) return;
    await this.signalGroup('SIGKILL');
    if (await this.doneWithin(signalWaitMs.kill)) return;
    throw new CommandError('agent_timeout', `${name} process did not exit; PID ownership retained`);
  }

  /** Whether the process is gone, and its exit reported, within ms. */
  private async doneWithin(ms: number): Promise<boolean> {
    const late = Promise.withResolvers<false>();
    const timer = setTimeout(() => late.resolve(false), ms);
    const gone = await Promise.race([this.done.then(() => true), late.promise]);
    clearTimeout(timer);
    return gone;
  }

  private async signalGroup(signal: 'SIGTERM' | 'SIGKILL'): Promise<void> {
    if (!this.pid) return;
    // kill is a subprocess so ESRCH is an exit status, without hiding unrelated JS errors.
    await Bun.spawn(['/bin/kill', `-${signal.slice(3)}`, '--', `-${this.pid}`], { stdout: 'ignore', stderr: 'ignore' })
      .exited;
  }
}
