// The processes and the machine of each device, from its dispatcher's monitor.state every 30 seconds
// (protocol v18, kb/docs/server-api.md「设备的进程与资源」). The dispatcher reports what it observes; which
// process group is a live session's, at work or idle, and which belongs to no session is decided here.
import { OWNER, type Coordinators, type SessionProcess } from '@vibench/coordinator';
import { issuesOwner } from './issue-sessions/events.ts';
import type {
  DeviceMonitor,
  DeviceProcess,
  DeviceProcessSummary,
  MonitorHistory,
  MonitorPoint,
  MonitorRange,
  UnattributedProcess,
} from '@vibench/http';
import type { AgentId, CommandName, CommandPayload, MonitoredProcess, MonitorStateMessage } from '@vibench/protocol';
import type { SessionsApi } from '@vibench/sessions';
import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { deviceSamples, issues, projects, sessions } from '../db/schema.ts';
import { AppError, commandFailed } from '../errors.ts';
import type { CommandOutcome } from '../gateway/gateway.ts';
import { factsOf } from './issue-sessions/facts.ts';
import { agentAtWork } from './queries.ts';
import { isAlive } from './views.ts';
import { waitingForSessions } from './waiting.ts';

const MINUTE = 60_000;
/** How long samples are kept. */
const MONITOR_KEEP_MS = 7 * 24 * 60 * MINUTE;
/** Consecutive minute rows this far apart or more have a gap between them. */
const GAP_MS = 2 * MINUTE;
const PURGE_MS = 60 * MINUTE;
const RANGES: Record<MonitorRange, { spanMs: number; bucketMs: number }> = {
  '24h': { spanMs: 24 * 60 * MINUTE, bucketMs: 5 * MINUTE },
  '7d': { spanMs: MONITOR_KEEP_MS, bucketMs: 30 * MINUTE },
};

export interface MonitorGateway {
  isOnline(deviceId: string): boolean;
  sendCommand<Name extends CommandName>(
    deviceId: string,
    name: Name,
    payload: CommandPayload<Name>,
  ): Promise<CommandOutcome<Name>>;
}

interface Entry {
  state: MonitorStateMessage;
  receivedAt: string;
  /** Samples received since the server started, for tests to wait on. */
  received: number;
  stale: boolean;
}

interface Classified {
  listed: Array<{ group: MonitoredProcess; process: DeviceProcess }>;
  unattributed: Array<{ group: MonitoredProcess; process: UnattributedProcess }>;
}

interface AgentProcessOwners {
  sessions: Pick<SessionsApi, 'describe' | 'get'>;
  coordinators: Pick<Coordinators, 'ownerOfSession'>;
}

/** The latest sample of each device in memory; one row a minute in device_samples for the charts. */
export class MonitorDirectory {
  agentProcessOwners?: AgentProcessOwners;
  private readonly entries = new Map<string, Entry>();
  private timer?: ReturnType<typeof setInterval>;
  private readonly db: Db;
  private readonly gateway: MonitorGateway;
  private readonly now: () => Date;

  constructor(db: Db, gateway: MonitorGateway, now: () => Date) {
    this.db = db;
    this.gateway = gateway;
    this.now = now;
  }

  recordState(deviceId: string, state: MonitorStateMessage): void {
    const previous = this.entries.get(deviceId);
    const receivedAt = this.now();
    this.entries.set(deviceId, {
      state,
      receivedAt: receivedAt.toISOString(),
      received: (previous?.received ?? 0) + 1,
      stale: false,
    });
    const { listed, unattributed } = this.classify(deviceId, state.processes);
    const row = {
      working: listed.filter((row) => row.process.state === 'working').length,
      idle: listed.filter((row) => row.process.state === 'idle').length,
      unattributed: unattributed.length,
      agentRssBytes: sum(listed.map((row) => row.process.rssBytes)),
      load1: state.machine.load1,
      cpuCount: state.machine.cpuCount,
      memUsedBytes: state.machine.memUsedBytes,
      memTotalBytes: state.machine.memTotalBytes,
    };
    const at = new Date(Math.floor(receivedAt.getTime() / MINUTE) * MINUTE).toISOString();
    this.db
      .insert(deviceSamples)
      .values({ deviceId, at, ...row })
      .onConflictDoUpdate({ target: [deviceSamples.deviceId, deviceSamples.at], set: row })
      .run();
  }

