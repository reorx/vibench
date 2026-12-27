import type { AgentEntry, AgentId, AgentModel, CoordinatorPreferredModel } from '@/lib/api/types.ts';
import type { World } from '../fake-server/world.ts';
import { agentDirectory, device, piEntry } from '../fixtures.ts';
import { coordinatorWorld } from './coordinators.ts';

// The model page (pages/ModelsPage.stories.tsx): Atlas runs the Server and lists last week's Claude models until it
// is refreshed or updated, its Codex is the one of the ChatGPT app; Orbit is offline with what it said two days ago.

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const model = (id: string, displayName: string, efforts = 'low medium high', isDefault = false): AgentModel => ({
  id,
  displayName,
  isDefault,
  efforts: efforts ? efforts.split(' ') : [],
  ...(efforts ? { defaultEffort: 'high' } : {}),
});

const FULL = 'low medium high xhigh max';
export const CLAUDE_OLD = [
  model('claude-opus-5-5', 'Opus 5.5', FULL, true),
  model('claude-sonnet-5-5', 'Sonnet 5.5', FULL),
  model('claude-haiku-4-5-20251001', 'Haiku 4.5', ''),
];
/** Opus 5.6 without xhigh, for a role that asks for it. */
export const CLAUDE_NEW = [
  model('claude-opus-5-6', 'Opus 5.6', 'low medium high max', true),
  model('claude-sonnet-5-6', 'Sonnet 5.6', FULL),
  ...CLAUDE_OLD.map((each) => ({ ...each, isDefault: false })),
];
/** Astra as the real catalog has it: its efforts take more than a line of a phone. */
const CODEX = [
  {
    ...model('gpt-6.3-astra', 'GPT-6.3 Astra', 'low medium high xhigh max ultra persistent', true),
    defaultEffort: 'medium',
  },
  model('gpt-6.1-sol', 'GPT-6.1 Sol'),
];

function entry(
  agent: AgentId,
  checkedAt: string,
  inspection: Partial<NonNullable<AgentEntry['inspection']>> | null,
  rest: Partial<AgentEntry> = {},
): AgentEntry {
  const base = agentDirectory().find((each) => each.agent === agent)!;
  return {
    ...base,
    checkedAt: inspection && checkedAt,
    inspection: inspection && {
      agent,
      installed: true,
      authenticated: true,
      account: { label: 'me@example.com', plan: agent === 'claude' ? 'Max' : 'Pro' },
      models: [],
      ...inspection,
    },
    ...rest,
  };
}

const missing = (agent: AgentId, checkedAt: string) =>
  entry(agent, checkedAt, {
    installed: false,
    authenticated: false,
    account: null,
    error: { code: 'agent_not_found', message: `${agent} not found` },
  });

const OF_CHATGPT = { code: 'agent_update_unsupported', message: 'codex comes with ChatGPT.app, which updates it' };

const piLoggedOut = (checkedAt: string): AgentEntry => ({
  ...piEntry({
    authenticated: false,
    account: null,
    models: [],
    error: { code: 'agent_not_authenticated', message: 'no provider is logged in' },
  }),
  checkedAt,
});

/** A device whose Claude lists other models once it is refreshed, or updated to the release that has them. */
export function modelsWorld(parts: Partial<World> = {}): World {
  const at = minutesAgo(3);
  const codex = entry('codex', at, { version: '0.171.0', models: CODEX });
  const others = [missing('agy', at), missing('pi', at)];
  const old = minutesAgo(2 * 24 * 60 + 20);
  return coordinatorWorld({
    devices: [
      device({ id: 'dev_local', name: 'Atlas' }),
      device({ id: 'dev_orbit', name: 'Orbit', online: false, lastDisconnectedAt: minutesAgo(2 * 24 * 60) }),
    ],
    claudeApiCredentials: {
      configured: true,
      keyPreview: 'sk-ant-…7Qa2',
      unreadable: false,
      balanceLowAt: null,
      updatedAt: minutesAgo(60 * 24),
    },
    directories: {
      dev_local: [entry('claude', at, { version: '2.1.320', models: CLAUDE_OLD }), codex, ...others],
      dev_orbit: [
        entry('claude', old, { version: '2.1.301', models: CLAUDE_OLD }),
        entry('codex', old, { version: '0.169.0', models: CODEX.slice(1) }),
        missing('agy', old),
        missing('pi', old),
      ],
    },
    foundOnRefresh: {
      dev_local: [entry('claude', at, { version: '2.1.354', models: CLAUDE_NEW }), codex, ...others],
    },
    agentVersions: {
      dev_local: {
        claude: { latest: '2.1.354', sessions: 4 },
        codex: { latest: null, error: OF_CHATGPT, sessions: 2 },
      },
    },
    ...parts,
  });
}

