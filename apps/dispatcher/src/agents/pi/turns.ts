// Which turn an input belongs to, when a turn begins and ends, and what an interrupt leaves to be sent again
// (kb/plans/2026-12-25-pi-support/device-session.md「回合」「打断」). A turn is one run of Pi's, from agent_start to
// agent_settled; it may take several inputs, or none when Pi begins it by itself. No process and no clock of its own:
// both are given. The measured order of Pi's lines is in kb/notes/2026-12-25-pi-rpc-behavior.md, sections 5 to 7.
import { randomUUID } from 'node:crypto';
import type { JsonObject } from '@vibench/protocol';
import { CommandError } from '../../errors.ts';

/** How long Pi gets to take an input, and to end what an interrupt stopped. */
const PATIENCE_MS = 25_000;
/** Pi says that a compaction begins before it looks whether there is anything to compact, and refuses at once. */
const REFUSAL_MS = 250;

export type PiAnswer = { data: JsonObject } | { error: string };

export interface TurnsHost {
  /** Resolves once the command is written. answered gets Pi's response as it is read, before the line after it. */
  request(command: JsonObject, answered: (answer: PiAnswer) => void): Promise<void>;
  /** A message for the sessions package. */
  report(message: JsonObject): void;
  /** Calls then after ms, unless what it returns is called first. */
  after(ms: number, then: () => void): () => void;
}

export interface PiInput {
  /** Without one it is not named at the end of its turn. */
  id?: string;
  /** The prompt command, text and pictures as the user gave them. */
  command: JsonObject;
}

/** An input on its way, from its first prompt command to the end of its turn. */
interface Sent extends PiInput {
  /** Its place among the prompt commands. */
  order: number;
  /** send has said that Pi has it. From then on it ends in a turn, whatever becomes of it. */
  taken: boolean;
  /** Pi put it into its queue, as this text: a skill or a template has been filled in. */
  queued?: { text?: string };
  /** Pi has written it into its session: a new process of the same session knows it. */
  recorded?: boolean;
  receipt: ReturnType<typeof Promise.withResolvers<void>>;
}

interface Turn {
  id: string;
  inputs: Sent[];
  /** agent_start has come: agent_settled ends it. */
  running: boolean;
  /** It is a compaction somebody asked for: compaction_end ends it, unless a run has begun in it. */
  compaction: boolean;
  /** The last answer of the model. */
  last?: { stopReason?: unknown; errorMessage?: unknown };
}

type Outcome = { outcome: 'completed' | 'interrupted' } | { outcome: 'error'; error: { message: string } };

/** An interrupt on its way: nothing else goes out before Pi has stopped and said what was left in its queue. */
interface Hold {
  /** We asked Pi to stop, not only for its queue. */
  abort: boolean;
  cleared: boolean;
  stopped: boolean;
  over: ReturnType<typeof Promise.withResolvers<void>>;
}

export class Turns {
  private turn?: Turn;
  /** Prompts Pi has not answered. */
  private readonly asked = new Set<Sent>();
  /** In Pi's queue while no turn is open: the next one takes them. */
  private ahead: Sent[] = [];
  /** Their run was stopped before it took them, and no other is about to. */
  private stranded = false;
  /** Taken back from Pi's queue: they go out again before anything else does. */
  private again: Sent[] = [];
  /** Turns of a single input each, that no run was made of; reported once the open one is over. */
  private alone: { input: Sent; outcome: Outcome }[] = [];
  private hold?: Hold;
  /** Pi compacts because somebody asked for it, and refuses inputs until it is done. */
  private compacting?: { over: ReturnType<typeof Promise.withResolvers<void>> };
  /** Our compact command, until it is known whether Pi does it. */
  private compactAsked?: {
    receipt: ReturnType<typeof Promise.withResolvers<void>>;
    /** What Pi has said since it began, not shown yet: a refusal takes it back. */
    unshown?: JsonObject[];
    settle?: () => void;
  };
  /** The texts in Pi's queue, and the last one put there. */
  private queue: string[] = [];
  private pushed?: string;
  private order = 0;
  private closed = false;
  /** The end of the queue of inputs, interrupts and compactions: each goes out once the one before it was taken. */
  private steps: Promise<unknown> = Promise.resolve();

  constructor(private readonly host: TurnsHost) {}

  /** Resolves once Pi has the input. send_unknown: it may have. */
  send(input: PiInput): Promise<void> {
    return this.step(async () => {
      await this.clearWay();
      await this.submit({ ...input, order: 0, taken: false, receipt: Promise.withResolvers() });
    });
  }

