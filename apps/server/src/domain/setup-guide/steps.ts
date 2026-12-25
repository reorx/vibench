import type { DevicePermissionId, DevicePermissionReport, SetupStep, SetupStepId } from '@vibench/http';
import type { AgentId } from '@vibench/protocol';

/** The three suggested macOS permissions; Web's SUGGESTED must match (tested in apps/web/test/permissions.test.ts). */
export const SUGGESTED_PERMISSIONS: readonly DevicePermissionId[] = [
  'full_disk_access',
  'accessibility',
  'screen_recording',
];

/** Whether every suggested permission is granted in the stored report; null before any report. */
export function permissionsGranted(report: Pick<DevicePermissionReport, 'items'> | null): boolean | null {
  if (!report) return null;
  return SUGGESTED_PERMISSIONS.every((id) => report.items.some((item) => item.id === id && item.status === 'granted'));
}

/** The only steps 设置向导 lets the user skip. */
export type SkippableStep = 'permissions' | 'phone' | 'app';

/** What is so now; asked again at every read, never stored (G1). */
export interface Facts {
  /** Every suggested permission is on; null: not known (until the permission panel of the second phase reports). */
  permissionsGranted: boolean | null;
  /** The agents of the Server's device. Claude's is the subscription login: an API key alone is not ready. */
  agents: { agent: AgentId; ready: boolean }[];
  /** The agents that can run a Coordinator. */
  coordinatorAgents: readonly AgentId[];
  /** ~/.agents/coordinator.yaml on the device; unknown: the device did not answer. */
  preferenceFile: 'present' | 'missing' | 'unknown';
  /** The host has joined the relay and a phone's passkey can log in through it. */
  phoneLinked: boolean;
  /** Projects on the Server's device. */
  projects: number;
  /** The first Coordinator's Worker handed in a result and the Coordinator replied to it. */
  firstRunDelivered: boolean;
}

/** What the user decided, as stored. */
export interface Decisions {
  skipped: readonly SkippableStep[];
  defaultsConfirmedAt: string | null;
  /** When a page first said it is installed as an App on the Server's device; null: never. */
  appInstalledAt: string | null;
  completedAt: string | null;
}

export interface GuideState {
  steps: SetupStep[];
  remaining: number;
  complete: boolean;
}

const SKIPPABLE: readonly SetupStepId[] = ['permissions', 'phone', 'app'];

/** The seven steps and whether the guide is over. Completed once is completed for good. */
export function guideState(facts: Facts, decisions: Decisions): GuideState {
  const done: [SetupStepId, boolean][] = [
    ['permissions', facts.permissionsGranted === true],
    ['agents', facts.agents.some(({ agent, ready }) => ready && facts.coordinatorAgents.includes(agent))],
    ['defaults', decisions.defaultsConfirmedAt !== null && facts.preferenceFile !== 'missing'],
    ['phone', facts.phoneLinked],
    ['project', facts.projects > 0],
    ['first_run', facts.firstRunDelivered],
    ['app', decisions.appInstalledAt !== null],
  ];
  const skipped = (id: SetupStepId) =>
    SKIPPABLE.includes(id) && (decisions.skipped as readonly SetupStepId[]).includes(id);
  const steps = done.map(
    ([id, isDone]): SetupStep => ({ id, status: isDone ? 'done' : skipped(id) ? 'skipped' : 'todo' }),
  );
  const remaining = decisions.completedAt ? 0 : steps.filter(({ status }) => status === 'todo').length;
  return { steps, remaining, complete: remaining === 0 };
}
