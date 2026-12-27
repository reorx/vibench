import { and, eq, isNull, ne } from 'drizzle-orm';
import { liveProjects } from './live-projects.ts';
import type { AgentId, DeviceCheckItem } from '@vibench/protocol';
import type { DeviceCheck, DeviceDetail, DeviceReadiness } from '@vibench/http';
import type { Db } from '../db/client.ts';
import { devices, deviceAccess, projects } from '../db/schema.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import { AppError, commandFailed } from '../errors.ts';
import type { DeviceService } from './devices.ts';
import type { AgentDirectory } from './agent-directory.ts';

const fixes: Record<string, { title: string; fix: string }> = {
  git: { title: 'Git', fix: 'xcode-select --install' },
  git_identity: {
    title: 'Git 提交身份',
    fix: 'git config --global user.name "Your Name"\ngit config --global user.email "you@example.com"',
  },
  rsync: { title: 'rsync', fix: 'brew install rsync' },
  mise: { title: 'mise', fix: 'brew install mise' },
  uv: { title: 'uv', fix: 'curl -LsSf https://astral.sh/uv/install.sh | sh' },
  claude_proxy: { title: 'Claude 代理', fix: '检查 Dispatcher 的 claude_proxy 配置及代理服务，然后重启 Dispatcher' },
  remote_login: { title: '远程登录', fix: '系统设置 → 通用 → 共享 → 远程登录；需要时开启允许远程用户完全磁盘访问' },
  claude_installed: { title: 'Claude Code 已安装', fix: 'curl -fsSL https://claude.ai/install.sh | bash' },
  claude_authenticated: { title: 'Claude Code 已登录', fix: 'claude auth login' },
  agy_installed: { title: 'Antigravity 已安装', fix: '安装 Antigravity CLI 后在终端运行 agy login' },
  agy_authenticated: { title: 'Antigravity 已登录', fix: 'agy login' },
  codex_installed: { title: 'Codex 已安装', fix: 'brew install --cask codex' },
  codex_authenticated: { title: 'Codex 已登录', fix: 'codex login' },
  claude_guard: { title: 'Claude 保护状态', fix: '先排查保护暂停的原因；保护解除后手动恢复任务' },
};

/** The repairs that are another command, or another place, on Linux. */
const linuxFixes: Record<string, string> = {
  git: 'sudo apt install git',
  rsync: 'sudo apt install rsync',
  mise: 'curl https://mise.run | sh',
  remote_login: '让管理员启动 SSH 服务：sudo systemctl enable --now ssh（有的发行版叫 sshd）',
  codex_installed: 'npm install -g @openai/codex',
};

/** What the checklist says about a master this device may not reach; it is not probed. */
const noAccess: Record<string, { detail: string; fix: string }> = {
  unauthorized: {
    detail: '尚未获得该主设备的访问授权',
    fix: '在本设备的设备页点「授权访问」（需要先在主设备的设备页填好 SSH 地址）',
  },
  revoking: {
    detail: '对该主设备的授权正在撤销',
    fix: '撤销会在主设备上线后自动完成；也可以在本设备的设备页点「再次撤销」',
  },
};

/** A device is ready with one of these. Pi is an extra: without it nothing is wrong, and nothing waits for it. */
const READY_WITH = ['claude', 'codex', 'agy'] as const satisfies AgentId[];
const counts = ({ agent }: { agent: AgentId }) => (READY_WITH as readonly AgentId[]).includes(agent);

export class DeviceChecks {
  accessDetail?: (id: string) => DeviceDetail['access'];
  permissionsDetail?: (id: string) => DeviceDetail['permissions'];
  private pending = new Map<string, Promise<void>>();
  private db: Db;
  private gateway: DispatcherGateway;
  private devices: DeviceService;
  private directory: AgentDirectory;
  private now: () => Date;
  constructor(db: Db, gateway: DispatcherGateway, devices: DeviceService, directory: AgentDirectory, now: () => Date) {
    this.db = db;
    this.gateway = gateway;
    this.devices = devices;
    this.directory = directory;
    this.now = now;
  }

  invalidate(deviceId: string): void {
    this.pending.delete(deviceId);
  }

