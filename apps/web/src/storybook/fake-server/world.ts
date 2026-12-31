import type { AgentPreset, DeviceCoordinatorPreferenceResponse } from '@/lib/api/types.ts';
import type { ApiClient } from '@/lib/api/client.ts';
import type { FakeVersion } from './agent-versions.ts';
import type { HeldUpload } from './attachments.ts';
import type { ContextMakeup, SetupGuide } from '@vibench/http';
import type { InstallFacts } from '@/lib/app-install.ts';
import type { ConnectionMode } from '@/lib/connection/version-control.ts';
import type { VersionPair } from '@/lib/connection/versions.ts';

import type {
  AgentEntry,
  AgentId,
  AppearanceSettings,
  DeckLayout,
  StartSettings,
  AutopilotSettings,
  DeputyAccuracy,
  DeputyPrompt,
  NotificationPreferences,
  AuthMethods,
  Category,
  ClaudeApiCredentialsView,
  ClaudeRuntime,
  CoordinatorPreference,
  Device,
  DeviceDetail,
  DevicePermissionOutcome,
  DevicePermissionReport,
  DevicePermissionRequestId,
  DevicePermissionRequestMode,
  ExecutePlanInput,
  FollowUpAgentSettings,
  FollowUpKind,
  HostRelayStatus,
  Issue,
  IssueActivity,
  IssueChoices,
  IssueItem,
  IssueItemVersion,
  Item,
  ItemDetail,
  PairingStatus,
  Passkey,
  PermissionDecision,
  PlanReview,
  Project,
  ProtocolError,
  PushNoticeEntry,
  PushSubscribeInput,
  PushSubscriptionView,
  SideAgentSettings,
  Submission,
  SubmissionKind,
  TestClaudeApiCredentialsResult,
  TurnReport,
  User,
  WebAuthnJSON,
} from '@/lib/api/types.ts';
import type { PushEnvironment } from '@/lib/push-support.ts';
import type { RecordingFault } from '@/app/recorder.ts';
import type { SoundState } from '@/app/sound-player.ts';

// What the pretend server holds for one story (the world, built with the helpers in fixtures.ts and
// the scenes), how a call can answer instead of working, and what came in, for the story to check.

/** A non-2xx answer, as the server would send it. */
export interface Failure {
  status: number;
  code: string;
  message: string;
  detail?: string;
  retryAfterSeconds?: number;
  /** 401 passkey_unknown: the user the refused key was made for. */
  userId?: string;
  /** 409 project_in_use: what runs in the Project now. */
  use?: import('@vibench/http').ProjectUse;
  /**
   * The server turned the call down before writing anything (refuse in fixtures.ts). Only
   * sendMessage tells it apart: a message that fails otherwise stays on the timeline, undelivered.
   */
  refused?: true;
}

/**
 * How a call answers instead of working: fail with an error, never answer (to see the
 * waiting state), or, for the start-like calls, answer 2xx with a startError. `holdResponse`
 * runs work and its pushes first, then waits for the story to release the response explicitly.
 */
type Answer =
  | { delayMs: number }
  | { fail: Failure }
  | { hang: true }
  | { startError: ProtocolError }
  | { holdResponse: true }
  | { holdResponse: true; startError: ProtocolError };

type Counted<T> = T extends { state: 'offline' | 'timeout' | 'failed' }
  ? never
  : Omit<T, 'agent' | 'model' | 'effort' | 'device'>;
/** A device's answer to `sessions.context`: what the server adds is not in it. */
export type DeviceContext = Counted<ContextMakeup>;

export interface ReceivedDecision {
  sessionId: string;
  requestId: string;
  decision: PermissionDecision;
}

/** The version of an issue's plan a write call names: the item and the version's number. */
export interface VersionRef {
  issueId: string;
  itemId: string;
  version: number;
}

/** A version's review as it arrived: saved as a draft, or sent to claude. */
export interface ReceivedReview extends VersionRef {
  review: PlanReview;
}

/** A version of a plan the user asked to execute, with what came with the request (agent, device, confirmation). */
export type ExecutedPlan = VersionRef & { selection?: ExecutePlanInput };

