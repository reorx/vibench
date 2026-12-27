// JSON-RPC over the stdin and stdout of an Agent process (stdio-process.ts): pairing responses with requests. What the
// messages mean is the driver's.
import type { JsonObject } from '@vibench/protocol';
import { CommandError } from '../errors.ts';
import { StdioProcess, type ProcessExit, type StdioProcessOptions } from './stdio-process.ts';

export type { ProcessExit } from './stdio-process.ts';

/** A notification or request of the Agent whose JSON-RPC envelope has been checked. */
export type NativeMessage = JsonObject & { method: string; id?: string | number; params?: JsonObject };

export interface StdioRpcHandlers {
  message(message: NativeMessage): void;
  /** Once, after the whole process group is gone. */
  exit(exit: ProcessExit): void;
}

export interface StdioRpcOptions extends StdioProcessOptions {
  /** Frames carry `"jsonrpc":"2.0"`. */
  jsonrpc: boolean;
  /** How long a request waits for its response, unless it says otherwise. */
  timeoutMs: number;
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** null: no deadline. */
  timeoutMs?: number | null;
  /**
   * The Agent's answer as it is read, before the line after it: a promise's callback runs only once every line
   * that came together has been handed over. Not called when the request ends any other way.
   */
  answered?: (outcome: { result: unknown } | { error: RpcError }) => void;
}

/** A request on its way: written once the process has its frame, response when it answers. */
export interface SentRequest {
  written: Promise<void>;
  response: Promise<unknown>;
}

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** What a driver uses of it; a test can stand in for the process. */
export type RpcConnection = Pick<
  StdioRpc,
  'pid' | 'open' | 'skippedLines' | 'request' | 'send' | 'notification' | 'respond' | 'close'
>;

interface Pending {
  answered?: RequestOptions['answered'];
  resolve(value: unknown): void;
  reject(error: Error): void;
  clear(): void;
}

export class StdioRpc {
  private readonly process: StdioProcess;
  private readonly pending = new Map<number, Pending>();
  private seq = 0;

  constructor(
    private readonly options: StdioRpcOptions,
    private readonly handlers: StdioRpcHandlers,
  ) {
    this.process = new StdioProcess(options, {
      frame: (value) => this.receive(value),
      over: (error) => this.rejectPending(error),
      exit: (exit) => handlers.exit(exit),
    });
  }

  get pid(): number {
    return this.process.pid;
  }

  /** Takes messages; false from the first sign of the end: closing, a failure, the exit. */
  get open(): boolean {
    return this.process.open;
  }

  /** Lines of stdout that were not JSON. Never their text: it can hold a login address. */
  get skippedLines(): number {
    return this.process.skippedLines;
  }

  request(method: string, params: JsonObject, options: RequestOptions = {}): Promise<unknown> {
    const { written, response } = this.send(method, params, options);
    // The response fails with the process; the write is only of use to whoever asks send for it.
    written.catch(() => {});
    return response;
  }

  send(
    method: string,
    params: JsonObject,
    { signal, timeoutMs = this.options.timeoutMs, answered }: RequestOptions = {},
  ): SentRequest {
    const { name } = this.options;
    if (!this.open) {
      const closed = Promise.reject(new CommandError('agent_disconnected', `${name} transport is closed`));
      closed.catch(() => {});
      return { written: closed, response: closed };
    }
    signal?.throwIfAborted();
    const id = ++this.seq;
    const response = new Promise<unknown>((resolve, reject) => {
      const giveUp = (why: string) => {
        this.pending.delete(id);
        clear();
        reject(new CommandError('agent_timeout', `${name} ${method} ${why}`));
      };
      const abort = () => giveUp('cancelled');
      const timer = timeoutMs === null ? undefined : setTimeout(() => giveUp('receipt timed out'), timeoutMs);
      const clear = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      };
      this.pending.set(id, { answered, resolve, reject, clear });
      signal?.addEventListener('abort', abort, { once: true });
    });
    return { written: this.write({ id, method, params }), response };
  }

  notification(method: string, params?: JsonObject): void {
    // A broken stdin ends the process (its own error event): nobody waits for a notification.
    this.write({ method, ...(params && { params }) }).catch(() => {});
  }

  /** response.$error answers with a JSON-RPC error: a request we do not know never gets an invented success. */
  async respond(id: string | number, response: JsonObject): Promise<void> {
    if (!this.open) throw new CommandError('agent_disconnected', `${this.options.name} transport is closed`);
    await this.write(response.$error ? { id, error: response.$error } : { id, result: response });
  }

  close(): Promise<void> {
    return this.process.close();
  }

  private write(frame: JsonObject): Promise<void> {
    return this.process.write(this.options.jsonrpc ? { jsonrpc: '2.0', ...frame } : frame);
  }

  private receive(value: unknown): void {
    this.check(isObject(value), 'frame');
    if ('method' in value) {
      const { id, method, params } = value;
      this.check(isText(method) && !('result' in value) && !('error' in value), 'method envelope');
      this.check(id === undefined || isText(id) || Number.isSafeInteger(id), 'request id');
      this.check(params === undefined || isObject(params), 'params');
      this.handlers.message(value as NativeMessage);
      return;
    }
    const { id } = value;
    this.check(isText(id) || Number.isSafeInteger(id), 'response id');
    this.check('result' in value !== 'error' in value, 'result/error');
    const rejection = 'error' in value ? this.rpcError(value.error) : undefined;
    // Our request ids are numbers: a string id answers nothing we sent.
    if (typeof id !== 'number') return;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    entry.clear();
    entry.answered?.(rejection ? { error: rejection } : { result: value.result });
    if (rejection) entry.reject(rejection);
    else entry.resolve(value.result);
  }

  private rpcError(error: unknown): RpcError {
    this.check(
      isObject(error) && Number.isSafeInteger(error.code) && typeof error.message === 'string',
      'error.code/message',
    );
    return new RpcError(error.code as number, error.message as string);
  }

  private check(condition: unknown, field: string): asserts condition {
    if (!condition)
      throw new CommandError('agent_protocol_error', `${this.options.name} JSON-RPC: incompatible ${field}`);
  }

  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) {
      entry.clear();
      entry.reject(error);
    }
    this.pending.clear();
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}
