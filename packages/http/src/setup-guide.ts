// 设置向导 (kb/plans/2026-12-17-onboarding/setup-guide.md): seven steps from the first login to the first
// Coordinator's result and the App on the Mac (kb/plans/2026-12-25-install-app/index.md). What a step shows is
// worked out from the facts at every read; only the user's decisions, and that the App was installed, are stored.

/** In the order they are walked. */
export type SetupStepId = 'permissions' | 'agents' | 'defaults' | 'phone' | 'project' | 'first_run' | 'app';

export type SetupStepStatus = 'todo' | 'done' | 'skipped';

export interface SetupStep {
  id: SetupStepId;
  status: SetupStepStatus;
}

/** GET /api/setup-guide, and POST with the same answer. */
export interface SetupGuide {
  /** All seven, in order. */
  steps: SetupStep[];
  /** Steps still to do; skipped ones do not count. 0 once completed, whatever the facts became since. */
  remaining: number;
  /** When everything needed was first there; never taken back. */
  completedAt: string | null;
  /** Not completed, not left by the user and its first Coordinator not started yet: the home page of the host opens it by itself. */
  shouldOpen: boolean;
  /** The home page's card: not completed and not closed by the user. */
  showCard: boolean;
  /** The device the Server runs on, the only one the guide is about; null until one has connected. */
  device: { id: string; name: string; online: boolean } | null;
  /** The Coordinator opened in the step first_run; the last one when it was started again. */
  firstCoordinatorId: string | null;
  /** What a new ~/.agents/coordinator.yaml is written with. */
  preferenceText: string;
}

/**
 * POST /api/setup-guide: one decision of the user.
 * - skip, unskip: only permissions, phone and app can be skipped.
 * - confirm_defaults: 就用这些; also writes the configuration file when there is none.
 * - close: 以后再说. dismiss_card: the home page's card is closed, the menu entry stays.
 * - start_first_run: the Coordinator opened in the step first_run; a later one replaces it.
 * - app_installed: a page of the host's own entrance runs in the App's window, or its browser just installed it.
 *   The Server cannot see that by itself. The first time is kept.
 */
export type SetupGuideAction =
  | { action: 'skip' | 'unskip'; step: 'permissions' | 'phone' | 'app' }
  | { action: 'confirm_defaults' }
  | { action: 'close' | 'dismiss_card' | 'app_installed' }
  | { action: 'start_first_run'; coordinatorId: string };
