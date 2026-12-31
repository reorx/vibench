// Every link goes through these, so that moving a page means changing one line.

import type { SetupStepId } from '@vibench/http';

export const paths = {
  home: () => '/',
  waits: () => '/?list=waits',
  /** The home page on a phone, whose `/` is the two lists. A desktop goes on to `/`. (`/home` leads to Signal Box.) */
  phoneHome: () => '/deck',
  deck: (id?: string | null) => (id == null ? '/' : `/projects/${encodeURIComponent(id)}`),
  /** 项目: every Project. `deleted`: come to restore this one, with the deleted ones shown. */
  projects: ({ deleted }: { deleted?: string } = {}) =>
    deleted === undefined ? '/projects' : `/projects?${new URLSearchParams({ deleted })}`,
  /** One Project's settings: over the list on a desktop, a page on a phone. */
  projectSettings: (id: string) => `/projects/${encodeURIComponent(id)}/settings`,
  addProject: () => '/?add=1',
  newCoordinator: () => '/?new=1',
  login: () => '/login',
  /** The account: its passkeys and the command-line clients. */
  account: () => '/account',
  /** 通知: this device's notifications and sounds, and every device that gets notifications. */
  notifications: () => '/notifications',
  /**
   * Approving a command-line client's login by the code its terminal printed (kb/docs/server-api.md
   * 「命令行客户端」): the server's links name this address. Without a code, the user types it in. Under
   * /account, not /cli: /cli/* belongs to the host, and the hosted site's Caddy never serves a page there.
   */
  cliAuthorize: (code?: string) => `/account/cli/authorize${code ? `?${new URLSearchParams({ code })}` : ''}`,
  /** On a phone the two lists: every Coordinator, and what waits for the user. */
  coordinators: () => '/',
  /**
   * A Coordinator's work page. `target` is what the user came for from the home page: a Flag on the
   * left, a Question's answer card, or the Router's stop and its current block; a Task on the left, gone to from a
   * Worker's chip. A reply is addressed by its Thread seq; a file to review opens in the viewer, and so do
   * the files of a request, which a notification names by the request's seq. The Worker opened on the right is `?worker=`.
   */
  coordinator: (
    id: string,
    {
      target,
    }: {
      target?:
        | { kind: 'router' }
        | { kind: 'flag' | 'question' | 'task' | 'reply' | 'request'; n: number }
        | { kind: 'review'; artifact: string };
    } = {},
  ) =>
    target?.kind === 'review'
      ? paths.coordinatorArtifact(id, target.artifact)
      : `/coordinators/${encodeURIComponent(id)}${
          target ? (target.kind === 'router' ? '?focus=router' : `?${target.kind}=${target.n}`) : ''
        }`,
  /** That Worker's session, at the end of a turn: `entry` is its Thread seq. The Thread goes to it too. */
  coordinatorTurn: (id: string, worker: string, entry: number) =>
    `/coordinators/${encodeURIComponent(id)}?${new URLSearchParams({ worker, turn: String(entry) })}`,
  /** `file`: one that came along with that version, by its path there, open over it. */
  coordinatorArtifact: (id: string, version: string, file?: string) =>
    `/coordinators/${encodeURIComponent(id)}?${new URLSearchParams({ artifact: version, ...(file && { file }) })}`,
  /** Private inspection links carry only an optional Thread sequence number. */
  coordinatorContext: (id: string, call?: number) =>
    `/coordinators/${encodeURIComponent(id)}/context` + (call ? '#call=' + call : ''),
  /** A Coordinator's work report: the chart, and the replay behind it. */
  coordinatorReport: (id: string) => `/coordinators/${encodeURIComponent(id)}/report`,
  coordinatorReportPublish: (id: string) => `/coordinators/${encodeURIComponent(id)}/report/publish`,
  connection: () => '/connection',
  /** 设置向导, at the step it stops at, or at the one named. */
  welcome: (step?: SetupStepId) => (step ? `/welcome?step=${step}` : '/welcome'),
  /** What Vibench takes on each device. */
  storage: () => '/storage',
  /** The agents of every device: version, login and models, and checking them again. */
  models: () => '/models',
  /** autopilot 和工作时段. */
  autopilot: () => '/autopilot',
  /** The devices and each one's page (系统授权, access, processes): shared with the old interface. */
  devices: () => '/devices',
  device: (deviceId: string) => `/devices/${deviceId}`,
  /** A project, from a shared page: its Deck here, its issue list in the old interface. */
  project: (projectId: string) => `/projects/${encodeURIComponent(projectId)}`,
};

