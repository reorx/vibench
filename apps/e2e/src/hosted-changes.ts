// Which of `pnpm test:hosted`'s checks a change needs (`pnpm test:hosted --changed`, scripts/test-run.ts).
// Daily work picks nothing: only the hosted parts themselves pick checks, that is the relay, the tunnel,
// login and passkeys, pairing, push, the page sandbox and what the hosted page shows in it (its files
// read through the tunnel, the plan's embedded previews), the hosted shell and service worker, the Web's
// build. The Web's pages and features, the Server's business logic, the Dispatcher and the protocol are
// covered by their own tests; a hosted check that breaks on them (a moved menu entry) is caught when
// `pnpm test:hosted` runs in full before a release (deploy_all.sh) and in `pnpm test:all`.
// A path takes the first rule it matches, so an exception goes before the rule it is an exception to; a
// rule with no checks says the path is known and unrelated; a path no rule knows picks nothing and is listed.
// Behaviour: test/hosted-changes.test.ts.
import { matchesGlob } from 'node:path';

/** The e2e files of `pnpm test:hosted`, as test/<name>.test.ts. */
export const E2E_FILES = [
  'tunnel',
  'hosted',
  'hosted-pairing',
  'hosted-push',
  'hosted-security',
  'hosted-sandbox',
  'hosted-direct',
] as const;
type E2eFile = (typeof E2E_FILES)[number];
/** The e2e files, the Web's build checks (`apps/web test:build`) and the relay's slow test (`apps/relay test:slow`). */
export type Check = E2eFile | 'web-build' | 'relay-slow';
export const CHECKS: readonly Check[] = [...E2E_FILES, 'web-build', 'relay-slow'];

/** The path given for packages/connection/src/version.ts when its diff only moves API_VERSION (onlyApiVersion). */
export const API_VERSION_ONLY = 'packages/connection/src/version.ts#API_VERSION';

export interface Rule {
  /** What the paths are, said in the output. */
  what: string;
  paths: string[];
  checks: readonly Check[];
}

const ALL = CHECKS;
const E2E = E2E_FILES;
/** The hosted Web in Chromium (and WebKit): every file but tunnel.test.ts, whose device is the reference one. */
const BROWSER: readonly Check[] = ['hosted', 'hosted-pairing', 'hosted-push', 'hosted-security', 'hosted-sandbox', 'hosted-direct'];
const NONE: readonly Check[] = [];

const WEB = 'apps/web';
const SERVER = 'apps/server/src';

