import type { AutopilotLevel } from '@/lib/api/types.ts';
import { levelAt } from '@/lib/autopilot.ts';
import { AutopilotIcon } from './AutopilotIcon.tsx';

/**
 * Autopilot's level in two halves (kb/plans/2026-12-30-autopilot-meter/index.md): the wheel's turns green while it is on,
 * the other has as many green lines as the level it is on (autopilot.css `.au-capsule`). As wide on every level. Only to
 * look at: the button or the row around it says the level.
 */
export function Capsule({ level }: { level: AutopilotLevel }) {
  return (
    <span className="au-capsule" data-n={levelAt(level)} aria-hidden="true">
      <span>
        <AutopilotIcon />
      </span>
      <i />
      <i />
      <i />
    </span>
  );
}
