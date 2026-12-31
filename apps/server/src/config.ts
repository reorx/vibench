import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { CoordinatorsHost } from '@vibench/coordinator';
import { CONNECTION_TIMEOUT_MS, HELLO_TIMEOUT_MS } from '@vibench/protocol';
import { webBindProblem } from '@vibench/connection/web-bind';
import { z } from 'zod';
import { relayStateDir } from './relay/state.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
/** Idle connections are cut by tunnels, and the web reconnects after 45 s without any message. */
const STREAM_PING_MS = 15_000;

const integer = (fallback: number) => z.coerce.number().int().positive().default(fallback);
/** Like integer, but 0 is allowed: it turns the thing off. */
const durationOrOff = (fallback: number) => z.coerce.number().int().nonnegative().default(fallback);

/** semver 2.0.0: 0.16.0, 0.16.0-local.202611131200, 1.0.0-nightly.20261113.1. It goes into response headers as it is. */
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const webOrigin = z
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    );
  }, 'web origin must be HTTPS (or HTTP localhost), without credentials, path, query or fragment')
  .transform((value) => new URL(value).origin);

const proxyUrl = z.url({ protocol: /^https?$/ });

// Limit which host options the environment can set. The Coordinator package checks their ranges and relationships.
const coordinatorLimits = z
  .strictObject({
    contextLimit: z.number(),
    advisorCacheContextLimit: z.number(),
    briefRecentEntries: z.number(),
    briefBudgetChars: z.number(),
    routerTurnTimeoutMs: z.number(),
    uncertainGraceMs: z.number(),
    workerFailureCap: z.number(),
    stallSilentMs: z.number(),
    stallTurnMs: z.number(),
    waitCheckMs: z.number(),
    waitRepeatMs: z.number(),
    taskCheckMs: z.number(),
    flagCheckMs: z.number(),
    fileCheckMs: z.number(),
    quotaAlertEveryMs: z.number(),
    muteTaskMaxMs: z.number(),
    muteFlagMaxMs: z.number(),
    worktreeRecycleMs: z.number(),
    worktreeLookMs: z.number(),
    idleRemindMs: z.number(),
    btwArchiveMs: z.number(),
    interruptHoldMs: z.number(),
    interruptGraceMs: z.number(),
    conversationIdleMs: z.number(),
    questionRemindMs: z.number(),
    deputyJudgeMs: z.number(),
    noticeGraceMs: z.number(),
    noticePresenceMs: z.number(),
    noticeConfirmMs: z.number(),
    quietMs: z.number(),
    backoffCapMs: z.number(),
    clockEveryMs: z.number(),
  } satisfies Partial<Record<keyof CoordinatorsHost, z.ZodNumber>>)
  .partial();

