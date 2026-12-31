import { featureOn } from '../features.ts';
import { and, eq } from 'drizzle-orm';
import { notProgramWorker } from '../components/deputy.ts';
import { workerAppend, workerMessage, workerFirst, workerRecovery } from '@vibench/prompts';
import type { CoordinatorsHost, Tx } from '../host.ts';
import { crdCoordinators, crdWorkers } from '../schema.ts';
import { assignedWorkerTasks } from '../components/tasks.ts';
import { deviceWorktrees, worktreeKey, worktreeRow } from '../worktrees/records.ts';
import { ROUTER_MCP, UNUSED_CLAUDE_TOOLS, withBackground, workerMcpPath } from './launch.ts';

type WorkerFields = Pick<
  typeof crdWorkers.$inferSelect,
  'name' | 'role' | 'canWriteTasks' | 'readOnly' | 'independentCheck' | 'fullContext' | 'worktree' | 'cwd'
>;

/** Who the Worker is and the other active Workers: how its first input begins, and its brief (D282). */
export function workerIdentity<W extends WorkerFields>(
  tx: Tx,
  id: string,
  host: Pick<CoordinatorsHost, 'planDir' | 'worktrees'>,
  worker: W,
) {
  const others = tx
    .select()
    .from(crdWorkers)
    .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.status, 'active'), notProgramWorker()))
    .orderBy(crdWorkers.name)
    .all()
    .filter((w) => w.name !== worker.name)
    .map((w) => ({ ...w, tasks: assignedWorkerTasks(tx, id, w.name).map((t) => t.n) }));
  const coordinator = tx.select().from(crdCoordinators).where(eq(crdCoordinators.id, id)).get()!;
  const { deviceId } = coordinator;
  const notifyRouter = featureOn(coordinator, 'notify_router');
  const worktree = worker.worktree
    ? worktreeRow(tx, worktreeKey(coordinator, worker.worktree))
    : worker.cwd !== coordinator.cwd &&
      host.worktrees &&
      deviceWorktrees(tx, deviceId).find((row) => row.path === worker.cwd);
  const planDir = worker.readOnly && deviceId ? host.planDir?.(deviceId, id) : undefined;
  return {
    identity: {
      ...worker,
      notifyRouter,
      workerMessages: featureOn(coordinator, 'worker_messages'),
      ...(planDir ? { planDir } : {}),
      worktrees: !!host.worktrees,
      worktree: worktree ? { ...worktree, projectPath: worktree.repoPath } : undefined,
    },
    others,
    planDir,
    deviceId,
  };
}

export function workerComposer(
  tx: Tx,
  id: string,
  host: Pick<CoordinatorsHost, 'planDir' | 'background' | 'worktrees' | 'cliAvailable'>,
) {
  const composer = {
    message: workerMessage,
    open({
      worker,
      message,
      task,
    }: {
      worker: typeof crdWorkers.$inferSelect;
      message: string;
      task?: { n: number; title: string; content: string };
    }) {
      const { identity, others } = workerIdentity(tx, id, host, worker);
      return { text: workerFirst(identity, others, message, task), ...composer.launch(worker) };
    },
    /** How its sessions start, the first one and any that replaces it (10a): the same for every session. */
    launch(worker: typeof crdWorkers.$inferSelect) {
      const { identity, planDir, deviceId } = workerIdentity(tx, id, host, worker);
      const cliEnv = host.cliAvailable?.(deviceId) ?? false;
      const restricted = worker.readOnly && worker.agent === 'claude';
      const background = host.background?.(
        tx.select().from(crdCoordinators).where(eq(crdCoordinators.id, id)).get()!,
        'worker',
      );
      return {
        autoInput: workerRecovery,
        launch: {
          cliEnv,
          systemAppend: withBackground(workerAppend({ ...identity, cliEnv }), background),
          builtinTools: restricted
            ? planDir
              ? ('read_bash_write' as const)
              : ('read_bash' as const)
            : ('all' as const),
          loadSettings: true,
          interactive: false,
          ...(worker.agent === 'claude' ? { mcpStrict: restricted } : {}),
          ...(worker.agent === 'claude' && !restricted ? { claudeTools: { without: [...UNUSED_CLAUDE_TOOLS] } } : {}),
          mcpServers: [{ name: ROUTER_MCP, path: workerMcpPath(id, worker), required: restricted }],
        },
      };
    },
  };
  return composer;
}
