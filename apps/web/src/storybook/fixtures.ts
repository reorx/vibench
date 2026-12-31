import { ROUTER_AGENTS } from '../../../../packages/coordinator/src/preference/router-agents.ts';
import { fixtureRequest } from './agent-fixtures.ts';
import type {
  Category,
  Device,
  Issue,
  Item,
  ItemDetail,
  PlanReview,
  Project,
  RequestItem,
  Session,
  SessionInterruptedItem,
  ToolCallItem,
  TurnEndItem,
  UserMessageItem,
  IssueWorktree,
  WorktreeObservation,
} from '@/lib/api/types.ts';
import type { HeldIssueItem, HeldVersion, World } from './fake-server.ts';
import { builtInRuntime } from './fake-server/claude-runtime.ts';
import { type IssueChanges, withChanges } from './issue-changes.ts';

// Builders for what the stories put on the pretend server. Only the fields that matter to a
// story need to be given; the rest look like a normal running issue on an online Mac mini.

export const DEVICE_ID = 'dsp_macmini';
export const PROJECT_ID = 'prj_shop';
export const ISSUE_ID = 'iss_1';
const SESSION_ID = 'ses_1';
/** The plan of ISSUE_ID, in the scenes where claude asked to leave plan mode with one. */
export const PLAN_ITEM_ID = 'ii_1';
export const REPO = '/Users/me/Code/shop-api';

/** Times are relative to when the story opens, so that "3 分钟前" reads as it would. */
const OPENED = Date.now();

export function ago(seconds: number): string {
  return new Date(OPENED - seconds * 1000).toISOString();
}

export function world(parts: Partial<World> = {}): World {
  return countTurns({
    agents: agentDirectory(),
    user: { id: 'usr_1', username: 'me' },
    devices: [device()],
    projects: [project()],
    categories: (parts.projects ?? [project()]).flatMap((p) => defaultCategories(p.id)),
    issues: [],
    issueItems: [],
    activities: [],
    items: {},
    details: {},
    stream: 'open',
    answers: {},
    ...parts,
  });
}

/**
 * Each session's turns as the server counts them, its turn_end items, for the sessions whose
 * timeline the world holds; the others keep what they were given.
 */
export function countTurns(held: World): World {
  for (const issue of held.issues) {
    for (const session of [...issue.run.sessions, ...(issue.run.session ? [issue.run.session] : [])]) {
      const items = held.items[session.id];
      if (items) session.turns = items.filter((item) => item.kind === 'turn_end').length;
    }
  }
  return held;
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
    // The fake server sends a device's agents from World.deviceDetails (Stage.deviceView), not these.
    agents: [],
    claudeProxy: null,
    masterOf: [],
    runningSessions: 0,
    processes: null,
    readiness: { state: 'pending', reasons: [] },
    id: DEVICE_ID,
    name: 'Mac mini',
    version: '0.1.0',
    os: 'darwin',
    arch: 'arm64',
    claude: { path: '/opt/homebrew/bin/claude', version: '2.1.283' },
    online: true,
    lastConnectedAt: ago(3600),
    lastDisconnectedAt: null,
    ...overrides,
  };
}

export function project(overrides: Partial<Project> = {}): Project {
  return {
    id: PROJECT_ID,
    deviceId: DEVICE_ID,
    name: 'shop-api',
    path: REPO,
    git: true,
    currentBranch: 'main',
    createdAt: ago(86_400),
    deletedAt: null,
    ...overrides,
  };
}

