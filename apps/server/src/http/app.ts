import type { StorageDirectory } from '../domain/storage.ts';
import { switchToWorktreeBody } from './schemas.ts';
import { heldGate } from './held-gate.ts';
import { serverVersions, versionGate } from './version.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import { CHALLENGE_TTL_MS } from '../auth/challenges.ts';
import type { CoordinatorNotices } from '../domain/coordinator-notices.ts';
import type { PageAlerts } from '../domain/page-alerts.ts';
import type { PushOwner, PushService } from '../domain/push.ts';
import { pushNoticesBody, pushNoticeOpenedBody, pushRenameBody, pushSubscribeBody } from './schemas.ts';
import { CUSTOM_SOUND_LIMITS } from '@vibench/connection/notification-sounds';
import type { CliClientService } from '../auth/cli-clients.ts';
import { cliApproveBody, cliPollBody, cliRequestBody, cliUpdateBody } from './schemas.ts';
import { authenticateAgentSession, authenticateSession, clientAuthor, codingAuthor } from '../domain/agent-access.ts';
import { exportWorkReport } from '../domain/work-report/export.ts';
import { ownerUser, requireIssue, requireNotCompacting, requireSession } from '../domain/queries.ts';
import {
  clientNotAllowed,
  cliRoutePermission,
  isReportExport,
  WORKER_EXPORT_PATH,
  isCliAuthorizationRoute,
  isSessionRoute,
  requireDirectCli,
  sessionNotAllowed,
} from './cli-access.ts';
import type {
  AgentUpdateResponse,
  CoordinatorToolDecisionInput,
  CoordinatorToolDecisionResponse,
  AuthMethods,
  CliClient,
  CliClientsResponse,
  CliAuthorizationResponse,
  IssueCommentResponse,
  IssueCreator,
  IssueRefsResponse,
} from '@vibench/http';
import type { PasskeyService } from '../auth/passkeys.ts';
import { relayStatusView } from '../auth/pairing.ts';
import { checkJoinOrigin, createJoinLimit, joinError, joinFailure } from './relay-join.ts';
import type { HostPairingState } from '../relay/host.ts';
import { passkeyLinkBody, passkeyRegisterBody, passkeyRenameBody, webAuthnBody } from './schemas.ts';
import type { FollowUpAgentSettingsService } from '../domain/follow-up-agent-settings.ts';
import type { AppearanceSettingsService } from '../domain/appearance.ts';
import type { ListLayoutService } from '../domain/list-layout.ts';
import type { StartSettingsService } from '../domain/start-settings.ts';
import type { NotificationSettingsService } from '../domain/notification-settings.ts';
import type { NotificationSoundsService } from '../domain/notification-sounds.ts';
import type { SetupGuideService } from '../domain/setup-guide/service.ts';
import type { ClaudeRuntimeSettingsService } from '../domain/claude-runtime.ts';
import type { ClaudeApiCredentialsService } from '../domain/claude-api-credentials.ts';
import { saveClaudeApiCredentialsBody, testClaudeApiCredentialsBody } from './schemas.ts';
import {
  saveAppearanceBody,
  saveNotificationSettingsBody,
  notificationSoundName,
  renameNotificationSoundBody,
  saveClaudeRuntimeSettingsBody,
  saveFollowUpAgentSettingsBody,
  setupGuideBody,
  agentParam,
  agentQuery,
} from './schemas.ts';
import { fileQuery, startIssueBody } from './schemas.ts';
import type { DeviceAccessService } from '../domain/device-access.ts';
import { requestedPlatform } from './device-programs.ts';
import type { ReleasedPrograms } from './device-release.ts';
import { downloadDispatcher } from './dispatcher-download.ts';
import { installDispatcher } from './dispatcher-install.ts';
import { downloadCli } from './cli-download.ts';
import { agentRoutes } from './agent.ts';
import type { FileAddress, FileServer } from '../domain/file-serving.ts';
import type { Db, Tx } from '../db/client.ts';
import {
  deckProjects,
  deckIssues,
  deckIssue,
  deckCoordinators,
  deckAttention,
  deckIssueEvents,
  deckStats,
} from '../domain/deck/reads.ts';
import { createDeckIssue, updateDeckIssue, setDeckPlanned, setDeckState } from '../domain/deck/issue-writes.ts';
import {
  deckProjectsQuery,
  deckPreferenceQuery,
  deckScopeQuery,
  deckIssuesQuery,
  deckIssueQuery,
  deckCreateIssueBody,
  deckUpdateIssueBody,
  deckPlannedBody,
  deckStateBody,
  deckStartBody,
  saveDeckLayoutBody,
  startSettingsBody,
} from './schemas.ts';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { IncomingMessage } from 'node:http';
import { isLanWebAddress, RequestTiming, webRequestOrigin } from './web-entry.ts';
import { pagePerformance, type PageRecords } from './perf.ts';
import { isLocalRequest } from './loopback.ts';
import type { PairingService } from '../domain/pairing.ts';
import {
  createSessionBody,
  executeBody,
  endIssueBody,
  cancelIssueBody,
  issueCommentBody,
  shelveIssueBody,
  mergeBody,
  promptPreviewBody,
  rebaseBody,
  recycleWorktreeBody,
  renderTemplateBody,
  savePromptBody,
  saveSessionTemplateBody,
  saveSideAgentSettingsBody,
  confirmReportLabelsBody,
  saveReportLabelsBody,
  updateSessionBody,
} from './schemas.ts';
import type {
  DevicePermissionOutcome,
  DevicePermissionRequestId,
  DevicePermissionRequestMode,
  PushEvent,
  RequestDevicePermissionResponse,
  StreamAlertClaim,
  StreamSessionsResponse,
} from '@vibench/http';
import {
  devicePermissionParam,
  requestDevicePermissionBody,
  streamAlertClaimBody,
  streamAlertsBody,
  streamQuerySessionIds,
  streamSessionsBody,
} from './schemas.ts';
import type { AgentPresets } from '../domain/agent-presets.ts';
import type { AgentDirectory } from '../domain/agent-directory.ts';
import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { countUsage, countWrite } from './usage.ts';
import { usagePageBody } from './schemas.ts';
import { tunnelContextOf } from '../relay/ingress.ts';
import { BODY_LIMITS, readBodyBytes, readBodyText } from './body.ts';
import type { CoordinatorService } from '../domain/coordinators.ts';
import type { Updates } from '../domain/updates.ts';
import { readWorkReport } from '../domain/work-report/read.ts';
import { confirmLabels, revokeLabels } from '../domain/work-report/labels.ts';
import type { ReportRewriter } from '../domain/work-report/rewrite.ts';
import type { SessionsApi } from '@vibench/sessions';
import { routePath } from 'hono/route';
import type { StallWatch, Recorder } from '@vibench/perf';
import type { HttpBindings } from '@hono/node-server';
import { coordinatorMcp } from './mcp.ts';
import { issuesOwner } from '../domain/issue-sessions/events.ts';
import { createEventStream, StreamRegistry } from '../relay/streams.ts';
import type { Authenticated } from '../auth/service.ts';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { type ZodType, ZodError, z } from 'zod';
import type { AuthService, UserView } from '../auth/service.ts';
import type { WebEvent, WebEventBus } from '../bus.ts';
import type { Config } from '../config.ts';
import type { TerminalHub, TerminalIdentity } from '../domain/herdr-terminals.ts';
import { monitorHistoryQuery, processEndBody, processEndParams } from './schemas.ts';
import type { MonitorDirectory } from '../domain/monitor.ts';
import {
  herdrTerminalStreamQuery,
  herdrTerminalTextBody,
  herdrTerminalMouseBody,
  herdrTerminalScrollBody,
  herdrTerminalSizeBody,
  herdrTerminalTakeoverBody,
} from './schemas.ts';
import type { HerdrDirectory } from '../domain/herdr.ts';
import type { DeviceService } from '../domain/devices.ts';
import type { AgentVersions } from '../domain/agent-versions.ts';
import type { DeviceChecks } from '../domain/device-checks.ts';
import type { DevicePermissions } from '../domain/device-permissions.ts';
import type { VersionAddress } from '../domain/issue-sessions/issue-items.ts';
import type { IssueService } from '../domain/issue-service.ts';
import type { DeviceFolders } from '../domain/device-folders.ts';
import type { ProjectManagement } from '../domain/project-management.ts';
import type { ProjectService } from '../domain/projects.ts';
import type { IssueSessionService } from '../domain/issue-sessions/service.ts';
import { requireWritable } from '../domain/issue-sessions/guards.ts';
import { withFacts } from '../domain/issue-sessions/facts.ts';
import type { WorktreeService } from '../domain/issue-sessions/worktrees.ts';
import type { PromptService, ReporterSettingsService } from '../domain/prompts.ts';
import type { Reporter } from '../domain/issue-sessions/reporter.ts';
import type { SessionTemplateService } from '../domain/session-templates.ts';
import { AppError, invalidRequest, startErrorOf } from '../errors.ts';
import type { Logger } from '../logger.ts';
import {
  answerBody,
  decideBody,
  createIssueBody,
  createCoordinatorBody,
  saveAgentPresetBody,
  coordinatorLifecycleBody,
  coordinatorMessageBody,
  coordinatorToolDecisionBody,
  coordinatorHandBackBody,
  coordinatorWorkerDisplayBody,
  coordinatorCardsQuery,
  coordinatorQuestionGroupParam,
  coordinatorGroupAnswerBody,
  coordinatorGroupCancelBody,
  coordinatorPresenceBody,
  coordinatorRouterInterruptBody,
  coordinatorRouterModelBody,
  coordinatorRouterThresholdBody,
  coordinatorReadBody,
  coordinatorOrdinalParam,
  coordinatorSearchBody,
  coordinatorThreadQuery,
  coordinatorOverviewQuery,
  autopilotDayBody,
  deputyPreferencesBody,
  deputyPromptBody,
  deputyPassageBody,
  deputyAlwaysBody,
  coordinatorQuestionFeedbackBody,
  coordinatorGuidelinesBody,
  coordinatorSettingsBody,
  coordinatorWorkerItemsQuery,
  itemIdParam,
  itemsQuery,
  loginBody,
  relayJoinBody,
  messageBody,
  compactBody,
  moveIssueBody,
  previewBody,
  deleteProjectBody,
  projectBody,
  updateProjectBody,
  foldersQuery,
  createFolderBody,
  patchDeviceBody,
  openFolderDialogBody,
  resumeBody,
  continueBody,
  reviewBody,
  updateIssueBody,
  updateVersionBody,
} from './schemas.ts';

export interface HttpDeps {
  /** Whether the Server still keeps its doors shut (held.ts). */
  held: () => boolean;
  stalls: StallWatch;
  perf?: Recorder;
  pagePerf?: PageRecords;
  updates: Updates;
  streams?: StreamRegistry;
  /** What the host has stored about its relay membership and identity, for pairing. */
  hostPairing: () => HostPairingState;
  joinRelay: (code: string) => Promise<void>;
  fileServer: FileServer;
  db: Db;
  now: () => Date;
  pairing: PairingService;
  agentPresets: AgentPresets;
  config: Config;
  releasedPrograms: ReleasedPrograms;
  logger: Logger;
  bus: WebEventBus;
  auth: AuthService;
  cliClients: CliClientService;
  localWebOrigin: () => string | null;
  localDeviceId: () => string | null;
  passkeys: PasskeyService;
  push: PushService;
  pageAlerts: PageAlerts;
  coordinatorNotices: CoordinatorNotices;
  devices: DeviceService;
  herdr: HerdrDirectory;
  herdrTerminals: TerminalHub;
  monitor: MonitorDirectory;
  storage: StorageDirectory;
  deviceChecks: DeviceChecks;
  devicePermissions: DevicePermissions;
  deviceAccess: DeviceAccessService;
  agentDirectory: AgentDirectory;
  agentVersions: AgentVersions;
  coordinator: CoordinatorService;
  agentSessions: SessionsApi;
  projects: ProjectService;
  projectManagement: ProjectManagement;
  deviceFolders: DeviceFolders;
  issues: IssueService;
  /** The entries for the user's commands on the Issues' sessions (issue-on-sessions.md 6BC). */
  issueSessions: IssueSessionService;
  worktrees: WorktreeService;
  prompts: PromptService;
  sessionTemplates: SessionTemplateService;
  reporter: Reporter;
  sideAgentSettings: ReporterSettingsService;
  reportRewriter: ReportRewriter;
  followUpAgentSettings: FollowUpAgentSettingsService;
  claudeRuntimeSettings: ClaudeRuntimeSettingsService;
  claudeApiCredentials: ClaudeApiCredentialsService;
  appearanceSettings: AppearanceSettingsService;
  listLayout: ListLayoutService;
  startSettings: StartSettingsService;
  notificationSettings: NotificationSettingsService;
  notificationSounds: NotificationSoundsService;
  setupGuide: SetupGuideService;
}

