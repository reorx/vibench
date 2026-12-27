// Talking to the server's /agent/v1 (kb/docs/server-api.md) as the session the server started:
// the address and credential come from the three variables it put in the agent's environment.

import { CLI } from './display-command.ts';
import { API_VERSION, API_VERSION_HEADER, TUNNEL_VERSION, TUNNEL_VERSION_HEADER } from '@vibench/connection/version';

const versions = { [API_VERSION_HEADER]: String(API_VERSION), [TUNNEL_VERSION_HEADER]: String(TUNNEL_VERSION) };

/** No answer within this long counts as the server being unreachable. */
export const REQUEST_TIMEOUT_MS = 15_000;
/** The same for an upload of up to 50 MB, which may cross a slow network from another device. */
export const UPLOAD_TIMEOUT_MS = 120_000;
/**
 * For the version the server hands out, asked only because the arguments did not parse: past
 * this the usage error is reported as it is, rather than keeping the agent waiting.
 */
export const VERSION_CHECK_TIMEOUT_MS = 3_000;

export const SESSION_VARIABLES = ['VIBENCH_URL', 'VIBENCH_SESSION', 'VIBENCH_SESSION_AUTH'] as const;

/** A failure the command reports on stderr as is, exiting with `exitCode`. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}

export interface SessionAccess {
  url: string;
  session: string;
  auth: string;
}

export interface ClientAccess {
  url: string;
  auth?: string;
  project?: string;
}

export type Access = SessionAccess | ClientAccess;

export function sessionAccess(env: Record<string, string | undefined>): SessionAccess {
  const missing = SESSION_VARIABLES.filter((name) => !env[name]);
  if (missing.length)
    throw new CliError(
      `这个命令只能在 Vibench 启动的会话里使用：没有读到环境变量 ${missing.join('、')}。\n` +
        '用户在终端里接手的会话没有这些变量。如果这是 Vibench 启动的 Codex 会话，可能是 Codex 配置里的 ' +
        'shell_environment_policy 把它们滤掉了（inherit = "core"、include_only，或 ignore_default_excludes = false），' +
        '要让 VIBENCH_ 开头的变量传给命令。',
    );
  return { url: env.VIBENCH_URL!, session: env.VIBENCH_SESSION!, auth: env.VIBENCH_SESSION_AUTH! };
}

/**
 * Makes every request of this process go straight to the server. claude runs commands with
 * HTTP(S)_PROXY set and NO_PROXY empty (kb/docs/claude-safety.md), and Bun's fetch follows them.
 * Measured on Bun 1.4.2: passing `proxy: undefined` or `proxy: ''`, or deleting the proxy variables
 * at run time, still goes through the proxy; NO_PROXY is read on every request, so `*` turns it off.
 */
export function bypassProxy(env: Record<string, string | undefined> = process.env): void {
  env.NO_PROXY = '*';
  env.no_proxy = '*';
}

/** What this process was started with, before bypassProxy. Empty rather than absent: Bun reads both on every request. */
const STARTED_WITH = { NO_PROXY: process.env.NO_PROXY ?? '', no_proxy: process.env.no_proxy ?? process.env.NO_PROXY ?? '' };

/** For a request to the internet, not to the server: it goes the way the environment says, by its proxy if it has one. */
export async function throughProxy<T>(run: () => Promise<T>): Promise<T> {
  Object.assign(process.env, STARTED_WITH);
  try {
    return await run();
  } finally {
    bypassProxy();
  }
}

/** The server's address and a path under it; an address that ends with a slash or a path is kept. */
export function endpoint(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path;
}

export type Method = 'GET' | 'POST';

export interface Reply {
  method: Method;
  url: string;
  status: number;
  /** Parsed when the server answered JSON, the raw text otherwise. */
  body: unknown;
  /** The command line version the server hands out (X-Vibench-Cli-Version); null when it says none. */
  cliVersion: string | null;
}

interface Raw {
  status: number;
  json: boolean;
  text: string;
  cliVersion: string | null;
}