export function session(overrides: Partial<Session> = {}): Session {
  const agentSessionId =
    overrides.agentSessionId !== undefined ? overrides.agentSessionId : '6f1c2d4e-0b7a-4c55-9d1e-3a8f2b7c9e10';
  return {
    id: SESSION_ID,
    issueId: ISSUE_ID,
    deviceId: DEVICE_ID,
    delivery: null,
    systemAppend: null,
    previousSessionId: null,
    status: 'running',
    busy: false,
    backgroundStop: null,
    waitingForUser: null,
    waitingRequestId: null,
    planMode: false,
    agent: 'claude',
    provider: null,
    authSource: null,
    authMismatch: false,
    model: 'claude-opus-5-5',
    effort: 'high',
    observedModel: 'claude-opus-5-5',
    agentSessionId,
    paused: false,
    lastSeq: 40,
    endReason: null,
    exitCode: null,
    errorMessage: null,
    errorDetail: null,
    canResume: false,
    createdAt: ago(600),
    updatedAt: ago(60),
    startedAt: ago(590),
    endedAt: null,
    // null while the session does not wait for the usage limit.
    usageLimit: null,
    // null while the context usage is not known (a session from before it, before Claude's first
    // turn ends, after a compaction).
    contextUsage: null,
    retrying: null,
    promptCacheExpiresAt: null,
    compaction: null,
    readOnly: null,
    pendingInputs: [],
    // By default an issue's first session, named by planMode; one that executes writes code.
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
    // A Claude session's runtime as it was started (here the built-in default); null for a Codex
    // session and one from before the Agents page.
    claudeRuntime: (overrides.agent ?? 'claude') === 'claude' ? builtInRuntime() : null,
    ...overrides,
  };
}

/** Where the server's dispatcher makes ISSUE_ID's worktree: `<worktree_root>/<repo>/vibench-<issueId>`. */
const WORKTREE_DIR = '/Users/me/.vibench/worktrees/shop-api/vibench-iss_1';
/** The commit ISSUE_ID's worktree started from. */
const BASE_COMMIT = '4f1c2a9e7b30d5c18a2e6f0b9c3d7e1a5b8c2f40';

/** What git said about a worktree two minutes ago: three commits of its own, clean, no conflict. */
export function observation(overrides: Partial<WorktreeObservation> = {}): WorktreeObservation {
  return {
    checkedAt: ago(120),
    exists: true,
    branchExists: true,
    head: {
      commit: 'a91c3e07d2b54f8e9c1a6b3d0e7f2c4a8b5d9e13',
      subject: 'Log the failed logins',
      committedAt: ago(900),
    },
    mergeBase: BASE_COMMIT,
    ahead: 3,
    behind: 0,
    dirty: 0,
    wouldConflict: false,
    integrated: false,
    ...overrides,
  };
}

/** ISSUE_ID's worktree in use on the Mac mini, as the server sends it with the issue. */
export function worktree(overrides: Partial<IssueWorktree> = {}): IssueWorktree {
  return {
    path: WORKTREE_DIR,
    branch: `vibench/${ISSUE_ID}`,
    target: 'main',
    baseCommit: BASE_COMMIT,
    deviceId: DEVICE_ID,
    createdAt: ago(1800),
    recycledAt: null,
    branchDeleted: null,
    preservedPath: null,
    observation: observation(),
    problem: null,
    state: 'active',
    ...overrides,
  };
}

export const LOGIN_TASK = '给项目加上登录接口：用户名和密码登录，成功后写 HttpOnly cookie。\n写完跑一遍测试。';

export function defaultCategories(projectId = PROJECT_ID): Category[] {
  return [
    ['Backlog', 'backlog', '还没决定什么时候做。'],
    ['To Do', 'todo', '决定要做，等着启动。'],
    ['In Progress', 'in_progress', '已经启动，Agent 在工作或在等你。'],
    ['In Review', 'in_review', '验证结论等你确认。'],
    ['To Merge', 'to_merge', '等着合回目标分支。'],
    ['Done', 'done', '确认通过。'],
  ].map(([name, type, description], position) => ({
    id: `cat_${projectId}_${type}`,
    projectId,
    name: name!,
    type: type!,
    description: description!,
    position,
  }));
}

/** The server's typesAllowedFor, its first: an open issue marked to merge (`toMergeAt`) is in To Merge. */
export function categoryTypeFor(status: string, toMerge = false) {
  return status === 'pending_merge' || (toMerge && !['draft', 'done', 'cancelled'].includes(status))
    ? 'to_merge'
    : status === 'draft'
      ? 'backlog'
      : status === 'pending_acceptance'
        ? 'in_review'
        : ['done', 'cancelled'].includes(status)
          ? 'done'
          : 'in_progress';
}

let nextIssueNumber = 12;