  run(deviceId: string): Promise<void> {
    this.devices.pick(deviceId);
    if (!this.gateway.isOnline(deviceId)) throw new AppError(503, 'dispatcher_offline', '设备离线，不能重新检查');
    const current = this.pending.get(deviceId);
    if (current) return current;
    const task = this.gateway
      .sendCommand(deviceId, 'device.check', { masters: this.masters(deviceId) }, 60000)
      .then(async (result) => {
        if (this.pending.get(deviceId) !== task)
          throw new AppError(409, 'device_check_changed', '设备已重新连接，请重新检查');
        if (!result.ok) throw commandFailed(result.error);
        this.db
          .update(devices)
          .set({ checkReport: { checkedAt: this.now().toISOString(), items: result.payload.items } })
          .where(eq(devices.id, deviceId))
          .run();
        this.devices.publish(deviceId);
        this.directory.askAside(deviceId, 'pi', 'live');
        await this.directory.list(deviceId, 'live', undefined, READY_WITH);
      })
      .finally(() => {
        if (this.pending.get(deviceId) === task) this.pending.delete(deviceId);
      });
    this.pending.set(deviceId, task);
    return task;
  }

  /** Other devices that own projects; the sub device may only probe the ones that authorized it. */
  private masterIds(deviceId: string): string[] {
    return [...new Set(this.db.select().from(projects).where(liveProjects).all().map((p) => p.deviceId))].filter((id) => id !== deviceId);
  }

  /** The sub device's access to each master; a master without a row is unauthorized. */
  private accessStates(deviceId: string): Map<string, string> {
    return new Map(
      this.db
        .select()
        .from(deviceAccess)
        .where(eq(deviceAccess.subDeviceId, deviceId))
        .all()
        .map((r) => [r.masterDeviceId, r.state]),
    );
  }

  private masters(deviceId: string) {
    const access = this.accessStates(deviceId);
    return this.masterIds(deviceId)
      .filter((id) => access.get(id) === 'authorized')
      .map((id) => ({
        deviceId: id,
        repos: this.db
          .select()
          .from(projects)
          .where(and(liveProjects, eq(projects.deviceId, id)))
          .all()
          .map((p) => p.path),
      }));
  }

  detail(deviceId: string): DeviceDetail {
    return {
      ...this.devices.get(deviceId),
      access: this.accessDetail?.(deviceId) ?? { masters: [], subDevices: [] },
      checks: this.present(deviceId),
      permissions: this.permissionsDetail?.(deviceId) ?? null,
    };
  }

  present(deviceId: string): DeviceCheck[] {
    const row = this.devices.pick(deviceId);
    const report = row.checkReport;
    const stale =
      !this.gateway.isOnline(deviceId) ||
      !report ||
      Date.parse(report.checkedAt) < Date.parse(row.lastConnectedAt ?? '');
    const raw = new Map((report?.items ?? []).map((item) => [item.id, item]));
    const item = (found: DeviceCheckItem, checkedAt: string | null, old: boolean) => this.item(found, checkedAt, old, row.os);
    const items: DeviceCheck[] = Object.keys(fixes)
      .slice(0, 7)
      .map((id) =>
        item(raw.get(id) ?? { id, status: 'missing', detail: '尚未检查' }, report?.checkedAt ?? null, stale),
      );
    const access = this.accessStates(deviceId);
    for (const id of this.masterIds(deviceId)) {
      const state = access.get(id) ?? 'unauthorized';
      if (state === 'authorized') continue;
      // Results from before the authorization went away say nothing about the network; show the real reason.
      const { detail, fix } = noAccess[state]!;
      items.push({
        ...item({ id: `master:${id}:ssh`, status: 'missing', detail }, report?.checkedAt ?? null, stale),
        fix,
      });
    }
    for (const found of raw.values())
      if (found.id.startsWith('master:') && access.get(found.id.split(':')[1]!) === 'authorized')
        items.push(item(found, report!.checkedAt, stale));
    const isMaster = Boolean(this.db.select().from(projects).where(and(liveProjects, eq(projects.deviceId, deviceId))).get());
    const hasOther = Boolean(
      this.db
        .select()
        .from(devices)
        .where(and(ne(devices.id, deviceId), isNull(devices.removedAt)))
        .get(),
    );
    if (!isMaster || !hasOther)
      Object.assign(items.find((i) => i.id === 'remote_login')!, {
        status: 'na',
        detail: '仅在本机是主设备且存在其他设备时需要',
      });
    for (const agent of this.devices.agents(deviceId).filter(counts)) {
      items.push(
        item(
          { id: `${agent.agent}_installed`, status: agent.installed ? 'pass' : 'missing' },
          agent.checkedAt,
          agent.stale,
        ),
      );
      items.push(
        item(
          {
            id: `${agent.agent}_authenticated`,
            status: !agent.installed ? 'na' : agent.authenticated ? 'pass' : 'fail',
          },
          agent.checkedAt,
          agent.stale,
        ),
      );
    }
    items.push(
      item(
        {
          id: 'claude_guard',
          status: row.claudeGuard?.state === 'clear' ? 'pass' : 'fail',
          detail: row.claudeGuard
            ? `${row.claudeGuard.reason || (row.claudeGuard.state === 'clear' ? '保护已解除' : '保护已暂停')}\n状态变化于 ${row.claudeGuard.changedAt}`
            : '保护状态未知',
        },
        report?.checkedAt ?? null,
        stale,
      ),
    );
    return items;
  }

