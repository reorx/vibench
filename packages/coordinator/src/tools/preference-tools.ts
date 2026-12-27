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
        : a.guideline !== undefined ||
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
        const { guideline, ...input } = a;
        const parts: string[] = [];
        // A guideline alone leaves the settings: a Coordinator from before config files keeps having none.
        if (Object.keys(input).length) {
          const inspection = value as Inspection | undefined;
          const { preference, dropped } = changePreference(ctx, tx, coordinator.id, inspection, input);
          const own = guideline ? [] : (coordinator.ownGuidelines ?? []);
          parts.push(preferenceResult(preference, dropped, Object.keys(input), own));
        }
        if (guideline) parts.push(ownGuidelinesResult(editOwn(ctx, tx, coordinator, guideline)));
        return { text: parts.join('\n\n') };
      } catch (error) {
        if (error instanceof PreferenceError) throw new ToolRejection(error.message);
        throw error;
      }
    },
  };
  return [initial, set as ToolDef];
}