type Env = {
  Variables: {
    user: UserView;
    authenticated: Authenticated;
    timing?: RequestTiming;
    errorCode?: string;
    reportCoordinator?: string;
    client?: CliClient;
    session?: { projectId: string; author: Extract<IssueCreator, { type: 'agent' }> };
  };
};
type Ctx = Context<Env>;

const COOKIE_NAME = 'vibench_session';
// The hold and version gates and Hono's notFound produce responses without throwing AppError.
const directErrors: Record<number, string> = {
  400: 'invalid_version',
  404: 'not_found',
  428: 'version_required',
  503: 'updating',
};
const LOGIN_PATH = '/api/auth/login';
const ANONYMOUS_PATHS = new Set([
  LOGIN_PATH,
  '/api/auth/methods',
  '/api/auth/passkey/login/options',
  '/api/auth/passkey/login',
  '/api/auth/passkey/link',
  '/api/auth/passkey/register/options',
  '/api/auth/passkey/register',
]);
const VERSION_PATH = '/api/issues/:issueId/items/:itemId/versions/:version';

/** The API for the web. Described in kb/docs/server-api.md; keep the two in step. */
export function createHttpApp(deps: HttpDeps): Hono<Env> {
  const { auth, devices, projects, issues, issueSessions: sessions, worktrees, prompts, sessionTemplates } = deps;
  const app = new Hono<Env>();
  const streams = deps.streams ?? new StreamRegistry();

  function authenticateWeb(c: Ctx, token = getCookie(c, COOKIE_NAME)) {
    const tunnel = tunnelContextOf(c.req.raw);
    // A device channel only takes a passkey login made for this host's current RP and identity; this
    // Mac's own entrance only a password login (security review #12).
    const authenticated = auth.authenticate(
      token,
      tunnel ? { passkey: deps.passkeys.scope(), loginHash: tunnel.loginHash } : { local: true },
    );
    if (!authenticated || !token) throw new AppError(401, 'unauthorized', '请先登录');
    tunnel?.authenticate(authenticated);
    if (authenticated.renewed) {
      setLoginCookie(c, deps.config, token, auth.ttlMs(authenticated.passkeyId !== null));
      streams.renew(authenticated.loginHash, authenticated.expiresAt);
    }
    return authenticated;
  }

  app.onError((error, c) => errorResponse(c, error, deps.logger));
  app.notFound((c) => c.json({ error: { code: 'not_found', message: '接口不存在' } }, 404));

  // Every request's route, without its IDs: for the line of a stall, and of a request through the tunnel.
  app.use('*', async (c, next) => {
    const route = `${c.req.method} ${routePath(c, -1)}`;
    const tunnel = tunnelContextOf(c.req.raw);
    const timing = tunnel?.timing;
    if (timing) timing.route = route;
    const handle = async () => {
      const done = deps.stalls.begin(route, true);
      try {
        await next();
      } finally {
        done();
      }
    };
    const perf = deps.perf;
    if (!perf || route === 'POST /api/perf/page') return handle();
    const request = new RequestTiming(perf.begin('request', route, tunnel ? 't' : 'w'));
    c.set('timing', request);
    const stream = route === 'GET /api/stream' || route === 'GET /api/herdr/terminal/stream';
    const outgoing = (c.env as HttpBindings | undefined)?.outgoing;
    if (timing && !stream) timing.operation = request;
    if (outgoing && !stream) outgoing.once('close', () => request.finish(!outgoing.writableFinished));
    try {
      await request.op.run(handle);
      const status = c.res.status;
      if (status >= 400 && status !== 409) {
        perf.error('HTTP error', {
          operation: route,
          code: c.get('errorCode') ?? directErrors[status],
        });
      }
      const header = request.handledHeader();
      if (
        header &&
        c.get('authenticated') &&
        c.req.path.startsWith('/api/') &&
        !/^\/api\/(?:auth\/passkey|passkey-links|devices\/pairings|relay\/join|cli\/authorizations)(?:\/|$)/.test(
          c.req.path,
        )
      ) {
        c.header('Server-Timing', header);
      }
    } finally {
      if (stream || (!timing && !outgoing)) request.finish(c.req.raw.signal.aborted);
    }
  });

  // Before every route: those of the Dispatcher, the sessions and the downloads come before the /api/* checks below.
  app.use('*', heldGate(deps.held));

  const { confirmations } = deps.coordinator;
  const mcp = coordinatorMcp(
    deps.coordinator.coordinators,
    deps.agentSessions,
    deps.logger,
    deps.stalls,
    confirmations.shutdown.signal,
  );
  // The package's own session (a Coordinator's) by the owner the proxy has of it; any other (an Issue's on either
  // engine, a Reporter's) is the Issues' (issuesOwner).
  const coordinatorSession = (sessionId: string) => {
    const owner = deps.agentSessions.describe(sessionId)?.owner;
    return owner !== undefined && !issuesOwner(owner);
  };
  app.all('/mcp/:coordinatorId/router', (c) => mcp(c.req.raw, c.req.param('coordinatorId'), { who: 'router' }));
  app.all('/mcp/:coordinatorId/worker', (c) =>
    mcp(c.req.raw, c.req.param('coordinatorId'), { who: 'worker', name: c.req.query('name') ?? '' }),
  );

  // Public Dispatcher endpoints live here; C/G add download and install routes beside pair.
  app.post('/dispatcher/pair', async (c) => {
    const body = await readBody(
      c,
      z.object({
        code: z.string().max(100),
        name: z.string().min(1).max(200),
        version: z.string().min(1).max(100),
        os: z.string().min(1).max(100),
        arch: z.string().min(1).max(100),
      }),
    );
    // A dispatcher on this Mac (the installed host's own) is told the loopback address: tunnels have no node request.
    return c.json(deps.pairing.redeem(body, getConnInfo(c).remote.address ?? 'unknown', isLocalRequest(c.env)));
  });

  // Hono answers a HEAD with the GET route's headers; the method lets a download skip its body.
  app.get('/dispatcher/download/:platform', (c) =>
    downloadDispatcher(deps.config, deps.releasedPrograms, requestedPlatform(c.req.param('platform')), c.req.method),
  );
  app.get('/dispatcher/install.sh', () => installDispatcher(deps.config));
  app.get('/cli/download/:platform', (c) =>
    downloadCli(deps.config, deps.releasedPrograms, requestedPlatform(c.req.param('platform')), c.req.method),
  );
  // Session credentials and approved clients share the project-scoped read API.
  app.route('/agent/v1', agentRoutes(deps.config, deps.db, sessions, deps));

  app.get('/healthz', (c) => c.json({ ok: true }));

  const versions = serverVersions(deps.config);
  app.use('/api/*', versionGate(versions));

  // Reject other listeners and mixed credentials before the ordinary cookie / bearer selection.
  app.use('/api/relay/join', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    checkJoinOrigin(c.req.raw);
    await next();
  });

  app.use('/api/*', async (c, next) => {
    const token = getCookie(c, COOKIE_NAME);
    const authorization = c.req.header('Authorization');
    const sessionId = c.req.header('X-Vibench-Session');
    if (token === undefined && sessionId !== undefined) {
      requireDirectCli(c);
      if (
        c.req.method !== 'GET' &&
        /^\/api\/coordinators\/[^/]+\/work-report\/(confirmed|labels|rewrite)$/.test(c.req.path)
      )
        throw new AppError(403, 'session_not_allowed', '只有网页登录后才能修改或确认公开标题');
      if (isReportExport(c.req.method, c.req.path)) {
        const denied = new AppError(403, 'session_not_allowed', '只有 Worker 会话可以导出所属 Coordinator 的工作报告');
        if (c.req.path !== WORKER_EXPORT_PATH) throw denied;
        try {
          const caller = authenticateAgentSession(deps.db, deps.config.agentKey, sessionId, authorization);
          if (caller.kind !== 'worker') throw denied;
          c.set('reportCoordinator', caller.coordinatorId);
        } catch (error) {
          if (error instanceof AppError && error.status === 401) throw denied;
          throw error;
        }
        return next();
      }
      const session = authenticateSession(deps.db, deps.config.agentKey, sessionId, authorization);
      const own = requireIssue(deps.db, session.issueId);
      const author = codingAuthor(session, own);
      if (!author || !isSessionRoute(c.req.method, c.req.path)) throw sessionNotAllowed();
      const user = ownerUser(deps.db);
      if (!user) throw sessionNotAllowed();
      c.set('session', { projectId: own.projectId, author });
      c.set('user', user);
      return next();
    }
    if (token === undefined && authorization?.startsWith('Bearer ')) {
      requireDirectCli(c);
      const { client, user } = deps.cliClients.authenticate(authorization.slice(7));
      const required = cliRoutePermission(c.req.method, c.req.path);
      if (!required || (required === 'write' && client.permission === 'read')) throw clientNotAllowed();
      c.set('client', client);
      c.set('user', user);
      return next();
    }
    // GET /cli/authorizations/token matches the authenticated :code route.
    if (ANONYMOUS_PATHS.has(c.req.path) || isCliAuthorizationRoute(c.req.method, c.req.path)) return next();
    const authenticated = authenticateWeb(c, token);
    c.set('authenticated', authenticated);
    c.set('user', authenticated.user);
    return next();
  });

  const humanWeb = (c: Ctx, login = c.get('authenticated')) =>
    !!login &&
    !login.agentCheck &&
    !c.req.raw.headers.has('authorization') &&
    !c.req.raw.headers.has('x-vibench-session');

  const usageSource = (c: Ctx) => {
    if (c.get('session') || c.get('reportCoordinator')) return 'session';
    if (c.get('client')) return 'client';
    if (c.get('authenticated')?.agentCheck) return 'agent_check';
    return tunnelContextOf(c.req.raw) ? 'hosted' : 'local';
  };
  app.use('/api/*', async (c, next) => {
    await next();
    try {
      countWrite(deps.db, c, usageSource(c));
    } catch {
      // Never fail a completed request or log its details for usage statistics.
    }
  });
  app.post('/api/perf/page', (c) => pagePerformance(c.req.raw, deps.pagePerf, tunnelContextOf(c.req.raw) ? 't' : 'w'));
  app.post('/api/usage/pages', async (c) => {
    const { page, agentCheck } = await readBody(c, usagePageBody);
    try {
      const login = c.get('authenticated');
      countUsage(
        deps.db,
        'page ' + page,
        agentCheck ? 'agent_check' : usageSource(c),
        agentCheck && !login.agentCheck ? login.loginHash : undefined,
      );
    } catch {
      // Do not retry or log lost observations.
    }
    return c.body(null, 204);
  });

  // ---- command-line client login ----

  app.post('/api/cli/authorizations', async (c) => {
    requireDirectCli(c);
    const { name } = await readBody(c, cliRequestBody);
    const request = deps.cliClients.request(name);
    const path = '/account/cli/authorize?code=' + request.userCode;
    const localOrigin = deps.localWebOrigin();
    c.header('Cache-Control', 'no-store');
    return c.json(
      {
        ...request,
        hostedUrl: deps.config.webOrigin ? deps.config.webOrigin + path : null,
        localUrl: localOrigin ? localOrigin + path : null,
      } satisfies CliAuthorizationResponse,
      201,
    );
  });
  app.post('/api/cli/authorizations/token', async (c) => {
    requireDirectCli(c);
    const { deviceCode } = await readBody(c, cliPollBody);
    c.header('Cache-Control', 'no-store');
    return c.json(deps.cliClients.poll(deviceCode));
  });
  app.get('/api/cli/authorizations/:code', (c) => c.json(deps.cliClients.describe(c.req.param('code'))));
  app.post('/api/cli/authorizations/:code/approve', async (c) => {
    verified(c, auth);
    const { permission } = await readBody(c, cliApproveBody);
    return c.json(deps.cliClients.approve(c.req.param('code'), c.get('user').id, permission));
  });
  app.post('/api/cli/authorizations/:code/deny', (c) => c.json(deps.cliClients.deny(c.req.param('code'))));
  app.get('/api/cli/clients', (c) =>
    c.json({ clients: deps.cliClients.list(c.get('user').id) } satisfies CliClientsResponse),
  );
  app.patch('/api/cli/clients/:id', async (c) => {
    const patch = await readBody(c, cliUpdateBody);
    if (patch.permission !== undefined) verified(c, auth);
    return c.json(deps.cliClients.update(c.get('user').id, c.req.param('id'), patch));
  });
  app.delete('/api/cli/clients/:id', (c) => {
    deps.cliClients.revoke(c.get('user').id, c.req.param('id'));
    return c.body(null, 204);
  });
  app.get('/api/cli/whoami', (c) => c.json(requireClient(c)));
  app.post('/api/cli/logout', (c) => {
    deps.cliClients.revoke(c.get('user').id, requireClient(c).id);
    return c.body(null, 204);
  });

  // ---- login ----

  app.post(LOGIN_PATH, async (c) => {
    if (isTunnel(c)) throw new AppError(403, 'password_not_allowed', '经中转连接时只能用通行密钥登录');
    const body = await readBody(c, loginBody);
    const peer = getConnInfo(c).remote.address?.replace(/^::ffff:/i, '');
    const loopback = peer === '::1' || !!peer?.startsWith('127.');
    const { user, token } = await auth.login(body.username, body.password, loopback);
    setLoginCookie(c, deps.config, token, auth.ttlMs(false));
    return c.json({ user });
  });

  app.get('/api/auth/methods', (c) => {
    const tunnel = isTunnel(c);
    return c.json({
      ingress: tunnel ? 'tunnel' : 'local',
      password: !tunnel,
      passkey: tunnel && Boolean(deps.config.webOrigin),
      webOrigin: deps.config.webOrigin ?? null,
      accountMissing: !tunnel && auth.username() === null,
    } satisfies AuthMethods);
  });
  app.post('/api/auth/passkey/login/options', async (c) => {
    requireTunnel(c);
    return c.json(await deps.passkeys.loginOptions(preauthBinding(c, deps.config, 'login')));
  });
  app.post('/api/auth/passkey/login', async (c) => {
    requireTunnel(c);
    requireTunnelLogin(c);
    const { user, token } = await deps.passkeys.login(
      await readBody(c, webAuthnBody),
      getCookie(c, PREAUTH_COOKIE.login) ?? '',
    );
    bindTunnelLogin(c, auth, deps.passkeys, token);
    setLoginCookie(c, deps.config, token, auth.ttlMs(true));
    return c.json({ user });
  });
  app.post('/api/auth/passkey/link', async (c) => {
    requireTunnel(c);
    return c.json(deps.passkeys.linkState((await readBody(c, passkeyLinkBody)).token));
  });
  app.post('/api/auth/passkey/register/options', async (c) => {
    requireTunnel(c);
    return c.json(
      await deps.passkeys.registerOptions(
        (await readBody(c, passkeyLinkBody)).token,
        preauthBinding(c, deps.config, 'register'),
      ),
    );
  });
  app.post('/api/auth/passkey/register', async (c) => {
    requireTunnel(c);
    requireTunnelLogin(c);
    const body = await readBody(c, passkeyRegisterBody);
    const { user, token } = await deps.passkeys.register(
      body.token,
      body.name,
      body.response,
      getCookie(c, PREAUTH_COOKIE.register) ?? '',
    );
    bindTunnelLogin(c, auth, deps.passkeys, token);
    setLoginCookie(c, deps.config, token, auth.ttlMs(true));
    deps.setupGuide.changed();
    return c.json({ user });
  });
  // A passkey login proves its user again before a sensitive operation (security review B-O1).
  app.post('/api/auth/passkey/verify/options', async (c) => {
    requireTunnel(c);
    return c.json(await deps.passkeys.verifyOptions(c.get('authenticated')));
  });
  app.post('/api/auth/passkey/verify', async (c) => {
    requireTunnel(c);
    return c.json(await deps.passkeys.verify(c.get('authenticated'), await readBody(c, webAuthnBody)));
  });
  app.get('/api/push', (c) => c.json(deps.push.settings(c.get('user').id)));
  app.post('/api/push/notices', async (c) => {
    const { endpoint } = await readBody(c, pushNoticesBody);
    return c.json(deps.coordinatorNotices.sentNotices(c.get('user').id, endpoint));
  });
  app.post('/api/push/notices/opened', async (c) => {
    const { endpoint, key } = await readBody(c, pushNoticeOpenedBody);
    deps.coordinatorNotices.openedOnReturn(c.get('user').id, endpoint, key);
    return c.body(null, 204);
  });
  app.post('/api/push/subscriptions', async (c) => {
    const body = await readBody(c, pushSubscribeBody);
    // A new endpoint is a new receiver that outlives the login (decision 46); new keys for one this
    // login's passkey already has are the account page's background reconcile, and receive nothing new.
    const subscription = await deps.push.subscribe(pushOwner(c, deps.passkeys), body, () => verified(c, auth));
    deps.setupGuide.changed();
    return c.json({ subscription });
  });
  app.patch('/api/push/subscriptions/:id', async (c) =>
    c.json({
      subscription: deps.push.rename(c.get('user').id, c.req.param('id'), (await readBody(c, pushRenameBody)).name),
    }),
  );
  app.delete('/api/push/subscriptions/:id', (c) => {
    deps.push.remove(c.get('user').id, c.req.param('id'));
    deps.setupGuide.changed();
    return c.body(null, 204);
  });
  app.post('/api/push/subscriptions/:id/test', async (c) =>
    c.json({ subscription: await deps.push.test(c.get('user').id, c.req.param('id')) }),
  );

  app.get('/api/passkeys', (c) => c.json({ passkeys: deps.passkeys.list() }));
  app.patch('/api/passkeys/:id', async (c) =>
    c.json({ passkey: deps.passkeys.rename(c.req.param('id'), (await readBody(c, passkeyRenameBody)).name) }),
  );
  app.delete('/api/passkeys/:id', (c) => {
    verified(c, auth);
    deps.passkeys.remove(c.req.param('id'));
    deps.setupGuide.changed();
    return c.body(null, 204);
  });
  app.post('/api/passkey-links', (c) => {
    verified(c, auth);
    return c.json(deps.passkeys.createLink());
  });
  app.get('/api/relay/status', (c) => c.json(relayStatusView(deps.hostPairing(), deps.config)));
  const takeJoinAttempt = createJoinLimit(deps.now);
  app.post('/api/relay/join', async (c) => {
    if (c.get('authenticated')?.passkeyId !== null) throw joinFailure('relay_join_forbidden');
    takeJoinAttempt();
    if (
      new URL(c.req.url).search ||
      c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
    )
      throw invalidRequest('请只在 JSON 正文中提交准入码');
    const text = await readBodyText(c.req.raw, 1024);
    const body = relayJoinBody.safeParse(JSON.parse(text));
    if (!body.success) {
      if (body.error.issues.some((issue) => issue.code === 'invalid_format')) throw joinFailure('invite_invalid');
      throw invalidRequest('请只提交准入码');
    }
    try {
      await deps.joinRelay(body.data.code);
      return c.json(relayStatusView(deps.hostPairing(), deps.config));
    } catch (error) {
      throw joinError(error);
    }
  });

  app.post('/api/auth/logout', (c) => {
    // This channel first leaves the registry and lingers for the 204; then the login ends everywhere else.
    tunnelContextOf(c.req.raw)?.logout();
    auth.logout(getCookie(c, COOKIE_NAME));
    deleteCookie(c, COOKIE_NAME, { path: '/' });
    return c.body(null, 204);
  });

  app.get('/api/auth/me', (c) => c.json({ user: c.get('user') }));

  app.get('/api/agent-presets', (c) => c.json(deps.agentPresets.list(c.get('user').id)));
  app.post('/api/agent-presets', async (c) => {
    const body = await readBody(c, saveAgentPresetBody);
    return c.json(deps.agentPresets.save(c.get('user').id, body));
  });
  app.post('/api/agent-presets/:id/use', (c) => c.json(deps.agentPresets.use(c.get('user').id, c.req.param('id'))));
  app.delete('/api/agent-presets/:id', (c) => c.json(deps.agentPresets.remove(c.get('user').id, c.req.param('id'))));
  app.post('/api/agent-presets/:id/restore', (c) =>
    c.json(deps.agentPresets.restore(c.get('user').id, c.req.param('id'))),
  );

  // ---- devices and projects ----

  app.get('/api/devices/:id/coordinator-preference', async (c) =>
    c.json(await deps.coordinator.devicePreference(c.req.param('id'), c.get('user').id)),
  );

  app.get('/api/devices/:id/agents', async (c) =>
    c.json(
      await deps.agentDirectory.list(
        c.req.param('id'),
        c.req.query('refresh') === '1' ? 'live' : 'known',
        c.req.query('projectId'),
        agentQuery.parse(c.req.query('agent')),
        { userId: c.get('user').id, everyProvider: true },
      ),
    ),
  );
  app.get('/api/devices/:id/agents/versions', async (c) => c.json(await deps.agentVersions.list(c.req.param('id'))));
  app.post('/api/devices/:id/agents/:agent/update', (c) => {
    const agent = parse(agentParam, c.req.param('agent'));
    const version = deps.agentVersions.start(c.req.param('id'), agent, c.get('user').id);
    return c.json({ version } satisfies AgentUpdateResponse, 202);
  });
  app.get('/api/devices/:id/folders/places', async (c) =>
    c.json(await deps.deviceFolders.places(c.req.param('id'), isLocalRequest(c.env))),
  );
  app.get('/api/devices/:id/folders', async (c) => {
    const { path, hidden } = parse(foldersQuery, c.req.query());
    return c.json(await deps.deviceFolders.list(c.req.param('id'), path, hidden === '1'));
  });
  app.get('/api/devices/:id/folders/check', async (c) => {
    const { path } = parse(foldersQuery, c.req.query());
    return c.json(await deps.deviceFolders.check(c.req.param('id'), path));
  });
  app.post('/api/devices/:id/folders', async (c) =>
    c.json(await deps.deviceFolders.create(c.req.param('id'), await readBody(c, createFolderBody)), 201),
  );
  app.post('/api/devices/:id/folders/dialog', async (c) => {
    const input = await readBody(c, openFolderDialogBody);
    return c.json(await deps.deviceFolders.openDialog(c.req.param('id'), input, isLocalRequest(c.env)), 202);
  });
  app.get('/api/devices/:id/folders/dialog/:dialogId', (c) =>
    c.json(deps.deviceFolders.dialog(c.req.param('id'), c.req.param('dialogId'))),
  );
  app.delete('/api/devices/:id/folders/dialog/:dialogId', async (c) => {
    await deps.deviceFolders.closeDialog(c.req.param('id'), c.req.param('dialogId'));
    return c.body(null, 204);
  });
  app.get('/api/devices/pairings/:id', (c) => c.json(deps.pairing.status(c.req.param('id'))));
  app.post('/api/devices/pairings', async (c) => {
    verified(c, auth);
    const body = await readBody(c, z.object({ name: z.string().min(1).max(200).optional() }));
    return c.json(deps.pairing.createCode(body.name), 201);
  });
  app.patch('/api/devices/:id', async (c) => {
    const body = await readBody(c, patchDeviceBody);
    return c.json({ device: await devices.patch(c.req.param('id'), body) });
  });
  app.delete('/api/devices/:id', async (c) => {
    await devices.remove(c.req.param('id'));
    return c.body(null, 204);
  });
  app.put('/api/devices/:subId/access/:masterId', async (c) => {
    verified(c, auth);
    return c.json({ device: await deps.deviceAccess.authorize(c.req.param('subId'), c.req.param('masterId')) });
  });
  app.delete('/api/devices/:subId/access/:masterId', async (c) => {
    await deps.deviceAccess.revoke(c.req.param('subId'), c.req.param('masterId'));
    return c.body(null, 204);
  });
  app.get('/api/herdr', (c) => c.json({ devices: deps.herdr.list() }));

  app.get('/api/herdr/terminal/stream', (c) => {
    const query = parse(herdrTerminalStreamQuery, c.req.query());
    const identity = terminalIdentity(c);
    const joined = deps.herdrTerminals.join(identity, query.device, query.pane, { cols: query.cols, rows: query.rows });
    let subscribed = false;
    const body = createEventStream({
      ready: { type: 'ready', versions, ...joined } satisfies import('@vibench/http').HerdrTerminalEvent,
      signal: c.req.raw.signal,
      pingMs: 15_000,
      registry: streams,
      budget: tunnelContextOf(c.req.raw)?.budget,
      identity: c.get('authenticated'),
      subscribe: (send) => {
        subscribed = true;
        return deps.herdrTerminals.subscribe(identity, joined.viewerId, send);
      },
    });
    // Aborted requests or exhausted channel budgets can fail before subscribe is called.
    if (!subscribed) deps.herdrTerminals.leave(identity, joined.viewerId, { immediate: true });
    return new Response(body, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
    });
  });
  app.post('/api/herdr/terminal/:viewerId/input', async (c) => {
    const body = await readBody(c, herdrTerminalTextBody);
    await deps.herdrTerminals.input(terminalIdentity(c), c.req.param('viewerId'), body);
    return c.body(null, 204);
  });
  app.post('/api/herdr/terminal/:viewerId/mouse', async (c) => {
    const body = await readBody(c, herdrTerminalMouseBody);
    await deps.herdrTerminals.mouse(terminalIdentity(c), c.req.param('viewerId'), body);
    return c.body(null, 204);
  });
  app.post('/api/herdr/terminal/:viewerId/scroll', async (c) => {
    const body = await readBody(c, herdrTerminalScrollBody);
    await deps.herdrTerminals.scroll(terminalIdentity(c), c.req.param('viewerId'), body);
    return c.body(null, 204);
  });
  app.post('/api/herdr/terminal/:viewerId/size', async (c) => {
    const body = await readBody(c, herdrTerminalSizeBody);
    await deps.herdrTerminals.size(terminalIdentity(c), c.req.param('viewerId'), body);
    return c.body(null, 204);
  });
  app.post('/api/herdr/terminal/:viewerId/takeover', async (c) => {
    await readBody(c, herdrTerminalTakeoverBody);
    await deps.herdrTerminals.takeover(terminalIdentity(c), c.req.param('viewerId'));
    return c.body(null, 204);
  });
  app.delete('/api/herdr/terminal/:viewerId', (c) => {
    deps.herdrTerminals.leave(terminalIdentity(c), c.req.param('viewerId'), { immediate: true });
    return c.body(null, 204);
  });
  app.get('/api/storage', (c) => c.json(deps.storage.view()));
  app.post('/api/storage/:deviceId/measure', (c) =>
    c.json(deps.storage.measure(devices.get(c.req.param('deviceId')).id), 202),
  );
  app.get('/api/update', (c) => c.json(deps.updates.view()));
  app.post('/api/update/check', async (c) => c.json(await deps.updates.check()));
  app.post('/api/update/download', async (c) => {
    const { version } = await readBody(c, updateVersionBody);
    return c.json(await deps.updates.download(version), 202);
  });
  app.post('/api/update/restart', async (c) => {
    const { version } = await readBody(c, updateVersionBody);
    return c.json(await deps.updates.restart(version), 202);
  });
  app.post('/api/update/cancel', async (c) => c.json(await deps.updates.cancel()));
  app.get('/api/devices', (c) => c.json({ devices: devices.list() }));
  app.get('/api/devices/:id', (c) => c.json({ device: deps.deviceChecks.detail(c.req.param('id')) }));
  app.post('/api/devices/:id/check', async (c) => {
    await deps.deviceChecks.run(c.req.param('id'));
    return c.json({ device: deps.deviceChecks.detail(c.req.param('id')) });
  });
  app.post('/api/devices/:id/permissions/check', async (c) => {
    await deps.devicePermissions.run(c.req.param('id'));
    return c.json({ device: deps.deviceChecks.detail(c.req.param('id')) });
  });
  app.post('/api/devices/:id/permissions/:permission/request', async (c) => {
    const id = c.req.param('id');
    const permission = parse(devicePermissionParam, c.req.param('permission'));
    const { mode } = await readBody(c, requestDevicePermissionBody);
    return c.json(await requestDevicePermission(deps.devicePermissions, id, permission, mode));
  });
  // The device page's processes and charts, polled (kb/docs/server-api.md「设备的进程与资源」).
  app.get('/api/devices/:id/monitor', (c) => {
    const id = devices.get(c.req.param('id')).id;
    return c.json({ monitor: deps.monitor.view(id) });
  });
  app.get('/api/devices/:id/monitor/history', (c) => {
    const { range } = parse(monitorHistoryQuery, c.req.query());
    const id = devices.get(c.req.param('id')).id;
    return c.json(deps.monitor.history(id, range));
  });
  app.post('/api/devices/:id/processes/:pid/end', async (c) => {
    const { pid } = parse(processEndParams, { pid: c.req.param('pid') });
    const { startedAt } = await readBody(c, processEndBody);
    const id = devices.get(c.req.param('id')).id;
    await deps.monitor.end(id, pid, startedAt);
    return c.body(null, 204);
  });

  // Deck is Web-only. The CLI and session allowlists above do not grant any of these routes.
  const failureCap = deps.config.coordinatorLimits?.workerFailureCap;
  app.get('/api/deck/projects', (c) => {
    parse(deckProjectsQuery, c.req.query());
    return c.json(deckProjects(deps.db, deps.now()));
  });
  app.get('/api/deck/issues', (c) =>
    c.json(deckIssues(deps.db, parse(deckIssuesQuery, c.req.query()), deps.now(), failureCap)),
  );
  app.get('/api/deck/issues/:id', (c) =>
    c.json(deckIssue(deps.db, c.req.param('id'), parse(deckIssueQuery, c.req.query()), deps.now(), failureCap)),
  );
  app.get('/api/deck/project-list', (c) => c.json(deps.projectManagement.list()));
  app.get('/api/deck/coordinators', (c) => {
    const query = parse(deckScopeQuery, c.req.query());
    const deck = deckCoordinators(deps.db, query, deps.now(), failureCap, c.get('user').id);
    if (humanWeb(c)) deck.rows = deck.rows.map((row) => confirmations.onDeck(row));
    return c.json(deck);
  });
  app.get('/api/deck/attention', (c) =>
    c.json(deckAttention(deps.db, parse(deckScopeQuery, c.req.query()), deps.now())),
  );
  // The account's pinned Coordinators and the order of its Projects; every save is pushed as deck.layout.updated.
  app.get('/api/deck/layout', (c) => c.json(deps.listLayout.get(c.get('user').id)));
  app.put('/api/deck/layout', async (c) => {
    const input = await readBody(c, saveDeckLayoutBody);
    return c.json(deps.listLayout.save(c.get('user').id, input));
  });
  app.get('/api/deck/issue-events', (c) =>
    c.json(deckIssueEvents(deps.db, parse(deckScopeQuery, c.req.query()), deps.now())),
  );
  app.get('/api/deck/stats', (c) => c.json(deckStats(deps.db, parse(deckScopeQuery, c.req.query()), deps.now())));

  function writeDeckIssue(write: (tx: Tx) => ReturnType<typeof createDeckIssue>) {
    const { issue, events } = deps.db.transaction(write);
    deps.bus.publish(events);
    return issue;
  }

  app.get('/api/deck/preference', async (c) => {
    const { projectId } = parse(deckPreferenceQuery, c.req.query());
    return c.json(await deps.coordinator.previewPreference(projectId, c.get('user').id));
  });
  app.post('/api/deck/issues', async (c) => {
    const input = await readBody(c, deckCreateIssueBody);
    return c.json(
      writeDeckIssue((tx) => createDeckIssue(tx, input, c.get('user').id, deps.now())),
      201,
    );
  });
  app.patch('/api/deck/issues/:id', async (c) => {
    const id = c.req.param('id');
    const input = await readBody(c, deckUpdateIssueBody);
    return c.json(writeDeckIssue((tx) => updateDeckIssue(tx, id, input, c.get('user').id, deps.now())));
  });
  app.put('/api/deck/issues/:id/planned', async (c) => {
    const id = c.req.param('id');
    const input = await readBody(c, deckPlannedBody);
    return c.json(writeDeckIssue((tx) => setDeckPlanned(tx, id, input, deps.now())));
  });
  app.put('/api/deck/issues/:id/state', async (c) => {
    const id = c.req.param('id');
    const input = await readBody(c, deckStateBody);
    return c.json(writeDeckIssue((tx) => setDeckState(tx, id, input, deps.now(), sessions.isAdmitting)));
  });
  app.get('/api/deck/start-settings', (c) => c.json(deps.startSettings.get(c.get('user').id)));
  app.put('/api/deck/start-settings', async (c) => {
    const settings = await readBody(c, startSettingsBody);
    return c.json(deps.startSettings.save(c.get('user').id, settings));
  });

  app.post('/api/deck/start', async (c) => {
    const input = await readBody(c, deckStartBody);
    return c.json(await deps.coordinator.startDeck(input, c.get('user').id), 201);
  });

  app.get('/api/coordinators', (c) => {
    const list = deps.coordinator.list(c.get('user').id);
    if (humanWeb(c)) list.coordinators = list.coordinators.map((row) => confirmations.withCount(row));
    return c.json(list);
  });
  app.post('/api/coordinators', async (c) => {
    const { projectId, provider, ...options } = await readBody(c, createCoordinatorBody);
    const id = await deps.coordinator.create(projectId, c.get('user').id, provider ?? undefined, options);
    return c.json(deps.coordinator.detail(id, c.get('user').id), 201);
  });
  app.get('/api/coordinators/:id', (c) => {
    const { have } = parse(coordinatorOverviewQuery, c.req.query());
    c.header('Cache-Control', 'no-store');
    return c.json(deps.coordinator.overview(c.req.param('id'), c.get('user').id, have, humanWeb(c)));
  });
  app.post('/api/coordinators/:id/tool-confirmations/:key', async (c) => {
    const forbidden = new AppError(403, 'tool_confirmation_forbidden', '请在已登录的网页上亲自确认');
    const origin = c.req.header('origin');
    const site = c.req.header('sec-fetch-site');
    const expected = tunnelContextOf(c.req.raw)
      ? deps.config.webOrigin
      : (webRequestOrigin(c.req.raw) ?? (isHttps(c) ? 'https://' : 'http://') + c.req.header('host'));
    if (!humanWeb(c) || !origin || origin !== expected || (site && site !== 'same-origin')) throw forbidden;
    const { decision }: CoordinatorToolDecisionInput = await readBody(c, coordinatorToolDecisionBody);
    if (!humanWeb(c, authenticateWeb(c))) throw forbidden;
    if (!confirmations.decide(c.req.param('id'), c.req.param('key'), decision))
      throw new AppError(409, 'tool_confirmation_expired', '确认已失效，请查看最新结果');
    return c.json({ ok: true } satisfies CoordinatorToolDecisionResponse);
  });
  app.get('/api/coordinators/:id/work-report', (c) =>
    c.json(readWorkReport(deps.db, deps.coordinator.coordinators, c.req.param('id'))),
  );
  app.get('/api/coordinators/:id/work-report/export', async (c) => {
    const internal = c.req.queries('internal');
    if (internal && (internal.length !== 1 || internal[0] !== '1'))
      throw invalidRequest('internal 只能指定一次，值为 1');
    const id = c.get('reportCoordinator') ?? c.req.param('id');
    return c.json(await exportWorkReport(deps, id, { internal: !!internal, html: c.req.query('html') !== '0' }));
  });
  app.get('/api/coordinators/:id/work-report/commits', async (c) =>
    c.json(await deps.coordinator.workReportCommits(c.req.param('id'))),
  );
  app.post('/api/coordinators/:id/work-report/rewrite', async (c) =>
    c.json(await deps.reportRewriter.start(c.req.param('id'), c.get('user').id)),
  );
  app.put('/api/coordinators/:id/work-report/confirmed', async (c) => {
    const id = c.req.param('id');
    const input = await readBody(c, confirmReportLabelsBody);
    return c.json(
      deps.db.transaction((tx) => {
        const data = readWorkReport(tx, deps.coordinator.coordinators, id);
        return confirmLabels(tx, id, data, input, deps.now().toISOString());
      }),
    );
  });
  app.delete('/api/coordinators/:id/work-report/confirmed', (c) => {
    const id = c.req.param('id');
    return c.json(
      deps.db.transaction((tx) => {
        const { report } = readWorkReport(tx, deps.coordinator.coordinators, id);
        return revokeLabels(tx, id, report);
      }),
    );
  });
  app.put('/api/coordinators/:id/work-report/labels', async (c) =>
    c.json(deps.reportRewriter.save(c.req.param('id'), await readBody(c, saveReportLabelsBody))),
  );
  app.get('/api/coordinators/:id/tasks/:n', (c) => {
    const n = parse(coordinatorOrdinalParam, c.req.param('n'));
    return c.json(deps.coordinator.task(c.req.param('id'), n));
  });
  app.get('/api/coordinators/:id/question-groups/:group', (c) => {
    const group = parse(coordinatorQuestionGroupParam, c.req.param('group'));
    return c.json(deps.coordinator.questionGroup(c.req.param('id'), group));
  });
  app.post('/api/coordinators/:id/questions/:group/look', (c) => {
    const group = parse(coordinatorQuestionGroupParam, c.req.param('group'));
    return c.json(deps.coordinator.lookAtQuestions(c.req.param('id'), group));
  });
  app.post('/api/coordinators/:id/questions/:n/shown', (c) => {
    const n = parse(coordinatorQuestionGroupParam, c.req.param('n'));
    return c.json(deps.coordinator.showQuestion(c.req.param('id'), n));
  });
  app.patch('/api/coordinators/:id/questions/:n/feedback', async (c) => {
    const n = parse(coordinatorQuestionGroupParam, c.req.param('n'));
    const input = await readBody(c, coordinatorQuestionFeedbackBody);
    return c.json(deps.coordinator.setQuestionFeedback(c.req.param('id'), n, input));
  });
  app.get('/api/coordinators/:id/cards', (c) => {
    const { kind } = parse(coordinatorCardsQuery, c.req.query());
    return c.json(deps.coordinator.cards(c.req.param('id'), kind));
  });
  app.get('/api/autopilot', (c) => c.json(deps.coordinator.autopilot()));
  app.put('/api/autopilot/day', async (c) => {
    const input = await readBody(c, autopilotDayBody);
    return c.json(deps.coordinator.setAutopilotDay(input));
  });
  app.put('/api/autopilot/preferences', async (c) => {
    const input = await readBody(c, deputyPreferencesBody);
    return c.json(deps.coordinator.setDeputyPreferences(input));
  });
  app.get('/api/autopilot/prompt', (c) => c.json(deps.coordinator.deputyPrompt()));
  app.put('/api/autopilot/prompt', async (c) => {
    const input = await readBody(c, deputyPromptBody);
    return c.json(deps.coordinator.setDeputyPrompt(input));
  });
  app.put('/api/autopilot/always', async (c) => {
    const input = await readBody(c, deputyAlwaysBody);
    return c.json(deps.coordinator.setDeputyAlways(input));
  });
  app.get('/api/autopilot/accuracy', (c) => c.json(deps.coordinator.deputyAccuracy()));
  app.post('/api/autopilot/preferences/passages', async (c) => {
    const input = await readBody(c, deputyPassageBody);
    return c.json(deps.coordinator.addDeputyPassage(input));
  });
  app.delete('/api/autopilot/preferences/passages/:version', (c) => {
    const version = parse(coordinatorQuestionGroupParam, c.req.param('version'));
    deps.coordinator.removeDeputyPassage(version);
    return c.body(null, 204);
  });
  app.patch('/api/coordinators/:id', async (c) => {
    const input = await readBody(c, coordinatorSettingsBody);
    return c.json(deps.coordinator.update(c.req.param('id'), input, c.get('user').id));
  });
  app.put('/api/coordinators/:id/guidelines', async (c) => {
    const input = await readBody(c, coordinatorGuidelinesBody);
    return c.json(deps.coordinator.setGuidelines(c.req.param('id'), input, c.get('user').id));
  });
  app.put('/api/coordinators/:id/presence', async (c) => {
    const { idleMs } = await readBody(c, coordinatorPresenceBody);
    deps.coordinator.markActive(c.req.param('id'), c.get('user').id, idleMs);
    return c.json({});
  });

  app.put('/api/coordinators/:id/read', async (c) => {
    const { seq } = await readBody(c, coordinatorReadBody);
    return c.json(deps.coordinator.markRead(c.req.param('id'), c.get('user').id, seq));
  });
  app.put('/api/coordinators/:id/deputy-seen', async (c) => {
    const { seq } = await readBody(c, coordinatorReadBody);
    return c.json(deps.coordinator.markDeputySeen(c.req.param('id'), c.get('user').id, seq));
  });
  app.post('/api/coordinators/:id/preference/reload', async (c) => {
    await readBody(c, coordinatorLifecycleBody);
    return c.json(await deps.coordinator.reloadPreference(c.req.param('id'), c.get('user').id));
  });
  app.post('/api/coordinators/:id/end', async (c) => {
    await readBody(c, coordinatorLifecycleBody);
    return c.json(deps.coordinator.lifecycle(c.req.param('id'), 'end', c.get('user').id));
  });
  app.post('/api/coordinators/:id/reopen', async (c) => {
    await readBody(c, coordinatorLifecycleBody);
    return c.json(await deps.coordinator.reopen(c.req.param('id'), c.get('user').id));
  });
  app.post('/api/coordinators/:id/question-groups/:group/cancel', async (c) => {
    const group = parse(coordinatorQuestionGroupParam, c.req.param('group'));
    const input = await readBody(c, coordinatorGroupCancelBody);
    return c.json(deps.coordinator.cancelQuestions(c.req.param('id'), group, input));
  });
  app.post('/api/coordinators/:id/question-groups/:group/answer', async (c) => {
    const group = parse(coordinatorQuestionGroupParam, c.req.param('group'));
    const input = await readBody(c, coordinatorGroupAnswerBody);
    return c.json(deps.coordinator.answerGroup(c.req.param('id'), group, input, c.get('user').id));
  });
  app.post('/api/coordinators/:id/messages', async (c) => {
    const input = await readBody(c, coordinatorMessageBody);
    const id = c.req.param('id');
    await deps.coordinator.prepareSay(id, input);
    return c.json(deps.coordinator.say(id, input, c.get('user').id), 201);
  });
  app.post('/api/coordinators/:id/messages/:seq/cancel', async (c) => {
    const seq = parse(coordinatorOrdinalParam, c.req.param('seq'));
    await readBody(c, coordinatorLifecycleBody);
    return c.json(deps.coordinator.cancelMessage(c.req.param('id'), seq));
  });
  const contextQuery = z
    .object({
      before: z.string().max(200).optional(),
      after: z.string().max(200).optional(),
      around: z
        .string()
        .regex(/^(system|attempt|[irtu]\d+|e\d+-\d+)$/)
        .optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    })
    .strict()
    .refine((q) => [q.before, q.after, q.around].filter((x) => x !== undefined).length <= 1);
  const recordQuery = z.object({ cursor: z.coerce.number().int().nonnegative().optional() }).strict();
  const contextSearch = z
    .object({
      sid: z.string().min(1),
      before: z.string().max(200).optional(),
      query: z.string().max(256),
      briefOnly: z.boolean().optional(),
    })
    .strict();
  app.use('/api/coordinators/:id/context/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!c.get('authenticated')) throw new AppError(403, 'session_not_allowed', '需要网页登录');
    await next();
  });
  app.get('/api/coordinators/:id/context', (c) => c.json(deps.coordinator.context(c.req.param('id')).directory()));
  app.get('/api/coordinators/:id/context/sessions/:sid', async (c) => {
    const q = parse(contextQuery, c.req.query());
    return c.json(await deps.coordinator.context(c.req.param('id')).page(c.req.param('sid'), q));
  });
  app.get('/api/coordinators/:id/context/sessions/:sid/makeup', async (c) =>
    c.json(await deps.coordinator.context(c.req.param('id')).makeup(c.req.param('sid'))),
  );
  app.get('/api/coordinators/:id/context/sessions/:sid/records/:key', async (c) => {
    const q = parse(recordQuery, c.req.query());
    return c.json(
      await deps.coordinator.context(c.req.param('id')).record(c.req.param('sid'), c.req.param('key'), q.cursor),
    );
  });
  app.get('/api/coordinators/:id/context/calls/:seq', (c) => {
    const seq = parse(coordinatorOrdinalParam, c.req.param('seq'));
    return c.json(deps.coordinator.context(c.req.param('id')).call(seq));
  });
  app.post('/api/coordinators/:id/context/search', async (c) => {
    const input = await readBody(c, contextSearch);
    return c.json(await deps.coordinator.context(c.req.param('id')).page(input.sid, input));
  });
  app.get('/api/coordinators/:id/thread', (c) => {
    const page = parse(coordinatorThreadQuery, c.req.query());
    return c.json(deps.coordinator.thread(c.req.param('id'), page));
  });
  app.get('/api/coordinators/:id/thread/:seq', (c) => {
    const seq = parse(coordinatorOrdinalParam, c.req.param('seq'));
    return c.json(deps.coordinator.entry(c.req.param('id'), seq));
  });
  app.post('/api/coordinators/:id/search', async (c) => {
    const input = await readBody(c, coordinatorSearchBody);
    return c.json(await deps.coordinator.search(c.req.param('id'), input));
  });
  app.get('/api/coordinators/:id/blocks/:n', (c) => {
    const n = parse(coordinatorOrdinalParam, c.req.param('n'));
    return c.json(deps.coordinator.block(c.req.param('id'), n));
  });
  app.get('/api/coordinators/:id/workers/:name/items', (c) => {
    const page = parse(coordinatorWorkerItemsQuery, c.req.query());
    return c.json(deps.coordinator.workerItems(c.req.param('id'), c.req.param('name'), page));
  });
  app.get('/api/coordinators/:id/artifacts/:key/annotations', (c) =>
    c.json(deps.coordinator.artifactAnnotations(c.req.param('id'), c.req.param('key'))),
  );
  app.get('/api/coordinators/:id/artifacts/:key/page', (c) =>
    c.json(deps.coordinator.artifactPage(c.req.param('id'), c.req.param('key'))),
  );
  app.put('/api/coordinators/:id/artifacts/:n/versions/:version/opened', (c) => {
    const n = parse(coordinatorOrdinalParam, c.req.param('n'));
    const version = parse(coordinatorOrdinalParam, c.req.param('version'));
    deps.coordinator.markArtifactOpened(c.req.param('id'), n, version);
    return c.json({});
  });
  // A relative path is only a key in this version's saved tree, never a path on a device.
  app.get('/api/coordinators/:id/artifacts/:key/tree/:path{.+}', (c) =>
    deps.fileServer.serveFile(
      deps.coordinator.artifactFile(c.req.param('id'), c.req.param('key'), c.req.param('path')),
      {
        range: c.req.header('Range'),
        ifNoneMatch: c.req.header('If-None-Match'),
        view: parse(fileQuery, c.req.query()).view,
      },
    ),
  );
  app.get('/api/coordinators/:id/files/:fileId', (c) =>
    deps.fileServer.serveFile(deps.coordinator.file(c.req.param('id'), c.req.param('fileId')), {
      range: c.req.header('Range'),
      ifNoneMatch: c.req.header('If-None-Match'),
      view: parse(fileQuery, c.req.query()).view,
    }),
  );
  app.get('/api/coordinators/:id/reply-files/:n', (c) =>
    deps.fileServer.serveFile(
      deps.coordinator.replyFile(c.req.param('id'), parse(coordinatorOrdinalParam, c.req.param('n'))),
      {
        range: c.req.header('Range'),
        ifNoneMatch: c.req.header('If-None-Match'),
        view: parse(fileQuery, c.req.query()).view,
      },
    ),
  );
  app.get('/api/coordinators/:id/reply-files/:n/state', async (c) =>
    c.json(
      await deps.fileServer.deviceState(
        deps.coordinator.replyFile(c.req.param('id'), parse(coordinatorOrdinalParam, c.req.param('n'))),
      ),
    ),
  );
  app.post('/api/coordinators/:id/router/retry', (c) =>
    c.json(deps.coordinator.retry(c.req.param('id'), c.get('user').id)),
  );
  app.post('/api/coordinators/:id/router/interrupt', async (c) => {
    const { batch } = await readBody(c, coordinatorRouterInterruptBody);
    return c.json(deps.coordinator.interruptRouter(c.req.param('id'), batch, c.get('user').id));
  });
  app.post('/api/coordinators/:id/router/switch-model', async (c) => {
    const input = await readBody(c, coordinatorRouterModelBody);
    return c.json(await deps.coordinator.switchRouterModel(c.req.param('id'), input, c.get('user').id));
  });
  app.post('/api/coordinators/:id/router/switch-session', (c) =>
    c.json(deps.coordinator.switchRouterSession(c.req.param('id'), c.get('user').id)),
  );
  app.post('/api/coordinators/:id/router/switch-threshold', async (c) => {
    const input = await readBody(c, coordinatorRouterThresholdBody);
    return c.json(deps.coordinator.setRouterSwitchThreshold(c.req.param('id'), input, c.get('user').id));
  });
  app.patch('/api/coordinators/:id/workers/:name', async (c) => {
    const input = await readBody(c, coordinatorWorkerDisplayBody);
    return c.json(deps.coordinator.setWorkerDisplay(c.req.param('id'), c.req.param('name'), input));
  });
  app.post('/api/coordinators/:id/workers/:name/interrupt', (c) =>
    c.json(deps.coordinator.interruptWorker(c.req.param('id'), c.req.param('name'))),
  );
  app.post('/api/coordinators/:id/workers/:name/archive', (c) =>
    c.json(deps.coordinator.archiveWorker(c.req.param('id'), c.req.param('name'))),
  );
  app.post('/api/coordinators/:id/workers/:name/take-over', (c) =>
    c.json(deps.coordinator.takeOver(c.req.param('id'), c.req.param('name'))),
  );
  app.post('/api/coordinators/:id/workers/:name/hand-back', async (c) => {
    const { summary } = await readBody(c, coordinatorHandBackBody);
    return c.json(deps.coordinator.handBack(c.req.param('id'), c.req.param('name'), summary));
  });
  app.post('/api/coordinators/:id/workers/:name/switch-session', (c) =>
    c.json(deps.coordinator.switchWorkerSession(c.req.param('id'), c.req.param('name'), c.get('user').id)),
  );

  app.get('/api/projects', (c) => c.json({ projects: projects.listSummaries() }));

  app.post('/api/projects', async (c) => {
    const added = await projects.add(await readBody(c, projectBody));
    deps.bus.publish([{ type: 'deck.changed', projectId: added.project.id }]);
    return added.restored ? c.json(added, 200) : c.json(added, 201);
  });

  app.get('/api/projects/:projectId/details', (c) =>
    c.json(deps.projectManagement.details(c.req.param('projectId'))),
  );

  app.patch('/api/projects/:projectId', async (c) => {
    const body = await readBody(c, updateProjectBody);
    const id = c.req.param('projectId');
    const { projectManagement } = deps;
    return c.json({
      project: 'name' in body ? projectManagement.rename(id, body.name) : await projectManagement.move(id, body.path),
    });
  });

  app.delete('/api/projects/:projectId', async (c) => {
    const seen = await readBody(c, deleteProjectBody);
    return c.json(deps.projectManagement.remove(c.req.param('projectId'), seen));
  });

  app.post('/api/projects/:projectId/restore', (c) =>
    c.json({ project: deps.projectManagement.restore(c.req.param('projectId')) }),
  );

  app.get('/api/projects/:projectId', async (c) => {
    const id = c.req.param('projectId');
    const project = c.req.query('refreshGit') === '1' ? await projects.refreshGit(id) : projects.get(id);
    return c.json({ project });
  });

  app.get('/api/projects/:projectId/categories', (c) =>
    c.json({ categories: projects.listCategories(c.req.param('projectId')) }),
  );

  // ---- issues ----

  app.get('/api/projects/:projectId/issues', (c) => {
    return c.json({ issues: issues.listByProject(c.req.param('projectId')) });
  });

  // For a page that shows references to Issues: 1/15 of the list above on the largest project.
  app.get('/api/projects/:projectId/issues/refs', (c) =>
    c.json({ issues: issues.listRefs(c.req.param('projectId')) } satisfies IssueRefsResponse),
  );

  app.post('/api/projects/:projectId/issues', async (c) => {
    const { start, ...input } = await readBody(c, createIssueBody);
    const requested = c.req.param('projectId');
    const client = c.get('client');
    const session = c.get('session');
    // Session credentials know their project. Existing session environments do not carry a project ID.
    const projectId = session && requested === 'current' ? session.projectId : requested;
    if (session && (session.projectId !== projectId || start)) throw sessionNotAllowed();
    if (start && client && client.permission !== 'start')
      throw clientNotAllowed('命令行客户端缺少启动权限，请在账号页修改');
    const initiator = client && clientAuthor(client);
    const draft = issues.createDraft(projectId, input, c.get('user').id, initiator ?? session?.author);
    if (!start) return c.json({ issue: draft, startError: null }, 201);
    try {
      return c.json(await sessions.startIssue(draft.id, c.get('user').id, { by: initiator }), 201);
    } catch (error) {
      if (!client || !(error instanceof AppError)) throw error;
      return c.json({ issue: issues.get(draft.id), startError: startErrorOf(error) }, 201);
    }
  });

  // An attachment's bytes as the body, its name and an image's size in the query: a multipart boundary
  // would not survive the device tunnel, which passes only a few headers on.
  app.post('/api/attachments', async (c) => {
    const timing = c.get('timing');
    if (tunnelContextOf(c.req.raw)?.timing) timing?.waitForBody();
    else timing?.firstByte();
    const bytes = await readBodyBytes(c.req.raw, BODY_LIMITS.authenticated);
    timing?.received(bytes.length);
    const save = () =>
      issues.uploadAttachment({
        ownerId: c.get('client')?.id ?? c.get('session')?.author.sessionId ?? c.get('user').id,
        ...uploadQuery(c.req.query('name'), c.req.query('width'), c.req.query('height')),
        bytes,
      });
    const upload = timing ? timing.save(save) : save();
    return c.json({ upload }, 201);
  });

  app.get('/api/issue-choices', (c) => c.json(issues.choices(c.get('user').id)));

  app.post('/api/issues/preview', async (c) => {
    return c.json(issues.preview(c.get('user').id, await readBody(c, previewBody)));
  });

  app.get('/api/issues/:issueId', (c) => c.json({ issue: issues.get(c.req.param('issueId')) }));
  app.get('/api/workbench', (c) => c.json(issues.listWorkbench()));
  app.get('/api/issues/:issueId/activities', (c) =>
    c.json({ activities: issues.listActivities(c.req.param('issueId')) }),
  );
  app.post('/api/issues/:issueId/comments', async (c) => {
    const issueId = c.req.param('issueId');
    const { text } = await readBody(c, issueCommentBody);
    return c.json({ activity: issues.addComment(issueId, text) } satisfies IssueCommentResponse, 201);
  });
  app.post('/api/issues/:issueId/accept', async (c) =>
    c.json({
      issue: await sessions.endIssue(c.req.param('issueId'), 'done', c.get('user').id, await readBody(c, endIssueBody)),
    }),
  );
  app.post('/api/issues/:issueId/cancel', async (c) =>
    c.json({
      issue: await sessions.endIssue(
        c.req.param('issueId'),
        'cancelled',
        c.get('user').id,
        await readBody(c, cancelIssueBody),
      ),
    }),
  );
  app.post('/api/issues/:issueId/reopen', async (c) =>
    c.json({ issue: await sessions.reopenIssue(c.req.param('issueId')) }),
  );
  app.post('/api/issues/:issueId/shelve', async (c) =>
    c.json({ issue: issues.shelve(c.req.param('issueId'), await readBody(c, shelveIssueBody)) }),
  );
  app.post('/api/issues/:issueId/worktree', async (c) =>
    c.json({ issue: await sessions.switchToWorktree(c.req.param('issueId'), await readBody(c, switchToWorktreeBody)) }),
  );
  app.post('/api/issues/:issueId/worktree/refresh', async (c) =>
    c.json({ issue: await worktrees.refresh(c.req.param('issueId')) }),
  );
  app.post('/api/issues/:issueId/worktree/fast-forward', async (c) =>
    c.json({ issue: await sessions.fastForwardWorktree(c.req.param('issueId')) }),
  );
  app.post('/api/issues/:issueId/worktree/rebuild', (c) =>
    c.json({ issue: worktrees.rebuild(c.req.param('issueId')) }),
  );
  app.post('/api/issues/:issueId/worktree/recycle', async (c) => {
    const { force } = await readBody(c, recycleWorktreeBody);
    return c.json({ issue: worktrees.recycle(c.req.param('issueId'), force === true) });
  });
  app.get('/api/issues/:issueId/merge/preview', (c) => c.json(prompts.merge(c.get('user').id, c.req.param('issueId'))));
  app.post('/api/issues/:issueId/merge', async (c) =>
    c.json(await sessions.mergeIssue(c.req.param('issueId'), await readBody(c, mergeBody), c.get('user').id)),
  );
  app.get('/api/issues/:issueId/rebase/preview', (c) =>
    c.json(prompts.rebase(c.get('user').id, c.req.param('issueId'))),
  );
  app.post('/api/issues/:issueId/rebase', async (c) =>
    c.json(await sessions.rebaseIssue(c.req.param('issueId'), await readBody(c, rebaseBody), c.get('user').id)),
  );
  app.post('/api/issues/:issueId/sessions', async (c) => {
    const input = await readBody(c, createSessionBody).catch(sessionNameError);
    return c.json(await sessions.createSession(c.req.param('issueId'), input, c.get('user').id));
  });
  // The main branch (kb/docs/server-api.md「主分支持有与排队」).
  app.post('/api/issues/:issueId/main-branch/release', async (c) =>
    c.json({ issue: await sessions.releaseMainBranch(c.req.param('issueId')) }),
  );
  app.delete('/api/issues/:issueId/queue', async (c) =>
    c.json({ issue: await sessions.cancelQueue(c.req.param('issueId')) }),
  );
  app.post('/api/issues/:issueId/queue/now', async (c) => c.json(await sessions.runQueuedNow(c.req.param('issueId'))));
  // What its sessions submitted, every kind, oldest first: 验证记录, Code Review 记录 and the artifacts.
  app.get('/api/issues/:issueId/submissions', (c) => c.json(issues.listSubmissions(c.req.param('issueId'))));

  // Only a batch of artifacts the agent submitted (domain/issue-sessions/submission-removal.ts).
  app.delete('/api/issues/:issueId/submissions/:submissionId', async (c) =>
    c.json(await sessions.deleteArtifacts(c.req.param('issueId'), c.req.param('submissionId'))),
  );

  // ---- files: of a submission, an artifact's version or an attachment, by their own id ----

  // `?view=page`: an HTML page fragment as the page shows it, after its skeleton (API 29).
  app.get('/api/issues/:issueId/files/:fileId', (c) =>
    deps.fileServer.serve(fileAddress(c), {
      range: c.req.header('Range'),
      ifNoneMatch: c.req.header('If-None-Match'),
      view: parse(fileQuery, c.req.query()).view,
    }),
  );
  app.get('/api/issues/:issueId/files/:fileId/state', async (c) => c.json(await deps.fileServer.state(fileAddress(c))));

  // ---- prompts ----

  app.get('/api/prompts', (c) => c.json(prompts.list(c.get('user').id)));
  app.put('/api/prompts/:key', async (c) => {
    const { content } = await readBody(c, savePromptBody);
    return c.json({ prompt: prompts.save(c.get('user').id, c.req.param('key'), content) });
  });
  app.delete('/api/prompts/:key', (c) => c.json({ prompt: prompts.reset(c.get('user').id, c.req.param('key')) }));
  app.post('/api/prompts/:key/preview', async (c) => {
    const { content, issueId } = await readBody(c, promptPreviewBody);
    return c.json({ text: prompts.preview(c.get('user').id, c.req.param('key'), content, issueId) });
  });
  // What the side agent that finds summaries runs on, set under its prompt.
  app.get('/api/follow-up-agent-settings', (c) =>
    c.json({ settings: deps.followUpAgentSettings.get(c.get('user').id) }),
  );
  app.put('/api/follow-up-agent-settings', async (c) =>
    c.json({
      settings: deps.followUpAgentSettings.save(c.get('user').id, await readBody(c, saveFollowUpAgentSettingsBody)),
    }),
  );
  // How Claude sessions run (Claude 运行方式), on the Agents page.
  app.get('/api/claude-runtime-settings', (c) => c.json(deps.claudeRuntimeSettings.get(c.get('user').id)));
  app.put('/api/claude-runtime-settings', async (c) => {
    const { settings } = await readBody(c, saveClaudeRuntimeSettingsBody);
    return c.json(deps.claudeRuntimeSettings.save(c.get('user').id, settings));
  });
  app.get('/api/claude-api-credentials', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(deps.claudeApiCredentials.getView(c.get('user').id));
  });
  app.put('/api/claude-api-credentials', async (c) => {
    c.header('Cache-Control', 'no-store');
    verified(c, auth);
    const { apiKey } = await readBody(c, saveClaudeApiCredentialsBody);
    // Login and passkey verification can both change during a body upload.
    const login = authenticateWeb(c);
    auth.requireRecentPasskeyVerification(login);
    return c.json(deps.claudeApiCredentials.save(login.user.id, apiKey));
  });
  app.delete('/api/claude-api-credentials', (c) => {
    c.header('Cache-Control', 'no-store');
    verified(c, auth);
    deps.claudeApiCredentials.remove(c.get('user').id);
    return c.body(null, 204);
  });
  app.post('/api/claude-api-credentials/test', async (c) => {
    c.header('Cache-Control', 'no-store');
    const { apiKey } = await readBody(c, testClaudeApiCredentialsBody);
    const login = authenticateWeb(c);
    if (apiKey !== undefined) auth.requireRecentPasskeyVerification(login);
    return c.json(await deps.claudeApiCredentials.test(login.user.id, apiKey, c.req.raw.signal));
  });

  // The account's colours and reason categories (外观设置); every save is pushed as appearance.updated.
  app.get('/api/appearance', (c) => c.json(deps.appearanceSettings.get(c.get('user').id)));
  app.put('/api/appearance', async (c) => {
    const { settings } = await readBody(c, saveAppearanceBody);
    return c.json(deps.appearanceSettings.save(c.get('user').id, settings));
  });
  // Which types of a Coordinator's notices the account wants, and their sounds (通知类型).
  app.get('/api/notification-settings', (c) => c.json(deps.notificationSettings.get(c.get('user').id)));
  app.put('/api/notification-settings', async (c) => {
    const settings = await readBody(c, saveNotificationSettingsBody);
    return c.json(deps.notificationSettings.save(c.get('user').id, settings));
  });
  // The sounds the account recorded (我的提示音): the file as the body, its name in the query, as an attachment's.
  app.post('/api/notification-sounds', async (c) => {
    const name = parse(notificationSoundName, c.req.query('name'));
    const wav = await readBodyBytes(c.req.raw, CUSTOM_SOUND_LIMITS.maxBytes);
    return c.json(deps.notificationSounds.add(c.get('user').id, name, wav), 201);
  });
  app.get('/api/notification-sounds/:id', (c) => {
    const wav = deps.notificationSounds.bytes(c.get('user').id, c.req.param('id'));
    // The bytes behind an ID never change.
    const headers = { 'Content-Type': 'audio/wav', 'Cache-Control': 'private, max-age=31536000, immutable' };
    return c.body(new Uint8Array(wav), 200, { ...headers, 'Content-Length': String(wav.length) });
  });
  app.patch('/api/notification-sounds/:id', async (c) => {
    const { name } = await readBody(c, renameNotificationSoundBody);
    return c.json(deps.notificationSounds.rename(c.get('user').id, c.req.param('id'), name));
  });
  app.delete('/api/notification-sounds/:id', (c) =>
    c.json(deps.notificationSounds.remove(c.get('user').id, c.req.param('id'))),
  );
  // 设置向导: which of the six steps are done, and the user's decisions in it.
  app.get('/api/setup-guide', async (c) => c.json(await deps.setupGuide.get(c.get('user').id)));
  app.post('/api/setup-guide', async (c) =>
    c.json(await deps.setupGuide.decide(c.get('user').id, await readBody(c, setupGuideBody))),
  );
  app.get('/api/side-agent-settings', (c) => c.json({ settings: deps.sideAgentSettings.get(c.get('user').id) }));
  app.put('/api/side-agent-settings', async (c) =>
    c.json({ settings: deps.sideAgentSettings.save(c.get('user').id, await readBody(c, saveSideAgentSettingsBody)) }),
  );

  // ---- session templates ----

  app.get('/api/session-templates', (c) => c.json(sessionTemplates.list(c.get('user').id)));
  app.post('/api/session-templates', async (c) => {
    const input = await readBody(c, saveSessionTemplateBody);
    return c.json({ template: sessionTemplates.create(c.get('user').id, input) }, 201);
  });
  app.put('/api/session-templates/:id', async (c) => {
    const input = await readBody(c, saveSessionTemplateBody);
    return c.json({ template: sessionTemplates.update(c.get('user').id, c.req.param('id'), input) });
  });
  app.delete('/api/session-templates/:id', (c) => {
    sessionTemplates.delete(c.get('user').id, c.req.param('id'));
    return c.body(null, 204);
  });
  app.post('/api/issues/:issueId/session-templates/:id/render', async (c) => {
    await readBody(c, renderTemplateBody);
    return c.json(sessionTemplates.render(c.get('user').id, c.req.param('id'), c.req.param('issueId')));
  });

  app.patch('/api/issues/:issueId', async (c) => {
    const issue = issues.update(c.req.param('issueId'), await readBody(c, updateIssueBody), c.get('user').id);
    return c.json({ issue });
  });

  app.get('/api/issues/:issueId/preview', (c) =>
    c.json(
      issues.preview(c.get('user').id, {
        issueId: c.req.param('issueId'),
        description: issues.get(c.req.param('issueId')).description,
      }),
    ),
  );

  app.post('/api/issues/:issueId/start', async (c) =>
    c.json(await sessions.startIssue(c.req.param('issueId'), c.get('user').id, await readBody(c, startIssueBody))),
  );

  app.post('/api/issues/:issueId/move', async (c) => {
    const { categoryId } = await readBody(c, moveIssueBody);
    const target = issues.moveTarget(c.req.param('issueId'), categoryId);
    if (target.action !== 'start') return c.json({ issue: target.issue, startError: null });
    const result = await sessions.startIssue(target.issue.id, c.get('user').id);
    if (result.startError || result.issue.board.categoryId === categoryId) return c.json(result);
    return c.json({ ...result, issue: issues.placeStartedCard(target.issue.id, categoryId) });
  });

  // ---- sessions ----

  app.get('/api/sessions/:sessionId', (c) => c.json({ session: sessions.get(c.req.param('sessionId')) }));
  app.delete('/api/sessions/:sessionId', async (c) =>
    c.json({ issue: await sessions.deleteSession(c.get('user').id, c.req.param('sessionId')) }),
  );
  app.delete('/api/issues/:issueId/sessions', async (c) =>
    c.json({ issue: await sessions.deleteAllSessions(c.get('user').id, c.req.param('issueId')) }),
  );
  app.patch('/api/sessions/:sessionId', async (c) => {
    const { title } = await readBody(c, updateSessionBody);
    return c.json({ session: sessions.updateTitle(c.req.param('sessionId'), title) });
  });
  app.post('/api/sessions/:sessionId/report', async (c) => {
    // A session that takes no command has no turn to report again (session_read_only; null on the old engine).
    const sessionId = c.req.param('sessionId');
    requireWritable(withFacts(deps.db, requireSession(deps.db, sessionId)));
    return c.json({
      session: await deps.reporter.rerun(sessionId),
    });
  });

  app.get('/api/sessions/:sessionId/reports', (c) =>
    c.json({ reports: sessions.listReports(c.req.param('sessionId')) }),
  );

  app.get('/api/sessions/:sessionId/items', (c) => {
    const page = parse(itemsQuery, c.req.query());
    const sessionId = c.req.param('sessionId');
    return c.json(
      coordinatorSession(sessionId)
        ? deps.coordinator.sessionItems(sessionId, page)
        : sessions.listItems(sessionId, page),
    );
  });

  app.get('/api/sessions/:sessionId/items/:itemId', (c) => {
    const itemId = parse(itemIdParam, c.req.param('itemId'));
    const sessionId = c.req.param('sessionId');
    const item = coordinatorSession(sessionId)
      ? deps.coordinator.sessionItem(sessionId, itemId)
      : sessions.getItem(sessionId, itemId);
    return c.json({ item });
  });

  app.post('/api/sessions/:sessionId/messages', async (c) => {
    const { text } = await readBody(c, messageBody);
    const sessionId = c.req.param('sessionId');
    requireNotCompacting(deps.db, sessionId);
    return c.json(await sessions.sendMessage(sessionId, text), 201);
  });

  // Idle release by hand (the device page's 释放): 409 session_not_idle when the session may not be released.
  app.post('/api/sessions/:sessionId/release', async (c) => {
    const id = c.req.param('sessionId');
    await sessions.release(id, 'manual');
    deps.monitor.forgetSession(id);
    return c.body(null, 204);
  });

  app.post('/api/sessions/:sessionId/compact', async (c) => {
    await readBody(c, compactBody);
    return c.json(await sessions.compact(c.req.param('sessionId')));
  });
  app.post('/api/sessions/:sessionId/interrupt', async (c) => {
    return c.json({ session: await sessions.interrupt(c.req.param('sessionId')) });
  });

  app.post('/api/sessions/:sessionId/continue', async (c) => {
    await readBody(c, continueBody);
    return c.json(await sessions.continueAfterLimit(c.req.param('sessionId'), 'user'));
  });
  app.post('/api/sessions/:sessionId/auto-continue/cancel', async (c) => {
    await readBody(c, continueBody);
    return c.json({ issue: await sessions.cancelAutoContinue(c.req.param('sessionId')) });
  });
  app.post('/api/sessions/:sessionId/resume', async (c) => {
    const { text } = await readBody(c, resumeBody);
    return c.json(await sessions.resume(c.req.param('sessionId'), text));
  });

  app.get('/api/sessions/:sessionId/requests/:requestId', (c) => {
    return c.json({ item: sessions.getRequest(c.req.param('sessionId'), c.req.param('requestId')) });
  });

  app.post('/api/sessions/:sessionId/requests/:requestId/answer', async (c) => {
    const submission = await readBody(c, answerBody);
    const sessionId = c.req.param('sessionId');
    requireNotCompacting(deps.db, sessionId);
    const item = await sessions.answerQuestion(sessionId, c.req.param('requestId'), submission);
    return c.json({ item });
  });

  app.post('/api/sessions/:sessionId/requests/:requestId/cancel', async (c) => {
    const item = await sessions.cancelQuestion(c.req.param('sessionId'), c.req.param('requestId'));
    return c.json({ item });
  });

  app.post('/api/sessions/:sessionId/requests/:requestId/decide', async (c) => {
    const decision = await readBody(c, decideBody);
    const item = await sessions.decidePermission(c.req.param('sessionId'), c.req.param('requestId'), decision);
    return c.json({ item });
  });

  // ---- issue items: plans, artifacts and their versions ----

  app.get('/api/issues/:issueId/items', (c) => c.json({ items: issues.listItems(c.req.param('issueId')) }));

  app.get(VERSION_PATH, (c) => c.json({ version: issues.getItemVersion(versionAddress(c)) }));

  // Only the plan can be deleted, as a whole or one version (domain/issue-sessions/plan-removal.ts).
  app.delete('/api/issues/:issueId/items/:itemId', async (c) =>
    c.json({ issue: await sessions.deletePlan(c.req.param('issueId'), c.req.param('itemId')) }),
  );

  app.delete(VERSION_PATH, async (c) => c.json(await sessions.deletePlanVersion(versionAddress(c))));

  // Whether the version is there and still waits is settled before the body is looked at.
  app.put(`${VERSION_PATH}/review`, async (c) => {
    const address = versionAddress(c);
    sessions.requirePendingPlan(address);
    return c.json({ version: sessions.reviewPlan(address, await readBody(c, reviewBody)) });
  });

  app.post(`${VERSION_PATH}/revise`, async (c) => {
    const address = versionAddress(c);
    sessions.requirePendingPlan(address);
    const review = await readBody(c, reviewBody);
    requireNotCompacting(deps.db, issues.getItemVersion(address).sessionId);
    return c.json({ version: await sessions.revisePlan(address, review) });
  });

  app.post(`${VERSION_PATH}/execute`, async (c) => {
    const address = versionAddress(c);
    sessions.requirePendingPlan(address);
    const body = await readText(c);
    const parsed = executeBody.safeParse(body ? JSON.parse(body) : {});
    if (!parsed.success) throw invalidRequest(z.prettifyError(parsed.error));
    return c.json(await sessions.executePlan(address, parsed.data, c.get('user').id));
  });

  // ---- push channel ----

  app.get('/api/stream', (c) => {
    // Replaced by PUT /api/stream/:streamId/sessions; what is already queued for the connection still goes out.
    let subscribed = new Set(parse(streamQuerySessionIds, c.req.queries('sessionId') ?? []));
    const streamId = randomUUID();
    // The content of a session is only sent to clients that are looking at it.
    const wanted = (event: WebEvent) =>
      !event.type.startsWith('session.item.') ||
      (subscribed.has(sessionIdOf(event)) && !deps.coordinator.blindSession(sessionIdOf(event)));

    const body = createEventStream({
      ready: { type: 'ready', versions, streamId } satisfies PushEvent,
      channel: {
        id: streamId,
        replaceSessions: (sessionIds) => [...(subscribed = new Set(sessionIds))],
      },
      signal: c.req.raw.signal,
      pingMs: deps.config.streamPingMs,
      registry: streams,
      budget: tunnelContextOf(c.req.raw)?.budget,
      identity: c.get('authenticated'),
      subscribe: (send) => {
        const unsubscribe = deps.bus.subscribe((event) => {
          if (!wanted(event)) return;
          if (event.type === 'coordinator.updated' && humanWeb(c)) {
            const summary = confirmations.withCount(event.summary);
            // The first page report may mark an existing login as an agent check after the stream opened.
            if (
              summary.pendingToolConfirmations &&
              auth.isActive(c.get('authenticated').loginHash, { humanOnly: true })
            )
              return send({ ...event, summary });
          }
          send(event);
        }, c.get('user').id);
        return () => {
          unsubscribe();
          deps.pageAlerts.drop(streamId);
        };
      },
    });
    return new Response(body, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
    });
  });

  app.put('/api/stream/:streamId/sessions', async (c) => {
    const { sessionIds } = await readBody(c, streamSessionsBody);
    const { loginHash } = c.get('authenticated');
    const held = streams.replaceSessions(c.req.param('streamId'), loginHash, sessionIds);
    if (!held) throw streamNotFound();
    return c.json({ sessionIds: held } satisfies StreamSessionsResponse);
  });

  app.put('/api/stream/:streamId/alerts', async (c) => {
    const { notifies, endpoint } = await readBody(c, streamAlertsBody);
    const streamId = c.req.param('streamId');
    if (!streams.has(streamId, c.get('authenticated').loginHash)) throw streamNotFound();
    const subscriptionId = endpoint === null ? null : deps.push.idOf(c.get('user').id, endpoint);
    deps.pageAlerts.declare(streamId, { notifies, subscriptionId });
    return c.body(null, 204);
  });

  app.post('/api/stream/:streamId/alerts/claim', async (c) => {
    const { key } = await readBody(c, streamAlertClaimBody);
    const streamId = c.req.param('streamId');
    if (!streams.has(streamId, c.get('authenticated').loginHash)) throw streamNotFound();
    return c.json({ show: deps.coordinatorNotices.claim(streamId, key) } satisfies StreamAlertClaim);
  });

  if (deps.perf) {
    for (const { method, path } of app.routes) {
      deps.pagePerf?.register(method, path);
      if (method === 'GET') deps.perf.register('HEAD ' + path);
      if (method !== 'ALL') deps.perf.register(method + ' ' + path);
      else if (path.startsWith('/mcp/')) deps.perf.register('POST ' + path);
    }
  }
  return app;
}

