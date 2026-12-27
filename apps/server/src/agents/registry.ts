import { agyAdapter } from './agy/adapter.ts';
import type { AgentId } from '@vibench/protocol';
import { AppError } from '../errors.ts';
import type { AgentAdapter } from './interface.ts';
import { codexAdapter } from './codex/adapter.ts';
import { claudeAdapter } from './claude/adapter.ts';
import { piAdapter } from './pi/adapter.ts';

export class AdapterRegistry {
  private readonly adapters: Map<AgentId, AgentAdapter>;
  constructor(adapters: AgentAdapter[]) { this.adapters = new Map(adapters.map(adapter => [adapter.agent, adapter])); }
  list(): AgentAdapter[] { return [...this.adapters.values()]; }
  get(agent: AgentId): AgentAdapter {
    const adapter = this.adapters.get(agent);
    if (!adapter) throw new AppError(409, 'agent_not_found', `Agent ${agent} 不可用`);
    return adapter;
  }
}
export const agents = new AdapterRegistry([claudeAdapter, codexAdapter, agyAdapter, piAdapter]);
