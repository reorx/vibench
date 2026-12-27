import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { VERSION_HEADERS } from './version.ts';
// The server's HTTP API, used the way the web will use it: log in, keep the cookie, call /api.
import type {
  ApiError,
  AgentSelection,
  AttachmentUpload,
  ExecutionOverrides,
  Device,
  Issue,
  InitialKind,
  ExecuteResult,
  IssueActivity,
  IssueItem,
  IssueItemVersion,
  IssueItemVersionDetail,
  Item,
  ItemOf,
  PlanReview,
  Project,
  PromptView,
  QuestionSubmission,
  SessionRecord,
  Session,
  StartResult,
  Submission,
} from './types.ts';
import { waitFor } from './wait.ts';

export interface Response<T> {
  status: number;
  body: T;
  serverTiming?: string;
}

type IssueCore = Pick<Issue, 'id' | 'projectId' | 'number' | 'title' | 'description' | 'attachments' | 'createdAt' | 'revision'>;
type WireIssue = IssueCore & {
  state: string;
  planned: boolean;
  run: Omit<Issue, keyof IssueCore | 'categoryId'>;
  board: { categoryId: string };
};

/** The scenarios follow execution, including its end time and the revision of the whole view. */
function flattenIssue({ run, board, revision, state, planned, ...core }: WireIssue): Issue & { updatedAt: string } {
  return { ...core, ...run, categoryId: board.categoryId, revision, updatedAt: revision };
}

/** HTTP and issue.updated share the same Issue. Leave nested user data (such as tool inputs) alone. */
export function parseApiResponse<T>(text: string): T {
  const data = JSON.parse(text);
  const unpack = (issue: WireIssue) => issue?.run && issue.board ? flattenIssue(issue) : issue;
  if (data?.issue) data.issue = unpack(data.issue);
  if (Array.isArray(data?.issues)) data.issues = data.issues.map(unpack);
  if (Array.isArray(data?.cards)) {
    for (const card of data.cards) if (card.issue) card.issue = unpack(card.issue);
  }
  return data;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, what: string) {
    super(`${what} → ${status} ${JSON.stringify(body)}`);
    this.status = status;
    this.body = body;
  }
}

export interface NewIssue extends Partial<AgentSelection> {
  title: string;
  description: string;
  workspace?: 'main' | 'worktree';
  initialKind?: InitialKind;
  designSkills?: boolean;
  executeAgent?: AgentSelection['agent'] | null;
  executeModel?: string | null;
  executeEffort?: string | null;
  planMode?: boolean;
  extraRequirements?: string | null;
  /** Enabled follow-ups and optional Issue overrides (null follows the prompt-page settings). */
  verificationMode?: 'auto' | 'off';
  autoReview?: boolean;
  reviewAgent?: AgentSelection['agent'] | null;
  reviewModel?: string | null;
  reviewEffort?: string | null;
  verificationAgent?: AgentSelection['agent'] | null;
  verificationModel?: string | null;
  verificationEffort?: string | null;
  /** The attachments' complete list: uploads (upl_…) and the issue's own (ii_…). */
  attachments?: string[];
  start?: boolean;
}

/** A session added after the main session: the body of POST /api/issues/:id/sessions. */
export interface NewSession extends Partial<AgentSelection> {
  /** Left out: the server names it from the template (API 74). */
  name?: string;
  /** 会话 Goal: kept as written; the session's title is written from it by its Reporter. */
  goal: string;
  /** blank, a built-in template's id or the user's own (stp_…). */
  templateId: string;
  /** The first message, sent exactly as it is. */
  prompt: string;
  purpose?: 'planning';
  planMode?: boolean;
  /** The main session is at work: the user confirmed to interrupt it. */
  interrupt?: boolean;
}

export class Api {
  readonly baseUrl: string;
  cookie = '';
  /** The directory of the run this server belongs to, for native record metadata that HTTP does not expose. */
  readonly runRoot: string | undefined;

  private readonly requestSignal: (() => AbortSignal) | undefined;

  constructor(baseUrl: string, runRoot?: string, requestSignal?: () => AbortSignal) {
    this.baseUrl = baseUrl;
    this.runRoot = runRoot;
    this.requestSignal = requestSignal;
  }

