import type { AgentUpdateResponse, AgentVersionsResponse, CoordinatorPresenceInput } from '@vibench/http';
import { textOpening } from '../text-opening.ts';
import { headerVersions, type VersionState, withVersionQuery } from '../connection/versions.ts';
import type { AgentEntry } from './types.ts';
import type { SaveAgentPresetInput, AgentPresetState } from './types.ts';
import type {
  AutopilotSettings,
  CoordinatorQuestion,
  CoordinatorQuestionFeedbackInput,
  CoordinatorQuestionLookResponse,
  DeputyAccuracy,
  DeputyPrompt,
  DeputyPassageInput,
  DeputyPassageResponse,
  UpdateAutopilotDayInput,
  UpdateDeputyAlwaysInput,
  UpdateDeputyPreferencesInput,
  UpdateDeputyPromptInput,
  UpdateIssueInput,
  DeckStartInput,
  StartSettings,
  DeckStartResponse,
  DeckScopeQuery,
  DeckIssuesQuery,
  DeckIssueQuery,
  DeckProjectsResponse,
  DeckIssueResponse,
  DeckIssuesResponse,
  DeckCoordinatorsResponse,
  DeckAttentionResponse,
  DeckIssueEventsResponse,
  DeckPreferenceResponse,
  DeviceCoordinatorPreferenceResponse,
  DeckStatsResponse,
  DeckCreateIssueInput,
  DeckUpdateIssueInput,
  DeckIssueWriteResponse,
  DeckPlannedInput,
  DeckStateInput,
  AttachmentUpload,
  AuthMethods,
  HostRelayStatus,
  RelayJoinRequest,
  Category,
  CreateSessionInput,
  CancelIssueInput,
  EndIssueInput,
  ShelveIssueInput,
  IssueActivity,
  IssueCommentInput,
  IssueCommentResponse,
  WorkbenchList,
  CoordinatorAcceptancePageResponse,
  CoordinatorArtifact,
  CoordinatorArtifactAnnotationsResponse,
  CoordinatorBlockResponse,
  CoordinatorDetail,
  CoordinatorOverviewRead,
  CoordinatorTaskDetail,
  CoordinatorReadInput,
  CoordinatorDeputySeenResponse,
  CoordinatorReadResponse,
  CoordinatorEntryResponse,
  CoordinatorLifecycleResponse,
  CoordinatorListResponse,
  CoordinatorMessageInput,
  CoordinatorMessageResponse,
  CreateCoordinatorInput,
  CoordinatorPreferenceReloadResponse,
  CoordinatorQuestionGroupAnswerInput,
  CoordinatorQuestionGroupCancelInput,
  CoordinatorQuestionGroupCancelResponse,
  CoordinatorQuestionGroupAnswerResponse,
  CoordinatorQuestionGroupDetail,
  CoordinatorCardKind,
  CoordinatorCardsResponse,
  CoordinatorGuidelinesInput,
  CoordinatorRenameResponse,
  CoordinatorRetryResponse,
  CoordinatorToolDecisionInput,
  CoordinatorToolDecisionResponse,
  CoordinatorRouterModelInput,
  CoordinatorRouterInterruptInput,
  CoordinatorRouterThresholdInput,
  CoordinatorRouterSwitchResponse,
  CoordinatorCancelMessageResponse,
  CoordinatorWorkerActionResponse,
  CoordinatorWorkerSwitchResponse,
  WorkerDisplayInput,
  WorkerDisplayResponse,
  UpdateCoordinatorInput,
  CoordinatorThreadPage,
  CoordinatorSearchInput,
  CoordinatorSearchResponse,
  CoordinatorThreadQuery,
  CoordinatorWorkerItemsResponseVNext,
  CoordinatorWorkerItemsQuery,
  Device,
  DeviceDetail,
  DeviceMonitor,
  DevicePermissionRequestId,
  MonitorHistory,
  MonitorRange,
  RequestDevicePermissionInput,
  RequestDevicePermissionResponse,
  StorageMeasureResponse,
  StorageResponse,
  CoordinatorWorkReportCommits,
  CoordinatorWorkReportLabels,
  CoordinatorWorkReportConfirmationInput,
  CoordinatorWorkReportLabelsInput,
  CoordinatorWorkReportResponse,
  HerdrDeviceView,
  HerdrTerminalTextInput,
  HerdrTerminalMouseInput,
  HerdrTerminalScrollInput,
  HerdrTerminalSizeInput,
  ExecutePlanInput,
  MainBranchBusyError,
  SwitchToWorktreeInput,
  ExecuteResult,
  Issue,
  IssueRefsResponse,
  IssueChoicesView,
  IssueInput,
  IssuePreview,
  IssuePreviewInput,
  IssueItem,
  IssueItemVersion,
  IssueItemVersionWithContent,
  DeletePlanVersionResponse,
  DeleteArtifactsResponse,
  ItemPage,
  ItemWithDetail,
  MergeIssueInput,
  MergePreview,
  RebaseIssueInput,
  RebasePreview,
  PairingCode,
  PairingStatus,
  Passkey,
  PasskeyLink,
  PasskeyLinkState,
  PasskeyVerification,
  CliAuthorization,
  CliClient,
  CliClientUpdate,
  CliClientsResponse,
  CliPermission,
  PushNotices,
  PushSettings,
  PushSubscribeInput,
  PushSubscriptionView,
  PlanReview,
  Project,
  AddProjectResponse,
  DeleteProjectInput,
  DeleteProjectResponse,
  CreateFolderInput,
  CreateFolderResponse,
  FolderCheckResponse,
  FolderDialogResponse,
  FolderPlacesResponse,
  FoldersResponse,
  OpenFolderDialogInput,
  OpenFolderDialogResponse,
  ProjectDetailsResponse,
  ProjectListResponse,
  ProjectUse,
  ProjectSummary,
  PromptList,
  PromptPreview,
  PromptPreviewInput,
  PromptView,
  RecycleWorktreeInput,
  RenderedTemplate,
  PermissionDecision,
  RequestAnswer,
  RequestItem,
  SaveSessionTemplateInput,
  SaveClaudeRuntimeSettingsInput,
  ClaudeApiCredentialsView,
  ClaudeProvider,
  SaveClaudeApiCredentialsInput,
  TestClaudeApiCredentialsInput,
  TestClaudeApiCredentialsResult,
  SaveAppearanceInput,
  SaveDeckLayoutInput,
  DeckLayout,
  Appearance,
  NotificationPreferences,
  RenameNotificationSoundInput,
  SaveNotificationSettingsInput,
  AgentId,
  SetupGuide,
  SetupGuideAction,
  SaveFollowUpAgentSettingsInput,
  SaveSideAgentSettingsInput,
  Session,
  TurnReport,
  SessionTemplate,
  SessionTemplateList,
  SideAgentSettings,
  FollowUpAgentSettings,
  ClaudeRuntimeSettings,
  FileState,
  StartIssueInput,
  MoveIssueInput,
  Submission,
  SubmissionList,
  StartResult,
  UpdateSessionInput,
  UpdateStatus,
  UpdateVersionInput,
  User,
  CompactResult,
  SendMessageResult,
  StreamAlertClaim,
  StreamAlertsInput,
  StreamSessionsResponse,
  WebAuthnJSON,
} from './types.ts';

/** A non-2xx response, or no response at all. `detail` is the raw error text, to be shown as is. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string | undefined;
  /** Seconds to wait before logging in again, when the login is locked. */
  readonly retryAfterSeconds: number | undefined;
  /**
   * The user a refused passkey was made for (401 passkey_unknown, PasskeyUnknownError): the page checks
   * the key's handle against it before asking the browser to forget the key (lib/passkey.ts).
   */
  readonly userId: string | undefined;
  readonly issues: MainBranchBusyError['issues'] | undefined;
  /** What runs in the Project now (409 project_in_use): not what the user agreed to stop. */
  readonly use: ProjectUse | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    detail?: string,
    retryAfterSeconds?: number,
    userId?: string,
    issues?: MainBranchBusyError['issues'],
    use?: ProjectUse,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.retryAfterSeconds = retryAfterSeconds;
    this.userId = userId;
    this.issues = issues;
    this.use = use;
  }
}

/** A 5xx without a versioned Server error envelope cannot confirm a write was refused. */
export class UnconfirmedResponseError extends ApiError {}

/**
 * The page and the server do not say the same API and tunnel version, or the page cannot tell what
 * the server says: the request was not sent, or its answer is not used (connection/version-gate.ts).
 * Never a lost login and never worth asking again.
 */
export class VersionMismatchError extends ApiError {
  readonly state: VersionState;

  constructor(state: VersionState) {
    const unreadable = state.status !== 'mismatch';
    super(
      409,
      unreadable ? 'version_unreadable' : 'version_mismatch',
      unreadable ? '无法确认 Server 的版本' : '页面与 Server 的版本不一致',
    );
    this.name = 'VersionMismatchError';
    this.state = state;
  }
}

/**
 * A request that was sent but whose answer was lost on the way, so whether it happened is unknown
 * (the hosted tunnel, phase 3). Kept apart from a network error that never sent it: a write is not
 * sent again by itself.
 */
export class OutcomeUnknownError extends ApiError {
  constructor(detail?: string) {
    super(0, 'outcome_unknown', '不知道请求有没有送达', detail);
    this.name = 'OutcomeUnknownError';
  }
}

/**
 * Why a response's body could not be read to the end, when its transport knows (the hosted tunnel:
 * an answer cut off is an unknown outcome, not a network error). Chromium hands body readers a
 * TypeError of its own instead of the stream's error, so the reason is kept here, by response.
 */
const bodyFailures = new WeakMap<Response, () => ApiError | undefined>();

export function markBodyFailure(response: Response, failure: () => ApiError | undefined): void {
  bodyFailures.set(response, failure);
}

/** The body of `response` failed while being read: the transport's reason if it gave one, else `error`. */
export function bodyFailure(response: Response, error: unknown): unknown {
  return bodyFailures.get(response)?.() ?? error;
}

