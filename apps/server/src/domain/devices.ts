import { join } from 'node:path';
import { presentQuota } from './agent-quota.ts';
import type { Hello, AgentId, AgentInspection, HerdrStatus } from '@vibench/protocol';
import type { DeviceReadiness, DeviceAgent, DeviceProcessSummary } from '@vibench/http';
import { and, eq, isNull } from 'drizzle-orm';
import { liveProjects } from './live-projects.ts';
import type { WebEventBus } from '../bus.ts';
import type { Db } from '../db/client.ts';
import { devices, sessions, projects, deviceAgents } from '../db/schema.ts';
import { AppError, notFound } from '../errors.ts';
import { type DeviceRow, type DeviceView, toDeviceView } from './views.ts';

/**
 * The device's Vibench home, where its command line, ssh directory and the rest live: what its dispatcher
 * reported in hello, or HOME/.vibench for an old dispatcher that reports none (it keeps everything there);
 * null when it reported no HOME either.
 */
export function vibenchHomeOf(row: Pick<DeviceRow, 'vibenchHome' | 'home'>): string | null {
  return row.vibenchHome ?? (row.home ? join(row.home, '.vibench') : null);
}

export interface OnlineCheck {
  disconnect?(deviceId: string, code: number): void;
  isOnline(deviceId: string): boolean;
}

export class DeviceService {
  removed?: (deviceId: string) => void;
  accessRemove?: (id: string, finish: () => void) => Promise<void>;
  accessTargetChanged?: (id: string) => Promise<void>;
  readiness?: (deviceId: string) => DeviceReadiness;
  /** From the latest sample (domain/monitor.ts). */
  processes?: (deviceId: string) => DeviceProcessSummary | null;
  /** How many sessions of @vibench/sessions are not ended on the device (AgentSessions). */
  agentSessionsRunning?: (deviceId: string) => number;
  private readonly db: Db;
  private readonly gateway: OnlineCheck;
  private readonly bus: WebEventBus;
  private readonly now: () => Date;

  constructor(db: Db, gateway: OnlineCheck, bus: WebEventBus, now: () => Date) {
    this.db = db;
    this.gateway = gateway;
    this.bus = bus;
    this.now = now;
  }

  list(): DeviceView[] {
    const rows = this.db.select().from(devices).where(isNull(devices.removedAt)).orderBy(devices.createdAt).all();
    return rows.map((row) => this.view(row));
  }

  /** The device a new project belongs to. With one device there is nothing to choose. */
  pick(deviceId: string | undefined): DeviceRow {
    if (deviceId !== undefined) {
      const row = this.require(deviceId);
      if (row.removedAt) throw notFound('设备');
      return row;
    }
    const rows = this.db.select().from(devices).where(isNull(devices.removedAt)).all();
    const [only] = rows;
    if (!only) throw new AppError(409, 'no_device', '还没有 Dispatcher 连接过 Server');
    if (rows.length > 1) throw new AppError(400, 'device_required', '有多台设备，需要指定 deviceId');
    return only;
  }

  allowDevice(deviceId: string, shared: boolean): boolean {
    const row = this.db.select().from(devices).where(eq(devices.id, deviceId)).get();
    return !row?.removedAt && !(shared && row?.tokenHash);
  }

  async patch(
    deviceId: string,
    { sshTarget, updateProxyAllowed }: Partial<Pick<DeviceView, 'sshTarget' | 'updateProxyAllowed'>>,
  ): Promise<DeviceView> {
    const row = this.pick(deviceId);
    if (sshTarget != null && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*(?::[0-9]{1,5})?$/.test(sshTarget))
      throw new AppError(400, 'invalid_ssh_target', 'SSH 地址应为 user@host[:port]');
    const port = sshTarget?.split(':')[1];
    if (port && (Number(port) < 1 || Number(port) > 65535))
      throw new AppError(400, 'invalid_ssh_target', 'SSH 端口应为 1–65535');
    const permissionChanged = updateProxyAllowed !== undefined && updateProxyAllowed !== !!row.updateProxyAllowedAt;
    if (sshTarget === undefined && !permissionChanged) return this.view(row);
    this.db
      .update(devices)
      .set({
        sshTarget,
        ...(permissionChanged && {
          updateProxyAllowedAt: updateProxyAllowed ? this.now().toISOString() : null,
          ...(!updateProxyAllowed && row.upgradeFailed === 'proxy' && { upgradeFailed: 'direct' as const }),
        }),
      })
      .where(eq(devices.id, deviceId))
      .run();
    if (sshTarget !== undefined) await this.accessTargetChanged?.(deviceId);
    this.publish(deviceId);
    return this.view(this.require(deviceId));
  }

