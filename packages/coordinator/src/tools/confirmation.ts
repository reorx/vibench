import { and, eq } from 'drizzle-orm';
import { globalErrors as errors } from '@vibench/prompts';
import { coordinatorRow, type Ctx } from '../context.ts';
import { openAttempt } from '../control/router.ts';
import { visibleToRouter } from '../entries.ts';
import { crdEntries } from '../schema.ts';
import type { GlobalPreview, Tx } from '../host.ts';
import type { RouterCallContent } from '../types.ts';
import type { ToolCaller, ToolDef, ToolResult, Prepared } from './table.ts';

export interface RequestTime {
  started: number;
  signal: AbortSignal;
}
export interface GlobalPlan {
  preview: GlobalPreview;
  fingerprint: string;
  current(tx: Tx): boolean;
  value: unknown;
}
type Global = Extract<ToolDef, { scope: 'global' }>;
type Finish = (prepared: Prepared<unknown>, authorize?: (tx: Tx) => boolean) => ToolResult;

// Scope and deduplication use persisted entries. Neither a quoted command nor an old batch grants access.
function source(tx: Tx, id: string, batch: number, name: string, instruction: string) {
  const entry = tx
    .select()
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.seq, Number(instruction.slice(2))),
        eq(crdEntries.inBatch, batch),
        visibleToRouter(),
      ),
    )
    .get();
  if (
    !entry ||
    entry.kind !== 'user.message' ||
    entry.from !== 'user' ||
    entry.to !== 'router' ||
    typeof entry.content.text !== 'string' ||
    !entry.content.broadcastModel ||
    !/^\/broadcast_model\s+\S/.test(entry.content.text)
  )
    return;
  const prior = tx
    .select()
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.byBatch, batch), eq(crdEntries.kind, 'router.call')))
    .all()
    .map((r) => r.content as unknown as RouterCallContent)
    .find(
      (c) => c.tool === name && c.result != null && (c.args as { instruction?: string })?.instruction === instruction,
    );
  return { text: entry.content.text, prior };
}

export async function withConfirmation(
  ctx: Ctx,
  caller: ToolCaller,
  tool: Global,
  args: unknown,
  request: RequestTime | undefined,
  finish: Finish,
): Promise<ToolResult> {
  const { coordinatorId: id, sessionId } = caller;
  const fail = (reason: string): ToolResult => (ctx.closed ? { ok: false, reason } : finish({ ok: false, reason }));
  const clock = ctx.host.monotonicNow ?? (() => performance.now());
  const start = request?.started ?? clock();
  const attempt = openAttempt(ctx.db, id);
  const coordinator = coordinatorRow(ctx.db, id);
  const instruction = (args as { instruction?: string })?.instruction;
  if (!coordinator || !attempt || !instruction || !/^E:[1-9]\d*$/.test(instruction)) return fail(errors.invalid);
  const message = source(ctx.db, id, attempt.batch, tool.name, instruction);
  if (!message) return fail(errors.invalid);
  if (message.prior) {
    const { broadcastId: _, ...saved } = message.prior.args as Record<string, unknown>;
    return JSON.stringify(saved) === JSON.stringify(args)
      ? { ok: true, text: message.prior.result! }
      : fail(errors.duplicate);
  }
  const confirm = ctx.host.confirmGlobal;
  if (!confirm) return fail(errors.unavailable);
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  const active = (tx: Tx) => {
    const open = openAttempt(tx, id);
    const row = coordinatorRow(tx, id);
    return (
      row?.status === 'open' &&
      row.routerInterrupt?.batch !== attempt.batch &&
      open?.batch === attempt.batch &&
      open.n === attempt.n &&
      ctx.router.isCurrent(tx, id, sessionId)
    );
  };
  const check = (changed?: string) => {
    if (ctx.closed || (changed === id && !active(ctx.db))) abort();
  };
  ctx.globalChecks.add(check);
  request?.signal.addEventListener('abort', abort, { once: true });
  let deadline = start + 45000;
  let timeout = errors.timeout;
  const stopped = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(new Error(errors.interrupted)), { once: true }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = async <T>(work: () => Promise<T>) => {
    const guard = () => {
      if (signal.aborted || request?.signal.aborted || !active(ctx.db)) throw new Error(errors.interrupted);
      if (clock() >= deadline) throw new Error(timeout);
    };
    guard();
    const expiry = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(timeout)), deadline - clock());
    });
    const result = await Promise.race([work(), expiry, stopped]);
    clearTimeout(timer);
    guard();
    return result;
  };
  // Only the original call can consume this closure. No queue or transaction survives a wait.
  const context = { caller, coordinator, worker: null };
  let plan: GlobalPlan;
  try {
    const first = await wait(() => tool.preview(context, args));
    if (!first.current(ctx.db)) return fail(errors.changed);
    const decision = await wait(() =>
      confirm({
        coordinatorId: id,
        tool: tool.name,
        instruction,
        text: message.text,
        preview: first.preview,
        deadline,
        signal,
      }),
    );
    if (decision !== 'approve') return fail(errors.cancelled);
    deadline = start + 55000;
    timeout = errors.late;
    plan = await wait(() => tool.preview(context, args));
    if (first.fingerprint !== plan.fingerprint || JSON.stringify(first.preview) !== JSON.stringify(plan.preview))
      return fail(errors.changed);
    return finish({ ok: true, value: plan.value }, (tx) => {
      const current = source(tx, id, attempt.batch, tool.name, instruction);
      return !!current && !current.prior && active(tx) && plan.current(tx) && !signal.aborted && clock() < deadline;
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : errors.interrupted);
  } finally {
    clearTimeout(timer);
    request?.signal.removeEventListener('abort', abort);
    ctx.globalChecks.delete(check);
    void stopped.catch(() => {});
    controller.abort();
  }
}