const streamNotFound = () => new AppError(404, 'stream_not_found', '这条推送连接已经不在了');

/** A version is addressed by its number within its item. */
function versionAddress(c: Ctx): VersionAddress {
  const { issueId, itemId, version } = c.req.param() as Record<string, string | undefined>;
  return { issueId: issueId ?? '', itemId: itemId ?? '', version: version ?? '' };
}

/** A file is addressed by its id under its issue. */
function fileAddress(c: Ctx): FileAddress {
  const { issueId, fileId } = c.req.param() as Record<string, string | undefined>;
  return { issueId: issueId ?? '', fileId: fileId ?? '' };
}

function sessionIdOf(event: WebEvent): string {
  return 'sessionId' in event ? event.sessionId : '';
}

/** A new session's Goal or name that does not pass is its own error, for the form to show at that field. */
function sessionNameError(error: unknown): never {
  if (error instanceof ZodError && error.issues.some((issue) => issue.path[0] === 'goal')) {
    throw new AppError(422, 'invalid_session_goal', z.prettifyError(error));
  }
  if (error instanceof ZodError && error.issues.some((issue) => issue.path[0] === 'name')) {
    throw new AppError(422, 'invalid_session_name', z.prettifyError(error));
  }
  if (
    error instanceof ZodError &&
    error.issues.some((issue) => issue.code === 'custom' && issue.path[0] === 'planMode')
  ) {
    throw new AppError(422, 'invalid_request', z.prettifyError(error));
  }
  throw error;
}

