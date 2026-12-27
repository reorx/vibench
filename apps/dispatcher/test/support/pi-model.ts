// Pi's agent session in memory, as far as turns are concerned: what it does with prompt, clear_queue, abort and
// compact, in which order it says so, and where it can be caught between two states. Written after
// dist/core/agent-session.js and dist/modes/rpc/rpc-mode.js of 1.10.0; scripts/pi-surface.ts checks the orders
// against the real one. Every choice Pi makes by itself is a step the test draws.
import type { JsonObject } from '@vibench/protocol';

/** One of our inputs as Pi has it, or a text of an extension (no key). */
interface Message {
  key?: string;
  text: string;
}

interface Run {
  /** The keys of the inputs it was started with or took from the queue. */
  took: string[];
  /** The prompt whose `started` is due once the run is prepared. */
  prompt?: { id: string };
  stage: 'preparing' | 'compacting' | 'running';
  abort: boolean;
  answered: boolean;
}

interface Prompt {
  id: string;
  message: Message;
}

export interface PiModelOptions {
  draw(below: number): number;
  out(line: JsonObject): void;
  /**
   * Extensions stop runs and compact as they please, and a run of Pi's own may compact before it begins. An input
   * that comes in just then can change places with another: Pi lets nobody see that it has not taken it yet.
   */
  meddling: boolean;
}

export class PiModel {
  /** Lines written to it and not read yet. */
  private readonly stdin: JsonObject[] = [];
  private readonly preflight: Prompt[] = [];
  private readonly deferred: (() => void)[] = [];
  private readonly idleWaiters: (() => void)[] = [];
  private queue: Message[] = [];
  private run?: Run;
  /** agent_settled is being told to the extensions: the run is over, nobody outside has heard. */
  private settling?: { aborted: boolean };
  private manual?: { id?: string; abort: boolean };
  private extensionTexts = 0;
  /** What every run took, in the order they ended. The truth the turns are held against. */
  readonly runs: { took: string[]; aborted: boolean }[] = [];
  readonly handled: string[] = [];
  readonly refused: string[] = [];

  constructor(private readonly options: PiModelOptions) {}

  write(line: JsonObject): void {
    this.stdin.push(line);
  }

  /** Nothing left that it would do by itself. */
  get quiet(): boolean {
    return !this.stdin.length && !this.preflight.length && !this.run && !this.settling && !this.manual;
  }

  /** The things that can happen next. The test draws one; an extension's own doings only while `lively`. */
  moves(lively: boolean): (() => void)[] {
    const moves: (() => void)[] = [];
    if (this.stdin.length) moves.push(() => this.read(this.stdin.shift()!));
    // The same awaits for each: they come out in the order they went in.
    if (this.preflight.length) moves.push(() => this.preflighted(this.preflight[0]!));
    if (this.run) moves.push(() => this.progress(this.run!));
    if (this.settling) moves.push(() => this.settled());
    if (this.manual) moves.push(() => this.compacted());
    if (!lively) return moves;
    if (!this.run && !this.manual) moves.push(() => this.ownRun());
    if (this.run) moves.push(() => this.push({ text: this.foreignText() }));
    if (!this.options.meddling) return moves;
    if (!this.manual) moves.push(() => this.abort(() => this.startCompaction()));
    if (this.run && !this.run.abort) moves.push(() => void (this.run!.abort = true));
    return moves;
  }

  private get idle(): boolean {
    return !this.run && !this.manual;
  }

  private read(line: JsonObject): void {
    const id = line.id as string;
    switch (line.type) {
      case 'prompt':
        this.preflight.push({ id, message: { key: line.key as string, text: String(line.message) } });
        return;
      case 'clear_queue': {
        const steering = this.queue.map(({ text }) => text);
        this.queue = [];
        this.queueUpdate();
        return this.answer(id, 'clear_queue', { steering, followUp: [] });
      }
      case 'abort':
        return this.abort(() => this.answer(id, 'abort'));
      case 'compact':
        return this.abort(() => this.startCompaction(id));
    }
    throw new Error(`the model of Pi does not know ${String(line.type)}`);
  }

  private abort(then: () => void): void {
    if (this.run) this.run.abort = true;
    if (this.manual) this.manual.abort = true;
    if (this.idle) then();
    else this.idleWaiters.push(then);
  }

  private preflighted(prompt: Prompt): void {
    this.preflight.splice(this.preflight.indexOf(prompt), 1);
    const { id, message } = prompt;
    if (this.settling) return void this.deferred.push(() => this.preflighted(this.back(prompt)));
    if (message.text.startsWith('/handled')) {
      this.handled.push(message.key!);
      return this.answer(id, 'prompt', { disposition: 'handled' });
    }
    if (this.manual) return this.refuse(prompt, 'Cannot submit a prompt while compaction is in progress.');
    if (this.run) {
      this.push({ ...message, text: expanded(message.text) });
      return this.answer(id, 'prompt', { disposition: 'queued' });
    }
    if (message.text.startsWith('/refused')) return this.refuse(prompt, 'No API key found for anthropic.');
    this.run = { took: [message.key!], prompt, stage: 'preparing', abort: false, answered: false };
  }

