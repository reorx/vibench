import { runOf } from './runs.ts';
import { agents, type AdapterRegistry } from '../../agents/registry.ts';
import { issueAgent } from './agents.ts';
import { namedBySession } from './reporter-summary.ts';
import { posix } from 'node:path';
import type { ClaudeRuntime } from '@vibench/protocol';
import { and, desc, eq, inArray, isNull, gt, lt } from 'drizzle-orm';
import type { WebEventBus } from '../../bus.ts';
import type { Db, Tx } from '../../db/client.ts';
import { sessions, sessionReports, sessionReportFiles } from '../../db/schema.ts';
import type { DispatcherGateway } from '../../gateway/gateway.ts';
import type { Logger } from '../../logger.ts';
import { AppError, errorText } from '../../errors.ts';
import { newId } from '../../ids.ts';
import type { AgentAccess } from '../agent-access.ts';
import type { AgentDirectory } from '../agent-directory.ts';
import { resolveSelection } from '../agent-selection.ts';
import { claudeIsBlocked } from '../claude-guard.ts';
import type { WaitingForUser } from '@vibench/http';
import type { SessionsApi, SessionsEvent } from '@vibench/sessions';
import type { WebEvent } from '../../bus.ts';
import type { ReporterSettingsService } from '../prompts.ts';
import { reporterInput, turnWindow } from '../prompt-inputs.ts';
import { composeLaunch, type ReporterInput } from '@vibench/prompts';
import { clearAttention, raiseAttention } from './attention.ts';
import { latestActivity } from './activities.ts';
import { applyReport } from './reports.ts';
import { isSuperseded, ownerUserId, requireProject, requireSession, sessionView, turnBounds, updateItem } from '../queries.ts';
import { itemUpdated, sessionUpdated, updateSession, updateSessionRow } from './writes.ts';

import { waitingForSessions } from '../waiting.ts';
import { factsOf, onDevice } from './facts.ts';
import { isReplicaTable, itemTable } from './items.ts';
import { isAlive, isEnded, type SessionRow, type SessionView } from '../views.ts';

/** The owner of the Reporter's sessions on the devices: their events come back to the Reporter by it. */
const REPORTER_OWNER = 'reporter';
const REPORTER_RUNTIME: ClaudeRuntime = { artifact: 'off', claudeAiSkills: false, claudeAiPlugins: false, gitInstructions: false, manualOnlySkills: [] };
const TIMEOUT_MS = 300_000;
const MAX_COMMITS = 30;
const MAX_FILES = 40;
const CHANGES_TIMEOUT_MS = 10_000;
const OFFLINE = 'Dispatcher 不在线';
/** The Reporter runs on Claude alone (#127). What the user can do about it, and no retry: it would find the same. */
const CLAUDE_MISSING: Record<string, string | undefined> = {
  agent_not_authenticated:
    '整理回报只能用 Claude Code，这台设备上没有登录。在设备的终端里运行 claude，登录后点「重新回报」。',
  agent_not_found: '整理回报只能用 Claude Code，这台设备上没有安装。安装并登录后点「重新回报」。',
};
export interface ReporterOptions {
  directory: AgentDirectory;
  settings: ReporterSettingsService;
  agentAccess: AgentAccess;
  timeoutMs?: number;
  agents?: AdapterRegistry;
  settleMerge?: (sessionId: string, reportId: string) => Promise<void>;
  followUp?: (sessionId: string, kind: 'review' | 'verification', reportId: string) => Promise<void>;
  /**
   * The sessions on the devices: a subject there takes its plan by addRequest (reports.ts), and its Reporter runs
   * there too (owner reporter).
   */
  sessions?: ReporterSessions;
}

/** What the Reporter uses of the sessions on the devices. */
type ReporterSessions = Pick<SessionsApi, 'addRequest'> &
  Partial<Pick<SessionsApi, 'open' | 'send' | 'stop' | 'onEvent' | 'consume'>>;