/** An empty body counts as an empty object, for requests whose fields are all optional. */
/** The query of an attachment upload: a name, and an image's size when the browser could measure it. */
function uploadQuery(name: string | undefined, width: string | undefined, height: string | undefined) {
  if (name === undefined) throw new AppError(400, 'invalid_attachment', '附件缺少文件名');
  const pixels = (value: string | undefined) => {
    if (value === undefined) return null;
    if (!/^[1-9]\d{0,5}$/.test(value)) throw new AppError(400, 'invalid_attachment', `附件的宽高不是正整数：${value}`);
    return Number(value);
  };
  return { name, width: pixels(width), height: pixels(height) };
}

async function readBody<Schema extends ZodType>(c: Ctx, schema: Schema): Promise<z.output<Schema>> {
  const text = await readText(c);
  return parse(schema, text === '' ? {} : JSON.parse(text));
}

/** The body, within the cap of a request with or without a login (security review #3). */
function readText(c: Ctx): Promise<string> {
  return readBodyText(
    c.req.raw,
    c.get('authenticated') || c.get('client') || c.get('session') ? BODY_LIMITS.authenticated : BODY_LIMITS.anonymous,
  );
}

function parse<Schema extends ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  return schema.parse(value);
}

const AUTOMATION_TARGETS = ['automation_finder', 'automation_system_events'] as const;
const OUTCOME_RANK: Record<DevicePermissionOutcome, number> = {
  already_granted: 0,
  unavailable: 1,
  settings_opened: 2,
  prompted: 3,
  screen_locked: 4,
};