  private back(prompt: Prompt): Prompt {
    this.preflight.push(prompt);
    return prompt;
  }

  private refuse({ id, message }: Prompt, error: string): void {
    this.refused.push(message.key!);
    this.options.out({ id, type: 'response', command: 'prompt', success: false, error });
  }

  private ownRun(): void {
    const start = () => {
      if (this.idle) this.run = { took: [], stage: 'preparing', abort: false, answered: false };
    };
    if (this.settling) this.deferred.push(start);
    else start();
  }

  private progress(run: Run): void {
    const { draw, out, meddling } = this.options;
    if (run.stage === 'preparing' && draw(3) === 0 && !run.abort && (run.prompt || meddling)) {
      run.stage = 'compacting';
      return out({ type: 'compaction_start', reason: 'threshold' });
    }
    if (run.stage !== 'running') {
      if (run.stage === 'compacting')
        out({ type: 'compaction_end', reason: 'threshold', aborted: run.abort, willRetry: false });
      if (run.prompt) this.answer(run.prompt.id, 'prompt', { disposition: 'started' });
      run.stage = 'running';
      out({ type: 'agent_start' });
      if (run.prompt) this.record();
      return;
    }
    if (run.abort) return this.over(run);
    if (this.queue.length && draw(2)) {
      const { key } = this.queue.shift()!;
      this.queueUpdate();
      run.answered = false;
      if (key !== undefined) run.took.push(key);
      return this.record();
    }
    if (!run.answered || draw(3) === 0) {
      run.answered = true;
      const failed = draw(6) === 0;
      return out({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [],
          stopReason: failed ? 'error' : 'stop',
          ...(failed && { errorMessage: '529: overloaded' }),
        },
      });
    }
    if (!this.queue.length) this.over(run);
  }

  /** A message of the user's that the run took is complete: it is in the session file. */
  private record(): void {
    this.options.out({ type: 'message_end', message: { role: 'user', content: 'theirs' } });
  }

  private over(run: Run): void {
    this.run = undefined;
    this.settling = { aborted: run.abort };
    this.runs.push({ took: run.took, aborted: run.abort });
  }

  private settled(): void {
    this.options.out({ type: 'agent_settled', aborted: this.settling!.aborted });
    this.settling = undefined;
    for (const action of this.deferred.splice(0)) action();
    this.resolveIdle();
  }

  private startCompaction(id?: string): void {
    this.manual = { id, abort: false };
    this.options.out({ type: 'compaction_start', reason: 'manual' });
    if (this.options.draw(4) === 0) this.compactionOver('Nothing to compact (session too small)', false);
  }

  private compacted(): void {
    if (this.manual!.abort) this.compactionOver(undefined, true);
    else this.compactionOver(this.options.draw(5) === 0 ? '529' : undefined, false);
  }

  private compactionOver(errorMessage: string | undefined, aborted: boolean): void {
    const { id } = this.manual!;
    this.manual = undefined;
    this.options.out({
      type: 'compaction_end',
      reason: 'manual',
      aborted,
      willRetry: false,
      ...(errorMessage && { errorMessage: `Compaction failed: ${errorMessage}` }),
    });
    if (id !== undefined) {
      const error = aborted ? 'Compaction cancelled' : errorMessage;
      if (error) this.options.out({ id, type: 'response', command: 'compact', success: false, error });
      else this.answer(id, 'compact', { summary: 's' });
    }
    this.resolveIdle();
  }

  private resolveIdle(): void {
    while (this.idle && this.idleWaiters.length) this.idleWaiters.shift()!();
  }

  /** Now and then the text of an input of the user's: an extension can put anything there. */
  private foreignText(): string {
    const ours = this.queue.find(({ key }) => key !== undefined);
    return ours && this.options.draw(8) === 0 ? `${ours.text}!` : `note ${++this.extensionTexts}`;
  }

  private push(message: Message): void {
    this.queue.push(message);
    this.queueUpdate();
  }

  private queueUpdate(): void {
    this.options.out({ type: 'queue_update', steering: this.queue.map(({ text }) => text), followUp: [] });
  }

  private answer(id: string, command: string, data?: JsonObject): void {
    this.options.out({ id, type: 'response', command, success: true, ...(data && { data }) });
  }
}

/** A skill's text takes the place of its name. */
export const expanded = (text: string): string =>
  text.startsWith('/skill:') ? `<skill name="${text.slice(7)}">\nbody\n</skill>` : text;
