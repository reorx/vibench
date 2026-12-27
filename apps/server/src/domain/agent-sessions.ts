// The sessions of @vibench/sessions in this server (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md,
// step 11). They run on the devices; the server keeps their proxy (packages/sessions/src/remote/): the replica of
// the device's rows, the commands on their way to it and the events the Coordinators take. Here: the proxy's host
// over the gateway, a device's frames about them, and the emergency stop. Since phase 6 the Issues' sessions run here too
// (owners issue and reporter, domain/issue-sessions/); the Coordinators' ids start with as_.
import { randomUUID } from 'node:crypto';
import type {
  CommandName,
  CommandPayload,
  JsonObject,
  ProtocolError,
  SessionsDownMessage,
  SessionsUpMessage,
} from '@vibench/protocol';
import { ZodError } from 'zod';
import {
  createSessionsProxy,
  type DeviceFileRunner,
  type ProxyLink,
  type RunnerResult,
  type SessionsDb,
  type SessionsProxy,
  type SessionsProxyHost,
} from '@vibench/sessions';
import type { Db, Tx } from '../db/client.ts';
import { AppError, commandFailed } from '../errors.ts';
import type { ClaudeApiKeyMessage, CommandOutcome, SessionsReply } from '../gateway/gateway.ts';
import { newId } from '../ids.ts';
import type { Logger } from '../logger.ts';
import { eq } from 'drizzle-orm';
import { sessions as sessionsTable } from '../db/schema.ts';
import { issuesOwner } from './issue-sessions/events.ts';
import { recordQuota } from './agent-quota.ts';
import { claudeIsBlocked } from './claude-guard.ts';

/**
 * How long the emergency stop waits for the session's end once it asked for it. The client and the management
 * socket wait longer (relay/rpc.ts STOP_SESSION_TIMEOUT_MS), so that session_not_stopped reaches the client.
 */
export const STOP_WAIT_MS = 120_000;

interface AgentSessionsGateway {
  isOnline(deviceId: string): boolean;
  sendCommand<Name extends CommandName>(
    deviceId: string,
    name: Name,
    payload: CommandPayload<Name>,
    timeoutMs?: number,
  ): Promise<CommandOutcome<Name>>;
  sendSessionsMessage(deviceId: string, message: SessionsReply): void;
  /** The answer with a Claude API key: written only on a protected connection (D19). */
  sendClaudeApiKey(deviceId: string, message: ClaudeApiKeyMessage): void;
}

export interface AgentSessionsOptions {
  db: Db;
  writes?: import('@vibench/sessions').WriteWatch;
  checkKept?: boolean;
  gateway: AgentSessionsGateway;
  /** The key of the MCP credentials: the server's agent key, which the command line's credentials use too. */
  secret: string;
  /** How many days after its session ended a step keeps its full input and output (config.stepDetailRetentionDays). */
  stepDetailDays: number;
  /** A quota the device shows changed: push the device (DeviceService.publish). */
  quotaChanged(deviceId: string): void;
  resolveClaudeApi?: SessionsProxyHost['resolveClaudeApi'];
  credentialBalance?: SessionsProxyHost['credentialBalance'];
  now(): Date;
  logger: Logger;
  /** How long the emergency stop waits for the end (120 s). */
  stopWaitMs?: number;
  /** The device said sessions.synced: the replica has what it did while away (the proxy's onSynced). */
  onSynced?(deviceId: string): void;
}

/** How long a device the sessions cannot reach goes unreported (kb/plans/coordinator/sessions-recovery.md「设备够不着」). */
const OFFLINE_GRACE_MS = 30_000;

export class AgentSessions {
  readonly sessions: SessionsProxy;
  private readonly options: AgentSessionsOptions;
  /** Devices whose quota changed in the frame being handled. */
  private readonly quotaDevices = new Set<string>();

