// A server with the /agent/v1 routes the command line calls (kb/docs/server-api.md), answering
// from fixtures.ts, plus /cli/download for the upgrade. It records what it was asked, and the
// multipart body of every report staged. With submissionRoutes off it is a server from before
// submissions: /records/:kind?version= instead of /submissions/:kind?number=, batchTitle instead of
// submissionTitle.
import { createHash } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import type {
  AgentReportResult, AgentComment, IssueChoices, IssueInput, StartResult,
  AgentIssue,
  AgentPlan,
  AgentSubmission,
  AgentTreeType,
} from '@vibench/http';
import { API_VERSION, API_VERSION_HEADER, TUNNEL_VERSION, TUNNEL_VERSION_HEADER } from '@vibench/connection/version';
import type { CliAuthorizationResponse, CliClient, CliPollResponse, Project } from '@vibench/http';
import * as data from './fixtures.ts';

/** An error answer: `{ error: { code, message } }` with this status. */
export interface Refusal {
  status: number;
  code: string;
  message: string;
}

export interface FakeOptions {
  savedChoices: boolean;
  deviceEntry: boolean;
  failUpload: number | null;
  uploadRefusal: Refusal;
  startStatus: 'running' | 'draft' | 'waiting';
  startError: StartResult['startError'];
  pollStatus: CliPollResponse['status'];
  beforePoll?: () => Promise<void>;
  projects: Project[];
  apiRefusal: Refusal | null;
  report: AgentReportResult | Refusal;
  numberedRoutes: boolean;
  readRoutes: boolean;
  /** false: a server from before submissions (API 27 and older). */
  submissionRoutes: boolean;
  reportFacts: boolean;
  emptyReads: boolean;
  issue: AgentIssue;
  plans: AgentPlan[];
  /** The X-Vibench-Cli-Version header on every agent response; null leaves it out. */
  cliVersion: string | null;
  /** false: a server from before /agent/v1, every agent path is a missing route. */
  agentRoutes: boolean;
  /** What /cli/download/<platform> serves, or redirects to with `location`; null answers 404. */
  download: { bytes: Uint8Array; sha256?: string; version?: string; location?: string } | null;
  /** Never answer the agent routes (the command's timeout). */
  hang: boolean;
  /** The answer to POST …/comments. */
  commentRefusal: Refusal | null;
  /** false: a server from before turns: no turns or lastTurn in a session, no /transcript route. */
  recall: boolean;
  /** false: a server from before API 72, without /tree. */
  treeRoute: boolean;
  /** What GET …/submissions/verification answers with. */
  submission: AgentSubmission;
}

interface Recorded {
  method: string;
  path: string;
  search: string;
  session: string | null;
  authorization: string | null;
}

/** A file part of a multipart body, as the server parsed it. */
interface Part {
  field: string;
  filename: string;
  type: string;
  bytes: Uint8Array;
}

/** One POST /agent/v1/reports: its headers and what its body parsed into. */
export interface StagedReport {
  contentType: string | null;
  contentLength: string | null;
  /** How many bytes the body really had. */
  received: number;
  /** The text fields, by name. */
  fields: Record<string, string>;
  /** The file parts in the order they came. */
  parts: Part[];
}

function failure(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error: { code, message } }, { status, headers });
}

async function parseReport(req: Request): Promise<StagedReport> {
  const contentType = req.headers.get('Content-Type');
  const raw = new Uint8Array(await req.arrayBuffer());
  const form = await new Response(raw, { headers: { 'Content-Type': contentType ?? '' } }).formData();
  const submitted: StagedReport = {
    contentType,
    contentLength: req.headers.get('Content-Length'),
    received: raw.length,
    fields: {},
    parts: [],
  };
  for (const [field, value] of form.entries()) {
    if (typeof value === 'string') submitted.fields[field] = value;
    else
      submitted.parts.push({
        field,
        filename: value.name,
        type: value.type,
        bytes: new Uint8Array(await value.arrayBuffer()),
      });
  }
  return submitted;
}

