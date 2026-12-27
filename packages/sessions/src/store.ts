import { and, eq, sql } from 'drizzle-orm';
import type { AgentId } from '@vibench/protocol';
import type { Tx } from './host.ts';
import type { ContextUsageObservation, ItemData, ItemDetail } from './items.ts';
import { asItems, type ItemRow } from './schema.ts';
import type { ContextUsageView } from './types.ts';
import { contractDelivery, nextUpdatedAt } from './context.ts';

// Writing and reading items the way the server's session_items are written and read (queries.ts,
// views.ts), so that the web reads both kinds of session with the same code (K13).

export interface NewItem {
  sessionId: string;
  seq?: number | null;
  data: ItemData;
  detail?: ItemDetail;
  toolUseId?: string;
  requestId?: string;
  turn: number | null;
}

export function insertItem(tx: Tx, item: NewItem, now: string): ItemRow {
  return tx
    .insert(asItems)
    .values({
      sessionId: item.sessionId,
      seq: item.seq ?? null,
      kind: item.data.kind,
      toolUseId: item.toolUseId ?? null,
      requestId: item.requestId ?? null,
      data: item.data,
      detail: item.detail ?? null,
      turn: item.turn,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

export function updateItem(tx: Tx, row: ItemRow, changes: Partial<ItemRow>, now: string): ItemRow {
  return tx
    .update(asItems)
    .set({ ...changes, updatedAt: nextUpdatedAt(row.updatedAt, now) })
    .where(eq(asItems.id, row.id))
    .returning()
    .get()!;
}

export function findToolCall(tx: Tx, sessionId: string, toolUseId: string): ItemRow | undefined {
  return tx
    .select()
    .from(asItems)
    .where(and(eq(asItems.sessionId, sessionId), eq(asItems.kind, 'tool_call'), eq(asItems.toolUseId, toolUseId)))
    .get();
}

export function findRequest(tx: Tx, sessionId: string, requestId: string): ItemRow | undefined {
  return tx
    .select()
    .from(asItems)
    .where(and(eq(asItems.sessionId, sessionId), eq(asItems.kind, 'request'), eq(asItems.requestId, requestId)))
    .get();
}

/** Tool calls still running when their turn or process ended are unfinished. */
export function finishToolCalls(tx: Tx, sessionId: string, now: string): ItemRow[] {
  const rows = tx
    .select()
    .from(asItems)
    .where(
      and(
        eq(asItems.sessionId, sessionId),
        sql`${asItems.kind} = 'tool_call'`,
        sql`json_extract(${asItems.data}, '$.state') = 'running'`,
      ),
    )
    .orderBy(asItems.id)
    .all();
  return rows.flatMap((row) =>
    row.data.kind === 'tool_call' ? [updateItem(tx, row, { data: { ...row.data, state: 'unfinished' } }, now)] : [],
  );
}

/**
 * An item as the contract's Item: what toItemView makes of a session_items row, with the turn it
 * belongs to. An input's delivery is its column, the contract's four values.
 */
export function toItemView(row: ItemRow, detail = false): Record<string, unknown> {
  const base = {
    id: row.id,
    sessionId: row.sessionId,
    seq: row.seq,
    issueItemVersionId: null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    turn: row.turn,
  };
  const data: Record<string, unknown> =
    row.data.kind === 'user_message'
      ? {
          ...withoutHold(row.data),
          delivery: contractDelivery(row.delivery ?? 'queued'),
          ...(row.origin !== null ? { origin: row.origin } : {}),
        }
      : row.data.kind === 'request'
        ? { ...row.data, toolUseId: row.toolUseId }
        : { ...row.data };
  return { ...data, ...base, ...(detail ? { detail: row.detail } : {}) };
}

/** An input's hold for its interrupt (lane.ts heldForInterrupt) is the package's own: never shown. */
function withoutHold<T extends { afterInterrupt?: number }>(data: T): Omit<T, 'afterInterrupt'> {
  const { afterInterrupt: _hold, ...rest } = data;
  return rest;
}

const CODEX_BASELINE_TOKENS = 12000;

/**
 * The context usage as the server's views show it (views.ts toContextUsage and promptCacheExpiresAt). How long
 * Google keeps a prompt cached, agy does not say, and with Pi it is each provider's own affair.
 */
export function toContextUsageView(agent: AgentId, usage: ContextUsageObservation | null): ContextUsageView | null {
  if (!usage) return null;
  const cacheTtlMinutes = usage.cacheTtlMinutes ?? 60;
  return {
    usedTokens: usage.usedTokens,
    windowTokens: usage.windowTokens,
    estimated: usage.estimated ?? false,
    cacheTtlMinutes,
    at: usage.at,
    percent: percentOf(agent, usage),
    promptCacheExpiresAt:
      usage.usedTokens != null && !usage.estimated && agent !== 'agy' && agent !== 'pi'
        ? new Date(Date.parse(usage.at) + cacheTtlMinutes * 60_000).toISOString()
        : null,
  };
}

function percentOf(agent: AgentId, usage: ContextUsageObservation): number | null {
  const { usedTokens: used, windowTokens: window } = usage;
  if (used === null || window === null) return null;
  if (agent !== 'codex') return window > 0 ? Math.round((used / window) * 100) : null;
  if (window <= CODEX_BASELINE_TOKENS) return null;
  const effective = window - CODEX_BASELINE_TOKENS;
  const left = Math.min(Math.max((effective - Math.max(0, used - CODEX_BASELINE_TOKENS)) / effective, 0), 1);
  return 100 - Math.round(left * 100);
}