  async login(username: string, password: string): Promise<void> {
    const response = await fetch(`${this.baseUrl}/api/auth/login`, {
      method: 'POST',
      signal: this.requestSignal?.(),
      headers: { ...VERSION_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!response.ok) throw new ApiRequestError(response.status, await response.json(), 'login');
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith('vibench_session='));
    if (!cookie) throw new Error('login set no cookie');
    this.cookie = cookie.split(';')[0]!;
  }

  /** Any status; the caller looks at it. */
  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<Response<T>> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      signal: this.requestSignal?.(),
      headers: { ...VERSION_HEADERS, cookie: this.cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const serverTiming = response.headers.get('server-timing');
    return {
      status: response.status,
      body: text === '' ? (null as T) : parseApiResponse<T>(text),
      ...(serverTiming && { serverTiming }),
    };
  }

  reportPerformance(rows: import('../../../packages/http/src/page-perf.ts').PagePerformance) {
    return this.request<null>('POST', '/api/perf/page', rows);
  }

  /** Throws unless the status is 2xx. */
  async ok<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.request<T | ApiError>(method, path, body);
    if (response.status < 200 || response.status >= 300) {
      throw new ApiRequestError(response.status, response.body, `${method} ${path}`);
    }
    return response.body as T;
  }

  // ---- reading ----

  async devices(): Promise<Device[]> {
    return (await this.ok<{ devices: Device[] }>('GET', '/api/devices')).devices;
  }

  async device(id: string): Promise<Device | undefined> {
    return (await this.devices()).find((device) => device.id === id);
  }

  async projects(): Promise<Project[]> {
    return (await this.ok<{ projects: Project[] }>('GET', '/api/projects')).projects;
  }

  /** Newest first. */
  async issuesOf(projectId: string): Promise<Issue[]> {
    return (await this.ok<{ issues: Issue[] }>('GET', `/api/projects/${projectId}/issues`)).issues;
  }

  /** The account's prompts as the prompts page lists them. */
  async prompts(): Promise<PromptView[]> {
    return (await this.ok<{ prompts: PromptView[] }>('GET', '/api/prompts')).prompts;
  }

  /** The text a start of this issue sends to claude. */
  async preview(issueId: string): Promise<string> {
    return (await this.ok<{ text: string }>('GET', `/api/issues/${issueId}/preview`)).text;
  }

  async issue(id: string): Promise<Issue> {
    return (await this.ok<{ issue: Issue }>('GET', `/api/issues/${id}`)).issue;
  }

  async session(id: string): Promise<Session> {
    return (await this.ok<{ session: Session }>('GET', `/api/sessions/${id}`)).session;
  }

  /** The whole timeline, oldest first. */
  async items(sessionId: string): Promise<Item[]> {
    const all: Item[] = [];
    let after = 0;
    while (true) {
      const page = await this.ok<{ items: Item[]; hasMore: boolean }>(
        'GET',
        `/api/sessions/${sessionId}/items?after=${after}&limit=200`,
      );
      all.push(...page.items);
      if (!page.hasMore || page.items.length === 0) return all;
      after = page.items.at(-1)!.id;
    }
  }

  /** The issue's activity, oldest first. */
  async activities(issueId: string): Promise<IssueActivity[]> {
    return (await this.ok<{ activities: IssueActivity[] }>('GET', `/api/issues/${issueId}/activities`)).activities;
  }

  /** The issue's submissions of one kind (all kinds without one), oldest first. */
  async submissions<K extends Submission['kind']>(issueId: string, kind?: K): Promise<Extract<Submission, { kind: K }>[]> {
    const { submissions } = await this.ok<{ submissions: Submission[] }>('GET', `/api/issues/${issueId}/submissions`);
    return submissions.filter((s): s is Extract<Submission, { kind: K }> => kind === undefined || s.kind === kind);
  }

  /** A file as it is downloaded: any status, the response headers and the bytes. */
  async file(issueId: string, fileId: string): Promise<{ status: number; headers: Headers; bytes: Buffer }> {
    const path = filePath(issueId, fileId);
    const response = await fetch(`${this.baseUrl}${path}`, { headers: { ...VERSION_HEADERS, cookie: this.cookie } });
    return { status: response.status, headers: response.headers, bytes: Buffer.from(await response.arrayBuffer()) };
  }

  /** Read only the native record metadata and start notifications from the disposable run's replica. */
  async sessionRecord(sessionId: string): Promise<SessionRecord | undefined> {
    if (this.runRoot === undefined) throw new Error('sessionRecord requires the run directory');
    const db = new DatabaseSync(join(this.runRoot, 'server.sqlite'), { readOnly: true });
    try {
      const row = db.prepare('select agent_session_id, transcript_path, launch from as_replica_sessions where id = ?').get(sessionId);
      if (typeof row?.agent_session_id !== 'string') return undefined;
      const starts = db.prepare(`
        select json_extract(payload, '$.agentSessionId') as agentSessionId
        from as_replica_outbox where session_id = ? and kind in ('started', 'recovered') order by id
      `).all(sessionId);
      return {
        agentSessionId: row.agent_session_id,
        transcriptPath: typeof row.transcript_path === 'string' ? row.transcript_path : null,
        starts: starts.map(({ agentSessionId }) => typeof agentSessionId === 'string' ? agentSessionId : null),
        launch: JSON.parse(String(row.launch)) as SessionRecord['launch'],
      };
    } finally {
      db.close();
    }
  }

