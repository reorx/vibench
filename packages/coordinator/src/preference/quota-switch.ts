import type { AgentCatalog, AgentQuotaWindow } from '../host.ts';
import type { AgentChoice } from '../types.ts';
import { resolveModel } from './resolve.ts';
import type { Preference } from './schema.ts';

/** The whole percentage left, rounded as the quota panel does (quotaView, apps/web/src/lib/devices.ts); null: not known. */
export function quotaLeft({ usedPercent, resetsAt, exhausted }: AgentQuotaWindow, now: number): number | null {
  if (resetsAt !== null && Date.parse(resetsAt) <= now) return null;
  if (exhausted) return 0;
  return usedPercent === null ? null : Math.min(100, Math.max(1, 100 - Math.round(usedPercent)));
}

export type Model = AgentChoice & { model: string };
const fallback = ['claude/sonnet', 'codex/astra:medium', 'agy/helium'];
const windows: Record<string, string | null> = {
  five_hour: null,
  seven_day: null,
  'gemini-5h': null,
  'gemini-weekly': null,
  seven_day_opus: 'opus',
  seven_day_sonnet: 'sonnet',
  seven_day_overage_included: 'fable',
};

// Same scopes as the quota panel (devices.windowName). Unknown readings are model-specific.
// A refusal with no identifiable scope is stronger evidence: exclude that whole service.
function scope(window: string) {
  if (Object.hasOwn(windows, window)) return windows[window]!;
  const id = /^(.+):\d+$/.exec(window)?.[1];
  return id === 'codex' ? null : (id ?? window);
}

export function remaining(choice: Model, readings: readonly AgentQuotaWindow[], now: number) {
  let left: number | null = null;
  for (const reading of readings) {
    if (reading.agent !== choice.agent) continue;
    const model = scope(reading.window);
    if (model && !choice.model.toLowerCase().includes(model)) continue;
    const value = quotaLeft(reading, now);
    if (value !== null && Number.isFinite(value)) left = Math.min(left ?? 100, value);
  }
  return left;
}

export const same = (a: AgentChoice | null, b: AgentChoice) => a?.agent === b.agent && a.model === b.model;

export interface Tried {
  choice: Model;
  automatic: boolean;
  exhausted?: { window: string | null; resetsAt: string | null };
}

function refused({ choice, exhausted }: Tried, candidate: Model, now: number) {
  if (same(choice, candidate)) return true;
  if (!exhausted || choice.agent !== candidate.agent) return false;
  if (exhausted.resetsAt && Date.parse(exhausted.resetsAt) <= now) return false;
  const model = exhausted.window && scope(exhausted.window);
  return !model || !choice.model.toLowerCase().includes(model) || candidate.model.toLowerCase().includes(model);
}

export function quotaSuccessor(
  preference: Preference,
  current: Model,
  origin: Model,
  tried: Tried[],
  catalog: AgentCatalog,
  readings: readonly AgentQuotaWindow[],
  now: number,
  allowed: (choice: Model) => boolean,
): Model | null {
  const manual = preference.overrides.some((o) => o.path === 'router.models' && o.by !== 'session');
  const models = manual ? preference.router.fileModels : preference.router.models;
  if (!models?.length) return null;
  const single = models.length === 1;
  const anchor = single ? origin : current;
  const match = models.findIndex((m) => same(m.choice, anchor) && m.choice?.effort === anchor.effort);
  const index = match < 0 ? models.findIndex((m) => same(m.choice, anchor)) : match;
  if (index < 0) return null;
  const candidates = single ? fallback.map((text) => resolveModel(text, catalog, true)) : models.slice(index + 1);
  let best: Model | null = null;
  let score = -2;
  for (const { choice, problem } of candidates) {
    if (problem || !choice?.model || choice.agent === 'pi' || choice.provider === 'api') continue;
    const candidate = { agent: choice.agent, model: choice.model, effort: choice.effort };
    if (!available(candidate, catalog) || !allowed(candidate)) continue;
    if (tried.some((t) => refused(t, candidate, now) || (single && t.automatic && t.choice.agent === choice.agent)))
      continue;
    const left = remaining(candidate, readings, now);
    if (left === 0) continue;
    if (!single) return candidate;
    if ((left ?? -1) > score) {
      best = candidate;
      score = left ?? -1;
    }
  }
  return best;
}

export function available({ agent, model, effort }: Model, catalog: AgentCatalog) {
  const entries = catalog[agent];
  const efforts = entries && entries[model];
  return !!efforts && (!effort || efforts.includes(effort));
}
