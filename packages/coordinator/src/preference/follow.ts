import type { AgentCatalog } from '../host.ts';
import { agents, modelName, resolveModel, splitAgent } from './resolve.ts';
import type { Preference, PreferredModel } from './schema.ts';

/** The words now name another model. alias: as modelName has them. from: null, not usable before. */
export interface ModelMove {
  alias: string;
  from: string | null;
  to: string;
}

/** An entry that was usable and is not any more. */
export interface ModelSkip {
  text: string;
  problem: NonNullable<PreferredModel['problem']>;
  /** unsupported_effort: the model the words name now. Otherwise the one they named before. */
  model: string | null;
  /** Who ran on it and now uses another entry: router, default, deputy or a role. Empty for a spare. */
  usedBy: string[];
}

function followModel(old: PreferredModel, catalog: AgentCatalog, router: boolean): PreferredModel {
  // Set by what could run a Router then, not by the catalog. Reading the file again settles it.
  if (old.problem === 'claude_only' || old.problem === 'router_unsupported') return old;
  // Its Agent was not asked, is not logged in or cannot run: nothing is known against it.
  if (old.choice && !catalog[old.choice.agent]) return old;
  // Stays ambiguous until every Agent answered: after a restart the first answer alone would look unique.
  if (old.problem === 'ambiguous_model' && !splitAgent(old.text).agent && agents.some((a) => catalog[a] === undefined))
    return old;
  const next = resolveModel(old.text, catalog, router);
  return next.problem === 'catalog_unknown' || next.problem === 'agent_unavailable' ? old : next;
}

function skipOf(
  { text, choice }: PreferredModel,
  problem: ModelSkip['problem'],
  catalog: AgentCatalog,
  router: boolean,
): ModelSkip {
  const { agent } = splitAgent(text);
  const name = modelName(text, catalog);
  const whole = agent && agent !== 'pi' ? agent + '/' + name : name;
  const now = problem === 'unsupported_effort' ? resolveModel(whole, catalog, router).choice : choice;
  return { text, problem, model: now?.model ?? null, usedBy: [] };
}

/** The words the preference keeps, resolved again. The files are not read again, so changes made since stay. */
export function followPreference(current: Preference, catalog: AgentCatalog) {
  const moved = new Map<string, ModelMove>();
  const skipped = new Map<string, ModelSkip>();
  const follow = (models: PreferredModel[], name: string, spare = false) => {
    const router = name === 'router';
    const used = spare ? undefined : models.find((m) => m.choice);
    return models.map((old) => {
      const next = followModel(old, catalog, router);
      const from = old.choice?.model ?? null;
      const to = next.choice?.model;
      if (to && to !== from) {
        const alias = modelName(old.text, catalog);
        moved.set(JSON.stringify([alias, from, to]), { alias, from, to });
      } else if (old.choice && next.problem) {
        const key = JSON.stringify([old.text, next.problem]);
        const skip = skipped.get(key) ?? skipOf(old, next.problem, catalog, router);
        if (old === used) skip.usedBy.push(name);
        skipped.set(key, skip);
      }
      return next;
    });
  };
  const preference: Preference = {
    ...current,
    router: {
      ...current.router,
      models: follow(current.router.models, 'router'),
      ...(current.router.fileModels && { fileModels: follow(current.router.fileModels, 'router', true) }),
    },
    worker: { models: follow(current.worker.models, 'default') },
    ...(current.deputy && { deputy: { models: follow(current.deputy.models, 'deputy') } }),
    roles: current.roles.map((role) => ({ ...role, models: follow(role.models, role.name) })),
  };
  return { preference, moved: [...moved.values()], skipped: [...skipped.values()] };
}