  /** The last sample stays, marked stale: the page shows when it was taken. */
  disconnect(deviceId: string): void {
    const entry = this.entries.get(deviceId);
    if (entry) entry.stale = true;
  }

  remove(deviceId: string): void {
    this.entries.delete(deviceId);
    this.db.delete(deviceSamples).where(eq(deviceSamples.deviceId, deviceId)).run();
  }

  /** The sessions with a process of this Agent in the device's last sample. */
  runningSessions(deviceId: string, agent: AgentId): number {
    const processes = this.entries.get(deviceId)?.state.processes ?? [];
    return new Set(processes.flatMap((group) => (group.agent === agent && group.sessionId) || [])).size;
  }

  /** The group its dispatcher holds for this session, in its device's last sample; null: there is none in it. */
  processOf(sessionId: string): SessionProcess | null {
    for (const { state, receivedAt } of this.entries.values()) {
      const found = state.processes.find((group) => group.sessionId === sessionId && group.held);
      if (!found) continue;
      const { pid, leaderAlive, members, cpuPercent, rssBytes } = found;
      return { pid, leaderAlive, members, cpuPercent, rssBytes, at: receivedAt };
    }
    return null;
  }

  received(deviceId: string): number {
    return this.entries.get(deviceId)?.received ?? 0;
  }

  /** null until the device's first sample since the server started. */
  view(deviceId: string): DeviceMonitor | null {
    const entry = this.entries.get(deviceId);
    if (!entry) return null;
    const { state } = entry;
    const { listed, unattributed } = this.classify(deviceId, state.processes);
    const { cpuCount, load1, memTotalBytes, memUsedBytes, memPressure, diskTotalBytes, diskFreeBytes } = state.machine;
    return {
      at: entry.receivedAt,
      stale: entry.stale,
      dispatcher: { rssBytes: state.dispatcher.rssBytes, startedAt: state.dispatcher.startedAt },
      machine: { cpuCount, load1, memTotalBytes, memUsedBytes, memPressure, diskTotalBytes, diskFreeBytes },
      processes: listed.map((row) => row.process).sort(byMemory),
      unattributed: unattributed.map((row) => row.process).sort(byMemory),
    };
  }

  /** Device.processes. */
  summary(deviceId: string): DeviceProcessSummary | null {
    const view = this.view(deviceId);
    if (!view) return null;
    return {
      count: view.processes.length,
      rssBytes: sum(view.processes.map((row) => row.rssBytes)),
      unattributed: view.unattributed.length,
    };
  }

  history(deviceId: string, range: MonitorRange): MonitorHistory {
    const { spanMs, bucketMs } = RANGES[range];
    const since = new Date(this.now().getTime() - spanMs).toISOString();
    const rows = this.db
      .select()
      .from(deviceSamples)
      .where(and(eq(deviceSamples.deviceId, deviceId), gte(deviceSamples.at, since)))
      .orderBy(asc(deviceSamples.at))
      .all();
    const buckets = new Map<number, typeof rows>();
    for (const row of rows) {
      const start = Math.floor(Date.parse(row.at) / bucketMs) * bucketMs;
      const bucket = buckets.get(start);
      if (bucket) bucket.push(row);
      else buckets.set(start, [row]);
    }
    const points: MonitorPoint[] = [...buckets].map(([start, bucket]) => ({
      at: new Date(start).toISOString(),
      working: Math.max(...bucket.map((row) => row.working)),
      idle: Math.max(...bucket.map((row) => row.idle)),
      unattributed: Math.max(...bucket.map((row) => row.unattributed)),
      agentRssBytes: Math.round(sum(bucket.map((row) => row.agentRssBytes)) / bucket.length),
      load1: Math.round((sum(bucket.map((row) => row.load1)) / bucket.length) * 100) / 100,
      cpuCount: Math.max(...bucket.map((row) => row.cpuCount)),
    }));
    const gaps = rows.slice(1).flatMap((row, index) => {
      const before = Date.parse(rows[index]!.at);
      return Date.parse(row.at) - before >= GAP_MS
        ? [{ from: new Date(before + MINUTE).toISOString(), to: row.at }]
        : [];
    });
    return { range, bucketMs, points, gaps };
  }

