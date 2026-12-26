import type { CoordinatorChecks, CoordinatorPreference } from '../../lib/api/types.ts';

/** The defaults of the server (DEFAULTS and DEFAULT_WORK_HOURS in packages/coordinator). */
const DEFAULT_CHECKS: CoordinatorChecks = {
  workHours: ['09:00-13:00', '15:00-23:00'],
  taskAfterMs: 20 * 60_000,
  flagEveryMs: 3 * 3_600_000,
  fileEveryMs: 3_600_000,
  muteTaskMaxMs: 24 * 3_600_000,
  muteFlagMaxMs: 7 * 24 * 3_600_000,
  worktreeAfterMs: 7 * 24 * 3_600_000,
};

/** What the checks of a Coordinator go by, as the server works it out from its settings. */
export function checksInForce(preference: CoordinatorPreference | null | undefined): CoordinatorChecks {
  const { workHours, checks } = preference?.router ?? {};
  const worktreeAfterMs = preference?.worktrees?.recycleAfterMs;
  const written = Object.entries({ workHours, ...checks, worktreeAfterMs }).filter(([, value]) => value != null);
  return { ...structuredClone(DEFAULT_CHECKS), ...Object.fromEntries(written) };
}