export const RULES: Rule[] = [
  { what: 'Node、Bun 的版本', paths: ['mise.toml'], checks: ALL },
  // Before the documents: the hosted build carries its notices (hosted-push reads them).
  { what: 'Noise（隧道的加密层）', paths: ['packages/noise/**'], checks: ALL },
  { what: '文档和故事', paths: ['**/*.md', 'kb/**', '**/*.stories.tsx'], checks: NONE },

  // ---- packages/connection, module by module ----
  {
    what: '中转外层协议',
    paths: [
      'packages/connection/src/relay.ts',
      'packages/connection/fixtures/relay.ts',
      'packages/connection/package.json',
    ],
    checks: ALL,
  },
  {
    what: '隧道帧与通行密钥的 user handle',
    paths: ['packages/connection/src/{tunnel,passkey}.ts', 'packages/connection/fixtures/tunnel.ts'],
    checks: [...E2E, 'web-build'],
  },
  // Only the number moved: the version comparison is the same; the full run before the release plays it.
  { what: '只改了 API_VERSION', paths: [API_VERSION_ONLY], checks: NONE },
  { what: '版本与版本比较', paths: ['packages/connection/src/version.ts'], checks: ALL },
  { what: '附件规则', paths: ['packages/connection/src/attachments.ts'], checks: ['hosted-sandbox', 'web-build'] },
  { what: '页面片段', paths: ['packages/connection/src/artifact-page.ts'], checks: ['hosted-sandbox', 'web-build'] },
  {
    what: 'Web Push 信封',
    paths: ['packages/connection/{src,fixtures}/push.ts'],
    checks: ['hosted-push', 'web-build'],
  },
  {
    what: '接口与隧道的指纹和生成的 schema（运行时不读）',
    paths: [
      'packages/connection/src/{contract,tunnel-contract}.ts',
      'packages/connection/{contracts,schema,scripts,test}/**',
    ],
    checks: NONE,
  },
  { what: '连接契约的新模块', paths: ['packages/connection/**'], checks: ALL },

  // ---- the relay ----
  {
    what: '中转',
    paths: ['apps/relay/src/**', 'apps/relay/drizzle/**', 'apps/relay/package.json'],
    checks: [...E2E, 'relay-slow'],
  },
  {
    what: '中转的慢测试',
    paths: ['apps/relay/test/resources.test.ts', 'apps/relay/vitest.config.ts'],
    checks: ['relay-slow'],
  },

  // ---- the hosted checks themselves ----
  ...E2E_FILES.map((name) => ({ what: '这个检查文件本身', paths: [`apps/e2e/test/${name}.test.ts`], checks: [name] })),
  {
    what: '页面沙箱检查打开的页面和它放进主机的 plan',
    paths: ['apps/e2e/src/hosted/{sandbox-pages,plan-seed}.ts'],
    checks: ['hosted-sandbox'],
  },
  {
    what: '换订阅检查放进主机的会话',
    paths: ['apps/e2e/src/hosted/session-seed.ts'],
    checks: ['hosted'],
  },
  {
    what: '托管 e2e 的 harness、钩子和它们用的子进程工具',
    paths: [
      'apps/e2e/src/{run,server,wait,processes,guardian,api,dispatcher,cli,types,version,artifacts}.ts',
      'apps/e2e/src/{hosted,tunnel}/**',
      'apps/e2e/{vitest.config.ts,package.json}',
    ],
    checks: E2E,
  },

  // ---- the Server ----
  { what: 'Server 的直连命令', paths: [`${SERVER}/cli/direct.ts`], checks: ['hosted-direct'] },
  {
    what: 'Server 的隧道、登录与通行密钥、配对和启动',
    paths: [
      `${SERVER}/{relay,auth}/**`,
      `${SERVER}/cli/{relay,set-user,owner,passkey-link}.ts`,
      `${SERVER}/http/{version,web-entry}.ts`,
      `${SERVER}/{config,main}.ts`,
      `${SERVER}/domain/pairing.ts`,
      'apps/server/package.json',
    ],
    checks: E2E,
  },
  { what: 'Server 的 Web Push', paths: [`${SERVER}/domain/push.ts`], checks: ['hosted-push'] },
  {
    what: 'Server 给页面沙箱的文件和响应头',
    paths: [`${SERVER}/domain/file-serving.ts`, `${SERVER}/http/file-headers.ts`],
    checks: ['hosted-sandbox'],
  },

  // ---- the Web ----
  {
    what: 'Web 的直连地址与连接页',
    paths: [`${WEB}/src/app/direct-path.ts`, `${WEB}/src/pages/ConnectionPage.tsx`],
    checks: ['hosted-direct'],
  },
  { what: 'Web 的构建检查', paths: [`${WEB}/vitest.config.ts`, `${WEB}/test/build/**`], checks: ['web-build'] },
  {
    what: 'Web 的构建配置、依赖、页面外壳和静态文件',
    paths: [
      `${WEB}/{vite.config.ts,index.html,package.json,tsconfig.json,tsconfig.sw.json}`,
      'tsconfig.base.json',
      `${WEB}/{build,public,icons}/**`,
    ],
    checks: [...BROWSER, 'web-build'],
  },
  // The local entry is not in the hosted build; the Web's build checks build both.
  { what: 'Web 的本机入口', paths: [`${WEB}/src/main.tsx`], checks: ['web-build'] },
  {
    what: 'Web 的页面沙箱',
    paths: [`${WEB}/sandbox/**`, `${WEB}/src/lib/page-sandbox.ts`],
    checks: ['hosted-sandbox', 'web-build'],
  },
  {
    what: 'Web 在沙箱里显示的文件和 plan 里的内嵌预览',
    paths: [`${WEB}/src/features/files/hosted-files.tsx`, `${WEB}/src/features/artifact-embed/**`],
    checks: ['hosted-sandbox'],
  },
  {
    what: 'Web 的托管外壳和 service worker',
    paths: [`${WEB}/src/hosted/**`, `${WEB}/sw/**`, `${WEB}/src/lib/{hosted-shell,shell-protocol,shell-update}.ts`],
    checks: [...BROWSER, 'web-build'],
  },
  {
    what: 'Web 的推送',
    paths: [
      `${WEB}/src/lib/{push-client,push-support,push-notice,notice-intent,device-push}.ts`,
      `${WEB}/src/features/notifications/{use-device-notices.ts,DeviceCard.tsx,ReceivingDevices.tsx}`,
      `${WEB}/src/pages/NoticePage.tsx`,
    ],
    checks: ['hosted-push'],
  },
  {
    what: 'Web 的隧道、配对、连接与登录',
    paths: [
      `${WEB}/src/lib/{tunnel,pairing,connection}/**`,
      `${WEB}/src/lib/{passkey,auth-redirect,connection-signal,page-presence}.ts`,
      `${WEB}/src/app/{hosted-app.tsx,webauthn.ts,use-logout.ts,ConnectionGate.tsx,ConnectionSignals.tsx,connection-signal-context.ts,VersionBanner.tsx,ShellUpdateBanner.tsx}`,
      `${WEB}/src/pages/LoginPage.tsx`,
      `${WEB}/src/features/account/{PasskeySection,PasskeyVerifySheet,DisconnectSheet}.tsx`,
    ],
    checks: BROWSER,
  },

  {
    what: 'Web 的推送通道（换订阅）和检查用来数连接的流量记录',
    paths: [`${WEB}/src/lib/{stream,traffic-recorder}.ts`, `${WEB}/src/app/TrafficRecorderPanel.tsx`],
    checks: ['hosted'],
  },

  // ---- everything else that is known and unrelated ----
  {
    what: '日常开发：Web 的页面与功能、Server 的业务逻辑、Dispatcher、协议、发给 Agent 的文字、CLI 和别的联调检查',
    paths: [
      'apps/{web,server,dispatcher,cli,e2e}/**',
      'apps/web/.storybook/**',
      'apps/relay/**',
      'packages/{http,protocol,prompts,sessions,coordinator}/**',
      'packages/*/test/**',
    ],
    checks: NONE,
  },
  {
    what: '依赖、根目录配置、部署、实验、本地进程和根目录脚本',
    paths: [
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'deploy/**',
      'deploy_all.sh',
      'experiments/**',
      'process-compose*.yaml',
      'scripts/**',
      '**/.gitignore',
      '**/.env.example',
    ],
    checks: NONE,
  },
];