/** Public surface also implemented by the deterministic test Reporter. */
export interface Reporter {
  begin(sessionId: string): Promise<void>;
  cancel(sessionId: string): void;
  rerun(sessionId: string): Promise<SessionView>;
  reread(sessionId: string): Promise<void>;
  sideChanged(reporterId: string): void;
  /** The device is back (its welcome is out) or Claude may run on it again: what of its sessions on it waited. */
  onReady(deviceId: string): void;
  recoverAfterRestart(): void;
  close(): void;
}
function reportable(tx: Tx, session: SessionRow): boolean {
  return session.role === 'coding' && !session.planMode && (['start', 'execute', 'manual', 'review', 'verification'].includes(session.source) || (session.source === 'merge' && runOf(tx, session.issueId).toMergeAt !== null)) && !isSuperseded(tx, session);
}
function idle(tx: Tx, session: SessionRow): boolean {
  const facts = factsOf(tx, session);
  return (facts.status === 'running' || (facts.status === 'interrupted' && facts.autoResume === 'idle')) && !facts.turnActive && !facts.backgroundTasks && !facts.interruptPending && !isSuperseded(tx, session) && !isEnded(runOf(tx, session.issueId)) && !waitingForSessions(tx, [session]).get(session.id);
}
export function hasNewInput(tx: Tx, subject: SessionRow): boolean {
  const items = itemTable(tx, subject.id);
  const end = tx.select({ id: items.id }).from(items).where(and(eq(items.sessionId, subject.id), eq(items.kind, 'turn_end'))).orderBy(desc(items.id)).get();
  return !!tx.select({ id: items.id }).from(items).where(and(eq(items.sessionId, subject.id), eq(items.kind, 'user_message'), gt(items.id, end?.id ?? 0))).get();
}

/** Both adapters persist tool calls in the same timeline; bound them to the completed work (turnBounds). */
function turnHasTools(tx: Tx, subject: SessionRow): boolean {
  const { after, end } = turnBounds(tx, subject.id);
  const items = itemTable(tx, subject.id);
  return end !== undefined && !!tx.select({ id: items.id }).from(items)
    .where(and(eq(items.sessionId, subject.id), eq(items.kind, 'tool_call'),
      gt(items.id, after), lt(items.id, end))).get();
}

/**
 * What the issue waits for once a turn of a session ended normally and the session is idle: its
 * report, when the turn did something to report (ReporterService.begin starts it, reportDue), once
 * no question or plan of it waits; the turn's end otherwise. activityId: the turn's reply.
 */
export function afterIdleTurn(
  tx: Tx, session: SessionRow, waiting: WaitingForUser, activityId: string | undefined, timestamp: string,
): { webEvents: WebEvent[]; reportDue: boolean } {
  const result = settleTurn(tx, session, waiting, activityId, timestamp);
  return { ...result, webEvents: [...settled(tx, session.id, timestamp), ...result.webEvents] };
}

function settleTurn(
  tx: Tx, session: SessionRow, waiting: WaitingForUser, activityId: string | undefined, timestamp: string,
): { webEvents: WebEvent[]; reportDue: boolean } {
  if (waiting === null && reportable(tx, session) && turnHasTools(tx, session)) {
    const { turnCount } = factsOf(tx, session);
    if (session.reportTurn === turnCount && session.reportStatus !== null) return { webEvents: [], reportDue: false };
    const updated = updateSession(tx, session.id, { reportStatus: 'reporting', reportTurn: turnCount, reportError: null, reporterSessionId: null }, timestamp);
    return { webEvents: [sessionUpdated(updated)], reportDue: true };
  }
  return { webEvents: turnEnded(tx, session, activityId, timestamp), reportDue: false };
}

/**
 * A turn settled without a report, or its report failed for good: the issue waits for the user with
 * the turn's end.
 */
function turnEnded(tx: Tx, session: SessionRow, activityId: string | undefined, timestamp: string): WebEvent[] {
  return raiseAttention(tx, session.issueId, 'turn_end', { activityId }, timestamp);
}

/**
 * The latest turn ended while background tasks still ran and is settled now that they are gone: a
 * later turn's work starts after it (turnBounds). The bounds of this settlement were taken already.
 */