async function requestDevicePermission(
  devicePermissions: DevicePermissions,
  deviceId: string,
  permission: DevicePermissionRequestId,
  mode?: DevicePermissionRequestMode,
): Promise<RequestDevicePermissionResponse> {
  const opts = mode ? { mode } : {};
  if (permission !== 'automation') return devicePermissions.request(deviceId, { id: permission, ...opts });
  const report = devicePermissions.present(deviceId);
  const ungranted =
    report && !report.stale
      ? AUTOMATION_TARGETS.filter((id) => report.items.find((item) => item.id === id)?.status !== 'granted')
      : [...AUTOMATION_TARGETS];
  const targets =
    mode === 'settings'
      ? [ungranted[0] ?? AUTOMATION_TARGETS[0]]
      : ungranted.length > 0
        ? ungranted
        : [...AUTOMATION_TARGETS];
  let best: DevicePermissionOutcome = 'already_granted';
  for (const target of targets) {
    const { outcome } = await devicePermissions.request(deviceId, { id: target, ...opts });
    if (outcome === 'screen_locked') return { outcome };
    if (OUTCOME_RANK[outcome] > OUTCOME_RANK[best]) best = outcome;
  }
  return { outcome: best };
}

function setLoginCookie(c: Ctx, config: Config, token: string, ttlMs: number): void {
  setCookie(c, COOKIE_NAME, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: !isLanWebAddress(c.req.raw) && (config.cookieSecure === 'auto' ? isHttps(c) : config.cookieSecure),
    maxAge: Math.floor(ttlMs / 1000),
  });
}