  // ---- doing ----

  async addProject(path: string, deviceId?: string): Promise<Project> {
    return (await this.ok<{ project: Project }>('POST', '/api/projects', { path, deviceId })).project;
  }

  async createIssue(projectId: string, issue: NewIssue): Promise<StartResult> {
    return this.ok<StartResult>('POST', `/api/projects/${projectId}/issues`, {
      // Ordinary scenarios start directly; planning scenarios opt in explicitly.
      initialKind: 'default', planMode: false,
      // Keep the test budget explicit and independent of the initial selection.
      executeAgent: 'claude', executeModel: 'claude-sonnet-5', executeEffort: 'high',
      // Ordinary scenarios do not start follow-ups; Reporter scenarios opt in.
      workspace: 'main', agent: 'claude', model: 'claude-sonnet-5', effort: 'high',
      autoReview: false, verificationMode: 'off', ...issue,
    });
  }

  /** Uploads a file for an issue to be saved with: its bytes as the body, its name and an image's size in the query. */
  async uploadAttachment(
    bytes: Uint8Array,
    name: string,
    type: string,
    size?: { width: number; height: number },
  ): Promise<AttachmentUpload> {
    const query = new URLSearchParams({ name, ...(size ? { width: String(size.width), height: String(size.height) } : {}) });
    const response = await fetch(`${this.baseUrl}/api/attachments?${query}`, {
      method: 'POST',
      headers: { ...VERSION_HEADERS, cookie: this.cookie, 'content-type': type },
      body: new Uint8Array(bytes),
    });
    const body = (await response.json()) as { upload: AttachmentUpload } | ApiError;
    if (response.status !== 201) throw new ApiRequestError(response.status, body, 'POST /api/attachments');
    return (body as { upload: AttachmentUpload }).upload;
  }

  /** Adds a session after the main session, which it replaces as the main session. */
  async createSession(issueId: string, session: NewSession): Promise<StartResult> {
    return this.ok<StartResult>('POST', `/api/issues/${issueId}/sessions`, {
      agent: 'claude', model: 'claude-sonnet-5', effort: 'high', ...session,
    });
  }

  async sendMessage(sessionId: string, text: string): Promise<Item> {
    return (await this.ok<{ item: Item }>('POST', `/api/sessions/${sessionId}/messages`, { text })).item;
  }

  async interrupt(sessionId: string): Promise<Session> {
    return (await this.ok<{ session: Session }>('POST', `/api/sessions/${sessionId}/interrupt`)).session;
  }

  async resume(sessionId: string, text?: string): Promise<StartResult> {
    return this.ok<StartResult>('POST', `/api/sessions/${sessionId}/resume`, text === undefined ? {} : { text });
  }

  /** Answers a question claude asked. Returns the request, now answered. */
  async answer(sessionId: string, requestId: string, submission: QuestionSubmission): Promise<ItemOf<'request'>> {
    const path = `/api/sessions/${sessionId}/requests/${requestId}/answer`;
    return (await this.ok<{ item: ItemOf<'request'> }>('POST', path, submission)).item;
  }

  /** The item of a request on the timeline: a question, or a request to leave plan mode. */
  async requestItem(sessionId: string, requestId: string): Promise<ItemOf<'request'>> {
    return (await this.ok<{ item: ItemOf<'request'> }>('GET', `/api/sessions/${sessionId}/requests/${requestId}`)).item;
  }

  /** What is attached to the issue, oldest first: its plan, with every version of it. */
  async issueItems(issueId: string): Promise<IssueItem[]> {
    return (await this.ok<{ items: IssueItem[] }>('GET', `/api/issues/${issueId}/items`)).items;
  }

  /** One version of an issue item, with its content. */
  async itemVersion(issueId: string, version: VersionRef): Promise<IssueItemVersionDetail> {
    return (await this.ok<{ version: IssueItemVersionDetail }>('GET', versionPath(issueId, version))).version;
  }

  /** Saves the draft of the annotations on a version of the plan. */
  async reviewPlan(issueId: string, version: VersionRef, review: PlanReview): Promise<IssueItemVersion> {
    const path = `${versionPath(issueId, version)}/review`;
    return (await this.ok<{ version: IssueItemVersion }>('PUT', path, review)).version;
  }

  /** Sends the annotations to claude, which revises the plan. */
  async revisePlan(issueId: string, version: VersionRef, review: PlanReview): Promise<IssueItemVersion> {
    const path = `${versionPath(issueId, version)}/revise`;
    return (await this.ok<{ version: IssueItemVersion }>('POST', path, review)).version;
  }