function settled(tx: Tx, sessionId: string, timestamp: string): WebEvent[] {
  const items = itemTable(tx, sessionId);
  // A session on the device: its timeline is the device's, which takes backgroundPending off itself (busy.ts). Its
  // items' numbers are not those of session_items (审阅组 5 B1).
  if (isReplicaTable(items)) return [];
  const end = tx.select().from(items).where(and(eq(items.sessionId, sessionId), eq(items.kind, 'turn_end')))
    .orderBy(desc(items.id)).limit(1).get();
  if (end?.data.kind !== 'turn_end' || !end.data.backgroundPending) return [];
  const { backgroundPending: _, ...data } = end.data;
  return [itemUpdated(updateItem(tx, end, { data }, timestamp))];
}

/** Owns Reporter processes; reports.ts alone owns the application transaction. */
export class ReporterService implements Reporter {
  private starting = new Map<string, object>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private closed = false;
  private reads = new Map<string, object>();
  private readonly db: Db;
  private readonly gateway: DispatcherGateway;
  private readonly bus: WebEventBus;
  private readonly now: () => Date;
  private readonly logger: Logger;
  private readonly options: ReporterOptions;
  private readonly unsubscribe: (() => void) | undefined;
  constructor(db: Db, gateway: DispatcherGateway, bus: WebEventBus, now: () => Date, logger: Logger, options: ReporterOptions) {
    this.db = db; this.gateway = gateway; this.bus = bus; this.now = now; this.logger = logger; this.options = options;
    // The events of the Reporter's sessions come here.
    this.unsubscribe = options.sessions?.onEvent?.(REPORTER_OWNER, (event) => this.onSideEvent(event));
  }

  /** An event of a Reporter's session on a device: consumed, then the Reporter looks at what its session did. */
  private onSideEvent(event: SessionsEvent): void {
    if (this.closed) return;
    try {
      if (this.db.transaction((tx) => this.options.sessions!.consume!(tx, event.id))) this.sideChanged(event.sessionId);
    } catch (error) {
      this.logger.error('an event of a Reporter session failed', { sessionId: event.sessionId, id: event.id, kind: event.kind, error: String(error) });
    }
  }

