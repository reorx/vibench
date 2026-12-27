import { resolveModel } from '@vibench/coordinator';
import type { AgentId } from '@vibench/protocol';

interface Offered {
  id: string;
  efforts: string[];
}

/**
 * The model a name without a version names among these: the newest of that name (opus: claude-opus-5-6), by the rule the
 * Coordinator's aliases go by. None for a name that has a version, whether these have it or not: whoever wrote the
 * version wants that one, and is told when it is missing.
 */
export function latestModel<M extends Offered>(agent: AgentId, name: string, models: readonly M[]): M | undefined {
  // A suffix like [1m] says which variant, not which version. A slash would be read as an Agent, a colon as an effort.
  if (/[\d/:]/.test(name.replace(/\[[^\[\]]+\]$/, ''))) return undefined;
  const catalog = { [agent]: Object.fromEntries(models.map(({ id, efforts }) => [id, efforts])) };
  const { choice } = resolveModel(`${agent}/${name}`, catalog);
  return choice ? models.find(({ id }) => id === choice.model) : undefined;
}

/** The names the built-in defaults are kept as (BUILT_IN_EXECUTION, REPORTER_DEFAULT), and so the Web offers to follow. */
const FOLLOWED = ['opus', 'sonnet'];

/** What each of those names is now, for the Web to show: without the ones the device has no model for, undefined with none. */
export function latestModels(agent: AgentId, models: readonly Offered[]): Record<string, string> | undefined {
  if (agent !== 'claude') return undefined;
  const found = FOLLOWED.flatMap((name) => {
    const model = latestModel(agent, name, models);
    return model ? [[name, model.id] as const] : [];
  });
  return found.length ? Object.fromEntries(found) : undefined;
}