  private item(item: DeviceCheckItem, checkedAt: string | null, stale: boolean, os: string): DeviceCheck {
    const entry = fixes[item.id];
    const fix = (os === 'linux' ? linuxFixes[item.id] : undefined) ?? entry?.fix;
    return {
      ...item,
      title: entry?.title ?? (item.id.endsWith(':ssh') ? '主设备 SSH 连通' : '主设备仓库读取'),
      checkedAt,
      stale,
      ...(item.status !== 'pass' && item.status !== 'na'
        ? { fix: fix ?? '确认主设备在线、SSH 地址及访问授权，然后重新检查' }
        : {}),
    };
  }

  readiness(deviceId: string, agent?: AgentId): DeviceReadiness {
    const row = this.devices.pick(deviceId);
    const master = Boolean(this.db.select().from(projects).where(and(liveProjects, eq(projects.deviceId, deviceId))).get());
    const reasons: DeviceReadiness['reasons'] = [];
    const add = (id: string, message: string) => reasons.push({ id, message });
    if (!this.gateway.isOnline(deviceId)) add('offline', '设备离线');
    const items = new Map((row.checkReport?.items ?? []).map((i) => [i.id, i.status]));
    const all = this.devices.agents(deviceId);
    const agents = all.filter(counts);
    const agentReasons = (id: AgentId) => {
      const name = id === 'agy' ? 'Antigravity' : id;
      const found = all.find((a) => a.agent === id)!;
      const problems: DeviceReadiness['reasons'] = [];
      if (!found.checkedAt) problems.push({ id: `${id}_unknown`, message: `${name} 尚未检查` });
      else if (found.checkedAt && !found.installed) problems.push({ id: `${id}_installed`, message: `${name} 未安装` });
      else if (!found.authenticated) problems.push({ id: `${id}_authenticated`, message: `${name} 未登录` });
      if (id === 'claude') {
        if (row.claudeGuard?.state !== 'clear') problems.push({ id: 'claude_guard', message: 'Claude 保护未解除' });
        // A legacy single-device setup without a report keeps working; after a report, failures block Claude only.
        if (row.claudeProxy !== 'none' && row.checkReport && items.get('claude_proxy') !== 'pass')
          problems.push({ id: 'claude_proxy', message: 'Claude 代理不可连通' });
      }
      return problems;
    };
    if (agent) reasons.push(...agentReasons(agent));
    else if (agents.every((a) => agentReasons(a.agent).length > 0)) add('agent', '没有可用的 Agent');
    if (!master) {
      for (const id of ['git', 'git_identity', 'rsync'])
        if (items.get(id) !== 'pass') add(id, `${fixes[id]!.title} 未通过`);
      if (items.get('mise') !== 'pass' && items.get('uv') !== 'pass') add('runtime', 'mise 或 uv 至少需要一个');
    }
    const pending = !row.checkReport && agents.every((a) => !a.checkedAt);
    return { state: pending ? 'pending' : reasons.length ? 'blocked' : 'ready', reasons };
  }
}