async function request(
  url: string,
  apiRoute: boolean,
  access: Access,
  method: Method,
  body: Send['body'],
  timeoutMs: number,
): Promise<Raw> {
  // A FormData body goes as multipart/form-data with its Content-Length (checked on Bun 1.4.2),
  // which the server checks before reading it.
  const response = await fetch(url, {
    method,
    body,
    headers: {
      ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(access.auth ? { Authorization: `Bearer ${access.auth}` } : {}),
      ...(apiRoute ? versions : {}),
      ...('session' in access
        ? { 'X-Vibench-Session': access.session }
        : !apiRoute && access.project
          ? { 'X-Vibench-Project': access.project }
          : {}),
      Accept: 'application/json',
    },
    redirect: !apiRoute && 'session' in access ? 'follow' : 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  return {
    status: response.status,
    json: response.headers.get('Content-Type')?.includes('application/json') ?? false,
    text: await response.text(),
    cliVersion: response.headers.get('X-Vibench-Cli-Version'),
  };
}

export class RequestTimeout extends CliError {}

function unreachable(url: string, error: unknown, timeoutMs: number): CliError {
  const { name, code, message } = error as { name?: string; code?: string; message?: string };
  if (name === 'TimeoutError') return new RequestTimeout(`Vibench Server ${timeoutMs / 1000} 秒内没有回应（${url}）`);
  return new CliError(
    `连不上 Vibench Server（${url}）：${[code, message ?? String(error)].filter(Boolean).join('：')}`,
  );
}

export interface Send {
  method: Method;
  /** Under the server's address. */
  path: string;
  /** FormData goes as multipart, a string as JSON, a byte array as an attachment. */
  body?: FormData | string | Uint8Array<ArrayBufferLike>;
  timeoutMs?: number;
}

/** Asks the server. Rejects with a CliError when no answer comes back. */
export async function send(
  access: Access,
  { method, path, body, timeoutMs = REQUEST_TIMEOUT_MS }: Send,
): Promise<Reply> {
  const url = endpoint(access.url, path);
  const raw = await request(url, path.startsWith('/api/'), access, method, body, timeoutMs).catch((error: unknown) => {
    throw unreachable(url, error, timeoutMs);
  });
  return {
    method,
    url,
    status: raw.status,
    body: raw.json && raw.text ? JSON.parse(raw.text) : raw.text,
    cliVersion: raw.cliVersion,
  };
}

interface ServerError {
  code: string;
  message: string;
  detail?: string;
}

function serverError(body: unknown): ServerError | null {
  const error = (body as { error?: Partial<ServerError> } | null)?.error;
  return typeof error?.code === 'string' && typeof error.message === 'string' ? (error as ServerError) : null;
}

/** The server has no such route: its app's own 404, or no JSON at all. */
export function missingRoute(reply: Reply): boolean {
  const error = serverError(reply.body);
  return reply.status === 404 && (!error || (error.code === 'not_found' && error.message === '接口不存在'));
}

/** What an answer other than 2xx means to the agent. */
export function refusal(reply: Reply, client = false): CliError {
  const error = serverError(reply.body);
  if (client && reply.status === 401) return new CliError(`未登录或登录已撤销，请运行 ${CLI} login 重新登录`);
  if (client && error?.code === 'client_not_allowed' && !error.message.includes('账号页'))
    return new CliError(`${error.message}（${error.code}），请到账号页修改客户端权限`);
  if (reply.status === 429 && error?.code === 'too_many_authorizations')
    return new CliError(`待批准的登录申请最多 5 条，每条自申请起 20 分钟后失效（${error.code}）`);
  if (reply.status === 429 && error?.code === 'upload_limit') {
    const filename = new URL(reply.url).searchParams.get('name');
    return new CliError(
      `上传 ${filename} 失败：${error.message}（${error.code}）。尚未创建 Issue，请等暂存附件过期后重试。`,
    );
  }
  if (['version_mismatch', 'version_required', 'invalid_version'].includes(error?.code ?? ''))
    return new CliError('命令行和 Server 版本不一致，请用与主机 ~/.vibench/bin/vibench 相同版本的命令行');
  if (missingRoute(reply))
    return new CliError(
      `Server 版本较旧，没有这个命令要用的接口（${reply.method} ${new URL(reply.url).pathname}）。升级 Vibench Server 之后再用。`,
    );
  if (error?.code === 'coordinator_worker_use_issue_tools')
    return new CliError('这是 Coordinator 的会话，读写 Issue 用 Issue 工具');
  if (error?.code === 'report_empty') return new CliError('还没有可以回放的工作');
  if (error?.code === 'invalid_agent_credential')
    return new CliError(
      `Server 不接受这条会话的凭据（invalid_agent_credential：${error.message}）。VIBENCH_SESSION 和 VIBENCH_SESSION_AUTH 要是 Vibench 给同一条会话的。`,
    );
  if (!error) return new CliError(`Server 返回 HTTP ${reply.status}（${reply.url}）`);
  return new CliError(`${error.message}（${error.code}）${error.detail === undefined ? '' : '\n' + error.detail}`);
}

/** The data under `key` in a 2xx answer, e.g. `{ issue }`; without it the answer is not /agent/v1's. */
export function field(reply: Reply, key: string): unknown {
  const value = (reply.body as Record<string, unknown> | null)?.[key];
  if (value === undefined || typeof reply.body !== 'object')
    throw new CliError(
      `Server 的回答里没有 ${key}（${reply.url}）。VIBENCH_URL 指向的可能不是 Vibench Server 的接口。`,
    );
  return value;
}

/** JSON response for CLI operations. A device entry deliberately gives session /api calls an empty 404. */
export async function api<T>(access: Access, request: Send): Promise<T> {
  const reply = await send(access, request);
  if (
    'session' in access &&
    request.path.startsWith('/api/') &&
    !request.path.startsWith('/api/coordinators/') &&
    reply.status === 404 &&
    reply.body === ''
  )
    throw new CliError('子设备上的会话不能建 Issue，请在主机上的做事会话或 Web 中创建');
  if (reply.status < 200 || reply.status > 299) throw refusal(reply, !('session' in access));
  return reply.body as T;
}
