import { globalErrors } from '@vibench/prompts';
import { withConfirmation, type GlobalPlan, type RequestTime } from './confirmation.ts';
import { resolveCaller } from './caller.ts';
import { workerTurn } from '../workers/sessions.ts';
import { taskTurnInstruction } from '@vibench/prompts';
import type { WorkerRow } from '../schema.ts';
import { WorkRuleError } from '../refusal.ts';
import { workRefusalText, type WorkRefusal } from '@vibench/prompts';
import { composeToolRejection, type RouterToolRejection } from '@vibench/prompts';
import { z } from 'zod';
import { isBtw } from '../components/btw.ts';
import { isDeputy } from '../components/deputy.ts';
import { type Ctx, coordinatorRow } from '../context.ts';
import { openAttempt } from '../control/router.ts';
import { appendEntry } from '../control/thread.ts';
import type { Tx } from '../host.ts';
import type { CoordinatorRow } from '../schema.ts';
import { fillCall, updateCoordinator } from '../store.ts';
import type { RouterCallContent } from '../types.ts';

// The tools (K17, kb/plans/coordinator/coordinator-loop.md「工具表」): one table, each tool its name,
// arguments (zod), description (the words are @vibench/prompts'), who gets it, whether it has side
// effects and its handler. MCP is only a layer on top of it (phase 7). callTool records each call as a
// router.call in the transaction of its writes.

/** Who calls: the Router of a coordinator, from one of its sessions (phase 6: or a Worker). */
export interface ToolCaller {
  coordinatorId: string;
  sessionId: string;
}

export interface ToolContext {
  coordinator: CoordinatorRow;
  afterCommit(run: () => void): void;
  caller: ToolCaller;
  worker: WorkerRow | null;
  /** The seq of this call's router.call entry. */
  seq: number;
  /** The attempt it belongs to; null: none is open. */
  attempt: { batch: number; n: number } | null;
  /**
   * The turn the caller's session is at, as far as the package knows (it may lag by one). A call that
   * prepares: taken when it arrived, before it waited (a call that ends after an interrupt keeps the
   * turn it was made in; rl-att-mcp's「对设计的结论」4).
   */
  turn: number | null;
}

export interface ToolOutput {
  overview?: RouterCallContent['overview'];
  recap?: RouterCallContent['recap'];
  text: string;
  /** The objects it touched or returned (D12, E:129). */
  links?: string[];
  /**
   * The arguments to keep on the entry in place of those given, with what they stand for written out: every
   * later reader (a new session's brief, the search, the page) finds the call as if it had been made so.
   */
  args?: Record<string, unknown>;
}

/** Refusal after recording a fact independent of the requested action. */
interface CommittedRefusal {
  committedRefusal: WorkRefusal | string;
}

export type ToolDef<Args = unknown> = ToolBase<Args> &
  (
    | { scope: 'local' }
    | {
        scope: 'global';
        sideEffect: true;
        describe?: never;
        prepare?: never;
        waits?: never;
        preview(context: PrepareContext, args: Args): Promise<GlobalPlan>;
      }
  );
interface ToolBase<Args> {
  /** Claude with ToolSearch loads this tool’s description only when needed. */
  onDemand?: true;
  name: string;
  /** What the caller is told the tool does. */
  description: string;
  describe?(coordinator: CoordinatorRow): ToolDef;
  /** The arguments; their descriptions are the parameters' in the JSON Schema. */
  args: z.ZodType<Args>;
  /** What the caller is shown in place of args, when a call may give more than that. */
  shown?: z.ZodType;
  /**
   * Whether a call changes anything: those are what a retry tells the Router it already did. One that
   * does not is a read: its call keeps the arguments and the ids it returned, not what it returned.
   */
  sideEffect: boolean;
  /** Skip worker.call for progress notes and tools that write their own entry (worker.message). */
  silentWorkerWrite?: boolean;
  /**
   * Creates or drops Tasks: a Worker gets it only with canWriteTasks, and is told to explain the Tasks it
   * changed (B2 of kb/reviews/2026-12-08-rl-att-rev.md). Apart from whether a call is recorded.
   */
  taskWrite?: boolean;
  /**
   * Work outside any transaction before the handler (submit_artifact reads the file from the device):
   * only through callToolAsync. A refusal is recorded as a rejected call; what it gives goes to the handler.
   */
  prepare?(context: PrepareContext, args: Args): Promise<Prepared<unknown>>;
  /** Whether a call with these arguments has to prepare; default: every one of a tool that can. */
  waits?(args: Args): boolean;
  /** Whether this caller gets the tool (by who it is and the coordinator's settings); default: yes. */
  for?(caller: ToolCaller, coordinator: CoordinatorRow): boolean;
  handler(tx: Tx, context: ToolContext, args: Args, prepared?: unknown): ToolOutput | CommittedRefusal;
}