export function issue(overrides: IssueChanges = {}): Issue {
  const number = overrides.number ?? nextIssueNumber++;
  const current =
    overrides.run?.session === undefined ? session({ issueId: overrides.id ?? ISSUE_ID }) : overrides.run?.session;
  const updatedAt = ago(60);
  const base: Issue = {
    id: ISSUE_ID,
    projectId: PROJECT_ID,
    attachments: [],
    number,
    title: '登录接口',
    description: LOGIN_TASK,
    dependsOn: [],
    endedAt: null,
    createdAt: ago(600),
    updatedAt,
    state: 'open',
    planned: false,
    revision: updatedAt,
    run: {
      deviceId: null,
      delivery: null,
      worktree: null,
      agent: 'claude',
      provider: overrides.run?.agent && overrides.run.agent !== 'claude' ? null : 'subscription',
      model: 'claude-opus-5-5',
      effort: 'high',
      taskBranch: `vibench/${number}`,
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
      // Not in the queue for the main branch, not holding it (kb/docs/server-api.md「主分支持有与排队」).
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
      // 默认; the execute row the configuration it had. A story of a new issue's says so (execute* null).
      initialKind: overrides.run?.planMode ? 'planning' : 'default',
      designSkills: true,
      executeAgent: overrides.run?.agent ?? 'claude',
      executeProvider: null,
      executeModel: overrides.run?.model ?? 'claude-opus-5-5',
      executeEffort: overrides.run?.effort !== undefined ? overrides.run?.effort : 'high',
    },
    board: {
      categoryId: `cat_${overrides.projectId ?? PROJECT_ID}_${categoryTypeFor(overrides.run?.status ?? 'running', Boolean(overrides.run?.toMergeAt))}`,
    },
  };
  return withChanges(base, overrides);
}

/** The state of the tool call claude asks with, for each state of its request. */
const CALL_OF_REQUEST: Record<string, ToolCallItem['state']> = {
  pending: 'running',
  answered: 'done',
  cancelled: 'unfinished',
};

/** What a version of a plan holds besides its text: the review, and what the user did with the version. */
export interface VersionFields {
  /** The draft while the version waits or is void; what was sent once it was sent back. */
  review?: PlanReview;
  decision?: 'revise' | 'execute';
  /** The session that carries it out. An executed version without one: the new session is not there yet. */
  executionSessionId?: string;
  /**
   * The artifacts' versions it recorded when it came: none (`{}`) unless given, as the plan of an
   * issue without artifacts. A scene that adds artifacts afterwards says what its plan recorded.
   */
  artifactVersions?: Record<string, string>;
}

/**
 * A session's timeline and its tool call details, written line by line. The plans claude asks to
 * leave plan mode with become the versions of the issue's plan (`issueItems`), as on the server.
 */
export class Timeline {
  readonly items: Item[] = [];
  readonly details: Record<number, ItemDetail> = {};
  /** The issue's plan, once claude asked with one: each request a version, numbered from 1. */
  readonly issueItems: HeldIssueItem[] = [];
  private readonly sessionId: string;
  private readonly issueId: string;
  private nextId: number;
  private seq = 0;
  /** Seconds before the story opens of the next line; each line is a few seconds later. */
  private at: number;

  constructor({ sessionId = SESSION_ID, issueId = ISSUE_ID, firstId = 1, startedAgo = 600 } = {}) {
    this.sessionId = sessionId;
    this.issueId = issueId;
    this.nextId = firstId;
    this.at = startedAgo;
  }

  /** Moves the clock on, e.g. to start the next turn a while later. */
  pause(seconds: number): this {
    this.at = Math.max(0, this.at - seconds);
    return this;
  }

  user(text: string, fields: Partial<UserMessageItem> = {}): this {
    return this.add({ kind: 'user_message', seq: null, text, delivery: 'delivered', ...fields });
  }

  started({ resumed = false, model = 'claude-opus-5-5' } = {}): this {
    return this.add({ kind: 'session_started', seq: this.nextSeq(), resumed, model, permissionMode: 'default' });
  }

  text(text: string): this {
    return this.add({ kind: 'assistant_text', seq: this.nextSeq(), text });
  }

  tool(
    name: string,
    summary: string,
    state: ToolCallItem['state'] = 'done',
    detail: ItemDetail = { input: { summary } },
  ): this {
    const id = this.nextId;
    this.add({ kind: 'tool_call', seq: this.nextSeq(), toolUseId: `toolu_${id}`, name, summary, state });
    this.details[id] = detail;
    return this;
  }

