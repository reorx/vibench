import type { ApiClient } from '@/lib/api/client.ts';
import type { AgentId, AgentVersion, ProtocolError } from '@/lib/api/types.ts';
import { directoryEntries } from './agent-directory.ts';
import { recheckAgents } from './coordinators.ts';
import { apiError, type Stage } from './stage.ts';
import type { World } from './world.ts';

// GET /api/devices/:id/agents/versions and POST /api/devices/:id/agents/:agent/update, as kb/docs/server-api.md
// describes them (「Agent 的版本与更新」): an update runs on by itself, the page reads how it goes, and once it is
// idle again the models are those of the new command line.

/** What a story says of an agent's versions; the installed one is its directory's. */
export type FakeVersion = Partial<Pick<AgentVersion, 'latest' | 'error' | 'sessions' | 'update'>>;

const UPDATE_MS = 1500;

/** The updates of a world with agentUpdateMs 'held', each until the story ends it. */
const held = new WeakMap<World, (() => void)[]>();

export function endHeldUpdates({ world }: Stage): void {
  for (const end of held.get(world)?.splice(0) ?? []) end();
}

export function agentVersionCalls(stage: Stage): Pick<ApiClient, 'listAgentVersions' | 'updateAgent'> {
  const told = (deviceId: string, agent: AgentId): FakeVersion => {
    const devices = (stage.world.agentVersions ??= {});
    return ((devices[deviceId] ??= {})[agent] ??= {});
  };
  const view = (deviceId: string, agent: AgentId): AgentVersion => {
    const entry = directoryEntries(stage, deviceId).find((each) => each.agent === agent && each.provider !== 'api');
    const said = told(deviceId, agent);
    const current = (entry?.inspection?.installed && entry.inspection.version) || null;
    const error = unavailable(stage, deviceId, agent) ?? said.error;
    return {
      agent,
      current,
      latest: said.latest === undefined ? current : said.latest,
      checkedAt: entry?.checkedAt ?? null,
      ...(error && { error }),
      sessions: said.sessions ?? 0,
      update: said.update ?? { state: 'idle' },
    };
  };
  return {
    listAgentVersions: (deviceId) =>
      stage.answer('listAgentVersions', () => {
        stage.device(deviceId);
        return (['claude', 'codex', 'agy', 'pi'] as const).map((agent) => view(deviceId, agent));
      }),
    updateAgent: (deviceId, agent) =>
      stage.answer('updateAgent', () => {
        stage.device(deviceId);
        const refused = unavailable(stage, deviceId, agent);
        if (refused) throw apiError({ status: refused.code === 'claude_halted' ? 409 : 503, ...refused });
        const said = told(deviceId, agent);
        if (said.update?.state === 'running')
          throw apiError({ status: 409, code: 'agent_update_running', message: '正在更新，结束后才能再更新一次' });
        said.update = { state: 'running', startedAt: stage.now() };
        const end = () => {
          const refused = said.error?.code === 'agent_update_unsupported' ? { output: '', error: said.error } : undefined;
          const failed = stage.world.failedUpdates?.[deviceId]?.[agent] ?? refused;
          if (!failed) recheckAgents(stage, deviceId, agent);
          said.update = failed ? { state: 'failed', at: stage.now(), ...failed } : { state: 'idle' };
        };
        const { agentUpdateMs = UPDATE_MS } = stage.world;
        if (agentUpdateMs === 'held') held.set(stage.world, [...(held.get(stage.world) ?? []), end]);
        else stage.later(agentUpdateMs, end);
        return view(deviceId, agent);
      }),
  };
}

/** Why the device is not asked. */
function unavailable(stage: Stage, deviceId: string, agent: AgentId): ProtocolError | undefined {
  const { online, claudeGuard } = stage.device(deviceId);
  if (!online) return { code: 'dispatcher_offline', message: 'Dispatcher 不在线' };
  if (agent === 'claude' && claudeGuard && claudeGuard.state !== 'clear')
    return { code: 'claude_halted', message: 'Claude 已暂停，等待保护解除后手动恢复', detail: claudeGuard.reason };
  return undefined;
}
