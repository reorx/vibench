import type {
  AssistantTextItem,
  Device,
  Issue,
  IssueItem,
  IssueItemVersion,
  Session,
  ToolCallItem,
  UserMessageItem,
} from '../../src/lib/api/types.ts';
import { type IssueChanges, withChanges } from '../../src/storybook/issue-changes.ts';

// Builders for what the server returns. Only the fields a test cares about need to be given.

const SESSION_ID = 'ses_1';

export function assistantText(id: number, text = `第 ${id} 条`, sessionId = SESSION_ID): AssistantTextItem {
  return {
    id,
    sessionId,
    seq: id,
    createdAt: '2026-09-28T10:00:00.000Z',
    updatedAt: at(0),
    kind: 'assistant_text',
    text,
  };
}

export function toolCall(
  id: number,
  state: ToolCallItem['state'],
  updatedAt = at(0),
  sessionId = SESSION_ID,
): ToolCallItem {
  return {
    id,
    sessionId,
    seq: id,
    createdAt: '2026-09-28T10:00:00.000Z',
    updatedAt: timestamp(updatedAt),
    kind: 'tool_call',
    toolUseId: `toolu_${id}`,
    name: 'Read',
    summary: '/Users/me/Code/demo/src/auth.ts',
    state,
  };
}

export function userMessage(
  id: number,
  delivery: UserMessageItem['delivery'],
  updatedAt = at(0),
  sessionId = SESSION_ID,
): UserMessageItem {
  return {
    id,
    sessionId,
    seq: null,
    createdAt: '2026-09-28T10:00:00.000Z',
    updatedAt: timestamp(updatedAt),
    kind: 'user_message',
    text: '继续',
    delivery,
  };
}

export function session(overrides: Partial<Session> = {}): Session {
  const agentSessionId = overrides.agentSessionId !== undefined ? overrides.agentSessionId : 'claude-1';
  return {
    id: SESSION_ID,
    issueId: 'iss_1',
    deviceId: 'dsp_macmini',
    delivery: null,
    systemAppend: null,
    usageLimit: null,
    previousSessionId: null,
    status: 'running',
    busy: true,
    backgroundStop: null,
    waitingForUser: null,
    waitingRequestId: null,
    planMode: false,
    agent: 'claude',
    provider: null,
    authSource: null,
    authMismatch: false,
    agentSessionId,
    // Unknown unless a test says, as for a session from before the agent selection.
    model: null,
    effort: null,
    observedModel: null,
    claudeRuntime: null,
    contextUsage: null,
    retrying: null,
    promptCacheExpiresAt: null,
    compaction: null,
    paused: false,
    readOnly: null,
    pendingInputs: [],
    lastSeq: 1,
    endReason: null,
    exitCode: null,
    errorMessage: null,
    errorDetail: null,
    canResume: false,
    createdAt: at(0),
    updatedAt: at(0),
    startedAt: at(0),
    endedAt: null,
    name: overrides.planMode ? 'planning' : 'execution',
    writesCode: !overrides.planMode,
    title: null,
    goal: null,
    source: 'start',
    // Unknown, as for a session from before the initial session kinds.
    purpose: null,
    sessionNote: null,
    turns: 0,
    report: null,
    summary: null,
    verification: null,
    review: null,
    ...overrides,
  };
}

