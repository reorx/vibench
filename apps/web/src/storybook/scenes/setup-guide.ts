import type {
  DevicePermissionId,
  DevicePermissionReport,
  DevicePermissionStatus,
  SetupGuide,
  SetupStepId,
  SetupStepStatus,
} from '@vibench/http';
import type { AgentEntry, AgentId, DeviceCoordinatorPreferenceResponse } from '@/lib/api/types.ts';
import { BUILT_IN_ROLES } from '@/lib/setup-defaults.ts';
import { routerCall, routerReply, userSays, worker, workerReply, working, idle } from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { routerAt } from '../coordinator/work-demo.ts';
import type { World } from '../fake-server.ts';
import { guideOf } from '../fake-server/setup-guide.ts';
import { FIRST_ASK } from '@/lib/setup-guide.ts';
import { agentDirectory, ago, device, project, world } from '../fixtures.ts';
import { parts as deviceParts } from './devices.ts';

// What the stories of 设置向导 put on the pretend server: one Mac, Atlas, and a setup as far as the story says
// (kb/plans/2026-12-17-onboarding/design/setup-guide.html).

export const FIRST_RUN_ID = 'crd_first';
const FILE = '/Users/me/.agents/coordinator.yaml';
const RECIPES = project({
  id: 'p-recipes',
  name: 'recipe-box',
  deviceId: 'dev_local',
  path: '/Users/me/code/recipe-box',
});

type Statuses = Partial<Record<SetupStepId, SetupStepStatus>>;

/** Everything before this step is done, the phone skipped. */
export function before(step: SetupStepId): Statuses {
  const ids: SetupStepId[] = ['permissions', 'agents', 'defaults', 'phone', 'project', 'first_run', 'app'];
  return Object.fromEntries(
    ids.slice(0, ids.indexOf(step)).map((id) => [id, id === 'phone' ? ('skipped' as const) : ('done' as const)]),
  );
}

const PERMISSION_IDS_ALL: readonly DevicePermissionId[] = [
  'full_disk_access',
  'accessibility',
  'screen_recording',
  'automation_system_events',
  'automation_finder',
  'local_network',
  'developer_tools',
];

export const VIBENCH_HOLDER = {
  name: 'Vibench',
  path: '/Users/me/.vibench/Vibench.app',
  bundleId: 'dev.vibench.host',
};

export function permissionReport(
  overrides: Partial<Record<DevicePermissionId, DevicePermissionStatus>> = {},
  rest: Partial<Omit<DevicePermissionReport, 'items'>> = {},
): DevicePermissionReport {
  return {
    holder: VIBENCH_HOLDER,
    screenLocked: false,
    checkedAt: ago(10),
    stale: false,
    items: PERMISSION_IDS_ALL.map((id) => ({
      id,
      status: overrides[id] ?? (id === 'developer_tools' ? 'unknown' : 'not_determined'),
    })),
    ...rest,
  };
}

export function guideWorld(
  statuses: Statuses,
  {
    guide,
    online = true,
    permissions = permissionReport(),
    ...parts
  }: Partial<World> & {
    guide?: Partial<SetupGuide>;
    online?: boolean;
    permissions?: DevicePermissionReport | null;
  } = {},
): World {
  return world({
    devices: [device({ id: 'dev_local', name: 'Atlas', online, claudeProxy: null })],
    deviceDetails: {
      dev_local: deviceParts({
        permissions: permissions ? { ...permissions, stale: !online || permissions.stale } : null,
      }),
    },
    projects: statuses.project === 'done' ? [RECIPES] : [],
    coordinators: [],
    agents: [ready('claude'), ready('codex'), away('agy', false)],
    devicePreference: defaults(['ready', 'ready', 'not_installed']),
    setupGuide: guideOf(statuses, {
      device: { id: 'dev_local', name: 'Atlas', online },
      preferenceText: YAML,
      ...guide,
    }),
    ...parts,
  });
}

// ---- Agents ----

const ACCOUNTS: Record<string, { version: string; account: NonNullable<AgentEntry['inspection']>['account'] }> = {
  claude: { version: '2.1.212', account: { label: 'Max 订阅' } as never },
  codex: { version: '0.178.0', account: { label: 'ChatGPT', plan: 'Plus' } as never },
  agy: { version: '1.5.32', account: { label: 'Google AI Pro' } as never },
};

function entry(agent: AgentId, change: Partial<NonNullable<AgentEntry['inspection']>>): AgentEntry {
  const held = agentDirectory().find((one) => one.agent === agent)!;
  return { ...held, inspection: { ...held.inspection!, ...change } };
}

export const ready = (agent: AgentId): AgentEntry => entry(agent, ACCOUNTS[agent]!);
export const away = (agent: AgentId, installed = true): AgentEntry =>
  entry(agent, { installed, authenticated: false, account: undefined, models: [] });
export const failing = (agent: AgentId, code: string, message = ''): AgentEntry => ({
  ...entry(agent, { installed: true, authenticated: false, models: [] }),
  inspection: null,
  error: { code, message },
});

// ---- 第 3 步 ----

const YAML = `# Vibench 的 Coordinator 配置，对这台 Mac 上所有的 Project 生效。
# 删掉这个文件，就回到 Vibench 内置的配置。
coordinator: { models: [sonnet, sol/medium, gemini-neon/medium, gemini-hydrogen/high] }
worker: { models: [sonnet, sol/medium, gemini-neon/medium, gemini-hydrogen/high] }
`;
type Login = DeviceCoordinatorPreferenceResponse['agents'][number]['login'];
const SONNET = { agent: 'claude' as const, model: 'claude-sonnet-5-5', effort: null };
const OPUS = { agent: 'claude' as const, model: 'claude-opus-5-5', effort: 'high' };
const SOL = { agent: 'codex' as const, model: 'gpt-6.1-sol', effort: 'medium' };