export const v1 = {
  home: () => '/v1',
  projects: () => '/v1/projects',
  addProject: () => '/v1/projects?add=1',
  account: () => '/v1/account',
  notifications: () => '/v1/notifications',
  connection: () => '/v1/connection',
  cliAuthorize: (code?: string) => '/v1' + paths.cliAuthorize(code),
  herdr: (selection?: { device: string; pane: string }) =>
    `/v1/herdr${selection ? `?${new URLSearchParams(selection)}` : ''}`,
  herdrAgent: (deviceId: string, paneId: string) =>
    `/v1/herdr/${encodeURIComponent(deviceId)}/${encodeURIComponent(paneId)}`,
  devices: () => '/v1/devices',
  device: (deviceId: string) => `/v1/devices/${deviceId}`,
  /** The list of the prompts the user can change, one copy for the account, and the session templates. */
  prompts: () => '/v1/prompts',
  /** The prompts list scrolled to its session templates. */
  promptsTemplates: () => '/v1/prompts#templates',
  /** One prompt's page, by its key (merge, review, …). */
  prompt: (key: string) => `/v1/prompts/${key}`,
  /** One of the user's own session templates; the built-in one's id goes on to the rework prompt. */
  sessionTemplate: (templateId: string) => `/v1/prompts/templates/${templateId}`,
  newSessionTemplate: () => '/v1/prompts/templates/new',
  /** The settings of the agents Vibench starts, one copy for the account: Claude 运行方式. */
  agents: () => '/v1/agents',
  /** The account's signal colours and the grouping of 待你处理 (外观), and this device's theme. */
  appearance: () => '/v1/appearance',
  /**
   * A project's issue list. `state` (lib/issue-list.ts: `ended`, `all`, or a workflow type) opens it
   * showing only those states, from a count of the project list; the board does not take it.
   */
  project: (projectId: string, filter?: { state?: string }) =>
    `/v1/projects/${projectId}${filter?.state ? `?${new URLSearchParams({ state: filter.state })}` : ''}`,
  projectBoard: (projectId: string) => `/v1/projects/${projectId}/board`,
  newIssue: (projectId: string) => `/v1/projects/${projectId}/issues/new`,
  /**
   * An issue: its column and, on a desktop, its session beside it. `session` is the session shown
   * there; without it, the main session. Below 1024px each session has its own page (`issueSession`).
   */
  issue: (issueId: string, session?: string) =>
    `/v1/issues/${issueId}${session ? `?${new URLSearchParams({ session })}` : ''}`,
  /** One session of an issue on its own page, below 1024px: the level under the issue. */
  issueSession: (issueId: string, sessionId: string) => `/v1/issues/${issueId}/sessions/${sessionId}`,
  editIssue: (issueId: string) => `/v1/issues/${issueId}/edit`,
  /**
   * The review of one version of an issue's plan: the item and the version's number. On a desktop it
   * opens in the issue page, `session` the session shown before it, which going back shows again.
   */
  planReview: (issueId: string, itemId: string, version: number, session?: string) =>
    `/v1/issues/${issueId}/items/${itemId}/versions/${version}${session ? `?${new URLSearchParams({ session })}` : ''}`,
  /**
   * The desktop Workbench, with an issue opened on its right. `tab` is the sidebar's tab
   * (attention, active, todo, ended), carried in the query; without it the sidebar shows attention.
   * `session` is the session shown in its session list and pane; without it, the main session.
   */
  workbench: (issueId?: string, tab?: string, session?: string) =>
    `${issueId ? `/v1/workbench/issues/${issueId}` : '/v1/workbench'}${workbenchQuery(tab, session)}`,
  /**
   * One version of an issue's plan, reviewed inside the Workbench's detail area. `session` is the
   * session shown before it, which going back from the review shows again.
   */
  workbenchPlan: (issueId: string, itemId: string, version: number, tab?: string, session?: string) =>
    `/v1/workbench/issues/${issueId}/items/${itemId}/versions/${version}${workbenchQuery(tab, session)}`,
};

function workbenchQuery(tab: string | undefined, session: string | undefined): string {
  const query = new URLSearchParams();
  if (tab) query.set('tab', tab);
  if (session) query.set('session', session);
  const text = query.toString();
  return text === '' ? '' : `?${text}`;
}
