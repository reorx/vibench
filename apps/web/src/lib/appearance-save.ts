import type { MutationOptions } from '@tanstack/react-query';
import type { Appearance, AppearanceSettings, SaveAppearanceInput } from './api/types.ts';
import { mutationKeys } from './mutation-keys.ts';
import { optimisticAppearance } from './signal-scheme.ts';
import { type WholeSetting, wholeSaveOptions } from './whole-save.ts';

/**
 * Saving the account's appearance (kb/plans/2026-11-10-theme-settings/appearance-settings.md 决策 6): the whole
 * settings each time, null back to the default, as lib/whole-save.ts has it. app/queries.ts `useSaveAppearance` is
 * these options; test/appearance-save.test.ts runs them as they are.
 */
export function appearanceSaveOptions(
  save: (input: SaveAppearanceInput) => Promise<Appearance>,
  setting: Pick<WholeSetting<Appearance>, 'startSave' | 'saved' | 'notSaved'>,
): MutationOptions<Appearance, Error, AppearanceSettings | null> {
  return wholeSaveOptions(mutationKeys.appearance, (settings) => save({ settings }), optimisticAppearance, setting);
}
