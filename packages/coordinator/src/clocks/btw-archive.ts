import type { Ctx } from '../context.ts';
import { failBtw } from '../control/btw.ts';
import { workersWithWaitingInputs } from '../entries.ts';
import type { Tx } from '../host.ts';
import { readBtwWorkers } from '../reads.ts';
import { archiveWorker } from '../workers/registry.ts';

/** A stopped process can still resume. Use the session's persisted idle time, never the last tick. */
export function btwArchiveClock(ctx: Ctx, tx: Tx, id: string, now: string) {
  const rows = readBtwWorkers(ctx, tx, id, now);
  if (!rows.length) return;
  const waiting = workersWithWaitingInputs(tx, id);
  for (const { worker, facts } of rows) {
    const { state, name, replyInFlight } = worker;
    if (!facts || !state || replyInFlight) continue;
    if (facts.dead) {
      failBtw(
        ctx,
        tx,
        id,
        name,
        facts.recoveryFailed ? 'dead' : 'start_failed',
        facts.recoveryFailed?.error?.message ?? facts.error?.message,
      );
    } else {
      const manual = state.state === 'waiting_system' && state.reason.kind === 'usage_limit' && state.reason.manual;
      if (state.state !== 'idle' && state.state !== 'error' && !manual) continue;
      if (waiting.has(name) || Date.parse(now) - Date.parse(state.since) < ctx.limits.btwArchiveMs) continue;
      failBtw(ctx, tx, id, name, 'dead');
    }
    archiveWorker(ctx.host, tx, id, name, 'user');
    ctx.changed(id);
  }
}
