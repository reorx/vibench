import { recordWorktreeUse } from '../../src/store.ts';
import { currentSession, workerRow } from '../../src/workers/sessions.ts';
import { usesOf, worktreeKey, worktreeRow } from '../../src/worktrees/records.ts';
import type { WorktreeUse } from '../../src/types.ts';
import type { LocalCommandPayload } from '@vibench/sessions';
import { seam, type WorldOptions } from './world.ts';
import { FakeWorktrees } from './worktrees.ts';

/** A world whose device has git worktrees, and one Coordinator with its Router at work. */
export async function worktreeWorld(options: WorldOptions = {}) {
  const git = new FakeWorktrees();
  const w = await seam({ worktrees: git, ...options });
  const open = async (title: string) => {
    const id = w.create({ title });
    w.say(id, 'go');
    await w.settle();
    return id;
  };
  const id = await open('First');
  const session = (of: string, worker?: string) =>
    worker === undefined ? w.current(of) : currentSession(w.db, of, worker)!.sessionId;
  /** A call as the Agents make them, of the Router or of a Worker. */
  const call = async (tool: string, args: unknown, { of = id, as }: { of?: string; as?: string } = {}) => {
    const result = await w.coordinators.callToolAsync({ coordinatorId: of, sessionId: session(of, as) }, tool, args);
    await w.settle();
    return result;
  };
  /** The same, which has to go well. */
  const does = async (...args: Parameters<typeof call>) => {
    const result = await call(...args);
    if (!result.ok) throw new Error(`${args[0]} was refused: ${result.reason}`);
    return result.text;
  };
  const openWorker = (name: string, more: Record<string, unknown> = {}, of = id) =>
    does('open_worker', { name, message: 'go', ...more }, { of });
  const key = (name: string) => worktreeKey(w.coordinator(id), name);
  return {
    w,
    git,
    id,
    open,
    call,
    does,
    openWorker,
    key,
    row: (name: string) => worktreeRow(w.db, key(name)),
    worker: (name: string, of = id) => workerRow(w.db, of, name)!,
    /** How its current session was started on the device. */
    start: (name: string, of = id) =>
      w.runner.of('start', session(of, name))[0]!.payload as LocalCommandPayload<'session.start'>,
    /** Who has to do with it, as coordinator/name:how, in no order. */
    uses: (name: string) =>
      usesOf(w.db, key(name))
        .map(({ coordinatorId, worker, how }) => `${coordinatorId}/${worker}:${how}`)
        .toSorted(),
    use: (worktree: string, worker: string, how: WorktreeUse, of = id) => {
      const { name: _, ...repo } = key(worktree);
      recordWorktreeUse(w.db, { ...repo, worktree, coordinatorId: of, worker, how, at: w.clock.now().toISOString() });
    },
  };
}
