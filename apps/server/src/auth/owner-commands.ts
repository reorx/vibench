import type { DeviceReadiness } from '@vibench/http';
import type { ListenerState } from '../http/device-entry.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import type { DeviceService } from '../domain/devices.ts';
import { otherDevices, type OtherDevice } from '../domain/update-waiting.ts';
import type { LocalPairingCode, PairingService } from '../domain/pairing.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import type { HostCommand } from '../relay/rpc.ts';
import type { PasskeyService } from './passkeys.ts';
import type { AuthService } from './service.ts';

/** Only type counts leave the process. A heap snapshot would also contain user data. */
export function memoryObjects(): Record<string, number> {
  const counts: Record<string, number> = require('bun:jsc').heapStats().objectTypeCounts;
  return Object.fromEntries(
    Object.entries(counts).filter(([name, count]) => /^[\w.$<> ]+$/.test(name) && Number.isSafeInteger(count)),
  );
}

/**
 * The owner-socket commands that belong to the Server's data: a pairing link, the user's name and a new password.
 * The running Server runs them for the command line; with no Server running, the command line runs
 * them itself under the owner lock.
 */
export function runHostCommand(command: HostCommand, passkeys: PasskeyService, auth: AuthService): unknown {
  // Only the running Server stops a session, makes a code for its own dispatcher and reports on itself.
  if (
    command.command === 'stop_session' ||
    command.command === 'pair_code' ||
    command.command === 'worktree_scan' ||
    command.command === 'permission_check' ||
    command.command === 'perf_record' ||
    command.command === 'perf_memory' ||
    command.command === 'server_status'
  )
    throw new Error('management_unavailable');
  if (command.command === 'pair_link') return passkeys.createLink();
  if (command.command === 'get_user') return { username: auth.username() };
  try {
    return auth.setUserHash(command.username, command.passwordHash, { rename: command.rename });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('there is already a user')) throw new Error('user_exists');
    throw error;
  }
}

/** A bare --device selects the local dispatcher. Never fall back if the requested device is offline. */
export async function devicePerformance(
  command: Extract<HostCommand, { command: 'perf_record' | 'perf_memory' }>,
  gateway: DispatcherGateway,
) {
  const id = typeof command.device === 'string' ? command.device : gateway.localDeviceId();
  if (!id) throw Error('dispatcher_offline');
  const result =
    command.command === 'perf_record'
      ? await gateway.sendCommand(id, 'perf.record', { seconds: command.seconds }, (command.seconds + 10) * 1000)
      : await gateway.sendCommand(id, 'perf.memory', {}, 8000);
  if (result.ok) return result.payload;
  const { code, message } = result.error;
  if (code === 'shutting_down') throw Error('closing');
  if (code === 'capability_unavailable') throw Error('sampler_unavailable');
  if (['recording_busy', 'sampler_unavailable', 'capacity', 'closing', 'record_write_failed'].includes(message))
    throw Error(message);
  throw Error(code);
}

/** What `vibench status` and `vibench setup` learn about the running Server (owner socket server_status). */
export interface ServerStatus {
  sessions: { working: number; waiting: number };
  update?: import('../domain/update-check.ts').UpdateCheck;
  /** VIBENCH_VERSION; null in a checkout. */
  version: string | null;
  build: string;
  /** Rows of drizzle's migrations table: compared with a package's build.json before an upgrade. */
  migrations: number;
  devices: Array<{
    id: string;
    name: string;
    online: boolean;
    /** Connected from this Mac: the host's own dispatcher. */
    loopback: boolean;
    permissions?: import('../domain/device-permissions.ts').PermissionReport | null;
    version: string;
    readiness: DeviceReadiness;
  }>;
  /** Still used, and of a platform whose programs an update may have to wait for. */
  otherDevices: OtherDevice[];
  /** Where it listens; null for an entrance that is not configured. The devices' entrance may be failing (retrying). */
  listeners: Record<'server' | 'web' | 'lan' | 'devices', ListenerState | null>;
}

export interface RunningServer {
  config: Config;
  db: Db;
  pairing: PairingService;
  devices: DeviceService;
  processes(deviceId: string): readonly { state: string }[];
  isLoopback(deviceId: string): boolean;
  update?: import('../domain/update-check.ts').UpdateCheck;
  listeners: ServerStatus['listeners'];
}

/** The owner-socket commands only a running Server has (runHostCommand refuses them offline). */
export function runServerCommand(
  command: Extract<HostCommand, { command: 'pair_code' | 'server_status' }>,
  server: RunningServer,
): LocalPairingCode | ServerStatus {
  if (command.command === 'pair_code')
    return server.pairing.createLocalCode({ name: command.name, adoptDeviceId: command.adoptDeviceId });
  const migrations = server.db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()?.n;
  const devices = server.devices.list();
  const sessions = { working: 0, waiting: 0 };
  for (const device of devices) {
    if (!device.online || !server.isLoopback(device.id)) continue;
    for (const process of server.processes(device.id)) sessions[process.state === 'working' ? 'working' : 'waiting']++;
  }
  return {
    sessions,
    version: server.config.version ?? null,
    build: server.config.buildId,
    migrations: Number(migrations),
    devices: devices.map((device) => ({
      id: device.id,
      name: device.name,
      online: device.online,
      loopback: server.isLoopback(device.id),
      ...(server.isLoopback(device.id) ? { permissions: server.devices.pick(device.id).permissionReport } : {}),
      version: device.version,
      readiness: device.readiness,
    })),
    otherDevices: otherDevices(devices, Date.now()),
    update: server.update,
    listeners: server.listeners,
  };
}
