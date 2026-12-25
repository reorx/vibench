import type { SetupGuide, SetupGuideAction, SetupStepId, SetupStepStatus } from '@vibench/http';
import type { ApiClient } from '@/lib/api/client.ts';
import type { Stage } from './stage.ts';

// 设置向导 (kb/docs/server-api.md「设置向导」). A world without it has a setup that is over. What the server
// works out from the facts is here what the scene says, changed by the user's decisions and by the one fact a
// story makes itself: a project added. With nothing left it is over for good, as the server writes it at a read.

const IDS: SetupStepId[] = ['permissions', 'agents', 'defaults', 'phone', 'project', 'first_run', 'app'];

/** The guide with these steps, the rest still to do. */
export function guideOf(
  statuses: Partial<Record<SetupStepId, SetupStepStatus>>,
  rest: Partial<SetupGuide> = {},
): SetupGuide {
  const steps = IDS.map((id) => ({ id, status: statuses[id] ?? ('todo' as const) }));
  return {
    steps,
    remaining: steps.filter(({ status }) => status === 'todo').length,
    completedAt: null,
    shouldOpen: false,
    showCard: true,
    device: { id: 'dev_local', name: 'Atlas', online: true },
    firstCoordinatorId: null,
    preferenceText: '',
    ...rest,
  };
}

const over = (): SetupGuide => ({
  ...guideOf(Object.fromEntries(IDS.map((id) => [id, 'done']))),
  completedAt: '2026-01-01T00:00:00.000Z',
  showCard: false,
});

export function setupGuideCalls(
  stage: Stage,
): Pick<ApiClient, 'getSetupGuide' | 'decideSetupGuide'> {
  return {
    getSetupGuide: () =>
      stage.answer('getSetupGuide', () => {
        if (stage.world.setupGuide) stage.world.setupGuide = settled(stage.world.setupGuide, stage.now());
        return structuredClone(stage.world.setupGuide ?? over());
      }),
    decideSetupGuide: (input) => {
      stage.setupDecisions.push(input);
      return stage.answer('decideSetupGuide', () => {
        const next = settled(decided(stage.world.setupGuide ?? over(), input), stage.now());
        stage.world.setupGuide = next;
        stage.push({ type: 'setup_guide.updated' });
        return structuredClone(next);
      });
    },
  };
}

const settled = (guide: SetupGuide, now: string): SetupGuide =>
  guide.completedAt || guide.remaining > 0
    ? guide
    : { ...guide, completedAt: now, shouldOpen: false, showCard: false };

/** One step stands differently now. */
export function setStep(guide: SetupGuide, id: SetupStepId, status: SetupStepStatus): SetupGuide {
  const steps = guide.steps.map((step) => (step.id === id ? { id, status } : step));
  return { ...guide, steps, remaining: steps.filter((step) => step.status === 'todo').length };
}

function decided(guide: SetupGuide, input: SetupGuideAction): SetupGuide {
  switch (input.action) {
    case 'skip':
      if (guide.steps.some(({ id, status }) => id === input.step && status === 'done')) return guide;
      return setStep(guide, input.step, 'skipped');
    case 'unskip':
      return setStep(guide, input.step, 'todo');
    case 'confirm_defaults':
      return setStep(guide, 'defaults', 'done');
    case 'app_installed':
      return setStep(guide, 'app', 'done');
    case 'close':
      return { ...guide, shouldOpen: false };
    case 'dismiss_card':
      return { ...guide, showCard: false };
    case 'start_first_run':
      return { ...guide, firstCoordinatorId: input.coordinatorId, shouldOpen: false };
  }
}
