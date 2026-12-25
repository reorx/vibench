import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { CoordinatorsDb } from '../../src/host.ts';

/**
 * A database in memory with these tables alone, their columns without types, keys or defaults: for one read of ours
 * compared in another package's tests. db.ts has the real tables, and loads drizzle-kit for them: over a second,
 * several on a busy machine.
 */
export function bareDb(...tables: SQLiteTable[]): CoordinatorsDb {
  const client = new DatabaseSync(':memory:');
  for (const { name, columns } of tables.map((table) => getTableConfig(table)))
    client.exec(`CREATE TABLE "${name}" (${columns.map((column) => `"${column.name}"`).join(', ')})`);
  return drizzle({ client }) as unknown as CoordinatorsDb;
}