/** Whether a query asks again after a failure: a version error or a 4xx will not get better by asking again. */
export function retryQuery(failureCount: number, error: unknown): boolean {
  if (error instanceof VersionMismatchError) return false;
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

/** Same set as Server domain/issue-sessions/writes.ts failureDelivery(). */
export function deliveryUnknownCode(code: string) {
  return ['send_unknown', 'command_timeout', 'dispatcher_disconnected'].includes(code);
}

export interface RequestFailure {
  write: boolean;
  kind: 'unknown' | 'network' | 'version' | 'http' | 'invalid' | 'refused';
  status?: '4xx' | '5xx';
}

function requestFailure(method: string, error: unknown): RequestFailure {
  const write = method !== 'GET';
  if (!(error instanceof ApiError)) return { write, kind: 'invalid' };
  if (error instanceof VersionMismatchError) return { write, kind: 'version' };
  const status =
    error.status >= 500 && error.status < 600 ? '5xx' : error.status >= 400 && error.status < 500 ? '4xx' : undefined;
  if (
    write &&
    (error instanceof OutcomeUnknownError ||
      error instanceof UnconfirmedResponseError ||
      deliveryUnknownCode(error.code))
  )
    return { write, kind: 'unknown', status };
  if (error.code === 'agent_check_unanswered') return { write, kind: 'refused', status };
  return { write, kind: error.code === 'network_error' ? 'network' : 'http', status };
}

export interface ApiClientOptions {
  measure?: (method: string, path: string, sendId?: string) => ((response?: Response) => void) | undefined;
  /** Capture the login generation before the request. Only classified failures leave the client. */
  observeFailure?: () => ((failure: RequestFailure) => void) | undefined;
  /** The version gate's fetch in the app: it adds the versions and checks every response before it comes back. */
  fetch?: (input: string, init?: RequestInit & { onSent?: (bytes: number) => void }) => Promise<Response>;
  /** Called when the login is gone (401 unauthorized), before the error is thrown. */
  onUnauthorized?: () => void;
  sessionGeneration?: () => number;
}

export interface ItemsQuery {
  before?: number;
  after?: number;
  limit?: number;
}

import type { ContextDirectory, ContextMakeup, ContextPage, ContextRecord, ContextSearch, ContextRow } from '@vibench/http';
export type ApiClient = ReturnType<typeof createApiClient>;

/** The server's HTTP API, see kb/docs/server-api.md. */
export function createApiClient(options: ApiClientOptions = {}) {
  const fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  /** The response of a request that went through; anything else is thrown as an ApiError. */
  async function send(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    signal?: AbortSignal,
    onSent?: (bytes: number) => void,
  ): Promise<Response> {
    const init: RequestInit & { onSent?: (bytes: number) => void } = { method, credentials: 'same-origin' };
    if (onSent) init.onSent = onSent;
    const generation = options.sessionGeneration?.();
    if (signal) init.signal = signal;
    if (method === 'DELETE' && path.startsWith('/api/herdr/terminal/')) init.keepalive = true;
    // A file goes as its own bytes (an attachment); anything else as JSON.
    if (body instanceof Blob) {
      init.headers = { 'content-type': body.type || 'application/octet-stream' };
      init.body = body;
    } else if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    if (headers) init.headers = { ...init.headers, ...headers };
    const response = await fetchImpl(path, init).catch((error: unknown) => {
      // The gate's own verdicts (a version error, an answer lost on the way, offline) stay what they are.
      if (error instanceof ApiError) throw error;
      throw new ApiError(0, 'network_error', '连不上 Server', String(error));
    });
    if (response.ok) return response;

    const error = await readError(response);
    if (error.code === 'unauthorized' && !signal?.aborted && generation === options.sessionGeneration?.())
      options.onUnauthorized?.();
    throw error;
  }

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    onSent?: (bytes: number) => void,
  ): Promise<T> {
    const probe =
      path.startsWith('/api/auth/') ||
      path === '/api/relay/status' ||
      path === '/api/usage/pages' ||
      path.endsWith('/presence') ||
      path.endsWith('/read') ||
      path.startsWith('/api/stream/');
    const observe = probe ? undefined : options.observeFailure?.();
    const message = body as { sendId?: string; text?: string } | undefined;
    const session = message?.text && /^\/api\/sessions\/([^/]+)\/(?:messages|resume)$/.exec(path);
    const sendId = session ? session[1] : path.endsWith('/messages') ? message?.sendId : undefined;
    const finish = options.measure?.(method, path, sendId);
    let response: Response | undefined;
    try {
      response = await send(method, path, body, undefined, signal, onSent);
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    } catch (error) {
      const failure = response ? bodyFailure(response, error) : error;
      if (!signal?.aborted && !(failure instanceof DOMException && failure.name === 'AbortError'))
        observe?.(requestFailure(method, failure));
      throw failure;
    } finally {
      finish?.(response);
    }
  }

  async function raw(method: 'GET' | 'HEAD', path: string, headers?: Record<string, string>) {
    const finish = options.measure?.(method, path);
    let response: Response | undefined;
    try {
      response = await send(method, path, undefined, headers);
      return response;
    } finally {
      finish?.(response);
    }
  }
  const get = <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal);
  /**
   * The text at `path` up to `limit` bytes, and whether more follows: asked for only that far and one
   * byte more (Range), and read no further whatever comes. An empty file has no range to give (416).
   */
  const readText = async (path: string, limit: number) => {
    const response = await raw('GET', path, { range: `bytes=0-${limit}` }).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 416) return undefined;
      throw error;
    });
    if (!response) return { text: '', cut: false };
    const bytes = await readUpTo(response, limit).catch((error: unknown) => {
      throw bodyFailure(response, error);
    });
    return textOpening(bytes, limit);
  };
  const post = <T>(path: string, body: unknown = {}) => request<T>('POST', path, body);

  return {
    // ---- herdr terminal: every write passes the same version and login gate ----
    herdrTerminalInput: (viewer: string, input: HerdrTerminalTextInput) =>
      post<void>(terminalPath(viewer, '/input'), input),
    herdrTerminalMouse: (viewer: string, input: HerdrTerminalMouseInput) =>
      post<void>(terminalPath(viewer, '/mouse'), input),
    herdrTerminalScroll: (viewer: string, input: HerdrTerminalScrollInput) =>
      post<void>(terminalPath(viewer, '/scroll'), input),
    herdrTerminalSize: (viewer: string, input: HerdrTerminalSizeInput) =>
      post<void>(terminalPath(viewer, '/size'), input),
    herdrTerminalTakeover: (viewer: string) => post<void>(terminalPath(viewer, '/takeover')),
    herdrTerminalRelease: (viewer: string) => request<void>('DELETE', terminalPath(viewer)),

    // ---- the push channel: what one open connection pushes the timelines of ----
    changeStreamSessions: (streamId: string, sessionIds: string[]) =>
      request<StreamSessionsResponse>('PUT', `/api/stream/${encodeURIComponent(streamId)}/sessions`, { sessionIds }),
    /** The page behind the connection shows a Coordinator's notices by itself from now on. */
    declareAlerts: (streamId: string, input: StreamAlertsInput) =>
      request<void>('PUT', `/api/stream/${encodeURIComponent(streamId)}/alerts`, input),
    /** Before it shows one, or plays its sound: only when the answer says so. */
    claimAlert: (streamId: string, key: string) =>
      post<StreamAlertClaim>(`/api/stream/${encodeURIComponent(streamId)}/alerts/claim`, { key }),

    // ---- login ----
    login: async (username: string, password: string) =>
      (await post<{ user: User }>('/api/auth/login', { username, password })).user,
    reportPage: (body: import('@vibench/http').UsagePageRequest) => post<void>('/api/usage/pages', body),
    // Through the version gate, without instrumenting this request or triggering login UI on failure.
    reportPerformance: async (rows: import('@vibench/http').PagePerformance) => {
      const response = await fetchImpl('/api/perf/page', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(rows),
      });
      if (!response.ok) await response.body?.cancel();
    },
    logout: () => post<void>('/api/auth/logout'),
    getUpdate: () => get<UpdateStatus>('/api/update'),
    /** Asks the release list now, up to 15 seconds; that it could not be read is in the status. */
    checkUpdate: () => post<UpdateStatus>('/api/update/check'),
    downloadUpdate: (version: string) =>
      post<UpdateStatus>('/api/update/download', { version } satisfies UpdateVersionInput),
    restartUpdate: (version: string) =>
      post<UpdateStatus>('/api/update/restart', { version } satisfies UpdateVersionInput),
    /** Answers once the download, or the checks before the restart, have stopped. */
    cancelUpdate: () => post<UpdateStatus>('/api/update/cancel'),
    me: async () => (await get<{ user: User }>('/api/auth/me')).user,
    /** How this entrance logs in: the password here on the Mac, a passkey in a device's tunnel. */
    authMethods: () => get<AuthMethods>('/api/auth/methods'),
    /** The host's relay membership and whether a pairing link can be made now (kb/docs/server-api.md「登录」). */
    relayStatus: () => get<HostRelayStatus>('/api/relay/status'),
    relayJoin: (input: RelayJoinRequest) => post<HostRelayStatus>('/api/relay/join', input),

    // ---- passkeys: logging in and pairing a device through its tunnel (403 tunnel_required elsewhere) ----
    passkeyLoginOptions: () => post<WebAuthnJSON>('/api/auth/passkey/login/options'),
    /**
     * The browser's response as the whole body; the 401s (passkey_unknown with the key's userId,
     * passkey_other_host, passkey_failed: PasskeyLoginRefusal) stay on the page.
     */
    passkeyLogin: async (response: WebAuthnJSON) =>
      (await post<{ user: User }>('/api/auth/passkey/login', response)).user,
    /** Whether a registration link can still be used. The token goes in the body, never the address. */
    passkeyLinkState: (token: string) => post<PasskeyLinkState>('/api/auth/passkey/link', { token }),
    passkeyRegisterOptions: (token: string) => post<WebAuthnJSON>('/api/auth/passkey/register/options', { token }),
    /** Adds the passkey with its name as written, uses up the link and logs in. */
    passkeyRegister: async (token: string, name: string, response: WebAuthnJSON) =>
      (await post<{ user: User }>('/api/auth/passkey/register', { token, name, response })).user,
    /**
     * A passkey login proving its user again before a sensitive operation (403 passkey_verification_required;
     * lib/passkey-verification.ts): the options name only the key this login was made with.
     */
    passkeyVerifyOptions: () => post<WebAuthnJSON>('/api/auth/passkey/verify/options'),
    /** The browser's response as the whole body; 401 passkey_failed stays with the confirmation. */
    passkeyVerify: (response: WebAuthnJSON) => post<PasskeyVerification>('/api/auth/passkey/verify', response),

    // ---- the account's passkeys, from either entrance ----
    listPasskeys: async () => (await get<{ passkeys: Passkey[] }>('/api/passkeys')).passkeys,
    renamePasskey: async (passkeyId: string, name: string) =>
      (await request<{ passkey: Passkey }>('PATCH', `/api/passkeys/${encodeURIComponent(passkeyId)}`, { name }))
        .passkey,
    /** The logins made with it end at once. */
    deletePasskey: (passkeyId: string) => request<void>('DELETE', `/api/passkeys/${encodeURIComponent(passkeyId)}`),
    /** A new one-time pairing link; the ones not used yet stop working. 409/503 with the reason when the host cannot pair now. */
    createPasskeyLink: () => post<PasskeyLink>('/api/passkey-links'),

    // ---- command-line clients: approving a login, and the approved ones (kb/docs/server-api.md「命令行客户端」) ----
    /** A request by its code, as the approval page shows it; 410 authorization_expired past its twenty minutes or for a code never given. */
    cliAuthorization: (userCode: string) => get<CliAuthorization>(cliAuthorizationPath(userCode)),
    /** 409 authorization_processed once approved or denied; a passkey login proves its user first. */
    approveCliAuthorization: (userCode: string, permission: CliPermission) =>
      post<CliAuthorization>(`${cliAuthorizationPath(userCode)}/approve`, { permission }),
    denyCliAuthorization: (userCode: string) => post<CliAuthorization>(`${cliAuthorizationPath(userCode)}/deny`),
    listCliClients: async () => (await get<CliClientsResponse>('/api/cli/clients')).clients,
    /** The name as written; a new permission makes a passkey login prove its user first. */
    updateCliClient: (clientId: string, update: CliClientUpdate) =>
      request<CliClient>('PATCH', `/api/cli/clients/${encodeURIComponent(clientId)}`, update),
    /** The client's next command finds itself logged out. */
    revokeCliClient: (clientId: string) => request<void>('DELETE', `/api/cli/clients/${encodeURIComponent(clientId)}`),

    // ---- Web Push: the devices that get notifications (kb/docs/server-api.md「推送通知」) ----
    /** The server's VAPID public key and the account's devices, oldest first; the key is made on the first read. */
    pushNotices: (endpoint: string) => post<PushNotices>('/api/push/notices', { endpoint }),
    pushNoticeOpened: (endpoint: string, key: string) => post<void>('/api/push/notices/opened', { endpoint, key }),
    pushSettings: () => get<PushSettings>('/api/push'),
    /**
     * Adds this device, its name as written, and sends it 通知已开启; the endpoint the server holds
     * already gets the new keys and keeps its id and name. 400 push_endpoint_not_allowed.
     */
    subscribePush: async (input: PushSubscribeInput) =>
      (await post<{ subscription: PushSubscriptionView }>('/api/push/subscriptions', input)).subscription,
    renamePushSubscription: async (subscriptionId: string, name: string) =>
      (
        await request<{ subscription: PushSubscriptionView }>(
          'PATCH',
          `/api/push/subscriptions/${encodeURIComponent(subscriptionId)}`,
          { name },
        )
      ).subscription,
    /** 204, also when it is gone already. */
    removePushSubscription: (subscriptionId: string) =>
      request<void>('DELETE', `/api/push/subscriptions/${encodeURIComponent(subscriptionId)}`),
    /** Sends it a test notification. 410 push_gone: the push service dropped it and the server removed it; 502 push_failed. */
    testPushSubscription: async (subscriptionId: string) =>
      (
        await post<{ subscription: PushSubscriptionView }>(
          `/api/push/subscriptions/${encodeURIComponent(subscriptionId)}/test`,
        )
      ).subscription,

    // ---- devices and projects ----
    /** The account's presets, the one used last first, those never used after them (saved last first); removed ones left out. */
    listAgentPresets: () => get<AgentPresetState>('/api/agent-presets'),
    saveAgentPreset: (input: SaveAgentPresetInput) => post<AgentPresetState>('/api/agent-presets', input),
    useAgentPreset: (id: string) => post<AgentPresetState>(`/api/agent-presets/${encodeURIComponent(id)}/use`),
    /** Removes it (a tombstone, so it can be restored); 404 not_found when it is gone already. */
    deleteAgentPreset: (id: string) =>
      request<AgentPresetState>('DELETE', `/api/agent-presets/${encodeURIComponent(id)}`),
    /** Brings a removed one back with its id and its last use; 404 not_found when it is not removed. */
    restoreAgentPreset: (id: string) => post<AgentPresetState>(`/api/agent-presets/${encodeURIComponent(id)}/restore`),
    /** The initial session and follow-up rows the account's last new issue was saved with; null before the first. */
    getIssueChoices: () => get<IssueChoicesView>('/api/issue-choices'),
    herdr: async () => (await get<{ devices: HerdrDeviceView[] }>('/api/herdr')).devices,
    listDevices: async () => (await get<{ devices: Device[] }>('/api/devices')).devices,
    /** A device with its agents, checks and access, as last known: reading it probes nothing. */
    getDevice: async (deviceId: string) => (await get<{ device: DeviceDetail }>(`/api/devices/${deviceId}`)).device,
    /** Checks the device's tools and agents again; 503 dispatcher_offline while it is offline. */
    checkDevice: async (deviceId: string) =>
      (await post<{ device: DeviceDetail }>(`/api/devices/${deviceId}/check`)).device,
    /** Checks the device's macOS system permissions again without showing dialogs. */
    checkDevicePermissions: async (deviceId: string) =>
      (await post<{ device: DeviceDetail }>(`/api/devices/${deviceId}/permissions/check`)).device,
    /** Requests one macOS permission (or opens its System Settings pane) on the device. */
    requestDevicePermission: (
      deviceId: string,
      permission: DevicePermissionRequestId,
      input?: RequestDevicePermissionInput,
    ) =>
      post<RequestDevicePermissionResponse>(
        `/api/devices/${deviceId}/permissions/${encodeURIComponent(permission)}/request`,
        input ?? {},
      ),
    /** The device's processes and machine from its latest sample; null until the first one. Polled, never pushed. */
    getDeviceMonitor: async (deviceId: string) =>
      (await get<{ monitor: DeviceMonitor | null }>(`/api/devices/${deviceId}/monitor`)).monitor,
    /** The device's charts: 24h in 5-minute buckets, 7d in 30-minute ones, with the gaps where no sample came. */
    getDeviceMonitorHistory: (deviceId: string, range: MonitorRange) =>
      get<MonitorHistory>(`/api/devices/${deviceId}/monitor/history?${new URLSearchParams({ range })}`),
    /** What Vibench takes on every device, from the last time each was measured. Polled, never pushed. */
    getStorage: () => get<StorageResponse>('/api/storage'),
    /** A Coordinator's work report: what happened, from the host's records only, with its public titles. */
    getWorkReport: (id: string, signal?: AbortSignal) =>
      get<CoordinatorWorkReportResponse>(`/api/coordinators/${encodeURIComponent(id)}/work-report`, signal),
    /** The report's commits, read from the devices: `unavailable` with why when one cannot be read. */
    getWorkReportCommits: (id: string, signal?: AbortSignal) =>
      get<CoordinatorWorkReportCommits>(`/api/coordinators/${encodeURIComponent(id)}/work-report/commits`, signal),
    /** Rewrites the titles without a public title yet; 409 while a rewrite is running. */
    rewriteWorkReportLabels: (id: string) =>
      post<CoordinatorWorkReportLabels>(`/api/coordinators/${encodeURIComponent(id)}/work-report/rewrite`),
    /** The user's edits: a public title changed, hidden or let through as it is. */
    saveWorkReportLabels: (id: string, input: CoordinatorWorkReportLabelsInput) =>
      request<CoordinatorWorkReportLabels>(
        'PUT',
        `/api/coordinators/${encodeURIComponent(id)}/work-report/labels`,
        input,
      ),
    /**
     * The titles the user lets the command line put in its public version, with the text the page showed:
     * one whose text is not what the Server has, or that is not in 「可以放出」, is left out. Web login only.
     */
    confirmWorkReportLabels: (id: string, input: CoordinatorWorkReportConfirmationInput) =>
      request<CoordinatorWorkReportLabels>(
        'PUT',
        `/api/coordinators/${encodeURIComponent(id)}/work-report/confirmed`,
        input,
      ),
    /** Takes back every confirmation of this report: the command line puts out no title again. Web login only. */
    revokeWorkReportConfirmations: (id: string) =>
      request<CoordinatorWorkReportLabels>(
        'DELETE',
        `/api/coordinators/${encodeURIComponent(id)}/work-report/confirmed`,
      ),
    /** Starts measuring a device, or joins the one under way; 503 dispatcher_offline while it is offline. */
    measureStorage: (deviceId: string) =>
      post<StorageMeasureResponse>(`/api/storage/${encodeURIComponent(deviceId)}/measure`),
    /**
     * Ends a process group that belongs to no live session, as the latest sample has it: 409
     * process_not_unattributed when it no longer is, 503 dispatcher_offline while the device is offline.
     */
    endProcess: (deviceId: string, pid: number, startedAt: string) =>
      post<void>(`/api/devices/${deviceId}/processes/${pid}/end`, { startedAt }),
    /** The address other devices reach this one at over SSH, user@host[:port]; null clears it. */
    setSshTarget: async (deviceId: string, sshTarget: string | null) =>
      (await request<{ device: Device }>('PATCH', `/api/devices/${deviceId}`, { sshTarget })).device,
    setUpdateProxyAllowed: async (deviceId: string, updateProxyAllowed: boolean) =>
      (await request<{ device: Device }>('PATCH', `/api/devices/${deviceId}`, { updateProxyAllowed })).device,
    /** 409 device_is_master while it holds a project. Sessions running on it are not stopped. */
    removeDevice: (deviceId: string) => request<void>('DELETE', `/api/devices/${deviceId}`),
    /** Lets `subId` read the projects of `masterId` over SSH. Both have to be online. */
    authorizeAccess: async (subId: string, masterId: string) =>
      (await request<{ device: DeviceDetail }>('PUT', `/api/devices/${subId}/access/${masterId}`)).device,
    revokeAccess: (subId: string, masterId: string) =>
      request<void>('DELETE', `/api/devices/${subId}/access/${masterId}`),
    /** A code and the command that adds a new Mac with it; 503 public_url_missing without VIBENCH_PUBLIC_URL. */
    createPairing: (name?: string) => post<PairingCode>('/api/devices/pairings', name === undefined ? {} : { name }),
    /** Whether a code was used, and by which device: the new device is the one it names, once online. */
    getPairing: (pairingId: string) => get<PairingStatus>(`/api/devices/pairings/${encodeURIComponent(pairingId)}`),
    /** Each project with its issues counted per category and its latest activity. */
    listProjects: async () => (await get<{ projects: ProjectSummary[] }>('/api/projects')).projects,
    getProject: async (projectId: string, options?: { refreshGit?: boolean }) =>
      (await get<{ project: Project }>(`/api/projects/${projectId}${options?.refreshGit ? '?refreshGit=1' : ''}`))
        .project,
    addProject: async (input: { path: string; name?: string; deviceId?: string }) => {
      const { project, dir, restored } = await post<AddProjectResponse>('/api/projects', input);
      return { ...project, dir, restored };
    },
    /** Project 管理: every Project with the latest activity first, and the deleted ones that can be restored. */
    getProjectList: (signal?: AbortSignal) => get<ProjectListResponse>('/api/deck/project-list', signal),
    getProjectDetails: (projectId: string, signal?: AbortSignal) =>
      get<ProjectDetailsResponse>(`${projectPath(projectId)}/details`, signal),
    // ---- choosing a folder of a device (features/folder-picker/) ----
    getFolderPlaces: (deviceId: string, signal?: AbortSignal) =>
      get<FolderPlacesResponse>(foldersPath(deviceId, '/places'), signal),
    /** hidden: also the names that begin with a dot. */
    listFolders: (deviceId: string, path: string, { hidden }: { hidden: boolean }, signal?: AbortSignal) =>
      get<FoldersResponse>(foldersPath(deviceId, '', { path, ...(hidden && { hidden: '1' }) }), signal),
    checkFolder: (deviceId: string, path: string, signal?: AbortSignal) =>
      get<FolderCheckResponse>(foldersPath(deviceId, '/check', { path }), signal),
    createFolder: (deviceId: string, input: CreateFolderInput) =>
      post<CreateFolderResponse>(foldersPath(deviceId), input),
    /** 403 system_dialog_unavailable: this page is not on the Mac it would open on. */
    openFolderDialog: (deviceId: string, input: OpenFolderDialogInput) =>
      post<OpenFolderDialogResponse>(foldersPath(deviceId, '/dialog'), input),
    getFolderDialog: (deviceId: string, id: string, signal?: AbortSignal) =>
      get<FolderDialogResponse>(foldersPath(deviceId, `/dialog/${encodeURIComponent(id)}`), signal),
    closeFolderDialog: (deviceId: string, id: string) =>
      request<void>('DELETE', foldersPath(deviceId, `/dialog/${encodeURIComponent(id)}`)),
    /** Its folder is somewhere else now. 409 project_in_use while a Coordinator or a session is at work in it. */
    moveProject: async (projectId: string, path: string) =>
      (await request<{ project: Project }>('PATCH', projectPath(projectId), { path })).project,

    /** The name only: the folder keeps its own. */
    renameProject: async (projectId: string, name: string) =>
      (await request<{ project: Project }>('PATCH', projectPath(projectId), { name })).project,
    /** Ends what the input names, then deletes; 409 project_in_use with what runs now when that is something else. */
    deleteProject: (projectId: string, input: DeleteProjectInput) =>
      request<DeleteProjectResponse>('DELETE', projectPath(projectId), input),
    /** 409 device_removed: its device is no longer connected to this Vibench. */
    restoreProject: async (projectId: string) =>
      (await post<{ project: Project }>(`${projectPath(projectId)}/restore`)).project,

    listCategories: async (projectId: string) =>
      (await get<{ categories: Category[] }>(`/api/projects/${projectId}/categories`)).categories,
    moveIssue: (issueId: string, categoryId: string) =>
      post<StartResult>(`/api/issues/${issueId}/move`, {
        categoryId,
      } satisfies MoveIssueInput),

    // ---- coordinators (kb/plans/coordinator/first-ui.md) ----
    getDeckProjects: (signal?: AbortSignal) => get<DeckProjectsResponse>('/api/deck/projects', signal),
    listDeckIssues: (query: DeckIssuesQuery, signal?: AbortSignal) =>
      get<DeckIssuesResponse>('/api/deck/issues' + queryString(query), signal),
    getDeckIssue: (id: string, query: DeckIssueQuery = {}, signal?: AbortSignal) =>
      get<DeckIssueResponse>(deckIssuePath(id) + queryString(query), signal),
    listDeckCoordinators: (query: DeckScopeQuery = {}, signal?: AbortSignal) =>
      get<DeckCoordinatorsResponse>('/api/deck/coordinators' + queryString(query), signal),
    getDeckAttention: (query: DeckScopeQuery = {}, signal?: AbortSignal) =>
      get<DeckAttentionResponse>('/api/deck/attention' + queryString(query), signal),
    getDeckIssueEvents: (query: DeckScopeQuery = {}, signal?: AbortSignal) =>
      get<DeckIssueEventsResponse>('/api/deck/issue-events' + queryString(query), signal),
    getDeckStats: (query: DeckScopeQuery = {}, signal?: AbortSignal) =>
      get<DeckStatsResponse>('/api/deck/stats' + queryString(query), signal),
    getDeviceCoordinatorPreference: (deviceId: string, signal?: AbortSignal) =>
      get<DeviceCoordinatorPreferenceResponse>(
        '/api/devices/' + encodeURIComponent(deviceId) + '/coordinator-preference',
        signal,
      ),
    getDeckPreference: async (projectId: string, signal?: AbortSignal) =>
      (await get<DeckPreferenceResponse>('/api/deck/preference' + queryString({ projectId }), signal)).preference,
    createDeckIssue: (input: DeckCreateIssueInput) => post<DeckIssueWriteResponse>('/api/deck/issues', input),
    updateDeckIssue: (id: string, input: DeckUpdateIssueInput) =>
      request<DeckIssueWriteResponse>('PATCH', deckIssuePath(id), input),
    setDeckPlanned: (id: string, input: DeckPlannedInput) =>
      request<DeckIssueWriteResponse>('PUT', deckIssuePath(id) + '/planned', input),
    setDeckState: (id: string, input: DeckStateInput) =>
      request<DeckIssueWriteResponse>('PUT', deckIssuePath(id) + '/state', input),
    /** The account's pinned Coordinators and the order of its projects. */
    getDeckLayout: () => get<DeckLayout>('/api/deck/layout'),
    getStartSettings: () => get<StartSettings>('/api/deck/start-settings'),
    saveStartSettings: (input: StartSettings) => request<StartSettings>('PUT', '/api/deck/start-settings', input),
    /** Each list given replaces the whole one. Pushed to every page as deck.layout.updated. */
    saveDeckLayout: (input: SaveDeckLayoutInput) => request<DeckLayout>('PUT', '/api/deck/layout', input),
    startDeck: (input: DeckStartInput) => post<DeckStartResponse>('/api/deck/start', input),

    listCoordinators: () => get<CoordinatorListResponse>('/api/coordinators'),
    createCoordinator: (
      projectId: string,
      provider?: ClaudeProvider,
      options?: Omit<CreateCoordinatorInput, 'projectId' | 'provider'>,
    ) => post<CoordinatorDetail>('/api/coordinators', { projectId, provider, ...options }),
    listCoordinatorWorkerItems: (id: string, name: string, session: number, query: ItemsQuery = {}) =>
      get<CoordinatorWorkerItemsResponseVNext>(
        `/api/coordinators/${encodeURIComponent(id)}/workers/${encodeURIComponent(name)}/items${queryString({ ...query, session })}`,
      ),
    getCoordinator: (id: string, digests: Partial<CoordinatorOverviewRead['digests']> = {}) => {
      const have = Object.entries(digests)
        .map(([key, value]) => key + '.' + value)
        .join(',');
      return get<CoordinatorOverviewRead>(coordinatorPath(id) + queryString({ have: have || undefined }));
    },
    getCoordinatorTask: (id: string, n: number) => get<CoordinatorTaskDetail>(`${coordinatorPath(id)}/tasks/${n}`),
    /** `group`: the Questions' `askedEntry`. */
    getCoordinatorQuestionGroup: (id: string, group: number) =>
      get<CoordinatorQuestionGroupDetail>(`${coordinatorPath(id)}/question-groups/${group}`),
    /** Every Recap, or every Overview, written in it, the latest on top. */
    listCoordinatorCards: (id: string, kind: CoordinatorCardKind) =>
      get<CoordinatorCardsResponse>(`${coordinatorPath(id)}/cards${queryString({ kind })}`),
    markCoordinatorActive: (id: string, input: CoordinatorPresenceInput) =>
      request<Record<string, never>>('PUT', `${coordinatorPath(id)}/presence`, input),
    markCoordinatorRead: (id: string, input: CoordinatorReadInput) =>
      request<CoordinatorReadResponse>('PUT', `${coordinatorPath(id)}/read`, input),
    /** The user looked at what the deputy took, up to this entry. */
    markCoordinatorDeputySeen: (id: string, input: CoordinatorReadInput) =>
      request<CoordinatorDeputySeenResponse>('PUT', `${coordinatorPath(id)}/deputy-seen`, input),
    /** The user has this version before them in the viewer; the first time counts. */
    markCoordinatorArtifactOpened: (id: string, { n, version }: Pick<CoordinatorArtifact, 'n' | 'version'>) =>
      request<Record<string, never>>('PUT', `${coordinatorPath(id)}/artifacts/${n}/versions/${version}/opened`),
    inspectContext: (id: string, signal: AbortSignal) => {
      const base = coordinatorPath(id) + '/context';
      const session = (sid: string) => base + '/sessions/' + encodeURIComponent(sid);
      return {
        directory: () => get<ContextDirectory>(base, signal),
        page: (sid: string, q: { before?: string; after?: string; around?: string } = {}) =>
          get<ContextPage>(session(sid) + queryString(q), signal),
        record: (sid: string, key: string, cursor?: number) =>
          get<ContextRecord>(session(sid) + '/records/' + encodeURIComponent(key) + queryString({ cursor }), signal),
        makeup: (sid: string) => get<ContextMakeup>(session(sid) + '/makeup', signal),
        call: (seq: number) => get<ContextRow>(base + '/calls/' + seq, signal),
        search: (input: ContextSearch) => request<ContextPage>('POST', base + '/search', input, signal),
      };
    },
    getCoordinatorThread: (id: string, query: CoordinatorThreadQuery = {}) =>
      get<CoordinatorThreadPage>(`${coordinatorPath(id)}/thread${queryString(query)}`),
    /** Finds words in the whole Thread, whatever of it was read. The words are not in the address. */
    searchCoordinator: (id: string, input: CoordinatorSearchInput, signal: AbortSignal) =>
      request<CoordinatorSearchResponse>('POST', `${coordinatorPath(id)}/search`, input, signal),
    /** One entry with its content in full: a page cuts short what is over 64 KiB (`truncated`). */
    getCoordinatorEntry: (id: string, seq: number) =>
      get<CoordinatorEntryResponse>(`${coordinatorPath(id)}/thread/${seq}`),
    getCoordinatorBlock: (id: string, n: number) => get<CoordinatorBlockResponse>(`${coordinatorPath(id)}/blocks/${n}`),
    /** The words as typed. */
    answerCoordinatorQuestionGroup: (id: string, group: number, input: CoordinatorQuestionGroupAnswerInput) =>
      post<CoordinatorQuestionGroupAnswerResponse>(`${coordinatorPath(id)}/question-groups/${group}/answer`, input),
    cancelCoordinatorQuestions: (id: string, group: number, input: CoordinatorQuestionGroupCancelInput) =>
      post<CoordinatorQuestionGroupCancelResponse>(`${coordinatorPath(id)}/question-groups/${group}/cancel`, input),
    /**
     * The user's words to the Router as written, with the files uploaded for them (upl_…, at most 20):
     * then the words may be blank. Without files the body is the words alone, as before API 92.
     */
    /**
     * `target`: to a Worker (`to`), in its session (`via`), reactivating it when archived; without it the Server
     * reads an `@name` at the start of the words. `refs`: what the words point at, for the Router only (API 175).
     * The words go as written either way. `sendId`: what this page calls the message (API 185); sent again under
     * it, the Server answers the entry it wrote the first time.
     */
    sendCoordinatorMessage: (
      id: string,
      text: string,
      attachments: string[] = [],
      target: Omit<CoordinatorMessageInput, 'text' | 'attachments'> = {},
      signal?: AbortSignal,
    ) =>
      request<CoordinatorMessageResponse>(
        'POST',
        `${coordinatorPath(id)}/messages`,
        {
          text,
          ...(attachments.length > 0 && { attachments }),
          ...target,
        } satisfies CoordinatorMessageInput,
        signal,
      ),
    /** What the user's messages said of passages of one Artifact version (`A3-2`), oldest first; 404 for none of that ID. */
    listCoordinatorAnnotations: (id: string, artifact: string) =>
      get<CoordinatorArtifactAnnotationsResponse>(
        `${coordinatorPath(id)}/artifacts/${encodeURIComponent(artifact)}/annotations`,
      ),
    /** An acceptance page, whole, with what the user last said of its earlier versions; 404 for any other file. */
    getCoordinatorPage: (id: string, artifact: string) =>
      get<CoordinatorAcceptancePageResponse>(
        `${coordinatorPath(id)}/artifacts/${encodeURIComponent(artifact)}/page`,
      ),
    /** Cancels the user's words nobody was given yet; 409 coordinator_message_already_sent when it is too late. */
    cancelCoordinatorMessage: (id: string, seq: number) =>
      post<CoordinatorCancelMessageResponse>(`${coordinatorPath(id)}/messages/${seq}/cancel`),
    /** Interrupts the Worker's turn; 409 coordinator_worker_not_working when it has none. */
    interruptCoordinatorWorker: (id: string, name: string) =>
      post<CoordinatorWorkerActionResponse>(`${coordinatorPath(id)}/workers/${encodeURIComponent(name)}/interrupt`),
    archiveCoordinatorWorker: (id: string, name: string) =>
      post<CoordinatorWorkerActionResponse>(`${coordinatorPath(id)}/workers/${encodeURIComponent(name)}/archive`),
    takeOverCoordinatorWorker: (id: string, name: string) =>
      post<CoordinatorWorkerActionResponse>(`${coordinatorPath(id)}/workers/${encodeURIComponent(name)}/take-over`),
    handBackCoordinatorWorker: (id: string, name: string, summary = true) =>
      post<CoordinatorWorkerActionResponse>(`${coordinatorPath(id)}/workers/${encodeURIComponent(name)}/hand-back`, {
        summary,
      }),
    /**
     * Where the bytes of a Coordinator's stored file are (an attachment of the user's words, an
     * Artifact's snapshot), as fileUrl gives an issue's: the same bytes always, versions in the query.
     */
    coordinatorFileUrl: (id: string, fileId: string): string =>
      withVersionQuery(`${coordinatorPath(id)}/files/${encodeURIComponent(fileId)}`),
    // A Worker's input can outlive the Thread page with the upload. Read the snapshot's
    // own headers (http/file-headers.ts), never infer a preview type from a path in a message.
    coordinatorFileInfo: async (id: string, fileId: string) => {
      const { headers } = await raw('HEAD', `${coordinatorPath(id)}/files/${encodeURIComponent(fileId)}`);
      const disposition = headers.get('content-disposition') ?? '';
      const encoded = /"; filename\*=UTF-8''(.+)$/.exec(disposition)?.[1];
      const name = encoded ? decodeURIComponent(encoded) : /; filename="([^"]+)"$/.exec(disposition)?.[1];
      const mime = headers.get('content-type')?.split(';')[0];
      const size = Number(headers.get('content-length') ?? NaN);
      if (!name || !mime || !Number.isSafeInteger(size) || size < 0) throw new Error('附件信息不完整');
      return { name, mime, size };
    },
    /** The bytes of one, whole. */
    readCoordinatorFile: async (id: string, fileId: string): Promise<Blob> => {
      const response = await raw('GET', `${coordinatorPath(id)}/files/${encodeURIComponent(fileId)}`);
      return response.blob().catch((error: unknown) => {
        throw bodyFailure(response, error);
      });
    },
    /** The same file as a page (`?view=page`), as pageUrl gives an issue's HTML file. */
    coordinatorPageUrl: (id: string, fileId: string): string =>
      withVersionQuery(`${coordinatorPath(id)}/files/${encodeURIComponent(fileId)}?view=page`),
    /** The page with the script in it that lets the viewer mark a place of it (`?view=mark`). */
    coordinatorMarkUrl: (id: string, fileId: string): string =>
      withVersionQuery(`${coordinatorPath(id)}/files/${encodeURIComponent(fileId)}?view=mark`),
    /** The start of a Coordinator's stored text file (an Artifact, an attachment), as readFileText reads an issue's. */
    readCoordinatorFileText: (id: string, fileId: string, limit: number) =>
      readText(`${coordinatorPath(id)}/files/${encodeURIComponent(fileId)}`, limit),
    renameCoordinator: (id: string, title: string) =>
      request<CoordinatorRenameResponse>('PATCH', coordinatorPath(id), { title }),
    /** The day autopilot follows, what the user wrote for the deputy, and the Coordinators changed by hand. */
    getAutopilot: () => get<AutopilotSettings>('/api/autopilot'),
    /** 409 autopilot_day_changed when `was` is not the day any more. */
    saveAutopilotDay: (input: UpdateAutopilotDayInput) => request<AutopilotSettings>('PUT', '/api/autopilot/day', input),
    /** 409 deputy_preferences_changed when `was` is not the text any more. */
    saveDeputyPreferences: (input: UpdateDeputyPreferencesInput) =>
      request<AutopilotSettings>('PUT', '/api/autopilot/preferences', input),
    /** Whether the deputy looks at every Question by itself, whatever the level. */
    saveDeputyAlways: (input: UpdateDeputyAlwaysInput) =>
      request<AutopilotSettings>('PUT', '/api/autopilot/always', input),
    getDeputyPrompt: () => get<DeputyPrompt>('/api/autopilot/prompt'),
    /** 409 deputy_prompt_changed when `was` is not the text any more. */
    saveDeputyPrompt: (input: UpdateDeputyPromptInput) => request<DeputyPrompt>('PUT', '/api/autopilot/prompt', input),
    getDeputyAccuracy: () => get<DeputyAccuracy>('/api/autopilot/accuracy'),
    /** One more passage at the end of what the user wrote for the deputy, with the Question it came of. */
    addDeputyPassage: (input: DeputyPassageInput) =>
      post<DeputyPassageResponse>('/api/autopilot/preferences/passages', input),
    /** 409 deputy_preferences_changed once that passage was edited. */
    removeDeputyPassage: (version: number) =>
      request<void>('DELETE', `/api/autopilot/preferences/passages/${version}`),
    /** Has the deputy look at a group that waits for the user, who still answers it. */
    lookAtCoordinatorQuestions: (id: string, group: number) =>
      post<CoordinatorQuestionLookResponse>(`${coordinatorPath(id)}/questions/${group}/look`),
    /** The user looks at what the deputy said of it, which is noted; the answer has the words. */
    showCoordinatorQuestion: (id: string, n: number) =>
      post<CoordinatorQuestion>(`${coordinatorPath(id)}/questions/${n}/shown`),
    /** What the user says of a Question besides the answer; null or false takes it back. */
    setCoordinatorQuestionFeedback: (id: string, n: number, input: CoordinatorQuestionFeedbackInput) =>
      request<CoordinatorQuestion>('PATCH', `${coordinatorPath(id)}/questions/${n}/feedback`, input),
    /** The title, its quota alerts, Autopilot and muted notifications; the rest comes from the file and the Router. */
    updateCoordinator: (id: string, input: UpdateCoordinatorInput) =>
      request<CoordinatorRenameResponse>('PATCH', coordinatorPath(id), input),
    /** Its own guidelines, all of them; 409 guidelines_changed when `was` is not the list any more. */
    setCoordinatorGuidelines: (id: string, input: CoordinatorGuidelinesInput) =>
      request<CoordinatorRenameResponse>('PUT', `${coordinatorPath(id)}/guidelines`, input),
    /** A new Router session: now when it stopped on a batch, else at its next batch; none before it started. */
    switchCoordinatorRouterModel: (id: string, input: CoordinatorRouterModelInput) =>
      post<CoordinatorRouterSwitchResponse>(`${coordinatorPath(id)}/router/switch-model`, input),
    setCoordinatorRouterThreshold: (id: string, input: CoordinatorRouterThresholdInput) =>
      post<CoordinatorRetryResponse>(`${coordinatorPath(id)}/router/switch-threshold`, input),
    switchCoordinatorRouter: (id: string) =>
      post<CoordinatorRouterSwitchResponse>(`${coordinatorPath(id)}/router/switch-session`),
    /** A new session for a full-context Worker at its next input. */
    setCoordinatorWorkerDisplay: (id: string, name: string, input: WorkerDisplayInput) =>
      request<WorkerDisplayResponse>('PATCH', `${coordinatorPath(id)}/workers/${encodeURIComponent(name)}`, input),
    switchCoordinatorWorker: (id: string, name: string) =>
      post<CoordinatorWorkerSwitchResponse>(
        `${coordinatorPath(id)}/workers/${encodeURIComponent(name)}/switch-session`,
      ),
    reloadCoordinatorPreference: (id: string) =>
      post<CoordinatorPreferenceReloadResponse>(`${coordinatorPath(id)}/preference/reload`),
    endCoordinator: (id: string) => post<CoordinatorLifecycleResponse>(`${coordinatorPath(id)}/end`),
    reopenCoordinator: (id: string) => post<CoordinatorLifecycleResponse>(`${coordinatorPath(id)}/reopen`),
    /** Stops the block the Router is on; 409 coordinator_router_not_processing when it waits or has stopped. */
    interruptCoordinatorRouter: (id: string, input: CoordinatorRouterInterruptInput) =>
      post<CoordinatorRetryResponse>(`${coordinatorPath(id)}/router/interrupt`, input),
    decideCoordinatorTool: (id: string, key: string, input: CoordinatorToolDecisionInput) =>
      post<CoordinatorToolDecisionResponse>(
        `${coordinatorPath(id)}/tool-confirmations/${encodeURIComponent(key)}`,
        input,
      ),
    retryCoordinatorRouter: (id: string) => post<CoordinatorRetryResponse>(`${coordinatorPath(id)}/router/retry`),

    // ---- issues ----
    getWorkbench: () => get<WorkbenchList>('/api/workbench'),
    listActivities: async (issueId: string) =>
      (await get<{ activities: IssueActivity[] }>(`/api/issues/${issueId}/activities`)).activities,
    addIssueComment: async (issueId: string, input: IssueCommentInput) =>
      (await post<IssueCommentResponse>(`/api/issues/${issueId}/comments`, input)).activity,
    acceptIssue: async (issueId: string, input: EndIssueInput = {}) =>
      (await post<{ issue: Issue }>(`/api/issues/${issueId}/accept`, input)).issue,
    cancelIssue: async (issueId: string, input: CancelIssueInput = {}) =>
      (await post<{ issue: Issue }>(`/api/issues/${issueId}/cancel`, input)).issue,
    reopenIssue: async (issueId: string) => (await post<{ issue: Issue }>(`/api/issues/${issueId}/reopen`)).issue,
    shelveIssue: async (issueId: string, input: ShelveIssueInput = {}) =>
      (await post<{ issue: Issue }>(`/api/issues/${issueId}/shelve`, input)).issue,
    listIssues: async (projectId: string) =>
      (await get<{ issues: Issue[] }>(`/api/projects/${projectId}/issues`)).issues,
    /** Every Issue as references to it show it, the highest number first. */
    listIssueRefs: async (projectId: string) =>
      (await get<IssueRefsResponse>(`/api/projects/${projectId}/issues/refs`)).issues,
    getIssue: async (issueId: string) => (await get<{ issue: Issue }>(`/api/issues/${issueId}`)).issue,
    createIssue: (projectId: string, input: IssueInput, { start }: { start: boolean }) =>
      post<StartResult>(`/api/projects/${projectId}/issues`, { ...input, start }),
    updateIssue: async (issueId: string, changes: UpdateIssueInput) =>
      (await request<{ issue: Issue }>('PATCH', `/api/issues/${issueId}`, changes)).issue,
    /**
     * Holds a file for a day as an upload (upl_…), to be one of an issue's attachments when the issue is
     * saved with its id. `name` as the file is called, made safe by the server too; the size of an image
     * as the browser measured it. 413 request_too_large over 16 MB.
     */
    uploadAttachment: async (
      file: Blob,
      meta: { name: string; width: number | null; height: number | null },
      { signal, onProgress }: { signal?: AbortSignal; onProgress?: (percent: number) => void } = {},
    ) => {
      const query = new URLSearchParams({ name: meta.name });
      if (meta.width !== null && meta.height !== null) {
        query.set('width', String(meta.width));
        query.set('height', String(meta.height));
      }
      return (
        await request<{ upload: AttachmentUpload }>(
          'POST',
          `/api/attachments?${query}`,
          file,
          signal,
          onProgress && ((bytes) => onProgress((100 * bytes) / file.size)),
        )
      ).upload;
    },
    startIssue: (issueId: string, input: StartIssueInput = {}) =>
      post<StartResult>(`/api/issues/${issueId}/start`, input),
    /** The first message starting this issue would send now, and `origin` when a prompt made it. */
    issuePreview: (issueId: string) => get<IssuePreview>(`/api/issues/${issueId}/preview`),

    // ---- the submissions and their files ----
    /**
     * Every submission of the issue, all kinds (verifications, Code Reviews, artifacts submissions),
     * oldest first: a page filters by kind.
     */
    listSubmissions: async (issueId: string): Promise<Submission[]> =>
      (await get<SubmissionList>(`/api/issues/${issueId}/submissions`)).submissions,
    /**
     * Deletes a batch of artifacts the agent submitted, with the artifact versions it brought: an
     * artifact without another version goes as a whole (deleted.itemIds), the others lose these
     * versions (deleted.versionIds). 422 for a verification or a Code Review; 409 issue_ended.
     */
    deleteArtifacts: (issueId: string, submissionId: string) =>
      request<DeleteArtifactsResponse>('DELETE', `/api/issues/${issueId}/submissions/${submissionId}`),
    /**
     * Where the bytes of a stored file are, exactly as submitted (an artifact, evidence, a report, an
     * attachment): an image's `src`, a download, a PDF opened in a new tab. Same origin, so the login
     * cookie goes with it; the element sends no headers, so the versions go in the query and the
     * server refuses a mismatch.
     */
    fileUrl: (issueId: string, fileId: string): string => withVersionQuery(filePath(issueId, fileId)),
    /**
     * Where an HTML file is shown as a page, in its frame and in a new tab (`?view=page`): a page
     * fragment (the design skill's format, no <!doctype> or <html>) after the skeleton the server puts
     * in front, a complete document as it was submitted. A download still takes fileUrl.
     */
    pageUrl: (issueId: string, fileId: string): string => withVersionQuery(`${filePath(issueId, fileId)}?view=page`),
    /**
     * Where an HTML file is as a plan's embedded preview frames it (`?view=embed`): the page as
     * pageUrl gives it, its own CSP and refresh metas taken out, and at its end the script that
     * reports its size to the frame's parent (lib/embed-size.ts reads it). Up to EMBED_LIMIT; a
     * larger file is answered 413 `file_too_large`, which a frame shows as text: ask the file's size
     * before framing it. Any other type comes as fileUrl gives it.
     */
    embedUrl: (issueId: string, fileId: string): string => withVersionQuery(`${filePath(issueId, fileId)}?view=embed`),
    /**
     * The text of a text file (a report, a log, a text, JSON, CSV) up to `limit` bytes, and whether
     * more follows: asked for only that far and one byte more (Range), so that a big log on its
     * device is not read whole, and read no further whatever comes. An empty file has no range to
     * give (416).
     */
    readFileText: (issueId: string, fileId: string, limit: number) => readText(filePath(issueId, fileId), limit),
    /**
     * How a file stands now: stored when submitted, or, read from its device, there unchanged,
     * changed, gone, the device offline, or unreadable. A file the device cannot give is still a 200
     * with its state; only the request failing is an ApiError.
     */
    fileState: (issueId: string, fileId: string) => get<FileState>(`${filePath(issueId, fileId)}/state`),

    // ---- a worktree issue's worktree ----
    /** The first message of a merge session as it would be sent now, and the branch it merges into. */
    mergePreview: (issueId: string) => get<MergePreview>(`/api/issues/${issueId}/merge/preview`),
    /**
     * Stops the current session and starts a merge session in the worktree. `interrupt`: the current
     * session is at work and the user agreed to stop it (409 issue_busy otherwise).
     */
    mergeIssue: (issueId: string, input: MergeIssueInput) => post<StartResult>(`/api/issues/${issueId}/merge`, input),
    /** The first message of a rebase session as it would be sent now, the branch it rebases onto, the Agent it suggests. */
    rebasePreview: (issueId: string) => get<RebasePreview>(`/api/issues/${issueId}/rebase/preview`),
    /**
     * Stops the current session and starts a rebase session in the worktree, `interrupt` as for merging.
     * It does not take the project directory: no queue.
     */
    rebaseIssue: (issueId: string, input: RebaseIssueInput) =>
      post<StartResult>(`/api/issues/${issueId}/rebase`, input),
    /**
     * Moves a task branch with no commits of its own to its target, no agent; 409 worktree_not_fast_forward or
     * worktree_dirty when git says otherwise than the last look, worktree_busy while an agent works.
     */
    fastForwardWorktree: async (issueId: string) =>
      (await post<{ issue: Issue }>(`/api/issues/${issueId}/worktree/fast-forward`)).issue,

    // ---- the main branch: holding it, the queue for it (kb/docs/server-api.md「主分支持有与排队」) ----
    /** 释放主分支: the issue lets the place it holds go; 409 not_holding, main_release_busy. */
    releaseMainBranch: async (issueId: string) =>
      (await post<{ issue: Issue }>(`/api/issues/${issueId}/main-branch/release`)).issue,
    /** 取消排队: the issue is back as it was before it queued; 409 not_queued. */
    cancelQueue: async (issueId: string) =>
      (await request<{ issue: Issue }>('DELETE', `/api/issues/${issueId}/queue`)).issue,
    /** 立即开始: what the queue entry waits to do, now, while others hold the place. */
    runQueuedNow: (issueId: string) => post<StartResult>(`/api/issues/${issueId}/queue/now`),
    /** Looks at the worktree again now; a failed look is in `worktree.problem`, 503 while the master is offline. */
    switchToWorktree: async (issueId: string, input: SwitchToWorktreeInput = {}) =>
      (await post<{ issue: Issue }>(`/api/issues/${issueId}/worktree`, input)).issue,
    refreshWorktree: async (issueId: string) =>
      (await post<{ issue: Issue }>(`/api/issues/${issueId}/worktree/refresh`)).issue,
    /** Makes the worktree again at its path. Queued: the issue comes back as it is, the result by push. */
    rebuildWorktree: async (issueId: string) =>
      (await post<{ issue: Issue }>(`/api/issues/${issueId}/worktree/rebuild`)).issue,
    /** Recycles an ended issue's worktree again; `force` drops its uncommitted changes. Queued like rebuilding. */
    recycleWorktree: async (issueId: string, input: RecycleWorktreeInput = {}) =>
      (await post<{ issue: Issue }>(`/api/issues/${issueId}/worktree/recycle`, input)).issue,
    /**
     * The first message the form's issue would start with, as the server composes it for its initial
     * session (the design prompt rendered, `origin: 'design'`, or the description).
     */
    previewPrompt: (input: IssuePreviewInput) => post<IssuePreview>('/api/issues/preview', input),

    // ---- the prompts the user can change ----
    /** One copy per account, shared by every project: the user's own text, or the default. */
    listPrompts: async () => (await get<PromptList>('/api/prompts')).prompts,
    /** Saved exactly as written; 400 invalid_request for blank text or a {{name}} with no variable. */
    savePrompt: async (key: string, content: string) =>
      (await request<{ prompt: PromptView }>('PUT', promptPath(key), { content })).prompt,
    /** Back to the default: the user's own text is dropped. */
    resetPrompt: async (key: string) => (await request<{ prompt: PromptView }>('DELETE', promptPath(key))).prompt,
    /**
     * `content` rendered as a session would get it, with sample values or the issue's (its worktree);
     * checked the way saving checks it. Nothing is saved.
     */
    promptPreview: async (key: string, input: PromptPreviewInput) =>
      (await post<PromptPreview>(`${promptPath(key)}/preview`, input)).text,
    /** What the side agent that finds summaries runs on, set under the Reporter prompt: Claude only. */
    getSideAgentSettings: async () => (await get<{ settings: SideAgentSettings }>('/api/side-agent-settings')).settings,
    /** Saved as sent; whether a device has the model is seen when the side agent starts there. */
    saveSideAgentSettings: async (input: SaveSideAgentSettingsInput) =>
      (await request<{ settings: SideAgentSettings }>('PUT', '/api/side-agent-settings', input)).settings,
    /** What Code Review and verification sessions run on by default, set under their prompts; null: 与执行相同. */
    getFollowUpAgentSettings: async () =>
      (await get<{ settings: FollowUpAgentSettings }>('/api/follow-up-agent-settings')).settings,
    /** One of the two saved as sent, or dropped (null); whether a device has the model is seen when the follow-up starts. */
    saveFollowUpAgentSettings: async (input: SaveFollowUpAgentSettingsInput) =>
      (await request<{ settings: FollowUpAgentSettings }>('PUT', '/api/follow-up-agent-settings', input)).settings,
    /** How new Claude sessions run (Agents 页), with the built-in default beside it. */
    getClaudeRuntimeSettings: () => get<ClaudeRuntimeSettings>('/api/claude-runtime-settings'),
    /** Saved as sent, all five items; null goes back to the built-in default. Bad or repeated skill names: 400. */
    saveClaudeRuntimeSettings: (input: SaveClaudeRuntimeSettingsInput) =>
      request<ClaudeRuntimeSettings>('PUT', '/api/claude-runtime-settings', input),
    getClaudeApiCredentials: () => get<ClaudeApiCredentialsView>('/api/claude-api-credentials'),
    saveClaudeApiCredentials: (input: SaveClaudeApiCredentialsInput) =>
      request<ClaudeApiCredentialsView>('PUT', '/api/claude-api-credentials', input),
    clearClaudeApiCredentials: () => request<void>('DELETE', '/api/claude-api-credentials'),
    testClaudeApiCredentials: (input?: TestClaudeApiCredentialsInput) =>
      post<TestClaudeApiCredentialsResult>('/api/claude-api-credentials/test', input),

    // ---- the account's appearance: the signal colours and the categories of 待你处理 ----
    /** The preset and what the user changed from it; the default (customized false) until they save. */
    getAppearance: () => get<Appearance>('/api/appearance'),
    /** The whole settings, replacing what was saved; null back to the default. Pushed to every page as appearance.updated. */
    /** 设置向导: which of the six steps are done; every decision answers with the whole again. */
    getSetupGuide: () => get<SetupGuide>('/api/setup-guide'),
    decideSetupGuide: (input: SetupGuideAction) => post<SetupGuide>('/api/setup-guide', input),
    saveAppearance: (input: SaveAppearanceInput) => request<Appearance>('PUT', '/api/appearance', input),

    // ---- which of a Coordinator's notices the account wants, and with what sound (通知类型) ----
    /** The defaults (updatedAt null) until the user saves. */
    getNotificationSettings: () => get<NotificationPreferences>('/api/notification-settings'),
    /** The whole settings, replacing what was saved. Pushed to the account's pages as notification_settings.updated. */
    saveNotificationSettings: (input: SaveNotificationSettingsInput) =>
      request<NotificationPreferences>('PUT', '/api/notification-settings', input),
    /**
     * A sound the user recorded, as the WAV file `encodeWav` makes; the answer has it last. 409 sound_limit_reached
     * with twelve of them, 400 sound_invalid for any other file.
     */
    addNotificationSound: (name: string, wav: Uint8Array<ArrayBuffer>) =>
      post<NotificationPreferences>(
        `/api/notification-sounds?${new URLSearchParams({ name })}`,
        new Blob([wav], { type: 'audio/wav' }),
      ),
    /** Its file, whole: the same bytes always. */
    readNotificationSound: async (id: string): Promise<ArrayBuffer> => {
      const response = await raw('GET', notificationSoundPath(id));
      return response.arrayBuffer().catch((error: unknown) => {
        throw bodyFailure(response, error);
      });
    },
    renameNotificationSound: (id: string, name: string) =>
      request<NotificationPreferences>('PATCH', notificationSoundPath(id), {
        name,
      } satisfies RenameNotificationSoundInput),
    /** The types that have it are back to their defaults in the answer. */
    removeNotificationSound: (id: string) => request<NotificationPreferences>('DELETE', notificationSoundPath(id)),

    // ---- session templates, which draft the first message of a new session ----
    /** The built-in 返工 first (the rework prompt), then the user's own in the order they were made. */
    listSessionTemplates: async () => (await get<SessionTemplateList>('/api/session-templates')).templates,
    /** Saved exactly as written; 409 template_title_taken when another template has the title. */
    createSessionTemplate: async (input: SaveSessionTemplateInput) =>
      (await post<{ template: SessionTemplate }>('/api/session-templates', input)).template,
    /** One of the user's own; the built-in one is 409 template_builtin (its content is the rework prompt). */
    updateSessionTemplate: async (id: string, input: SaveSessionTemplateInput) =>
      (await request<{ template: SessionTemplate }>('PUT', templatePath(id), input)).template,
    deleteSessionTemplate: (id: string) => request<void>('DELETE', templatePath(id)),
    /** The template filled in with the issue's values as they are now, and the name it gives a session. */
    renderSessionTemplate: (issueId: string, id: string) =>
      post<RenderedTemplate>(`/api/issues/${issueId}/session-templates/${encodeURIComponent(id)}/render`),

    // ---- sessions ----
    /**
     * Adds a session to a started issue; it becomes the main session, the main one stopped. The
     * name, title and first message go as written. `interrupt`: the main session is at work and the
     * user agreed to stop it (409 issue_busy otherwise). A 2xx can still carry a startError.
     */
    createSession: (issueId: string, input: CreateSessionInput) =>
      post<StartResult>(`/api/issues/${issueId}/sessions`, input),
    listTurnReports: async (sessionId: string) =>
      (await get<{ reports: TurnReport[] }>(`/api/sessions/${sessionId}/reports`)).reports,
    getSession: async (sessionId: string) => (await get<{ session: Session }>(`/api/sessions/${sessionId}`)).session,
    deleteSession: async (sessionId: string) =>
      (await request<{ issue: Issue }>('DELETE', `/api/sessions/${sessionId}`)).issue,
    deleteSessions: async (issueId: string) =>
      (await request<{ issue: Issue }>('DELETE', `/api/issues/${issueId}/sessions`)).issue,
    /** Changes what the session is said to do, exactly as written; null (or blank) leaves it without one. */
    updateSessionTitle: async (sessionId: string, title: string | null) =>
      (
        await request<{ session: Session }>('PATCH', `/api/sessions/${sessionId}`, {
          title,
        } satisfies UpdateSessionInput)
      ).session,
    /**
     * Has the server read the summary the session wrote again, or look for it (`relocate`, or no file
     * known yet). Returns the session as the refresh left it by then; what follows arrives pushed.
     */
    reportSession: async (sessionId: string) =>
      (await post<{ session: Session }>(`/api/sessions/${sessionId}/report`, {})).session,
    listItems: (sessionId: string, query: ItemsQuery = {}) =>
      get<ItemPage>(`/api/sessions/${sessionId}/items${queryString(query)}`),
    getItem: async (sessionId: string, itemId: number) =>
      (await get<{ item: ItemWithDetail }>(`/api/sessions/${sessionId}/items/${itemId}`)).item,
    sendMessage: (sessionId: string, text: string) =>
      post<SendMessageResult>(`/api/sessions/${sessionId}/messages`, { text }),
    compact: (sessionId: string) => post<CompactResult>(`/api/sessions/${sessionId}/compact`, {}),
    interrupt: async (sessionId: string) =>
      (await post<{ session: Session }>(`/api/sessions/${sessionId}/interrupt`)).session,
    /** Stops an idle session's process, leaving it paused (暂停连接); 409 session_not_idle when it may not be released. */
    releaseSession: (sessionId: string) => post<void>(`/api/sessions/${sessionId}/release`),
    resumeSession: (sessionId: string, text?: string) =>
      post<StartResult>(`/api/sessions/${sessionId}/resume`, text === undefined ? {} : { text }),
    /**
     * Waiting for the usage limit: the server sends Claude Code's continue message now, to the
     * process or with a resume. A 2xx can still carry a startError, as a resume does.
     */
    continueSession: (sessionId: string) => post<StartResult>(`/api/sessions/${sessionId}/continue`),
    /** Turns off the continue the server set for the reset time; the issue still waits for the limit. */
    cancelAutoContinue: async (sessionId: string) =>
      (await post<{ issue: Issue }>(`/api/sessions/${sessionId}/auto-continue/cancel`)).issue,
    getRequest: async (sessionId: string, requestId: string) =>
      (await get<{ item: RequestItem }>(`/api/sessions/${sessionId}/requests/${encodeURIComponent(requestId)}`)).item,
    cancelRequest: async (sessionId: string, requestId: string) =>
      (await post<{ item: RequestItem }>(`/api/sessions/${sessionId}/requests/${encodeURIComponent(requestId)}/cancel`))
        .item,
    answerRequest: async (sessionId: string, requestId: string, answer: RequestAnswer) =>
      (await post<{ item: RequestItem }>(`/api/sessions/${sessionId}/requests/${requestId}/answer`, answer)).item,
    /** Allows or denies a tool claude asked to use. Returns the request, now answered. */
    decideRequest: async (sessionId: string, requestId: string, decision: PermissionDecision) =>
      (await post<{ item: RequestItem }>(`/api/sessions/${sessionId}/requests/${requestId}/decide`, decision)).item,

    // ---- the items of an issue, and the plan review ----
    /** What the issue has (its plan), oldest first, each with its versions without their content. */
    listIssueItems: async (issueId: string) =>
      (await get<{ items: IssueItem[] }>(`/api/issues/${issueId}/items`)).items,
    /** One version with its text. `version` is its number, as the address of the review page has it. */
    getItemVersion: async (issueId: string, itemId: string, version: number | string) =>
      (await get<{ version: IssueItemVersionWithContent }>(versionPath(issueId, itemId, version))).version,
    /** Replaces the version's unsent review with this one. Returns the version carrying it. */
    saveReview: async (issueId: string, itemId: string, version: number, review: PlanReview) =>
      (await request<{ version: IssueItemVersion }>('PUT', `${versionPath(issueId, itemId, version)}/review`, review))
        .version,
    /** Sends the review to claude, which then revises the plan. Returns the version, now sent back. */
    revisePlan: async (issueId: string, itemId: string, version: number, review: PlanReview) =>
      (await post<{ version: IssueItemVersion }>(`${versionPath(issueId, itemId, version)}/revise`, review)).version,
    /**
     * Deletes the issue's plan with all its versions. 409 plan_busy while a session still waits for
     * an answer to one of them, or one is being sent back or executed. Returns the issue.
     */
    deletePlan: async (issueId: string, itemId: string) =>
      (await request<{ issue: Issue }>('DELETE', `/api/issues/${issueId}/items/${itemId}`)).issue,
    /**
     * Deletes one version of the plan; its number is not used again. 409 plan_busy while a session
     * waits for an answer to this version, or it is being sent back or executed. The only version
     * left takes the whole plan: its item is then in deleted.itemIds.
     */
    deletePlanVersion: (issueId: string, itemId: string, version: number) =>
      request<DeletePlanVersionResponse>('DELETE', versionPath(issueId, itemId, version)),
    /**
     * The agents and models a device offers for the project; a sub-device needs the master's access
     * first. Without a project (the side agent's model on the prompts page), the device's own. With an agent,
     * that one alone, without waiting for the others' checks.
     */
    listAgents: async (deviceId: string, projectId: string | undefined, refresh = false, agent?: AgentId) =>
      (await get<{ agents: AgentEntry[] }>(agentsPath(deviceId, projectId, refresh, agent))).agents,
    /** The installed and the newest version of each agent, and its update. Waits for the device when it has to ask it. */
    listAgentVersions: async (deviceId: string) =>
      (await get<AgentVersionsResponse>(`/api/devices/${deviceId}/agents/versions`)).versions,
    /** Answers as soon as the device was told to run the agent's own update command: listAgentVersions says how it goes. */
    updateAgent: async (deviceId: string, agent: AgentId) =>
      (await post<AgentUpdateResponse>(`/api/devices/${deviceId}/agents/${agent}/update`)).version,
    /**
     * Ends the planning session and starts a new one that carries this version of the plan out.
     * Without a device it runs where the plan was made. Preparing another device that fails is a
     * non-2xx (409 master_dirty asks to confirm), and the plan still waits.
     */
    executePlan: (issueId: string, itemId: string, version: number, input?: ExecutePlanInput) =>
      post<ExecuteResult>(`${versionPath(issueId, itemId, version)}/execute`, input ?? {}),
  };
}

