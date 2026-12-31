import type { ApiClient } from '@/lib/api/client.ts';
import type {
  Device,
  DeviceCheck,
  DeviceDetail,
  DevicePermissionId,
  DevicePermissionOutcome,
  DevicePermissionRequestId,
  PairingCode,
  RequestDevicePermissionInput,
  RequestDevicePermissionResponse,
} from '@/lib/api/types.ts';
import { SUGGESTED } from '@/lib/permissions.ts';
import { apiError, notFound, type Stage, unknownAgent } from './stage.ts';
import { requirePasskeyVerification } from './account.ts';
import { setStep } from './setup-guide.ts';
import type { DeviceParts } from './world.ts';

// A device's details, checking it again, its SSH address, removing it, access between two devices,
// and the pairing code for adding a new one, as kb/docs/server-api.md describes them. What a check
// finds on the machine is the story's (`world.recheck`); access is granted at once and connects,
// unless the story answers the call otherwise. A new device connecting is the story's too: it adds
// the device with `server.setDevice`. Granting or taking back access rewrites the sub-device's checks
// against that master the way the server's next check shows them: probed and passing once granted,
// otherwise not probed and explained (`noAccessCheck`).

const PAIRING_MS = 15 * 60_000;
const DEFAULT_PUBLIC_URL = 'https://vibench.example.com';

export function deviceCalls(
  stage: Stage,
): Pick<
  ApiClient,
  | 'getDevice'
  | 'checkDevice'
  | 'checkDevicePermissions'
  | 'requestDevicePermission'
  | 'setSshTarget'
  | 'setUpdateProxyAllowed'
  | 'removeDevice'
  | 'authorizeAccess'
  | 'revokeAccess'
  | 'createPairing'
  | 'getPairing'
  | 'getDeviceMonitor'
  | 'getDeviceMonitorHistory'
  | 'releaseSession'
  | 'endProcess'
> {
  return {
    getDevice: (deviceId) => stage.answer('getDevice', () => detail(stage, deviceId)),
    checkDevice: (deviceId) => {
      stage.deviceWrites.push({ call: 'checkDevice', deviceId });
      return stage.answer('checkDevice', () => check(stage, deviceId));
    },
    checkDevicePermissions: (deviceId) => {
      stage.deviceWrites.push({ call: 'checkDevicePermissions', deviceId });
      return stage.answer('checkDevicePermissions', () => checkPermissions(stage, deviceId));
    },
    requestDevicePermission: (deviceId, permission, input) => {
      stage.deviceWrites.push({
        call: 'requestDevicePermission',
        deviceId,
        permission,
        ...(input?.mode ? { mode: input.mode } : {}),
      });
      return stage.answer('requestDevicePermission', () => requestPermission(stage, deviceId, permission, input));
    },
    setSshTarget: (deviceId, sshTarget) => {
      stage.deviceWrites.push({ call: 'setSshTarget', deviceId, sshTarget });
      return stage.answer('setSshTarget', () => setSshTarget(stage, deviceId, sshTarget));
    },
    setUpdateProxyAllowed: (deviceId, updateProxyAllowed) => {
      stage.deviceWrites.push({ call: 'setUpdateProxyAllowed', deviceId, updateProxyAllowed });
      return stage.answer('setUpdateProxyAllowed', () => {
        const device = stage.device(deviceId);
        if (device.updateProxyAllowed !== updateProxyAllowed) {
          const { upgrade } = device;
          const borrowing =
            updateProxyAllowed && device.autoUpdate && device.claudeProxy && device.claudeProxy !== 'none';
          stage.setDevice(device, {
            updateProxyAllowed,
            upgrade: upgrade?.downloadFailed
              ? { ...upgrade, downloadFailed: 'direct', state: borrowing ? 'upgrading' : 'incomplete' }
              : upgrade,
          });
        }
        return stage.deviceView(device);
      });
    },
    removeDevice: (deviceId) => {
      stage.deviceWrites.push({ call: 'removeDevice', deviceId });
      return stage.answer('removeDevice', () => remove(stage, deviceId));
    },
    authorizeAccess: (subId, masterId) => {
      stage.deviceWrites.push({ call: 'authorizeAccess', subId, masterId });
      return stage.answer('authorizeAccess', () => {
        requirePasskeyVerification(stage);
        return authorize(stage, subId, masterId);
      });
    },
    revokeAccess: (subId, masterId) => {
      stage.deviceWrites.push({ call: 'revokeAccess', subId, masterId });
      return stage.answer('revokeAccess', () => revoke(stage, subId, masterId));
    },
    createPairing: (name) => {
      stage.deviceWrites.push(name === undefined ? { call: 'createPairing' } : { call: 'createPairing', name });
      return stage.answer('createPairing', () => {
        requirePasskeyVerification(stage);
        return pairing(stage, name);
      });
    },
    getPairing: (pairingId) =>
      stage.answer('getPairing', () => {
        const status = stage.world.pairings?.find((held) => held.id === pairingId);
        if (!status) throw notFound();
        return status;
      }),
    getDeviceMonitor: (deviceId) =>
      stage.answer('getDeviceMonitor', () => {
        stage.device(deviceId);
        return structuredClone(stage.world.monitors?.[deviceId]?.monitor ?? null);
      }),
    getDeviceMonitorHistory: (deviceId, range) =>
      stage.answer('getDeviceMonitorHistory', () => {
        stage.device(deviceId);
        const empty = { range, bucketMs: range === '24h' ? 300_000 : 1_800_000, points: [], gaps: [] };
        return structuredClone(stage.world.monitors?.[deviceId]?.history?.[range] ?? empty);
      }),
    releaseSession: (sessionId) => {
      stage.deviceWrites.push({ call: 'releaseSession', sessionId });
      return stage.answer('releaseSession', () => releaseSession(stage, sessionId));
    },
    endProcess: (deviceId, pid, startedAt) => {
      stage.deviceWrites.push({ call: 'endProcess', deviceId, pid, startedAt });
      return stage.answer('endProcess', () => endProcess(stage, deviceId, pid, startedAt));
    },
  };
}