/** The models of Pi's two providers: Opus is Claude Code's too, under another ID. */
const PI = [
  { ...model('anthropic/claude-opus-5-6', 'Claude Opus 5.6', 'off low medium high xhigh max', true) },
  model('anthropic/claude-sonnet-5-6', 'Claude Sonnet 5.6', 'off low medium high xhigh max'),
  model('anthropic/claude-haiku-4-5', 'Claude Haiku 4.5', 'off minimal low medium high'),
  model('openai/gpt-6.3-astra', 'GPT-6.3 Astra', 'off low medium high xhigh'),
  model('openai/gpt-6.1-sol', 'GPT-6.1 Sol', 'off low medium high xhigh'),
  model('openai/gpt-5-nano', 'GPT-5 nano', ''),
].map((each) => (each.efforts.length ? { ...each, defaultEffort: 'medium' } : each));

/**
 * Three devices as Pi has it: Atlas has two providers logged in, Orbit is without Pi, and Devbox has it with none
 * logged in until it is refreshed.
 */
export function piModelsWorld(): World {
  const at = minutesAgo(3);
  const others = [
    entry('claude', at, { version: '2.1.354', models: CLAUDE_NEW }),
    entry('codex', at, { version: '0.171.0', models: CODEX }),
    missing('agy', at),
  ];
  const pi = (inspection: Parameters<typeof piEntry>[0]) => ({ ...piEntry(inspection), checkedAt: at });
  return modelsWorld({
    devices: [
      device({ id: 'dev_local', name: 'Atlas' }),
      device({ id: 'dev_orbit', name: 'Orbit' }),
      device({ id: 'dev_devbox', name: 'Devbox' }),
    ],
    directories: {
      dev_local: [...others, pi({ models: PI })],
      dev_orbit: [...others, missing('pi', at)],
      dev_devbox: [...others, piLoggedOut(at)],
    },
    foundOnRefresh: {
      dev_devbox: [...others, pi({ account: { label: 'anthropic' }, models: PI.slice(0, 3) })],
    },
    agentVersions: { dev_local: { pi: { latest: '0.81.0', sessions: 1 } } },
  });
}

const UPDATE_OUTPUT = `Updating Codex via the standalone installer...
Downloading codex 0.179.0 (darwin-arm64)
mktemp: mkdtemp failed on /var/folders/xx/T/tmp.8Zk1: Operation not permitted`;

/** What goes wrong: Claude paused by the device's protection, Codex logged out and not updated, Antigravity never read, Pi logged out. */
export function troubledModelsWorld(): World {
  const at = minutesAgo(40);
  return modelsWorld({
    claudeApiCredentials: undefined,
    devices: [
      device({
        id: 'dev_local',
        name: 'Atlas',
        claudeGuard: { state: 'halted', reason: 'halt file', changedAt: minutesAgo(38) },
      }),
    ],
    directories: {
      dev_local: [
        entry('claude', at, { version: '2.1.320', models: CLAUDE_OLD }),
        entry('codex', at, {
          version: '0.171.0',
          authenticated: false,
          account: null,
          error: { code: 'agent_not_authenticated', message: 'not logged in' },
        }),
        entry('agy', at, null, {
          stale: true,
          error: { code: 'agent_failed', message: 'agy models 退出了（exit 1）：invalid value for "proxy"' },
        }),
        piLoggedOut(at),
      ],
    },
    foundOnRefresh: undefined,
    agentVersions: {
      dev_local: {
        codex: {
          latest: '0.179.0',
          update: {
            state: 'failed',
            at: minutesAgo(8),
            output: UPDATE_OUTPUT,
            error: { code: 'agent_update_failed', message: 'codex update failed (exit 1)' },
          },
        },
        agy: { latest: null, error: { code: 'internal_error', message: 'agy --version failed (exit 1)' } },
      },
    },
  });
}

const asked = (text: string, id: string, effort: string | null = null): CoordinatorPreferredModel => ({
  text,
  choice: { agent: 'claude', model: id, effort },
  problem: null,
});

/** A config file in aliases, as CLAUDE_OLD reads it. */
export const ALIAS_FILE: NonNullable<World['coordinatorFile']> = {
  worker: { models: [asked('sonnet', 'claude-sonnet-5-5')] },
  roles: [
    {
      name: 'reviewer',
      description: '',
      instructions: '',
      readOnly: true,
      canWriteTasks: false,
      independentCheck: true,
      fullContext: false,
      models: [asked('opus:xhigh', 'claude-opus-5-5', 'xhigh'), asked('sonnet:high', 'claude-sonnet-5-5', 'high')],
    },
  ],
};