  /** Ends the planning session and starts the one that carries this version of the plan out. */
  async executePlan(issueId: string, version: VersionRef, overrides?: ExecutionOverrides): Promise<ExecuteResult> {
    return this.ok<ExecuteResult>('POST', `${versionPath(issueId, version)}/execute`, overrides);
  }

  /** Withdraws the issue's follow-up request, as the cancel on the session card does. */
  async cancelFollowUpRequest(issueId: string): Promise<Issue> {
    return (await this.ok<{ issue: Issue }>('DELETE', `/api/issues/${issueId}/follow-up-request`)).issue;
  }

  async startIssue(issueId: string, expectedRevision?: string): Promise<StartResult> {
    return this.ok<StartResult>('POST', `/api/issues/${issueId}/start`, expectedRevision === undefined ? undefined : { expectedRevision });
  }

  // ---- waiting ----

  /** The first item after `afterId` that matches. */
  async waitForItem<K extends Item['kind']>(
    sessionId: string,
    kind: K,
    {
      afterId = 0,
      match = () => true,
      timeoutMs,
    }: { afterId?: number; match?: (item: ItemOf<K>) => boolean; timeoutMs?: number } = {},
  ): Promise<ItemOf<K>> {
    let seen: Item[] = [];
    return waitFor(
      `a ${kind} item in session ${sessionId}`,
      async () => {
        seen = await this.items(sessionId);
        return seen.find(
          (item): item is ItemOf<K> => item.id > afterId && item.kind === kind && match(item as ItemOf<K>),
        );
      },
      { timeoutMs, describe: () => seen.map(summarize) },
    );
  }

  /** The version of the issue's plan that a request on the timeline brought, once it is there. */
  async waitForPlanVersion(issueId: string, request: ItemOf<'request'>, timeoutMs?: number): Promise<IssueItemVersion> {
    let seen: IssueItem[] = [];
    return waitFor(
      `the plan version of request ${request.requestId} of issue ${issueId}`,
      async () => {
        seen = await this.issueItems(issueId);
        return seen.flatMap((item) => item.versions).find((version) => version.id === request.issueItemVersionId);
      },
      { timeoutMs, describe: () => seen },
    );
  }

  /** The end of the next turn after `afterId`. */
  waitForTurnEnd(sessionId: string, afterId = 0, timeoutMs?: number): Promise<ItemOf<'turn_end'>> {
    return this.waitForItem(sessionId, 'turn_end', { afterId, timeoutMs });
  }

  async waitForIssue(id: string, what: string, match: (issue: Issue) => boolean, timeoutMs?: number): Promise<Issue> {
    let last: Issue | undefined;
    return waitFor(
      `issue ${id}: ${what}`,
      async () => {
        last = await this.issue(id);
        return match(last) && last;
      },
      { timeoutMs, describe: () => last },
    );
  }

  async waitForSession(id: string, what: string, match: (session: Session) => boolean, timeoutMs?: number) {
    let last: Session | undefined;
    return waitFor(
      `session ${id}: ${what}`,
      async () => {
        last = await this.session(id);
        return match(last) && last;
      },
      { timeoutMs, describe: () => last },
    );
  }

  async waitForDevice(id: string, online: boolean, timeoutMs = 30_000): Promise<Device> {
    return waitFor(
      `device ${id} to be ${online ? 'online' : 'offline'}`,
      async () => {
        const device = await this.device(id);
        return device?.online === online && device;
      },
      { timeoutMs },
    );
  }

  /** The id of the newest item, to wait for what comes after it. */
  async lastItemId(sessionId: string): Promise<number> {
    return (await this.items(sessionId)).at(-1)?.id ?? 0;
  }
}

/** What addresses a version: its item and its number within it. A version read from the server will do. */
export type VersionRef = Pick<IssueItemVersion, 'issueItemId' | 'version'>;

/** Where a file is downloaded (kb/docs/server-api.md「文件」). */
export function filePath(issueId: string, fileId: string): string {
  return `/api/issues/${issueId}/files/${fileId}`;
}

function versionPath(issueId: string, version: VersionRef): string {
  return `/api/issues/${issueId}/items/${version.issueItemId}/versions/${version.version}`;
}

/** A short description of an item for error messages. */
export function summarize(item: Item): string {
  switch (item.kind) {
    case 'assistant_text':
    case 'user_message':
      return `${item.id}:${item.kind}:${item.text.slice(0, 40)}`;
    case 'tool_call':
      return `${item.id}:tool_call:${item.name}:${item.state}`;
    case 'turn_end':
      return `${item.id}:turn_end:${item.outcome}:${item.subtype}`;
    case 'session_ended':
      return `${item.id}:session_ended:${item.reason}`;
    default:
      return `${item.id}:${item.kind}`;
  }
}
