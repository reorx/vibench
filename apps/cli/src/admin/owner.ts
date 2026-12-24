// The running Server's owner socket, <home>/relay/control.sock (apps/server/src/relay/rpc.ts): one JSON
// command per POST, `{ok:true,result}` or HTTP 400 `{ok:false,code}`. Only a running Server answers.
// `vibench` asks it for a pairing code for the host's own Dispatcher (pair_code) and for the Server's state
// (server_status), or requests fresh local permissions (permission_check).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceReadiness } from '@vibench/http';

export interface PermissionReport {
  holder: { name: string; path: string; bundleId: string | null };
  checkedAt: string;
  screenLocked: boolean;
  items: Array<{ id: string; status: string }>;
}

export async function permissionCheck(relayDir: string) {
  return (await ownerCall(relayDir, { command: 'permission_check' }, 9000)) as {
    report: PermissionReport;
    sessions: { working: number; waiting: number };
  };
}

/** apps/server/src/auth/owner-commands.ts ServerStatus. */
export interface ServerStatus {
  sessions?: { working: number; waiting: number };
  update?: Pick<import('@vibench/http').UpdateStatus, 'current' | 'latest' | 'waiting' | 'checkedAt' | 'error'>;
  version: string | null;
  build: string;
  migrations: number;
  devices: Array<{
    id: string;
    name: string;
    online: boolean;
    loopback: boolean;
    permissions?: PermissionReport | null;
    version: string;
    readiness: DeviceReadiness;
    /** Whether the sessions on it can be used, while it is online. Without: a Server that did not tell. */
    sessionsStore?: { state: 'ready' | 'unavailable'; reason?: string };
  }>;
  /** Still used, and of a platform whose programs an update may have to wait for. Without: a Server up to 1.3.1. */
  otherDevices?: Array<{ name: string; platform: string }>;
  listeners: Record<
    'server' | 'web' | 'lan' | 'devices',
    { host: string; port: number; listening: boolean; error: string | null } | null
  >;
}

export interface PairCode {
  id: string;
  code: string;
  expiresAt: string;
}

export function ownerSocket(relayDir: string): string {
  return join(relayDir, 'control.sock');
}

/** Sends one command; throws with the Server's error code, or when nothing answers within `timeoutMs`. */
async function ownerCall(relayDir: string, command: Record<string, unknown>, timeoutMs = 5000): Promise<unknown> {
  const unix = ownerSocket(relayDir);
  if (!existsSync(unix)) throw new Error('Server 没在运行（没有 owner socket）');
  const response = await fetch('http://localhost/', {
    unix,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(timeoutMs),
  } as RequestInit);
  const body = (await response.json()) as { ok: boolean; result?: unknown; code?: string };
  if (!body.ok) throw new Error(`Server 拒绝了 ${String(command.command)}：${body.code ?? response.status}`);
  return body.result;
}

export async function serverStatus(relayDir: string, timeoutMs?: number): Promise<ServerStatus> {
  return (await ownerCall(relayDir, { command: 'server_status' }, timeoutMs)) as ServerStatus;
}

/** A one-time code for the host's own Dispatcher; `adoptDeviceId` keeps an existing device's id (live, P3b). */
export async function pairCode(relayDir: string, name: string, adoptDeviceId?: string): Promise<PairCode> {
  return (await ownerCall(relayDir, {
    command: 'pair_code',
    name,
    ...(adoptDeviceId && { adoptDeviceId }),
  })) as PairCode;
}