function cliAuthorizationPath(userCode: string): string {
  return `/api/cli/authorizations/${encodeURIComponent(userCode)}`;
}

function terminalPath(viewer: string, suffix = ''): string {
  return `/api/herdr/terminal/${encodeURIComponent(viewer)}${suffix}`;
}

const foldersPath = (deviceId: string, more = '', query: Record<string, string> = {}) => {
  const params = new URLSearchParams(query).toString();
  return `/api/devices/${encodeURIComponent(deviceId)}/folders${more}${params && `?${params}`}`;
};
const projectPath = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}`;

function agentsPath(deviceId: string, projectId: string | undefined, refresh: boolean, agent?: AgentId): string {
  const params = new URLSearchParams();
  if (projectId !== undefined) params.set('projectId', projectId);
  if (refresh) params.set('refresh', '1');
  if (agent !== undefined) params.set('agent', agent);
  const text = params.toString();
  return `/api/devices/${deviceId}/agents${text === '' ? '' : `?${text}`}`;
}

/** The body's first bytes, past `limit` by at most one chunk; the rest is not read. */
async function readUpTo(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let held = 0;
  while (held <= limit) {
    const { done, value } = await reader.read();
    if (done) return joined(chunks, held);
    chunks.push(value);
    held += value.length;
  }
  await reader.cancel();
  return joined(chunks, held);
}

function joined(chunks: Uint8Array[], length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

const notificationSoundPath = (id: string) => `/api/notification-sounds/${encodeURIComponent(id)}`;

function promptPath(key: string): string {
  return `/api/prompts/${encodeURIComponent(key)}`;
}

function coordinatorPath(id: string): string {
  return `/api/coordinators/${encodeURIComponent(id)}`;
}

function templatePath(id: string): string {
  return `/api/session-templates/${encodeURIComponent(id)}`;
}

function versionPath(issueId: string, itemId: string, version: number | string): string {
  return `/api/issues/${issueId}/items/${itemId}/versions/${version}`;
}

function filePath(issueId: string, fileId: string): string {
  return `/api/issues/${issueId}/files/${fileId}`;
}

async function readError(response: Response): Promise<ApiError> {
  const body = await response.json().catch(() => undefined);
  const error = isErrorBody(body) ? body.error : undefined;
  const retryAfter = Number(response.headers.get('retry-after'));
  const ErrorType =
    response.status >= 500 &&
    (typeof headerVersions(response.headers) !== 'object' || typeof error?.message !== 'string')
      ? UnconfirmedResponseError
      : ApiError;
  return new ErrorType(
    response.status,
    error?.code ?? `http_${response.status}`,
    error?.message ?? (response.statusText || `HTTP ${response.status}`),
    error?.detail,
    Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    error?.code === 'passkey_unknown' && typeof error.userId === 'string' ? error.userId : undefined,
    error?.code === 'main_branch_busy' && Array.isArray(error.issues)
      ? error.issues
          .filter(
            (item): item is MainBranchBusyError['issues'][number] =>
              !!item &&
              typeof item.id === 'string' &&
              typeof item.number === 'number' &&
              typeof item.title === 'string',
          )
          .map((item) => ({
            ...item,
            status: typeof item.status === 'string' ? item.status : '',
            queued: item.queued === true,
          }))
      : undefined,
    error?.code === 'project_in_use' ? error.use : undefined,
  );
}

interface ErrorBody {
  error: {
    code: string;
    message: string;
    detail?: string;
    userId?: unknown;
    issues?: MainBranchBusyError['issues'];
    use?: ProjectUse;
  };
}

function isErrorBody(body: unknown): body is ErrorBody {
  if (typeof body !== 'object' || body === null || !('error' in body)) return false;
  const { error } = body;
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string';
}

function deckIssuePath(id: string) {
  return '/api/deck/issues/' + encodeURIComponent(id);
}

function queryString(
  query:
    | DeckScopeQuery
    | DeckIssuesQuery
    | DeckIssueQuery
    | ItemsQuery
    | CoordinatorThreadQuery
    | { have?: string }
    | { kind: CoordinatorCardKind }
    | { before?: string; after?: string; around?: string; cursor?: number }
    | CoordinatorWorkerItemsQuery,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}
