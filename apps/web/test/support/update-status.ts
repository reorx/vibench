import { failureMessage, type Failure } from '../../../../packages/home/src/update-failure.ts';
import type { UpdateRun } from '../../src/lib/api/types.ts';
import { updatesAt } from '../../src/storybook/updates.ts';

// The stories' updates at one fixed moment; a failure's words from the command line's own function.

export {
  afterEight,
  afterThree,
  FAILURES,
  forLinux,
  got,
  LOG,
  newer,
  ownBuild,
  RECOVER,
  release,
  unfinished,
} from '../../src/storybook/updates.ts';

export const NOW = new Date(2026, 11, 24, 10, 0).getTime();

export const { status, run, ready } = updatesAt(NOW);

export function failedRun(failure: Failure, changes: Partial<UpdateRun> = {}): UpdateRun {
  const ended = run({ state: 'failed', finishedAt: NOW - 5000, ...changes });
  const { code, outcome } = failure;
  return { ...ended, failure: { code, outcome, message: failureMessage(ended, failure) } };
}