  remove(deviceId: string): void | Promise<void> {
    this.pick(deviceId);
    if (
      this.db
        .select()
        .from(projects)
        .where(and(liveProjects, eq(projects.deviceId, deviceId)))
        .get()
    )
      throw new AppError(409, 'device_is_master', '此设备仍是项目的主设备，不能移除');
    const finish = () => {
      this.db
        .update(devices)
        .set({ tokenHash: null, updateProxyAllowedAt: null, removedAt: this.now().toISOString() })
        .where(eq(devices.id, deviceId))
        .run();
      this.removed?.(deviceId);
      this.gateway.disconnect?.(deviceId, 4401);
      this.publish(deviceId);
    };
    return this.accessRemove ? this.accessRemove(deviceId, finish) : finish();
  }

  recordVersionMismatch(
    deviceId: string,
    version: string,
    report: Pick<Hello['dispatcher'], 'downloadFailed' | 'claudeProxy'>,
  ): boolean {
    const row = this.db.select().from(devices).where(eq(devices.id, deviceId)).get();
    if (!row || row.removedAt) return false;
    const allowed = !!row.updateProxyAllowedAt;
    const claudeProxy = report.claudeProxy ?? row.claudeProxy;
    // The same marker is sent on every restart, even after permission was withdrawn.
    let upgradeFailed = row.upgradeFailed;
    if (report.downloadFailed && upgradeFailed !== 'proxy') upgradeFailed = allowed ? report.downloadFailed : 'direct';
    if (!row.upgradeSince || upgradeFailed !== row.upgradeFailed || claudeProxy !== row.claudeProxy) {
      this.db
        .update(devices)
        .set({
          upgradeFrom: row.upgradeFrom ?? version,
          upgradeSince: row.upgradeSince ?? this.now().toISOString(),
          upgradeFailed,
          claudeProxy,
        })
        .where(eq(devices.id, deviceId))
        .run();
      this.publish(deviceId);
    }
    return allowed;
  }

  recordHello(hello: Hello): void {
    const timestamp = this.now().toISOString();
    const { id, name, version, os, arch } = hello.dispatcher;
    const fields = {
      upgradeFrom: null,
      upgradeSince: null,
      upgradeFailed: null,
      home: hello.dispatcher.home ?? null,
      vibenchHome: hello.dispatcher.vibenchHome ?? null,
      boot: hello.dispatcher.boot ?? null,
      hostname: hello.dispatcher.hostname ?? null,
      sshPublicKey: hello.dispatcher.sshPublicKey ?? null,
      claudeProxy: hello.dispatcher.claudeProxy ?? null,
      autoUpdate: hello.dispatcher.autoUpdate ?? false,
      name,
      claudeGuard: hello.claudeGuard,
      version,
      os,
      arch,
      claudePath: hello.claude?.path ?? null,
      claudeVersion: hello.claude?.version ?? null,
      lastConnectedAt: timestamp,
    };
    this.db
      .insert(devices)
      .values({ id, ...fields, createdAt: timestamp })
      .onConflictDoUpdate({ target: devices.id, set: fields })
      .run();
    this.recordGuard(id, hello.claudeGuard);
  }

  /**
   * Returns whether this is a new snapshot. The dispatcher sends its snapshot again after every
   * welcome, to cover changes made while it could not send them; the same snapshot as the last one
   * says nothing has happened (its changedAt moves with every change).
   */
  recordGuard(deviceId: string, guard: Hello['claudeGuard']): boolean {
    const changed = this.db.transaction((tx) => {
      const known = tx
        .select({ guard: devices.claudeGuard })
        .from(devices)
        .where(eq(devices.id, deviceId))
        .get()?.guard;
      tx.update(devices).set({ claudeGuard: guard }).where(eq(devices.id, deviceId)).run();
      // The server does not start claude on its own while guarded. A paused session it would not start anyway.
      if (guard.state !== 'clear')
        tx.update(sessions)
          .set({ autoResume: null })
          .where(and(eq(sessions.deviceId, deviceId), eq(sessions.agent, 'claude'), eq(sessions.autoResume, 'continue')))
          .run();
      return known?.state !== guard.state || known.reason !== guard.reason || known.changedAt !== guard.changedAt;
    });
    this.publish(deviceId);
    return changed;
  }

  /** Persist connectivity only when it changes, not for every pane snapshot. */
  recordHerdr(deviceId: string, status: HerdrStatus | null): void {
    const row = this.require(deviceId);
    const facts = status ? {
      state: status.state, reason: status.reason, detail: status.detail,
      serverVersion: status.serverVersion, binaryVersion: status.binaryVersion, protocol: status.protocol,
    } : null;
    const { reportedAt: _at, ...previous } = row.herdr ?? {};
    if (JSON.stringify(facts) === JSON.stringify(row.herdr ? previous : null)) return;
    this.db.update(devices).set({ herdr: facts ? { ...facts, reportedAt: this.now().toISOString() } : null })
      .where(eq(devices.id, deviceId)).run();
    this.publish(deviceId);
  }

