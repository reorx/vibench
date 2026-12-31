import { sql } from 'drizzle-orm';
import type { Ctx } from '../context.ts';
import type { Tx } from '../host.ts';
import { readActiveWorkers } from '../reads.ts';
import { idleFacts } from './idle.ts';
import { checkedTasks } from './task-check.ts';

/** What the clocks of one coordinator read in a round, shared by them. */
export interface RoundReads {
  /** Shared results must not be changed by a clock. */
  idle(tx: Tx): ReturnType<typeof idleFacts>;
  tasks(tx: Tx): ReturnType<typeof checkedTasks>;
  workers(tx: Tx): ReturnType<typeof readActiveWorkers>;
}

/**
 * The stall, idle and quiet clocks all go by the same reading of the Workers. It holds until something is written:
 * a round is one synchronous run, so only the clocks can come in between, and total_changes() counts every row this
 * connection wrote, one rolled back too. No clock has to say that it wrote.
 */
export function roundReads(ctx: Ctx, coordinatorId: string, now: string): RoundReads {
  // A clock can prime a read just before its transaction, while kept is available. In the
  // transaction a write since that read (including one rolled back) forces a fresh read.
  function once<T>(read: (tx: Tx, id: string) => T) {
    let held: { changes: number; value: T } | undefined;
    return (tx: Tx) => {
      const { changes } = tx.get<{ changes: number }>(sql`select total_changes() as changes`);
      if (held?.changes !== changes) held = { changes, value: read(tx, coordinatorId) };
      return held.value;
    };
  }
  const workers = once((tx, id) => readActiveWorkers(ctx, tx, id, now));
  return {
    workers,
    idle: once((tx, id) => idleFacts(ctx, tx, id, now, workers(tx))),
    tasks: once(checkedTasks),
  };
}