export function defaults(
  logins: [Login, Login, Login],
  {
    state = 'missing',
    problems = [],
    candidates,
  }: {
    state?: DeviceCoordinatorPreferenceResponse['preference']['files'][number]['state'];
    problems?: string[];
    /** Those written for the Coordinator, when none of them can be used. */
    candidates?: DeviceCoordinatorPreferenceResponse['preference']['router']['models'];
  } = {},
): DeviceCoordinatorPreferenceResponse {
  const lead = logins[0] === 'ready' ? SONNET : SOL;
  const roles = BUILT_IN_ROLES.map((name) => ({
    name,
    choice:
      ['develop', 'core-develop'].includes(name) || lead === SOL
        ? SOL
        : name === 'verify' || name === 'chore'
          ? SONNET
          : OPUS,
  }));
  return {
    preference: {
      source: state === 'ok' ? 'global' : 'builtin',
      files: [{ scope: 'global', path: FILE, state, problems }],
      appliedAt: ago(0),
      overrides: [],
      router: {
        models: candidates ?? [{ text: 'sonnet', choice: lead, problem: null }],
        readProject: false,
        notify: true,
        workerMessages: true,
        contextLimit: null,
      },
      worker: { models: [] },
      roles: [],
      guidelines: '',
    },
    agents: (['claude', 'codex', 'agy'] as const).map((agent, i) => ({
      agent,
      canRunCoordinator: true,
      login: logins[i]!,
    })),
    models: candidates ? null : { coordinator: lead, worker: lead, roles },
  };
}

// ---- 第 6 步 ----

const WHERE = { project: 'recipe-box', device: 'Atlas', cwd: '/Users/me/code/recipe-box' };
const SESSION = { n: 1, id: 'as_router' };
const READER = 'read-repo';
const REPLY = `**recipe-box 是一个家庭菜谱的网页应用**，Next.js 加 SQLite，能从网页导入菜谱、按手头的食材找菜。

- 运行：\`pnpm install\`，再 \`pnpm dev\`，打开 localhost:3000
- 测试：\`pnpm test\`，62 个用例

没有改任何文件。

### Coordinator 的配置

文件在 \`~/.agents/coordinator.yaml\`，对这台 Mac 上所有的 Project 生效。想改就直接说，比如「写代码都用 Opus 5.5」。`;

function firstCoordinator(kind: 'starting' | 'running' | 'done' | 'limit'): DemoCoordinator {
  const at = ago(kind === 'starting' ? 5 : 90);
  const record = freshCoordinator(FIRST_RUN_ID, RECIPES.id, 'dev_local', WHERE, new Date(at));
  const { work } = record.demo;
  const done = kind === 'done';
  const opened = [
    routerCall(2, at, 1, 'open_worker', {
      name: READER,
      role: 'chore',
      message: '读一遍仓库，说清做什么、怎么运行、怎么跑测试',
    }),
    routerReply(3, at, 1, '派了 read-repo 去读，读完告诉你。'),
  ];
  const back = [
    workerReply(4, ago(30), READER, '读完了：家庭菜谱的网页应用，Next.js 加 SQLite', { inBatch: 2 }),
    routerReply(5, ago(10), 2, REPLY),
  ];
  const busy = kind === 'running' || done;
  return {
    ...record,
    script: 'none',
    demo: {
      ...record.demo,
      now: new Date(),
      work: {
        ...work,
        title: done ? '认识 recipe-box' : null,
        router:
          kind === 'limit'
            ? {
                ...routerAt('waiting', at, SESSION),
                reason: { code: 'usage_limit', until: new Date(Date.now() + 50 * 60_000).toISOString() } as never,
              }
            : routerAt(done || kind === 'running' ? 'idle' : 'processing', at, SESSION),
        workers: busy ? [worker(READER, done ? idle(ago(30)) : working(at), { role: 'chore' })] : [],
        entries: [userSays(1, at, FIRST_ASK, 1), ...(busy ? opened : []), ...(done ? back : [])],
        blocks: [{ n: 1, state: busy ? 'done' : 'processing' }, ...(done ? [{ n: 2, state: 'done' as const }] : [])],
      },
    },
  };
}

/** `app`: how the seventh step stands; done, with the first Coordinator done, the guide is over. */
export function firstRunWorld(kind: Parameters<typeof firstCoordinator>[0], app: SetupStepStatus = 'todo'): World {
  const statuses = kind === 'done' ? before('app') : before('first_run');
  return guideWorld(
    { ...statuses, app },
    { coordinators: [firstCoordinator(kind)], guide: { firstCoordinatorId: FIRST_RUN_ID } },
  );
}

// ---- 第 7 步 ----

/** The first Coordinator has answered and only the App is left; `joined`: this Mac is in the relay. */
export function appWorld({
  joined = false,
  ...parts
}: Parameters<typeof guideWorld>[1] & { joined?: boolean } = {}): World {
  return guideWorld(before('app'), {
    coordinators: [firstCoordinator('done')],
    guide: { firstCoordinatorId: FIRST_RUN_ID },
    ...(!joined && { relayStatus: { membership: 'unjoined' as const } }),
    ...parts,
  });
}
