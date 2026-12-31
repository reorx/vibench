import { BTW } from '../components/btw.ts';
import { btwLaunch } from '../composer/launch.ts';
import type { Ctx } from '../context.ts';
import type { Tx } from '../host.ts';
import { workerChoice } from '../preference/runtime.ts';
import type { CoordinatorRow, WorkerRow } from '../schema.ts';
import { insertWorker, insertWorkerSession, recordWorkerInput } from '../store.ts';
import type { AgentChoice } from '../types.ts';
import { chooseAgent, newWorker } from './registry.ts';
import { openWorkerSession, workerRow, workerSessions } from './sessions.ts';

export type BtwModel = Pick<AgentChoice, 'agent' | 'effort'> & { model: string };

/** No role preference or broadcast applies to a user's one-off choice. */
export function openBtw(ctx: Ctx, tx: Tx, coordinator: CoordinatorRow, model?: BtwModel) {
  const { id, deviceId, createdBy, cwd, defaults } = coordinator;
  let name = BTW;
  for (let n = 2; workerRow(tx, id, name); n++) name = BTW + '-' + n;
  const base = workerChoice(defaults);
  const choice = chooseAgent(
    model ? { ...base, effort: null } : base,
    model ? { agent: model.agent, model: model.model, effort: model.effort ?? undefined } : {},
    (provider) => ctx.host.agentCatalog?.(deviceId, createdBy, provider) ?? {},
  );
  const createdAt = ctx.now();
  const worker: WorkerRow = {
    ...newWorker({ coordinatorId: id, name, cwd, createdAt, choice }),
    role: BTW,
    readOnly: true,
  };
  const start = btwLaunch(coordinator, worker, ctx.host.background?.(coordinator, 'worker'));
  const sessionId = openWorkerSession(ctx.host, tx, coordinator, worker, start);
  insertWorker(tx, worker);
  insertWorkerSession(tx, { coordinatorId: id, name, n: 1, sessionId, startedAt: createdAt, endedAt: null });
  return {
    name,
    send(seq: number, text: string) {
      const inputId = workerSessions(ctx.host).send(tx, sessionId, text, { origin: 'coordinator_btw' });
      recordWorkerInput(tx, id, seq, sessionId, inputId);
    },
  };
}