  async begin(sessionId: string): Promise<void> {
    const subject = this.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
    if (this.closed || !subject || subject.reportStatus !== 'reporting' || subject.reporterSessionId || this.starting.has(sessionId)) return;
    // A session from before the switch (B9) is read only: no Reporter reaches it.
    if (!onDevice(this.db, subject.id) || requireProject(this.db, runOf(this.db, subject.issueId).projectId).deviceId !== subject.deviceId)
      return this.cancel(sessionId);
    if (!idle(this.db, subject) || hasNewInput(this.db, subject)) return this.cancel(sessionId);
    // reportError retains the first failure until application, making the single retry durable.
    if (subject.reportError !== null && (claudeIsBlocked(this.db, subject.deviceId, 'claude') || !this.gateway.isOnline(subject.deviceId))) return;
    const token = {}; this.starting.set(sessionId, token);
    const current = () => !this.closed && this.starting.get(sessionId) === token && this.db.select().from(sessions).where(eq(sessions.id, sessionId)).get()?.reportStatus === 'reporting';
    try {
      const provider = subject.agent === 'claude' ? (subject.provider ?? 'subscription') : 'subscription';
      const credentialUserId = provider === 'api' ? subject.claudeCredentialUserId : null;
      const userId = credentialUserId ?? ownerUserId(this.db);
      const settings = { ...this.options.settings.get(userId), provider };
      if (claudeIsBlocked(this.db, subject.deviceId, 'claude')) return this.fail(sessionId, null, 'Claude 已暂停');
      if (!this.gateway.isOnline(subject.deviceId)) return this.fail(sessionId, null, OFFLINE);
      const selected = await resolveSelection(
        this.options.directory,
        subject.deviceId,
        runOf(this.db, subject.issueId).projectId,
        settings,
        false,
        true,
        credentialUserId ?? undefined,
      );
      if (!current()) return;
      if (selected.error) {
        const missing = provider === 'subscription' ? CLAUDE_MISSING[selected.error.code] : undefined;
        return this.fail(sessionId, null, missing ?? errorText(selected.error), missing === undefined);
      }
      const cli = this.options.agentAccess.cliPath(this.db, subject.deviceId);
      if (!cli || !posix.isAbsolute(cli)) return this.fail(sessionId, null, `设备上没有 vibench 命令行：${cli ?? '没有可用地址'}`, false);
      const stat = await this.gateway.sendCommand(subject.deviceId, 'fs.stat', { path: cli });
      if (!current()) return;
      if (!stat.ok)
        return this.fail(
          sessionId,
          null,
          stat.error.code === 'path_not_found' ? `设备上没有 vibench 命令行：${cli}` : errorText(stat.error),
          stat.error.code !== 'path_not_found',
        );
      let changes: ReporterInput['changes'];
      if (['start', 'manual', 'execute'].includes(subject.source)) {
        const window = turnWindow(this.db, sessionId);
        if (window) {
          const result = await this.gateway.sendCommand(
            subject.deviceId,
            'repo.changes',
            {
              path: subject.cwd,
              since: window.from,
              until: window.to,
              maxCommits: MAX_COMMITS,
              maxFiles: MAX_FILES,
            },
            CHANGES_TIMEOUT_MS,
          );
          if (!current()) return;
          changes = result.ok
            ? result.payload
            : { error: result.error.code === 'command_timeout' ? '设备 10 秒内没有回应' : errorText(result.error) };
        } else {
          changes = { error: '没有已结束回合的时间范围' };
        }
      }
      if (claudeIsBlocked(this.db, subject.deviceId, 'claude')) return this.fail(sessionId, null, 'Claude 已暂停');
      const at = this.now().toISOString();
      const started = this.db.transaction(tx => {
        const fresh = requireSession(tx, sessionId);
        if (
          fresh.reporterSessionId ||
          fresh.reportTurn !== subject.reportTurn ||
          !idle(tx, fresh) ||
          hasNewInput(tx, fresh)
        )
          return;
        const prompt = composeLaunch({ message: reporterInput(tx, userId, fresh.issueId, fresh, cli, changes) }).text;
        const side = tx
          .insert(sessions)
          .values({
            id: newId('ses'),
            issueId: fresh.issueId,
            deviceId: fresh.deviceId,
            role: 'side',
            source: 'report',
            name: 'reporter',
            title: `回报 ${fresh.id}`,
            subjectSessionId: fresh.id,
            cwd: fresh.cwd,
            prompt,
            planMode: false,
            ...selected.selection,
            agent: issueAgent(selected.selection.agent),
            claudeCredentialUserId: credentialUserId,
            claudeRuntime: REPORTER_RUNTIME,
            // Its facts are the replica's: the state columns stay at their defaults (launch.ts).
            status: 'ended' as const,
            createdAt: at,
            updatedAt: at,
          })
          .returning()
          .get();
        updateSessionRow(tx, fresh.id, { reporterSessionId: side.id }, at);
        this.openOnDevice(tx, side, cli);
        return side;
      });
      if (!started) { if (current()) this.cancel(sessionId); return; }
      // What its session does comes as its events (onSideEvent); a cancel stops it there whenever it came.
      this.arm(started.id, this.options.timeoutMs ?? TIMEOUT_MS);
    } catch (error) {
      if (current()) this.fail(sessionId, requireSession(this.db, sessionId).reporterSessionId, String(error));
      this.logger.error('Reporter start failed', { sessionId, error: String(error) });
    } finally { if (this.starting.get(sessionId) === token) this.starting.delete(sessionId); }
  }

