import type {
  CoordinatorWorkerObservation,
  CoordinatorWorkerRegistration,
} from './api/types.ts';

// What the Coordinator pages put together from the overview's separate parts: a Worker is its
// registration plus what was observed of it.

/** A Worker as the page draws it: the registration and the observation of the same name. */
export type WorkerView = CoordinatorWorkerRegistration & Omit<CoordinatorWorkerObservation, 'name'>;

const UNSEEN: Omit<CoordinatorWorkerObservation, 'name'> = {
  state: null,
  takeover: null,
  takeoverAsked: false,
  interruptible: false,
  failStreak: 0,
  failing: false,
  nextInputSwitch: null,
  stalled: null,
  longTurnSince: null,
  authSource: null,
  authMismatch: false,
  retrying: null,
  activity: null,
  lastMessage: null,
  backgroundTasks: null,
  observedEffort: null,
  lastTurnEndedAt: null,
  lastActivityAt: null,
  contextUsage: null,
};

export function workerViews(
  workers: readonly CoordinatorWorkerRegistration[],
  states: readonly CoordinatorWorkerObservation[],
): WorkerView[] {
  const byName = new Map(states.map((state) => [state.name, state]));
  return workers.map((worker) => ({ ...UNSEEN, ...byName.get(worker.name), ...worker }));
}

/** The session the right column reads: the current one, or the last registered once there is none. */
export function workerSessionId(worker: Pick<WorkerView, 'currentSession' | 'sessions'>): string | null {
  return worker.currentSession?.id ?? worker.sessions.at(-1)?.id ?? null;
}

/** The Worker that takes Questions for the user in autopilot. Its name can be another, `deputy-2`. */
export const isDeputy = ({ role }: Partial<Pick<WorkerView, 'role'>>): boolean => role === 'deputy';

/** A Worker that answers what the user asks on the side (`/btw`): `btw`, `btw-2`. The Coordinator knows none of them. */
export const isBtw = ({ role }: Partial<Pick<WorkerView, 'role'>>): boolean => role === 'btw';

