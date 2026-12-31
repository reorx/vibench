import { questionsForBtw } from '../components/btw.ts';
import type { Ctx } from '../context.ts';
import type { Tx } from '../host.ts';
import { appendEntry } from './thread.ts';

/** Once per unresolved question, including when end beats a late turn or delivery event. */
export function failBtw(
  ctx: Ctx,
  tx: Tx,
  id: string,
  worker: string,
  reason: 'start_failed' | 'dead' | 'ended',
  error?: string,
  refs?: string[],
) {
  const asked = questionsForBtw(tx, id, worker).unanswered.filter((ref) => !refs || refs.includes(ref));
  if (!asked.length) return;
  return appendEntry(ctx, tx, id, {
    kind: 'system.event',
    at: ctx.now(),
    from: 'system',
    to: null,
    expects: null,
    links: [worker, ...asked],
    content: { event: 'btw_failed', worker, asked, reason, ...(error ? { error } : {}) },
    sessionId: null,
    turn: null,
    byBatch: null,
    byAttempt: null,
    source: null,
  });
}