const envSchema = z
  .object({
    VIBENCH_BUILD_ID: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,128}$/)
      .default('dev'),
    /** The installed version (release.json), given by the launcher; unset in dev, e2e and the live worktree. */
    VIBENCH_CHANNEL: z.string().optional(),
    VIBENCH_UPDATE_CHECK: z.enum(['true', 'false']).optional(),
    VIBENCH_UPDATE_MANIFEST_URL: z.string().url().optional(),
    VIBENCH_VERSION: z.string().regex(SEMVER, 'VIBENCH_VERSION must be a semver version').optional(),
    /** off: no copy of the database before migrating; only the launcher sets it, during an upgrade that has its own snapshot. */
    VIBENCH_MIGRATION_BACKUP: z.enum(['on', 'off']).default('on'),
    /** Only the launcher sets these two, during an upgrade: its marker, and the one Dispatcher let in meanwhile (held.ts). */
    VIBENCH_HELD_BY: z.string().refine(isAbsolute, 'VIBENCH_HELD_BY must be an absolute path').optional(),
    VIBENCH_LOCAL_DISPATCHER_ID: z.string().min(1).optional(),
    /** Only the launcher sets it: the installation this Server is part of and can have updated from the web. */
    VIBENCH_INSTALL_ROOT: z.string().refine(isAbsolute, 'VIBENCH_INSTALL_ROOT must be an absolute path').optional(),
    /** Of a host in a temporary HOME, passed on to its updater. */
    VIBENCH_LAUNCHCTL: z.string().refine(isAbsolute).optional(),
    /** Shared with dev's, stack's and the e2e checks' dispatchers; the installed host has none, only device tokens. */
    VIBENCH_DISPATCHER_SECRET: z.string().min(1).optional(),
    /** The key the agents' credentials are derived from; VIBENCH_DISPATCHER_SECRET stands in when it is unset. */
    VIBENCH_AGENT_KEY: z.string().min(1).optional(),
    VIBENCH_WEB_ORIGIN: webOrigin.optional(),
    VIBENCH_PORTLESS_NAME: z
      .string()
      .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/)
      .optional(),
    /** Shown to a device that pairs, so people recognise the Mac. Kept as written. */
    VIBENCH_HOST_NAME: z
      .string()
      .refine((value) => value.trim().length > 0 && [...value].length <= 60, 'host name must have 1 to 60 characters')
      .optional(),
    VIBENCH_PUSH_PROXY: proxyUrl.optional(),
    VIBENCH_ANTHROPIC_PROXY: proxyUrl.optional(),
    VIBENCH_PUSH_SUBJECT: z
      .url()
      .refine(
        (value) => ['mailto:', 'https:'].includes(new URL(value).protocol),
        'push subject must be mailto or HTTPS',
      )
      .optional(),
    VIBENCH_PUBLIC_URL: z
      .url()
      .refine(
        (v) =>
          ['http:', 'https:'].includes(new URL(v).protocol) &&
          !new URL(v).username &&
          !new URL(v).password &&
          !new URL(v).search &&
          !new URL(v).hash,
        'public URL must be HTTP(S) without credentials, query or fragment',
      )
      .optional(),
    /** The installed package's server/ (current/server): its drizzle/ has the migrations, ../bin the two binaries. */
    VIBENCH_RESOURCE_DIR: z
      .string()
      .min(1)
      .refine(isAbsolute, 'VIBENCH_RESOURCE_DIR must be an absolute path')
      .optional(),
    VIBENCH_DISPATCHER_BINARY: z.string().min(1).optional(),
    VIBENCH_CLI_BINARY: z.string().min(1).optional(),
    /** `<platform>/vibench-dispatcher` and `<platform>/vibench` of the other platforms: a local build's, a checkout's. */
    VIBENCH_DEVICE_BINARIES_DIR: z
      .string()
      .refine(isAbsolute, 'VIBENCH_DEVICE_BINARIES_DIR must be an absolute path')
      .optional(),
    /** Where the releases are; another address is for tests and release rehearsals. */
    VIBENCH_DEVICE_DOWNLOAD_BASE: z
      .url()
      .refine((value) => {
        if (!URL.canParse(value)) return false;
        const { protocol, hostname } = new URL(value);
        return protocol === 'https:' || (protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(hostname));
      }, 'VIBENCH_DEVICE_DOWNLOAD_BASE must be HTTPS (or this machine)')
      .default('https://github.com/reorx/vibench/releases/download'),
    /** The address the entrance for other Macs listens on (http/device-entry.ts); unset: no such entrance. */
    VIBENCH_DEVICE_BIND: z
      .string()
      .refine((value) => isIP(value) !== 0, 'VIBENCH_DEVICE_BIND must be an IP address')
      .optional(),
    VIBENCH_DEVICE_TLS_CERT: z
      .string()
      .refine(isAbsolute, 'VIBENCH_DEVICE_TLS_CERT must be an absolute path')
      .optional(),
    VIBENCH_DEVICE_TLS_KEY: z.string().refine(isAbsolute, 'VIBENCH_DEVICE_TLS_KEY must be an absolute path').optional(),
    VIBENCH_DEVICE_PORT: z.coerce.number().int().min(0).max(65535).default(4631),
    VIBENCH_CLAUDE_API_LOOPBACK: z.enum(['true', 'false']).optional(),
    VIBENCH_CLAUDE_API_PROTECTED_DEVICE_ENTRY: z.enum(['true', 'false']).optional(),
    VIBENCH_HOST: z.string().min(1).default('127.0.0.1'),
    VIBENCH_PORT: z.coerce.number().int().min(0).max(65535).default(8787),
    VIBENCH_KEEP_VERSIONS: z.coerce.number().int().positive().optional(),
    VIBENCH_KEEP_SNAPSHOTS: z.coerce.number().int().positive().optional(),
    VIBENCH_DB_PATH: z.string().min(1).default('./data/vibench.sqlite'),
    VIBENCH_PERF_DIR: z.string().min(1).optional(),
    VIBENCH_PERF_SAMPLER: z.enum(['on', 'off']).optional(),
    VIBENCH_RELAY_STATE_DIR: z.string().min(1).optional(),
    VIBENCH_COOKIE_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),
    VIBENCH_LOGIN_TTL_DAYS: integer(180),
    VIBENCH_PASSKEY_LOGIN_TTL_DAYS: integer(30),
    VIBENCH_LOGIN_MAX_FAILURES: integer(5),
    VIBENCH_LOGIN_LOCK_MINUTES: integer(10),
    VIBENCH_COMMAND_TIMEOUT_MS: integer(30_000),
    VIBENCH_BACKGROUND_TIMEOUT_MINUTES: integer(20),
    VIBENCH_IDLE_TIMEOUT_MINUTES: durationOrOff(60),
    VIBENCH_ARTIFACT_RETENTION_DAYS: durationOrOff(60),
    VIBENCH_STEP_DETAIL_RETENTION_DAYS: durationOrOff(7),
    VIBENCH_COORDINATOR_LIMITS: z
      .string()
      .transform((value, ctx): unknown => {
        try {
          return JSON.parse(value);
        } catch {
          ctx.addIssue({ code: 'custom', message: 'expected a JSON object' });
          return z.NEVER;
        }
      })
      .pipe(coordinatorLimits)
      .optional(),
    VIBENCH_AUTO_RESUME: z.enum(['true', 'false']).default('true'),
    VIBENCH_WORK_REPORT_TEMPLATE: z.string().refine(isAbsolute).optional(),
    VIBENCH_WEB_DIST: z.string().min(1).refine(isAbsolute, 'web dist must be an absolute path').optional(),
    VIBENCH_DIRECT_PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().max(65535)).optional(),
    VIBENCH_WEB_BIND: z
      .string()
      .refine((ip) => !webBindProblem(ip), 'expected a private or tailnet IPv4 address')
      .optional(),
    VIBENCH_WEB_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.VIBENCH_AGENT_KEY === undefined && env.VIBENCH_DISPATCHER_SECRET === undefined)
      ctx.addIssue({
        code: 'custom',
        message: 'VIBENCH_AGENT_KEY (or, in dev, VIBENCH_DISPATCHER_SECRET) is required',
      });
    if ((env.VIBENCH_WEB_DIST === undefined) !== (env.VIBENCH_WEB_PORT === undefined))
      ctx.addIssue({ code: 'custom', message: 'VIBENCH_WEB_DIST and VIBENCH_WEB_PORT must be set together' });
    else if (env.VIBENCH_WEB_DIST && !existsSync(join(env.VIBENCH_WEB_DIST, 'index.html')))
      ctx.addIssue({ code: 'custom', message: `VIBENCH_WEB_DIST has no index.html: ${env.VIBENCH_WEB_DIST}` });
  });

