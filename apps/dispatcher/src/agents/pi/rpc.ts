// Pi's RPC over its stdin and stdout (stdio-process.ts): commands carry an id, a response carries it back, every other
// line is an event. What they mean is the driver's (kb/notes/2026-12-25-pi-rpc-behavior.md, section 4).
import type { JsonObject } from '@vibench/protocol';
import { CommandError } from '../../errors.ts';
import { StdioProcess, type ProcessExit, type StdioProcessOptions } from '../stdio-process.ts';
import type { PiAnswer } from './turns.ts';

export interface PiRpcHandlers {
  event(event: JsonObject): void;
  /** A dialog of one of the user's extensions, that nobody is there to answer. It has been cancelled. */
  cancelled(method: string): void;
  /** Once, after the whole process group is gone. */
  exit(exit: ProcessExit): void;
}

/** The ones Pi waits for an answer to; the others only say something. */
const DIALOGS = ['select', 'confirm', 'input', 'editor'];

interface Pending {
  answered(answer: PiAnswer): void;
  gone(error: Error): void;
}

export class PiRpc {
  private readonly process: StdioProcess;
  private readonly pending = new Map<string, Pending>();
  private seq = 0;

  constructor(
    private readonly options: StdioProcessOptions,
    private readonly handlers: PiRpcHandlers,
  ) {
    this.process = new StdioProcess(options, {
      frame: (value) => this.receive(value),
      over: (error) => this.over(error),
      exit: (exit) => handlers.exit(exit),
    });
  }

  get pid(): number {
    return this.process.pid;
  }

  /**
   * Resolves once the command is written. answered gets the response as it is read, before the line after it, or never
   * when the process goes first.
   */
  send(
    command: JsonObject,
    answered: (answer: PiAnswer) => void,
    gone: (error: Error) => void = () => {},
  ): Promise<void> {
    if (!this.process.open) return Promise.reject(new CommandError('agent_disconnected', 'Pi is not running'));
    const id = `q${++this.seq}`;
    this.pending.set(id, { answered, gone });
    return this.process.write({ id, ...command });
  }

  /** The data of the response. Fails with what Pi says against it, or as the process goes. */
  request(command: JsonObject, signal?: AbortSignal): Promise<JsonObject> {
    const { promise, resolve, reject } = Promise.withResolvers<JsonObject>();
    const abort = () => reject(new CommandError('agent_timeout', `Pi did not answer ${String(command.type)}`));
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort, { once: true });
    this.send(
      command,
      (answer) => {
        if ('data' in answer) resolve(answer.data);
        else reject(new CommandError('internal_error', `Pi ${String(command.type)} failed: ${answer.error}`));
      },
      reject,
    ).catch(reject);
    return promise.finally(() => signal?.removeEventListener('abort', abort));
  }

  close(): Promise<void> {
    return this.process.close();
  }

  private receive(value: unknown): void {
    if (!isObject(value) || typeof value.type !== 'string')
      throw new CommandError('agent_protocol_error', 'Pi wrote a line without a type');
    if (value.type === 'response') return this.answer(value);
    if (value.type === 'extension_ui_request' && DIALOGS.includes(String(value.method))) {
      // A failed write ends the process, which is reported by itself.
      this.process.write({ type: 'extension_ui_response', id: value.id, cancelled: true }).catch(() => {});
      return this.handlers.cancelled(String(value.method));
    }
    this.handlers.event(value);
  }

  private answer({ id, success, data, error }: JsonObject): void {
    const pending = this.pending.get(String(id));
    if (!pending) return;
    this.pending.delete(String(id));
    if (success === true) pending.answered({ data: isObject(data) ? data : {} });
    else pending.answered({ error: String(error) });
  }

  private over(error: Error): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const { gone } of waiting) gone(error);
  }
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