/** The session's row goes from its device's list, as after the server's release; one at work is refused. */
function releaseSession(stage: Stage, sessionId: string): void {
  for (const scene of Object.values(stage.world.monitors ?? {})) {
    const monitor = scene.monitor;
    const row = monitor?.processes.find((held) => held.session?.id === sessionId);
    if (!monitor || !row) continue;
    if (row.state === 'working')
      throw apiError({ status: 409, code: 'session_not_idle', message: '会话现在不能释放：Agent 正在工作' });
    monitor.processes = monitor.processes.filter((held) => held !== row);
    return;
  }
  throw apiError({ status: 409, code: 'session_not_idle', message: '会话现在不能释放：会话的进程不在运行' });
}

/** Only a group in the device's unattributed list ends; it goes from the list at once. */
function endProcess(stage: Stage, deviceId: string, pid: number, startedAt: string): void {
  stage.device(deviceId);
  const monitor = stage.world.monitors?.[deviceId]?.monitor;
  const row = monitor?.unattributed.find((held) => held.pid === pid && held.startedAt === startedAt);
  if (!monitor || !row)
    throw apiError({ status: 409, code: 'process_not_unattributed', message: '这个进程已经不在未归属的进程里' });
  if (monitor.stale) throw apiError({ status: 503, code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
  monitor.unattributed = monitor.unattributed.filter((held) => held !== row);
}

/** What the server's checklist says about a master the device may not reach (apps/server/src/domain/device-checks.ts). */
const NO_ACCESS = {
  unauthorized: {
    detail: '尚未获得该主设备的访问授权',
    fix: '在本设备的设备页点「授权访问」（需要先在主设备的设备页填好 SSH 地址）',
  },
  revoking: {
    detail: '对该主设备的授权正在撤销',
    fix: '撤销会在主设备上线后自动完成；也可以在本设备的设备页点「再次撤销」',
  },
} as const;

/** The server does not probe such a master; this one entry takes the place of its SSH and repository checks. */
function noAccessCheck(
  masterId: string,
  state: keyof typeof NO_ACCESS,
  checkedAt: string | null,
): DeviceCheck {
  const { detail, fix } = NO_ACCESS[state];
  return { id: `master:${masterId}:ssh`, title: '主设备 SSH 连通', status: 'missing', detail, fix, checkedAt, stale: false };
}

/** Swaps the sub-device's checks against one master in place, before the agents' checks as the server lists them. */
function setMasterChecks(stage: Stage, subId: string, masterId: string, state: 'authorized' | keyof typeof NO_ACCESS) {
  const held = parts(stage, subId);
  const now = stage.now();
  const prefix = `master:${masterId}:`;
  const items: DeviceCheck[] =
    state === 'authorized'
      ? [
          { id: `${prefix}ssh`, title: '主设备 SSH 连通', status: 'pass', checkedAt: now, stale: false },
          ...(stage.world.projects ?? [])
            .filter((project) => project.deviceId === masterId)
            .map((project): DeviceCheck => ({
              id: `${prefix}repo:${project.path}`,
              title: '主设备仓库读取',
              status: 'pass',
              checkedAt: now,
              stale: false,
            })),
        ]
      : [noAccessCheck(masterId, state, now)];
  const first = held.checks.findIndex((item) => item.id.startsWith(prefix));
  const rest = held.checks.filter((item) => !item.id.startsWith(prefix));
  const agents = rest.findIndex((item) => /_(installed|authenticated)$|^claude_guard$/.test(item.id));
  const at = first >= 0 ? first : agents >= 0 ? agents : rest.length;
  held.checks = [...rest.slice(0, at), ...items, ...rest.slice(at)];
}

function parts(stage: Stage, deviceId: string): DeviceParts {
  const details = (stage.world.deviceDetails ??= {});
  return (details[deviceId] ??= {
    access: { subDevices: [], masters: [] },
    agents: [unknownAgent('claude'), unknownAgent('codex'), unknownAgent('agy'), unknownAgent('pi')],
    checks: [],
    permissions: null,
  });
}

function detail(stage: Stage, deviceId: string): DeviceDetail {
  const held = parts(stage, deviceId);
  const device = stage.device(deviceId);
  const permissions = held.permissions
    ? { ...held.permissions, stale: !device.online || held.permissions.stale }
    : null;
  return { ...device, ...held, permissions };
}

function offline(): never {
  throw apiError({ status: 503, code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
}

function check(stage: Stage, deviceId: string): DeviceDetail {
  const device = stage.device(deviceId);
  if (!device.online) offline();
  const held = parts(stage, deviceId);
  const { access, agents, checks, ...fields } = stage.world.recheck?.[deviceId] ?? {};
  const now = stage.now();
  Object.assign(held, {
    access: access ?? held.access,
    agents: (agents ?? held.agents).map((agent) => ({ ...agent, checkedAt: now, stale: false })),
    checks: (checks ?? held.checks).map((item) => ({ ...item, checkedAt: now, stale: false })),
  });
  stage.setDevice(device, fields);
  return detail(stage, deviceId);
}

const ALL_PERMISSION_IDS: readonly DevicePermissionId[] = [
  'full_disk_access',
  'accessibility',
  'screen_recording',
  'automation_system_events',
  'automation_finder',
  'local_network',
  'developer_tools',
];

function checkPermissions(stage: Stage, deviceId: string): DeviceDetail {
  const device = stage.device(deviceId);
  if (!device.online) offline();
  const held = parts(stage, deviceId);
  const now = stage.now();
  const next =
    stage.world.recheckPermissions && deviceId in stage.world.recheckPermissions
      ? stage.world.recheckPermissions[deviceId]
      : (held.permissions ?? {
          holder: { name: 'Vibench', path: '/Applications/Vibench.app', bundleId: 'dev.vibench.host' },
          screenLocked: false,
          items: ALL_PERMISSION_IDS.map((id) => ({
            id,
            status: id === 'developer_tools' ? 'unknown' : 'not_determined',
          })),
          checkedAt: now,
          stale: false,
        });
  held.permissions = next ? { ...next, checkedAt: now, stale: false } : null;
  if (stage.world.setupGuide && held.permissions) {
    const allSuggested = SUGGESTED.every((id) =>
      held.permissions!.items.some((item) => item.id === id && item.status === 'granted'),
    );
    if (allSuggested) stage.world.setupGuide = setStep(stage.world.setupGuide, 'permissions', 'done');
  }
  stage.setDevice(device);
  return detail(stage, deviceId);
}

function requestPermission(
  stage: Stage,
  deviceId: string,
  permission: DevicePermissionRequestId,
  input?: RequestDevicePermissionInput,
): RequestDevicePermissionResponse {
  const device = stage.device(deviceId);
  if (!device.online) offline();
  const held = parts(stage, deviceId);
  const report = held.permissions;
  const override = stage.world.permissionOutcomes?.[deviceId]?.[permission];
  if (override) return { outcome: override };
  if (report?.screenLocked) return { outcome: 'screen_locked' };
  if (input?.mode === 'settings') return { outcome: 'settings_opened' };
  if (permission === 'full_disk_access' || permission === 'developer_tools') return { outcome: 'settings_opened' };
  const statusOf = (id: DevicePermissionId) => report?.items.find((item) => item.id === id)?.status ?? 'not_determined';
  if (permission === 'screen_recording') return { outcome: 'prompted' };
  if (permission === 'automation') {
    const pair = [statusOf('automation_finder'), statusOf('automation_system_events')];
    if (pair.every((s) => s === 'granted')) return { outcome: 'already_granted' };
    if (pair.every((s) => s === 'denied')) return { outcome: 'settings_opened' };
    return { outcome: 'prompted' };
  }
  const status = statusOf(permission);
  if (status === 'granted') return { outcome: 'already_granted' };
  if (status === 'denied') return { outcome: 'settings_opened' };
  const outcome: DevicePermissionOutcome = 'prompted';
  return { outcome };
}

const SSH_TARGET = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*(?::[0-9]{1,5})?$/;

function setSshTarget(stage: Stage, deviceId: string, sshTarget: string | null): Device {
  const device = stage.device(deviceId);
  if (sshTarget !== null && !SSH_TARGET.test(sshTarget)) {
    throw apiError({ status: 400, code: 'invalid_ssh_target', message: 'SSH 地址应为 user@host[:port]' });
  }
  const port = Number(sshTarget?.split(':')[1] ?? 1);
  if (port < 1 || port > 65535)
    throw apiError({ status: 400, code: 'invalid_ssh_target', message: 'SSH 端口应为 1–65535' });
  stage.setDevice(device, { sshTarget });
  return stage.deviceView(device);
}

function remove(stage: Stage, deviceId: string): void {
  const device = stage.device(deviceId);
  if (device.masterOf.length > 0) {
    throw apiError({ status: 409, code: 'device_is_master', message: '此设备仍是项目的主设备，不能移除' });
  }
  for (const master of parts(stage, deviceId).access.masters) {
    const held = stage.world.deviceDetails?.[master.deviceId];
    if (held) held.access.subDevices = held.access.subDevices.filter((sub) => sub.deviceId !== deviceId);
  }
  stage.setDevice(device, { removed: true, updateProxyAllowed: false, online: false, lastDisconnectedAt: stage.now() });
}

function authorize(stage: Stage, subId: string, masterId: string): DeviceDetail {
  const sub = stage.device(subId);
  const master = stage.device(masterId);
  if (!sub.online || !master.online) {
    throw apiError({ status: 503, code: 'dispatcher_offline', message: '授权需要两台设备都在线' });
  }
  if (!master.sshTarget)
    throw apiError({ status: 400, code: 'invalid_request', message: '需要主设备 SSH 地址和子设备公钥' });
  const entry = parts(stage, subId).access.masters.find((held) => held.deviceId === masterId);
  if (entry?.state === 'revoking') {
    throw apiError({ status: 409, code: 'access_revoking', message: '撤销尚未完成，请等待主设备重连或再次撤销' });
  }
  const now = stage.now();
  const granted = { state: 'authorized' as const, connection: 'connected' as const, checkedAt: now, stale: false };
  if (entry) Object.assign(entry, granted, { detail: undefined });
  else parts(stage, subId).access.masters.push({ deviceId: masterId, name: master.name, ...granted });
  const subs = parts(stage, masterId).access.subDevices;
  if (!subs.some((held) => held.deviceId === subId)) {
    subs.push({ deviceId: subId, name: sub.name, state: 'authorized', authorizedAt: now });
  }
  setMasterChecks(stage, subId, masterId, 'authorized');
  stage.setDevice(master);
  stage.setDevice(sub);
  return detail(stage, subId);
}

/** At once while the master is online; otherwise it waits as revoking for the master to come back. */
function revoke(stage: Stage, subId: string, masterId: string): void {
  const sub = stage.device(subId);
  const master = stage.device(masterId);
  const entry = parts(stage, subId).access.masters.find((held) => held.deviceId === masterId);
  const subs = parts(stage, masterId).access.subDevices;
  if (master.online) {
    if (entry) Object.assign(entry, { state: 'unauthorized', connection: 'unchecked', detail: undefined });
    parts(stage, masterId).access.subDevices = subs.filter((held) => held.deviceId !== subId);
    setMasterChecks(stage, subId, masterId, 'unauthorized');
  } else {
    if (entry) Object.assign(entry, { state: 'revoking', connection: 'unchecked', detail: undefined });
    for (const held of subs) if (held.deviceId === subId) held.state = 'revoking';
    setMasterChecks(stage, subId, masterId, 'revoking');
  }
  stage.setDevice(master);
  stage.setDevice(sub);
}

function pairing(stage: Stage, _name: string | undefined): PairingCode {
  const url = stage.world.publicUrl === undefined ? DEFAULT_PUBLIC_URL : stage.world.publicUrl;
  if (url === null) {
    throw apiError({
      status: 503,
      code: 'public_url_missing',
      message: 'Server 尚未配置 VIBENCH_PUBLIC_URL，无法生成设备接入地址',
    });
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const serial = stage.newId();
  const raw = Array.from({ length: 8 }, (_, index) => alphabet[(serial * 7 + index * 5) % 32]).join('');
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  const expiresAt = new Date(Date.parse(stage.now()) + (stage.world.pairingMs ?? PAIRING_MS)).toISOString();
  const id = `pair_${serial}`;
  (stage.world.pairings ??= []).push({ id, expiresAt, usedAt: null, deviceId: null });
  return {
    id,
    code,
    expiresAt,
    installCommand: `curl -fsSL '${url}/dispatcher/install.sh' | sh -s -- ${code}`,
  };
}
