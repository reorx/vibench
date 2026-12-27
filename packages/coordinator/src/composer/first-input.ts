import { featureOn } from '../features.ts';
import { and, eq } from 'drizzle-orm';
import { notDeputy } from '../components/deputy.ts';
import { workerAppend, workerMessage, workerFirst, workerRecovery } from '@vibench/prompts';
import type { CoordinatorsHost, Tx } from '../host.ts';
import { crdCoordinators, crdWorkers } from '../schema.ts';
import { assignedWorkerTasks } from '../components/tasks.ts';
import { worktreesFor } from '../worktrees/device.ts';
import { worktreeKey, worktreeRow } from '../worktrees/records.ts';
import { ROUTER_MCP, withBackground, workerMcpPath } from './launch.ts';

// These rarely used built-ins cost several thousand tokens in every full Worker (kb/docs/session-context).
const UNUSED_CLAUDE_TOOLS = ['Workflow', 'ScheduleWakeup', 'ListAgents'];

type WorkerFields = Pick<
  typeof crdWorkers.$inferSelect,
  'name' | 'role' | 'canWriteTasks' | 'readOnly' | 'independentCheck' | 'fullContext' | 'worktree'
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
    .where(and(eq(crdWorkers.coordinatorId, id), eq(crdWorkers.status, 'active'), notDeputy()))
    .orderBy(crdWorkers.name)
    .all()
    .filter((w) => w.name !== worker.name)
    .map((w) => ({ ...w, tasks: assignedWorkerTasks(tx, id, w.name).map((t) => t.n) }));
  const coordinator = tx.select().from(crdCoordinators).where(eq(crdCoordinators.id, id)).get()!;
  const { deviceId } = coordinator;
  const notifyRouter = featureOn(coordinator, 'notify_router');
  const worktree = worker.worktree && worktreeRow(tx, worktreeKey(coordinator, worker.worktree));
  const planDir = worker.readOnly && deviceId ? host.planDir?.(deviceId, id) : undefined;
  return {
    identity: {
      ...worker,
      notifyRouter,
      workerMessages: featureOn(coordinator, 'worker_messages'),
      ...(planDir ? { planDir } : {}),
      worktrees: !!worktreesFor({ host }, coordinator),
      worktree: worktree ? { ...worktree, projectPath: coordinator.cwd } : undefined,
    },
    others,
    planDir,
  };
}

export function workerComposer(tx: Tx, id: string, host: Pick<CoordinatorsHost, 'planDir' | 'background' | 'worktrees'>) {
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
      const { identity, planDir } = workerIdentity(tx, id, host, worker);
      const restricted = worker.readOnly && worker.agent === 'claude';
      const background = host.background?.(
        tx.select().from(crdCoordinators).where(eq(crdCoordinators.id, id)).get()!,
        'worker',
      );
      return {
        autoInput: workerRecovery,
        launch: {
          systemAppend: withBackground(workerAppend(identity), background),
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