/**
 * The operations that issue access or remove a passkey (API_PASSKEY_VERIFICATION in api-contract.ts): a
 * passkey login needs a user verification of the last five minutes, before anything is looked up
 * (a new push subscription: once the endpoint is known to be new).
 */
function verified(c: Ctx, auth: AuthService): void {
  auth.requireRecentPasskeyVerification(c.get('authenticated'));
}

function requireClient(c: Ctx): CliClient {
  const client = c.get('client');
  if (!client) throw new AppError(403, 'client_required', '需要命令行客户端登录');
  return client;
}

function isHttps(c: Ctx): boolean {
  return c.req.header('x-forwarded-proto') === 'https' || new URL(c.req.url).protocol === 'https:';
}

/** The one place where errors of a request are turned into a response. */
function errorResponse(c: Ctx, error: unknown, logger: Logger): Response {
  const known = toAppError(error);
  c.set('errorCode', known?.code ?? 'internal_error');
  if (!known) {
    logger.error('request failed', { method: c.req.method, path: routePath(c, -1), error: String(error) });
    return c.json({ error: { code: 'internal_error', message: 'Server 内部错误' } }, 500);
  }
  const { code, message, detail, fields } = known;
  const body = { error: { ...fields, code, message, ...(detail === undefined ? {} : { detail }) } };
  return c.json(body, known.status as ContentfulStatusCode, known.headers);
}