  /**
   * claude asks the user: the tool call, which has no outcome while the request waits, and the
   * request itself. `fields` holds what an answered question carries: `{ answer }`. A plan that
   * can be read (ExitPlanMode) is the next version of the issue's plan, and the request points at
   * it; `version` says what that version holds.
   */
  request(
    toolName: string,
    input: Record<string, unknown>,
    state: RequestItem['state'] = 'pending',
    fields: Partial<RequestItem> = {},
    version: VersionFields = {},
  ): this {
    // The call of a request left by a restart of the dispatcher never got its result, nor did the
    // call of a plan executed: its session was stopped. The request names the call (toolUseId).
    const call = `toolu_${this.nextId}`;
    const noResult = fields.detached === true || version.decision === 'execute';
    this.tool(toolName, '', noResult ? 'unfinished' : (CALL_OF_REQUEST[state] ?? 'running'), { input });
    const id = this.nextId;
    const requestId = `req_${id}`;
    const held = toolName === 'ExitPlanMode' ? this.planVersion(id, requestId, input, version) : undefined;
    return this.add({
      kind: 'request',
      seq: this.nextSeq(),
      requestId,
      toolName,
      request: fixtureRequest(toolName, input),
      state,
      input,
      toolUseId: call,
      ...(held && { issueItemVersionId: held.id }),
      ...fields,
    });
  }

  /**
   * The Reporter handed in the plan file of a planning session without plan mode (spec B), after the
   * turn ended: a request of the server's making (`plan_report_<report>`), no call of the agent's
   * before it, and the next version of the issue's plan, `via: 'reporter'`. `state` and `version` as
   * for `request`.
   */
  reporterPlan(
    plan: string,
    planFilePath: string,
    state: RequestItem['state'] = 'pending',
    version: VersionFields = {},
  ): this {
    const id = this.nextId;
    const requestId = `plan_report_rpt_${id}`;
    const held = this.planVersion(id, requestId, { plan, planFilePath }, version)!;
    held.via = 'reporter';
    return this.add({
      kind: 'request',
      seq: null,
      requestId,
      toolName: 'Plan',
      request: { kind: 'plan', native: false, via: 'reporter', plan: { plan, planFilePath } },
      state,
      input: {},
      issueItemVersionId: held.id,
    });
  }

  /** The version a plan's request brings: `iiv_` and the id of the request's entry, of the item PLAN_ITEM_ID. */
  private planVersion(
    id: number,
    requestId: string,
    input: Record<string, unknown>,
    { review, decision, executionSessionId, artifactVersions = {} }: VersionFields,
  ): HeldVersion | undefined {
    if (typeof input.plan !== 'string') return undefined;
    const time = ago(this.at);
    if (this.issueItems.length === 0) {
      this.issueItems.push({
        id: PLAN_ITEM_ID,
        issueId: this.issueId,
        type: 'plan',
        name: null,
        createdAt: time,
        updatedAt: time,
        versions: [],
      });
    }
    const item = this.issueItems[0]!;
    const held: HeldVersion = {
      id: `iiv_${id}`,
      issueItemId: item.id,
      version: item.versions.length + 1,
      content: input.plan,
      filePath: typeof input.planFilePath === 'string' ? input.planFilePath : null,
      sessionId: this.sessionId,
      requestId,
      sessionReadOnly: false,
      file: null,
      annotations: review?.annotations ?? [],
      ...(review?.comment !== undefined && { comment: review.comment }),
      decision: decision ?? null,
      decidedAt: decision ? time : null,
      executionSessionId: executionSessionId ?? null,
      artifactVersions,
      createdAt: time,
      updatedAt: time,
    };
    item.versions.push(held);
    item.updatedAt = time;
    return held;
  }

  turnEnd(outcome: TurnEndItem['outcome'] = 'completed', fields: Partial<TurnEndItem> = {}): this {
    const subtype = outcome === 'interrupted' ? 'error_during_execution' : 'success';
    return this.add({
      kind: 'turn_end',
      seq: this.nextSeq(),
      outcome,
      subtype,
      durationMs: 14_630,
      numTurns: 6,
      ...fields,
    });
  }

  interrupt(error?: string): this {
    return this.add({ kind: 'interrupt', seq: null, ...(error === undefined ? {} : { error }) });
  }

  ended(
    reason: string,
    fields: { exitCode?: number | null; errorText?: string; errorMessage?: string; errorDetail?: string } = {},
  ): this {
    return this.add({ kind: 'session_ended', seq: this.nextSeq(), reason, ...fields });
  }