  /** Resolves once Pi compacts: that is a turn of its own, without inputs. */
  compact(): Promise<void> {
    return this.step(async () => {
      await this.clearWay();
      if (this.active) throw new CommandError('invalid_command', 'pi turn is active');
      const receipt = Promise.withResolvers<void>();
      const asked = (this.compactAsked = { receipt });
      const late = this.host.after(PATIENCE_MS, () =>
        receipt.reject(new CommandError('send_unknown', 'Pi did not answer the compact command')),
      );
      const written = this.host.request({ type: 'compact' }, (answer) => {
        // One that failed later is told by its compaction_end, and another may have been asked for since.
        if (!('error' in answer) || this.compactAsked !== asked) return;
        this.compactRefused();
        receipt.reject(new CommandError('invalid_command', `Pi refused to compact: ${answer.error}`));
      });
      await Promise.all([written.catch(unwritten), receipt.promise]).finally(() => {
        late();
        this.compactAsked = undefined;
      });
    });
  }

  /** Resolves once Pi has been told. What was in its queue goes out again afterwards, as a turn of its own. */
  interrupt(): Promise<void> {
    const stop = async () => {
      if (this.closed || this.hold || !this.active) return;
      await this.takeBack(true);
    };
    // The inputs that wait for a compaction to end have not gone out: they must not keep it from being stopped.
    return this.compacting ? stop() : this.step(stop);
  }

  /** The process is going: no turn ends any more, and whoever waits goes on. */
  abandon(): void {
    this.closed = true;
    this.turn = undefined;
    const gone = new CommandError('send_unknown', 'Pi went before it answered');
    for (const { receipt } of this.asked) receipt.reject(gone);
    this.asked.clear();
    this.compactAsked?.settle?.();
    this.compactAsked?.receipt.reject(gone);
    this.hold?.over.resolve();
    this.compacting?.over.resolve();
  }

  /** A line of Pi's that answers nothing. shown: what of it the sessions package gets, if anything. */
  take(event: JsonObject, shown?: JsonObject): void {
    if (event.type === 'agent_start') this.open().running = true;
    if (event.type === 'queue_update') this.queueChanged(event.steering);
    if (event.type === 'compaction_start') this.compactionBegins(event.reason === 'manual');
    if (event.type === 'message_end' && this.turn) {
      this.remember(this.turn, event.message);
      this.record(this.turn);
    }
    if (shown) this.show(shown);
    if (event.type === 'compaction_end' && event.reason === 'manual') this.compactionEnds(event);
    if (event.type === 'agent_settled') this.settled(event.aborted === true);
  }

  private get active(): boolean {
    return !!(this.turn || this.ahead.length || this.asked.size || this.compacting);
  }

  private step(run: () => Promise<void>): Promise<void> {
    const done = this.steps.then(run);
    // A failed one does not hold back those after it.
    this.steps = done.catch(() => {});
    return done;
  }

  /** Waits out an interrupt and a compaction, and sends again what was left in Pi's queue. */
  private async clearWay(): Promise<void> {
    for (;;) {
      if (this.hold) await this.stopped(this.hold);
      else if (this.compacting) await this.compacting.over.promise;
      else if (this.closed) throw new CommandError('session_not_found', 'Pi session is closed; input was not sent');
      else if (this.stranded) await this.takeBack(false);
      else if (this.again.length) await this.submit(this.again.shift()!).catch(() => {});
      else return;
    }
  }

  /** Nobody else may be waiting to send. */
  private sendLeft(): void {
    if (this.stranded || this.again.length) void this.step(() => this.clearWay()).catch(() => {});
  }

  private async stopped({ over }: Hold): Promise<void> {
    const late = Promise.withResolvers<never>();
    const cancel = this.host.after(PATIENCE_MS, () =>
      late.reject(new CommandError('agent_timeout', 'Pi has not stopped the turn before; new input was not sent')),
    );
    await Promise.race([over.promise, late.promise]).finally(cancel);
  }

  // --- inputs

  private async submit(input: Sent): Promise<void> {
    input.order = ++this.order;
    input.queued = undefined;
    input.receipt = Promise.withResolvers();
    this.asked.add(input);
    // Its answer may still come, and then says which turn it is in.
    const late = this.host.after(PATIENCE_MS, () =>
      input.receipt.reject(new CommandError('send_unknown', 'Pi did not answer the input; do not resend')),
    );
    const written = this.host.request(input.command, (answer) => this.answered(input, answer));
    await Promise.all([written.catch(unwritten), input.receipt.promise]).finally(late);
  }