/**
 * A version as the server holds it: with its text, and without its state, which is worked out from
 * what the user did with it and from how its request stands (`stateOf`).
 */
export type HeldVersion = Omit<IssueItemVersion, 'state'> & { content: string };

/**
 * An item of an issue as the server holds it. `lastVersion` is the highest number it gave a version
 * (issue_items.lastVersion): numbers only go up, a deleted one is not used again. Not sent; a scene
 * may leave it out, the highest version there is then counts.
 */
export type HeldIssueItem = Omit<IssueItem, 'versions'> & { versions: HeldVersion[]; lastVersion?: number };

/** A session template of the user's own, as the server holds it. */
export interface HeldTemplate {
  id: string;
  title: string;
  sessionName: string;
  content: string;
  updatedAt: string;
}

/**
 * A summary file a session wrote, as it is on disk now, with the first sentence the server takes
 * from it (the scene writes it down: the pretend server does not work it out).
 */
interface SummaryFile {
  /** Relative to the session's working directory. */
  path: string;
  text: string;
  firstSentence: string | null;
  /** The file was longer than the server reads (256 KB). */
  truncated?: boolean;
  /** The title the side agent gives a session that has none when it finds the file. */
  title?: string;
}

/**
 * What a session submits with the command line, a verification session or a main session checking its
 * own work: its verdict, the markdown report (it goes as verification-report.md) and the other files, by the name
 * each goes as: text files with their text, the others with a size and, for an image, a PDF or an
 * HTML page to look at, the file a story has for it (`url`, under storybook/data or a data address;
 * an image without one shows a sample screenshot). A file up to 1 MB is stored as submitted; a
 * bigger one (`stored` false, or by its size) is read from its device at its path when looked at,
 * as `world.deviceFiles` has it then.
 */
export interface VerificationSubmit {
  verdict: 'pass' | 'fail' | 'needs_user';
  confirmItems?: string[];
  report: string;
  files?: SubmittedFile[];
}

/**
 * What a Code Review session submits with the command line, once: its markdown report (it goes as
 * review-report.md) and the other files, as a verification's are given.
 */
export interface ReviewSubmit {
  report: string;
  files?: SubmittedFile[];
}

/**
 * A stored file (fil_…), as the server's files table holds it: an artifact's version, an
 * verification's or a Code Review's evidence or report, an attachment. It has no type of its own.
 * text: a stored text file's text (empty for the others); the bytes of a file not stored are its
 * device's (`deviceFiles`). deviceId and path: where it was submitted from; null for an attachment.
 */
export interface HeldFile {
  id: string;
  issueId: string;
  name: string;
  mime: string;
  size: number;
  stored: boolean;
  deviceId: string | null;
  path: string | null;
  text: string;
  sha256: string;
  modifiedAt: string | null;
  width: number | null;
  height: number | null;
}

export interface SubmittedFile {
  name: string;
  mime: string;
  text?: string;
  size?: number;
  url?: string;
  /** Stored as submitted; by default, when it is up to 1 MB (STORED_FILE_BYTES). */
  stored?: boolean;
}

/**
 * A submitted file not stored as submitted, as its device has it now (…/file/state, …/file): there
 * unchanged unless `state` says it changed, it is gone, it cannot be read (`message`, the raw error)
 * or its device is offline. Without a state, offline is the device's own (`Device.online`). `text`
 * and `url` are what it holds now: a text file's text, an image's bytes.
 */
export interface DeviceFile {
  state?: 'changed' | 'gone' | 'offline' | 'unreadable';
  message?: string;
  text?: string;
  url?: string;
  /** When it was modified on the device, as its state says; the submission's time without. */
  modifiedAt?: string;
  /** Its size now; the submitted size without. */
  size?: number;
}

/** What the devices page wrote, as it arrived. */
export type DeviceWrite =
  | { call: 'checkDevice' | 'checkDevicePermissions' | 'removeDevice'; deviceId: string }
  | {
      call: 'requestDevicePermission';
      deviceId: string;
      permission: DevicePermissionRequestId;
      mode?: DevicePermissionRequestMode;
    }
  | { call: 'setUpdateProxyAllowed'; deviceId: string; updateProxyAllowed: boolean }
  | { call: 'setSshTarget'; deviceId: string; sshTarget: string | null }
  | { call: 'authorizeAccess' | 'revokeAccess'; subId: string; masterId: string }
  | { call: 'createPairing'; name?: string }
  | { call: 'releaseSession'; sessionId: string }
  | { call: 'endProcess'; deviceId: string; pid: number; startedAt: string };