export function issue(overrides: IssueChanges = {}): Issue {
  const current = overrides.run?.session === undefined ? session() : overrides.run?.session;
  const updatedAt = at(0);
  const base: Issue = {
    number: 12,
    id: 'iss_1',
    projectId: 'prj_1',
    attachments: [],
    title: '登录接口',
    description: '给项目加上登录接口',
    dependsOn: [],
    endedAt: null,
    createdAt: at(0),
    updatedAt,
    state: 'open',
    planned: false,
    revision: updatedAt,
    run: {
      taskBranch: 'vibench/12',
      deviceId: null,
      delivery: null,
      worktree: null,
      agent: 'claude',
      provider: overrides.run?.agent === 'codex' ? null : 'subscription',
      model: 'claude-opus-5-5',
      effort: 'high',
      planMode: false,
      workspace: 'main',
      extraRequirements: null,
      verificationMode: 'off',
      verificationAgent: null,
      verificationProvider: null,
      verificationModel: null,
      verificationEffort: null,
      autoReview: false,
      reviewAgent: null,
      reviewProvider: null,
      reviewModel: null,
      reviewEffort: null,
      toMergeAt: null,
      mergeAgent: null,
      mergeProvider: null,
      mergeModel: null,
      mergeEffort: null,
      autoMerge: false,
      queue: null,
      mainHold: null,
      mainReleasedAt: null,
      claudeRuntimeOverride: null,
      status: 'running',
      errorText: null,
      attention: null,
      shelf: null,
      endedAt: null,
      session: current,
      // All its sessions, oldest first, the newest being `session`.
      sessions: current ? [current] : [],
      // As the upgrade left an issue (session-kinds spec A「已有的 Issue」): plan mode on is 规划, off
      // 默认; the execute row the configuration it had. A test of a new issue's says so (execute* null).
      initialKind: overrides.run?.planMode ? 'planning' : 'default',
      designSkills: true,
      executeAgent: overrides.run?.agent ?? 'claude',
      executeProvider: null,
      executeModel: overrides.run?.model ?? 'claude-opus-5-5',
      executeEffort: overrides.run?.effort !== undefined ? overrides.run?.effort : 'high',
    },
    board: { categoryId: 'cat_1' },
  };
  return withChanges(base, overrides);
}

/** One version of an issue's plan, as the server lists it: waiting, without a review. */
export function planVersion(version = 1, overrides: Partial<IssueItemVersion> = {}): IssueItemVersion {
  return {
    id: `iiv_${version}`,
    issueItemId: 'ii_1',
    version,
    filePath: '/Users/me/.claude/plans/login-flow.md',
    sessionId: SESSION_ID,
    requestId: `req_${version}`,
    sessionReadOnly: false,
    file: null,
    state: 'pending',
    annotations: [],
    decision: null,
    decidedAt: null,
    executionSessionId: null,
    createdAt: at(version),
    updatedAt: at(version),
    ...overrides,
  };
}

/** An issue's plan with these versions. It changed last when its newest version did, unless said otherwise. */
export function planItem(
  versions: IssueItemVersion[] = [planVersion()],
  overrides: Partial<IssueItem> = {},
): IssueItem {
  return {
    id: 'ii_1',
    issueId: 'iss_1',
    type: 'plan',
    name: null,
    createdAt: at(0),
    updatedAt:
      versions
        .map((version) => version.updatedAt)
        .sort()
        .at(-1) ?? at(0),
    versions,
    ...overrides,
  };
}

export function device(overrides: Partial<Device> = {}): Device {
  return {
    herdr: null,
    removed: false,
    sshTarget: null,
    sshTargetSuggestion: null,
    autoUpdate: false,
    updateProxyAllowed: false,
    upgrade: null,
    claudeGuard: null,
    agents: [],
    claudeProxy: null,
    masterOf: [],
    runningSessions: 0,
    processes: null,
    readiness: { state: 'pending', reasons: [] },
    id: 'dsp_macmini',
    name: 'Mac mini',
    version: '0.1.0',
    os: 'darwin',
    arch: 'arm64',
    claude: { path: '/usr/local/bin/claude', version: '2.1.283' },
    online: true,
    lastConnectedAt: at(0),
    lastDisconnectedAt: null,
    ...overrides,
  };
}

/** A timestamp some seconds after the start of the test day. */
export function at(seconds: number): string {
  return new Date(Date.UTC(2026, 8, 28, 10, 0, seconds)).toISOString();
}

/** Tests may name moments as t1, t2, …; they become timestamps one second apart. */
function timestamp(value: string): string {
  const named = /^t(\d+)$/.exec(value);
  return named ? at(Number(named[1])) : value;
}