export interface Selection {
  /** Each check picked, with why: `<what>（<path>、…）` for every rule that picked it, at most three paths named. */
  picked: Map<Check, string[]>;
  /** Paths no rule knows; they pick nothing. */
  unknown: string[];
}

const SHOWN = 3;

/** The first rule that knows this path, if any. */
export function ruleFor(path: string, rules: Rule[] = RULES): Rule | undefined {
  return rules.find((rule) => rule.paths.some((glob) => matchesGlob(path, glob)));
}

/** The checks these changed paths need (repository-relative, `/`-separated); in CHECKS order. */
export function select(paths: string[], rules: Rule[] = RULES): Selection {
  // check → what → the paths
  const reasons = new Map<Check, Map<string, string[]>>();
  const unknown: string[] = [];
  for (const path of [...new Set(paths)]) {
    const rule = ruleFor(path, rules);
    if (!rule) {
      unknown.push(path);
      continue;
    }
    for (const check of rule.checks) {
      const byWhat = reasons.get(check) ?? new Map<string, string[]>();
      byWhat.set(rule.what, [...(byWhat.get(rule.what) ?? []), path]);
      reasons.set(check, byWhat);
    }
  }
  const say = ([what, list]: [string, string[]]) =>
    `${what}（${list.slice(0, SHOWN).join('、')}${list.length > SHOWN ? ` 等 ${list.length} 个` : ''}）`;
  return {
    picked: new Map(CHECKS.filter((check) => reasons.has(check)).map((check) => [check, [...reasons.get(check)!].map(say)])),
    unknown,
  };
}

/** Whether a `git diff` of packages/connection/src/version.ts changes nothing but the API_VERSION line. */
export function onlyApiVersion(diff: string): boolean {
  const changed = diff
    .split('\n')
    .filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line))
    .map((line) => line.slice(1).trim());
  return changed.length > 0 && changed.every((line) => /^export const API_VERSION = \d+;$/.test(line));
}