/** A device's latest sample and its charts, as GET …/monitor and …/monitor/history answer (devices.ts). */
interface MonitorScene {
  monitor: import('@vibench/http').DeviceMonitor | null;
  history?: Partial<Record<import('@vibench/http').MonitorRange, import('@vibench/http').MonitorHistory>>;
}

/** A passkey call as it arrived (account.ts), the name exactly as written. */
export type PasskeyCall =
  | { call: 'login'; id: string }
  | { call: 'registerOptions'; token: string }
  | { call: 'register'; token: string; name: string }
  | { call: 'rename'; id: string; name: string }
  | { call: 'delete'; id: string }
  | { call: 'createLink' }
  | { call: 'verifyOptions' }
  | { call: 'verify'; id: string };

/** A use of the system's passkey sheet: the options it was given, or the passkey it was asked to forget. */
export type WebAuthnCall =
  | { call: 'authenticate' | 'register'; options: WebAuthnJSON }
  | { call: 'forget'; rpId: string; credentialId: string };

/** A Web Push call as it arrived (push.ts), the body exactly as sent. */
export type PushCall =
  | { call: 'subscribe'; input: PushSubscribeInput }
  | { call: 'rename'; id: string; name: string }
  | { call: 'remove'; id: string }
  | { call: 'test'; id: string };

/** A use of this browser's Web Push: subscribing with the server's key, or dropping the subscription. */
export type PushBrowserCall = { call: 'subscribe'; publicKey: string } | { call: 'unsubscribe' };

/** Web Push in a story: the server's devices that get notifications, and this browser's side (push.ts). */
export interface PushWorld {
  /** Sent over the last day, oldest first, by subscription ID. */
  notices?: Record<string, PushNoticeEntry[]>;
  opened?: string[];
  /** The account's devices that get notifications, oldest first (fixtures.ts's `pushDevice`). */
  subscriptions?: PushSubscriptionView[];
  /** What this browser has and allows; without it a Mac's Chrome not asked yet (`DEFAULT_PUSH_ENVIRONMENT`). */
  environment?: Partial<PushEnvironment>;
  /**
   * This browser's subscription; none without it. A listed device's endpoint makes that device 本机.
   * `key` is the server key it was made for: the server's without it (push.ts's PUBLIC_KEY),
   * OTHER_HOST_KEY for one a host paired before left, null for a browser that does not say.
   */
  local?: { endpoint: string; key?: string | null } | null;
  /** fails: the browser keeps its subscription when asked to drop it (unsubscribe() says false). */
  unsubscribe?: 'ok' | 'fails';
  /** Endpoints the server already holds under another login or host: handing one in is 409 push_subscription_scope_mismatch. */
  scopeMismatch?: string[];
  /** A disconnect left this browser's subscription for the host before (lib/tunnel/disconnect.ts's PUSH_CLEANUP). */
  cleanupPending?: boolean;
  /**
   * What turning it on does: ok (without it) grants the permission and subscribes; denied is the user
   * refusing (the permission becomes denied); dismissed closes the prompt (still default); with the permission given,
   * fails is the push service refusing, and pending its never answering (开启中…, for 10 seconds).
   */
  subscribe?: 'ok' | 'denied' | 'dismissed' | 'fails' | 'pending';
  /** The endpoint the browser gets the next time it subscribes; a new one on web.push.apple.com without it. */
  endpoint?: string;
  /** Devices the push service dropped: a test marks them gone with 410 push_gone. */
  gone?: string[];
  /** Devices the push service refuses, with the server's short reason: a test fails with 502 push_failed. */
  failing?: Record<string, string>;
}

/** A preset as the server keeps it: a removed one stays, a tombstone (`deletedAt`), until it is restored or saved again. */
export type StoredPreset = AgentPreset & { deletedAt?: string | null };