  constructor(options: AgentSessionsOptions) {
    this.options = options;
    const { gateway } = options;
    const host: SessionsProxyHost = {
      db: options.db as SessionsDb,
      writes: options.writes,
      checkKept: options.checkKept,
      now: options.now,
      newId: () => newId('as'),
      newUuid: () => randomUUID(),
      secret: options.secret,
      link: linkOf(gateway),
      files: filesOf(gateway),
      claudeBlocked: (deviceId) => claudeIsBlocked(options.db, deviceId, 'claude'),
      resolveClaudeApi: options.resolveClaudeApi,
      credentialBalance: options.credentialBalance,
      recordQuota: (tx, deviceId, agent, event, observations) => {
        // The quota's session column points at the sessions table: an Issue's session (and its Reporter's) has its
        // row there, a Coordinator's has none (spec 6BC「agent_quota」).
        const known = (tx as unknown as Tx)
          .select({ id: sessionsTable.id })
          .from(sessionsTable)
          .where(eq(sessionsTable.id, event.sessionId))
          .get();
        if (recordQuota(tx as unknown as Tx, deviceId, agent, event, observations, known ? event.sessionId : null))
          this.quotaDevices.add(deviceId);
      },
      offlineGraceMs: OFFLINE_GRACE_MS,
      stepDetailDays: options.stepDetailDays,
      log: options.logger,
      onSynced: (deviceId) => options.onSynced?.(deviceId),
    };
    this.sessions = createSessionsProxy(host);
  }

  /** Whether the session is the package's own (a Coordinator's): one of the proxy's whose owner is not the Issues'. */
  owns(sessionId: string): boolean {
    const owner = this.sessions.describe(sessionId)?.owner;
    return owner !== undefined && !issuesOwner(owner);
  }

  /**
   * The gateway's onSessionsMessage: a frame of the device about its sessions. ReplicaRejected goes up, the
   * gateway closes the connection as a protocol error. A quota that changed pushes the device once the frame
   * is handled (its batch's transaction has committed by then).
   */
  onFrame(deviceId: string, frame: SessionsUpMessage): void {
    try {
      this.sessions.onFrame(deviceId, frame);
      if (this.quotaDevices.has(deviceId)) this.options.quotaChanged(deviceId);
    } finally {
      this.quotaDevices.delete(deviceId);
    }
  }

  /**
   * The emergency stop (pnpm session:stop) of one of these sessions (spec「逻辑变动」): refused when the session
   * is not there, has ended (session_ended) or its device is offline; otherwise asks for the stop and returns
   * once the session ended, STOP_WAIT_MS at most (session_not_stopped). The package's own stop stays idempotent.
   */
  async stop(sessionId: string): Promise<{ sessionId: string }> {
    const described = this.sessions.describe(sessionId);
    if (!described) throw new AppError(404, 'not_found', `没有会话 ${sessionId}`);
    if (!described.alive) throw new AppError(409, 'session_ended', `会话 ${sessionId} 已经结束`);
    if (!this.options.gateway.isOnline(described.deviceId))
      throw commandFailed({ code: 'dispatcher_offline', message: 'Dispatcher 不在线' });
    this.options.db.transaction((tx) => this.sessions.stop(tx as SessionsDb, sessionId));
    // Waited for only once the stop is written, before anything can yield: no end comes in between, and a
    // transaction that throws leaves no wait behind.
    await this.endOf(sessionId, this.options.stopWaitMs ?? STOP_WAIT_MS);
    return { sessionId };
  }

  private endOf(sessionId: string, timeoutMs: number): Promise<void> {
    const ended = () => this.sessions.get(sessionId)?.status === 'ended';
    if (ended()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = (settle: () => void) => {
        clearTimeout(timer);
        off();
        settle();
      };
      const off = this.sessions.onChange((change) => {
        if (change.sessionId === sessionId && ended()) done(resolve);
      });
      const timer = setTimeout(() => done(() => reject(new Error('session_not_stopped'))), timeoutMs);
    });
  }
}

