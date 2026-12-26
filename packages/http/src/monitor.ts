import type { AgentId } from './common.ts';

/**
 * The processes of a device and its machine, from the dispatcher's sample every 30 seconds (protocol v18,
 * kb/docs/server-api.md「设备的进程与资源」). Read by polling, never pushed.
 */

/** macOS memory pressure; what tells whether memory used near the total matters. */
export type MemPressure = 'normal' | 'warn' | 'critical';

/** Device.processes: from the latest sample; null when there is none (just connected, or the server restarted). */
export interface DeviceProcessSummary {
  /** Process groups of live sessions. */
  count: number;
  /** Their memory together. */
  rssBytes: number;
  /** Process groups that belong to no live session. */
  unattributed: number;
}

/** GET /api/devices/:id/monitor answers { monitor: DeviceMonitor | null }; null until the first sample. */
export interface DeviceMonitor {
  /** When the server got this sample. */
  at: string;
  /** The device is offline: this is the last sample it sent. */
  stale: boolean;
  dispatcher: { rssBytes: number; startedAt: string };
  machine: {
    cpuCount: number;
    /** One-minute load average. */
    load1: number;
    memTotalBytes: number;
    /** App, wired and compressed memory, as Activity Monitor's "Memory Used"; null when the device could not read it. */
    memUsedBytes: number | null;
    memPressure: MemPressure | null;
    diskTotalBytes: number;
    diskFreeBytes: number;
  };
  /** One for each live session (starting, running) with its process, largest memory first. */
  processes: DeviceProcess[];
  /** Agent process groups no live session holds, largest memory first. */
  unattributed: UnattributedProcess[];
}

/** What a session's process is doing, as idle release sees it (agentAtWork). */
export type DeviceProcessState = 'working' | 'idle';

/** What an idle session waits for: an answer, a plan review, another request, or just your next message. */
export type DeviceProcessWaitingFor = 'question' | 'plan' | 'other' | 'reply';

interface DeviceProcessSample {
  /** The process group id: the pid of the Agent process. With startedAt it names the group. */
  pid: number;
  startedAt: string;
  agent: AgentId;
  /**
   * Processes in the group and their descendants: the Agent, its MCP servers, the commands it is running.
   * A command it put in the background (`&`) is adopted by launchd once its shell exits and is not counted
   * (kb/known-issues.md KI-129).
   */
  members: number;
  /** Memory of every member together. */
  rssBytes: number;
  /** CPU of every member over the last sample interval, 100 being one core; null on a group's first sample. */
  cpuPercent: number | null;
  /**
   * The command line of the process that used the most CPU over that interval, at most 200 characters, values of
   * --token, --password, --key and the like masked. null when all were idle, on a group's first sample, and from
   * a dispatcher older than protocol v54.
   */
  command: string | null;
  /** When that process started; null whenever command is. */
  commandSince: string | null;
  state: DeviceProcessState;
  /** Since when the session has been idle (sessions.idleSince); null while working, and for a session idle release does not time. */
  idleSince: string | null;
  /** null while working or when the session belongs to a Coordinator. */
  waitingFor: DeviceProcessWaitingFor | null;
}

export interface IssueDeviceProcess extends DeviceProcessSample {
  session: {
    id: string;
    /** The session's name, as SessionView.name. */
    name: string;
    issueId: string;
    issueNumber: number;
    issueTitle: string;
    projectId: string;
    projectName: string;
  };
  coordinator?: never;
}

export interface CoordinatorDeviceProcess extends DeviceProcessSample {
  session?: never;
  coordinator: {
    id: string;
    title: string | null;
    /** The Router or a Worker identified by its name. */
    who: string;
    sessionId: string;
  };
  waitingFor: null;
}

export type DeviceProcess = IssueDeviceProcess | CoordinatorDeviceProcess;

/** session_not_alive: its session has ended or paused on the server; leftover: what an exited Agent or a probe left. */
export type UnattributedReason = 'session_not_alive' | 'leftover';

export interface UnattributedProcess {
  pid: number;
  startedAt: string;
  agent: AgentId;
  members: number;
  rssBytes: number;
  /** The leader's command line, or the oldest member's once the leader is gone; at most 200 characters. */
  command: string;
  reason: UnattributedReason;
}

export type MonitorRange = '24h' | '7d';

/** One bucket of GET /api/devices/:id/monitor/history: the counts at their highest, load and memory on average. */
export interface MonitorPoint {
  /** Start of the bucket. */
  at: string;
  working: number;
  idle: number;
  unattributed: number;
  agentRssBytes: number;
  load1: number;
  cpuCount: number;
}

/**
 * GET /api/devices/:id/monitor/history?range=24h|7d. 24h is 5-minute buckets, 7d 30-minute ones; a bucket
 * without samples is left out. gaps are the stretches of two minutes or more without a sample between
 * two that there are (the device offline, its dispatcher not running): a chart breaks its lines there.
 */
export interface MonitorHistory {
  range: MonitorRange;
  bucketMs: number;
  points: MonitorPoint[];
  gaps: { from: string; to: string }[];
}