/** What a device's details add to its list entry. */
export type DeviceParts = Pick<DeviceDetail, 'access' | 'agents' | 'checks'> & {
  permissions?: DeviceDetail['permissions'];
};

/** What the server holds for one story. Stories build it with the helpers in fixtures.ts. */
export interface World {
  update?: import('@vibench/http').UpdateStatus;
  coordinatorProjectErrorLine?: number;
  /** What the config files hold besides the plain ones every story has (fake-server/coordinators.ts). */
  coordinatorFile?: Partial<
    Pick<CoordinatorPreference, 'source' | 'files' | 'router' | 'worker' | 'roles' | 'guidelines'>
  >;
  /** The Coordinators and what each holds (coordinators.ts); none without it. */
  coordinators?: import('../coordinator/home-demo.ts').DemoCoordinator[];
  /**
   * The account's presets in the order they were saved, removed ones kept; read back sorted by their
   * last use as the server does (projects.ts's `presetView`).
   */
  agentPresets?: StoredPreset[];
  agents: AgentEntry[];
  user: User;
  /**
   * How the page's entrance logs in (GET /api/auth/methods). Without it, the local entrance (the
   * password) with the hosted page's address set (account.ts's `LOCAL_METHODS`).
   */
  authMethods?: AuthMethods;
  /** The account's passkeys, oldest first (fixtures.ts's `passkey`). */
  passkeys?: Passkey[];
  /** The account's command-line clients, approved oldest first; none without it. */
  cliClients?: import('@vibench/http').CliClient[];
  /** The requests terminals made to log a client in, each good for twenty minutes (cli-clients.ts). */
  cliAuthorizations?: import('./cli-clients.ts').HeldCliAuthorization[];
  /** The passkey this page's login was made with; null or none: the password. Deleting it ends the login. */
  loginPasskeyId?: string | null;
  /** The page's login is gone: every call that needs one is 401 unauthorized, the login pages' calls work. */
  loggedOut?: boolean;
  /**
   * When this page's passkey login last proved its user (Face ID): logging in and verifying again set
   * it; without it, just now. More than five minutes ago, a passkey login in a device's tunnel gets
   * 403 passkey_verification_required for the sensitive operations (account.ts's `requirePasskeyVerification`).
   */
  verifiedAt?: string;
  /** How the pairing link stands, whatever its token; valid without it. */
  passkeyLink?: 'valid' | 'used' | 'revoked' | 'expired' | 'invalid';
  /**
   * The host's relay status (GET /api/relay/status) over a joined, enabled, connected host that can
   * pair (account.ts's `relayStatusOf`). Its `pairing.reason` also refuses making and using a link.
   */
  relayStatus?: Partial<HostRelayStatus>;
  /** How long a pairing link lasts; 15 minutes unless a story wants to see one expire. */
  passkeyLinkMs?: number;
  /**
   * What the system's passkey sheet does: ok (without it) hands over a passkey; cancel is the user
   * pressing 取消; already_registered is this device holding one for the account already; unsupported
   * is a browser without WebAuthn; not_supported has it, but the sheet throws NotSupportedError (no
   * authenticator that can do it, as headless Chromium without one); pending never answers (验证中…).
   */
  webauthn?: 'ok' | 'cancel' | 'already_registered' | 'unsupported' | 'not_supported' | 'pending';
  /** The passkey this device holds, which the sheet hands over; the account's first without it. */
  devicePasskey?: string;
  /**
   * Which Mac made that passkey, by the user handle the sheet hands over with it: this host (the
   * default), or another one on the same web origin, which the host refuses with passkey_other_host.
   */
  devicePasskeyHost?: 'this' | 'other';
  /** Web Push: the devices that get notifications and this browser's (push.ts); none and not asked without it. */
  push?: PushWorld;
  /** Whether the browser lets the page play a sound (sound.ts); ready without it. */
  sound?: SoundState;
  /**
   * What becomes of recording (notification-sounds.ts): the browser's question waits for an answer (`asks`), it
   * cannot be done, or nothing is heard; without it somebody says something.
   */
  microphone?: 'asks' | RecordingFault;
  herdr?: import('@vibench/http').HerdrDeviceView[];
  herdrTerminal?: import('./herdr-terminal.ts').TerminalScene;
  devices: Device[];
  /**
   * Each device's agents, checks and access (scenes/devices.ts builds them). A device without an entry
   * has two agents of unknown state and no checks yet. The device list, device.updated and the other
   * answers with a device carry its agents from here (`Stage.deviceView`), as the server does.
   */
  deviceDetails?: Record<string, DeviceParts>;
  /**
   * What the next 重新检查 of a device finds: its details and list fields as they are then, e.g. a
   * tool installed meanwhile. Without it a check finds what was there before.
   */
  recheck?: Record<string, Partial<DeviceParts & Device>>;
  /** What the next permission check finds on a device; without it, updates checkedAt on the stored report. */
  recheckPermissions?: Record<string, DevicePermissionReport | null>;
  /** Explicit outcome overrides for POST /api/devices/:id/permissions/:permission/request. */
  permissionOutcomes?: Record<string, Partial<Record<DevicePermissionRequestId, DevicePermissionOutcome>>>;
  /**
   * Each device's processes, machine and charts. A device without an
   * entry has no sample yet; with one, the list and pushes carry its summary as Device.processes.
   */
  monitors?: Record<string, MonitorScene>;
  /** What Vibench takes on each device (scenes/storage.ts). */
  storage?: import('@vibench/http').StorageResponse;
  /** Each Coordinator's work report by its id (scenes/work-report.ts); 404 without one. */
  workReports?: Record<string, import('./work-reports.ts').WorkReportScene>;
  /** What measuring a device comes to, by its id; without an entry, the result it had, now. */
  storageNext?: Record<string, Partial<import('@vibench/http').StorageDevice>>;
  /** The server's VIBENCH_PUBLIC_URL; null: not set, so adding a device fails with 503. */
  publicUrl?: string | null;
  /** How long a pairing code lasts; 15 minutes unless a story wants to see one expire. */
  pairingMs?: number;
  /** The pairing codes made, with which device used each (server.redeemPairing plays the new Mac using one). */
  pairings?: PairingStatus[];
  /** Deleted ones too, with `deletedAt`: only what reads by an id finds them. */
  projects: Project[];
  /** Projects whose folder is not where it was, by id. */
  missingFolders?: string[];
  /** What a device counts in its sessions' contexts, by session; without one, a split of what the card shows. */
  contexts?: Record<string, DeviceContext>;
  /** What is on the disks of the devices, by their ids (fake-server/folders.ts); without one, a usual home folder. */
  disks?: Record<string, import('./folders.ts').DemoDisk>;
  /** Switching to a worktree asks for confirmation when the project directory is dirty. */
  masterDirty?: boolean;
  /**
   * The prompts the user saved their own text for, by key (the merge prompt is `merge`), with when.
   * Without an entry a prompt is the server's default.
   */
  prompts?: Partial<Record<string, { content: string; updatedAt: string }>>;
  /**
   * The user's own session templates, in the order they were made (the built-in 返工 is the rework
   * prompt, in `prompts`). Without any there is only the built-in one.
   */
  sessionTemplates?: HeldTemplate[];
  issues: Issue[];
  categories: Category[];
  /** What the issues have: their plans, each ExitPlanMode request of their sessions a version. */
  issueItems: HeldIssueItem[];
  /** Issue activities, oldest first. Historical session fixtures are never backfilled. */
  activities?: IssueActivity[];
  /** Activity IDs for executions ended after their Issue had already closed. Never sent to clients. */
  runOnlyEndings?: Set<string>;
  /** Internal work flags. They are not fields of the HTTP Session. */
  sessionWork?: Record<string, { turnActive: boolean; backgroundTasks: number }>;
  /**
   * The template each session the user added was made from, by session id (the server's
   * sessions.templateId, not a field of the HTTP Session): what its name is numbered by.
   */
  sessionTemplateIds?: Record<string, string>;
  /**
   * The summary file each session wrote, by session id, as it is on disk now: what the side agent
   * finds when it looks for one, and what reading a known file again reads. Without an entry the
   * session wrote none. A story changes it quietly to have a refresh read new content.
   */
  summaryFiles?: Record<string, SummaryFile>;
  /** Looking for these sessions' summaries, or reading them again, fails with this raw error, by session id. */
  summaryErrors?: Record<string, string>;
  /**
   * The plan file a planning session without plan mode wrote in its turn, by session id (spec B):
   * reporting the turn again (重新回报) hands it in as the next version of the issue's plan.
   */
  reportPlans?: Record<string, { plan: string; path: string }>;
  /**
   * The title the side agent answers with for a session it finds no file of (by session id): a
   * session without a title gets it all the same. Where it finds the file, the file's `title`.
   */
  summaryTitles?: Record<string, string>;
  /**
   * What each verification session started from now on submits in its first turn, in the order they
   * start; null, or none left: it submits nothing (the verdict is missing). A story can also submit
   * for one with `server.submitVerification`.
   */
  verificationSubmits?: Array<VerificationSubmit | null>;
  followUps?: Record<string, { sessionId: string; requestedAt: string; next: FollowUpKind | null }>;
  /**
   * What each Code Review session started from now on submits in its first turn, in the order they
   * start; null, or none left: it submits no report (review_missing). A story can also submit for one
   * with `server.submitReview`.
   */
  reviewSubmits?: Array<ReviewSubmit | null>;
  /**
   * Every submission of the issues' sessions, all kinds, oldest first: the verifications, the Code
   * Reviews and the batches of artifacts. Their files are in `files`; a batch's are also versions of
   * artifact items in `issueItems`.
   */
  submissions?: Submission[];
  /**
   * What each session submitted in its current turn, by session id, in the order it submitted: when
   * the turn ends normally they are handed in as one report, as the Reporter would (`reportTurn`:
   * the session's report gets an id and these, the attention it raises that id), and forgotten
   * when any turn ends. A turn that submitted nothing has no report.
   */
  reports?: Record<string, TurnReport[]>;
  turnReport?: Record<string, { id: string; kind: SubmissionKind; number: number }[]>;
  /**
   * Every stored file, by its id (fil_…): the artifacts' versions, the evidence and reports of the
   * submissions, the attachments.
   */
  files?: Record<string, HeldFile>;
  /**
   * The bytes of a file (GET …/files/:fileId), by the file's id: the address of a file under
   * storybook/data. Without one a text file is its text, an image a sample screenshot.
   */
  fileUrls?: Record<string, string>;
  /**
   * The text of a Coordinator's stored files (an Artifact's snapshot), by the file's id (cfl_…): a
   * Markdown file, a diff, an HTML page. An image without an address in `fileUrls` is a sample screenshot.
   */
  coordinatorTexts?: Record<string, string>;
  /** Questions on the side (`/btw`) are answered by themselves, so many milliseconds on; else the story answers them. */
  btwAnswersIn?: number;
  /** Files uploaded for an issue not saved yet (POST /api/attachments), by the upload's id. */
  uploads?: Record<string, HeldUpload>;
  /** The submitted files not stored as submitted, as their devices have them now, by the file's id. */
  deviceFiles?: Record<string, DeviceFile>;
  /**
   * The numbers of the verifications a main session submitted in its current turn that have not taken
   * effect yet, by session id: the latest takes effect when the turn ends normally; a failed or
   * interrupted turn, or new instructions, void them all (`invalidatedAt`).
   */
  unsettled?: Record<string, number[]>;
  /** What the side agent that finds summaries runs on, as the user saved it; the server's default without. */
  sideAgentSettings?: SideAgentSettings;
  /** The prompts page's defaults of the follow-up and merge sessions, as the user saved them; a kind not named is none (与执行相同). */
  followUpAgentSettings?: Partial<FollowUpAgentSettings>;
  /** How new Claude sessions run (Agents 页), as the user saved it and when; the server's built-in default without. */
  claudeRuntimeSettings?: { settings: ClaudeRuntime; updatedAt: string };
  claudeApiCredentials?: ClaudeApiCredentialsView;
  claudeApiTestResult?: TestClaudeApiCredentialsResult;
  claudeApiUnprotectedDevices?: string[];
  /**
   * What the account's last new issue chose (上次新建 Issue 的选择) and when; none without. Creating an
   * issue, and saving a draft whose choices changed, writes it as the server does.
   */
  issueChoices?: { choices: IssueChoices; updatedAt: string };
  /** The account's colours and categories (外观) as the user saved them and when; the signal preset with nothing changed without. */
  appearance?: { settings: AppearanceSettings; updatedAt: string };
  /** The pinned Coordinators and the order of the projects; none pinned, the projects as listed, without. */
  deckLayout?: Partial<DeckLayout>;
  startSettings?: StartSettings;
  /** The working hours and what the user wrote for the deputy; as after the update, without: nothing opens by itself. */
  autopilot?: Partial<Omit<AutopilotSettings, 'coordinators'>>;
  /** deputy 的系统提示词, as it differs from Vibench's own. */
  deputyPrompt?: Partial<DeputyPrompt>;
  /** deputy 准不准; nothing counted without. */
  deputyAccuracy?: DeputyAccuracy;
  /** Which notices the account wants and with what sound, as the user saved them; the defaults without. */
  notificationSettings?: NotificationPreferences;
  /** The files of the sounds among them, by ID; made up without. */
  soundFiles?: Record<string, Uint8Array>;
  /** What this browser says of installing the page as an App (fake-server/install.ts). */
  install?: InstallWorld;
  /** 设置向导 as it stands (fake-server/setup-guide.ts); without it, over. */
  setupGuide?: SetupGuide;
  /** What the guide's device would run a Coordinator on, before there is a project. */
  devicePreference?: DeviceCoordinatorPreferenceResponse;
  /** A device's own model directory, by device id; the others offer `agents`. */
  directories?: Record<string, AgentEntry[]>;
  /** What a refresh finds on a device, by device id: its directory from then on, for the agent asked. */
  foundOnRefresh?: Record<string, AgentEntry[]>;
  /**
   * held: a refresh waits for the device until the test ends the checks (endHeldChecks). A read without one
   * answers at once with what the directory has, as the server does for agents that could be used before.
   */
  agentChecks?: 'held';
  /** What GET …/agents/versions adds to the directories, by device and agent. Not named: up to date, with no session running. */
  agentVersions?: Record<string, Partial<Record<AgentId, FakeVersion>>>;
  /** How long an update runs; held: until the story ends it (endHeldUpdates). */
  agentUpdateMs?: number | 'held';
  /** The updates that fail, by device and agent; the others bring what a refresh finds (foundOnRefresh). */
  failedUpdates?: Record<string, Partial<Record<AgentId, { output: string; error: ProtocolError }>>>;
  /** Each session's timeline, oldest first. */
  items: Record<string, Item[]>;
  /** The input and result of the Issue sessions' tool calls, by item id. */
  details: Record<number, ItemDetail>;
  /** The same of the Coordinators' sessions, by `as_` session id and then item id. */
  sessionDetails?: Record<string, Record<number, ItemDetail>>;
  /** `connecting`: the push channel never gets through, as when the tunnel has gone quiet. */
  stream: 'open' | 'connecting';
  /**
   * What the server says its versions are: GET /api/version, the version headers of every answer
   * and the push channel's ready (version.ts). Without it the page's own versions. Something not in
   * the fixed shape is a server whose versions cannot be read: no headers either. A story changes it
   * quietly to have the server upgraded while the page is open.
   */
  versions?: unknown;
  /** The versions the page was built with, to play a page older or newer than the server; its own without it. */
  pageVersions?: VersionPair;
  /**
   * offline: the version query does not get through, as when the network is down. updating: the Server's own 503
   * while it tries a new version.
   */
  versionQuery?: 'offline' | 'updating';
  /** How the page is used: the Mac's own (without it), or the hosted web through a relay (phase 3). */
  connection?: ConnectionMode;

  /** full: this tab's storage refuses every write, so neither drafts nor reload marks can be written down. */
  tabStorage?: 'full';
  /** Drafts a reload handed over before the story opens, by the key their page keeps them under. */
  handedOver?: Record<string, unknown>;
  /** Calls that do not work the way the server normally answers. */
  answers: Partial<Record<keyof ApiClient, Answer>>;
}

/** What differs from a Mac's Chrome that offers its dialog, and what the user presses in it: 安装 without `answer`. */
export type InstallWorld = Partial<InstallFacts> & { answer?: 'dismissed' };
