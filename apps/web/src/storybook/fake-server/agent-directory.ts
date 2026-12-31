import type { AgentEntry, AgentId } from '@/lib/api/types.ts';
import { providerOf } from '@/lib/claude-provider.ts';
import { apiReadiness } from './claude-api.ts';
import { recheckAgents } from './coordinators.ts';
import type { Stage } from './stage.ts';
import type { World } from './world.ts';

/** The refreshes of a world with agentChecks 'held', each until the checks end. */
const waiting = new WeakMap<World, (() => void)[]>();

/** GET /api/devices/:id/agents. */
export async function listAgents(stage: Stage, deviceId: string, refresh: boolean, agent?: AgentId): Promise<AgentEntry[]> {
  stage.agentReads.push({ refresh });
  const { world } = stage;
  if (refresh && world.agentChecks === 'held')
    await new Promise<void>((resolve) => waiting.set(world, [...(waiting.get(world) ?? []), resolve]));
  return stage.answer('listAgents', () => {
    if (refresh) recheckAgents(stage, deviceId, agent);
    return directoryEntries(stage, deviceId).filter((entry) => agent === undefined || entry.agent === agent);
  });
}

/** The device answers for each agent in turn, each pushed by itself; then whoever waited for them all is answered. */
export function endHeldChecks(stage: Stage, deviceId: string): void {
  const device = stage.device(deviceId);
  for (const { agent } of stage.deviceView(device).agents) {
    recheckAgents(stage, deviceId, agent);
    const details = stage.world.deviceDetails?.[deviceId];
    const checkedAt = stage.now();
    if (details) details.agents = details.agents.map((held) => (held.agent === agent ? { ...held, checkedAt } : held));
    stage.setDevice(device);
  }
  for (const answer of waiting.get(stage.world)?.splice(0) ?? []) answer();
}

/** The same directory serves the picker and the Coordinator's role checks. */
export function directoryEntries(stage: Stage, deviceId: string): AgentEntry[] {
  const entries = [...(stage.world.directories?.[deviceId] ?? stage.world.agents)];
  const subscription = entries.find((entry) => entry.agent === 'claude' && providerOf(entry) === 'subscription');
  if (subscription && !entries.some((entry) => providerOf(entry) === 'api')) {
    entries.push({
      ...subscription,
      provider: 'api',
      inspection: subscription.inspection && {
        ...subscription.inspection,
        authenticated: subscription.inspection.installed,
        error: undefined,
      },
    });
  }
  const device = stage.world.devices.find((device) => device.id === deviceId);
  return entries.map((entry) => {
    const provider = providerOf(entry) ?? null;
    const guard = entry.agent === 'claude' ? device?.claudeGuard : undefined;
    if (guard && guard.state !== 'clear') {
      const error = { code: 'claude_halted', message: 'Claude 已暂停，等待保护解除后手动恢复', detail: guard.reason };
      return { ...entry, provider, stale: true, error };
    }
    const unavailable = provider === 'api' ? apiReadiness(stage, deviceId) : undefined;
    if (unavailable) {
      return { ...entry, provider, inspection: null, checkedAt: null, stale: true, error: unavailable };
    }
    const error = device?.online ? entry.error : { code: 'dispatcher_offline', message: 'Dispatcher 不在线' };
    return { ...entry, provider, stale: Boolean(entry.stale || error), error };
  });
}
