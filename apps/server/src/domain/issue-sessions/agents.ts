import type { AgentId } from '@vibench/protocol';
import { invalidRequest } from '../../errors.ts';

/** What the sessions of an Issue run on: not Pi (kb/plans/2026-12-25-pi-support/index.md). The requests refuse it first. */
export function issueAgent(agent: AgentId): Exclude<AgentId, 'pi'> {
  if (agent === 'pi') throw invalidRequest('Issue 的会话不能用 Pi');
  return agent;
}
