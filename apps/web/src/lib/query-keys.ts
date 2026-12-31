// One place for the keys of the query cache, so that pushes and pages agree on them.

export const queryKeys = {
  update: ['update'] as const,
  me: ['me'] as const,
  deck: {
    all: ['deck'] as const,
    projects: ['deck', 'projects'] as const,
    /** Project 管理's list, with the deleted ones; and the settings of one. */
    projectList: ['deck', 'project-list'] as const,
    projectDetails: (projectId: string) => ['deck', 'project-details', projectId] as const,
    stats: (scope: string | null) => ['deck', 'stats', scope] as const,
    attention: (scope: string | null) => ['deck', 'attention', scope] as const,
    /** Of every project, to look something up. */
    allAttention: ['deck', 'attention'] as const,
    coordinators: (scope: string | null) => ['deck', 'coordinators', scope] as const,
    /** Of every project, to have them read again. */
    allCoordinators: ['deck', 'coordinators'] as const,
    issues: (scope: string | null, group: string, q = '') => ['deck', 'issues', scope, group, q] as const,
    issue: (id: string | null) => ['deck', 'issue', id] as const,
  },
  /**
   * What a start in the project would use now, read from the device's files (开工选项). Never pushed, and kept
   * out of `deck`: its pushes read everything under that key again, and this one asks the device.
   */
  startPreference: (projectId: string) => ['start-preference', projectId] as const,
  /** How this entrance logs in. It does not change while the server runs, and it is no user's: logging out keeps it. */
  authMethods: ['auth-methods'] as const,
  /** The account's passkeys. Never pushed: renaming and deleting write the answer here. */
  passkeys: ['passkeys'] as const,
  /** The account's command-line clients. Never pushed: renaming, changing the permission and revoking write the answer here. */
  cliClients: ['cli-clients'] as const,
  /** One request to log a command-line client in, by its code, as the approval page reads it. */
  cliAuthorization: (userCode: string) => ['cli-authorization', userCode] as const,
  /**
   * The options of one verification before a sensitive operation (features/account/PasskeyVerifySheet.tsx),
   * per opening of its confirmation: a new opening asks the host for a new challenge.
   */
  verifyOptions: (opening: number) => ['verify-options', opening] as const,
  /** The host's relay membership and whether a pairing link can be made; read again when the account page opens. */
  relayStatus: ['relay-status'] as const,
  /**
   * The VAPID public key and the devices that get notifications. Subscribing, renaming and testing
   * write the device answered (sync.storePushSubscription), removing drops it; another device's
   * subscribing or removing arrives as setup_guide.updated.
   */
  push: ['push'] as const,
  herdr: ['herdr'] as const,
  devices: ['devices'] as const,
  /** One device with its agents, checks and access. Pushes carry only the list's shape: they make it read again. */
  device: (deviceId: string) => ['device', deviceId] as const,
  /** A device's processes and machine from its latest sample. Polled every 30 seconds, never pushed. */
  deviceMonitor: (deviceId: string) => ['device-monitor', deviceId] as const,
  /** A device's charts over a range. Polled every minute, never pushed. */
  deviceMonitorHistory: (deviceId: string, range: string) => ['device-monitor-history', deviceId, range] as const,
  /** What Vibench takes on every device. Polled while the storage page is open, never pushed. */
  storage: ['storage'] as const,
  /** A Coordinator's work report and its labels, read when the report page opens, never pushed. */
  workReport: (coordinatorId: string) => ['work-report', coordinatorId] as const,
  /** The report's commits, read on their own from the devices. */
  workReportCommits: (coordinatorId: string) => ['work-report-commits', coordinatorId] as const,
  projects: ['projects'] as const,
  /** The status of the pairing codes made in one 添加设备: which device used one. Read by polling, never pushed. */
  pairings: (pairingIds: string[]) => ['pairings', ...pairingIds] as const,
  /**
   * The devices a project's sessions can run on, each with how ready it is for the project and the
   * agent. Device pushes make every project's read again: a check or an access can change it.
   */
  workbench: ['workbench'] as const,
  /** Every Coordinator's summary. Pushes and the sync's own re-reads write it (lib/coordinator-sync.ts). */
  coordinators: ['coordinators'] as const,
  /** One Coordinator's overview, merged part by part by the sync. */
  coordinatorTask: (id: string, n: number, updatedAt: string, latestAt?: string) =>
    ['coordinator-task', id, n, updatedAt, latestAt] as const,
  /** `since`: the latest change of any of the group's Questions. */
  coordinatorQuestionGroup: (id: string, askedEntry: number, since: string) =>
    ['coordinator-question-group', id, askedEntry, since] as const,
  /** Every Recap, or every Overview, written in one Coordinator. */
  coordinatorCards: (id: string, kind: string) => ['coordinator-cards', id, kind] as const,
  coordinator: (id: string) => ['coordinator', id] as const,
  /** The loaded pages of one Coordinator's Thread (lib/coordinator-thread-cache.ts). */
  coordinatorThread: (id: string) => ['coordinator-thread', id] as const,
  /** The prompts the user can change. Never pushed: saving and resetting answer with the one changed. */
  prompts: ['prompts'] as const,
  /** The session templates, the built-in one first. Never pushed: writes answer with the template changed. */
  sessionTemplates: ['session-templates'] as const,
  /** What the side agent that finds summaries runs on. Never pushed: saving answers with what was saved. */
  sideAgentSettings: ['side-agent-settings'] as const,
  followUpAgentSettings: ['follow-up-agent-settings'] as const,
  /** How new Claude sessions run (Agents 页). Never pushed: saving answers with what was saved. */
  claudeRuntimeSettings: ['claude-runtime-settings'] as const,
  claudeApiCredentials: ['claude-api-credentials'] as const,
  /** The account's agent presets and the one used last. Never pushed: read again after a save. */
  agentPresets: ['agent-presets'] as const,
  /** What the account's last new issue chose (上次新建 Issue 的选择). Never pushed: read afresh as a new issue's form opens. */
  issueChoices: ['issue-choices'] as const,
  /**
   * The account's colours and categories (外观). Pushed whole after every save, this page's and
   * another device's (appearance.updated); read again on reconnecting like any query not kept by
   * pushes alone, which brings what was saved while this page was away. Written only through the sync.
   */
  appearance: ['appearance'] as const,
  /** Which Coordinators are pinned, and the order of the projects. Pushed whole and kept as the appearance is. */
  deckLayout: ['deck-layout'] as const,
  startSettings: ['start-settings'] as const,
  /** autopilot 和工作时段. A push says only that it changed, and it is read again; saving answers with the whole. */
  autopilot: ['autopilot'] as const,
  /** How the deputy's own answers compare with the user's: worked out by the server each time it is read. */
  deputyAccuracy: ['autopilot', 'accuracy'] as const,
  deputyPrompt: ['autopilot', 'prompt'] as const,
  /** Which notices the account wants and with what sound (通知类型). Pushed whole and kept as the appearance is. */
  notificationSettings: ['notification-settings'] as const,
  /** One recorded sound as samples (app/custom-sounds.ts). Dropped once the account has it no more. */
  notificationSound: (id: string) => ['notification-sound', id] as const,
  /** 设置向导. A push says only that it changed; what it depends on makes it read again while it is not completed. */
  setupGuide: ['setup-guide'] as const,
  /** One agent of the guide's second step, on the Server's device. */
  guideAgent: (deviceId: string, agent: string) => ['guide-agent', deviceId, agent] as const,
  /** A device's agents as the pickers read them, for a project's directory or for none (提示词页). */
  agentDirectory: (deviceId: string | undefined, projectId: string | undefined) =>
    ['agents', deviceId, projectId ?? null] as const,
  /** One agent on a device, on the model page. Under `agents`, as the pickers' reads: what makes those old makes this old. */
  deviceAgent: (deviceId: string, agent: string) => ['agents', deviceId, null, agent] as const,
  /** The versions of a device's agents and their updates, on the model page. Under `agents` as well: an agent checked again may have another. */
  agentVersions: (deviceId: string) => ['agents', deviceId, 'versions'] as const,
  /** What a Coordinator on the device would run on, before there is a project. Never pushed. */
  devicePreference: (deviceId: string) => ['device-preference', deviceId] as const,
  /** Folders of a device, for the window that chooses one: its places, what is in one, what adding one would do. Never pushed. */
  folders: (deviceId: string) => ['folders', deviceId] as const,
  folderPlaces: (deviceId: string) => ['folders', deviceId, 'places'] as const,
  folderList: (deviceId: string, path: string, hidden: boolean) => ['folders', deviceId, 'in', path, hidden] as const,
  folderCheck: (deviceId: string, path: string) => ['folders', deviceId, 'check', path] as const,
  folderDialog: (deviceId: string, id: string) => ['folder-dialog', deviceId, id] as const,
  activities: (issueId: string) => ['activities', issueId] as const,
  pushedActivities: (issueId: string) => ['activities-pushed', issueId] as const,
  sessionReports: (sessionId: string) => ['session-reports', sessionId] as const,
  pushedSession: (sessionId: string) => ['session-pushed', sessionId] as const,
  project: (projectId: string) => ['project', projectId] as const,
  categories: (projectId: string) => ['categories', projectId] as const,
  issues: (projectId: string) => ['issues', projectId] as const,
  /** The same Issues as references to them show them (a card or `#N` in a Thread, a dependency to choose). */
  issueRefs: (projectId: string) => ['issue-refs', projectId] as const,
  issue: (issueId: string) => ['issue', issueId] as const,
  /** What the issue has (its plan), each item with its versions. Pushes of an item update it. */
  issueItems: (issueId: string) => ['issue-items', issueId] as const,
  /**
   * Items pushed for an issue whose list the web does not hold: kept for the read that may be on
   * its way, and dropped with the rest of the cache when nobody reads it.
   */
  pushedIssueItems: (issueId: string) => ['issue-items-pushed', issueId] as const,
  /**
   * The review a page was still saving on a version when it went away, kept for a page that opens
   * the version before the save is back. Never read from the server.
   */
  heldReview: (issueId: string, itemId: string, version: number) => ['held-review', issueId, itemId, version] as const,
  /**
   * Every submission of the issue, all kinds, oldest first. Not pushed: read again when a
   * submission's activity, an artifact or a session's verification or Code Review is pushed (sync), and
   * when the submission a session says it has is not in it (`useSubmission`).
   */
  submissions: (issueId: string) => ['submissions', issueId] as const,
  /** The start of a text file, as the page shows it. A stored file never changes. */
  fileText: (issueId: string, fileId: string) => ['file-text', issueId, fileId] as const,
  /** The start of a Coordinator's stored text file (an Artifact, an attachment). It never changes. */
  coordinatorFileText: (id: string, fileId: string) => ['coordinator-file-text', id, fileId] as const,
  /** What the user's messages said of passages of one Artifact version (`A3-2`); without it, of every version. */
  coordinatorAnnotations: (id: string, artifact?: string) =>
    artifact === undefined ? (['coordinator-annotations', id] as const) : (['coordinator-annotations', id, artifact] as const),
  /** One version of an acceptance page, with what the user last said of those before; without it, every page. */
  coordinatorPage: (id: string, artifact?: string) =>
    artifact === undefined ? (['coordinator-page', id] as const) : (['coordinator-page', id, artifact] as const),
  /** An Artifact's page with the files it brought written in, by the file's id. Its files never change. */
  bundlePage: (fileId: string) => ['bundle-page', fileId] as const,
  /** How a file not stored when submitted stands on its device now. */
  fileState: (issueId: string, fileId: string) => ['file-state', issueId, fileId] as const,
  /** One version with its text, by its number. The text never changes. */
  itemVersion: (issueId: string, itemId: string, version: string) =>
    ['issue-item-version', issueId, itemId, version] as const,
  /** A request read separately when it predates the loaded timeline. */
  request: (sessionId: string, requestId: string) => ['request', sessionId, requestId] as const,
  /** Kept up to date by pushes; never refetched as a whole. */
  timeline: (sessionId: string) => ['timeline', sessionId] as const,
  /** A tool call's input and result. The update time is part of the key: a finished call has a result. */
  item: (sessionId: string, itemId: number, updatedAt: string) => ['item', sessionId, itemId, updatedAt] as const,
  /** The full text of a message or of claude's words, which never changes once written. */
  itemText: (sessionId: string, itemId: number) => ['item', sessionId, itemId, 'text'] as const,
  /** The text of a session's first message, read from its start when the timeline held does not reach it. */
  firstMessage: (sessionId: string) => ['item', sessionId, 'first-message'] as const,
};

const PUSH_MAINTAINED = new Set(['timeline', 'item', 'coordinators', 'coordinator', 'coordinator-thread']);

/** Queries whose data only changes through pushes and explicit reads. */
export function isPushMaintained(queryKey: readonly unknown[]): boolean {
  return PUSH_MAINTAINED.has(queryKey[0] as string);
}
