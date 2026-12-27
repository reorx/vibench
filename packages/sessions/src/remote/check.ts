import { agentIdSchema } from '@vibench/protocol';
import { getTableColumns } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { asReplicaItems, asReplicaSessions } from './schema.ts';

// What the device pushes is not taken on trust (sessions-on-device.md 问题 3「设备推上来的内容不直接信」): each row
// must have exactly the columns of the table, each of the right type, as drizzle reads them on the device (camelCase
// keys, JSON parsed, booleans). The columns come from the same factories as the tables (schema.ts): no second list
// to keep in step. The package has no zod; this is the hand-written check spec asks for.

type Row = Record<string, unknown>;

/** Columns whose text is one of a few words the reads rely on. */
const WORDS: Record<string, readonly string[]> = {
  status: ['starting', 'running', 'ended'],
  agent: agentIdSchema.options,
  delivery: ['queued', 'sending', 'delivered', 'failed', 'unknown'],
};

function problemOf(table: SQLiteTable, row: unknown): string | undefined {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return 'not an object';
  const columns = getTableColumns(table);
  const keys = Object.keys(row as Row);
  for (const key of keys) if (!(key in columns)) return `an unknown column ${key}`;
  for (const [key, column] of Object.entries(columns)) {
    if (!keys.includes(key)) return `no column ${key}`;
    const value = (row as Row)[key];
    if (value === null) {
      if (column.notNull) return `${key} is null`;
      continue;
    }
    switch (column.columnType) {
      case 'SQLiteText':
        if (typeof value !== 'string') return `${key} is not a text`;
        if (WORDS[key] && !WORDS[key].includes(value)) return `${key} is not one of ${WORDS[key].join(', ')}`;
        break;
      case 'SQLiteInteger':
        if (!Number.isSafeInteger(value)) return `${key} is not an integer`;
        break;
      case 'SQLiteBoolean':
        if (typeof value !== 'boolean') return `${key} is not a boolean`;
        break;
      case 'SQLiteTextJson':
        if (value === undefined) return `${key} is missing`;
        break;
      default:
        return `${key} has a column type the check does not know (${column.columnType})`;
    }
  }
  return undefined;
}

/** Why a pushed session row does not fit as_replica_sessions; undefined when it does. */
export const sessionRowProblem = (row: unknown) => problemOf(asReplicaSessions, row);
/** Why a pushed item does not fit as_replica_items; undefined when it does. */
export const itemRowProblem = (row: unknown) => problemOf(asReplicaItems, row);

const isText = (value: unknown) => typeof value === 'string';
const isTextOrNull = (value: unknown) => value === null || typeof value === 'string';

/** Why a quota observation does not fit QuotaObservation; undefined when it does. */
function observationProblem(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'an observation is not an object';
  const { window, status, usedPercent, resetsAt } = value as Row;
  if (!isText(window)) return 'an observation has no window';
  if (!isTextOrNull(status) || !isTextOrNull(resetsAt)) return 'an observation has a status or reset that is not a text';
  if (usedPercent !== null && typeof usedPercent !== 'number') return 'an observation has a share that is not a number';
  return undefined;
}

/**
 * Why a report's payload does not fit its kind, as the device's sync writes it (sync.ts recordQuota,
 * credentialBalance); undefined when it does. What it may say of whom is the proxy's to decide (D28).
 */
export function reportProblem(report: { kind: 'quota' | 'balance'; payload: unknown }): string | undefined {
  const payload = report.payload as Row;
  if (report.kind === 'quota') {
    if (!Number.isSafeInteger(payload.seq) || !isText(payload.ts)) return 'a quota report has no event';
    if (!Array.isArray(payload.observations)) return 'a quota report has no observations';
    for (const observation of payload.observations) {
      const problem = observationProblem(observation);
      if (problem) return problem;
    }
    return undefined;
  }
  if (!isText(payload.userId) || !isText(payload.version) || !isText(payload.at) || typeof payload.low !== 'boolean')
    return 'a balance report is not one';
  return undefined;
}
