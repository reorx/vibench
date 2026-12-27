// What the agent, model and effort of open_worker mean where Pi comes into it (kb/plans/2026-12-25-pi-support/
// coordinator.md「开 Worker 时怎么选」). Its models have long names, so short ones are read as in the configuration.
import { PI_MODELS_SHOWN, withColon, writtenProvider } from '@vibench/prompts';
import type { AgentCatalog } from '../host.ts';
import { newestPi, resolvePi } from '../preference/pi-names.ts';
import { splitAgent } from '../preference/resolve.ts';
import { refuse } from '../refusal.ts';
import type { AgentChoice } from '../types.ts';

type Call = Partial<Pick<AgentChoice, 'agent'>> & { model?: string; effort?: string };

/** The call with Pi's own ID in place of the words, when it is Pi's; any other as it is. */
export function readPiCall<C extends Call>(base: AgentChoice, call: C, pi: AgentCatalog['pi']): C {
  if (call.model === undefined) return call;
  const named = splitAgent(call.model);
  const prefixed = named.agent === 'pi';
  if (prefixed && (call.agent ?? 'pi') !== 'pi') refuse({ kind: 'agent_mismatch', agent: call.agent!, model: call.model });
  if (!prefixed && (call.agent ?? base.agent) !== 'pi') return call;
  // Refused with the other Agents there are.
  if (pi === false) return { ...call, agent: 'pi' };
  const words = prefixed ? named.rest : call.model;
  const read = resolvePi(words, pi ?? {});
  const colon = withColon('pi/' + words);
  // The role's Pi is not enough: opus is Claude Code's wherever pi/ is not written. A whole ID can only be Pi's.
  if (!prefixed && !call.agent && read.model?.toLowerCase() !== read.words.toLowerCase())
    refuse({ kind: 'pi_prefix', model: words, write: colon });
  if (read.problem === 'slash_effort') refuse({ kind: 'slash_effort', write: prefixed ? colon : colon.slice('pi/'.length) });
  if (read.model === null) {
    const provider = read.fits.length || !pi ? undefined : writtenProvider('pi/' + words);
    refuse({ kind: 'unknown_model', ...choices(read.fits, pi ?? {}), ...(provider && { provider }) });
  }
  // With an effort beside it, a wrong one in the name says nothing.
  if (read.problem === 'unsupported_effort' && call.effort === undefined)
    refuse({ kind: 'unsupported_effort', choices: [...pi![read.model]!] });
  return { ...call, agent: 'pi', model: read.model, effort: call.effort ?? read.effort ?? undefined };
}

/** Those the name fits, or the newest there are. */
function choices(fits: readonly string[], models: Exclude<AgentCatalog['pi'], false | undefined>) {
  const full = (ids: readonly string[]) => ids.map((id) => 'pi/' + id);
  if (fits.length) return { choices: full(fits) };
  const newest = newestPi(models, PI_MODELS_SHOWN);
  const all = full(Object.keys(newest.models));
  return all.length ? { choices: all, more: newest.more } : { choices: all };
}
