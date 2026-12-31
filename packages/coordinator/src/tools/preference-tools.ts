import { readSettings, writeDeputyPreferences } from '../autopilot/settings.ts';
import { preferenceLengthError, preferencePassageError } from '@vibench/prompts';
import { CoordinatorsError } from '../host.ts';
import { ROUTER_AGENTS } from '../preference/router-agents.ts';
import {
  editGuidelines,
  type GuidelineEdit,
  type GuidelineRefusal,
  guidelineRefusalText,
  guidelinesProblem,
  isBlank,
  ownGuidelinesResult,
  preferenceFields,
  initialDescription,
  initialInstructions,
  preferenceResult,
  setDescription,
} from '@vibench/prompts';
import { z } from 'zod';
import type { Ctx } from '../context.ts';
import type { Tx } from '../host.ts';
import type { CoordinatorRow } from '../schema.ts';
import { effectivePreference } from '../preference/effective.ts';
import { shownModels } from '../preference/pi-names.ts';
import { writeGuidelines } from '../preference/own-guidelines.ts';
import { patchSchema } from '../preference/schema.ts';
import {
  changePreference,
  inspectAgain,
  inspectPreference,
  PreferenceError,
  type Inspection,
} from '../preference/runtime.ts';
import { ToolRejection, type ToolDef } from './table.ts';

const args = patchSchema
  .extend({
    reload: z.literal(true).optional().describe(preferenceFields.reload),
    deputy_preferences: z
      .strictObject({ old: z.string().min(1).optional(), new: z.string().optional() })
      .optional()
      .describe(preferenceFields.deputy_preferences),
    guideline: z
      .strictObject({ n: z.int().min(1).optional(), text: z.string() })
      .optional()
      .describe(preferenceFields.guideline),
    router: patchSchema.shape.router.unwrap().strict().optional().describe(preferenceFields.router),
    worker: patchSchema.shape.worker.unwrap().strict().optional().describe(preferenceFields.worker),
    deputy: patchSchema.shape.deputy.unwrap().strict().optional().describe(preferenceFields.deputy),
    roles: z
      .array(patchSchema.shape.roles.unwrap().element.strict())
      .max(30)
      .optional()
      .describe(preferenceFields.roles),
  })
  .strict()
  .refine(
    (a) =>
      a.reload
        ? Object.keys(a).length === 1
        : a.deputy_preferences !== undefined ||
          a.guideline !== undefined ||
          !!a.roles?.length ||
          !!a.worker?.models ||
          !!a.deputy?.models ||
          Object.keys(a.router ?? {}).length > 0,
    '请单独传 reload:true 或至少一项配置',
  );

/** The Router changes one line at a time, so that it never writes the others anew. The list as it is after it. */
function editOwn(ctx: Ctx, tx: Tx, row: CoordinatorRow, edit: GuidelineEdit): string[] {
  const refuse = (refusal: GuidelineRefusal): never => {
    throw new ToolRejection(guidelineRefusalText(refusal));
  };
  const was = row.ownGuidelines ?? [];
  if (edit.n === undefined && isBlank(edit.text)) return refuse({ kind: 'blank' });
  const lines = editGuidelines(was, edit);
  if (!lines) return refuse({ kind: 'no_line', n: edit.n!, count: was.length });
  const problem = guidelinesProblem(lines);
  if (problem) return refuse(problem);
  writeGuidelines(ctx, tx, row, { lines, was, by: 'router' });
  return lines;
}

function editPreferences(ctx: Ctx, tx: Tx, coordinatorId: string, edit: { old?: string; new?: string }) {
  const { preferences: was } = readSettings(tx);
  if (edit.old === undefined && edit.new === undefined) return was;
  const old = edit.old ?? '';
  const replacement = edit.new ?? '';
  const at = old ? was.indexOf(old) : was.length;
  if (at < 0 || (old && was.lastIndexOf(old) !== at)) throw new ToolRejection(preferencePassageError);
  const text = was.slice(0, at) + replacement + was.slice(at + old.length);
  writeDeputyPreferences(ctx, tx, text, was, { coordinatorId, old, new: replacement });
  return text;
}

export function preferenceTools(ctx: Ctx): ToolDef[] {
  const initial: ToolDef = {
    name: 'initial_instructions',
    onDemand: true,
    description: initialDescription,
    args: z.strictObject({}),
    scope: 'local',
    sideEffect: false,
    async prepare({ coordinator: c }) {
      return { ok: true, value: await inspectPreference(ctx, c, c.defaults.router.provider, 'known') };
    },
    handler(_tx, _context, _args, value) {
      const data = value as Inspection;
      const preference = effectivePreference(data.files, data);
      return { text: initialInstructions(preference, shownModels(data.catalog), ROUTER_AGENTS) };
    },
  };
  const set: ToolDef<z.infer<typeof args>> = {
    name: 'set_preference',
    onDemand: true,
    description: setDescription,
    args,
    scope: 'local',
    sideEffect: true,
    async prepare({ coordinator: c }, a) {
      const value = a.reload ? await inspectAgain(ctx, c) : undefined;
      return { ok: true, value };
    },
    handler(tx, { coordinator }, a, value) {
      try {
        const { guideline, deputy_preferences, ...input } = a;
        const parts: string[] = [];
        // A guideline alone leaves the settings: a Coordinator from before config files keeps having none.
        if (Object.keys(input).length) {
          const inspection = value as Inspection | undefined;
          const { preference, dropped } = changePreference(ctx, tx, coordinator.id, inspection, input);
          const own = guideline ? [] : (coordinator.ownGuidelines ?? []);
          parts.push(preferenceResult(preference, dropped, Object.keys(input), own));
        }
        if (deputy_preferences) parts.push(editPreferences(ctx, tx, coordinator.id, deputy_preferences));
        if (guideline) parts.push(ownGuidelinesResult(editOwn(ctx, tx, coordinator, guideline)));
        return { text: parts.join('\n\n') };
      } catch (error) {
        if (error instanceof CoordinatorsError && error.code === 'invalid_deputy_preferences')
          throw new ToolRejection(preferenceLengthError);
        if (error instanceof PreferenceError) throw new ToolRejection(error.message);
        throw error;
      }
    },
  };
  return [initial, set as ToolDef];
}
