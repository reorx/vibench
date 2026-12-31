import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Ctx } from '../context.ts';
import type { Tx } from '../host.ts';
import { available, type Model, quotaSuccessor, same, type Tried } from '../preference/quota-switch.ts';
import {
  type CoordinatorRow,
  crdBatchAttempts as attempts,
  crdEntries,
  crdRouterSessions as sessions,
} from '../schema.ts';
import type { AttemptKey, Failure } from './router.ts';
import type { QuotaSwitch } from '../types.ts';

export type Handoff = Pick<QuotaSwitch, 'fromModel' | 'toModel'>;

function events(tx: Tx, id: string, event: string) {
  return tx
    .select({ content: crdEntries.content })
    .from(crdEntries)
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.kind, 'system.event'),
        sql`json_extract(${crdEntries.content}, '$.event') = ${event}`,
        sql`json_extract(${crdEntries.content}, '$.who') = 'router'`,
      ),
    )
    .orderBy(desc(crdEntries.seq));
}

// Ordinary replace retries have no switch record. Follow only the same model in the
// same batch across those gaps, and stop at any deliberate or natural switch.
function history(ctx: Ctx, tx: Tx, id: string) {
  const switches = new Map(
    events(tx, id, 'session_switched')
      .all()
      .map(({ content }) => [content.to, content]),
  );
  const rows = tx
    .select({ n: sessions.n, id: sessions.sessionId })
    .from(sessions)
    .where(eq(sessions.coordinatorId, id))
    .orderBy(desc(sessions.n))
    .all();
  const states = ctx.router.snapshots(
    tx,
    rows.map((row) => row.id),
  );
  const snapshots = new Map(rows.map((row) => [row.n, states.get(row.id)]));
  function origin(n: number) {
    let current = n;
    while (current > 1) {
      const record = switches.get(current);
      const before = snapshots.get(current - 1)?.choice;
      const after = snapshots.get(current)?.choice;
      if (record && record.reason !== 'usage_limit') break;
      if (!before || !after) return null;
      if (record) {
        const change = record as unknown as QuotaSwitch;
        if (change.from !== current - 1 || !same(change.fromModel, before) || !same(change.toModel, after)) return null;
      } else {
        if (!same(before, after)) break;
        const first = tx
          .select({ batch: attempts.batch, n: attempts.n })
          .from(attempts)
          .where(and(eq(attempts.coordinatorId, id), eq(attempts.routerSession, current)))
          .orderBy(asc(attempts.batch), asc(attempts.n))
          .limit(1)
          .get();
        if (!first || first.n === 1) break;
      }
      current--;
    }
    return snapshots.get(current)?.choice;
  }
  return { snapshots, origin, switches };
}

export function retryChoice(ctx: Ctx, tx: Tx, id: string, session: number) {
  const { snapshots, origin } = history(ctx, tx, id);
  const choice = snapshots.get(session)?.choice;
  const start = origin(session);
  return choice && start && !same(choice, start) ? choice : undefined;
}

export function onLimit(
  ctx: Ctx,
  tx: Tx,
  row: CoordinatorRow,
  key: AttemptKey,
  failure: Failure,
): Handoff | 'requested' | null {
  const { id, deviceId, createdBy, preference } = row;
  if (!preference || row.status !== 'open' || row.routerState !== 'processing' || !failure.sawTurnEnd) return null;
  const session = ctx.router.describe(tx, id);
  if (!session || !ctx.router.reachable(tx, id)) return null;
  const catalog = ctx.host.agentCatalog?.(deviceId, createdBy, row.defaults.router.provider);
  if (!catalog) return null;
  const canRun = (choice: Model) => ctx.host.canStartRouter?.(deviceId, choice.agent) ?? true;
  if (row.routerSwitch && events(tx, id, 'switch_requested').limit(1).get()?.content.model) {
    const target = row.defaults.router as Model;
    return target.model && available(target, catalog) && canRun(target) ? 'requested' : null;
  }
  const { snapshots, switches, origin } = history(ctx, tx, id);
  const start = origin(session.n);
  if (!start?.model) return null;
  const tried: Tried[] = [];
  const batch = tx
    .select({ session: attempts.routerSession, reason: attempts.reason, n: attempts.n })
    .from(attempts)
    .where(and(eq(attempts.coordinatorId, id), eq(attempts.batch, key.batch)))
    .orderBy(asc(attempts.n))
    .all();
  if (batch.at(-1)?.session !== session.n || batch.at(-1)?.n !== key.n) return null;
  for (const attempt of batch) {
    if (attempt.session === null) continue;
    const state = snapshots.get(attempt.session);
    if (!state?.choice.model) return null;
    const usage = attempt.n !== key.n || state.usage?.turn === failure.turn ? state.usage : null;
    tried.push({
      choice: state.choice as Model,
      automatic: switches.get(attempt.session)?.reason === 'usage_limit',
      ...(attempt.reason === 'usage_limit' && {
        exhausted: {
          window: usage?.window ?? null,
          resetsAt: usage?.resetsAt ?? (attempt.n === key.n ? (failure.limit?.resetsAt ?? null) : null),
        },
      }),
    });
  }
  const fromModel = tried.at(-1)!.choice;
  // A previous Claude API session may have lost its provider after a manual change (KI-191).
  const paid =
    row.defaults.router.provider === 'api' ||
    [...snapshots.values()].some(
      (s) =>
        s?.choice.agent === 'claude' &&
        (s.authSource == null ? row.defaults.router.agent !== 'claude' : !['none', 'oauth'].includes(s.authSource)),
    );
  const toModel = quotaSuccessor(
    preference,
    fromModel,
    start as Model,
    tried,
    catalog,
    ctx.host.agentQuota?.(deviceId) ?? [],
    Date.parse(ctx.now()),
    (choice) => !(choice.agent === 'claude' && paid) && canRun(choice),
  );
  return toModel ? { fromModel, toModel } : null;
}