export interface PrepareContext {
  caller: ToolCaller;
  worker: WorkerRow | null;
  coordinator: CoordinatorRow;
}
export type Prepared<P> =
  /** stands: what was done outside the database, said with a refusal that comes after it. */
  { ok: true; value: P; stands?: string } | { ok: false; reason: string };

const mustPrepare = (tool: ToolDef, args: unknown) => !!tool.prepare && (tool.waits?.(args) ?? true);

/** The user stopped the batch: it writes nothing more, however long its turn takes to end. */
function stopped(tool: ToolDef, { routerInterrupt }: CoordinatorRow, attempt: { batch: number } | null | undefined) {
  return tool.sideEffect && routerInterrupt && routerInterrupt.batch === attempt?.batch ? routerInterrupt : null;
}

/** Why a call cannot go on that its prepare refused by throwing, as a handler does; undefined: it broke. */
function refusalOf(error: unknown): string | undefined {
  if (error instanceof WorkRuleError) return workRefusalText(error.reason);
  return error instanceof ToolRejection ? error.message : undefined;
}

function auditedWrite(tool?: ToolDef) {
  return tool?.sideEffect && !tool.silentWorkerWrite;
}

function roleTools(ctx: Ctx, worker: WorkerRow | null) {
  if (!worker) return ctx.tools;
  if (isBtw(worker)) return ctx.btwTools;
  if (isDeputy(worker)) return ctx.deputyTools;
  return worker.fullContext ? ctx.fullContextTools : ctx.workerTools;
}

export function toolsFor(ctx: Ctx, worker: WorkerRow | null, caller?: ToolCaller, coordinator?: CoordinatorRow) {
  const tools = roleTools(ctx, worker);
  return [...tools.values()]
    .map((t) => (coordinator && t.describe ? t.describe(coordinator) : t))
    .filter(
      (tool) =>
        (!tool.for || !caller || !coordinator || tool.for(caller, coordinator)) &&
        (!worker || worker.canWriteTasks || !tool.taskWrite),
    )
    .map((tool) =>
      worker && tool.taskWrite ? { ...tool, description: tool.description + ' ' + taskTurnInstruction } : tool,
    );
}
export type ToolResult = { ok: true; text: string } | { ok: false; reason: string };

/** A handler's refusal: the call is recorded as rejected, with this reason, and nothing it wrote stays. */
export class ToolRejection extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ToolRejection';
  }
}

/** A refusal in the words of @vibench/prompts. */
export function reject(rejection: RouterToolRejection): never {
  throw new ToolRejection(composeToolRejection(rejection));
}

/** The JSON Schema of a tool's arguments, as both harnesses take it: an object at the top, no $schema. */
export function toolJsonSchema(tool: ToolDef): Record<string, unknown> {
  const { $schema: _, ...schema } = z.toJSONSchema(tool.shown ?? tool.args, { io: 'input' }) as Record<string, unknown>;
  return schema;
}

