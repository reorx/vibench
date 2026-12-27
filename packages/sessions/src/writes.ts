/** Trusted SQL expressions over OLD / NEW. TEMP triggers live only on this connection. */
export interface WriteRule {
  table: string;
  on: 'insert' | 'update' | 'delete';
  of?: string[];
  only?: string;
  part: string;
  key: string;
  n?: string;
}
type Notice = (part: string, key: string, n: number | null) => void;
interface Client {
  exec(sql: string): void;
  function(name: string, fn: (...args: any[]) => null): void;
  prepare(sql: string): { get(): Record<string, unknown> | undefined };
  readonly isTransaction: boolean;
}
export interface WriteWatch {
  watch(rules: WriteRule[], wrote: Notice, all: () => void): void;
  settled(): boolean;
  /** Group synchronous reads of a single response, checking data_version once. */
  reading<T>(read: () => T): T;
  check<T>(name: string, parts: readonly string[], read: () => T): T;
}

/** A moved row invalidates both owners, even if it also stopped matching the predicate. */
export function rowRules(table: string, column: string, part: string, matches?: (row: string) => string): WriteRule[] {
  const key = (row: string) => (column ? row + '.' + column : "''");
  const rule = (on: WriteRule['on'], row: string): WriteRule => ({
    table,
    on,
    key: key(row),
    part: "'" + part + "'",
    only: matches?.(row),
  });
  const rules = [rule('insert', 'NEW'), rule('delete', 'OLD'), rule('update', 'NEW')];
  if (column)
    rules.push({
      ...rule('update', 'OLD'),
      only: `(${matches?.('OLD') ?? 1}) AND (OLD.${column} IS NOT NEW.${column} OR NOT (${matches?.('NEW') ?? 1}))`,
    });
  return rules;
}

const connections = new WeakMap<Client, WriteWatch>();
export function watchWrites(client: Client, checkKept = false): WriteWatch {
  const existing = connections.get(client);
  if (existing) return existing;
  const listeners = new Map<string, { wrote: Notice; all: () => void }>();
  const version = client.prepare('PRAGMA data_version');
  let last = version.get()!.data_version;
  let grouped = false;
  let serial = 0;
  const checks: { name: string; parts: readonly string[] }[] = [];
  if (checkKept) observeReads(client, checks);
  client.function('vb_wrote', (owner, part, key, n) => {
    listeners.get(owner)?.wrote(part, key, n);
    return null;
  });
  const writes: WriteWatch = {
    watch(rules, wrote, all) {
      // Reopening a package on the same connection replaces its listener.
      const owner = rules[0]!.table;
      if (!listeners.has(owner))
        for (const { table, on, of, only, part, key, n } of rules) {
          client.exec(`CREATE TEMP TRIGGER vb_write_${serial++} AFTER ${on} ${of ? 'OF ' + of.map((column) => '"' + column + '"').join(',') : ''}
          ON main."${table}" ${only ? 'WHEN ' + only : ''}
          BEGIN SELECT vb_wrote('${owner}', ${part}, ${key}, ${n ?? 'NULL'}); END`);
        }
      listeners.set(owner, { wrote, all });
    },
    settled() {
      if (client.isTransaction) return false;
      if (!grouped) {
        const now = version.get()!.data_version;
        if (last !== now) for (const listener of listeners.values()) listener.all();
        last = now;
      }
      return true;
    },
    reading(read) {
      if (grouped || !writes.settled()) return read();
      grouped = true;
      try {
        return read();
      } finally {
        grouped = false;
      }
    },
    check(name, parts, read) {
      checks.push({ name, parts });
      try {
        return read();
      } finally {
        checks.pop();
      }
    },
  };
  connections.set(client, writes);
  return writes;
}

/** Test only. Observe execution, including subsequent uses of a prepared statement. */
function observeReads(client: Client, checks: { name: string; parts: readonly string[] }[]) {
  const prepare = client.prepare.bind(client);
  const seen = new WeakSet<object>();
  client.prepare = (sql) => {
    const statement = prepare(sql);
    if (seen.has(statement)) return statement;
    seen.add(statement);
    const tables = [...sql.matchAll(/\b(?:from|join)\s+["`]?((?:crd|as)_\w+)/gi)].map((m) => m[1]!);
    const target = statement as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const method of ['get', 'all']) {
      const own = Object.hasOwn(target, method) ? target[method] : undefined;
      target[method] = function (...args) {
        for (const { name, parts } of checks)
          for (const table of tables) {
            const part = table.replace(/_(\w)/g, (_, c) => c.toUpperCase());
            if (table === 'crd_entries' ? !parts.some((p) => p.startsWith('e:')) : !parts.includes(part))
              throw new Error(name + ' did not declare ' + table);
          }
        const run = own ?? Object.getPrototypeOf(target)[method];
        return run.apply(this, args);
      };
    }
    return statement;
  };
}

export function freezeRead<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    if (value instanceof Map || value instanceof Set) {
      for (const name of ['clear', 'delete', value instanceof Map ? 'set' : 'add']) {
        Object.defineProperty(value, name, {
          value() {
            throw new TypeError('frozen read');
          },
        });
      }
    }
    Object.freeze(value);
    for (const item of value instanceof Map || value instanceof Set ? value.values() : Object.values(value))
      freezeRead(item);
  }
  return value;
}