/**
 * A command over the gateway, its outcome; never a rejection. The gateway checks a command against the protocol
 * before it writes it and throws when it does not fit: such a command was not written and never will be, an
 * explicit error, invalid_command; anything else thrown before the write is internal_error. Neither is one of
 * the codes a command is sent again on (review R13; the proxy's「答复怎么归类」).
 */
function outcomeOf(gateway: AgentSessionsGateway) {
  return async <Name extends CommandName>(
    deviceId: string,
    name: Name,
    payload: CommandPayload<Name>,
    timeoutMs?: number,
  ): Promise<CommandOutcome<Name>> => {
    try {
      // The gateway's own timeout unless one is given.
      return await (timeoutMs === undefined
        ? gateway.sendCommand(deviceId, name, payload)
        : gateway.sendCommand(deviceId, name, payload, timeoutMs));
    } catch (error) {
      if (error instanceof ZodError)
        return {
          ok: false,
          error: {
            code: 'invalid_command',
            message: '命令不符合协议，没有发出',
            detail: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '),
          },
        };
      return { ok: false, error: { code: 'internal_error', message: '发出命令之前出错', detail: String(error) } };
    }
  };
}

/** The proxy's link to the devices: the four sessions.* commands and the answers to a device's frames. */
function linkOf(gateway: AgentSessionsGateway): ProxyLink {
  const outcome = outcomeOf(gateway);
  return {
    online: (deviceId) => gateway.isOnline(deviceId),
    command: async (deviceId, name, payload): Promise<RunnerResult<JsonObject>> => {
      const result = await outcome(deviceId, name, payload);
      return result.ok ? { ok: true, value: result.payload as JsonObject } : { ok: false, error: errorOf(result.error) };
    },
    send: (deviceId, message: SessionsDownMessage) => {
      if ('claudeAuth' in message) gateway.sendClaudeApiKey(deviceId, message);
      else gateway.sendSessionsMessage(deviceId, message);
    },
  };
}

/** The files on a device the Coordinators reach through the sessions (statFile, readFile, deliverFiles). */
function filesOf(gateway: AgentSessionsGateway): DeviceFileRunner {
  const outcome = outcomeOf(gateway);
  return {
    statAttachment: async (deviceId, ref, timeoutMs) => {
      const result = await outcome(deviceId, 'attachment.stat', ref, timeoutMs);
      if (!result.ok) return { ok: false, error: errorOf(result.error) };
      return { ok: true, value: { path: result.payload.path, present: result.payload.present } };
    },
    writeAttachment: async (deviceId, chunk, timeoutMs) => {
      const { bytes, ...rest } = chunk;
      const payload = { ...rest, base64: Buffer.from(bytes).toString('base64') };
      const result = await outcome(deviceId, 'attachment.write', payload, timeoutMs);
      if (!result.ok) return { ok: false, error: errorOf(result.error) };
      return { ok: true, value: { path: result.payload.path, complete: result.payload.complete } };
    },
    statPath: async (deviceId, request, timeoutMs) => {
      const result = await outcome(deviceId, 'fs.stat', request, timeoutMs);
      if (!result.ok) return { ok: false, error: errorOf(result.error) };
      const { size, modifiedAt, sha256 } = result.payload;
      return { ok: true, value: { size, modifiedAt, ...(sha256 === undefined ? {} : { sha256 }) } };
    },
    readBytes: async (deviceId, request, timeoutMs) => {
      const result = await outcome(deviceId, 'fs.readBytes', request, timeoutMs);
      if (!result.ok) return { ok: false, error: errorOf(result.error) };
      const { size, modifiedAt, base64, eof } = result.payload;
      return { ok: true, value: { size, modifiedAt, bytes: new Uint8Array(Buffer.from(base64, 'base64')), eof } };
    },
    online: (deviceId) => gateway.isOnline(deviceId),
  };
}

function errorOf(error: ProtocolError): { code: string; message: string; detail?: string } {
  return { code: error.code, message: error.message, ...(error.detail === undefined ? {} : { detail: error.detail }) };
}