export interface Config {
  buildId: string;
  /**
   * The installed version (VIBENCH_VERSION): what the dispatcher and the command line it hands out report. Unset in a
   * checkout, where each of them reports the version in its own package.json.
   */
  update?: { channel: string; check: boolean; url: string };
  version?: string;
  /** Whether the database is copied next to itself before pending migrations run (OpenOptions.backup). */
  migrationBackup: boolean;
  /** While this file is there the Server keeps its doors shut (held.ts). */
  heldBy?: string;
  /** The installation, and all that the updater the Server starts gets of its environment; unset in a checkout. */
  install?: { root: string; env: Record<string, string> };
  /** This host's own Dispatcher, the only one a held Server takes. */
  localDispatcherId?: string;
  /**
   * The installed package's server/ (VIBENCH_RESOURCE_DIR): the migrations are in its drizzle/, and the binaries
   * handed out default to the package's bin/. Unset in a checkout.
   */
  resourceDir?: string;
  webOrigin?: string;
  /** Installed local Web alias, separate from the hosted Web origin. */
  portlessName?: string;
  /** What a device that pairs is told this Mac is called; only for people, never an identity. */
  hostName: string;
  pushProxy?: string;
  anthropicProxy?: string;
  pushSubject?: string;
  publicUrl?: string;
  /** The dispatcher that GET /dispatcher/download hands out. Default: <resourceDir>/../bin/vibench-dispatcher, else apps/dispatcher/dist. */
  dispatcherBinary?: string;
  /** The package.json whose version is the dispatcher's, when `version` is unset. Default: apps/dispatcher/package.json; tests point it elsewhere. */
  dispatcherPackage?: string;
  /** The agents' command line that GET /cli/download hands out. Default: <resourceDir>/../bin/vibench, else apps/cli/dist/vibench. */
  cliBinary?: string;
  /** The programs of other platforms this host has itself: `<platform>/vibench-dispatcher`, `<platform>/vibench` (http/device-programs.ts). */
  deviceBinariesDir?: string;
  /** devices.json of the installed package: the programs released with it and their checksums. Unset in a checkout. */
  devicesManifest?: string;
  /** Where a stable release's programs are: `<base>/v<version>/<file>`, without a slash at the end. */
  deviceDownloadBase: string;
  /** The package.json whose version is the command line's. Default: apps/cli/package.json; tests point it elsewhere. */
  cliPackage?: string;
  host: string;
  port: number;
  /**
   * The entrance for the other Macs (http/device-entry.ts): a second listener on this address with only the routes a
   * sub-device needs. Unset: none; the main port and the browser entrance stay on 127.0.0.1 either way.
   */
  deviceBind?: string;
  devicePort: number;
  deviceTlsCert?: string;
  deviceTlsKey?: string;
  /** Allow Claude API for the Dispatcher connected through the private owner socket. */
  claudeApiLoopback?: boolean;
  /** Allow paired devices only when TLS terminates at the dedicated device listener. */
  claudeApiProtectedDeviceEntry?: boolean;
  /** A file path, or `:memory:`. */
  dbPath: string;
  perfDir?: string;
  perfSampler?: boolean;
  keepVersions?: number;
  keepSnapshots?: number;
  /** Isolated host registration; in-memory test runtimes leave it unset unless explicitly requested. */
  relayStateDir?: string;
  /**
   * Shared with the dispatchers of dev, `pnpm stack` and the e2e checks, which connect with it instead of a device
   * token. Unset on the installed host: there every dispatcher has paired. Has nothing to do with the user's login.
   */
  dispatcherSecret?: string;
  /** What the credentials of the agents' command line are derived from (agent-access.ts). */
  agentKey: string;
  cookieSecure: 'auto' | boolean;
  /** A password login, on this Mac's own entrance. */
  loginTtlMs: number;
  /** A passkey login, through the relay; reachable from anywhere, so shorter (security review B-O1). */
  passkeyLoginTtlMs: number;
  loginMaxFailures: number;
  loginLockMs: number;
  commandTimeoutMs: number;
  /**
   * How long the background tasks a main session still has after its turn ended are waited for, before
   * the server stops them and tells the agent (kb/docs/server-api.md「回合结束后的后台任务」).
   */
  backgroundTimeoutMs: number;
  /**
   * How long a session waits for the user with its process there, before the server releases the
   * process and leaves the session paused (kb/docs/server-api.md「空闲释放」). 0: never.
   */
  idleTimeoutMs: number;
  artifactRetentionDays: number;
  /**
   * How many days after its session ended a step keeps its full input and output, here and on the devices (told in the
   * welcome); kb/docs/server-api.md「旧步骤的输入输出」. 0: always.
   */
  stepDetailRetentionDays: number;
  coordinatorLimits?: z.output<typeof coordinatorLimits>;
  helloTimeoutMs: number;
  connectionTimeoutMs: number;
  /** How often the push channel sends a ping. */
  streamPingMs: number;
  /** Sessions interrupted with their dispatcher are resumed once it is back. */
  autoResume: boolean;
  /** Both or neither: the Web's compiled files and the loopback port of the browser entrance that serves them (live). */
  webDist?: string;
  workReportTemplate?: string;
  webPort?: number;
  webBind?: string;
  directPort?: number;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.parse(withoutEmptyValues(env));
  const packaged = (name: string) =>
    parsed.VIBENCH_RESOURCE_DIR && join(parsed.VIBENCH_RESOURCE_DIR, '..', 'bin', name);
  return {
    buildId: parsed.VIBENCH_BUILD_ID,
    update: {
      channel: parsed.VIBENCH_CHANNEL ?? 'local',
      check: parsed.VIBENCH_UPDATE_CHECK !== 'false',
      url: parsed.VIBENCH_UPDATE_MANIFEST_URL ?? 'https://app.vibench.dev/release.json',
    },
    version: parsed.VIBENCH_VERSION,
    migrationBackup: parsed.VIBENCH_MIGRATION_BACKUP === 'on',
    heldBy: parsed.VIBENCH_HELD_BY,
    localDispatcherId: parsed.VIBENCH_LOCAL_DISPATCHER_ID,
    install: installation(parsed.VIBENCH_INSTALL_ROOT, parsed.VIBENCH_LAUNCHCTL, env),
    resourceDir: parsed.VIBENCH_RESOURCE_DIR,
    webOrigin: parsed.VIBENCH_WEB_ORIGIN,
    portlessName: parsed.VIBENCH_PORTLESS_NAME,
    hostName: parsed.VIBENCH_HOST_NAME ?? hostname().replace(/\.local$/, ''),
    pushProxy: parsed.VIBENCH_PUSH_PROXY,
    anthropicProxy: parsed.VIBENCH_ANTHROPIC_PROXY ?? parsed.VIBENCH_PUSH_PROXY,
    pushSubject: parsed.VIBENCH_PUSH_SUBJECT,
    publicUrl: parsed.VIBENCH_PUBLIC_URL,
    dispatcherBinary: parsed.VIBENCH_DISPATCHER_BINARY ?? packaged('vibench-dispatcher'),
    cliBinary: parsed.VIBENCH_CLI_BINARY ?? packaged('vibench'),
    deviceBinariesDir: parsed.VIBENCH_DEVICE_BINARIES_DIR,
    devicesManifest: parsed.VIBENCH_RESOURCE_DIR && join(parsed.VIBENCH_RESOURCE_DIR, '..', 'devices.json'),
    deviceDownloadBase: parsed.VIBENCH_DEVICE_DOWNLOAD_BASE.replace(/\/+$/, ''),
    host: parsed.VIBENCH_HOST,
    port: parsed.VIBENCH_PORT,
    deviceBind: parsed.VIBENCH_DEVICE_BIND,
    devicePort: parsed.VIBENCH_DEVICE_PORT,
    deviceTlsCert: parsed.VIBENCH_DEVICE_TLS_CERT,
    deviceTlsKey: parsed.VIBENCH_DEVICE_TLS_KEY,
    claudeApiLoopback: parsed.VIBENCH_CLAUDE_API_LOOPBACK === 'true',
    claudeApiProtectedDeviceEntry: parsed.VIBENCH_CLAUDE_API_PROTECTED_DEVICE_ENTRY === 'true',
    dbPath: parsed.VIBENCH_DB_PATH,
    perfDir: parsed.VIBENCH_PERF_DIR,
    perfSampler: parsed.VIBENCH_PERF_SAMPLER !== 'off',
    keepVersions: parsed.VIBENCH_KEEP_VERSIONS,
    keepSnapshots: parsed.VIBENCH_KEEP_SNAPSHOTS,
    relayStateDir:
      parsed.VIBENCH_DB_PATH === ':memory:' && !parsed.VIBENCH_RELAY_STATE_DIR ? undefined : relayStateDir(parsed),
    dispatcherSecret: parsed.VIBENCH_DISPATCHER_SECRET,
    agentKey: (parsed.VIBENCH_AGENT_KEY ?? parsed.VIBENCH_DISPATCHER_SECRET)!,
    cookieSecure: parsed.VIBENCH_COOKIE_SECURE === 'auto' ? 'auto' : parsed.VIBENCH_COOKIE_SECURE === 'true',
    loginTtlMs: parsed.VIBENCH_LOGIN_TTL_DAYS * DAY_MS,
    passkeyLoginTtlMs: parsed.VIBENCH_PASSKEY_LOGIN_TTL_DAYS * DAY_MS,
    loginMaxFailures: parsed.VIBENCH_LOGIN_MAX_FAILURES,
    loginLockMs: parsed.VIBENCH_LOGIN_LOCK_MINUTES * MINUTE_MS,
    commandTimeoutMs: parsed.VIBENCH_COMMAND_TIMEOUT_MS,
    backgroundTimeoutMs: parsed.VIBENCH_BACKGROUND_TIMEOUT_MINUTES * MINUTE_MS,
    idleTimeoutMs: parsed.VIBENCH_IDLE_TIMEOUT_MINUTES * MINUTE_MS,
    artifactRetentionDays: parsed.VIBENCH_ARTIFACT_RETENTION_DAYS,
    stepDetailRetentionDays: parsed.VIBENCH_STEP_DETAIL_RETENTION_DAYS,
    coordinatorLimits: parsed.VIBENCH_COORDINATOR_LIMITS,
    helloTimeoutMs: HELLO_TIMEOUT_MS,
    connectionTimeoutMs: CONNECTION_TIMEOUT_MS,
    streamPingMs: STREAM_PING_MS,
    autoResume: parsed.VIBENCH_AUTO_RESUME === 'true',
    webDist: parsed.VIBENCH_WEB_DIST,
    workReportTemplate: parsed.VIBENCH_WORK_REPORT_TEMPLATE,
    directPort: parsed.VIBENCH_DIRECT_PORT,
    webPort: parsed.VIBENCH_WEB_PORT,
    webBind: parsed.VIBENCH_WEB_DIST ? parsed.VIBENCH_WEB_BIND : undefined,
  };
}

/** `KEY=` in an env file means "not set", so that the default applies. */
/** None of the Server's keys and VIBENCH_* go to the updater, which starts programs of its own. */
function installation(
  root: string | undefined,
  launchctl: string | undefined,
  { HOME = '', PATH = '/usr/bin:/bin:/usr/sbin:/sbin' }: Record<string, string | undefined>,
): Config['install'] {
  if (!root) return undefined;
  return { root, env: { HOME, PATH, VIBENCH_HOME: root, ...(launchctl && { VIBENCH_LAUNCHCTL: launchctl }) } };
}

function withoutEmptyValues(env: Record<string, string | undefined>): Record<string, string> {
  const entries = Object.entries(env).filter((entry): entry is [string, string] => Boolean(entry[1]));
  return Object.fromEntries(entries);
}
