import { and, eq, ne } from 'drizzle-orm';
import type { Ctx } from '../context.ts';
import { crdCoordinators } from '../schema.ts';
import { routerClock } from './router-clock.ts';
import { runClocks } from '../clocks/index.ts';
import { pendingForRouter } from './thread.ts';
import { deliverHeld } from './attachments.ts';
import { checkReplyFiles } from '../files/reply-files.ts';
import { recycleWorktrees } from '../worktrees/recycle.ts';

// "Look in a moment" (K11, kb/plans/coordinator/coordinator-loop.md「事务和「提交之后」」): a write only
// registers it; the look runs after the current synchronous code and decides from the database, so a
// rolled back transaction leaves it nothing to act on. A coordinator registered many times is looked at
// once; the registration is cleared before the look. A look that throws is logged: an exception must
// not leave the microtask (it would end the process). What is missed, recover() and tick() look at again.
// The change notice (onChange) goes out in the same microtask, after the looks: an entry's look brings
// one, and a write with nothing to decide (a new coordinator, the Router's state) registers only the
// notice. So it is after the commit, once for many writes. A write rolled back may still bring one; it
// is a hint to read again, not a record (and it may be missed).

export interface Kicks {
  /** A look at the coordinator after the current synchronous code; its listeners told after it. */
  kick(coordinatorId: string): void;
  /** Only the listeners told, after the current synchronous code: a change with nothing to decide. */
  changed(coordinatorId: string): void;
}

export function makeKick(
  ctx: Ctx,
  look: (coordinatorId: string) => void,
  tell: (coordinatorId: string) => void = () => {},
): Kicks {
  const looks = new Set<string>();
  const notices = new Set<string>();
  let scheduled = false;
  const run = () => {
    scheduled = false;
    const ids = [...looks];
    looks.clear();
    for (const id of ids) {
      if (ctx.closed) return;
      try {
        look(id);
      } catch (error) {
        ctx.log.error('a look at a coordinator failed', { coordinatorId: id, error: String(error) });
      }
    }
    // What registered them was committed, whatever the looks did: tell the listeners (onChange). The
    // notices are taken after the looks, so a look's own writes (the Router now processing) are told
    // with it, once, and not again in the next round.
    const told = new Set([...ids, ...notices]);
    notices.clear();
    for (const id of told) {
      if (ctx.closed) return;
      tell(id);
    }
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(run);
  };
  return {
    kick(coordinatorId) {
      if (ctx.closed) return;
      looks.add(coordinatorId);
      schedule();
    },
    changed(coordinatorId) {
      if (ctx.closed) return;
      notices.add(coordinatorId);
      schedule();
    },
  };
}

/**
 * tick: for every open coordinator (whatever its Router does), attachments due to be tried again and
 * replies' paths still to be looked up (B4 of kb/reviews/2026-12-08-rl-att-rev.md); one look at each
 * whose Router is idle and has something to wake it; the Router's clock (router-clock.ts) for each whose
 * Router is not idle, in a transaction of its own: one that throws is logged and holds up no other. Then
 * the clocks of 10b (clocks/index.ts), at the same now, and the worktrees nobody uses, which goes on after it.
 */
export function tick(ctx: Ctx, at?: Date): void {
  if (ctx.closed) return;
  const now = at ? at.toISOString() : ctx.now();
  deliverHeld(ctx, { due: true });
  checkReplyFiles(ctx);
  const idle = ctx.db
    .select({ id: crdCoordinators.id })
    .from(crdCoordinators)
    .where(and(eq(crdCoordinators.status, 'open'), eq(crdCoordinators.routerState, 'idle')))
    .all();
  for (const { id } of idle) if (pendingForRouter(ctx, ctx.db, id).wakes) ctx.kick(id);
  const moving = ctx.db
    .select({ id: crdCoordinators.id })
    .from(crdCoordinators)
    .where(and(eq(crdCoordinators.status, 'open'), ne(crdCoordinators.routerState, 'idle')))
    .all();
  for (const { id } of moving) {
    if (ctx.closed) return;
    try {
      ctx.db.transaction((tx) => routerClock(ctx, tx, id, now));
    } catch (error) {
      ctx.log.error("the Router's clock of a coordinator failed", { coordinatorId: id, error: String(error) });
    }
  }
  runClocks(ctx, now);
  recycleWorktrees(ctx, now);
}