function toAppError(error: unknown): AppError | undefined {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) return invalidRequest(z.prettifyError(error));
  if (error instanceof SyntaxError) return invalidRequest('请求内容不是合法的 JSON');
  return undefined;
}

/** Where a request came from is the in-process trusted context alone; no header can claim it. */
/**
 * Who a push subscription belongs to: the entrance and the login decide, never the body. A device
 * channel only lets in passkey logins of the current scope, so a hosted owner is that passkey and
 * the host ID of the moment.
 */
function pushOwner(c: Ctx, passkeys: PasskeyService): PushOwner {
  const { user, passkeyId } = c.get('authenticated');
  if (!isTunnel(c)) return { userId: user.id, scope: 'local' };
  const scope = passkeys.scope();
  if (!scope || !passkeyId) throw new AppError(401, 'unauthorized', '请先登录');
  return { userId: user.id, scope: 'hosted', passkeyId, hostId: scope.hostId };
}

function isTunnel(c: Ctx): boolean {
  return Boolean(tunnelContextOf(c.req.raw));
}

/** Passkey ceremonies only happen in a device channel, before any cookie or body is looked at. */
function requireTunnel(c: Ctx): void {
  if (!isTunnel(c)) throw new AppError(403, 'tunnel_required', '通行密钥只能在经中转连接的托管网页上使用');
}

