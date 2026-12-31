// What every part of the API shares: open value sets, errors, the user, devices and projects.
// kb/docs/glossary.md lists the values of the types here: a change goes there in the same commit.

import type { DeviceProcessSummary } from './monitor.ts';
import type { DevicePermissionReport } from './permissions.ts';

/**
 * A known set of values plus anything a later server may send. A client shows a value it does not
 * know with a generic style instead of breaking. The server itself only sends the known values.
 */
export type Open<Known extends string> = Known | (string & {});

export type AgentId = 'claude' | 'codex' | 'agy' | 'pi';

/**
 * An error with a machine-readable code, e.g. the `startError` of a start, as the dispatcher or the
 * server reported it. Codes not listed in kb/docs/server-api.md have to be tolerated. `detail` is
 * the raw error text, to be shown as is (git's stderr, an OS error; for privacy_pending and
 * privacy_denied one protected location per line). internal_error, an error the device did not
 * classify, has none (API 45).
 */
/** File reads can fail with file_gone (410) or device_offline (503). */
export interface ProtocolError {
  code: string;
  message: string;
  detail?: string;
}

export interface User {
  id: string;
  username: string;
}

/** A newly generated pairing code; the id is for authenticated status polling. */
export interface PairingCode {
  id: string;
  code: string;
  expiresAt: string;
  installCommand: string;
}

/** Contains no pairing secret or device credential. Expired codes remain queryable. */
export interface PairingStatus {
  id: string;
  expiresAt: string;
  usedAt: string | null;
  deviceId: string | null;
}

export interface Device {
  /** False includes legacy dispatchers without this capability. */
  autoUpdate: boolean;
  /** May borrow this device's Claude proxy after a failed direct download. */
  updateProxyAllowed: boolean;
  /** Derived from reported HOME and hostname; null when either is unavailable or invalid. */
  sshTargetSuggestion: string | null;
  /** null after a compatible hello. */
  upgrade: {
    state: 'upgrading' | 'incomplete';
    from: string;
    since: string;
    downloadFailed: 'direct' | 'proxy' | null;
  } | null;
  readiness: DeviceReadiness;
  removed: boolean;
  sshTarget: string | null;
  claudeProxy: string | null;
  masterOf: string[];
  runningSessions: number;
  /** The Agent processes in its latest sample (monitor.ts); null when there is none. */
  processes: DeviceProcessSummary | null;
  /** Last reported protection state; offline devices cannot confirm clearance. */
  claudeGuard: { state: 'clear' | 'stopping' | 'halted'; reason: string; changedAt: string } | null;
  /** Last reported herdr connectivity; null when integration is disabled on this device. */
  herdr: {
    state: 'connected' | 'unavailable';
    reason: string | null;
    serverVersion: string | null;
    /** Both versions parse as semver and the binary is newer than the running herdr server. */
    serverStale: boolean;
  } | null;
  id: string;
  name: string;
  /** The dispatcher's version. */
  version: string;
  os: string;
  arch: string;
  /** null when the dispatcher did not find claude on that machine. */
  claude: { path: string; version: string | null } | null;
  online: boolean;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  /**
   * Claude and Codex as the device page shows them, each with its latest known quota, so a list of
   * devices can show quota without reading every detail.
   */
  agents: DeviceAgent[];
}

export interface DeviceReadiness {
  state: 'pending' | 'ready' | 'blocked';
  reasons: Array<{ id: string; message: string }>;
}

export interface DeviceAgent {
  agent: AgentId;
  installed: boolean;
  version: string | null;
  authenticated: boolean;
  account: { label: string; plan?: string } | null;
  checkedAt: string | null;
  stale: boolean;
  /** An empty windows array means no data for the current account. */
  quota: DeviceAgentQuota;
}

export interface DeviceAgentQuota {
  offline: boolean;
  windows: QuotaWindow[];
}

export interface QuotaWindow {
  window: string;
  status: string | null;
  /** Percentage points, not a fraction; null means unknown. Expiry never resets this value. */
  usedPercent: number | null;
  resetsAt: string | null;
  observedAt: string;
  expired: boolean;
  /** False after reset time, even if the last observation was rejected. */
  exhausted: boolean;
}

export interface DeviceCheck {
  id: string;
  title: string;
  status: 'pass' | 'missing' | 'fail' | 'na';
  detail?: string;
  fix?: string;
  checkedAt: string | null;
  stale: boolean;
}

export interface DeviceDetail extends Device {
  access: DeviceAccess;
  checks: DeviceCheck[];
  /** Latest macOS permission report; null until checked at least once. */
  permissions: DevicePermissionReport | null;
}

export interface AddProjectResponse {
  project: Project;
  /** Real path of the selected directory before resolving to a repository root. */
  dir: string;
  /** The folder was that of a deleted Project, which is back with its name and records (200, not 201). */
  restored: boolean;
}

export interface Project {
  id: string;
  deviceId: string;
  name: string;
  /** Registered directory, resolved to the repository root when added inside a repository. */
  path: string;
  /** Latest observation for display only. Starting an Issue checks again. */
  git: boolean;
  /** The branch when added, or null outside git or with detached HEAD. */
  currentBranch: string | null;
  createdAt: string;
  /**
   * Deleted in Project 管理, its records kept. No list has it; its Issues and Coordinators can still be read by
   * their address, and take no message, start or change (409 project_deleted) until it is restored.
   */
  deletedAt: string | null;
}

/** The fixed kinds of an issue category. Behavior goes by these, never by a category's name. */
export type CategoryType = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'to_merge' | 'done';

/** How many of a project's issues are in one of its categories. */
export interface ProjectCategoryCount {
  categoryId: string;
  type: Open<CategoryType>;
  name: string;
  position: number;
  count: number;
}

/** A project as the project list shows it, with how its issues spread over its categories. */
export interface ProjectSummary extends Project {
  /** Every category of the project in position order, those without issues with 0. */
  categoryCounts: ProjectCategoryCount[];
  /**
   * The latest updatedAt among the project's issues and their own sessions (a side agent's does not
   * count); null while the project has no issues.
   */
  lastActivityAt: string | null;
  /**
   * The latest createdAt among the project's issues, whoever created them (web, CLI or an Agent);
   * null while the project has no issues. The new-issue project picker orders by it.
   */
  lastIssueCreatedAt: string | null;
}

export interface DeviceAccess {
  /** Authorizations granted by this device, including pending revocations. */
  subDevices: Array<{ deviceId: string; name: string; state: 'authorized' | 'revoking'; authorizedAt: string }>;
  /** Every other project master, including those not yet authorized. */
  masters: Array<{
    deviceId: string;
    name: string;
    state: 'unauthorized' | 'authorized' | 'revoking';
    connection: 'unchecked' | 'connected' | 'failed';
    detail?: string;
    checkedAt: string | null;
    stale: boolean;
  }>;
}