  /** Deletes the rows older than 7 days; how many. */
  purge(): number {
    const before = new Date(this.now().getTime() - MONITOR_KEEP_MS).toISOString();
    return Number(this.db.delete(deviceSamples).where(lt(deviceSamples.at, before)).run().changes);
  }

  startPurgeTicks(onError: (error: unknown) => void): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.purge();
      } catch (error) {
        onError(error);
      }
    }, PURGE_MS);
    this.timer.unref();
  }

  close(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Ends a process group that belongs to no live session, as it is in the latest sample, by process.end (a held one of
   * a session its device has ended included: the device stops it without touching the session). Found gone counts as
   * ended. 409 process_not_unattributed when it is not (or no longer) unattributed, or its dispatcher
   * says it holds it after all.
   */
  async end(deviceId: string, pid: number, startedAt: string): Promise<void> {
    const entry = this.entries.get(deviceId);
    const found =
      entry &&
      this.classify(deviceId, entry.state.processes).unattributed.find(
        (row) => row.group.pid === pid && row.group.startedAt === startedAt,
      );
    if (!found) throw new AppError(409, 'process_not_unattributed', '这个进程已经不在未归属的进程里');
    if (entry.stale || !this.gateway.isOnline(deviceId))
      throw commandFailed({ code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
    // Always by the group's identity, never by stopping its session (review rl-p6-rev9 B5): a held group of a session
    // the device has ended is stopped there by its runner, the session's requests, inputs and recovery left alone.
    const outcome = await this.gateway.sendCommand(deviceId, 'process.end', { pid, startedAt });
    if (!outcome.ok) {
      if (outcome.error.code === 'process_held')
        throw new AppError(409, 'process_not_unattributed', 'Dispatcher 还在管着这个进程');
      if (outcome.error.code !== 'process_not_found') throw commandFailed(outcome.error);
    }
    this.forget(deviceId, (row) => row.pid === pid && row.startedAt === startedAt);
  }

  private classify(deviceId: string, groups: MonitoredProcess[]): Classified {
    return this.db.transaction((tx) => classify(tx, deviceId, groups, this.agentProcessOwners));
  }

  /** After a release: the session's process has gone, its row goes from the list at once. */
  forgetSession(sessionId: string): void {
    for (const deviceId of this.entries.keys()) this.forget(deviceId, (row) => row.sessionId === sessionId);
  }

  private forget(deviceId: string, gone: (row: MonitoredProcess) => boolean): void {
    const entry = this.entries.get(deviceId);
    if (entry) entry.state = { ...entry.state, processes: entry.state.processes.filter((row) => !gone(row)) };
  }
}

/**
 * A group is a session's row when the session is live on this device and the dispatcher holds the group,
 * its leader there or not: an Agent that just exited is held until its driver has ended what is left of
 * the group (seconds), and ending it from here would stop the session and hide how it ended. Any other is
 * unattributed: session_not_alive when its session is not live here (ended, paused, deleted, or on
 * another device) and the group is held or led still; leftover when it has no session (a probe), or what
 * is left of it is neither held nor led (an exited Agent's tools).
 */
function classify(tx: Tx, deviceId: string, groups: MonitoredProcess[], owners?: AgentProcessOwners): Classified {
  // The package's own sessions (a Coordinator's) by their owner; any other (an Issue's, a Reporter's, on either
  // engine) is a row of sessions, whose facts factsOf reads from wherever they are kept (issuesOwner).
  const packages = new Set(
    groups.flatMap(({ sessionId }) => {
      const owner = sessionId ? owners?.sessions.describe(sessionId)?.owner : undefined;
      return sessionId && owner !== undefined && !issuesOwner(owner) ? [sessionId] : [];
    }),
  );
  const ids = [...new Set(groups.flatMap(({ sessionId }) => sessionId && !packages.has(sessionId) ? [sessionId] : []))];
  const rows = ids.length
    ? tx
        .select({
          session: sessions,
          issueNumber: issues.number,
          issueTitle: issues.title,
          projectId: projects.id,
          projectName: projects.name,
        })
        .from(sessions)
        .innerJoin(issues, eq(issues.id, sessions.issueId))
        .innerJoin(projects, eq(projects.id, issues.projectId))
        .where(inArray(sessions.id, ids))
        .all()
    : [];
  const byId = new Map(rows.map((row) => [row.session.id, row]));
  const alive = rows
    .filter((row) => isAlive(factsOf(tx, row.session)) && row.session.deviceId === deviceId)
    .map((row) => row.session);
  const waiting = waitingForSessions(tx, alive);
  const result: Classified = { listed: [], unattributed: [] };
  for (const group of groups) {
    const { sessionId, pid, startedAt, agent, members, rssBytes, cpuPercent } = group;
    const sample = {
      pid,
      startedAt,
      agent,
      members,
      rssBytes,
      cpuPercent,
      // Left out by a dispatcher older than protocol v54.
      command: group.busyCommand ?? null,
      commandSince: group.busyStartedAt ?? null,
    };
    let liveCoordinator = false;
    if (sessionId !== undefined && packages.has(sessionId) && owners) {
      const description = owners.sessions.describe(sessionId);
      if (description?.alive && description.deviceId === deviceId) {
        // Live sessions of owners outside Coordinator remain managed by the sessions package.
        if (description.owner !== OWNER) continue;
        const owner = owners.coordinators.ownerOfSession(sessionId);
        const state = owner && owners.sessions.get(sessionId, tx);
        liveCoordinator = Boolean(owner && state);
        if (owner && state && group.held) {
          result.listed.push({
            group,
            process: {
              ...sample,
              coordinator: { id: owner.coordinatorId, title: owner.title, who: owner.who, sessionId },
              state: state.working ? 'working' : 'idle',
              idleSince: state.working ? null : state.quietSince,
              waitingFor: null,
            },
          });
          continue;
        }
      }
    }
    const found = sessionId === undefined ? undefined : byId.get(sessionId);
    const live = found && isAlive(factsOf(tx, found.session)) && found.session.deviceId === deviceId;
    if (live && group.held) {
      const { session } = found;
      const working = agentAtWork(tx, session);
      result.listed.push({
        group,
        process: {
          ...sample,
          session: {
            id: session.id,
            name: session.name,
            issueId: session.issueId,
            issueNumber: found.issueNumber,
            issueTitle: found.issueTitle,
            projectId: found.projectId,
            projectName: found.projectName,
          },
          state: working ? 'working' : 'idle',
          idleSince: working ? null : factsOf(tx, session).idleSince,
          waitingFor: working ? null : (waiting.get(session.id) ?? 'reply'),
        },
      });
      continue;
    }
    const reason = sessionId !== undefined && !live && !liveCoordinator && (group.held || group.leaderAlive)
      ? 'session_not_alive'
      : 'leftover';
    result.unattributed.push({
      group,
      process: {
        pid: group.pid,
        startedAt: group.startedAt,
        agent: group.agent,
        members: group.members,
        rssBytes: group.rssBytes,
        command: group.command,
        reason,
      },
    });
  }
  return result;
}

function byMemory(a: { rssBytes: number; pid: number }, b: { rssBytes: number; pid: number }): number {
  return b.rssBytes - a.rssBytes || a.pid - b.pid;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
