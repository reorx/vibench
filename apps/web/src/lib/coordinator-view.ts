import type {
  CoordinatorSummary,
  CoordinatorWorkerObservation,
  CoordinatorWorkerRegistration,
  Device,
  Project,
} from './api/types.ts';
import type { CoordinatorRow } from './coordinator-home.ts';

// What the Coordinator pages put together from the overview's separate parts: a Worker is its
// registration plus what was observed of it, a home page row is a summary plus its project's name.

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

export function coordinatorRow(summary: CoordinatorSummary, projects: ReadonlyMap<string, string>): CoordinatorRow {
  return {
    id: summary.id,
    title: summary.title,
    project: projects.get(summary.projectId) ?? summary.projectId,
    state: summary.state,
    createdAt: summary.createdAt,
    lastActivityAt: summary.lastActivityAt,
    endedAt: summary.endedAt,
    started: summary.started,
    working: summary.workingWorkerCount,
    router: summary.router,
    attention: summary.attention,
    attentionCount: summary.attentionCount,
    pendingToolConfirmations: summary.pendingToolConfirmations,
    autopilot: summary.autopilot,
    noticeMute: summary.noticeMute,
    deputyUnseen: summary.deputyUnseen,
  };
}

/** A registered project the user can start a Coordinator in. */
export interface ProjectChoice {
  id: string;
  name: string;
  device: string;
  /** The project's directory: not written on the row, only told apart by on hover. */
  path: string;
  /**
   * Grey on the right: why it cannot be picked, else the device's name when the projects are on more
   * than one, else nothing.
   */
  note: string | null;
  /** Why it cannot take a Coordinator now, or null. What only the server knows shows once it refuses. */
  unavailable: string | null;
}

export function projectChoices(projects: readonly Project[], devices: readonly Device[]): ProjectChoice[] {
  const byId = new Map(devices.map((device) => [device.id, device]));
  const spread = new Set(projects.map((project) => project.deviceId)).size > 1;
  return projects.map((project) => {
    const device = byId.get(project.deviceId);
    const name = device?.name ?? project.deviceId;
    const unavailable = cannotTake(device);
    const note = unavailable ?? (spread ? name : null);
    return { id: project.id, name: project.name, device: name, path: project.path, note, unavailable };
  });
}

function cannotTake(device: Device | undefined): string | null {
  if (!device) return null;
  if (!device.online) return `${device.name} 离线`;
  if (device.claudeGuard && device.claudeGuard.state !== 'clear') return 'Claude 暂停中';
  if (!device.claude) return `${device.name} 上没有 Claude`;
  return null;
}
