// Pi's model directory as agent.inspect answers it. Pi gives a map of levels per model instead of a list; this is its own
// rule for reading it (packages/ai/src/models.ts of pi, checked on 119 models: kb/notes/2026-12-25-pi-rpc-behavior.md,
// section 12).
import type { AgentModel, JsonObject } from '@vibench/protocol';
import { CommandError } from '../../errors.ts';

/** From the least to the most. */
const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/** A model has these only when it says so. */
const NAMED_ONLY = ['xhigh', 'max'];

export interface NativeModel {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
  /** null: the model does not have the level. */
  thinkingLevelMap?: Record<string, string | null>;
}

/** The efforts of a model, none for one that does not think. */
export function effortsOf({ reasoning, thinkingLevelMap = {} }: NativeModel): string[] {
  if (!reasoning) return [];
  return LEVELS.filter((level) => {
    const mapped = thinkingLevelMap[level];
    return mapped === undefined ? !NAMED_ONLY.includes(level) : mapped !== null;
  });
}

/** What Pi runs a model at when the user's default is a level it does not have: the next one up, or else down. */
function nearest(efforts: string[], level: string): string | undefined {
  const at = LEVELS.indexOf(level);
  return efforts.find((effort) => LEVELS.indexOf(effort) >= at) ?? efforts.at(-1);
}

/** state: get_state of a session on the user's defaults. Its level says nothing when its model does not think. */
export function modelDirectory(native: readonly NativeModel[], state: JsonObject): AgentModel[] {
  const current = state.model as NativeModel | undefined;
  const level = current?.reasoning && typeof state.thinkingLevel === 'string' ? state.thinkingLevel : undefined;
  return native.map((model) => {
    const { provider, id, name } = model;
    if (!provider || !id) throw new CommandError('agent_protocol_error', 'Pi lists a model without provider and id');
    const efforts = effortsOf(model);
    const defaultEffort = level === undefined ? undefined : nearest(efforts, level);
    return {
      id: `${provider}/${id}`,
      displayName: name ?? id,
      isDefault: provider === current?.provider && id === current.id,
      efforts,
      ...(defaultEffort && { defaultEffort }),
    };
  });
}