/** A device channel carries one login for its whole life; refuse before any passkey work happens. */
function requireTunnelLogin(c: Ctx): void {
  const tunnel = tunnelContextOf(c.req.raw);
  if (tunnel && !tunnel.canLogin()) throw new AppError(401, 'unauthorized', '请重新连接后登录');
}

/** Binds the channel to the login just created; a concurrent second login on it is undone. */
function bindTunnelLogin(c: Ctx, auth: AuthService, passkeys: PasskeyService, token: string): void {
  const tunnel = tunnelContextOf(c.req.raw);
  if (!tunnel) return;
  const login = auth.authenticate(token, { passkey: passkeys.scope(), loginHash: tunnel.loginHash });
  if (!login) {
    auth.logout(token);
    throw new AppError(401, 'unauthorized', '请重新连接后登录');
  }
  tunnel.authenticate(login);
}

const PREAUTH_COOKIE = { login: 'vibench_preauth_login', register: 'vibench_preauth_register' } as const;

/** A stable, short-lived browser binding; no server-side allocation and no account privileges. */
function preauthBinding(c: Ctx, config: Config, purpose: keyof typeof PREAUTH_COOKIE): string {
  // Cross-site forms must not overwrite a victim's in-flight browser binding.
  const origin = c.req.header('origin');
  if ((origin && origin !== config.webOrigin) || c.req.header('sec-fetch-site') === 'cross-site') {
    throw new AppError(403, 'passkey_origin_mismatch', '请在托管网页上重试通行密钥登录');
  }
  const existing = getCookie(c, PREAUTH_COOKIE[purpose]);
  const binding = existing && /^[\w-]{43}$/.test(existing) ? existing : randomBytes(32).toString('base64url');
  setCookie(c, PREAUTH_COOKIE[purpose], binding, {
    httpOnly: true,
    sameSite: 'Strict',
    path: '/api/auth/passkey',
    maxAge: CHALLENGE_TTL_MS / 1000,
    secure: config.cookieSecure === 'auto' ? isHttps(c) : config.cookieSecure,
  });
  c.header('Cache-Control', 'no-store');
  return binding;
}

function terminalIdentity(c: Ctx): TerminalIdentity {
  return { loginHash: c.get('authenticated').loginHash, source: tunnelContextOf(c.req.raw) ? 'tunnel' : 'local' };
}