/** What a tool's arguments got wrong, one issue each: where, and what. */
function issues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.length ? issue.path.join('.') : 'arguments'}: ${issue.message}`);
}

/**
 * One call, in one transaction (「callTool」 steps 1–6). A caller that is not the coordinator's Router now
 * (an ended coordinator, a replaced session) is turned away with no entry and no look. Otherwise the
 * router.call is written first (its seq taken before anything the handler writes), under the attempt
 * still open; the arguments are checked; the handler runs in a savepoint, and a refusal or an error
 * rolls back all it wrote. A returned CommittedRefusal keeps the independent observation. The call is
 * filled with what it returned, or why it was rejected. Whether
 * the caller is in a turn is not asked: its calls may come before the native messages of the turn
 * (「调用比原生消息先到」).
 */
export function callTool(ctx: Ctx, caller: ToolCaller, name: string, args: unknown): ToolResult {
  return runCall(ctx, caller, name, args);
}

/**
 * A call that may have to wait (「审阅之后的修订」B2 of kb/plans/coordinator/artifacts.md): a tool without
 * prepare or a call that needs none, a caller turned away, a batch the user stopped, no such tool, wrong
 * arguments: callTool as it is. Otherwise prepare
 * outside any transaction, then callTool's one transaction, which checks the coordinator and the caller
 * again (writing nothing when they no longer hold) and records what prepare said.
 */
export async function callToolAsync(
  ctx: Ctx,
  caller: ToolCaller,
  name: string,
  args: unknown,
  request?: RequestTime,
): Promise<ToolResult> {
  const coordinator = coordinatorRow(ctx.db, caller.coordinatorId);
  const identity = coordinator?.status === 'open' ? resolveCaller(ctx, ctx.db, coordinator.id, caller.sessionId) : null;
  if (!coordinator || !identity?.ok) return runCall(ctx, caller, name, args);
  const tool = toolsFor(ctx, identity.worker, caller, coordinator).find((t) => t.name === name);
  if (tool?.scope === 'global' && !identity.worker) {
    const parsed = tool.args.safeParse(args);
    if (!parsed.success) return runCall(ctx, caller, name, args);
    const turn = callerTurn(ctx, ctx.db, null, caller, coordinator.id);
    return withConfirmation(ctx, caller, tool, parsed.data, request, (prepared, authorize) =>
      runCall(ctx, caller, name, parsed.data, { prepared, turn, authorize }),
    );
  }
  const parsed = tool?.prepare ? tool.args.safeParse(args) : null;
  if (!tool?.prepare || !parsed?.success || !mustPrepare(tool, parsed.data)) return runCall(ctx, caller, name, args);
  const attempt = identity.worker ? null : openAttempt(ctx.db, coordinator.id);
  if (stopped(tool, coordinator, attempt)) return runCall(ctx, caller, name, args);
  const turn = callerTurn(ctx, ctx.db, identity.worker, caller, coordinator.id);
  const prepared = await tool
    .prepare({ caller, worker: identity.worker, coordinator }, parsed.data)
    .catch((error: unknown): Prepared<unknown> => {
      const refusal = refusalOf(error);
      if (refusal !== undefined) return { ok: false, reason: refusal };
      ctx.log.error('a tool failed to prepare', { coordinatorId: coordinator.id, tool: name, error: String(error) });
      return {
        ok: false,
        reason: composeToolRejection({
          kind: 'failed',
          message: error instanceof Error ? error.message : String(error),
        }),
      };
    });
  if (ctx.closed)
    return { ok: false, reason: composeToolRejection({ kind: 'failed', message: 'the server is stopping' }) };
  return runCall(ctx, caller, name, args, { prepared, turn, version: coordinator.preference?.broadcast?.id });
}

function callerTurn(
  ctx: Ctx,
  tx: Tx,
  worker: WorkerRow | null,
  caller: ToolCaller,
  coordinatorId: string,
): number | null {
  return worker
    ? workerTurn(ctx.host, tx, caller.sessionId)
    : (ctx.router.currentTurn(tx, coordinatorId)?.turn ?? null);
}

function runCall(
  ctx: Ctx,
  caller: ToolCaller,
  name: string,
  args: unknown,
  waited?: { prepared: Prepared<unknown>; turn: number | null; version?: string; authorize?: (tx: Tx) => boolean },
): ToolResult {
  const prepared = waited?.prepared;
  const callbacks: (() => void)[] = [];
  const result = ctx.db.transaction((tx): ToolResult => {
    const coordinator = coordinatorRow(tx, caller.coordinatorId);
    const refused = (rejection: RouterToolRejection): ToolResult => ({
      ok: false,
      reason: composeToolRejection(rejection),
    });
    if (!coordinator) return refused({ kind: 'no_coordinator', coordinatorId: caller.coordinatorId });
    if (coordinator.status !== 'open') return refused({ kind: 'coordinator_ended' });
    const identity = resolveCaller(ctx, tx, coordinator.id, caller.sessionId);
    if (!identity.ok) return { ok: false, reason: identity.reason };
    const { worker } = identity;
    const record = !worker || auditedWrite(roleTools(ctx, worker).get(name));
    const tool = toolsFor(ctx, worker, caller, coordinator).find((t) => t.name === name);
    const attempt = worker ? null : openAttempt(tx, coordinator.id);
    const turn = waited ? waited.turn : callerTurn(ctx, tx, worker, caller, coordinator.id);
    const seq = record
      ? appendEntry(ctx, tx, coordinator.id, {
          at: ctx.now(),
          kind: worker ? 'worker.call' : 'router.call',
          from: worker?.name ?? 'router',
          to: null,
          expects: null,
          links: [],
          content: { tool: name, args, result: null },
          byBatch: attempt?.batch ?? null,
          byAttempt: attempt?.n ?? null,
          sessionId: caller.sessionId,
          turn,
          source: null,
        })
      : 0;
    const stands = prepared?.ok ? prepared.stands : undefined;
    const rejected = (why: string): ToolResult => {
      const reason = stands ? why + ' ' + stands : why;
      const content: RouterCallContent = { tool: name, args, rejection: reason };
      if (record) fillCall(tx, coordinator.id, seq, { content: { ...content }, rejected: true, links: [] });
      return { ok: false, reason };
    };
    if (!tool) return rejected(composeToolRejection({ kind: 'no_tool', name }));
    const stop = stopped(tool, coordinator, attempt);
    if (stop) {
      if (!stop.refused) updateCoordinator(tx, coordinator.id, { routerInterrupt: { ...stop, refused: true } });
      return rejected(composeToolRejection({ kind: 'interrupted' }));
    }
    const parsed = tool.args.safeParse(args);
    if (!parsed.success) return rejected(composeToolRejection({ kind: 'bad_arguments', issues: issues(parsed.error) }));
    if (tool.scope === 'global' && (worker || !waited?.authorize))
      return rejected(prepared && !prepared.ok ? prepared.reason : globalErrors.unavailable);
    if (
      tool.scope === 'local' &&
      waited &&
      (name === 'open_worker' || name === 'set_preference') &&
      waited.version !== coordinator.preference?.broadcast?.id
    )
      return rejected(globalErrors.stale);
    if (name === 'set_preference' && coordinator.routerSwitch && coordinator.preference?.broadcast)
      return rejected(globalErrors.stale);
    if (mustPrepare(tool, parsed.data) && !prepared)
      throw new Error(`${name} waits for its prepare: call it with callToolAsync`);
    if (prepared && !prepared.ok) return rejected(prepared.reason);
    if (tool.scope === 'global' && !waited?.authorize?.(tx)) return rejected(globalErrors.changed);
    const context: ToolContext = {
      coordinator,
      afterCommit: (run) => callbacks.push(run),
      caller,
      worker,
      seq,
      attempt: attempt ? { batch: attempt.batch, n: attempt.n } : null,
      turn,
    };
    let output: ToolOutput | CommittedRefusal;
    const publish = ctx.afterCommit;
    if (tool.scope === 'global') ctx.afterCommit = context.afterCommit;
    try {
      output = tx.transaction((savepoint) =>
        tool.handler(savepoint, context, parsed.data, prepared?.ok ? prepared.value : undefined),
      );
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal !== undefined) return rejected(refusal);
      ctx.log.error('a tool failed', { coordinatorId: coordinator.id, tool: name, error: String(error) });
      return rejected(
        composeToolRejection({ kind: 'failed', message: error instanceof Error ? error.message : String(error) }),
      );
    } finally {
      ctx.afterCommit = publish;
    }
    if ('committedRefusal' in output)
      return rejected(
        typeof output.committedRefusal === 'string'
          ? output.committedRefusal
          : workRefusalText(output.committedRefusal),
      );
    const links = worker && tool.sideEffect ? [worker.name, ...(output.links ?? [])] : (output.links ?? []);
    const kept = output.args ?? args;
    const content: RouterCallContent = tool.sideEffect
      ? { tool: name, args: kept, result: output.text }
      : { tool: name, args: kept, returned: links };
    if (output.overview) content.overview = output.overview;
    if (output.recap) content.recap = output.recap;
    if (record) fillCall(tx, coordinator.id, seq, { content: { ...content }, rejected: false, links });
    return { ok: true, text: output.text };
  });
  if (result.ok) {
    for (const run of callbacks) {
      try {
        run();
      } catch (error) {
        ctx.log.error('a tool callback failed after commit', {
          coordinatorId: caller.coordinatorId,
          tool: name,
          error: String(error),
        });
      }
    }
  }
  return result;
}