  recordDisconnect(deviceId: string): void {
    const timestamp = this.now().toISOString();
    this.db.update(devices).set({ lastDisconnectedAt: timestamp }).where(eq(devices.id, deviceId)).run();
    this.publish(deviceId);
  }

  private require(deviceId: string): DeviceRow {
    const row = this.db.select().from(devices).where(eq(devices.id, deviceId)).get();
    if (!row) throw notFound('设备');
    return row;
  }

  publish(deviceId: string, userId?: string): void {
    this.bus.publish([{ type: 'device.updated', device: this.view(this.require(deviceId)) }], userId);
  }

  private upgrade(row: DeviceRow): DeviceView['upgrade'] {
    const { upgradeSince: since, upgradeFailed: downloadFailed, updateProxyAllowedAt, claudeProxy } = row;
    if (!since) return null;
    const borrowing = downloadFailed === 'direct' && updateProxyAllowedAt && claudeProxy && claudeProxy !== 'none';
    const start = borrowing && updateProxyAllowedAt > since ? updateProxyAllowedAt : since;
    const pending =
      row.autoUpdate && (!downloadFailed || borrowing) && this.now().getTime() - Date.parse(start) < 600_000;
    return { state: pending ? 'upgrading' : 'incomplete', from: row.upgradeFrom ?? row.version, since, downloadFailed };
  }

  private view(row: DeviceRow): DeviceView {
    return {
      ...toDeviceView(row, this.gateway.isOnline(row.id)),
      upgrade: this.upgrade(row),
      readiness: row.removedAt
        ? { state: 'blocked', reasons: [{ id: 'removed', message: '设备已移除' }] }
        : (this.readiness?.(row.id) ?? { state: 'pending', reasons: [] }),
      masterOf: this.db
        .select({ id: projects.id })
        .from(projects)
        .where(and(liveProjects, eq(projects.deviceId, row.id)))
        .all()
        .map((p) => p.id),
      runningSessions: this.agentSessionsRunning?.(row.id) ?? 0,
      processes: row.removedAt ? null : (this.processes?.(row.id) ?? null),
      agents: this.agentsOf(row),
    };
  }

  get(deviceId: string): DeviceView {
    return this.view(this.pick(deviceId));
  }

  recordAgent(deviceId: string, inspection: AgentInspection, checkedAt: string): void {
    const fields = {
      installed: inspection.installed,
      version: inspection.version ?? null,
      authenticated: inspection.authenticated,
      account: inspection.account ?? null,
      checkedAt,
    };
    this.db
      .insert(deviceAgents)
      .values({ deviceId, agent: inspection.agent, ...fields })
      .onConflictDoUpdate({ target: [deviceAgents.deviceId, deviceAgents.agent], set: fields })
      .run();
    this.publish(deviceId);
  }

  storedAgent(deviceId: string, agent: AgentId): { checkedAt: string; inspection: AgentInspection } | undefined {
    const row = this.db
      .select()
      .from(deviceAgents)
      .where(and(eq(deviceAgents.deviceId, deviceId), eq(deviceAgents.agent, agent)))
      .get();
    if (!row) return undefined;
    return {
      checkedAt: row.checkedAt,
      inspection: {
        agent,
        installed: row.installed,
        version: row.version ?? undefined,
        authenticated: row.authenticated,
        account: row.account,
        models: [],
      } satisfies AgentInspection,
    };
  }

  agents(deviceId: string): DeviceAgent[] {
    return this.agentsOf(this.pick(deviceId));
  }

  /** Also for a removed device, whose last view is still pushed. */
  private agentsOf(device: DeviceRow): DeviceAgent[] {
    const deviceId = device.id;
    return (['claude', 'codex', 'agy', 'pi'] as const).map((agent) => {
      const stored = this.storedAgent(deviceId, agent);
      return {
        agent,
        installed: stored?.inspection.installed ?? false,
        version: stored?.inspection.version ?? null,
        authenticated: stored?.inspection.authenticated ?? false,
        account: stored?.inspection.account ?? null,
        quota: presentQuota(this.db, deviceId, agent, stored?.inspection.account?.label ?? '', this.gateway.isOnline(deviceId), this.now()),
        checkedAt: stored?.checkedAt ?? null,
        stale:
          !this.gateway.isOnline(deviceId) ||
          !stored ||
          Date.parse(stored.checkedAt) < Date.parse(device.lastConnectedAt ?? '') ||
          (agent === 'claude' && device.claudeGuard?.state !== 'clear'),
      };
    });
  }
}
