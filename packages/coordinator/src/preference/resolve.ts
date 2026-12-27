import { toColon } from '@vibench/prompts';
import { ROUTER_AGENTS } from './router-agents.ts';
import type { AgentCatalog } from '../host.ts';
import { resolvePi } from './pi-names.ts';
import type { PreferredModel } from './schema.ts';

/** Where a name without an Agent is looked for. Not Pi: its opus is another one, and is only meant by pi/opus. */
export const agents = ['claude', 'codex', 'agy'] as const;
type Agent = (typeof agents)[number];

function parts(name: string) {
  const suffix = name.match(/\[[^\[\]]+\]$/)?.[0] ?? '';
  const segments = name.slice(0, name.length - suffix.length).split('-');
  const date = segments.find((s) => /^\d{8}$/.test(s)) ?? '';
  const numeric = (s: string) => /^\d+(?:\.\d+)*$/.test(s);
  const family = segments.filter((s) => !numeric(s)).join('-');
  const version = segments.filter((s) => numeric(s) && s !== date).flatMap((s) => s.split('.').map(Number));
  return { segments, suffix, family, version, date };
}
type Candidate = ReturnType<typeof parts> & { agent: Agent; model: string; efforts: readonly string[] };

function newer(a: Candidate, b: Candidate) {
  for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
    const diff = (a.version[i] ?? 0) - (b.version[i] ?? 0);
    if (diff) return diff > 0 ? a : b;
  }
  return a.date >= b.date ? a : b;
}

function matches(name: string, catalog: AgentCatalog, scope: readonly Agent[]) {
  const alias = parts(name);
  const exact: Candidate[] = [];
  const partial: Candidate[] = [];
  const versionless: Candidate[] = [];
  const contains = (parts: string[]) => parts.some((_, i) => alias.segments.every((s, j) => parts[i + j] === s));
  for (const agent of scope) {
    for (const [model, efforts] of Object.entries(catalog[agent] || {})) {
      const id = model.toLowerCase();
      const candidate = { ...parts(id), model, efforts, agent };
      if (id === name) exact.push(candidate);
      else if (candidate.suffix === alias.suffix) {
        if (contains(candidate.segments)) partial.push(candidate);
        else if (contains(candidate.family.split('-'))) versionless.push(candidate);
      }
    }
  }
  return exact.length ? exact : partial.length ? partial : versionless;
}

/** The Agent written before the model, and the rest in the case it was written. */
export function splitAgent(text: string) {
  const at = text.indexOf('/');
  const prefix = text.slice(0, Math.max(at, 0)).toLowerCase();
  const agent = ([...agents, 'pi'] as const).find((a) => a === prefix);
  return { agent, rest: agent ? text.slice(at + 1) : text };
}

/** [agent/]model[:effort]. The whole is looked for first: a model may have a colon of its own, and no effort then. */
function read(agent: Agent | undefined, rest: string, catalog: AgentCatalog) {
  const scope: readonly Agent[] = agent ? [agent] : agents;
  const whole = matches(rest.toLowerCase(), catalog, scope);
  const at = rest.lastIndexOf(':');
  if (whole.length || at < 0) return { scope, name: rest, found: whole };
  const name = rest.slice(0, at);
  return { scope, name, effort: rest.slice(at + 1), found: matches(name.toLowerCase(), catalog, scope) };
}

/** The model of an entry in the words it was written in, without the effort. Without the Agent too, but for Pi's. */
export function modelName(text: string, catalog: AgentCatalog) {
  const { agent, rest } = splitAgent(text);
  return agent === 'pi' ? 'pi/' + resolvePi(rest, catalog.pi || {}).words : read(agent, rest, catalog).name;
}

function resolvePiModel(text: string, rest: string, { pi }: AgentCatalog, router: boolean): PreferredModel {
  const { problem, model, effort } = resolvePi(rest, pi || {});
  const skip = (why: PreferredModel['problem']): PreferredModel => ({ text, choice: null, problem: why });
  if (problem === 'slash_effort') return skip(problem);
  if (!rest || rest.endsWith(':')) return skip('unknown_model');
  // Its models have nothing to say to this, and are not waited for.
  if (router && !ROUTER_AGENTS.includes('pi')) return skip('router_unsupported');
  if (!pi) return skip(pi === false ? 'agent_unavailable' : 'catalog_unknown');
  return problem ? skip(problem) : { text, choice: { agent: 'pi', model, effort }, problem: null };
}

export function resolveModel(text: string, catalog: AgentCatalog, router = false): PreferredModel {
  const skip = (problem: NonNullable<PreferredModel['problem']>): PreferredModel => ({ text, choice: null, problem });
  const { agent, rest } = splitAgent(text);
  if (agent === 'pi') return resolvePiModel(text, rest, catalog, router);
  const { scope, name, found, ...split } = read(agent, rest, catalog);
  const effort = split.effort?.toLowerCase();
  // Told by the words alone: with any models, and with none known, the same entry gets the same reason.
  if (!found.length && toColon(text) !== text) return skip('slash_effort');
  if (!name || effort === '' || (!found.length && name.includes('/'))) return skip('unknown_model');
  const first = found[0];
  if (!first) {
    if (agent && catalog[agent] === false) return skip('agent_unavailable');
    const unknown = scope.some((a) => catalog[a] === undefined && (!router || ROUTER_AGENTS.includes(a)));
    return skip(unknown ? 'catalog_unknown' : 'unknown_model');
  }
  if (found.some((c) => c.agent !== first.agent || c.family !== first.family)) return skip('ambiguous_model');
  const best = found.reduce(newer);
  if (router && !ROUTER_AGENTS.includes(best.agent)) return skip('router_unsupported');
  const selected = best.efforts.find((e) => e.toLowerCase() === effort);
  if (effort && !selected) return skip('unsupported_effort');
  return { text, choice: { agent: best.agent, model: best.model, effort: selected ?? null }, problem: null };
}

export function firstChoice(models: readonly PreferredModel[]) {
  return models.find((m) => m.problem === null)?.choice ?? null;
}
