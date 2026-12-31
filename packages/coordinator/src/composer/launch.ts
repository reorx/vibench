import { currentPrompt } from '../autopilot/prompt.ts';
import { readSettings } from '../autopilot/settings.ts';
import { featureOn } from '../features.ts';
import type { ClaudeRuntime } from '@vibench/protocol';
import { btwInstructions, deputySystemPrompt, routerSystemPrompt, workerRecovery } from '@vibench/prompts';
import type { AutoInput, LaunchOptions, OpenOptions } from '@vibench/sessions';
import { recommendedRate } from '../components/deputy.ts';
import { OWNER, type Tx } from '../host.ts';
import type { CoordinatorRow, WorkerRow } from '../schema.ts';
import type { RouterMode } from '../types.ts';

// The Router's start (kb/plans/coordinator/coordinator-loop.md「Composer」), isolated: its own empty
// directory (made if missing), only Claude's ToolSearch, no settings, only the coordinator's MCP server and it
// must connect, no questions or plan mode of the harness's own, no git, no input sent on its own.
// in-project (coordinator-interactions.md「`in-project` 的 Router」): the coordinator's directory as it is
// (not made: a project not there is a failed start), read-only tools and Bash, the settings loaded, the
// prompt's in-project section; the rest the same.

/** The name of the coordinator's MCP server in the Router's session. */
export const ROUTER_MCP = 'coordinator';

/** The path of the coordinator's MCP server for its Router, on the host's server (K21). */
const routerMcpPath = (coordinatorId: string) => `/mcp/${coordinatorId}/router`;

/** The path of the coordinator's MCP server for one of its Workers. */
export function workerMcpPath(coordinatorId: string, { name, role }: Pick<WorkerRow, 'name' | 'role'>): string {
  const query = new URLSearchParams({ name });
  if (role) query.set('role', role);
  return '/mcp/' + encodeURIComponent(coordinatorId) + '/worker?' + query;
}

/**
 * The deputy's start: its own system prompt in place of the Agent's, the project's instructions (they count as what the
 * user said), tools that only read, and the coordinator's MCP server, without which it could not answer.
 */
export function deputyLaunch(
  tx: Tx,
  coordinator: Pick<CoordinatorRow, 'id' | 'createdBy'>,
  worker: Pick<WorkerRow, 'name' | 'role'>,
): { launch: LaunchOptions; autoInput: AutoInput } {
  return {
    autoInput: workerRecovery,
    launch: {
      systemPrompt: deputySystemPrompt(
        recommendedRate(tx, coordinator.createdBy),
        readSettings(tx).preferences,
        currentPrompt(tx).text,
      ),
      mcpServers: [{ name: ROUTER_MCP, path: workerMcpPath(coordinator.id, worker), required: true }],
      mcpStrict: true,
      builtinTools: 'read_bash',
      loadSettings: true,
      interactive: false,
    },
  };
}

export const UNUSED_CLAUDE_TOOLS = ['Workflow', 'ScheduleWakeup', 'ListAgents'];

export function btwLaunch(
  coordinator: Pick<CoordinatorRow, 'id'>,
  worker: Pick<WorkerRow, 'name' | 'role' | 'agent'>,
  background?: string,
): { launch: LaunchOptions; autoInput: AutoInput } {
  return {
    autoInput: workerRecovery,
    launch: {
      systemAppend: withBackground(btwInstructions, background),
      mcpServers: [{ name: ROUTER_MCP, path: workerMcpPath(coordinator.id, worker), required: true }],
      builtinTools: 'all',
      loadSettings: true,
      interactive: false,
      ...(worker.agent === 'claude'
        ? { claudeTools: { without: [...UNUSED_CLAUDE_TOOLS, 'Edit', 'Write', 'NotebookEdit'] } }
        : {}),
    },
  };
}

export function withBackground(prompt: string, background?: string) {
  return background ? prompt + '\n\n' + background : prompt;
}

export function routerLaunch(
  coordinator: CoordinatorRow,
  mode: RouterMode,
  /** Where it runs: its own directory (isolated), the coordinator's (in-project). */
  dir: string,
  runtime: ClaudeRuntime | undefined,
  background?: string,
  /** It has the tools of the worktrees. */
  worktrees = false,
  choice = coordinator.defaults.router,
): OpenOptions {
  const { agent, model, effort, provider } = choice;
  const inProject = mode === 'in-project';
  return {
    owner: OWNER,
    deviceId: coordinator.deviceId,
    cwd: dir,
    agent,
    ...(agent === 'claude'
      ? { provider, claudeCredentialUserId: provider === 'api' ? coordinator.createdBy : null }
      : {}),
    model,
    effort,
    launch: {
      systemPrompt: routerSystemPrompt(
        mode,
        coordinator.preference,
        background,
        featureOn(coordinator, 'worker_messages'),
        coordinator.ownGuidelines ?? [],
        coordinator.autopilotLevel,
        worktrees,
      ),
      mcpServers: [{ name: ROUTER_MCP, path: routerMcpPath(coordinator.id), required: true }],
      mcpStrict: true,
      builtinTools: inProject ? 'read_bash' : 'none',
      ...(agent === 'claude' ? { claudeTools: { search: true } } : {}),
      loadSettings: inProject,
      interactive: false,
      ...(inProject ? {} : { ensureCwd: true }),
      ...(agent === 'claude' && runtime ? { claudeRuntime: runtime } : {}),
    },
    observeGit: false,
    autoInput: null,
  };
}