  sideChanged(reporterId: string): void {
    if (this.closed) return;
    const side = this.db.select().from(sessions).where(eq(sessions.id, reporterId)).get();
    if (!side || side.source !== 'report' || !side.subjectSessionId) return;
    const subject = this.db.select().from(sessions).where(eq(sessions.id, side.subjectSessionId)).get();
    if (!subject || subject.reporterSessionId !== side.id || subject.reportStatus !== 'reporting') return this.stop(side);
    const facts = factsOf(this.db, side);
    if (claudeIsBlocked(this.db, side.deviceId, 'claude') || facts.endReason === 'halted') return this.fail(subject.id, side.id, 'Claude 已暂停');
    const items = itemTable(this.db, side.id);
    const end = this.db.select().from(items).where(and(eq(items.sessionId, side.id), eq(items.kind, 'turn_end'))).orderBy(desc(items.id)).get()?.data;
    if (end?.kind !== 'turn_end') {
      if (!isAlive(facts)) this.fail(subject.id, side.id, this.failureReason(side), true, facts.endReason === 'shutdown');
      return;
    }
    if (end.outcome !== 'completed') return this.fail(subject.id, side.id, this.failureReason(side, end.errorText ?? `Reporter 的回合没有正常结束（${end.outcome}）`));
    if (facts.turnActive || facts.backgroundTasks || waitingForSessions(this.db, [side]).get(side.id)) return;
    const report = this.db.select().from(sessionReports).where(and(eq(sessionReports.reporterSessionId, side.id), eq(sessionReports.status, 'staged'))).orderBy(desc(sessionReports.id)).get();
    if (!report) return this.fail(subject.id, side.id, this.failureReason(side));
    if (!idle(this.db, subject) || hasNewInput(this.db, subject)) return this.cancel(subject.id);
    const result = this.db.transaction(tx => applyReport(tx, requireSession(tx, subject.id), report, this.now().toISOString(), this.options.sessions));
    this.disarm(side.id); this.bus.publish(result.webEvents); this.stop(side);
    if (result.summaryPath && namedBySession(this.db, this.options.agents ?? agents, subject, posix.relative(subject.cwd, result.summaryPath))) void this.read(subject.id, result.summaryPath);
    if (result.followUp) this.followUp(subject.id, result.followUp, report.id);
    if (result.settleMerge) void this.options.settleMerge?.(subject.id, report.id);
  }