export function fakeServer(initial: Partial<FakeOptions> = {}) {
  const options: FakeOptions = {
    savedChoices: true, deviceEntry: false, failUpload: null, uploadRefusal: { status: 400, code: 'invalid_request', message: '上传失败' }, startStatus: 'running', startError: null,
    pollStatus: 'approved',
    projects: [{ id: 'prj_host', deviceId: 'device', name: 'Example', path: '/repos/example', git: true, currentBranch: 'main', createdAt: '2026-11-18', deletedAt: null }],
    apiRefusal: null,
    report: { report: { id: 'rpt_test', staged: true }, message: '已收下。Reporter 正常结束回合后生效；要改就再交一次，以最后一次为准。' },
    numberedRoutes: true,
    readRoutes: true,
    submissionRoutes: true,
    reportFacts: false,
    emptyReads: false,
    issue: data.worktreeIssue,
    plans: [data.planOne, data.planTwo],
    cliVersion: '0.1.0',
    agentRoutes: true,
    download: null,
    hang: false,
    commentRefusal: null,
    recall: true,
    treeRoute: true,
    submission: data.submission,
    ...initial,
  };
  const requests: Recorded[] = [];
  const reports: StagedReport[] = [];
  /** The comments written: the issue number the path had (null: no number) and the raw JSON body. */
  const comments: Array<{ issue: number | null; body: string; contentType: string | null }> = [];
  let downloads = 0;
  const hanging = new Set<() => void>();

  const client: CliClient = { id: 'cli_test', name: '', permission: 'read', approvedAt: '2026-11-18', lastUsedAt: null };
  const choices: IssueChoices = {
    initialKind: 'planning',
    planMode: false,
    designSkills: false,
    agent: 'codex',
    provider: null,
    model: 'test-model',
    effort: 'high',
    executeAgent: null,
    executeProvider: null,
    executeModel: null,
    executeEffort: null,
    autoReview: true,
    reviewAgent: null,
    reviewProvider: null,
    reviewModel: null,
    reviewEffort: null,
    verificationMode: 'off',
    verificationAgent: null,
    verificationProvider: null,
    verificationModel: null,
    verificationEffort: null,
    mergeAgent: null,
    mergeProvider: null,
    mergeModel: null,
    mergeEffort: null,
  };
  const uploads: { name: string; width: number; height: number; bytes: Uint8Array }[] = [];
  const creations: (IssueInput & { start?: boolean })[] = [];
  const clientComments: { issue: number; comment: AgentComment }[] = [];
  let applications = 0;
  let deviceCode = '';
  let pending = false;
  let authorized = false;
  const bearer = (req: Request) => authorized && req.headers.get('authorization') === 'Bearer test-client-token';

  async function api(path: string, req: Request): Promise<Response> {
    const session = req.headers.get('X-Vibench-Session') === data.CREDENTIAL.session && req.headers.get('Authorization') === `Bearer ${data.CREDENTIAL.auth}`;
    if (session && options.deviceEntry) return new Response(null, { status: 404 });
    if (req.headers.get(API_VERSION_HEADER) !== String(API_VERSION) || req.headers.get(TUNNEL_VERSION_HEADER) !== String(TUNNEL_VERSION))
      return failure(428, 'version_required', '缺少版本头');
    if (options.apiRefusal) return failure(options.apiRefusal.status, options.apiRefusal.code, options.apiRefusal.message);
    if (req.method === 'POST' && !req.headers.has('authorization')) {
      if (path === '/api/cli/authorizations') {
        client.name = (await req.json() as { name: string }).name;
        pending = true;
        applications++;
        deviceCode = 'private-device-code-' + applications;
        const userCode = applications === 1 ? 'BCDF-GHJK' : 'JKLM-' + applications;
        const answer: CliAuthorizationResponse = { deviceCode, userCode, intervalSeconds: 0.01,
          hostedUrl: 'https://hosted.example/account/cli/authorize?code=' + userCode,
          localUrl: 'http://127.0.0.1:4638/account/cli/authorize?code=' + userCode, expiresAt: new Date(Date.now() + 1_200_000).toISOString() };
        return Response.json(answer, { status: 201 });
      }
      if (path === '/api/cli/authorizations/token') {
        if (!pending || (await req.json() as { deviceCode: string }).deviceCode !== deviceCode) return Response.json({ status: 'expired' });
        await options.beforePoll?.();
        const status = options.pollStatus;
        if (status !== 'pending') pending = false;
        if (status === 'approved') authorized = true;
        return Response.json(status === 'approved' ? { status, client, token: 'test-client-token' } : { status });
      }
    }
    if (bearer(req) || session) {
      if (path === '/api/issue-choices' && req.method === 'GET') return Response.json({ choices: options.savedChoices ? choices : null, updatedAt: null });
      if (req.method === 'POST' && (path === '/api/attachments' || path === '/api/projects/' + (session ? 'current' : options.projects[0]?.id) + '/issues')) {
        if (!session && client.permission === 'read') return failure(403, 'client_not_allowed', '缺少创建权限');
        if (path === '/api/attachments') {
          if (uploads.length + 1 === options.failUpload) {
            const { status, code, message } = options.uploadRefusal;
            return failure(status, code, message);
          }
          const params = new URL(req.url).searchParams;
          const upload = { name: params.get('name')!, width: Number(params.get('width')), height: Number(params.get('height')), bytes: new Uint8Array(await req.arrayBuffer()) };
          uploads.push(upload);
          return Response.json({ upload: { id: 'upl_' + uploads.length, name: upload.name, width: upload.width, height: upload.height, size: upload.bytes.length, mime: 'image/png' } }, { status: 201 });
        }
        const input = await req.json() as IssueInput & { start?: boolean };
        if (input.start && client.permission !== 'start') return failure(403, 'client_not_allowed', '缺少启动权限');
        creations.push(input);
        const { title, description, dependsOn, attachments, start, ...settings } = input;
        return Response.json(
          {
            issue: {
              title, description, dependsOn, attachments,
              number: 3,
              projectId: options.projects[0]?.id,
              run: { ...settings, status: start ? options.startStatus : 'draft' },
            },
            startError: input.start ? options.startError : null,
          },
          { status: 201 },
        );
      }
    }
    if (!bearer(req)) return failure(401, 'unauthorized', '未登录');
    if (req.method === 'POST' && path === '/api/cli/logout') { authorized = false; return new Response(null, { status: 204 }); }
    if (req.method !== 'GET') return failure(403, 'client_not_allowed', '没有权限');
    if (path === '/api/cli/whoami') return Response.json(client);
    if (path === '/api/projects') return Response.json({ projects: options.projects });
    if (path === '/api/workbench')
      return Response.json({
        projects: options.projects,
        cards: [
          {
            issue: {
              number: data.worktreeIssue.number,
              title: data.worktreeIssue.title,
              projectId: options.projects[0]?.id,
              run: { status: data.worktreeIssue.status, attention: { reason: 'question' } },
            },
            glance: {},
          },
        ],
      });
    return failure(403, 'client_not_allowed', '没有权限');
  }

  async function agent(url: URL, req: Request): Promise<Response> {
    const headers: Record<string, string> =
      options.cliVersion === null ? {} : { 'X-Vibench-Cli-Version': options.cliVersion };
    const json = (body: unknown) => Response.json(body, { headers });
    const answer = (result: object | Refusal) =>
      'status' in result ? failure(result.status, result.code, result.message, headers) : json(result);
    const clientRequest = bearer(req) && !req.headers.has('X-Vibench-Session') &&
      options.projects.some(project => project.id === req.headers.get('X-Vibench-Project'));
    const clientRead = clientRequest && req.method === 'GET';
    const clientWrite = clientRequest && req.method === 'POST' && /^\/agent\/v1\/issues\/\d+\/comments$/.test(url.pathname);
    if (clientWrite && client.permission === 'read') return failure(403, 'client_not_allowed', '缺少评论权限');
    if (!clientRead && !clientWrite && (
      req.headers.get('X-Vibench-Session') !== data.CREDENTIAL.session ||
      req.headers.get('Authorization') !== `Bearer ${data.CREDENTIAL.auth}`
    ))
      return failure(401, 'invalid_agent_credential', '会话凭据无效', headers);
    if (options.hang) return new Promise<Response>((resolve) => hanging.add(() => resolve(json({}))));
    let path = url.pathname.slice('/agent/v1'.length);
    if (req.method === 'POST') {
      const written = /^(?:\/issues\/(\d+))?\/comments$/.exec(path);
      if (written) {
        const body = await req.text();
        comments.push({ issue: written[1] ? Number(written[1]) : null, body, contentType: req.headers.get('Content-Type') });
        if (options.commentRefusal) return answer(options.commentRefusal);
        const comment: AgentComment = { at: '2026-11-09T03:00:00Z', text: (JSON.parse(body) as { text: string }).text,
          author: clientWrite ? { type: 'client', name: client.name } : data.comments[1]!.author };
        if (clientWrite) clientComments.push({ issue: Number(written[1]), comment });
        return json({ comment });
      }
      if (path === '/reports') {
        reports.push(await parseReport(req));
        return answer(options.report);
      }
      return failure(404, 'not_found', '接口不存在', headers);
    }
    if (req.method !== 'GET') return failure(404, 'not_found', '接口不存在', headers);
    if (path === '/issues' && options.numberedRoutes) return json({ issues: [options.issue, data.mainIssue].map(issue => ({ number: issue.number, title: issue.title, status: issue.status, current: !clientRead && issue.id === options.issue.id, attention: null, updatedAt: '2026-11-18T00:00:00Z' })) });
    if (path.startsWith('/issues/') && options.numberedRoutes) {
      const match = /^\/issues\/(\d+)(.*)$/.exec(path)!;
      const issue = [options.issue, data.mainIssue].find(i => i.number === Number(match[1]));
      if (!issue) return failure(404, 'issue_not_found', `这个项目没有 #${match[1]}`, headers);
      if (!match[2]) return json({ issue });
      path = match[2]!;
    }
    if (path === '/issue') return json({ issue: options.issue });
    if (path === '/sessions') return json({ sessions: clientRead ? data.sessions.map(s => ({ ...s, current: false })) : data.sessions });
    const one = /^\/sessions\/(\d+)$/.exec(path);
    if (one) {
      const session = [data.sessionOne, data.sessionTwo].find((s) => s.index === Number(one[1]));
      if (!session) return failure(404, 'session_not_found', `没有第 ${one[1]} 条会话`, headers);
      const { turns: _turns, lastTurn: _lastTurn, ...before } = session;
      const detail = { ...(options.recall ? session : before), ...(clientRead ? { current: false } : {}) };
      const report = { conclusion: ' original conclusion ', at: '2026-11-09', development: null, verification: 'done', verdict: 'pass' };
      return json({ session: options.reportFacts ? { ...detail, report } : detail });
    }
    const whole = /^\/sessions\/(\d+)\/transcript$/.exec(path);
    if (whole && options.recall) {
      if (![data.sessionOne, data.sessionTwo].some((s) => s.index === Number(whole[1]))) return failure(404, 'session_not_found', `没有第 ${whole[1]} 条会话`, headers);
      return json({ turns: options.emptyReads ? [] : data.turns });
    }
    const recent = /^\/sessions\/(\d+)\/messages$/.exec(path);
    if (recent) return json({ messages: data.messages.slice(-Number(url.searchParams.get('last'))) });
    if (options.readRoutes) {
      const version = url.searchParams.get('version');
      const number = url.searchParams.get('number');
      const asked = options.submissionRoutes ? number : version;
      const kind = (options.submissionRoutes ? /^\/submissions\/(verification|review)$/ : /^\/records\/(acceptance|review)$/).exec(path)?.[1];
      if (kind) {
        if (asked === '9') return failure(404, 'not_found', options.submissionRoutes ? `${kind} 没有第 9 次，一共 2 次` : '没有第 9 版', headers);
        const shown = asked === null ? {} : { number: Number(asked), latest: asked === '2' };
        const one: AgentSubmission | null = options.emptyReads ? null : { ...options.submission, ...(kind === 'review' ? { kind: 'review', verdict: null, confirmItems: [] } : {}), ...shown };
        if (options.submissionRoutes) return json({ submission: one });
        return json({ record: one && data.legacyRecord(one) });
      }
      if (path.startsWith('/artifacts/') && version === '9') return failure(404, 'not_found', `产物 a b.txt 没有第 9 版，现有的版本：1、2`, headers);
      const artifact = options.submissionRoutes ? data.artifact : data.legacyArtifact;
      if (path === '/artifacts') return json({ artifacts: options.emptyReads ? [] : [artifact] });
      if (path.startsWith('/artifacts/')) {
        // Each version its own copy, so a read of the wrong one shows.
        const name = decodeURIComponent(path.slice('/artifacts/'.length));
        const number = version ? Number(version) : artifact.version;
        return json({ artifact: options.emptyReads ? null : { ...artifact, name, version: number, file: { ...artifact.file, name, path: `/copies/v${number}/${name}` } } });
      }
      if (path === '/comments') return json({ comments: options.emptyReads ? [] : [...data.comments, ...clientComments.filter(c => url.pathname === `/agent/v1/issues/${c.issue}/comments`).map(c => c.comment)] });
      if (path === '/activity') return json({ activity: options.emptyReads ? [] : data.activity });
    }
    if (path === '/tree' && options.treeRoute) {
      const number = Number(/^\/agent\/v1\/issues\/(\d+)\//.exec(url.pathname)?.[1] ?? options.issue.number);
      const type = url.searchParams.get('type') as AgentTreeType | null;
      return json({ tree: data.treeOf(number, url.searchParams.get('full') === '1', type, options.emptyReads) });
    }
    if (path === '/plan') {
      if (!options.plans.length) return failure(404, 'plan_not_found', '这个 Issue 还没有 plan', headers);
      const asked = url.searchParams.get('version');
      const plan = asked === null ? options.plans.at(-1) : options.plans.find((p) => p.version === Number(asked));
      return plan ? json({ plan: clientRead ? { ...plan, downloadPath: null } : plan }) : failure(404, 'plan_version_not_found', `plan 没有第 ${asked} 版`, headers);
    }
    return failure(404, 'not_found', '接口不存在', headers);
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      requests.push({
        method: req.method,
        path: url.pathname,
        search: url.search,
        session: req.headers.get('X-Vibench-Session'),
        authorization: req.headers.get('Authorization'),
      });
      if (url.pathname.startsWith('/api/')) return api(url.pathname, req);
      if (url.pathname.startsWith('/cli/download/')) {
        downloads++;
        const download = options.download;
        if (!download) return failure(404, 'cli_binary_missing', 'CLI 二进制不存在');
        const sha256 = download.sha256 ?? createHash('sha256').update(download.bytes).digest('hex');
        return new Response(download.location ? null : download.bytes, {
          status: download.location ? 302 : 200,
          headers: {
            ...(download.location ? { Location: download.location } : {}),
            'Content-Type': 'application/octet-stream',
            'X-Vibench-Sha256': sha256,
            ...(download.version ? { 'X-Vibench-Cli-Version': download.version } : {}),
          },
        });
      }
      if (options.agentRoutes && url.pathname.startsWith('/agent/v1/')) return agent(url, req);
      return failure(404, 'not_found', '接口不存在');
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    client,
    revoke() { authorized = false; },
    reports, choices, uploads, creations,
    comments,
    get downloads() {
      return downloads;
    },
    set(changes: Partial<FakeOptions>) {
      Object.assign(options, changes);
    },
    stop() {
      for (const release of hanging) release();
      server.stop(true);
    },
  };
}

/** A proxy that only records who connected to it, then hangs up. The command line must never reach it. */
export async function recordingProxy() {
  const connections: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('data', (chunk) => {
      connections.push(chunk.toString().split('\r\n')[0]!);
      socket.destroy();
    });
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    connections,
    stop() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