  /**
   * The process went with the dispatcher; `reason: 'halted'` when Claude's guard stopped it, `paused` when it was kept
   * paused; with `pausedBy` the server released the process instead (空闲释放).
   */
  interrupted(fields: Pick<SessionInterruptedItem, 'reason' | 'pausedBy' | 'idleMinutes'> = {}): this {
    return this.add({ kind: 'session_interrupted', seq: null, ...fields });
  }

  /** The server stopped background tasks: `orphan` (left by an ended sub agent) or `timeout` (after `minutes`). */
  backgroundStopped(reason: 'orphan' | 'timeout', descriptions: string[], minutes?: number): this {
    const tasks = descriptions.map((description, index) => ({ taskId: `b${this.nextId}${index}`, description }));
    return this.add({
      kind: 'background_stopped',
      seq: null,
      reason,
      tasks,
      ...(minutes === undefined ? {} : { minutes }),
    });
  }

  /** claude cleared its context (/clear). */
  compaction(state: 'running' | 'done' | 'failed'): this {
    return this.add({
      kind: 'compaction',
      state,
      seq: this.nextSeq(),
      trigger: 'manual',
      preTokens: null,
      postTokens: null,
      durationMs: null,
    });
  }

  contextCleared(): this {
    return this.add({ kind: 'context_cleared', seq: this.nextSeq() });
  }

  /** A kind this version of the web does not know. */
  unknown(kind: string, fields: Record<string, unknown>): this {
    return this.add({ kind, seq: this.nextSeq(), ...fields });
  }

  /** The timeline and details as a world holds them, with the issue's plan when claude asked with one. */
  get world(): Pick<World, 'items' | 'details' | 'issueItems'> {
    return { items: { [this.sessionId]: this.items }, details: this.details, issueItems: this.issueItems };
  }

  get lastSeq(): number {
    return this.seq;
  }

  private nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  private add(fields: Record<string, unknown> & { kind: string; seq: number | null }): this {
    const time = ago(this.at);
    this.at = Math.max(0, this.at - 4);
    this.items.push({
      id: this.nextId,
      sessionId: this.sessionId,
      issueItemVersionId: null,
      createdAt: time,
      updatedAt: time,
      // A request the agent asked with no call of its own (the Reporter's plan) names none.
      ...(fields.kind === 'request' && { toolUseId: null }),
      ...fields,
    } as Item);
    this.nextId += 1;
    return this;
  }
}

/**
 * Ten presets as an account that uses them keeps them, in the order they were saved: eight used at
 * different times, one of them a model the fixture device lacks (gpt-6-codex, 设备没有), and two never
 * used. Read back the one used last is GPT-6.1 Sol high, so a new issue starts from it; the row shows
 * three or four and leaves the rest to 更多.
 */
export function agentPresets(): import('./fake-server/world.ts').StoredPreset[] {
  const preset = (
    id: string,
    agent: 'claude' | 'codex',
    model: string,
    modelName: string,
    effort: string | null,
    usedMinutesAgo: number | null,
  ) => ({
    id,
    agent,
    model,
    modelName,
    effort,
    usedAt: usedMinutesAgo === null ? null : ago(usedMinutesAgo * 60),
    deletedAt: null,
  });
  return [
    preset('pre_opus_high', 'claude', 'claude-opus-5-5', 'Opus 5.5', 'high', 40),
    preset('pre_sol_high', 'codex', 'gpt-6.1-sol', 'GPT-6.1 Sol', 'high', 5),
    preset('pre_opus_max', 'claude', 'claude-opus-5-5', 'Opus 5.5', 'max', 300),
    preset('pre_sonnet_medium', 'claude', 'claude-sonnet-5-5', 'Sonnet 5.5', 'medium', 1500),
    preset('pre_sol_xhigh', 'codex', 'gpt-6.1-sol', 'GPT-6.1 Sol', 'xhigh', 180),
    preset('pre_sonnet_high', 'claude', 'claude-sonnet-5-5', 'Sonnet 5.5', 'high', 9000),
    preset('pre_codex_gone', 'codex', 'gpt-6-codex', 'GPT-6 Codex', 'high', 40000),
    preset('pre_sol_medium', 'codex', 'gpt-6.1-sol', 'GPT-6.1 Sol', 'medium', 12000),
    preset('pre_opus_medium', 'claude', 'claude-opus-5-5', 'Opus 5.5', 'medium', null),
    preset('pre_sonnet_low', 'claude', 'claude-sonnet-5-5', 'Sonnet 5.5', 'low', null),
  ];
}

