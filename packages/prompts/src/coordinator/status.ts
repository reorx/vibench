import { NONE, heading } from '../render.ts';
import { WORKER_ROLES } from './roles.ts';
import { type RouterDecisionLine, routerDecisionLine } from './tools.ts';

import { indentRest, THREAD_KEY, threadEntry, type ThreadEntry } from './thread.ts';
import { ownGuidelinesSection } from './own-guidelines.ts';
import { modelList, preferenceSections, type PreferenceView, type ModelCatalog } from './preference.ts';

// The Status as the Router reads it (kb/plans/coordinator/coordinator-loop.md「这一期的工具」read_status):
// its three parts, the recent Decisions with all of what was chosen, and the recent entries, one line
// each. The same text goes before a batch sent to a new session. Phase 6 adds the Tasks, Workers and Flags.

export interface RouterStatusInput {
  title: string | null;
  goal: string | null;
  summary: string | null;
  next: string | null;
  /** The latest Decisions, oldest first, each with all of what was chosen. */
  decisions: RouterDecisionLine[];
  /** How many Decisions are before those. */
  earlierDecisions: number;
  /** The latest entries of the Thread, oldest first; null: no part for them (a brief has its own). */
  preference?: PreferenceView | null;
  /** The user's guidelines for this Coordinator alone, also of one without a preference. */
  ownGuidelines?: readonly string[] | null;
  entries: ThreadEntry[] | null;
  worker?: boolean;
  sections?: { name: string; text: string }[];
}

interface Choice {
  agent: string;
  model: string | null;
  effort: string | null;
}

export function deviceSections(defaults: Record<string, Choice>, catalog: ModelCatalog | null, configured = false) {
  const sections = [];
  if (!configured) {
    const effective = { ...defaults };
    for (const role of WORKER_ROLES) effective[role] = defaults[role] ?? defaults.default!;
    const text = Object.entries(effective)
      .map(
        ([role, choice]) => '- ' + role + ': ' + [choice.agent, choice.model, choice.effort].filter(Boolean).join('/'),
      )
      .join('\n');
    sections.push({ name: 'Role defaults', text });
  }
  if (catalog) sections.push({ name: 'Available models', text: modelList(catalog) });
  return sections;
}

function recentDecisions(decisions: RouterDecisionLine[], earlier: number): string {
  if (!decisions.length) return NONE;
  const note = `${earlier} earlier ${earlier === 1 ? 'Decision' : 'Decisions'} not shown. list decisions shows all.`;
  return [...(earlier ? [note] : []), ...decisions.map((d) => indentRest(routerDecisionLine(d)))].join('\n');
}

export function composeRouterStatus(input: RouterStatusInput): string {
  const parts = [
    heading('Status of this Coordinator'),
    `Title: ${input.title ?? NONE}`,
    `Goal: ${input.goal ?? NONE}`,
    `Summary: ${input.summary ?? NONE}`,
    `Next: ${input.next ?? NONE}`,
  ].join('\n');
  const own = input.ownGuidelines ?? [];
  const entries = input.entries?.length ? [THREAD_KEY, ...input.entries.map(threadEntry)].join('\n') : NONE;
  return [
    ...(input.preference
      ? preferenceSections(input.preference, input.entries !== null, own)
      : ownGuidelinesSection(own)),
    parts,
    `${heading('Recent Decisions')}\n${recentDecisions(input.decisions, input.earlierDecisions)}`,
    ...(input.worker || input.entries === null ? [] : [`${heading('Recent entries of the Thread')}\n${entries}`]),
    ...(input.sections ?? []).map((s) => heading(s.name) + '\n' + (s.text || NONE)),
  ].join('\n\n');
}