  private answered(input: Sent, answer: PiAnswer): void {
    this.asked.delete(input);
    if ('error' in answer) return this.refused(input, answer.error);
    switch (answer.data.disposition) {
      case 'started':
        this.open().inputs.push(input);
        break;
      case 'queued':
        input.queued = { text: this.pushed };
        this.pushed = undefined;
        (this.turn?.inputs ?? this.ahead).push(input);
        break;
      case 'handled':
        this.byItself(input, { outcome: 'completed' });
        break;
      default:
        throw new CommandError('agent_protocol_error', `Pi took an input as ${String(answer.data.disposition)}`);
    }
    this.taken(input);
  }

  private refused(input: Sent, words: string): void {
    if (!input.taken)
      return input.receipt.reject(new CommandError('invalid_command', `Pi refused the input: ${words}`));
    this.taken(input);
    const outcome = failure(words);
    // The compaction before it had begun the turn: no run comes of it.
    if (!this.turn || this.turn.running || this.turn.compaction) return this.byItself(input, outcome);
    this.turn.inputs.push(input);
    this.end(outcome);
  }

  private taken(input: Sent): void {
    input.taken = true;
    input.receipt.resolve();
  }

  private byItself(input: Sent, outcome: Outcome): void {
    this.alone.push({ input, outcome });
    this.reportAlone();
  }

  // --- turns

  private open(compaction = false): Turn {
    if (!this.turn) {
      this.turn = { id: randomUUID(), inputs: [], running: false, compaction };
      this.host.report({ type: 'vibench/turnStarted', turnId: this.turn.id });
      this.showHeld();
    }
    if (compaction) return this.turn;
    this.turn.inputs.push(...this.ahead.splice(0));
    this.stranded = false;
    return this.turn;
  }

  private settled(aborted: boolean): void {
    const ours = aborted && this.hold?.abort === true;
    if (this.turn) this.end(ours ? { outcome: 'interrupted' } : outcomeOf(this.turn, aborted));
    if (!ours) return;
    this.hold!.stopped = true;
    this.release(this.hold!);
  }

  private end(outcome: Outcome): void {
    const { id, inputs } = this.turn!;
    // Something other than us stopped the run: what it left in Pi's queue belongs to the next one.
    const left = inputsAmong(inputs, this.queue);
    this.turn = undefined;
    this.reportEnd(
      id,
      inputs.filter((input) => !left.has(input)),
      outcome,
    );
    this.reportAlone();
    this.ahead.push(...left);
    if (left.size) this.stranded = true;
    if (!this.hold) this.sendLeft();
    this.showCompaction();
  }

  private reportAlone(): void {
    while (!this.turn && this.alone.length) {
      const { input, outcome } = this.alone.shift()!;
      const id = randomUUID();
      this.host.report({ type: 'vibench/turnStarted', turnId: id });
      this.reportEnd(id, [input], outcome);
    }
  }

  private reportEnd(turnId: string, inputs: Sent[], outcome: Outcome): void {
    const inputIds = inputs.sort(inOrder).flatMap(({ id }) => id ?? []);
    this.host.report({ type: 'vibench/turnEnded', turnId, inputIds, ...outcome });
  }

  /**
   * Pi writes each message into its session file as it says that it is complete, a user's before the model answers it.
   * So with every message, what the turn has and Pi's queue has not is written. Told at once, not at the end of the
   * turn: when the process goes in between, the sessions package must know what a resumed one has.
   */
  private record({ id, inputs }: Turn): void {
    const left = inputsAmong(inputs, this.queue);
    const recorded = inputs.filter((input) => !input.recorded && !left.has(input));
    for (const input of recorded) input.recorded = true;
    const inputIds = recorded.sort(inOrder).flatMap(({ id }) => id ?? []);
    if (inputIds.length) this.host.report({ type: 'vibench/inputsRecorded', turnId: id, inputIds });
  }

  private remember(turn: Turn, message: unknown): void {
    const { role, stopReason, errorMessage } = (message ?? {}) as JsonObject;
    if (role === 'assistant') turn.last = { stopReason, errorMessage };
  }

  // --- interrupts and Pi's queue

  private queueChanged(steering: unknown): void {
    const texts = Array.isArray(steering) ? steering.map(String) : [];
    if (texts.length > this.queue.length) this.pushed = texts.at(-1);
    this.queue = texts;
  }

  /** Empties Pi's queue, and stops what it does. Left in the queue, the inputs would mix with the next run. */
  private async takeBack(abort: boolean): Promise<void> {
    this.stranded = false;
    const hold: Hold = { abort, cleared: false, stopped: !abort, over: Promise.withResolvers() };
    this.hold = hold;
    const cleared = this.host.request({ type: 'clear_queue' }, (answer) => {
      this.cleared('data' in answer ? answer.data.steering : undefined);
      hold.cleared = true;
      this.release(hold);
    });
    const stopped = abort
      ? this.host.request({ type: 'abort' }, () => {
          // Comes last, once Pi is idle; on its own when there was nothing to stop any more.
          hold.stopped = true;
          this.release(hold);
        })
      : undefined;
    await Promise.all([cleared, stopped]).catch(unwritten);
  }