/** The models of Pi with two providers logged in: its ID starts with the provider, and Opus is Claude Code's too. */
const PI_MODELS = [
  {
    id: 'anthropic/claude-opus-5-6',
    displayName: 'Claude Opus 5.6',
    isDefault: true,
    efforts: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
  },
  {
    id: 'anthropic/claude-haiku-4-5',
    displayName: 'Claude Haiku 4.5',
    isDefault: false,
    efforts: ['off', 'minimal', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
  {
    id: 'openai/gpt-6.1-sol',
    displayName: 'GPT-6.1 Sol',
    isDefault: false,
    efforts: ['off', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
  },
  // One that does not reason has no efforts.
  { id: 'openai/gpt-5-nano', displayName: 'GPT-5 nano', isDefault: false, efforts: [] },
];

/** Pi on a device, installed and with two providers logged in unless `inspection` has it otherwise. */
export function piEntry(
  inspection: Partial<NonNullable<import('@/lib/api/types.ts').AgentEntry['inspection']>> = {},
): import('@/lib/api/types.ts').AgentEntry {
  return {
    agent: 'pi',
    provider: null,
    canRunCoordinator: true,
    capabilities: { planMode: false, questions: false, side: false },
    checkedAt: new Date().toISOString(),
    stale: false,
    inspection: {
      agent: 'pi',
      installed: true,
      authenticated: true,
      version: '0.80.10',
      account: { label: 'anthropic, openai' },
      models: PI_MODELS,
      ...inspection,
    },
  };
}

/** Pi as the Server answers for a device without it. */
export const piMissing = () =>
  piEntry({
    installed: false,
    authenticated: false,
    version: undefined,
    account: null,
    models: [],
    error: { code: 'agent_not_found', message: '没有找到 pi' },
  });

/** A preset of Pi's, used after any of `agentPresets`. */
export const piPreset = (): import('./fake-server/world.ts').StoredPreset => ({
  id: 'pre_pi_opus',
  agent: 'pi',
  provider: null,
  model: 'anthropic/claude-opus-5-6',
  modelName: 'Claude Opus 5.6',
  effort: 'high',
  usedAt: ago(1),
  deletedAt: null,
});

/** What a device has: the three agents, and no Pi. */
export function agentDirectory(): import('@/lib/api/types.ts').AgentEntry[] {
  const three = (['claude', 'codex', 'agy'] as const).map((agent) => ({
    agent,
    provider: agent === 'claude' ? 'subscription' : null,
    canRunCoordinator: ROUTER_AGENTS.includes(agent),
    capabilities: { planMode: true, questions: true, side: agent === 'claude' },
    checkedAt: new Date().toISOString(),
    stale: false,
    // The server works it out of the models (latestModels): a story with other models gives its own.
    ...(agent === 'claude' && { latest: { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5' } }),
    inspection: {
      agent,
      installed: true,
      authenticated: true,
      models:
        agent === 'agy'
          ? [
              {
                id: 'gemini-4-neon',
                displayName: 'Gemini 4 Neon',
                isDefault: true,
                efforts: ['low', 'high'],
                defaultEffort: 'low',
              },
            ]
          : agent === 'claude'
            ? [
                {
                  id: 'claude-opus-5-5',
                  displayName: 'Opus 5.5',
                  isDefault: true,
                  efforts: ['low', 'medium', 'high', 'max'],
                  defaultEffort: 'high',
                },
                {
                  id: 'claude-sonnet-5-5',
                  displayName: 'Sonnet 5.5',
                  isDefault: false,
                  efforts: ['low', 'medium', 'high'],
                  defaultEffort: 'medium',
                },
              ]
            : [
                {
                  id: 'gpt-6.1-sol',
                  displayName: 'GPT-6.1 Sol',
                  isDefault: true,
                  efforts: ['low', 'medium', 'high', 'xhigh'],
                  defaultEffort: 'medium',
                },
              ],
    },
  }));
  return [...three, piMissing()];
}
