// How a model was read while its effort still stood after a slash (up to 1.6.1): preference/resolve.ts of that version,
// word for word. Only to compare with: what the update rewrites has to name the same model as before
// (kb/plans/2026-12-25-pi-support/notation.md).
import type { AgentCatalog } from '../../src/host.ts';
import { ROUTER_AGENTS } from '../../src/preference/router-agents.ts';
import type { PreferredModel } from '../../src/preference/schema.ts';

const agents = ['claude', 'codex', 'agy'] as const;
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

/** [agent/]model[/effort], in the case it was written. rest: more than that, so not a model. */
function splitModel(text: string) {
  const tokens = text.split('/');
  const prefix = tokens[0]!.toLowerCase();
  const agent = tokens.length > 1 ? agents.find((a) => a === prefix) : undefined;
  if (agent) tokens.shift();
  const [name = '', effort, ...rest] = tokens;
  return { agent, name, effort, rest };
}

export function resolveSlashed(text: string, catalog: AgentCatalog, router = false): PreferredModel {
  const skip = (problem: NonNullable<PreferredModel['problem']>): PreferredModel => ({ text, choice: null, problem });
  const { agent, name: written, rest, ...split } = splitModel(text);
  const name = written.toLowerCase();
  const effort = split.effort?.toLowerCase();
  if (!name || rest.length || effort === '') return skip('unknown_model');
  const scope: readonly Agent[] = agent ? [agent] : agents;
  const found = matches(name, catalog, scope);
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