  private cleared(steering: unknown): void {
    const texts = Array.isArray(steering) ? steering.map(String) : [];
    const inputs = [...(this.turn?.inputs ?? []), ...this.ahead].sort(inOrder);
    const back = inputsAmong(inputs, texts);
    const stays = (input: Sent) => !back.has(input);
    if (this.turn) this.turn.inputs = this.turn.inputs.filter(stays);
    this.ahead = this.ahead.filter(stays);
    this.again.push(...inputs.filter((input) => back.has(input)));
    this.queue = [];
  }

  private release(hold: Hold): void {
    if (this.hold !== hold || !hold.cleared || !hold.stopped) return;
    this.hold = undefined;
    hold.over.resolve();
    this.sendLeft();
  }

  // --- compactions

  private compactionBegins(manual: boolean): void {
    if (!manual) {
      // Before a run: the prompt that waits for its answer is what it is for, and starts the run when it is done.
      if (!this.asked.size) return;
      this.open();
      for (const input of this.asked) this.taken(input);
      return;
    }
    this.compacting = { over: Promise.withResolvers() };
    const asked = this.compactAsked;
    if (!asked) return this.showCompaction();
    if (!this.turn) asked.unshown = [];
    asked.settle = this.host.after(REFUSAL_MS, () => this.compactTaken());
  }

  private compactionEnds({ aborted, errorMessage }: JsonObject): void {
    this.compacting?.over.resolve();
    if (typeof errorMessage === 'string' && this.compactAsked?.settle) {
      this.compactRefused();
    } else {
      this.compactTaken();
    }
    this.compacting = undefined;
    const { turn } = this;
    if (!turn?.compaction || turn.running) return;
    if (aborted) this.end(this.hold?.abort ? { outcome: 'interrupted' } : failure(STOPPED));
    else this.end(typeof errorMessage === 'string' ? failure(errorMessage) : { outcome: 'completed' });
  }

  private compactTaken(): void {
    const asked = this.compactAsked;
    if (!asked?.settle) return;
    asked.settle();
    asked.settle = undefined;
    this.showCompaction();
    this.showHeld();
    asked.receipt.resolve();
  }

  /** Nothing of it is shown. The answer to the command, which comes next, has the words. */
  private compactRefused(): void {
    const asked = this.compactAsked!;
    asked.settle?.();
    asked.settle = undefined;
    asked.unshown = undefined;
  }

  /** The compaction gets its turn, once it is sure to happen and no other turn is open. */
  private showCompaction(): void {
    if (this.compacting && !this.turn && !this.compactAsked?.settle) this.open(true);
  }

  // --- what the sessions package gets

  private show(message: JsonObject): void {
    const unshown = this.compactAsked?.unshown;
    if (unshown) unshown.push(message);
    else this.host.report(message);
  }

  private showHeld(): void {
    const unshown = this.compactAsked?.unshown;
    if (!unshown) return;
    this.compactAsked!.unshown = undefined;
    for (const message of unshown) this.host.report(message);
  }
}

const STOPPED = 'Pi 停下了这个回合，不是在 Vibench 里打断的';

function outcomeOf({ last }: Turn, aborted: boolean): Outcome {
  if (aborted) return failure(STOPPED);
  if (!last) return failure('Pi 没有得到模型的回答');
  if (last.stopReason === 'length') return failure('到了模型的输出上限');
  if (last.stopReason === 'aborted') return failure(STOPPED);
  if (last.stopReason === 'error') return failure(String(last.errorMessage ?? 'Pi 没有说明原因'));
  return { outcome: 'completed' };
}

const inOrder = (a: Sent, b: Sent) => a.order - b.order;

const failure = (message: string): Outcome => ({ outcome: 'error', error: { message } });

/**
 * Those of the inputs that are among the texts of Pi's queue. It gives them out from the front, so what is left is
 * the end of what went in: compared from the back. Texts of extensions are passed over; an input whose text Pi has
 * not told is taken for the one at its place.
 */
function inputsAmong(inputs: Sent[], texts: string[]): Set<Sent> {
  const found = new Set<Sent>();
  const queued = inputs.filter((input) => input.queued).sort(inOrder);
  for (let at = texts.length - 1; at >= 0 && queued.length; at--) {
    const { text } = queued.at(-1)!.queued!;
    if (text === undefined || text === texts[at]) found.add(queued.pop()!);
  }
  return found;
}

function unwritten(error: unknown): never {
  throw new CommandError('send_unknown', `Pi input write was not confirmed: ${String(error)}`);
}