  cancel(sessionId: string): void {
    this.reads.delete(sessionId);
    this.starting.delete(sessionId);
    const subject = this.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!subject) return;
    const id = subject.reporterSessionId;
    if (id) this.disarm(id);
    if (subject.reportStatus === 'reporting') this.bus.publish(this.db.transaction(tx => {
      if (id) this.voidStaged(tx, id);
      return [sessionUpdated(updateSession(tx, sessionId, { reportStatus: null, reportError: null, reporterSessionId: null }, this.now().toISOString()))];
    }));
    if (id) { const side = this.db.select().from(sessions).where(eq(sessions.id, id)).get(); if (side) this.stop(side); }
  }

  async rerun(sessionId: string): Promise<SessionView> {
    const subject = requireSession(this.db, sessionId);
    if (!reportable(this.db, subject) || !idle(this.db, subject) || subject.reportStatus === 'reporting' || hasNewInput(this.db, subject)) throw new AppError(409, 'report_unavailable', '只有未结束 Issue 的空闲主会话可以重新回报，且不能正在回报或等待回答');
    this.bus.publish(this.db.transaction(tx => [
      ...clearAttention(tx, subject.issueId, { by: 'agent' }, this.now().toISOString()),
      sessionUpdated(updateSession(tx, subject.id, { reportStatus: 'reporting', reportTurn: factsOf(tx, subject).turnCount, reportError: null, reporterSessionId: null }, this.now().toISOString())),
    ]));
    await this.begin(sessionId);
    return sessionView(this.db, requireSession(this.db, sessionId));
  }
  async reread(sessionId: string): Promise<void> {
    const subject = requireSession(this.db, sessionId);
    if (subject.summaryPath) await this.read(sessionId, subject.summaryPath);
  }
  recoverAfterRestart(): void {
    for (const subject of this.db.select().from(sessions).where(eq(sessions.reportStatus, 'reporting')).all()) {
      // A session from before the switch (B9) is read only: its Reporter is called off.
      if (!onDevice(this.db, subject.id)) { this.cancel(subject.id); continue; }
      // It waits for its device (B-3): onReady begins or looks at its Reporter then, the one retry not spent on a
      // device that has not connected yet. Its time limit runs from now on all the same.
      if (!subject.reporterSessionId) continue;
      const side = requireSession(this.db, subject.reporterSessionId);
      this.arm(side.id, Math.max(0, Date.parse(side.createdAt) + (this.options.timeoutMs ?? TIMEOUT_MS) - this.now().getTime()));
    }
    // The follow-ups start once their device is ready (IssueSessionService.onReady).
  }
  onReady(deviceId: string): void {
    if (this.closed) return;
    for (const side of this.db.select().from(sessions).where(and(eq(sessions.deviceId, deviceId), eq(sessions.source, 'report'))).all())
      if (onDevice(this.db, side.id)) this.sideChanged(side.id);
    for (const subject of this.db.select().from(sessions).where(and(eq(sessions.deviceId, deviceId), eq(sessions.reportStatus, 'reporting'), isNull(sessions.reporterSessionId))).all())
      if (onDevice(this.db, subject.id)) void this.begin(subject.id);
  }

  /**
   * Opens the Reporter's session on the device in the transaction of its row (spec 6BC「Reporter」): read only with the
   * command line (the old role reporter), the Reporter's Claude runtime, its prompt as the first input. It does not
   * look at git, nobody answers what it asks (declined), and after a Claude pause it waits: the Reporter fails then.
   */
  private openOnDevice(tx: Tx, side: SessionRow, cli: string): void {
    const api = this.options.sessions!;
    api.open!(tx, {
      id: side.id,
      owner: REPORTER_OWNER,
      deviceId: side.deviceId,
      cwd: side.cwd,
      agent: side.agent,
      provider: side.provider,
      claudeCredentialUserId: side.claudeCredentialUserId,
      model: side.model,
      effort: side.effort,
      observeGit: false,
      launch: { permissions: 'read_with_cli', cli, cliEnv: true, claudeRuntime: REPORTER_RUNTIME },
      policy: { afterHalt: 'wait' },
    });
    api.send!(tx, side.id, side.prompt);
  }

  close(): void { this.unsubscribe?.(); this.closed = true; for (const timer of this.timers.values()) clearTimeout(timer); this.timers.clear(); this.starting.clear(); this.reads.clear(); }

  private failureReason(side: SessionRow, message = 'Reporter 没有交回报就结束了'): string {
    const items = itemTable(this.db, side.id);
    const failed = this.db.select().from(items)
      .where(and(eq(items.sessionId, side.id), eq(items.kind, 'tool_call')))
      .orderBy(desc(items.id)).all()
      .find(item => item.data.kind === 'tool_call' && item.data.state === 'error' && item.detail?.result?.text);
    const detail = failed?.detail?.result?.text;
    const command = failed?.data.kind === 'tool_call' ? `${failed.data.name} ${failed.data.summary}` : '';
    // Stored tool results preserve permission denials without changing the transport or permissions.
    const reason = detail ? `${command.slice(0, 240)}：${detail.slice(0, 1000)}` : factsOf(this.db, side).errorMessage;
    return `${message}${reason ? `：${reason}` : ''}`;
  }

  private fail(sessionId: string, reporterId: string | null, error: string, retryable = true, waitForHello = false): void {
    if (this.closed) return;
    const subject = this.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!subject || subject.reportStatus !== 'reporting' || subject.reporterSessionId !== reporterId) return;
    if (!idle(this.db, subject) || hasNewInput(this.db, subject)) return this.cancel(sessionId);
    const retry = retryable && subject.reportError === null;
    this.starting.delete(sessionId);
    if (reporterId) this.disarm(reporterId);
    this.bus.publish(this.db.transaction(tx => {
      if (reporterId) this.voidStaged(tx, reporterId);
      const at = this.now().toISOString();
      return [sessionUpdated(updateSession(tx, sessionId, { reportStatus: retry ? 'reporting' : 'failed', reportError: error, ...(retry ? { reporterSessionId: null } : {}) }, at)), ...(!retry && idle(tx, subject) && !hasNewInput(tx, subject) ? turnEnded(tx, requireSession(tx, subject.id), latestActivity(tx, subject.id, 'agent_reply')?.id, at) : [])];
    }));
    if (reporterId) this.stop(requireSession(this.db, reporterId));
    if (retry && !waitForHello) queueMicrotask(() => { void this.begin(sessionId); });
  }
  private voidStaged(tx: Tx, reporterId: string): void {
    const ids = tx.select({ id: sessionReports.id }).from(sessionReports).where(and(eq(sessionReports.reporterSessionId, reporterId), inArray(sessionReports.status, ['staged', 'superseded']))).all().map(r => r.id);
    if (!ids.length) return;
    tx.update(sessionReports).set({ status: 'void' }).where(and(eq(sessionReports.reporterSessionId, reporterId), eq(sessionReports.status, 'staged'))).run();
    tx.update(sessionReportFiles).set({ bytes: null }).where(inArray(sessionReportFiles.reportId, ids)).run();
  }
  private arm(id: string, ms: number): void {
    this.disarm(id);
    const timer = setTimeout(() => {
      const side = this.db.select().from(sessions).where(eq(sessions.id, id)).get();
      if (side?.subjectSessionId) this.fail(side.subjectSessionId, side.id, this.gateway.isOnline(side.deviceId) ? `Reporter 在 ${(this.options.timeoutMs ?? TIMEOUT_MS) / 1000} 秒内没有回报` : OFFLINE);
    }, ms);
    timer.unref(); this.timers.set(id, timer);
  }
  private disarm(id: string): void { clearTimeout(this.timers.get(id)); this.timers.delete(id); }
  private stop(side: SessionRow): void {
    const facts = factsOf(this.db, side);
    // On a device the stop is a command the proxy keeps until the device takes it, online or not. A session that is not
    // alive may still be coming back (its process was lost before its first words, or Claude was paused): the stop calls
    // that off too (审阅组 7 S3).
    // A session from before the switch has no process to stop.
    if (!onDevice(this.db, side.id)) return;
    if (isAlive(facts) || facts.autoResume !== null) this.db.transaction((tx) => this.options.sessions!.stop!(tx, side.id));
  }
  private followUp(id: string, kind: 'review' | 'verification', reportId: string): void {
    void this.options.followUp?.(id, kind, reportId).catch(error => this.logger.error('could not launch reported follow-up', { reportId, error: String(error) }));
  }
  private async read(sessionId: string, path: string): Promise<void> {
    const subject = requireSession(this.db, sessionId);
    const token = {}; this.reads.set(sessionId, token);
    const absolute = posix.resolve(subject.cwd, path);
    const relative = posix.relative(subject.cwd, absolute);
    const current = () => {
      const fresh = this.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
      return !this.closed && this.reads.get(sessionId) === token && fresh && factsOf(this.db, fresh).turnCount === factsOf(this.db, subject).turnCount && fresh.reporterSessionId === subject.reporterSessionId;
    };
    try {
      if (!relative || relative.startsWith('../') || relative === '..') throw new Error('总结文件不在工作目录里');
      const outcome = await this.gateway.sendCommand(subject.deviceId, 'fs.read', { path: absolute, maxBytes: 256 * 1024 });
      if (!current()) return;
      const at = this.now().toISOString();
      this.bus.publish([sessionUpdated(this.db.transaction(tx => updateSession(tx, sessionId, outcome.ok ? { summaryStatus: 'found', summaryPath: relative, summary: outcome.payload.content, summaryTruncated: outcome.payload.truncated, summaryReadAt: at, summaryError: null } : { summaryStatus: 'failed', summaryPath: relative, summaryError: errorText(outcome.error) }, at)))]);
    } catch (error) {
      if (current()) this.bus.publish([sessionUpdated(this.db.transaction(tx => updateSession(tx, sessionId, { summaryStatus: 'failed', summaryError: error instanceof Error ? error.message : String(error) }, this.now().toISOString())))]);
      this.logger.warn('could not reread summary', { sessionId, error: String(error) });
    } finally { if (this.reads.get(sessionId) === token) this.reads.delete(sessionId); }
  }
}
